import { measurePathDeckMm, pointInPolygonMm, propRotationAxes, type BoundsMm, type PathV2, type PointMm } from '@sceneweave/core'
import { roadHalfWidthMm } from './prop-fill-clearance.js'
import type { FillOptions } from './prop-fill.js'
import { createSeededRng } from './rng.js'
import { roadPointAt, roundPoint, type RoadDeck, type StreetSide } from './street-layout.js'

type Rng = ReturnType<typeof createSeededRng>

export interface FillSite {
  point: PointMm
  heading: number
  roadside?: { x: number; y: number }
}

function squared(a: PointMm, b: PointMm): number {
  return (b.x - a.x) ** 2 + (b.y - a.y) ** 2
}

function primaryHeading(ring: PointMm[]): number {
  let longest = -1
  let heading = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    const length = squared(a, b)
    if (length <= longest) continue
    longest = length
    // A closed region has no preferred end. Choose a stable bearing for its grid.
    heading = (Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI + 360) % 180
  }
  return heading
}

function relativelyPrimeStep(total: number, rng: Rng) {
  if (total < 3) return 1
  const step = rng.int(1, total - 1)
  let a = step, b = total
  while (b) [a, b] = [b, a % b]
  return a === 1 ? step : 1
}

function gridDimensions(width: number, height: number, minimumMm: number, reservePitchMm: number, count: number) {
  const spare = count === 1 ? 0 : Math.ceil(count / 3)
  const capacityAt = (span: number, pitch: number) => Math.max(1, Math.floor(span / pitch))
  const ampleRoom = capacityAt(width, reservePitchMm) * capacityAt(height, reservePitchMm) >= count
  const pitch = ampleRoom ? reservePitchMm : minimumMm
  const maxColumns = Math.min(count + spare, capacityAt(width, pitch))
  const maxRows = Math.min(count + spare, capacityAt(height, pitch))
  const capacity = maxColumns * maxRows
  const target = Math.min(capacity, count)
  const preferred = Math.min(capacity, count + spare)
  let columns = maxColumns, rows = maxRows, score = Infinity

  for (let candidateColumns = Math.ceil(target / maxRows); candidateColumns <= maxColumns; candidateColumns++) {
    const fewestRows = Math.ceil(target / candidateColumns)
    const rowsWithReserve = Math.min(maxRows, Math.ceil(preferred / candidateColumns))
    const balancedRows = Math.max(fewestRows, Math.min(rowsWithReserve, Math.round(candidateColumns * height / width)))
    for (const candidateRows of [fewestRows, balancedRows, rowsWithReserve]) {
      const cells = candidateColumns * candidateRows
      // Extra cells are useful when something blocks a spot. Prefer regular spacing and
      // keep the grid near the target density even when the room could hold many more.
      const spacingX = width / candidateColumns, spacingY = height / candidateRows
      const cost = Math.log(Math.max(spacingX, spacingY) / Math.min(spacingX, spacingY))
        + Math.max(0, target + (preferred - target) * 0.6 - cells) / target * 2
        + Math.max(0, cells - preferred) / target * 3
      if (cost < score) {
        columns = candidateColumns
        rows = candidateRows
        score = cost
      }
    }
  }
  return { columns, rows }
}

function gridSites(
  ring: PointMm[], bounds: BoundsMm, heading: number, minimumMm: number, reservePitchMm: number, count: number, rng: Rng, budget: number,
): () => FillSite | undefined {
  const origin = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  const angle = heading * Math.PI / 180
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const local = ring.map(({ x, y }) => ({
    x: (x - origin.x) * cos + (y - origin.y) * sin,
    y: (y - origin.y) * cos - (x - origin.x) * sin,
  }))
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const { x, y } of local) {
    left = Math.min(left, x); right = Math.max(right, x)
    top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  const spanX = right - left, spanY = bottom - top
  const { columns, rows } = gridDimensions(spanX, spanY, minimumMm, reservePitchMm, count)
  const total = columns * rows, skip = relativelyPrimeStep(total, rng)
  let index = rng.int(0, total - 1), used = 0
  return () => {
    if (used++ >= Math.min(budget, total)) return
    const x = (index % columns + 0.5) * spanX / columns + left
    const y = (Math.floor(index / columns) + 0.5) * spanY / rows + top
    index = index >= total - skip ? index - (total - skip) : index + skip
    return { point: roundPoint({ x: origin.x + x * cos - y * sin, y: origin.y + x * sin + y * cos }), heading }
  }
}

