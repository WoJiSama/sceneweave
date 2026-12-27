import clipping, { type MultiPolygon, type Polygon } from 'polygon-clipping'
import { pointInResolvedMask } from '../audience.js'
import { hasNonZeroHeightfield, type PointMm, type TerrainAreaV2, type WorldViewV2 } from '../world.js'
import type { DerivedRelationRecordV2, ResolvedRelationsConfigV2 } from './types.js'
import { getFluidSurfaceElevationMm, type DerivedFallV2, type DerivedWaterRegionV2, type WaterPolygonV2 } from './water-types.js'

export type WaterBounds = { minX: number; maxX: number; minY: number; maxY: number }
export const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
export const compareWaterPoint = (a: PointMm, b: PointMm) => a.x - b.x || a.y - b.y
export const sameWaterPoint = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y
export const waterKey = (kind: string, components: unknown[]) => `${kind}:${JSON.stringify(components)}`

export function waterBounds(points: readonly PointMm[]): WaterBounds {
  const limits = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
  for (const { x, y } of points) {
    limits.minX = Math.min(limits.minX, x)
    limits.maxX = Math.max(limits.maxX, x)
    limits.minY = Math.min(limits.minY, y)
    limits.maxY = Math.max(limits.maxY, y)
  }
  return limits
}

export function overlapsWaterBounds(a: WaterBounds, b: WaterBounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

/** Query only nearby planar polygons. Broad sheets take one slot instead of occupying every bin. */
export function indexWaterBounds<T extends { bounds: WaterBounds }>(entries: readonly T[]) {
  const stride = 8000
  const wide: T[] = [], columns = new Map<number, Map<number, T[]>>()
  const slots = ({ minX, minY, maxX, maxY }: WaterBounds) =>
    [Math.floor(minX / stride), Math.floor(minY / stride), Math.floor(maxX / stride), Math.floor(maxY / stride)] as const
  for (const entry of entries) {
    const [left, top, right, bottom] = slots(entry.bounds)
    if ((right - left + 1) * (bottom - top + 1) > 32) { wide.push(entry); continue }
    for (let x = left; x <= right; x++) {
      let column = columns.get(x)
      if (!column) columns.set(x, column = new Map())
      for (let y = top; y <= bottom; y++) {
        const cell = column.get(y)
        if (cell) cell.push(entry)
        else column.set(y, [entry])
      }
    }
  }
  const query = (bounds: WaterBounds): T[] => {
    const [left, top, right, bottom] = slots(bounds)
    if ((right - left + 1) * (bottom - top + 1) > 64) return entries.filter(entry => overlapsWaterBounds(entry.bounds, bounds))
    const nearby = new Set(wide.filter(entry => overlapsWaterBounds(entry.bounds, bounds)))
    for (let x = left; x <= right; x++) {
      const column = columns.get(x)
      if (!column) continue
      for (let y = top; y <= bottom; y++) {
        for (const entry of column.get(y) ?? []) if (overlapsWaterBounds(entry.bounds, bounds)) nearby.add(entry)
      }
    }
    return [...nearby]
  }
  function visitInside(items: readonly T[], x: number, y: number, visit: (entry: T) => void) {
    for (let i = 0; i < items.length; i++) {
      const entry = items[i]
      const { minX, minY, maxX, maxY } = entry.bounds
      if (x >= minX && x <= maxX && y >= minY && y <= maxY) visit(entry)
    }
  }
  // Terrain probes tend to stay in one cell for many samples. Keep only
  // the bucket, never a point result, and preserve local-before-wide order.
  let lastX = NaN, lastY = NaN, cell: T[] | undefined
  function atPoint({ x, y }: PointMm, visit: (entry: T) => void) {
    if (entries.length < 8) return visitInside(entries, x, y, visit)
    const col = Math.floor(x / stride), row = Math.floor(y / stride)
    if (col !== lastX || row !== lastY) {
      lastX = col
      lastY = row
      cell = columns.get(col)?.get(row)
    }
    if (cell) visitInside(cell, x, y, visit)
    if (wide.length) visitInside(wide, x, y, visit)
  }
  return Object.assign(query, { atPoint })
}

export function clipWaterPolygon({ outerMm, holesMm }: WaterPolygonV2): Polygon {
  return [outerMm, ...holesMm].map(ring => ring.map(({ x, y }) => [x, y]))
}

export function waterRingArea(points: readonly PointMm[]): number {
  if (points.length < 3) return 0
  const { x, y } = points[0]
  let twice = 0
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1]
    twice += (a.x - x) * (b.y - y) - (a.y - y) * (b.x - x)
  }
  return twice / 2
}

