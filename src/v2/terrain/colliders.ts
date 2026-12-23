import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping'
import { WATERFRONT_DECK_THICKNESS_MM, effectiveOpeningBlocksMovement, propJointFootprintsMm, propRotationAxes, wallLengthMm,
  type PathV2, type PointMm, type WallV2, type WorldViewV2 } from '@sceneweave/core'
import { fluidHeightSampler, type FluidHeightSampler } from './fluid-bed.js'
import { mix } from './fluid-geometry.js'
import { createFluidField } from './fluid.js'
import { geologyForView } from './geology.js'
import { createTerrainProvider, effectiveBridgeDeck, terrainAreaOrder, terrainOriginMm, terrainPathSpans, type PlanBounds, type TerrainProviderV2 } from './provider.js'
import { inclinedPathSpans, PATH_SLAB_MM } from './spatial-solids.js'

export interface WorldKitColliderV2 {
  id: string
  kind: 'solid' | 'platform'
  minX: number; maxX: number
  minY: number; maxY: number
  minZ: number; maxZ: number
  tag: 'wall' | 'door' | 'stairs' | 'ramp' | 'bridge' | 'terrace' | 'prop' | 'floor'
}

type EmitBox = (id: string, tag: WorldKitColliderV2['tag'], kind: WorldKitColliderV2['kind'], plan: PlanBounds,
  bottomMm: number, topMm: number) => void

function wallBoxes(wall: WallV2, emit: EmitBox): void {
  if (wall.blocksMovement === false) return
  const length = wallLengthMm(wall)
  if (!length) return
  const ux = (wall.endMm.x - wall.startMm.x) / length, uy = (wall.endMm.y - wall.startMm.y) / length
  const padX = Math.abs(uy) * wall.thicknessMm / 2, padY = Math.abs(ux) * wall.thicknessMm / 2
  const base = wall.elevationMm
  let wallPart = 0
  function segment(from: number, to: number, id: string, tag: 'wall' | 'door', bottom: number, top: number) {
    if (to <= from) return
    const count = ux && uy ? Math.min(4096, Math.ceil((to - from) / Math.min(500, Math.max(150, wall.thicknessMm)))) : 1
    for (let i = 0; i < count; i++) {
      const a = from + (to - from) * (i / count), b = from + (to - from) * ((i + 1) / count)
      const x0 = wall.startMm.x + ux * a, x1 = wall.startMm.x + ux * b
      const y0 = wall.startMm.y + uy * a, y1 = wall.startMm.y + uy * b
      emit(id + ':' + i, tag, 'solid', { minX: Math.min(x0, x1) - padX, maxX: Math.max(x0, x1) + padX,
        minY: Math.min(y0, y1) - padY, maxY: Math.max(y0, y1) + padY }, bottom, top)
    }
  }
  const solidWall = (from: number, to: number) => segment(from, to, 'wall:' + wall.id + ':' + wallPart++, 'wall', base, base + wall.heightMm)
  let cursor = 0
  for (const opening of wall.openings.toSorted((a, b) => a.centerOffsetMm - b.centerOffsetMm)) {
    const blocks = effectiveOpeningBlocksMovement(opening)
    if (opening.kind === 'window' && blocks) continue
    if (opening.secret && !opening.revealed) continue
    const from = Math.max(0, opening.centerOffsetMm - opening.widthMm / 2)
    const to = Math.min(length, opening.centerOffsetMm + opening.widthMm / 2)
    solidWall(cursor, from)
    if (blocks) segment(from, to, 'door:' + opening.id, 'door', base + opening.sillMm, base + opening.sillMm + opening.heightMm)
    cursor = Math.max(cursor, to)
  }
  solidWall(cursor, length)
}

