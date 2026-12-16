import polygonClipping, { type Pair, type Polygon, type MultiPolygon, type Ring } from 'polygon-clipping'
import { createUnmaskedAreaTest, isSimplePolygonMm, MAX_FLUID_POLYGON_POINTS, polygonAreaMm2, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { decodeHeightfieldRle } from './heightfield.js'
import { reliefBounds } from './natural-relief.js'
import { terrainGrid } from './sculpt.js'

const box = (x: number, y: number, right: number, bottom: number): Polygon =>
  [[[x, y], [right, y], [right, bottom], [x, bottom]]]

const complexity = '岸线过于复杂，请先平滑地形或调整水位。'
const maxPatches = 128
const maxShoreCells = 8192
const minPatchAreaMm2 = 10000

// Use the same edge directions and bilinear saddle test as the floor's contour lines.
// Going clockwise around the wet corners also handles a vertex exactly at sea level.
function floodCell(output: Polygon[], x: number, y: number, size: number, nw: number, ne: number, se: number, sw: number) {
  const corners: Pair[] = [[x, y], [x + size, y], [x + size, y + size], [x, y + size]]
  const h = [nw, ne, se, sw]
  const cut = (a: number, b: number) => Math.round((-a / (b - a)) * size)
  function crossing(i: number): Pair {
    if (i === 0) return [x + cut(nw, ne), y]
    if (i === 1) return [x + size, y + cut(ne, se)]
    if (i === 2) return [x + cut(sw, se), y + size]
    return [x, y + cut(nw, sw)]
  }
  const saddle = (nw < 0) === (se < 0) && (ne < 0) === (sw < 0)
  if (saddle && (nw * se >= ne * sw) !== (nw < 0)) {
    for (let i = nw < 0 ? 0 : 1; i < 4; i += 2) {
      output.push([[corners[i], crossing(i), crossing((i + 3) % 4)]])
    }
    return
  }
  const ring: Ring = []
  for (let i = 0; i < 4; i++) {
    if (h[i] < 0) ring.push(corners[i])
    if ((h[i] < 0) !== (h[(i + 1) % 4] < 0)) ring.push(crossing(i))
  }
  output.push([ring])
}

function extent(ring: Ring, axis: 0 | 1) {
  let low = Infinity, high = -Infinity
  for (const p of ring) {
    low = Math.min(low, p[axis])
    high = Math.max(high, p[axis])
  }
  return { low, high, center: (low + high) / 2 }
}

// A water area is a single outline. Split around islands instead of filling them.
function simpleShorelines(shape: Polygon, output: TerrainAreaV2['polygonMm'][], depth = 0) {
  const ring: TerrainAreaV2['polygonMm'] = []
  for (const point of shape[0]) {
    const x = Math.round(point[0]) + 0, y = Math.round(point[1]) + 0
    if (x !== ring.at(-1)?.x || y !== ring.at(-1)?.y) ring.push({ x, y })
  }
  if (ring[0]?.x === ring.at(-1)?.x && ring[0]?.y === ring.at(-1)?.y) ring.pop()
  // Never split a rounding sliver indefinitely. Match the minimum editable footprint.
  if (ring.length < 3 || polygonAreaMm2(ring) < minPatchAreaMm2) return
  if (shape.length === 1 && ring.length <= MAX_FLUID_POLYGON_POINTS && isSimplePolygonMm(ring)) {
    output.push(ring)
    if (output.length > maxPatches) throw new RangeError('水域碎片过多，请先平滑地形或调整水位。')
    return
  }
  if (depth >= 16) throw new RangeError(complexity)
  const { low: x, high: right } = extent(shape[0], 0)
  const { low: y, high: bottom } = extent(shape[0], 1)
  const axis = right - x >= bottom - y ? 0 : 1
  // Cutting through the median island avoids an unbalanced recursion on chains of islands.
  const cuts = (shape.length > 1 ? shape.slice(1) : shape).map(ring => extent(ring, axis).center).sort((a, b) => a - b)
  const mid = cuts[Math.floor(cuts.length / 2)]
  const boxes = axis === 0 ? [box(x, y, mid, bottom), box(mid, y, right, bottom)]
    : [box(x, y, right, mid), box(x, mid, right, bottom)]
  for (const clip of boxes) {
    for (const part of polygonClipping.intersection(shape, clip)) simpleShorelines(part, output, depth + 1)
  }
}

function shoreline(view: WorldViewV2, levelMm: number): TerrainAreaV2['polygonMm'][] {
  // Auto-sized views can contain mask extents. Never use them to size a public water polygon.
  const { heightfield } = view.floor
  const bounds = reliefBounds(view)
  const { x, y, width, height } = bounds
  if (!width || !height) return []
  const grid = terrainGrid({ boundsMm: bounds, heightfield })
  const heights = decodeHeightfieldRle(grid)
  const { cols, rows, cellSizeMm: size, originMm } = grid
  const stripes: MultiPolygon[] = []
  let crossings = 0
  for (let r = 0; r < rows - 1; r++) {
    const segments: Polygon[] = []
    const top = originMm.y + r * size
    for (let c = 0; c < cols - 1; c++) {
      const i = r * cols + c
      const a = heights[i] - levelMm, b = heights[i + 1] - levelMm
      const d = heights[i + cols] - levelMm, e = heights[i + cols + 1] - levelMm
      if (Math.min(a, b, d, e) >= 0) continue
      const left = originMm.x + c * size
      if (Math.max(a, b, d, e) < 0) {
        while (c + 2 < cols && heights[r * cols + c + 2] < levelMm && heights[(r + 1) * cols + c + 2] < levelMm) c++
        segments.push(box(left, top, originMm.x + (c + 1) * size, top + size))
      } else {
        if (++crossings > maxShoreCells) throw new RangeError(complexity)
        floodCell(segments, left, top, size, a, b, e, d)
      }
    }
    if (segments.length) stripes.push(segments)
  }
  if (!stripes.length) return []
  // Delay clipping until the complexity check has passed, then merge complete rows.
  for (let i = 0; i < stripes.length; i++) if (stripes[i].length > 1) stripes[i] = polygonClipping.union(stripes[i])
  let water = polygonClipping.intersection(polygonClipping.union(stripes[0], ...stripes.slice(1)), box(x, y, x + width, y + height))
  const existing: Polygon[] = view.terrainAreas.filter(a => a.kind === 'water').map(a => [a.polygonMm.map(p => [p.x, p.y])])
  if (existing.length) water = polygonClipping.difference(water, existing)
  const rings: TerrainAreaV2['polygonMm'][] = []
  for (const polygon of water) simpleShorelines(polygon, rings)
  return rings
}

/** Generate ordinary editable still-water polygons. Existing ponds and rivers keep their own levels. */
export function floodLowlands(view: WorldViewV2, levelMm: number, depthMm: number, bankWidthMm: number): Omit<TerrainAreaV2, 'id'>[] {
  if (view.audience !== 'player') throw new RangeError('请先按玩家视图过滤地图，再生成公开水域。')
  if (!Number.isSafeInteger(levelMm) || Math.abs(levelMm) > 50000 ||
    !Number.isSafeInteger(depthMm) || depthMm < 1 || depthMm > 100000 ||
    !Number.isSafeInteger(bankWidthMm) || bankWidthMm < 0 || bankWidthMm > 6000) throw new RangeError('水位、深度或岸坡宽度超出范围。')
  let rings: TerrainAreaV2['polygonMm'][]
  try {
    rings = shoreline(view, levelMm)
    // Fully masked pools would disappear on the next filtered pass and be added again.
    // Never trace a mask edge into the shoreline of a partially visible lake.
    if (view.privacyMasks.length) rings = rings.filter(createUnmaskedAreaTest(view.privacyMasks))
  } catch (error) {
    if (error instanceof RangeError) throw error
    throw new RangeError(complexity, { cause: error })
  }
  const surfaceElevationMm = view.floor.elevationMm + levelMm
  return rings.map(polygonMm => ({ floorId: view.floor.id, polygonMm, kind: 'water', material: 'water-stream',
    elevationMm: surfaceElevationMm - depthMm, priority: 0, visibility: 'public',
    fluid: { liquid: 'water', mode: 'still', bank: 'auto', surfaceElevationMm, depthMm, bankWidthMm } }))
}