export function areaSites(
  ring: PointMm[], floor: BoundsMm, options: FillOptions, pitchMm: number, count: number, budget: number, rng: Rng,
): (() => FillSite | undefined) | undefined {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const { x, y } of ring) {
    left = Math.min(left, x); right = Math.max(right, x)
    top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  left = Math.max(left, floor.x); right = Math.min(right, floor.x + floor.width)
  top = Math.max(top, floor.y); bottom = Math.min(bottom, floor.y + floor.height)
  const width = right - left, height = bottom - top
  if (!(width > 0 && height > 0)) return
  const heading = primaryHeading(ring)
  if (options.pattern === 'grid' || options.pattern === 'road') {
    const bounds = { x: left, y: top, width, height }
    // Keep spare boxes far enough apart for the largest scaled model where the room allows it.
    let extentMm = 0
    for (const { sizeMm: size, scale = 1, rotationDeg = 0, weight = 1 } of options.items) {
      if (!(weight > 0) || !Number.isFinite(weight) || !size) continue
      const { cos, sin } = propRotationAxes(rotationDeg)
      const widest = options.rotation === 'aligned'
        ? Math.max(size.width * Math.abs(cos) + size.depth * Math.abs(sin), size.width * Math.abs(sin) + size.depth * Math.abs(cos))
        : Math.hypot(size.width, size.depth)
      const extent = widest * scale * options.maxScale
      if (Number.isFinite(extent) && extent > extentMm) extentMm = extent
    }
    const reservePitchMm = Math.max(pitchMm, extentMm + options.spacingMm + 2)
    return gridSites(ring, bounds, heading, pitchMm, reservePitchMm, count, rng, budget)
  }
  const randomPoint = () => ({ x: Math.round(left + rng.next() * width), y: Math.round(top + rng.next() * height) })
  const middle = { x: Math.round(left + width / 2), y: Math.round(top + height / 2) }
  let first = pointInPolygonMm(middle, ring)
  if (options.pattern === 'natural') return () => {
    const point = first && count === 1 ? middle : randomPoint()
    first = false
    return { point, heading }
  }

  const clusters: PointMm[] = []
  const clusterCount = Math.min(40, Math.max(1, Math.ceil(Math.sqrt(count) / 2.1)))
  const radius = Math.max(pitchMm * 1.6, Math.min(width, height) * Math.min(0.22, 0.55 / Math.sqrt(clusterCount)))
  for (let i = 0; i < clusterCount * 24 && clusters.length < clusterCount; i++) {
    const point = randomPoint()
    if (pointInPolygonMm(point, ring) && !clusters.some(center => squared(center, point) < radius ** 2 * 2)) clusters.push(point)
  }
  return () => {
    if (!clusters.length || rng.chance(0.14)) return { point: randomPoint(), heading }
    const center = rng.pick(clusters)
    const angle = rng.next() * Math.PI * 2, distance = Math.sqrt(rng.next()) * radius
    return { point: roundPoint({ x: center.x + Math.cos(angle) * distance, y: center.y + Math.sin(angle) * distance }), heading }
  }
}

function clippedParameters(a: PointMm, b: PointMm, bounds: BoundsMm, margin: number): [number, number] | undefined {
  let start = 0, end = 1
  for (const axis of ['x', 'y'] as const) {
    const from = bounds[axis] - margin, to = bounds[axis] + (axis === 'x' ? bounds.width : bounds.height) + margin
    const delta = b[axis] - a[axis]
    if (delta === 0) {
      if (a[axis] < from || a[axis] > to) return
      continue
    }
    const first = (from - a[axis]) / delta, last = (to - a[axis]) / delta
    start = Math.max(start, Math.min(first, last))
    end = Math.min(end, Math.max(first, last))
    if (start >= end) return
  }
  return [start, end]
}

