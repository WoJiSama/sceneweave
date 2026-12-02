import type { ExecutionBudget } from '../budget/task-budget.js'
import { distanceToSegment, pointInPolygon } from '../geometry/geometry.js'
import { createTerrainRelief, reliefBounds, TERRAIN_RELIEF_GRID_LIMIT } from '../geometry/terrain-relief.js'
import type { BoundsMm, PointMm } from '../model/scene.js'
import { terrainValueNoise } from './field.js'

export interface ReliefClearance { a: PointMm; b: PointMm; radiusMm: number }

const smooth = (n: number) => { const t = Math.max(0, Math.min(1, n)); return t * t * (3 - 2 * t) }

/** Round exposed shoulders, with a fixed shelf around planned routes and measured points. */
export function rockPlateauRelief(outline: PointMm[], elevationMm: number, seed: string, clearances: readonly ReliefClearance[],
  meter: ExecutionBudget, floorBounds?: BoundsMm, lowerAt?: (point: PointMm) => number) {
  const box = reliefBounds(outline), span = Math.min(box.width, box.height)
  if (span < 1400 || elevationMm < 250) return
  const shoulder = Math.max(750, Math.min(4300, span * .27))
  const height = Math.min(1650, span * .16, elevationMm * .25)
  const cell = Math.max(800, Math.max(box.width, box.height) / 61, Math.min(1260, shoulder * .48))
  const collar = cell * Math.SQRT2 + 2
  const pins = clearances.filter(({ a, b, radiusMm }) => {
    const reach = radiusMm + collar + shoulder
    return Math.min(a.x, b.x) <= box.x + box.width + reach && Math.max(a.x, b.x) >= box.x - reach
      && Math.min(a.y, b.y) <= box.y + box.height + reach && Math.max(a.y, b.y) >= box.y - reach
  })
  const spans = outline.map((point, i) => [point, outline[(i + 1) % outline.length]] as const).filter(([a, b]) => {
    if (!floorBounds) return true
    const { x, y, width, height } = floorBounds
    return !(a.x === b.x && (a.x === x || a.x === x + width) || a.y === b.y && (a.y === y || a.y === y + height))
  })
  const terraces = new Map([...new Set(spans.flatMap(edge => edge))].map(p => [p, lowerAt ? Math.max(0, elevationMm - lowerAt(p)) : 0]))
  const edges = spans.map(([a, b]) => ({ a, dx: b.x - a.x, dy: b.y - a.y, length: (b.x - a.x) ** 2 + (b.y - a.y) ** 2,
    dropA: terraces.get(a)!, dropB: terraces.get(b)! })).filter(edge => edge.length > 0)
  const count = (width: number) => Math.min(TERRAIN_RELIEF_GRID_LIMIT, Math.ceil(width / cell) + 1)
  const gridNodes = count(box.width) * count(box.height)
  meter.charge({ gridNodes, fieldEvaluations: gridNodes * (outline.length + edges.length + pins.length + 3) })
  return createTerrainRelief(box, p => {
    const setback = pins.reduce((nearest, row) => Math.min(nearest, distanceToSegment(p, row.a, row.b) - row.radiusMm), Infinity)
    const free = smooth((setback - collar) / Math.max(cell, shoulder * .56))
    if (!free) return 0
    const inside = pointInPolygon(p, outline)
    let rim = Infinity, drop = 0
    for (const { a, dx, dy, length, dropA, dropB } of edges) {
      const x = p.x - a.x, y = p.y - a.y
      const t = Math.min(1, Math.max(0, (x * dx + y * dy) / length))
      const distance = Math.hypot(x - t * dx, y - t * dy)
      if (distance >= rim) continue
      rim = distance; drop = dropA + (dropB - dropA) * t
    }
    const fold = terrainValueNoise(seed, 'plateau folds', p.x / (shoulder * 2.1), p.y / (shoulder * 1.7))
    const seam = terrainValueNoise(seed, 'plateau ledges', p.x / (shoulder * .92), p.y / (shoulder * 1.3))
    const grain = terrainValueNoise(seed, 'plateau weathering', p.x / 880, p.y / 1060)
    const apron = Math.min(2550, drop * (.74 + .13 * fold + .07 * seam))
    const crest = inside ? smooth((rim - (.12 + fold * .15) * shoulder) / (shoulder * (.78 + seam * .26))) : 0
    return free * (height * crest * (.56 + fold * .43 + seam * .24 + grain * .09)
      - (1 - crest) * Math.max(apron, height * (.24 + .25 * seam + .13 * fold)))
  }, cell)
}
