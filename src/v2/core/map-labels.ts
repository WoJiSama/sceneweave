import { pointInPolygonMm, pointInResolvedMask } from './audience.js'
import { distancePointToSegmentMm } from './topology.js'
import type { BoundsMm, Id, PathV2, PointMm, RoomV2, StreetAddressV2, TerrainAreaV2, WorldViewV2 } from './world.js'

export interface MapLabelEntry {
  id: Id
  spaceId?: Id
  kind: 'room' | 'path' | 'terrain'
  name: string
  address: string
  streetId?: Id
  number: string
  landmark: boolean
  positionMm: PointMm
  elevationMm: number
  spanMm: number
  /** Optional host centerline for curved cartographic lettering along roads & rivers. */
  curveMm?: PointMm[]
  /** Distinguishes curved river lettering from land/road lettering. */
  isWater?: boolean
}

type Place = RoomV2 | PathV2 | TerrainAreaV2

function alongLine(points: PointMm[], ratio: number): PointMm {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y))
  let remaining = lengths.reduce((a, b) => a + b, 0) * ratio
  for (const [i, length] of lengths.entries()) {
    if (length && remaining <= length) {
      const a = points[i], b = points[i + 1]
      return { x: Math.round(a.x + (b.x - a.x) * remaining / length), y: Math.round(a.y + (b.y - a.y) * remaining / length) }
    }
    remaining -= length
  }
  return points.at(-1)!
}

function polygonAnchor(points: PointMm[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const p of points) {
    left = Math.min(left, p.x)
    right = Math.max(right, p.x)
    top = Math.min(top, p.y)
    bottom = Math.max(bottom, p.y)
  }
  const center = { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) }
  if (pointInPolygonMm(center, points)) return center
  // For a concave footprint, use the widest interior interval on the middle scanline.
  const xs: number[] = []
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length]
    if ((a.y > center.y) !== (b.y > center.y)) xs.push(a.x + (b.x - a.x) * (center.y - a.y) / (b.y - a.y))
  }
  xs.sort((a, b) => a - b)
  let width = 0
  for (let i = 1; i < xs.length; i += 2) {
    if (xs[i] - xs[i - 1] <= width) continue
    width = xs[i] - xs[i - 1]
    center.x = Math.round((xs[i] + xs[i - 1]) / 2)
  }
  return center
}

export function mapLabelAnchor(place: Place, includeOffset = true): PointMm {
  const center = 'centerlineMm' in place ? alongLine(place.centerlineMm, 0.5)
    : 'fluid' in place && place.fluid?.centerlineMm?.length ? alongLine(place.fluid.centerlineMm, 0.23)
      : polygonAnchor(place.polygonMm)
  const offset = includeOffset && place.mapLabel?.offsetMm
  return offset ? { x: center.x + offset.x, y: center.y + offset.y } : center
}

/** Only call on the resolved floor for the requested audience. Work names never supply missing signs. */
export function collectMapLabels(view: WorldViewV2, bounds: BoundsMm = view.boundsMm): MapLabelEntry[] {
  const labels: MapLabelEntry[] = []
  const streets = new Map<Id, string>()
  const add = (place: Place, kind: MapLabelEntry['kind'], address?: StreetAddressV2) => {
    const name = place.mapLabel?.name ?? ''
    const street = address && streets.get(address.streetId)
    if (!name && !street) return
    const positionMm = mapLabelAnchor(place)
    const { x, y } = positionMm
    if (x < bounds.x || x > bounds.x + bounds.width || y < bounds.y || y > bounds.y + bounds.height) return
    if (view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, positionMm))) return
    let spanMm = 0
    if ('purpose' in place) {
      const [a, b] = place.polygonMm
      spanMm = Math.hypot(a.x - b.x, a.y - b.y)
    }
    let curveMm: PointMm[] | undefined
    const isWater = 'kind' in place && place.kind === 'water'
    if (place.mapLabel?.curveAlongHost !== false && !place.mapLabel?.offsetMm) {
      if ('centerlineMm' in place && place.centerlineMm.length >= 2) {
        curveMm = place.centerlineMm
      } else if ('fluid' in place && place.fluid?.centerlineMm && place.fluid.centerlineMm.length >= 2) {
        curveMm = place.fluid.centerlineMm
      }
    }
    labels.push({ id: place.id, kind, positionMm, name, elevationMm: place.elevationMm, spanMm,
      ...(place.spaceId && { spaceId: place.spaceId }),
      ...(curveMm && { curveMm }),
      ...(isWater && { isWater: true }),
      landmark: !!place.mapLabel?.landmark, streetId: street ? address?.streetId : undefined,
      address: street && address ? street + '-' + address.number : '', number: street && address ? address.number : '' })
  }
  for (const path of view.paths) {
    if (path.kind === 'road' && path.mapLabel) streets.set(path.id, path.mapLabel.name)
    add(path, 'path')
  }
  for (const area of view.terrainAreas) add(area, 'terrain')
  for (const room of view.rooms) add(room, 'room', room.address)
  return labels
}

