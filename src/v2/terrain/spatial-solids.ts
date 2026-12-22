import earcut from 'earcut'
import {
  effectiveOpeningBlocksMovement, effectiveOpeningBlocksSight, getFluidSurfaceElevationMm, isLayerHidden,
  propJointFootprintsMm, propRotationAxes, wallLengthMm,
  type Id, type PointMm, type ResolvedMaskVolumeV2, type SpatialNormalV2, type SpatialSurfaceKindV2,
  type TracePurposeV2, type WallV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { fluidRing, padBounds, pointBounds, segmentBounds, spatialIndex, type FluidRing } from './fluid-geometry.js'
import type { GeologyV2 } from './geology.js'
import { effectiveBridgeDeck, terrainPathSpans } from './provider.js'
import type { Contact, TriangleMm } from './spatial-sweep.js'

interface SolidSource {
  floorId: Id
  entityId: Id
  spaceId?: Id
  kind: SpatialSurfaceKindV2
  sight?: boolean
  movement?: boolean
}
type Level = (p: PointMm) => number
interface Solid extends SolidSource {
  rings: FluidRing[]
  bottom: Level
  top: Level
  normal: SpatialNormalV2
  facets?: TriangleMm[]
}

const up = { x: 0, y: 0, z: 1 }
export function covers(solid: Solid, point: PointMm) {
  return solid.rings[0].contains(point) && !solid.rings.some((ring, i) => i > 0 && ring.contains(point, false))
}

export function surfaceBlocks(part: Solid, purpose: TracePurposeV2) {
  if (part.kind === 'water') return purpose === 'spill' || purpose === 'pick'
  if (purpose === 'sight' || purpose === 'light') return part.sight !== false
  if (purpose === 'movement' || purpose === 'camera') return part.movement !== false
  return true
}

export function interpolateSpace(a: WorldPointMm, b: WorldPointMm, t: number): WorldPointMm {
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), elevationMm: a.elevationMm + t * (b.elevationMm - a.elevationMm) }
}

/** Intersect both affine faces and each boundary segment, including mask holes. */
export function traceSolid(part: Solid, a: WorldPointMm, b: WorldPointMm): Contact | undefined {
  let hit: Contact | undefined
  const face = (level: Level, normal: SpatialNormalV2) => {
    const da = a.elevationMm - level(a), db = b.elevationMm - level(b)
    const t = da / (da - db)
    if (t >= 0 && t <= 1 && (!hit || t < hit.t) && covers(part, interpolateSpace(a, b, t))) hit = { t, normal }
  }
  const n = part.normal
  face(part.top, n)
  if (part.kind === 'water') return hit
  face(part.bottom, { x: -n.x, y: -n.y, z: -n.z })
  const dx = b.x - a.x, dy = b.y - a.y
  const bounds = segmentBounds(a, b)
  for (const [i, ring] of part.rings.entries()) {
    ring.index.search(bounds, edge => {
      const { startMm: c, flow, lengthMm, outward } = edge
      const det = dx * flow.y - dy * flow.x
      if (Math.abs(det) < 1e-9) return
      const t = ((c.x - a.x) * flow.y - (c.y - a.y) * flow.x) / det
      if (t < 0 || t > 1 || (hit && hit.t <= t)) return
      const s = ((c.x - a.x) * dy - (c.y - a.y) * dx) / det
      if (s < -0.0001 || s > lengthMm + 0.0001) return
      const p = interpolateSpace(a, b, t)
      if (p.elevationMm < part.bottom(p) || p.elevationMm > part.top(p)) return
      hit = { t, normal: { x: i ? -outward.x : outward.x, y: i ? -outward.y : outward.y, z: 0 } }
    })
  }
  return hit
}

