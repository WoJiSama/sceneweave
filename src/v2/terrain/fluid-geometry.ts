import { measureFluidCenterlineMm, type BoundsMm, type FluidCenterlineSegmentMm, type PointMm } from '@sceneweave/core'
import { smoothstep } from './heightfield.js'

export const clamp01 = (value: number) => Math.max(0, Math.min(1, value))
export const smoothstep01 = (value: number) => smoothstep(clamp01(value))
export const dot = (a: PointMm, b: PointMm) => a.x * b.x + a.y * b.y
export const cross = (a: PointMm, b: PointMm) => a.x * b.y - a.y * b.x
export const difference = (a: PointMm, b: PointMm): PointMm => ({ x: a.x - b.x, y: a.y - b.y })
export const advance = (p: PointMm, direction: PointMm, distance: number): PointMm => ({ x: p.x + direction.x * distance, y: p.y + direction.y * distance })
export const modulo = (n: number, range: number) => ((n % range) + range) % range
export const mix = (a: number, b: number, t: number) => a + (b - a) * t

export function mixPoint(a: PointMm, b: PointMm, t: number): PointMm {
  return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) }
}

export function unit(value: PointMm): PointMm {
  const length = Math.hypot(value.x, value.y)
  return length ? { x: value.x / length, y: value.y / length } : value
}

export function segmentBounds(a: PointMm, b: PointMm): BoundsMm {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

export function padBounds({ x, y, width, height }: BoundsMm, margin: number): BoundsMm {
  return { x: x - margin, y: y - margin, width: width + margin * 2, height: height + margin * 2 }
}

export function pointBounds({ x, y }: PointMm, margin = 0): BoundsMm {
  return { x: x - margin, y: y - margin, width: margin * 2, height: margin * 2 }
}

export function overlaps(a: BoundsMm, b: BoundsMm): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
}

function distanceToBoundsSquared(p: PointMm, b: BoundsMm): number {
  const x = Math.max(b.x - p.x, p.x - (b.x + b.width), 0)
  const y = Math.max(b.y - p.y, p.y - (b.y + b.height), 0)
  return x * x + y * y
}

interface SpatialItem<T> { value: T; bounds: BoundsMm }
type SpatialNode<T> = { bounds: BoundsMm } & ({ items: SpatialItem<T>[] } | { left: SpatialNode<T>; right: SpatialNode<T> })

function enclosingBounds<T>(items: readonly SpatialItem<T>[]): BoundsMm {
  let x = Infinity, y = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const { bounds: box } of items) {
    x = Math.min(x, box.x)
    y = Math.min(y, box.y)
    maxX = Math.max(maxX, box.x + box.width)
    maxY = Math.max(maxY, box.y + box.height)
  }
  return inclusiveBounds(x, y, maxX, maxY)
}

/** Index a polygon without first constructing its edges or their tree. */
export function ringBounds(points: readonly PointMm[]): BoundsMm {
  let x = Infinity, y = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of points) {
    x = Math.min(x, p.x)
    y = Math.min(y, p.y)
    maxX = Math.max(maxX, p.x)
    maxY = Math.max(maxY, p.y)
  }
  return inclusiveBounds(x, y, maxX, maxY)
}

function inclusiveBounds(x: number, y: number, maxX: number, maxY: number): BoundsMm {
  // Subtracting a negative origin and adding it back can round an outer
  // edge inward. The tree must include the same edge points as the grid.
  const width = maxX - x, height = maxY - y
  return { x, y, width: x + width < maxX ? width + width * Number.EPSILON : width,
    height: y + height < maxY ? height + height * Number.EPSILON : height }
}

function buildNode<T>(items: SpatialItem<T>[], sortedOnX?: boolean): SpatialNode<T> {
  const bounds = enclosingBounds(items)
  if (items.length <= 8) return { bounds, items }
  const horizontal = bounds.width >= bounds.height
  if (horizontal !== sortedOnX) {
    items.sort(horizontal
      ? ({ bounds: a }, { bounds: b }) => a.x + a.width / 2 - (b.x + b.width / 2)
      : ({ bounds: a }, { bounds: b }) => a.y + a.height / 2 - (b.y + b.height / 2))
  }
  const middle = Math.floor(items.length / 2)
  return { bounds, left: buildNode(items.slice(0, middle), horizontal), right: buildNode(items.slice(middle), horizontal) }
}