function nearestStreet(point: PointMm, streets: PathV2[]) {
  let best: { distance: number; streetId: Id; along: number; odd: boolean } | undefined
  for (const street of streets) {
    let along = 0
    for (let i = 1; i < street.centerlineMm.length; i++) {
      const a = street.centerlineMm[i - 1], b = street.centerlineMm[i]
      const dx = b.x - a.x, dy = b.y - a.y
      if (!dx && !dy) continue
      const hit = distancePointToSegmentMm(point, a, b)
      const distance = hit.distMm - street.widthMm / 2
      if (distance <= 4500 && (!best || distance < best.distance)) {
        best = { streetId: street.id, distance, along: along + hit.offsetMm, odd: dx * (point.y - a.y) < dy * (point.x - a.x) }
      }
      along += Math.hypot(dx, dy)
    }
  }
  return best
}

/** Propose only missing numbers, using visible external doors and named roads on this floor. */
export function planStreetNumbers(view: WorldViewV2, streetId?: Id) {
  if (view.audience !== 'player') throw new Error('请先准备玩家视图再分配门牌')
  const streets = view.paths.filter(path => path.kind === 'road' && path.mapLabel)
  const rooms = new Map(view.rooms.map(room => [room.id, room]))
  const occupied = new Map<Id, Set<string>>()
  for (const { id } of streets) occupied.set(id, new Set())
  for (const { address } of view.rooms) if (address) occupied.get(address.streetId)?.add(address.number)
  const entrances = new Map<Id, NonNullable<ReturnType<typeof nearestStreet>>>()
  const hidden = (p: PointMm) => view.privacyMasks.some(mask => pointInResolvedMask(mask, p))
  for (const wall of view.walls) {
    if (wall.roomIds.length !== 1 || !wall.openings.length) continue
    const room = rooms.get(wall.roomIds[0])
    if (!room || room.address || hidden(mapLabelAnchor(room, false))) continue
    const a = wall.startMm, b = wall.endMm
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!length) continue
    for (const opening of wall.openings) {
      if (opening.kind !== 'door' || (opening.secret && !opening.revealed)) continue
      const t = opening.centerOffsetMm / length
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
      if (hidden(p)) continue
      const nearest = nearestStreet(p, streets)
      if (nearest && nearest.distance < (entrances.get(room.id)?.distance ?? Infinity)) entrances.set(room.id, nearest)
    }
  }
  const changes: { roomId: Id; address: StreetAddressV2 }[] = []
  const counters = new Map<Id, [number, number]>()
  for (const [roomId, hit] of [...entrances].sort(([, a], [, b]) => a.along - b.along)) {
    if (streetId && hit.streetId !== streetId) continue
    const taken = occupied.get(hit.streetId)!
    const next: [number, number] = counters.get(hit.streetId) ?? [2, 1]
    const side = hit.odd ? 1 : 0
    while (taken.has(String(next[side]))) next[side] += 2
    changes.push({ roomId, address: { streetId: hit.streetId, number: String(next[side]) } })
    next[side] += 2
    counters.set(hit.streetId, next)
  }
  return changes
}