function pathBoxes(id: string, tag: Exclude<PathV2['kind'], 'road'>, spans: ReturnType<typeof inclinedPathSpans>, emit: EmitBox): void {
  let part = 0
  for (const { start, end, startHeightMm, endHeightMm, footings } of spans) {
    const length = end.distanceMm - start.distanceMm, rise = endHeightMm - startHeightMm
    const angled = start.center.x !== end.center.x && start.center.y !== end.center.y
    // Axis-aligned treads need exactly one box. Inclines also limit each vertical step to about 180 mm.
    const count = tag === 'stairs' && !angled ? 1 : Math.min(4096, Math.max(Math.ceil(length / 500), Math.ceil(Math.abs(rise) / 180) + 1))
    function strip(left: 'left' | 'center', right: 'center' | 'right', base?: NonNullable<typeof footings>[number]) {
      for (let i = 0; i < count; i++) {
        const t0 = i / count, t1 = (i + 1) / count
        const extent = (axis: 'x' | 'y') => {
          const a = start[left][axis], b = start[right][axis], c = end[left][axis], d = end[right][axis]
          const values = [mix(a, c, t0), mix(b, d, t0), mix(a, c, t1), mix(b, d, t1)]
          return [Math.min(...values), Math.max(...values)]
        }
        const [minX, maxX] = extent('x'), [minY, maxY] = extent('y')
        const top = startHeightMm + rise * (count === 1 ? 0.5 : i / (count - 1))
        const bottom = base ? Math.min(mix(base[0], base[1], t0), mix(base[0], base[1], t1),
          mix(base[3], base[2], t0), mix(base[3], base[2], t1)) : top - PATH_SLAB_MM
        emit(tag + ':' + id + ':' + part++, tag, 'platform', { minX, maxX, minY, maxY }, bottom, top)
      }
    }
    const [left, right] = footings ?? []
    if (!footings || left && right && left[0] === left[3] && left[1] === left[2] &&
        left.every((bottom, i) => bottom === right[i])) strip('left', 'right', left)
    else {
      strip('left', 'center', left)
      strip('center', 'right', right)
    }
  }
}

function polygon(points: PointMm[]): Polygon {
  return [points.map(({ x, y }) => [x, y])]
}

/** Scan between vertex rows to retain concavities and holes. Only sloping boundaries need finer boxes. */
function platformFootprint(shapes: MultiPolygon, emit: (plan: PlanBounds) => void): void {
  for (const rings of shapes) {
    const rows = new Set<number>()
    const edges = rings.flatMap(ring => ring.flatMap(([x, y], i) => {
      rows.add(y)
      const [nextX, nextY] = ring[(i + 1) % ring.length]
      return y === nextY ? [] : [{ x, y, minY: Math.min(y, nextY), maxY: Math.max(y, nextY), slope: (nextX - x) / (nextY - y) }]
    }))
    const cuts = [...rows].sort((a, b) => a - b)
    for (let row = 1; row < cuts.length; row++) {
      const low = cuts[row - 1], high = cuts[row], height = high - low
      const crossings = edges.filter(edge => edge.minY <= low && edge.maxY >= high).map(edge => {
        const x = edge.x + (low - edge.y) * edge.slope, dx = height * edge.slope
        return { x, dx, mid: x + dx / 2 }
      }).sort((a, b) => a.mid - b.mid)
      for (let i = 1; i < crossings.length; i += 2) {
        const left = crossings[i - 1], right = crossings[i]
        const count = Math.max(1, Math.min(4096, Math.ceil(Math.max(Math.abs(left.dx), Math.abs(right.dx)) / 125)))
        for (let j = 0; j < count; j++) {
          const a = j / count, b = (j + 1) / count
          // Enclose the strip, limiting the overhang of a sloping edge to 125 mm on ordinary maps.
          emit({ minX: left.x + Math.min(left.dx * a, left.dx * b), maxX: right.x + Math.max(right.dx * a, right.dx * b),
            minY: low + height * a, maxY: low + height * b })
        }
      }
    }
  }
}

/** Keep full-height terrace platforms out of a lower foundation's transition band.
 * The provider supplies continuous walkable ground there, including custom blend distances.
 */