function openCanonicalRing(raw: Polygon[number], hole: boolean): PointMm[] {
  const points: PointMm[] = []
  for (const [x, y] of raw) {
    const point = roundBoundaryPoint({ x, y })
    if (!points.length || !sameWaterPoint(point, points[points.length - 1])) points.push(point)
  }
  if (points.length > 1 && sameWaterPoint(points[0], points[points.length - 1])) points.pop()
  const area = waterRingArea(points)
  if (!area) return []
  if (hole === (area > 0)) points.reverse()
  let origin = 0
  for (let i = 1; i < points.length; i++) if (compareWaterPoint(points[i], points[origin]) < 0) origin = i
  return origin ? points.slice(origin).concat(points.slice(0, origin)) : points
}

export function waterPolygons(data: MultiPolygon): WaterPolygonV2[] {
  return data.flatMap(([outer, ...holes]) => {
    const outerMm = openCanonicalRing(outer, false)
    if (!outerMm.length) return []
    const holesMm = holes.map(ring => openCanonicalRing(ring, true)).filter(ring => ring.length)
      .sort((a, b) => compareWaterPoint(a[0], b[0]))
    return [{ outerMm, holesMm }]
  }).sort((a, b) => compareWaterPoint(a.outerMm[0], b.outerMm[0]))
}

type Source = {
  area: TerrainAreaV2
  level: number
  liquid: DerivedWaterRegionV2['liquid']
  shape: MultiPolygon
  bounds: WaterBounds
  rank: number
}
type FragmentShape = { polygon: WaterPolygonV2; raw: Polygon }
type Fragment = FragmentShape & { source: Source; parent: number; region?: DerivedWaterRegionV2 }
type Face = { fragment: number; start: PointMm; end: PointMm; cuts: PointMm[] }
type Side = { at: number; point: PointMm; open: boolean; face: Face; forward: boolean }
type Shared = { a: PointMm; b: PointMm; left?: number; right?: number }
type EdgeLine = { ux: number; uy: number; offset: number; events: Side[] }
const ROUND_EPSILON = .00001

function roundBoundaryPoint(point: PointMm): PointMm {
  return { x: Math.round(point.x + 1e-7) || 0, y: Math.round(point.y + 1e-7) || 0 }
}

