import {
  boundsOfPointsMm, createGroundSamplerMm, isLayerHidden, onRingBoundary, pointInPolygonMm, pointInResolvedMask,
  type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import { geologyForView } from './geology.js'

export interface RegionHydrology {
  form: 'river' | 'lake'
  reason: 'slope' | 'elongated' | 'flat' | 'submerged' | 'basin'
  direction: PointMm
  axis: PointMm
  baseMm: number
  deltaMm: number
  aspectRatio: number
}

function regionAxis(polygon: PointMm[]) {
  let minimumArea = Infinity, aspectRatio = 1
  let axis = { x: 1, y: 0 }
  const origin = polygon[0]
  // Edge-aligned bounding boxes give a stable long axis for rotated outlines.
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length]
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!length) continue
    const x = (b.x - a.x) / length, y = (b.y - a.y) / length
    let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity
    for (const p of polygon) {
      const dx = p.x - origin.x, dy = p.y - origin.y
      const u = dx * x + dy * y, v = dy * x - dx * y
      minU = Math.min(minU, u)
      minV = Math.min(minV, v)
      maxU = Math.max(maxU, u)
      maxV = Math.max(maxV, v)
    }
    const u = maxU - minU, v = maxV - minV
    const area = u * v
    if (area >= minimumArea - area * 1e-10 || !area) continue
    minimumArea = area
    aspectRatio = Math.max(u, v) / Math.min(u, v)
    const next = u >= v ? { x, y } : { x: -y, y: x }
    axis = next.x < -1e-12 || (Math.abs(next.x) <= 1e-12 && next.y < 0)
      ? { x: -next.x || 0, y: -next.y || 0 } : { x: next.x || 0, y: next.y || 0 }
  }
  return { axis, aspectRatio }
}

type Sample = { u: number; v: number; z: number }

function downhill(samples: Sample[], width: number, height: number): PointMm | undefined {
  // A least-squares plane measures directional coherence across the entire
  // region. A pit or a few extreme cells cannot account for its height variance.
  let uMean = 0, vMean = 0, zMean = 0
  for (const { u, v, z } of samples) {
    uMean += u / samples.length
    vMean += v / samples.length
    zMean += z / samples.length
  }
  let uu = 0, uv = 0, vv = 0, uz = 0, vz = 0, zz = 0
  for (const { u, v, z } of samples) {
    const du = u - uMean, dv = v - vMean, dz = z - zMean
    uu += du * du
    uv += du * dv
    vv += dv * dv
    uz += du * dz
    vz += dv * dz
    zz += dz * dz
  }
  const determinant = uu * vv - uv * uv
  if (determinant <= 1e-10) return
  const a = (vv * uz - uv * vz) / determinant, b = (uu * vz - uv * uz) / determinant
  if (a * uz + b * vz < .7 * zz) return
  const x = -a / width, y = -b / height
  const length = Math.hypot(x, y)
  if (length) return { x: x / length || 0, y: y / length || 0 }
}

/** Analyze an audience-filtered terrain projection in integer world millimetres. */
export function analyzeRegionHydrology(view: WorldViewV2, polygonMm: PointMm[], boundaryId?: string): RegionHydrology {
  const { axis, aspectRatio } = regionAxis(polygonMm)
  const bounds = boundsOfPointsMm(polygonMm)
  const datum = view.floor.elevationMm
  const flat: RegionHydrology = { form: 'lake', reason: 'flat', direction: axis, axis, baseMm: datum, deltaMm: 0, aspectRatio }
  if (!bounds?.width || !bounds.height) return flat

  // A freshly drawn anchor is above older material patches in paint order.
  // Its default floor datum must not flatten authored relief beneath it.
  const terrainAreas = view.terrainAreas.filter(area => !isLayerHidden(view.layers, area.layerId)
    && !(area.id === boundaryId && area.elevationMm === datum && !area.groundSupport))
  const escarpments = view.escarpments?.filter(cliff => !isLayerHidden(view.layers, cliff.layerId))
  const terrain = { ...view, terrainAreas, escarpments, rooms: [], walls: [], paths: [], derivedRelations: undefined }
  const groundAt = createGroundSamplerMm(terrain, 0)
  const geology = escarpments?.length ? geologyForView(terrain) : undefined
  const { x, y, width, height } = bounds
  const samples: Sample[] = []
  const sampled = new Set<string>()
  const masks = view.audience === 'player' ? view.privacyMasks : []
  const field = view.floor.heightfield
  let hasElevation = false, min = Infinity, max = -Infinity, total = 0

  function take(point: PointMm) {
    const key = point.x + ',' + point.y
    if (sampled.has(key) || masks.some(mask => pointInResolvedMask(mask, point))) return
    sampled.add(key)
    const z = geology?.groundAt(view.floor.id, point) ?? groundAt(point)
    const definedField = field && point.x >= field.originMm.x && point.y >= field.originMm.y &&
      point.x <= field.originMm.x + (field.cols - 1) * field.cellSizeMm &&
      point.y <= field.originMm.y + (field.rows - 1) * field.cellSizeMm
    hasElevation ||= !!definedField || z !== datum || groundAt.areaAt(point)?.kind === 'water'
    samples.push({ u: (point.x - x) / width, v: (point.y - y) / height, z })
    min = Math.min(min, z)
    max = Math.max(max, z)
    total += z
  }

  // Sample absolute terrain on an even grid, including the outline and a
  // representative interior at both small and large map scales.
  const divisions = 32
  for (let row = 0; row <= divisions; row++) {
    for (let col = 0; col <= divisions; col++) {
      const u = col / divisions, v = row / divisions
      const point = { x: x + u * width, y: y + v * height }
      if (pointInPolygonMm(point, polygonMm) || onRingBoundary(point, polygonMm)) take(point)
    }
  }
  // Include native heightfield vertices so small or clamped sculpted features
  // are also represented when the analysis grid falls between terrain cells.
  if (field) {
    const { originMm, cellSizeMm, cols, rows } = field
    const left = Math.max(0, Math.ceil((x - originMm.x) / cellSizeMm))
    const top = Math.max(0, Math.ceil((y - originMm.y) / cellSizeMm))
    const right = Math.min(cols - 1, Math.floor((x + width - originMm.x) / cellSizeMm))
    const bottom = Math.min(rows - 1, Math.floor((y + height - originMm.y) / cellSizeMm))
    const colStep = Math.max(1, Math.ceil((right - left) / divisions))
    const rowStep = Math.max(1, Math.ceil((bottom - top) / divisions))
    for (let row = top; row <= bottom; row += rowStep) {
      for (let col = left; col <= right; col += colStep) {
        const point = { x: originMm.x + col * cellSizeMm, y: originMm.y + row * cellSizeMm }
        if (pointInPolygonMm(point, polygonMm) || onRingBoundary(point, polygonMm)) take(point)
      }
    }
  }
  // Very narrow concave outlines can fit between all rows of the sampled grid.
  if (!samples.length) for (const point of polygonMm) take(point)
  if (!samples.length) return flat

  const mean = total / samples.length
  const delta = max - min
  const result = { ...flat, baseMm: Math.round(mean), deltaMm: Math.round(delta) }
  if (mean < (view.environment.globalWaterLevelMm ?? -Infinity)) return { ...result, reason: 'submerged' }
  if (delta >= 250) {
    const direction = downhill(samples, width, height)
    return direction ? { ...result, form: 'river', reason: 'slope', direction } : { ...result, reason: 'basin' }
  }
  if (!hasElevation && aspectRatio >= 2.4) return { ...result, form: 'river', reason: 'elongated' }
  return result
}