function levelTerrace(plan: PlanBounds, lowerRoomVertices: PointMm[], supportedAt: (x: number, y: number) => boolean,
  emit: (plan: PlanBounds) => void, depth = 0): void {
  if (!lowerRoomVertices.length) return emit(plan)
  const { minX, maxX, minY, maxY } = plan, width = maxX - minX, height = maxY - minY
  // Probe just inside a clipped footprint. A shared edge can belong to the adjacent water bed or slab.
  const insetX = Math.min(0.01, width / 4), insetY = Math.min(0.01, height / 4)
  const left = minX + insetX, right = maxX - insetX, low = minY + insetY, high = maxY - insetY
  if (supportedAt(left, low) && supportedAt(left, high) && supportedAt(right, low) && supportedAt(right, high) &&
      lowerRoomVertices.every(p => supportedAt(Math.max(left, Math.min(right, p.x)), Math.max(low, Math.min(high, p.y))))) {
    return emit(plan)
  }
  if (Math.max(width, height) <= 250 || depth >= 16) return
  if (width >= height) {
    const mid = (minX + maxX) / 2
    levelTerrace({ ...plan, maxX: mid }, lowerRoomVertices, supportedAt, emit, depth + 1)
    levelTerrace({ ...plan, minX: mid }, lowerRoomVertices, supportedAt, emit, depth + 1)
  } else {
    const mid = (minY + maxY) / 2
    levelTerrace({ ...plan, maxY: mid }, lowerRoomVertices, supportedAt, emit, depth + 1)
    levelTerrace({ ...plan, minY: mid }, lowerRoomVertices, supportedAt, emit, depth + 1)
  }
}