/** Split collinear faces at all endpoints, even when only one side contains a vertex. */
function waterEdges(fragments: Fragment[]): Shared[] {
  if (!fragments.length) return []
  const origin = fragments[0].polygon.outerMm[0]
  const lines = new Map<string, EdgeLine[]>()
  const faces: Face[][][] = fragments.map(() => [])
  for (const [fragment, entry] of fragments.entries()) {
    for (const [ringIndex, raw] of entry.raw.entries()) {
      const ring = raw.map(([x, y]) => ({ x, y }))
      if ((waterRingArea(ring) > 0) === (ringIndex > 0)) ring.reverse()
      const boundary: Face[] = []
      faces[fragment].push(boundary)
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length]
        const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
        if (length < ROUND_EPSILON) continue
        // Both sides of a clipped diagonal share the original line before
        // their intersection vertices are rounded to the millimetre grid.
        const sign = Math.abs(dx) > ROUND_EPSILON ? Math.sign(dx) : Math.sign(dy)
        const ux = dx * sign / length, uy = dy * sign / length
        const offset = ux * (a.y - origin.y) - uy * (a.x - origin.x)
        const direction = Math.round(Math.atan2(uy, ux) * 1e8), order = Math.round(offset * 1e4)
        let line: EdgeLine | undefined
        for (let d = -1; d <= 1 && !line; d++) for (let o = -1; o <= 1 && !line; o++) {
          line = lines.get(`${direction + d}/${order + o}`)?.find(candidate =>
            Math.abs(candidate.ux * uy - candidate.uy * ux) < 1e-9 && Math.abs(candidate.offset - offset) < ROUND_EPSILON)
        }
        if (!line) {
          line = { ux, uy, offset, events: [] }
          const key = `${direction}/${order}`, similar = lines.get(key)
          if (similar) similar.push(line)
          else lines.set(key, [line])
        }
        const face: Face = { fragment, start: a, end: b, cuts: [] }, forward = sign > 0
        boundary.push(face)
        const first = forward ? a : b, last = forward ? b : a
        const at = (p: PointMm) => line!.ux * (p.x - origin.x) + line!.uy * (p.y - origin.y)
        line.events.push({ at: at(first), point: first, open: true, face, forward },
          { at: at(last), point: last, open: false, face, forward })
      }
    }
  }
  const spans: Shared[] = []
  const splitPolygons = new Set<number>()
  const split = (face: Face, point: PointMm) => {
    if (Math.hypot(point.x - face.start.x, point.y - face.start.y) < ROUND_EPSILON ||
      Math.hypot(point.x - face.end.x, point.y - face.end.y) < ROUND_EPSILON) return
    face.cuts.push(point)
    splitPolygons.add(face.fragment)
  }
  for (const group of lines.values()) for (const { events: edges } of group) {
    edges.sort((a, b) => a.at - b.at)
    const left = new Set<Face>(), right = new Set<Face>()
    for (let i = 0; i < edges.length;) {
      const { at, point } = edges[i]
      do {
        const edge = edges[i++], side = edge.forward ? left : right
        if (edge.open) side.add(edge.face)
        else side.delete(edge.face)
      } while (i < edges.length && edges[i].at - at < ROUND_EPSILON)
      if (i < edges.length && (left.size || right.size)) {
        const end = edges[i].point
        const a = roundBoundaryPoint(point), b = roundBoundaryPoint(end)
        const l = left.values().next().value, r = right.values().next().value
        if (l && r) {
          split(l, point)
          split(l, end)
          split(r, point)
          split(r, end)
        }
        if (!sameWaterPoint(a, b)) spans.push({ a, b, left: l?.fragment, right: r?.fragment })
      }
    }
  }
  for (const fragment of splitPolygons) {
    const rings = faces[fragment].map(ring => ring.flatMap(({ start, cuts }) => {
      cuts.sort((a, b) => Math.hypot(a.x - start.x, a.y - start.y) - Math.hypot(b.x - start.x, b.y - start.y))
      return [start, ...cuts].map(({ x, y }) => [x, y] as [number, number])
    }))
    const [polygon] = waterPolygons([rings])
    if (polygon) fragments[fragment].polygon = polygon
  }
  return spans
}

function compareSource(a: Source, b: Source) {
  return b.area.priority - a.area.priority || b.level - a.level || compareId(a.area.id, b.area.id)
}

function canJoin(a: Source, b: Source, automatic: boolean, requireSameLevel: boolean) {
  if (a.liquid !== b.liquid || requireSameLevel && a.level !== b.level) return false
  if (a === b) return true
  const group = a.area.bakedWaterGroup, otherGroup = b.area.bakedWaterGroup
  // Fixed membership limits the relation. Priority clipping still sees every
  // visible source, including a new source painted over a fixed group.
  if (group !== undefined || otherGroup !== undefined) return group === otherGroup
  return automatic && a.area.autoWaterMerge !== false && b.area.autoWaterMerge !== false
}

const sourceShapes = new WeakMap<PointMm[], { key: string; shape: MultiPolygon }>()
const sourceFragments = new WeakMap<MultiPolygon, { cuts: MultiPolygon[]; fragments: FragmentShape[] }>()
const resultsByOutline = new WeakMap<PointMm[], {
  key: string; result: { waterRegions: DerivedWaterRegionV2[]; falls: DerivedFallV2[]; records: DerivedRelationRecordV2[] }
}>()

