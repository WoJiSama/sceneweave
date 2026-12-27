import { hasAbsolutePropElevation, type PointMm, type RoomV2, type WorldViewV2 } from '@sceneweave/core'
import { cross, difference, fluidRing, segmentBounds } from './fluid-geometry.js'
import type { GeologyV2 } from './geology.js'

/** On a piecewise-planar roof of rock a maximum must be a polygon vertex,
 * a mesh vertex inside it, or an intersection of the two sets of edges. */
function foundationLevel(geology: GeologyV2, host: string, room: RoomV2, datum: number) {
  const ring = fluidRing(room.polygonMm)
  const support = (p: PointMm) => geology.groundAt(host, p, room.spaceId, room.supportElevationMm ?? datum) ?? -Infinity
  let level = -Infinity
  for (const p of ring.points) level = Math.max(level, support(p))
  // Foundations are placed at the next whole millimetre. Only a cell
  // higher than that ceiling can still change the answer.
  for (const facet of geology.facetsIn(host, ring.bounds, Math.ceil(level - 1e-6))) {
    if (facet.kind !== 'ground' && facet.kind !== 'excavation-floor') continue
    const { a, b, c } = facet
    if (a.elevationMm <= level && b.elevationMm <= level && c.elevationMm <= level) continue
    if (facet.cliffId && Math.abs(support({ x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 })
        - (a.elevationMm + b.elevationMm + c.elevationMm) / 3) > 1e-3) continue
    const points = [a, b, c]
    for (let k = 0; k < 3; k++) {
      const a = points[k], b = points[(k + 1) % 3]
      if (a.elevationMm > level && ring.contains(a)) level = a.elevationMm
      if (a.elevationMm <= level && b.elevationMm <= level) continue
      const v = difference(b, a)
      ring.index.search(segmentBounds(a, b), edge => {
        const q = difference(edge.startMm, a)
        const det = cross(v, edge.flow)
        if (Math.abs(det) < 1e-8) return
        const t = cross(q, edge.flow) / det
        const s = cross(q, v) / det
        if (t < 0 || t > 1 || s < 0 || s > edge.lengthMm) return
        level = Math.max(level, a.elevationMm + (b.elevationMm - a.elevationMm) * t)
      })
    }
  }
  return Number.isFinite(level) ? Math.ceil(level - 1e-6) : undefined
}

export function* projectSupportedView(view: WorldViewV2, geology: GeologyV2): Generator<void, WorldViewV2> {
  const { id, surfaceHostFloorId: host, elevationMm: datum } = view.floor
  if (!host && !view.rooms.some(r => r.supportElevationMm !== undefined)) return view
  const caveIds = new Set(view.excavations?.map(cut => cut.id))
  const onRock = (item: { spaceId?: string }) => !item.spaceId || !caveIds.has(item.spaceId)
  const height = (p: PointMm) => Math.round(geology.groundAt(id, p) ?? datum)
  const offsets = new Map<string, number>()
  const adjacency = new Map(view.rooms.filter(r => onRock(r) && (host || r.supportElevationMm !== undefined)).map(room => [room.id, new Set<string>()]))
  for (const wall of view.walls) for (const a of wall.roomIds) for (const b of wall.roomIds) {
    if (a !== b && adjacency.has(b)) adjacency.get(a)?.add(b)
  }
  const rooms = new Map(view.rooms.map(r => [r.id, r]))
  for (const [first] of adjacency) {
    if (offsets.has(first)) continue
    const group = new Set([first])
    let highest = -Infinity
    for (const key of group) {
      yield
      const room = rooms.get(key)!
      const candidate = foundationLevel(geology, host ?? id, room, datum)
      if (candidate !== undefined) highest = Math.max(highest, candidate)
      for (const neighbour of adjacency.get(key)!) group.add(neighbour)
    }
    for (const key of group) offsets.set(key, Number.isFinite(highest) ? highest - datum : 0)
  }
  const offsetAt = (item: { roomId?: string; positionMm: PointMm; supportElevationMm?: number }) =>
    item.roomId ? offsets.get(item.roomId) ?? 0 : host ? Math.round(geology.groundAt(id, item.positionMm, undefined, item.supportElevationMm) ?? datum) - datum : 0
  const wallOffsets = new Map<string, number>()
  const walls = view.walls.map(wall => {
    if (!onRock(wall)) return wall
    const offset = offsets.get(wall.roomIds[0]) ?? (host ? Math.max(height(wall.startMm), height(wall.endMm)) - datum : 0)
    wallOffsets.set(wall.id, offset)
    return offset ? { ...wall, elevationMm: wall.elevationMm + offset } : wall
  })
  return { ...view,
    rooms: view.rooms.map(room => {
      const offset = offsets.get(room.id)
      return offset ? { ...room, elevationMm: room.elevationMm + offset } : room
    }),
    walls,
    paths: view.paths.map(path => {
      if (!host || !onRock(path) || path.kind === 'road' || path.centerlineMm.length < 2) return path
      const lift = (point: PointMm, roomId?: string) => roomId ? offsets.get(roomId) ?? 0 : height(point) - datum
      const from = lift(path.centerlineMm[0], path.stairConnection?.fromRoomId)
      const to = lift(path.centerlineMm.at(-1)!, path.stairConnection?.toRoomId)
      return { ...path, elevationMm: path.elevationMm + from,
        fromElevationMm: (path.fromElevationMm ?? path.elevationMm) + from,
        toElevationMm: (path.toElevationMm ?? path.elevationMm) + to }
    }),
    props: view.props.map(prop => {
      // Ground-standing props already query the provider at their anchor.
      if (!onRock(prop) || hasAbsolutePropElevation(prop) || !(prop.roomId || prop.mount || prop.pinnedMount || prop.growth)) return prop
      const offset = prop.mount ? wallOffsets.get(prop.mount.hostId) ?? offsetAt(prop) : offsetAt(prop)
      if (!offset) return prop
      const mount = prop.mount, light = mount?.lightPositionMm
      return { ...prop, elevationMm: prop.elevationMm + offset,
        ...(mount && { mount: { ...mount, elevationMm: mount.elevationMm + offset,
          ...(light && { lightPositionMm: { ...light, elevationMm: light.elevationMm + offset } }) } }) }
    }),
    lights: view.lights.map(light => {
      const offset = onRock(light) && !light.airborne && light.supportElevationMm === undefined ? offsetAt(light) : 0
      return offset ? { ...light, elevationMm: light.elevationMm + offset } : light
    }),
  }
}