export function facetsOf(part: Solid) {
  if (part.facets) return part.facets
  const facets: TriangleMm[] = []
  const vertices: PointMm[] = [], holes: number[] = []
  const base = (p: PointMm) => ({ ...p, elevationMm: part.bottom(p) })
  const top = (p: PointMm) => ({ ...p, elevationMm: part.top(p) })
  for (const [i, ring] of part.rings.entries()) {
    if (i) holes.push(vertices.length)
    for (const [j, a] of ring.points.entries()) {
      const b = ring.points[(j + 1) % ring.points.length]
      vertices.push(a)
      facets.push({ a: base(a), b: base(b), c: top(b) }, { a: base(a), b: top(b), c: top(a) })
    }
  }
  const indices = earcut(vertices.flatMap(p => [p.x, p.y]), holes, 2)
  for (let i = 0; i < indices.length; i += 3) {
    const a = vertices[indices[i]], b = vertices[indices[i + 1]], c = vertices[indices[i + 2]]
    facets.push({ a: top(a), b: top(b), c: top(c) }, { a: base(a), b: base(c), c: base(b) })
  }
  part.facets = facets
  return facets
}

function wallPieces(wall: WallV2, add: (src: SolidSource, ring: PointMm[], low: number, high: number) => void) {
  const length = wallLengthMm(wall)
  if (!length) return
  const u = (wall.endMm.x - wall.startMm.x) / length, v = (wall.endMm.y - wall.startMm.y) / length
  const half = wall.thicknessMm / 2
  const at = (d: number, dir: number) => ({ x: wall.startMm.x + d * u - dir * v * half, y: wall.startMm.y + d * v + dir * u * half })
  const source: SolidSource = { floorId: wall.floorId, spaceId: wall.spaceId, entityId: wall.id, kind: 'wall',
    sight: wall.blocksSight, movement: wall.blocksMovement }
  const start = wall.elevationMm, top = start + wall.heightMm
  function emit(a: number, b: number, low = start, high = top, src = source) {
    if (a < b && low < high) add(src, [at(a, -1), at(b, -1), at(b, 1), at(a, 1)], low, high)
  }
  let cursor = 0
  for (const door of wall.openings.toSorted((a, b) => a.centerOffsetMm - b.centerOffsetMm)) {
    if (door.secret && !door.revealed) continue
    const a = Math.max(cursor, door.centerOffsetMm - door.widthMm / 2), b = Math.min(length, door.centerOffsetMm + door.widthMm / 2)
    const sill = start + door.sillMm, head = sill + door.heightMm
    emit(cursor, a)
    emit(a, b, start, sill)
    emit(a, b, head, top)
    const sight = effectiveOpeningBlocksSight(door), movement = effectiveOpeningBlocksMovement(door)
    if (sight || movement) emit(a, b, sill, head, { ...source, sight, movement, entityId: door.id })
    cursor = Math.max(cursor, b)
  }
  emit(cursor, length)
}