function searchNode<T>(node: SpatialNode<T>, bounds: BoundsMm, visit: (value: T) => boolean | void): boolean {
  if (!overlaps(bounds, node.bounds)) return false
  if ('items' in node) {
    for (const item of node.items) if (overlaps(bounds, item.bounds) && visit(item.value) === true) return true
    return false
  }
  return searchNode(node.left, bounds, visit) || searchNode(node.right, bounds, visit)
}

/** Repeated local probes can use a single cell instead of descending from
 * the root for every sample. Keep leaf order for ties and early exits.
 * Larger rectangles and the nearest projection still use the original tree. */
function probeGrid<T>(root: SpatialNode<T>, size: number) {
  const { x, y, width, height } = root.bounds
  if (!(width > 0 && height > 0) || !Number.isFinite(width + height)) return
  const side = Math.min(64, Math.ceil(Math.sqrt(size * 2)))
  const cells: SpatialItem<T>[][] = []
  const sx = side / Math.max(width, 1), sy = side / Math.max(height, 1)
  const col = (v: number) => Math.max(0, Math.min(side - 1, Math.floor((v - x) * sx)))
  const row = (v: number) => Math.max(0, Math.min(side - 1, Math.floor((v - y) * sy)))
  let remaining = size * 14
  function fill(node: SpatialNode<T>): boolean {
    if (!('items' in node)) return fill(node.left) && fill(node.right)
    for (const item of node.items) {
      const b = item.bounds
      const i = col(b.x), j = row(b.y), end = col(b.x + b.width), last = row(b.y + b.height)
      remaining -= (end - i + 1) * (last - j + 1)
      if (remaining < 0) return false
      for (let r = j; r <= last; r++) for (let c = i; c <= end; c++) (cells[r * side + c] ??= []).push(item)
    }
    return true
  }
  return fill(root) ? { cells, side, col, row } : undefined
}

export function spatialIndex<T>(items: readonly T[], boundsOf: (item: T) => BoundsMm) {
  const size = items.length
  const root = size ? buildNode(items.map(value => ({ value, bounds: boundsOf(value) }))) : undefined
  let grid: ReturnType<typeof probeGrid<T>>
  let probes = size >= 16 && size <= 8192 ? Math.max(128, size) : 0

  function search(bounds: BoundsMm, visit: (value: T) => boolean | void): boolean {
    if (!root) return false
    if (probes && --probes === 0) grid = probeGrid(root, size)
    if (grid) {
      if (!overlaps(bounds, root.bounds)) return false
      const { x, y, width, height } = bounds
      const c = grid.col(x), r = grid.row(y)
      if ((!width || c === grid.col(x + width)) && (!height || r === grid.row(y + height))) {
        const cell = grid.cells[r * grid.side + c]
        if (cell) for (const item of cell) if (overlaps(bounds, item.bounds) && visit(item.value) === true) return true
        return false
      }
    }
    return searchNode(root, bounds, visit)
  }

  function nearest<R extends { separationMm: number }>(point: PointMm, project: (value: T) => R | undefined, limitMm = Infinity): R | undefined {
    let best: R | undefined, distanceSquared = limitMm * limitMm
    function scan(node: SpatialNode<T>, nodeDistance: number) {
      if (nodeDistance > distanceSquared) return
      if ('items' in node) {
        for (const item of node.items) {
          if (distanceToBoundsSquared(point, item.bounds) > distanceSquared) continue
          const candidate = project(item.value)
          if (candidate && candidate.separationMm < (best?.separationMm ?? limitMm)) {
            best = candidate
            distanceSquared = candidate.separationMm * candidate.separationMm
          }
        }
        return
      }
      const left = distanceToBoundsSquared(point, node.left.bounds), right = distanceToBoundsSquared(point, node.right.bounds)
      if (left <= right) {
        scan(node.left, left)
        scan(node.right, right)
      } else {
        scan(node.right, right)
        scan(node.left, left)
      }
    }
    if (root) scan(root, distanceToBoundsSquared(point, root.bounds))
    return best
  }
  return { search, nearest }
}

