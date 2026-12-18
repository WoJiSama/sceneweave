import {
  distancePointToSegmentMm, measurePathDeckMm, pointInPolygonMm,
  type MaterialCategory, type PathSectionMm, type PathV2, type PointMm, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { decodeHeightfieldRle, normalFromSlopes, sampleHeightfieldMm, smoothstep } from './heightfield.js'
import { roadEndFootprintsMm } from './road-ends.js'

export type TerrainSurfaceType = 'ground' | 'water' | 'road' | 'wood' | 'stone' | 'stairs' | 'bridge'

export interface TerrainBoundsM { minX: number; maxX: number; minZ: number; maxZ: number }

export interface TerrainProviderV2 {
  getHeightAt(xM: number, zM: number): number
  getGroundHeightAt(xM: number, zM: number): number
  getNormalAt(xM: number, zM: number): { x: number; y: number; z: number }
  getSurfaceType(xM: number, zM: number): TerrainSurfaceType
  isInsidePlayable(xM: number, zM: number): boolean
  getBounds(): TerrainBoundsM
}

export function terrainOriginMm(view: WorldViewV2, centered = false): PointMm {
  const { x, y, width, height } = view.boundsMm
  return centered ? { x: x + width / 2, y: y + height / 2 } : { x: 0, y: 0 }
}

function planBounds(points: PointMm[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const { x, y } of points) {
    minX = Math.min(minX, x); minY = Math.min(minY, y)
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

export type PlanBounds = ReturnType<typeof planBounds>

function inBounds(p: PointMm, b: PlanBounds, margin = 0): boolean {
  return p.x >= b.minX - margin && p.x <= b.maxX + margin && p.y >= b.minY - margin && p.y <= b.maxY + margin
}

/** Preserve document order for overlapping rooms and paint priorities. Clamp
 * off-map queries to the edge bins, then apply the exact polygon tests. */
function spatialCandidates<T extends { bounds: PlanBounds }>(entries: T[], margin = 0) {
  if (entries.length < 8) return () => entries
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { bounds: b } of entries) {
    left = Math.min(left, b.minX)
    top = Math.min(top, b.minY)
    right = Math.max(right, b.maxX)
    bottom = Math.max(bottom, b.maxY)
  }
  const side = Math.min(32, Math.ceil(Math.sqrt(entries.length * 2)))
  const sx = side / Math.max(1, right - left), sy = side / Math.max(1, bottom - top)
  const col = (x: number) => Math.min(side - 1, Math.max(0, Math.floor((x - left) * sx)))
  const row = (y: number) => Math.min(side - 1, Math.max(0, Math.floor((y - top) * sy)))
  const cells = Array.from({ length: side * side }, (): T[] => [])
  let slots = 0
  for (const entry of entries) {
    const b = entry.bounds
    const x0 = col(b.minX - margin), x1 = col(b.maxX + margin)
    const y0 = row(b.minY - margin), y1 = row(b.maxY + margin)
    slots += (x1 - x0 + 1) * (y1 - y0 + 1)
    if (slots > entries.length * 16) return () => entries
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cells[y * side + x].push(entry)
  }
  return (p: PointMm) => cells[row(p.y) * side + col(p.x)] ?? entries
}

function edgeDistance(point: PointMm, ring: PointMm[]): number {
  let nearest = Infinity
  for (let i = 0; i < ring.length; i++) {
    nearest = Math.min(nearest, distancePointToSegmentMm(point, ring[i], ring[(i + 1) % ring.length]).distMm)
  }
  return nearest
}

function covers(p: PointMm, ring: PointMm[], bounds: PlanBounds): boolean {
  return inBounds(p, bounds) && (pointInPolygonMm(p, ring) || edgeDistance(p, ring) < 1e-7)
}

// Water cuts the ground polygons. Within each kind the highest priority wins, then the higher elevation.
export function terrainAreaOrder(a: TerrainAreaV2, b: TerrainAreaV2): number {
  return Number(b.kind === 'water') - Number(a.kind === 'water') || b.priority - a.priority || b.elevationMm - a.elevationMm
}

interface DeckSpan {
  start: PathSectionMm
  end: PathSectionMm
  startHeightMm: number
  endHeightMm: number
  bounds: PlanBounds
}

/** Measured treads meet both landings. Each span stops at every bend in the original centreline. */
export function terrainPathSpans(path: PathV2): DeckSpan[] {
  const deck = measurePathDeckMm(path)
  if (!deck) return []
  const { lengthMm } = deck
  const from = deck.fromElevationMm
  const to = path.kind === 'bridge' || path.kind === 'road' ? path.toElevationMm ?? path.elevationMm : deck.toElevationMm
  let divisions = 1
  if (path.kind === 'stairs') divisions = path.stepCount ?? Math.max(2, Math.min(64, Math.round(Math.abs(to - from) / 180)))
  const spans: DeckSpan[] = []
  for (const [i, stations] of deck.split(divisions).entries()) {
    const height = (section: PathSectionMm) => from + (to - from) * (path.kind === 'stairs' ? i / (divisions - 1) : section.distanceMm / lengthMm)
    for (let j = 1; j < stations.length; j++) {
      const start = stations[j - 1], end = stations[j]
      spans.push({ start, end, startHeightMm: height(start), endHeightMm: height(end),
        bounds: planBounds([start.left, start.right, end.left, end.right]) })
    }
  }
  return spans
}

// On each top-face triangle vertex A is on the start section, B is on the end section.
function triangleProgress(p: PointMm, a: PointMm, b: PointMm, c: PointMm, cOnEnd: boolean): number | undefined {
  const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y
  const determinant = bx * cy - by * cx
  if (determinant === 0) return
  const x = p.x - a.x, y = p.y - a.y
  const u = (x * cy - y * cx) / determinant, v = (bx * y - by * x) / determinant
  if (u < -1e-10 || v < -1e-10 || u + v > 1 + 1e-10) return
  return Math.max(0, Math.min(1, cOnEnd ? u + v : u))
}

function deckHeightMm(point: PointMm, span: DeckSpan): number | undefined {
  if (!inBounds(point, span.bounds)) return
  const { start: a, end: b } = span
  const t = triangleProgress(point, a.left, b.left, b.center, true) ?? triangleProgress(point, a.left, b.center, a.center, false)
    ?? triangleProgress(point, a.center, b.center, b.right, true) ?? triangleProgress(point, a.center, b.right, a.right, false)
  if (t !== undefined) return span.startHeightMm + (span.endHeightMm - span.startHeightMm) * t
}

function materialSurface(material?: MaterialCategory): 'wood' | 'stone' | 'ground' {
  switch (material) {
    case 'bridge-timber': case 'wood-floor': return 'wood'
    case 'basalt-floor': case 'stone-floor': case 'ground-rock': case 'ground-gravel': case 'path-cobble': return 'stone'
    default: return 'ground'
  }
}

export function createTerrainProvider(view: WorldViewV2, options: { centered?: boolean; foundationBlendM?: number } = {}): TerrainProviderV2 {
  const origin = terrainOriginMm(view, options.centered)
  const { x, y, width, height } = view.boundsMm
  const bounds = { minX: (x - origin.x) / 1000, maxX: (x + width - origin.x) / 1000,
    minZ: (y - origin.y) / 1000, maxZ: (y + height - origin.y) / 1000 }
  const pointAt = (xM: number, zM: number): PointMm => ({ x: origin.x + xM * 1000, y: origin.y + zM * 1000 })
  const { elevationMm: datum, heightfield } = view.floor
  const decoded = heightfield && decodeHeightfieldRle(heightfield)
  const blendMm = (options.foundationBlendM ?? 0.5) * 1000
  if (!Number.isFinite(blendMm) || blendMm < 0) throw new RangeError('Invalid foundation blend distance')
  const areas = view.terrainAreas.toSorted(terrainAreaOrder).map(area => ({ area, bounds: planBounds(area.polygonMm) }))
  // A floor painted entirely at its datum still has different surface types,
  // but none of its paint can change a ground-height query.
  const raisedOrWater = areas.some(({ area }) => area.kind === 'water' || area.elevationMm !== datum)
  const rooms = view.rooms.map(room => ({ room, bounds: planBounds(room.polygonMm) }))
  const nearbyAreas = spatialCandidates(areas)
  const nearbyRooms = spatialCandidates(rooms, blendMm)
  const areaAt = (p: PointMm) => nearbyAreas(p).find(({ area, bounds }) => covers(p, area.polygonMm, bounds))?.area
  const roomAt = (p: PointMm) => nearbyRooms(p).find(({ room, bounds }) => covers(p, room.polygonMm, bounds))?.room
  const pathRank = { stairs: 3, ramp: 3, bridge: 2, road: 1 }
  const paths = view.paths.toSorted((a, b) => pathRank[b.kind] - pathRank[a.kind]).map(path => ({ kind: path.kind, spans: terrainPathSpans(path) }))
  let roadEnds: { ring: PointMm[]; bounds: PlanBounds }[] | undefined

  function groundMm(p: PointMm): number {
    let foundationWeight = 0, weightedElevation = 0
    for (const { room, bounds } of nearbyRooms(p)) {
      if (!inBounds(p, bounds, blendMm)) continue
      if (pointInPolygonMm(p, room.polygonMm)) return room.elevationMm
      const distance = edgeDistance(p, room.polygonMm)
      if (distance < 1e-7) return room.elevationMm
      if (distance < blendMm) {
        // Odds preserve a single smoothstep curve and combine overlapping bands continuously.
        const terrainWeight = smoothstep(distance / blendMm)
        const weight = (1 - terrainWeight) / Math.max(terrainWeight, Number.EPSILON)
        foundationWeight += weight
        weightedElevation += weight * room.elevationMm
      }
    }
    const area = raisedOrWater ? areaAt(p) : undefined
    // Datum-level ground is the paint layer on the sculptable floor, including the full-size starter polygon.
    const base = area && (area.kind === 'water' || area.elevationMm !== datum) ? area.elevationMm :
      datum + (heightfield ? sampleHeightfieldMm(heightfield, p.x, p.y, decoded) : 0)
    return (base + weightedElevation) / (1 + foundationWeight)
  }

  function getHeightAt(xM: number, zM: number): number {
    const p = pointAt(xM, zM)
    let top = groundMm(p)
    for (const path of paths) {
      if (path.kind === 'road') continue
      for (const span of path.spans) {
        const deck = deckHeightMm(p, span)
        if (deck !== undefined) top = Math.max(top, deck)
      }
    }
    return top / 1000
  }

  return {
    getHeightAt,
    getGroundHeightAt: (xM, zM) => groundMm(pointAt(xM, zM)) / 1000,
    getNormalAt(xM, zM) {
      const step = 0.001
      const left = xM === bounds.minX ? xM : xM - step, right = xM === bounds.maxX ? xM : xM + step
      const back = zM === bounds.minZ ? zM : zM - step, front = zM === bounds.maxZ ? zM : zM + step
      return normalFromSlopes((getHeightAt(right, zM) - getHeightAt(left, zM)) / (right - left),
        (getHeightAt(xM, front) - getHeightAt(xM, back)) / (front - back))
    },
    getSurfaceType(xM, zM) {
      const p = pointAt(xM, zM)
      for (const path of paths) {
        if (path.spans.some(span => deckHeightMm(p, span) !== undefined)) return path.kind === 'ramp' ? 'stairs' : path.kind
      }
      roadEnds ??= roadEndFootprintsMm(view).map(ring => ({ ring, bounds: planBounds(ring) }))
      if (roadEnds.some(({ ring, bounds }) => covers(p, ring, bounds))) return 'road'
      const room = roomAt(p)
      if (room) return materialSurface(room.floorMaterial)
      const area = areaAt(p)
      return area?.kind === 'water' ? 'water' : materialSurface(area?.material)
    },
    isInsidePlayable(xM, zM) {
      if (!Number.isFinite(xM) || !Number.isFinite(zM) || xM < bounds.minX || xM > bounds.maxX || zM < bounds.minZ || zM > bounds.maxZ) return false
      const p = pointAt(xM, zM), area = areaAt(p)
      // Water beds up to 300 mm below the floor datum are wadeable.
      if (area?.kind !== 'water' || datum - area.elevationMm <= 300 || roomAt(p)) return true
      const bed = groundMm(p)
      return paths.some(path => path.kind === 'bridge' && path.spans.some(span => (deckHeightMm(p, span) ?? -Infinity) >= bed))
    },
    getBounds: () => ({ ...bounds }),
  }
}
