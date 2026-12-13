import * as THREE from 'three'
import type { PathV2, PropV2 } from '@sceneweave/core'
import { acrossPath, atDistance, type PathCurve } from './path-profile.js'

export interface BridgeDeck {
  path: PathV2
  curve: PathCurve
  width: number
  length: number
  widthAt(distance: number): number
  pointAt(distance: number, offset?: number, drop?: number): THREE.Vector3
}

export interface BridgeRailPose {
  position: THREE.Vector3
  rotation: THREE.Quaternion
}

export function applyBridgeRailPose(node: THREE.Object3D, pose: BridgeRailPose | undefined): void {
  if (!pose) return
  node.position.copy(pose.position)
  node.quaternion.copy(pose.rotation)
}

type Side = -1 | 1
type Span = [from: number, to: number]
export type BridgeRailingCoverage = Record<Side, Span[]>

interface RailCandidate {
  bridge: BridgeDeck
  prop: PropV2
  side: Side
  offset: number
  from: number
  to: number
  depth: number
  facing: THREE.Vector2
}

function railCandidate(prop: PropV2, bridge: BridgeDeck, stations: THREE.Vector2[]): RailCandidate | undefined {
  const { path, width, length, curve } = bridge
  if (path.floorId !== prop.floorId || Math.abs(path.elevationMm - prop.elevationMm) > 20) return
  const scale = prop.scale ?? 1
  const span = prop.sizeMm.width / 1000 * scale
  const depth = prop.sizeMm.depth / 1000 * scale
  if (span < depth * 2 || span >= length || depth > width * 0.35) return
  const center = new THREE.Vector2(prop.positionMm.x / 1000, prop.positionMm.y / 1000)
  const extent = width / 2 + 0.34
  let squaredDistance = extent ** 2
  let distance = -1
  for (let i = 1; i < stations.length; i++) {
    const from = stations[i - 1], to = stations[i]
    if (center.x < Math.min(from.x, to.x) - extent || center.x > Math.max(from.x, to.x) + extent ||
      center.y < Math.min(from.y, to.y) - extent || center.y > Math.max(from.y, to.y) + extent) continue
    const dx = to.x - from.x, dz = to.y - from.y, spanSquared = dx * dx + dz * dz
    if (spanSquared === 0) continue
    const t = THREE.MathUtils.clamp(((center.x - from.x) * dx + (center.y - from.y) * dz) / spanSquared, 0, 1)
    const error = (center.x - from.x - t * dx) ** 2 + (center.y - from.y - t * dz) ** 2
    if (error >= squaredDistance) continue
    squaredDistance = error
    distance = (i - 1 + t) / (stations.length - 1) * length
  }
  const from = distance - span / 2, to = distance + span / 2
  if (from < 0 || to > length) return
  const across = acrossPath(curve, distance)
  const offset = center.sub(atDistance(curve, distance)).dot(across)
  const edgeGap = Math.abs(offset) - width / 2
  const yaw = THREE.MathUtils.degToRad(prop.rotationDeg)
  const facing = new THREE.Vector2(Math.cos(yaw), Math.sin(yaw))
  if (edgeGap < -width * 0.17 || edgeGap > Math.min(0.34, Math.max(depth * 1.5, width * 0.15)) ||
    Math.abs(across.dot(facing)) > 0.17) return
  // The two feet must lie on one gently turning section of the same edge.
  if (acrossPath(curve, from).dot(acrossPath(curve, to)) < 0.96) return
  return { bridge, prop, side: offset > 0 ? 1 : -1, offset, from, to, depth, facing }
}

function adjacent(a: RailCandidate, b: RailCandidate): boolean {
  const span = Math.min(a.to - a.from, b.to - b.from)
  return Math.abs(a.to - b.from) <= Math.min(0.16, span * 0.15)
    && Math.abs(a.offset - b.offset) <= Math.max(0.06, Math.min(a.depth, b.depth) * 0.35)
    && Math.abs(a.depth - b.depth) < 0.05
    && Math.abs(a.prop.sizeMm.height * (a.prop.scale ?? 1) - b.prop.sizeMm.height * (b.prop.scale ?? 1)) <= 120
}