function visibleSources(view: WorldViewV2) {
  const hidden = new Set(view.layers?.filter(layer => !layer.visible).map(layer => layer.id))
  return view.terrainAreas.filter(area => area.kind === 'water' && area.floorId === view.floor.id && area.polygonMm.length >= 3
    && (!area.layerId || !hidden.has(area.layerId)) && (view.audience !== 'player' || area.visibility === 'public'))
    .sort((a, b) => compareId(a.id, b.id))
}

function prepareSources(view: WorldViewV2, visible: readonly TerrainAreaV2[], levels: readonly number[]) {
  const masks = (view.audience === 'player' ? view.privacyMasks : []).map(mask => ({
    bounds: waterBounds(mask.outerMm), shape: clipWaterPolygon(mask),
  }))
  const masksNear = indexWaterBounds(masks)
  const sources = visible.flatMap((area, index) => {
    const bounds = waterBounds(area.polygonMm)
    const nearby = masksNear(bounds)
    const cuts = nearby.map(mask => mask.shape)
    const key = JSON.stringify([area.polygonMm, cuts])
    let cached = sourceShapes.get(area.polygonMm)
    if (cached?.key !== key) {
      const polygon = clipWaterPolygon({ outerMm: area.polygonMm, holesMm: [] })
      cached = { key, shape: cuts.length ? clipping.difference(polygon, ...cuts) : [polygon] }
      sourceShapes.set(area.polygonMm, cached)
    }
    const { shape } = cached
    if (!shape.length) return []
    return [{ area, bounds, shape, level: levels[index], rank: 0, liquid: area.fluid?.liquid ?? 'water' as const }]
  }).sort(compareSource)
  sources.forEach((source, rank) => { source.rank = rank })
  return sources
}

function joinedFragments(sources: Source[], nearby: (bounds: WaterBounds) => Source[]): Fragment[] {
  return sources.flatMap(source => {
    const upper = nearby(source.bounds).filter(other => other.rank < source.rank
      && other.bounds.minX < source.bounds.maxX && other.bounds.maxX > source.bounds.minX
      && other.bounds.minY < source.bounds.maxY && other.bounds.maxY > source.bounds.minY).sort(compareSource)
    const cuts = upper.map(other => other.shape)
    let cached = sourceFragments.get(source.shape)
    if (cached?.cuts.length !== cuts.length || cuts.some((cut, i) => cut !== cached?.cuts[i])) {
      const shape = cuts.length ? clipping.difference(source.shape, ...cuts) : source.shape
      const fragments = shape.flatMap(raw => waterPolygons([raw]).map(polygon => ({ raw, polygon })))
        .sort((a, b) => compareWaterPoint(a.polygon.outerMm[0], b.polygon.outerMm[0]))
      cached = { cuts, fragments }
      if (cuts.length <= 32) sourceFragments.set(source.shape, cached)
    }
    return cached.fragments.map(fragment => ({ source, ...fragment, parent: 0 }))
  }).map((fragment, parent) => ({ ...fragment, parent }))
}

function components(fragments: Fragment[], edges: readonly Shared[], automatic: boolean) {
  function root(i: number): number {
    while (i !== fragments[i].parent) {
      fragments[i].parent = fragments[fragments[i].parent].parent
      i = fragments[i].parent
    }
    return i
  }
  for (const { left, right } of edges) {
    if (left === undefined || right === undefined || !canJoin(fragments[left].source, fragments[right].source, automatic, true)) continue
    const a = root(left), b = root(right)
    fragments[Math.max(a, b)].parent = Math.min(a, b)
  }
  const groups = new Map<number, Fragment[]>()
  for (const [i, fragment] of fragments.entries()) {
    const key = root(i), group = groups.get(key)
    if (group) group.push(fragment)
    else groups.set(key, [fragment])
  }
  return groups.values()
}

