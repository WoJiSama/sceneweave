import {
  expandedBoundsMm, isLayerHidden, isLayerLocked, matchesConstructionSite, measureFluidCenterlineMm, projectFluidCenterlineSegmentMm, resolveFluidSettings,
  type PathV2, type PointMm, type RoomV2, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { getFluidSurfaceElevationMm } from './fluid.js'
import { fluidRing, segmentBounds, spatialIndex } from './fluid-geometry.js'
import { decodeHeightfieldRle, encodeHeightfieldRle, smoothstep } from './heightfield.js'
import { createTerrainProvider } from './provider.js'
import { fitGradeEnds, terrainElevation, terrainGrid } from './sculpt.js'

export interface GradeSettings {
  kind: 'road' | 'room' | 'ground' | 'water'
  id: string
  shoulderMm: number
  /** Heights are relative to this floor's datum, including on upper floors. */
  fromMm?: number
  toMm?: number
}

type Road = Omit<PathV2, 'id'>
type GradeOptions = Pick<GradeSettings, 'shoulderMm' | 'fromMm' | 'toMm'>

function checkGrade(view: WorldViewV2, entity: Road | RoomV2 | TerrainAreaV2, options: GradeOptions) {
  const { shoulderMm, fromMm, toMm } = options
  if (!Number.isSafeInteger(shoulderMm) || shoulderMm < 0 ||
    [fromMm, toMm].some(v => v !== undefined && (!Number.isSafeInteger(v) || Math.abs(v) > 50000))) {
    throw new RangeError('请检查整地范围和标高。')
  }
  if (view.audience !== 'player' || entity.floorId !== view.floor.id || entity.visibility !== 'public' ||
    isLayerHidden(view.layers, entity.layerId) || isLayerLocked(view, entity.layerId)) {
    throw new Error('整地仅适用于已公开、可见且未锁定的对象。')
  }
  if (view.floor.terrainDomain === 'none') throw new Error('本层没有独立高度场，请到地形所在楼层整地。')
  if (!matchesConstructionSite(entity, null, view.excavations)) {
    throw new Error('洞内对象不参与地表整地，请在凿岩工具中调整洞底标高。')
  }
}

// Integrate the two linear interpolation weights over each cell clipped to the map boundary.
// A grid need not end at the edge of the map, especially after expanding a floor.
function axisWeights(count: number, origin: number, step: number, start: number, span: number) {
  const weights = new Float64Array(count)
  for (let i = 1; i < count; i++) {
    const left = origin + (i - 1) * step
    const a = Math.max(0, start - left), b = Math.min(step, start + span - left)
    if (b <= a) continue
    const high = (b - a) * (b + a) / (2 * step)
    weights[i] += high
    weights[i - 1] += b - a - high
  }
  return weights
}

function gradeSurface(view: WorldViewV2, footprint: PointMm[], shoulderMm: number,
  project: (p: PointMm, current: number) => { distance: number; target: number } | undefined,
  road?: { half: number; start: number; end: number }) {
  // Auto-sized floors need room for the entire shoulder, including beyond a pad's far edge.
  // Use the selected public geometry only. The visible crop may include mask outlines.
  const bounds = view.floor.boundsMm
  const margin = bounds.width && bounds.height ? 0 : Math.ceil(road?.half ?? 0) + shoulderMm
  const boundsMm = expandedBoundsMm(bounds, !margin ? footprint : footprint.flatMap(({ x, y }) => [
    { x: x - margin, y: y - margin }, { x: x + margin, y: y + margin },
  ]))
  const grid = terrainGrid({ boundsMm, heightfield: view.floor.heightfield })
  const { cols, rows, originMm, cellSizeMm } = grid
  const source = decodeHeightfieldRle(grid)
  const samples = source.slice()
  const { x, y, width, height } = boundsMm
  const weightsX = axisWeights(cols, originMm.x, cellSizeMm, x, width)
  const weightsY = axisWeights(rows, originMm.y, cellSizeMm, y, height)
  for (let i = 0; i < samples.length; i++) {
    const col = i % cols, row = Math.floor(i / cols)
    const area = weightsX[col] * weightsY[row]
    if (!area) continue
    const p = {
      x: Math.max(x, Math.min(x + width, originMm.x + col * cellSizeMm)),
      y: Math.max(y, Math.min(y + height, originMm.y + row * cellSizeMm)),
    }
    const hit = project(p, samples[i])
    if (!hit || hit.distance > shoulderMm + 1e-7) continue
    const { target, distance } = hit
    const weight = distance <= 1e-7 ? 1 : smoothstep(1 - distance / shoulderMm)
    samples[i] = terrainElevation(samples[i] + (target - samples[i]) * weight)
  }
  if (road) fitGradeEnds(grid, samples, road.half + shoulderMm, footprint[0], footprint.at(-1)!, road.start, road.end)
  let cut = 0, fill = 0
  for (let i = 0; i < samples.length; i++) {
    const volume = (samples[i] - source[i]) * weightsX[i % cols] * weightsY[Math.floor(i / cols)]
    if (volume < 0) cut -= volume
    else fill += volume
  }
  return { heightfield: cut || fill ? { ...grid, rleMm: encodeHeightfieldRle(samples) } : undefined, cutM3: cut / 1e9, fillM3: fill / 1e9 }
}

/** Use the same grade for a pending road and an existing one. Endpoints meet public ground and foundations. */
export function gradeRoad(view: WorldViewV2, road: Road, settings: GradeOptions) {
  checkGrade(view, road, settings)
  const { shoulderMm, fromMm, toMm } = settings
  const { centerlineMm, widthMm } = road
  if (road.kind !== 'road' || !Number.isSafeInteger(widthMm) || widthMm <= 0 ||
    centerlineMm.some(p => !Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y))) throw new RangeError('请检查道路宽度与节点。')
  const segments = measureFluidCenterlineMm(centerlineMm)
  const last = segments.at(-1)
  if (!last) throw new RangeError('道路至少要有两个不同的节点。')
  const length = last.distanceMm + last.lengthMm
  const route = spatialIndex(segments, s => segmentBounds(s.startMm, s.endMm))
  const ground = createTerrainProvider({ ...view, paths: [] })
  const sample = (p: PointMm) => Math.round(ground.getGroundHeightAt(p.x / 1000, p.y / 1000) * 1000 - view.floor.elevationMm)
  const start = fromMm ?? sample(segments[0].startMm), end = toMm ?? sample(last.endMm)
  if (Math.max(Math.abs(start), Math.abs(end)) > 50000) throw new RangeError('道路端点标高只能在本层地面上下 50 米之内。')
  const half = widthMm / 2
  return gradeSurface(view, centerlineMm, shoulderMm, p => {
    const hit = route.nearest(p, s => projectFluidCenterlineSegmentMm(s, p), half + shoulderMm + 1)
    if (!hit) return
    const target = start + (end - start) * hit.distanceMm / length
    return { distance: Math.max(0, hit.separationMm - half), target }
  }, { half, start, end })
}