interface RoadReach {
  start: number
  end: number
  covered: number
}

function roadCoverage(deck: RoadDeck, bounds: BoundsMm, margin: number) {
  const reaches: RoadReach[] = []
  let lengthMm = 0
  for (let i = 1; i < deck.corners.length; i++) {
    const a = deck.corners[i - 1], b = deck.corners[i]
    const clip = clippedParameters(a.center, b.center, bounds, margin)
    if (!clip) continue
    const length = b.distanceMm - a.distanceMm
    const start = a.distanceMm + clip[0] * length, end = a.distanceMm + clip[1] * length
    if (end <= start) continue
    lengthMm += end - start
    reaches.push({ start, end, covered: lengthMm })
  }
  return { reaches, lengthMm }
}

function localRoadFrame(deck: RoadDeck, distanceMm: number, side: StreetSide) {
  const a = roadPointAt(deck, distanceMm - 300), b = roadPointAt(deck, distanceMm + 300)
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
  if (!(length > 0)) return
  const turn = side === 'left' ? 1 : -1
  return { point: roadPointAt(deck, distanceMm), roadside: { x: turn * dy / length, y: -turn * dx / length },
    heading: Math.atan2(dy, dx) * 180 / Math.PI }
}

export function roadSites(
  path: PathV2, bounds: BoundsMm, options: FillOptions, pitchMm: number, maxRadius: number, count: number, budget: number, rng: Rng,
): (() => FillSite | undefined) | undefined {
  const deck = measurePathDeckMm(path)
  if (!deck) return
  const offset = roadHalfWidthMm(path) + (options.setbackMm ?? 500)
  const { reaches, lengthMm } = roadCoverage(deck, bounds, offset + maxRadius + Math.max(1200, maxRadius / 2))
  if (!(lengthMm > 0) || !Number.isFinite(lengthMm)) return
  const sides: StreetSide[] = options.side === undefined || options.side === 'both' ? ['left', 'right'] : [options.side]
  const sitesPerSide = Math.ceil(count / sides.length)
  const measure = Math.min(budget, Math.max(1, Math.floor(lengthMm / pitchMm)), Math.max(2, sitesPerSide * 3 + 8))
  // A sparse first pass covers the entire road. Keep the other stations for blocked sites.
  const stations: number[] = []
  if (measure >= 2 * sitesPerSide) {
    const used = new Set<number>()
    for (let i = 0; i < sitesPerSide; i++) {
      const center = (i + 0.5) * measure / sitesPerSide
      stations.push(center - 0.5)
      used.add(Math.floor(center))
    }
    for (let n = 0; n < measure; n++) if (!used.has(n)) stations.push(n)
  } else {
    for (const start of [0, 1]) for (let n = start; n < measure; n += 2) stations.push(n)
  }
  let draw = 0

  function pointOnRoad(station: number): number {
    let low = 0, high = reaches.length - 1
    while (low < high) {
      const mid = (low + high) >>> 1
      if (station < reaches[mid].covered) high = mid
      else low = mid + 1
    }
    const { end, covered } = reaches[low]
    return end - (covered - station)
  }

  return () => {
    while (draw < measure * sides.length) {
      const i = draw++
      const side = sides[i % sides.length]
      const n = stations[Math.floor(i / sides.length)]
      const jitter = options.pattern === 'grid' ? 0 : (rng.next() - 0.5) * 0.28
      const stagger = side === 'right' && options.pattern !== 'grid' ? 0.18 : 0
      const distanceMm = pointOnRoad((n + 0.5 + jitter + stagger) * lengthMm / measure)
      const site = localRoadFrame(deck, distanceMm, side)
      if (site) return site
    }
  }
}