function buildRegion(group: Fragment[], nearby: (bounds: WaterBounds) => Source[], automatic: boolean) {
  const source = group[0].source
  const shapes = group.map(fragment => fragment.raw)
  const islands = shapes.length > 1 ? clipping.union(shapes[0], ...shapes.slice(1)) : shapes
  const polygons = waterPolygons(islands)
  const mapped = new Map<Source, WaterPolygonV2[]>()
  for (const { source, polygon } of group) {
    const existing = mapped.get(source)
    if (existing) existing.push(polygon)
    else mapped.set(source, [polygon])
  }
  const contributing = new Set(mapped.keys())
  for (const polygon of polygons) {
    for (const other of nearby(waterBounds(polygon.outerMm))) {
      if (!contributing.has(other) && canJoin(source, other, automatic, true) && clipping.intersection(islands, other.shape).length) contributing.add(other)
    }
  }
  const sourceIds = [...contributing].map(item => item.area.id).sort(compareId)
  const id = `derived:${waterKey('water-region', [source.area.floorId, sourceIds, polygons[0].outerMm[0]])}`
  const region: DerivedWaterRegionV2 = {
    id, floorId: source.area.floorId, sourceIds, liquid: source.liquid, surfaceElevationMm: source.level, polygons,
    fragments: [...mapped].sort(([a], [b]) => compareId(a.area.id, b.area.id)).map(([source, polygons]) => ({
      sourceId: source.area.id, ...(source.area.packId !== undefined && { packId: source.area.packId }), polygons,
    })),
    shores: [],
  }
  for (const fragment of group) fragment.region = region
  return region
}

type FallEdge = { start: PointMm; end: PointMm; high: Fragment; low: Fragment }
const waterNormal = (a: PointMm, b: PointMm) => {
  const l = Math.hypot(b.x - a.x, b.y - a.y)
  return { x: (b.y - a.y) / l, y: (a.x - b.x) / l }
}

function naturalEdge(view: WorldViewV2, a: PointMm, b: PointMm) {
  const { x, y, width, height } = view.boundsMm
  if ((a.x === b.x && (a.x === x || a.x === x + width)) || (a.y === b.y && (a.y === y || a.y === y + height))) return false
  if (view.audience !== 'player' || !view.privacyMasks.length) return true
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  const normal = waterNormal(a, b)
  return !view.privacyMasks.some(mask => [-2, 0, 2].some(offset =>
    pointInResolvedMask(mask, { x: middle.x + offset * normal.x, y: middle.y + offset * normal.y })))
}

function fallChains(edges: FallEdge[]) {
  const remaining = new Set(edges.sort((a, b) => compareWaterPoint(a.start, b.start) || compareWaterPoint(a.end, b.end)))
  const byStart = new Map<string, FallEdge[]>(), incoming = new Set<string>()
  const pointKey = ({ x, y }: PointMm) => JSON.stringify([x, y])
  for (const edge of remaining) {
    const start = pointKey(edge.start)
    const next = byStart.get(start)
    if (next) next.push(edge)
    else byStart.set(start, [edge])
    incoming.add(pointKey(edge.end))
  }
  const starts = [...remaining].filter(edge => !incoming.has(pointKey(edge.start)))
  const chains: FallEdge[][] = []
  for (const start of [...starts, ...remaining]) {
    if (!remaining.delete(start)) continue
    const chain = [start]
    let end = start.end
    while (true) {
      const next = byStart.get(pointKey(end))?.find(edge => remaining.has(edge))
      if (!next) break
      remaining.delete(next)
      chain.push(next)
      end = next.end
    }
    chains.push(chain)
  }
  return chains
}

