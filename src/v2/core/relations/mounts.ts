import type { PointMm, PropV2, WorldViewV2 } from '../world.js'
import { measureFluidBridgeDeckMm } from '../fluid-bridge.js'
import { createGroundSamplerMm } from './ground.js'
import { acceptsPropRelationGeometry, isMountablePropModule, propModuleKind } from './prop-types.js'
import type { MountablePropModuleKindV2, PropMountV2, ResolvedPropV2 } from './prop-types.js'
import { along, compareId, difference, dot, isCovered, lineFrame, round, touchesLine } from './prop-relation-geometry.js'
import type { DerivedRelationRecordV2 } from './types.js'

const clearance = 64
const wallReachMm = 740
const bridgeReachMm = 1150
type Dimensions = PropV2['sizeMm']
type Candidate = {
  source: PropV2
  mount: PropMountV2
  position: PointMm
  size: Dimensions
  footprint: PointMm[]
  distance: number
  priority: number
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

function mountedSize(prop: PropV2, kind: MountablePropModuleKindV2): Dimensions {
  const scale = prop.scale ?? 1
  const width = prop.sizeMm.width * scale, height = prop.sizeMm.height * scale, depth = prop.sizeMm.depth * scale
  if (kind === 'lamp') return { width: Math.round(clamp(width, 270, 480)), depth: Math.round(clamp(depth, 240, 560)), height: Math.round(clamp(height * .42, 380, 720)) }
  if (kind === 'flag') return { width: Math.round(clamp(width, 280, 1350)), depth: Math.round(clamp(depth, 150, 420)), height: Math.round(clamp(height, 430, 1600)) }
  if (kind === 'flower-box') return { width: Math.round(clamp(width, 320, 1600)), depth: Math.round(clamp(depth, 180, 500)), height: Math.round(clamp(height, 220, 560)) }
  return { width: Math.round(clamp(width, 340, 1500)), depth: Math.round(clamp(depth, 90, 240)), height: Math.round(clamp(height, 250, 1150)) }
}

function makeCandidate(view: WorldViewV2, source: PropV2, moduleKind: MountablePropModuleKindV2, size: Dimensions,
  host: Pick<PropMountV2, 'kind' | 'hostId' | 'openingId'>, face: PointMm, axis: PointMm, normal: PointMm,
  elevation: number, side: number, slot: string): Candidate | undefined {
  const offset = size.depth / 2 + 12
  const center = along(face, normal, offset)
  const footprint = [-1, 1].flatMap((side, i) => [i ? 1 : -1, i ? -1 : 1]
    .map(end => round(along(along(center, axis, end * (size.width / 2 + 10)), normal, side * (size.depth / 2 + 10)))))
  const position = round(center), anchorMm = round(face)
  const bulb = round(along(center, normal, size.depth * .18))
  if (isCovered(view, footprint) || isCovered(view, [source.positionMm, anchorMm, position])
    || moduleKind === 'lamp' && isCovered(view, [bulb])) return
  const distance = Math.hypot(center.x - source.positionMm.x, center.y - source.positionMm.y)
  if (distance > (host.kind === 'bridge-post' ? bridgeReachMm : wallReachMm)) return
  const elevationMm = Math.round(elevation)
  const yawDeg = (Math.round(Math.atan2(axis.y * side, axis.x * side) * 180_000_000 / Math.PI) / 1_000_000 + 360) % 360
  const relationKey = JSON.stringify([host.kind === 'bridge-post' ? 'bridge-mount' : 'wall-mount', source.id, host.hostId,
    host.openingId ?? null, side, slot, anchorMm.x, anchorMm.y, yawDeg, elevationMm, size.width, size.depth, size.height])
  return { source, position, size, footprint, distance, priority: host.kind === 'wall' ? 1 : 0,
    mount: { ...host, moduleKind, anchorMm, yawDeg, elevationMm, offsetMm: Math.round(offset), relationKey,
      ...(moduleKind === 'lamp' && { lightPositionMm: { ...bulb, elevationMm: Math.round(elevation + size.height * .6) } }) } }
}

function wallCandidates(view: WorldViewV2, prop: PropV2, kind: MountablePropModuleKindV2, size: Dimensions): Candidate[] {
  const candidates: Candidate[] = []
  for (const wall of view.walls) {
    if (wall.floorId !== view.floor.id || wall.heightMm < size.height + 320 || Math.abs(prop.elevationMm - wall.elevationMm) > 2800) continue
    const frame = lineFrame(wall.startMm, wall.endMm)
    if (!frame) continue
    const delta = difference(prop.positionMm, wall.startMm)
    const offset = dot(delta, frame.direction), sideDistance = dot(delta, frame.normal)
    if (Math.abs(sideDistance) > wallReachMm + wall.thicknessMm / 2 + size.depth || offset < -wallReachMm || offset > frame.length + wallReachMm) continue
    const side = sideDistance < 0 ? -1 : 1
    const normal = { x: frame.normal.x * side, y: frame.normal.y * side }
    const centerLimit = size.width / 2 + clearance
    if (frame.length < centerLimit * 2) continue
    const [base, top] = [wall.elevationMm, wall.elevationMm + wall.heightMm]
    const defaultHeight = kind === 'flower-box' ? 780 : kind === 'lamp' ? 1280 : kind === 'flag' ? 1050 : 1360
    const elevation = clamp(prop.elevationMm - base > 200 ? prop.elevationMm : base + defaultHeight, base + 140, top - size.height - 105)
    const openings = wall.openings.filter(opening => !opening.secret || opening.revealed || view.audience === 'gm')
    const overlapsElevation = (opening: typeof openings[number]) =>
      elevation + size.height + clearance > base + opening.sillMm && elevation - clearance < base + opening.sillMm + opening.heightMm
    const tryAt = (station: number, mountKind: PropMountV2['kind'], slot: string, openingId?: string) => {
      if (station < centerLimit || station > frame.length - centerLimit) return
      if (openings.some(opening => Math.abs(station - opening.centerOffsetMm) < opening.widthMm / 2 + centerLimit - .1
        && overlapsElevation(opening))) return
      const face = along(along(wall.startMm, frame.direction, station), normal, wall.thicknessMm / 2)
      const candidate = makeCandidate(view, prop, kind, size, { kind: mountKind, hostId: wall.id, ...(openingId && { openingId }) },
        face, frame.direction, normal, elevation, side, slot)
      if (candidate) candidates.push(candidate)
    }
    for (const opening of openings) {
      for (const end of [-1, 1]) {
        const station = opening.centerOffsetMm + end * (opening.widthMm / 2 + centerLimit + 18)
        if (kind === 'lamp' && opening.kind === 'door') tryAt(station, 'door-post', String(end), opening.id)
        else if (overlapsElevation(opening)) tryAt(station, 'wall', `opening-edge/${end}`, opening.id)
      }
    }
    tryAt(clamp(offset, centerLimit, frame.length - centerLimit), 'wall', 'face')
  }
  return candidates
}

function bridgeCandidates(view: WorldViewV2, prop: PropV2, size: Dimensions, ground: (p: PointMm) => number): Candidate[] {
  const candidates: Candidate[] = []
  for (const path of view.paths) {
    if (path.kind !== 'bridge' || path.floorId !== view.floor.id || !path.railing || path.widthMm < 650 || path.centerlineMm.length < 2) continue
    if ([path.centerlineMm[0], path.centerlineMm.at(-1)!].every(head => Math.hypot(head.x - prop.positionMm.x, head.y - prop.positionMm.y) > bridgeReachMm + path.widthMm / 2)) continue
    const jetty = path.bridgeProfile ? path.bridgeProfile === 'jetty' : view.derivedRelations?.byEntityId[path.id]?.kind === 'path-water-jetty'
    const deck = measureFluidBridgeDeckMm(path, ground, jetty)
    if (!deck) continue
    // The actual rail starts one half-post and a small clearance inside each landing.
    const inset = Math.min(70, path.widthMm * .06) / 2 + 6
    for (const end of [0, 1]) {
      const station = end ? deck.lengthMm - inset : inset
      const across = deck.acrossAt(station), axis = { x: across.y, y: -across.x }
      for (const side of [-1, 1]) {
        const normal = { x: across.x * side, y: across.y * side }
        const face = deck.pointAt(station, side * Math.max(0, deck.widthAt(station) / 2 - 68))
        const base = prop.roomId ? prop.elevationMm : ground(prop.positionMm) + prop.elevationMm - view.floor.elevationMm
        if (Math.abs(face.elevationMm - base) > 1400) continue
        const candidate = makeCandidate(view, prop, 'lamp', size, { kind: 'bridge-post', hostId: path.id }, face,
          axis, normal, face.elevationMm + 840 - size.height / 2, side, String(end))
        if (candidate) candidates.push(candidate)
      }
    }
  }
  return candidates
}

type Occupied = { elevationMm: number; height: number; footprint: PointMm[] }

function frozenFootprint(prop: PropV2): Occupied {
  const angle = prop.rotationDeg * Math.PI / 180, scale = prop.scale ?? 1
  const axis = { x: Math.cos(angle), y: Math.sin(angle) }, normal = { x: -axis.y, y: axis.x }
  const half = prop.sizeMm.width * scale / 2 + 10, depth = prop.sizeMm.depth * scale / 2 + 10
  return { elevationMm: prop.elevationMm, height: prop.sizeMm.height * scale,
    footprint: [[-half, -depth], [half, -depth], [half, depth], [-half, depth]].map(([x, y]) =>
      round(along(along(prop.positionMm, axis, x), normal, y))) }
}

function mountConflict(a: Occupied, b: Occupied) {
  return a.elevationMm + a.height + clearance > b.elevationMm && b.elevationMm + b.height + clearance > a.elevationMm &&
    (a.footprint.some((p, i) => touchesLine(b.footprint, p, a.footprint[(i + 1) % a.footprint.length], clearance / 2)) ||
      touchesLine(a.footprint, b.footprint[0], b.footprint[1], clearance / 2))
}

export function resolvePropMounts(view: WorldViewV2, ground: (p: PointMm) => number = createGroundSamplerMm(view)) {
  const candidates: Candidate[] = []
  const occupied: Occupied[] = []
  for (const prop of view.props) {
    const kind = propModuleKind(prop)
    if (prop.airborne || !kind || !isMountablePropModule(kind) || prop.floorId !== view.floor.id || !acceptsPropRelationGeometry(prop)) continue
    if (view.audience === 'player' && prop.visibility !== 'public') continue
    if (prop.pinnedMount) { occupied.push(frozenFootprint(prop)); continue }
    if (prop.autoMount === false) continue
    const size = mountedSize(prop, kind)
    candidates.push(...wallCandidates(view, prop, kind, size))
    if (kind === 'lamp') candidates.push(...bridgeCandidates(view, prop, size, ground))
  }
  candidates.sort((a, b) => a.priority - b.priority || a.distance - b.distance || compareId(a.mount.relationKey, b.mount.relationKey))
  const props = new Map<string, ResolvedPropV2>(), records: DerivedRelationRecordV2[] = []
  for (const candidate of candidates) {
    const { source, mount, position, size } = candidate
    const occupancy = { footprint: candidate.footprint, height: size.height, elevationMm: mount.elevationMm }
    if (props.has(source.id) || occupied.some(existing => mountConflict(occupancy, existing))) continue
    occupied.push(occupancy)
    props.set(source.id, { ...source, positionMm: position, sizeMm: size, rotationDeg: mount.yawDeg, elevationMm: mount.elevationMm,
      mirrored: false, scale: 1, mount })
    records.push({ key: mount.relationKey, kind: mount.kind === 'bridge-post' ? 'bridge-mount' : 'wall-mount', entityId: source.id,
      ...(mount.kind !== 'bridge-post' && { wallId: mount.hostId }), sourceIds: [source.id, mount.hostId],
      intentOwner: { kind: 'prop', id: source.id }, mode: mount.kind })
  }
  return { props, records }
}
