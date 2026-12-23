import {
  createGroundSamplerMm, distancePointToSegmentMm, effectiveFluidBridgeProfile, measureFluidBridgeDeckMm, measurePathDeckMm, pointInPolygonMm, pointInWaterPolygon,
  type MaterialCategory, type PathSectionMm, type PathV2, type PointMm, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { normalFromSlopes } from './heightfield.js'
import { roadEndFootprintsMm } from './road-ends.js'
import { geologyForView, hasSpatialGround, type GeologyV2 } from './geology.js'

export type TerrainSurfaceType = 'ground' | 'water' | 'road' | 'wood' | 'stone' | 'stairs' | 'bridge'

export interface TerrainBoundsM { minX: number; maxX: number; minZ: number; maxZ: number }

export interface TerrainProviderV2 {
  getHeightAt(xM: number, zM: number): number
  getGroundHeightAt(xM: number, zM: number, spaceId?: string, supportElevationMm?: number): number
  isExcavation?(spaceId: string): boolean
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
  sideHeightsMm?: readonly [number, number, number, number]
}

export function effectiveBridgeDeck(view: WorldViewV2, path: PathV2, groundAt: (point: PointMm) => number | undefined) {
  const profile = effectiveFluidBridgeProfile(view, path)
  if (profile) return measureFluidBridgeDeckMm(path, groundAt, profile === 'jetty')
}

/** Measured treads meet both landings. Each span stops at every bend in the original centreline. */
export function terrainPathSpans(path: PathV2, bridge?: ReturnType<typeof effectiveBridgeDeck>): DeckSpan[] {
  if (bridge) {
    const { lengthMm, approachMm, widthAt, pointAt } = bridge
    const count = Math.min(1024, Math.max(1, Math.ceil(lengthMm / 250)))
    const distances = [...new Set([approachMm, lengthMm - approachMm, ...Array.from({ length: count + 1 }, (_, i) => i * lengthMm / count)])]
      .sort((a, b) => a - b)
    const sections = distances.map(distanceMm => ({ distanceMm, center: pointAt(distanceMm),
      left: pointAt(distanceMm, widthAt(distanceMm) / 2), right: pointAt(distanceMm, -widthAt(distanceMm) / 2) }))
    return sections.slice(0, -1).map((start, i) => {
      const end = sections[i + 1]
      return { start, end, startHeightMm: start.center.elevationMm, endHeightMm: end.center.elevationMm,
        sideHeightsMm: [start.left.elevationMm, start.right.elevationMm, end.left.elevationMm, end.right.elevationMm],
        bounds: planBounds([start.left, start.right, end.left, end.right]) }
    })
  }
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
function triangleHeight(p: PointMm, a: PointMm, b: PointMm, c: PointMm, ah: number, bh: number, ch: number): number | undefined {
  const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y
  const determinant = bx * cy - by * cx
  if (determinant === 0) return
  const x = p.x - a.x, y = p.y - a.y
  const u = (x * cy - y * cx) / determinant, v = (bx * y - by * x) / determinant
  if (u < -1e-10 || v < -1e-10 || u + v > 1 + 1e-10) return
  return ah + (bh - ah) * u + (ch - ah) * v
}

function deckHeightMm(point: PointMm, span: DeckSpan): number | undefined {
  if (!inBounds(point, span.bounds)) return
  const { start: a, end: b } = span
  const { startHeightMm: start, endHeightMm: end } = span
  const [leftStart, rightStart, leftEnd, rightEnd] = span.sideHeightsMm ?? [start, start, end, end]
  return triangleHeight(point, a.left, b.left, b.center, leftStart, leftEnd, end)
    ?? triangleHeight(point, a.left, b.center, a.center, leftStart, end, start)
    ?? triangleHeight(point, a.center, b.center, b.right, start, end, rightEnd)
    ?? triangleHeight(point, a.center, b.right, a.right, start, rightEnd, rightStart)
}

function materialSurface(material?: MaterialCategory): 'wood' | 'stone' | 'ground' {
  switch (material) {
    case 'bridge-timber': case 'wood-floor': return 'wood'
    case 'basalt-floor': case 'stone-floor': case 'ground-rock': case 'ground-gravel': case 'path-cobble': return 'stone'
    default: return 'ground'
  }
}

export function createTerrainProvider(view: WorldViewV2,
  options: { centered?: boolean; foundationBlendM?: number; geology?: GeologyV2 } = {}): TerrainProviderV2 {
  const origin = terrainOriginMm(view, options.centered)
  const { x, y, width, height } = view.boundsMm
  const bounds = { minX: (x - origin.x) / 1000, maxX: (x + width - origin.x) / 1000,
    minZ: (y - origin.y) / 1000, maxZ: (y + height - origin.y) / 1000 }
  const pointAt = (xM: number, zM: number): PointMm => ({ x: origin.x + xM * 1000, y: origin.y + zM * 1000 })
  const datum = view.floor.elevationMm
  const sample = createGroundSamplerMm(view, (options.foundationBlendM ?? .5) * 1000)
  const { areaAt, roomAt } = sample
  const geology = options.geology ?? (hasSpatialGround(view) ? geologyForView(view) : undefined)
  const caves = new Set(view.excavations?.map(cut => cut.id))
  const groundMm = geology ? (p: PointMm, spaceId?: string, supportElevationMm?: number) =>
    geology.groundAt(view.floor.id, p, spaceId, supportElevationMm) ?? datum : sample
  const platforms = spatialCandidates(view.derivedRelations?.waterfronts?.flatMap(pier => [
    ...pier.platforms.map(polygon => ({ polygon, elevationMm: pier.elevationMm })), ...pier.steps ?? [],
  ].map(({ polygon, elevationMm }) => ({ polygon, bounds: planBounds(polygon.outerMm), elevation: elevationMm }))) ?? [])
  const platformAt = (p: PointMm) => {
    let level: number | undefined
    for (const { polygon, bounds, elevation } of platforms(p)) {
      if (inBounds(p, bounds) && (pointInWaterPolygon(p, polygon) || edgeDistance(p, polygon.outerMm) < 1e-7)) {
        level = Math.max(level ?? -Infinity, elevation)
      }
    }
    return level
  }
  const pathRank = { stairs: 3, ramp: 3, bridge: 2, road: 1 }
  const paths = spatialCandidates(view.paths.toSorted((a, b) => pathRank[b.kind] - pathRank[a.kind]).flatMap(path =>
    terrainPathSpans(path, effectiveBridgeDeck(view, path, groundMm)).map(span => ({ kind: path.kind, bounds: span.bounds, span }))))
  let roadEnds: { ring: PointMm[]; bounds: PlanBounds }[] | undefined

  function getHeightAt(xM: number, zM: number): number {
    const p = pointAt(xM, zM)
    let top = groundMm(p)
    if (geology) {
      const room = roomAt(p)
      if (room && !(room.spaceId && caves.has(room.spaceId))) top = Math.max(top, room.elevationMm)
    }
    const platform = platformAt(p)
    if (platform !== undefined) top = Math.max(top, platform)
    for (const path of paths(p)) {
      if (path.kind === 'road') continue
      const deck = deckHeightMm(p, path.span)
      if (deck !== undefined) top = Math.max(top, deck)
    }
    return top / 1000
  }

  return {
    getHeightAt,
    getGroundHeightAt: (xM, zM, spaceId, support) => groundMm(pointAt(xM, zM), spaceId, support) / 1000,
    isExcavation: spaceId => caves.has(spaceId),
    getNormalAt(xM, zM) {
      const step = 0.001
      const left = xM === bounds.minX ? xM : xM - step, right = xM === bounds.maxX ? xM : xM + step
      const back = zM === bounds.minZ ? zM : zM - step, front = zM === bounds.maxZ ? zM : zM + step
      return normalFromSlopes((getHeightAt(right, zM) - getHeightAt(left, zM)) / (right - left),
        (getHeightAt(xM, front) - getHeightAt(xM, back)) / (front - back))
    },
    getSurfaceType(xM, zM) {
      const p = pointAt(xM, zM)
      for (const path of paths(p)) {
        if (deckHeightMm(p, path.span) !== undefined) return path.kind === 'ramp' ? 'stairs' : path.kind
      }
      if (platformAt(p) !== undefined) return 'bridge'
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
      if (geology && (view.floor.terrainDomain === 'none' && !view.floor.surfaceHostFloorId ||
          geology.groundAt(view.floor.id, p) === undefined) && !roomAt(p) && platformAt(p) === undefined) {
        return paths(p).some(path => deckHeightMm(p, path.span) !== undefined)
      }
      // Water beds up to 300 mm below the floor datum are wadeable.
      if (area?.kind !== 'water' || datum - area.elevationMm <= 300 || roomAt(p) || platformAt(p) !== undefined) return true
      const bed = groundMm(p)
      return paths(p).some(path => path.kind === 'bridge' && (deckHeightMm(p, path.span) ?? -Infinity) >= bed)
    },
    getBounds: () => ({ ...bounds }),
  }
}