function compileBoxes(view: WorldViewV2, options: { centered?: boolean; terrain?: TerrainProviderV2 } = {}): WorldKitColliderV2[] {
  const origin = terrainOriginMm(view, options.centered)
  const terrain = options.terrain ?? createTerrainProvider(view, options)
  const boxes: WorldKitColliderV2[] = []
  const emit: EmitBox = (id, tag, kind, plan, bottom, top) => {
    const minX = (plan.minX - origin.x) / 1000, maxX = (plan.maxX - origin.x) / 1000
    const minZ = (plan.minY - origin.y) / 1000, maxZ = (plan.maxY - origin.y) / 1000
    const minY = bottom / 1000, maxY = top / 1000
    if (minX < maxX && minY < maxY && minZ < maxZ && [minX, maxX, minY, maxY, minZ, maxZ].every(Number.isFinite)) {
      boxes.push({ id, tag, kind, minX, maxX, minY, maxY, minZ, maxZ })
    }
  }
  for (const wall of view.walls) wallBoxes(wall, emit)
  const datum = view.floor.elevationMm
  let geology: ReturnType<typeof geologyForView> | undefined
  for (const path of view.paths) {
    if (path.kind === 'road') continue
    const spans = path.kind === 'bridge' ? terrainPathSpans(path, effectiveBridgeDeck(view, path, point =>
      terrain.getGroundHeightAt((point.x - origin.x) / 1000, (point.y - origin.y) / 1000) * 1000)) :
      inclinedPathSpans(view, path, geology ??= geologyForView(view))
    pathBoxes(path.id, path.kind, spans, emit)
  }

  const higherLayers: Polygon[] = []
  for (const room of view.rooms) {
    const shape = polygon(room.polygonMm)
    let part = 0
    platformFootprint([shape], plan => emit('floor:' + room.id + ':' + part++, 'floor', 'platform', plan, room.elevationMm - 100, room.elevationMm))
    higherLayers.push(shape)
  }
  for (const area of view.terrainAreas.toSorted(terrainAreaOrder)) {
    const shape = polygon(area.polygonMm)
    if (area.kind === 'ground' && area.elevationMm - datum > 150) {
      const visible = higherLayers.length ? polygonClipping.difference(shape, ...higherLayers) : [shape]
      let part = 0
      const lowerRoomVertices = view.rooms.filter(room => room.elevationMm < area.elevationMm).flatMap(room => room.polygonMm)
      const supportedAt = (x: number, y: number) => terrain.getGroundHeightAt((x - origin.x) / 1000, (y - origin.y) / 1000) * 1000 >= area.elevationMm - 1e-7
      const terrace = (plan: PlanBounds) => emit('terrace:' + area.id + ':' + part++, 'terrace', 'platform', plan, datum, area.elevationMm)
      platformFootprint(visible, plan => levelTerrace(plan, lowerRoomVertices, supportedAt, terrace))
    }
    higherLayers.push(shape)
  }

  const waterfronts = view.derivedRelations?.waterfronts
  if (waterfronts?.length) {
    const groundAt = (x: number, z: number) => terrain.getGroundHeightAt(x - origin.x / 1000, z - origin.y / 1000)
    const land = createTerrainProvider({ ...view, terrainAreas: view.terrainAreas.filter(area => area.kind === 'ground'),
      derivedRelations: undefined, paths: [] })
    const field = createFluidField(view, { bridgeGroundHeightMm: point => groundAt(point.x / 1000, point.y / 1000) * 1000 })
    const byId = new Map(field.areas.map(area => [area.id, area]))
    const beds = new Map<string, FluidHeightSampler>()
    for (const pier of waterfronts) {
      let part = 0
      const base = `waterfront:${pier.id}`
      platformFootprint(pier.platforms.map(platform => [
        ...polygon(platform.outerMm), ...platform.holesMm.flatMap(polygon),
      ]), plan => emit(`${base}:deck:${part++}`, 'bridge', 'platform', plan, pier.elevationMm - WATERFRONT_DECK_THICKNESS_MM, pier.elevationMm))
      for (const [i, step] of (pier.steps ?? []).entries()) {
        platformFootprint([[...polygon(step.polygon.outerMm), ...step.polygon.holesMm.flatMap(polygon)]], plan =>
          emit(`${base}:threshold:${i}:${part++}`, 'stairs', 'platform', plan, pier.elevationMm, step.elevationMm))
      }
      for (const [i, { positionMm: { x, y }, waterSourceId, sizeMm }] of pier.supports.entries()) {
        let bed = beds.get(waterSourceId)
        if (!bed) {
          const area = byId.get(waterSourceId)
          const profile = area && field.profile(area)
          if (!profile) continue
          bed = fluidHeightSampler(profile, land.getGroundHeightAt)
          beds.set(waterSourceId, bed)
        }
        const half = sizeMm / 2
        const bottom = bed.heightAt(x / 1000, y / 1000) * 1000 - 45
        emit(`${base}:support:${i}`, 'prop', 'solid', { minX: x - half, maxX: x + half, minY: y - half, maxY: y + half },
          bottom, pier.elevationMm - WATERFRONT_DECK_THICKNESS_MM)
      }
      for (const [i, { startMm: a, endMm: b }] of pier.rails.entries()) {
        const count = a.x === b.x || a.y === b.y ? 1 : Math.min(256, Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / 160))
        const half = 48
        for (let j = 0; j < count; j++) {
          const point = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
          const start = point(j / count), end = point((j + 1) / count)
          emit(`${base}:rail:${i}:${j}`, 'wall', 'solid', {
            minX: Math.min(start.x, end.x) - half, maxX: Math.max(start.x, end.x) + half,
            minY: Math.min(start.y, end.y) - half, maxY: Math.max(start.y, end.y) + half,
          }, pier.elevationMm, pier.elevationMm + 890)
        }
      }
    }
  }

  for (const prop of view.props) {
    const scale = prop.scale ?? 1, height = prop.sizeMm.height * scale
    if (prop.isDecoration || prop.growth || prop.volumeKind === 'flat' || prop.layer === 'ground' || height < 400) continue
    const { x, y } = prop.positionMm
    const ground = terrain.getHeightAt((x - origin.x) / 1000, (y - origin.y) / 1000) * 1000
    if (prop.joint) {
      const base = prop.roomId ? prop.elevationMm : ground + prop.elevationMm - view.floor.elevationMm
      for (const [i, footprint] of propJointFootprintsMm(prop).entries()) {
        const xs = footprint.map(point => point.x), ys = footprint.map(point => point.y)
        emit(i ? `prop:${prop.id}:splice-${i}` : `prop:${prop.id}`, 'prop', 'solid',
          { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }, base, base + height)
      }
      continue
    }
    const { cos, sin } = propRotationAxes(prop.rotationDeg), { width, depth } = prop.sizeMm
    const halfX = (Math.abs(cos) * width + Math.abs(sin) * depth) * scale / 2
    const halfY = (Math.abs(sin) * width + Math.abs(cos) * depth) * scale / 2
    const base = prop.mount || prop.pinnedMount ? prop.elevationMm : ground
    emit('prop:' + prop.id, 'prop', 'solid', { minX: x - halfX, maxX: x + halfX, minY: y - halfY, maxY: y + halfY }, base, base + height)
  }
  return boxes
}

/** The renderer and the box export share the same measured stair and ramp sections. */
export const compileColliders = Object.assign(compileBoxes, {
  inclinedPathSpans: (view: WorldViewV2, path: PathV2) => inclinedPathSpans(view, path),
  pathSlabMm: PATH_SLAB_MM,
})
