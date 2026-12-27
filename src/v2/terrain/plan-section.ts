import clipping, { type MultiPolygon, type Pair, type Polygon } from 'polygon-clipping'
import {
  isMapGround, measurePathDeckMm, pointInResolvedMask, propJointFootprintsMm, type PlanHostSection, type PointMm,
  type ResolvedPlanViewSlice, type WorldViewV2,
} from '@sceneweave/core'
import { geologyForView, planPatchOutlines } from './geology.js'

/** First ring is the outer boundary, remaining rings are holes. */
export type PlanFootprint = PointMm[][]
const pair = (p: PointMm): Pair => [Math.round(p.x), Math.round(p.y)]
const polygon = (points: PointMm[]): Polygon => [points.map(pair)]
function footprints(polygons: MultiPolygon): PlanFootprint[] {
  return polygons.map(rings => rings.map(ring => ring.map(([x, y]) => ({ x: Math.round(x), y: Math.round(y) }))))
}

/** Display only. The tactical LOS cut stays at its own fixed eye height.
 * A prepared view can resolve other hosts even if their layer is hidden. */
export function planDisplaySection(view: WorldViewV2, section: PlanHostSection) {
  const geology = geologyForView(view)
  const { terrainFloorId: id, elevationMm: h, excavationIds } = section
  return { polygons: footprints(geology.solidSlice(id, h, 'solid', excavationIds)), segments: geology.section(id, h, excavationIds) }
}

function rectangle(center: PointMm, width: number, depth: number, rotation: number) {
  const c = Math.cos(rotation) / 2, s = Math.sin(rotation) / 2
  return polygon([[-width, -depth], [width, -depth], [width, depth], [-width, depth]]
    .map(([x, y]) => ({ x: center.x + x * c - y * s, y: center.y + y * c + x * s })))
}

function merge(polygons: Polygon[]): MultiPolygon {
  if (!polygons.length) return []
  let batch: MultiPolygon = polygons
  while (batch.length > 64) {
    const next: MultiPolygon = []
    for (let i = 0; i < batch.length; i += 64) next.push(...clipping.union(batch[i], ...batch.slice(i + 1, i + 64)))
    if (next.length >= batch.length) break
    batch = next
  }
  return clipping.union(batch[0], ...batch.slice(1))
}

const outlines = new WeakMap<WorldViewV2, PlanFootprint[]>()
/** Vertical coverage, independent of light direction, zoom and editor marks.
 * No map rectangle, including on legacy indoor storeys. */
export function planLayerFootprints(view: WorldViewV2): readonly PlanFootprint[] {
  const cached = outlines.get(view)
  if (cached) return cached
  const patches = view.floor.terrainDomain === 'patches'
  const shapes: Polygon[] = patches ? planPatchOutlines(view).map(rings => rings.map(r => r.map(pair))) : []
  for (const area of view.terrainAreas) if (!patches || area.kind === 'water') shapes.push(polygon(area.polygonMm))
  for (const room of view.rooms) shapes.push(polygon(room.polygonMm))
  for (const { startMm: a, endMm: b, thicknessMm } of view.walls) {
    shapes.push(rectangle({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      Math.hypot(b.x - a.x, b.y - a.y), thicknessMm, Math.atan2(b.y - a.y, b.x - a.x)))
  }
  for (const path of view.paths) {
    const deck = measurePathDeckMm(path)
    if (!deck) continue
    for (let i = 1; i < deck.corners.length; i++) {
      const a = deck.corners[i - 1], b = deck.corners[i]
      shapes.push(polygon([a.left, a.right, b.right, b.left]))
    }
  }
  for (const prop of view.props) {
    const scale = prop.scale ?? 1
    if (prop.joint) shapes.push(...propJointFootprintsMm(prop).map(polygon))
    else shapes.push(rectangle(prop.positionMm, prop.sizeMm.width * scale, prop.sizeMm.depth * scale, prop.rotationDeg * Math.PI / 180))
  }
  for (const { shape, centerMm, rotationDeg } of view.enclosures ?? []) {
    if (shape.kind === 'dome') shapes.push(polygon(Array.from({ length: 48 }, (_, i) => ({
      x: centerMm.x + shape.radiusMm * Math.cos(i * Math.PI / 24), y: centerMm.y + shape.radiusMm * Math.sin(i * Math.PI / 24),
    }))))
    else shapes.push(rectangle(centerMm, shape.widthMm, shape.kind === 'vault' ? shape.lengthMm : shape.depthMm, rotationDeg * Math.PI / 180))
  }
  const result = footprints(merge(shapes))
  outlines.set(view, result)
  return result
}

/** An authored ground board is opaque when visible, but casting the whole
 * board onto an underground room would obscure the actual structures. */
export function planCueFootprints(view: WorldViewV2) {
  if (view.floor.terrainDomain === 'patches') return planLayerFootprints(view)
  const terrainAreas = view.terrainAreas.filter(area => area.groundSupport || !isMapGround(area, view.floor))
  return planLayerFootprints(terrainAreas.length === view.terrainAreas.length ? view : { ...view, terrainAreas })
}

const occluders = new WeakMap<ResolvedPlanViewSlice, readonly PlanFootprint[]>()
export function planUpperFootprints(slice: ResolvedPlanViewSlice): readonly PlanFootprint[] {
  const cached = occluders.get(slice)
  if (cached) return cached
  const upper = slice.layers.filter(l => l.role === 'above-solid').map(l => planLayerFootprints(l.view))
  const result = upper.length < 2 ? upper[0] ?? [] : footprints(merge(upper.flat().map(shape => shape.map(r => r.map(pair)))))
  occluders.set(slice, result)
  return result
}

export function isPlanPointOccluded(slice: ResolvedPlanViewSlice | undefined, point: PointMm) {
  return !!slice?.hasUpperSolids && planUpperFootprints(slice).some(([outerMm, ...holesMm]) =>
    pointInResolvedMask({ outerMm, holesMm, id: '', floorId: slice.activeFloorId }, point))
}