function buildFalls(edges: FallEdge[]): DerivedFallV2[] {
  return fallChains(edges).map(chain => {
    const { start, end, high, low } = chain[0]
    const highRegion = high.region!, lowRegion = low.region!
    const topElevationMm = high.source.level, bottomElevationMm = low.source.level
    const foamWidthMm = Math.min(900, Math.max(170, Math.round((topElevationMm - bottomElevationMm) * 0.65)))
    const strips = chain.map(({ start, end }) => {
      const { x, y } = waterNormal(start, end)
      return clipWaterPolygon({ outerMm: [start, end, { x: end.x + x * foamWidthMm, y: end.y + y * foamWidthMm },
        { x: start.x + x * foamWidthMm, y: start.y + y * foamWidthMm }], holesMm: [] })
    })
    const foam = clipping.intersection(clipping.union(strips[0], ...strips.slice(1)), lowRegion.polygons.map(clipWaterPolygon))
    const id = `derived:${waterKey('waterfall', [highRegion.id, lowRegion.id, high.source.area.id, low.source.area.id, start])}`
    return { id, floorId: highRegion.floorId, liquid: highRegion.liquid, highRegionId: highRegion.id, lowRegionId: lowRegion.id,
      highSourceId: high.source.area.id, lowSourceId: low.source.area.id, topElevationMm, bottomElevationMm,
      pointsMm: [start, ...chain.map(edge => edge.end)], downstreamUnit: waterNormal(start, end),
      foamWidthMm, foamPolygons: waterPolygons(foam), packId: high.source.area.packId }
  })
}

export function resolveWaterRelations(view: WorldViewV2, config: ResolvedRelationsConfigV2) {
  const waterRegions: DerivedWaterRegionV2[] = [], falls: DerivedFallV2[] = [], records: DerivedRelationRecordV2[] = []
  const result = { waterRegions, falls, records }
  if (!config.enabled) return result
  const visible = visibleSources(view)
  const automatic = config.autoWaterMerge
  if (!visible.length || !automatic && !visible.some(area => area.bakedWaterGroup !== undefined)) return result
  const sculpted = hasNonZeroHeightfield(view.floor.heightfield)
  const levels = visible.map(area => getFluidSurfaceElevationMm(view, area, sculpted))
  const key = JSON.stringify([view.audience, view.sourceId, view.floor.id, view.boundsMm, automatic,
    view.audience === 'player' ? view.privacyMasks : [],
    visible.map((area, i) => [area.id, area.packId, area.priority, area.autoWaterMerge, area.bakedWaterGroup,
      area.fluid?.liquid, levels[i], area.polygonMm])])
  const sourceOutline = visible[0].polygonMm
  const cached = resultsByOutline.get(sourceOutline)
  if (key === cached?.key) return cached.result
  const sources = prepareSources(view, visible, levels)
  const nearby = indexWaterBounds(sources)
  const fragments = joinedFragments(sources, nearby)
  const edges = waterEdges(fragments)
  for (const group of components(fragments, edges, automatic)) {
    const region = buildRegion(group, nearby, automatic)
    waterRegions.push(region)
    if (region.sourceIds.length > 1) records.push({ key: region.id.slice(8), kind: 'water-merge',
      entityId: region.id, sourceIds: region.sourceIds, intentOwner: { kind: 'terrain', id: region.sourceIds[0] } })
  }
  const fallGroups = new Map<string, FallEdge[]>()
  for (const { a, b, left, right } of edges) {
    if (!naturalEdge(view, a, b)) continue
    const l = left === undefined ? undefined : fragments[left]
    const r = right === undefined ? undefined : fragments[right]
    if (!l || !r) {
      const shore = l ?? r
      if (shore?.region) shore.region.shores.push({ startMm: l ? a : b, endMm: l ? b : a, sourceId: shore.source.area.id })
      continue
    }
    if (!canJoin(l.source, r.source, automatic, false) || l.source.level === r.source.level) continue
    const high = l.source.level > r.source.level ? l : r, low = high === l ? r : l
    const key = waterKey('fall-edge', [high.region!.id, low.region!.id, high.source.area.id, low.source.area.id])
    const edge = { start: high === l ? a : b, end: high === l ? b : a, high, low }
    const group = fallGroups.get(key)
    if (group) group.push(edge)
    else fallGroups.set(key, [edge])
  }
  for (const group of fallGroups.values()) for (const fall of buildFalls(group)) {
    falls.push(fall)
    records.push({ key: fall.id.slice(8), kind: 'waterfall', entityId: fall.id, sourceIds: [fall.highSourceId, fall.lowSourceId],
      intentOwner: { kind: 'terrain', id: fall.highSourceId } })
  }
  resultsByOutline.set(sourceOutline, { key, result })
  return result
}