export type SpatialIndex<T> = ReturnType<typeof spatialIndex<T>>

export interface FluidRingEdge extends FluidCenterlineSegmentMm { outward: PointMm; bounds: BoundsMm }

/** Report intersections in millimetres along a segment, including the ends of coincident spans. */
export function intersectSegment(span: FluidCenterlineSegmentMm, edge: FluidCenterlineSegmentMm, insert: (distance: number) => void): void {
  const offset = difference(edge.startMm, span.startMm)
  const denominator = cross(span.flow, edge.flow)
  if (Math.abs(denominator) < 1e-10) {
    if (Math.abs(cross(span.flow, offset)) > 1e-5) return
    const start = dot(span.flow, offset)
    insert(start)
    insert(start + dot(span.flow, edge.flow) * edge.lengthMm)
    return
  }
  const t = cross(offset, edge.flow) / denominator, s = cross(offset, span.flow) / denominator
  if (s >= -1e-5 && s <= edge.lengthMm + 1e-5) insert(t)
}

export function fluidRing(points: PointMm[]) {
  const origin = points[0]
  let area = 0
  for (let i = 0; i < points.length; i++) area += cross(difference(points[i], origin), difference(points[(i + 1) % points.length], origin))
  const ring = area < 0 ? points.toReversed() : points
  const edges = measureFluidCenterlineMm([...ring, ring[0]]).map(edge => ({ ...edge,
    outward: { x: edge.flow.y, y: -edge.flow.x }, bounds: segmentBounds(edge.startMm, edge.endMm),
  }))
  const bounds = enclosingBounds(edges.map(value => ({ value, bounds: value.bounds })))
  const last = edges.at(-1)
  const lengthMm = last ? last.distanceMm + last.lengthMm : 0
  const index = spatialIndex(edges, edge => edge.bounds)

  // Repeated vertical column tests only need edges spanning this row.
  // Small rings use the same loop directly. Build longer shoreline bins
  // lazily so meshes used solely for clipping incur no extra storage.
  let rows: FluidRingEdge[][] | undefined
  const count = Math.min(64, Math.ceil(Math.sqrt(edges.length)))
  const row = (y: number) => Math.max(0, Math.min(count - 1, Math.floor((y - bounds.y) * count / Math.max(1, bounds.height))))
  function candidates(y: number) {
    if (edges.length <= 8) return edges
    if (!rows) {
      rows = Array.from({ length: count }, () => [])
      for (const edge of edges) {
        const b = edge.bounds, end = row(b.y + b.height)
        for (let i = row(b.y); i <= end; i++) rows[i].push(edge)
      }
    }
    return rows[row(y)]
  }

  function contains(point: PointMm, includeBoundary = true): boolean {
    if (!overlaps(bounds, pointBounds(point))) return false
    let inside = false
    const right = point.x + (bounds.x + bounds.width - point.x)
    for (const { startMm: a, endMm: b, bounds: box } of candidates(point.y)) {
      if (box.x > right || point.x > box.x + box.width || box.y > point.y || point.y > box.y + box.height) continue
      const side = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
      if (side === 0 && point.x >= box.x && point.x <= box.x + box.width) return includeBoundary
      if ((a.y > point.y) !== (b.y > point.y) && (b.y > a.y ? side > 0 : side < 0)) inside = !inside
    }
    return inside
  }

  function cuts(span: FluidCenterlineSegmentMm, insert: (distance: number) => void) {
    index.search(padBounds(segmentBounds(span.startMm, span.endMm), 1e-5), edge => intersectSegment(span, edge, insert))
  }
  return { points: ring, edges, bounds, lengthMm, index, contains, cuts }
}

export type FluidRing = ReturnType<typeof fluidRing>