/** Bake only public footprints into the shared floor. Private geometry must never leave a telltale grade. */
export function gradeTerrain(view: WorldViewV2, settings: GradeSettings) {
  const { kind, id, shoulderMm, fromMm } = settings
  if (kind === 'road') {
    const road = view.paths.find(p => p.id === id && p.kind === 'road')
    if (!road) throw new Error('请选择公开道路。')
    return gradeRoad(view, road, settings)
  }
  const pad = kind === 'room' ? view.rooms.find(r => r.id === id) : view.terrainAreas.find(a => a.id === id && a.kind === kind)
  if (!pad) throw new Error('请选择公开房间、地块或水域。')
  checkGrade(view, pad, settings)
  const ring = fluidRing(pad.polygonMm)
  const elevation = 'kind' in pad && pad.kind === 'water'
    ? getFluidSurfaceElevationMm(view, pad) - resolveFluidSettings(pad).depthMm : pad.elevationMm
  const height = fromMm ?? elevation - view.floor.elevationMm
  if (Math.abs(height) > 50000) throw new RangeError('整地标高只能在本层地面上下 50 米之内。')
  return gradeSurface(view, pad.polygonMm, shoulderMm, (p, current) => {
    const distance = ring.contains(p) ? 0 : ring.index.nearest(p, edge => projectFluidCenterlineSegmentMm(edge, p), shoulderMm + 1)?.separationMm
    if (distance === undefined) return
    return { distance, target: kind === 'water' ? Math.min(height, current) : height }
  })
}