function railingPose({ bridge, from, to, side, depth, facing }: RailCandidate): BridgeRailPose {
  const foot = (distance: number) => bridge.pointAt(distance, side * (bridge.widthAt(distance) / 2 - depth / 2 - 0.012))
  const start = foot(from), end = foot(to)
  const along = end.clone().sub(start).normalize()
  if (along.x * facing.x + along.z * facing.y < 0) along.negate()
  const across = new THREE.Vector3(-along.z, 0, along.x).normalize()
  const up = across.clone().cross(along)
  // Fit the rigid piece to the chord. Its intermediate feet sit inside the arch deck.
  const position = start.lerp(end, 0.5)
  position.y -= 0.009
  const rotation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(along, up, across))
  return { position, rotation }
}

export function resolveBridgeRailings(bridges: BridgeDeck[], props: PropV2[]): {
  poses: ReadonlyMap<string, BridgeRailPose>
  occupied: ReadonlyMap<BridgeDeck, BridgeRailingCoverage>
} {
  const poses = new Map<string, BridgeRailPose>()
  const occupied = new Map<BridgeDeck, BridgeRailingCoverage>()
  if (!bridges.length) return { poses, occupied }
  // Editor layer IDs and masked sightlines are stripped from player views.
  const rails = props.filter(prop => prop.category === 'bridge-rail' && prop.layer === 'object'
    && !prop.roomId && !prop.token && !prop.glow && !prop.modelAssetId
    && prop.sizeMm.depth > 0 && prop.sizeMm.height > 0
    && (prop.volumeKind === undefined || prop.volumeKind === 'rail'))
  if (!rails.length) return { poses, occupied }

  const candidates = new Map<PropV2, RailCandidate[]>()
  for (const bridge of bridges) {
    const count = THREE.MathUtils.clamp(Math.ceil(bridge.length / 0.18), 1, 512)
    const stations = Array.from({ length: count + 1 }, (_, i) => atDistance(bridge.curve, i * bridge.length / count))
    for (const prop of rails) {
      const candidate = railCandidate(prop, bridge, stations)
      if (candidate) candidates.set(prop, [...candidates.get(prop) ?? [], candidate])
    }
  }
  const byBridge = new Map<BridgeDeck, Record<Side, RailCandidate[]>>()
  for (const matches of candidates.values()) {
    if (matches.length !== 1) continue
    const [match] = matches
    const neighbors = byBridge.get(match.bridge) ?? { [-1]: [], 1: [] }
    neighbors[match.side].push(match)
    byBridge.set(match.bridge, neighbors)
  }
  for (const [bridge, sides] of byBridge) {
    const spans: BridgeRailingCoverage = { [-1]: [], 1: [] }
    for (const side of [-1, 1] as const) {
      const entries = sides[side].sort((a, b) => a.from - b.from)
      let start = 0
      for (let i = 1; i <= entries.length; i++) {
        if (i < entries.length && adjacent(entries[i - 1], entries[i])) continue
        const row = entries.slice(start, i)
        start = i
        // A lone rail can be scenery. Require stronger evidence when the bridge already has its own railing.
        const minimum = bridge.path.railing ? 3 : 2
        if (row.length < minimum) continue
        spans[side].push([row[0].from, row[row.length - 1].to])
        for (const rail of row) poses.set(rail.prop.id, railingPose(rail))
      }
    }
    if (spans[-1].length || spans[1].length) occupied.set(bridge, spans)
  }
  return { poses, occupied }
}

export function nativeRailingSpans(length: number, footWidth: number, covered: Span[] = []): Span[] {
  const spans: Span[] = []
  const inset = footWidth / 2 + 0.006
  const add = (from: number, to: number) => { if (to - from >= footWidth * 2) spans.push([from, to]) }
  let from = inset
  const end = length - inset
  for (const [start, stop] of covered) {
    add(from, Math.min(end, start - inset))
    from = Math.max(from, stop + inset)
  }
  add(from, end)
  return spans
}