export function spatialSolids(views: readonly WorldViewV2[], masks: readonly ResolvedMaskVolumeV2[], geology: GeologyV2) {
  const parts: Solid[] = []
  function add(src: SolidSource, ring: PointMm[], low: number, high: number, holes: PointMm[][] = []) {
    if (ring.length < 3 || !Number.isFinite(low + high)) return
    parts.push({ ...src, rings: [fluidRing(ring), ...holes.map(fluidRing)], bottom: () => low, top: () => high, normal: up })
  }
  for (const view of views) {
    const floorId = view.floor.id
    const visible = (item: { layerId?: Id }) => !isLayerHidden(view.layers, item.layerId)
    const source = (item: { id: Id; spaceId?: Id }, kind: SpatialSurfaceKindV2) => ({ floorId, entityId: item.id, spaceId: item.spaceId, kind })
    const heights = new Map<Id, number>()
    const buildings = new Map(view.buildings.map(b => [b.id, b]))
    for (const wall of view.walls) {
      if (!visible(wall)) continue
      wallPieces(wall, add)
      for (const room of wall.roomIds) heights.set(room, Math.max(heights.get(room) ?? 0, wall.heightMm))
    }
    for (const room of view.rooms) {
      if (!visible(room)) continue
      const base = room.elevationMm
      add(source(room, 'floor'), room.polygonMm, base - 100, base)
      const building = buildings.get(room.buildingId ?? '')
      const roof = room.frontage?.roof ?? building?.roof
      if (!roof || roof.style === 'none') continue
      const height = room.storeySection?.heightMm ?? building?.profile?.storeyHeightMm ?? heights.get(room.id) ?? 3000
      const storeys = room.storeySection ? 1 : room.frontage?.storeys ?? building?.profile?.storeys ?? 1
      const roofBase = base + height * storeys
      add(source(room, 'roof'), room.polygonMm, roofBase, roofBase + 100)
    }
    const cavities = new Set(view.excavations?.map(c => c.id))
    for (const prop of view.props) {
      if (!visible(prop) || prop.isDecoration || prop.growth || prop.volumeKind === 'flat' || prop.layer === 'ground') continue
      const { positionMm: p, sizeMm, scale = 1 } = prop
      if (sizeMm.height * scale < 100) continue
      const base = prop.roomId || prop.mount || prop.pinnedMount || (prop.spaceId && cavities.has(prop.spaceId))
        ? prop.elevationMm : (geology.groundAt(floorId, p, prop.spaceId) ?? view.floor.elevationMm) + prop.elevationMm - view.floor.elevationMm
      const w = sizeMm.width * scale / 2, d = sizeMm.depth * scale / 2
      const { cos, sin } = propRotationAxes(prop.rotationDeg)
      const box = () => [[-w, -d], [w, -d], [w, d], [-w, d]].map(([x, y]) => ({ x: p.x + x * cos - y * sin, y: p.y + x * sin + y * cos }))
      for (const ring of prop.joint ? propJointFootprintsMm(prop) : [box()]) {
        add(source(prop, 'prop'), ring, base, base + sizeMm.height * scale)
      }
    }
    for (const path of view.paths) {
      if (!visible(path) || path.kind === 'road') continue
      const bridge = effectiveBridgeDeck(view, path, p => geology.groundAt(floorId, p, path.spaceId))
      const deck = source(path, path.kind)
      const triangle = (a: PointMm, b: PointMm, c: PointMm, ah: number, bh: number, ch: number) => {
        const dx = b.x - a.x, dy = b.y - a.y, ux = c.x - a.x, uy = c.y - a.y
        const det = dx * uy - dy * ux
        if (Math.abs(det) < 1e-7) return
        const gx = ((bh - ah) * uy - (ch - ah) * dy) / det, gy = (dx * (ch - ah) - ux * (bh - ah)) / det
        const top = (p: PointMm) => ah + (p.x - a.x) * gx + (p.y - a.y) * gy
        const nz = 1 / Math.hypot(gx, gy, 1)
        parts.push({ ...deck, rings: [fluidRing([a, b, c])], top, bottom: p => top(p) - 100, normal: { x: -gx * nz, y: -gy * nz, z: nz } })
      }
      for (const { start, end, startHeightMm: a, endHeightMm: b, sideHeightsMm } of terrainPathSpans(path, bridge)) {
        const [al, ar, bl, br] = sideHeightsMm ?? [a, a, b, b]
        triangle(start.left, end.left, end.center, al, bl, b)
        triangle(start.left, end.center, start.center, al, b, a)
        triangle(start.center, end.center, end.right, a, b, br)
        triangle(start.center, end.right, start.right, a, br, ar)
      }
    }
    for (const area of view.terrainAreas) {
      if (area.kind !== 'water' || !visible(area)) continue
      const level = getFluidSurfaceElevationMm(view, area)
      add(source(area, 'water'), area.polygonMm, level, level)
    }
  }
  for (const mask of masks) add({ kind: 'privacy-mask', entityId: mask.id, floorId: mask.floorId },
    mask.outerMm, mask.bottomElevationMm, mask.topElevationMm, mask.holesMm)
  const index = spatialIndex(parts, p => p.rings[0].bounds)
  return {
    at: (p: PointMm, visit: (part: Solid) => void) => index.search(pointBounds(p), part => { if (covers(part, p)) visit(part) }),
    along: (a: PointMm, b: PointMm, r: number, visit: (part: Solid) => void) => index.search(padBounds(segmentBounds(a, b), r), visit),
  }
}
