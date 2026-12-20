import type { PointMm, PropCategory, PropGlowV2, PropV2 } from '../world.js'

export const propModuleKinds = ['counter', 'bookcase', 'shelf', 'table', 'fence', 'stall', 'lamp', 'sign', 'flag', 'flower-box'] as const
export type PropModuleKindV2 = typeof propModuleKinds[number]
export type JoinablePropModuleKindV2 = Extract<PropModuleKindV2, 'counter' | 'bookcase' | 'shelf' | 'table' | 'fence' | 'stall'>
export type MountablePropModuleKindV2 = Exclude<PropModuleKindV2, JoinablePropModuleKindV2>
export type PropEndV2 = 'start' | 'end'

export interface PropJoinEndV2 {
  peerId: string
  peerEnd: PropEndV2
  relationKey: string
  turn: 'straight' | 'corner'
  owner: boolean
  gapMm: number
  /** Distance from the authored cap to the effective cap, along its inward direction. */
  trimMm: number
  /** Open edge of the prop body in world coordinates, ordered across the local depth. */
  edgeMm: [PointMm, PointMm]
  /** Keyed only on the unique owner. All coordinates are in world millimetres. */
  polygonMm?: PointMm[]
  /** Boundary edges of the splice, excluding cross-sections where it meets either module. */
  exposedEdgesMm?: [PointMm, PointMm][]
}

export interface PropJointV2 {
  kind: JoinablePropModuleKindV2
  axis: 'x'
  ends: Partial<Record<PropEndV2, PropJoinEndV2>>
}

export interface PropMountV2 {
  kind: 'wall' | 'door-post' | 'bridge-post'
  moduleKind: MountablePropModuleKindV2
  hostId: string
  openingId?: string
  relationKey: string
  /** Nearest point on the actual mounting face, separate from the effective prop center. */
  anchorMm: PointMm
  yawDeg: number
  offsetMm: number
  elevationMm: number
  /** The fixture radiates at this position relative to the same floor datum as PropV2. */
  lightPositionMm?: PointMm & { elevationMm: number }
}

export interface ResolvedPropV2 extends PropV2 {
  joint?: PropJointV2
  mount?: PropMountV2
  growth?: 'moss' | 'vine'
}

const inferredKinds: Partial<Record<PropCategory, PropModuleKindV2>> = {
  'counter-kitchen': 'counter', 'trestle-table': 'table', 'watch-table': 'table',
  'wooden-fence': 'fence', 'market-stall': 'stall', 'street-lamp': 'lamp',
  'notice-board': 'sign', 'trail-sign': 'sign',
}

/** Explicit module intent takes precedence over the built-in category mapping. */
export function propModuleKind(prop: Pick<PropV2, 'category' | 'moduleKind'>): PropModuleKindV2 | undefined {
  return prop.moduleKind ?? inferredKinds[prop.category]
}

export function isMountablePropModule(kind: PropModuleKindV2): kind is MountablePropModuleKindV2 {
  return kind === 'lamp' || kind === 'sign' || kind === 'flag' || kind === 'flower-box'
}

/** Fixture defaults are used only for procedural lamps. A null light is explicitly off. */
export const moduleLampGlow: Readonly<PropGlowV2> = { color: '#ffc087', radiusMm: 6500, intensity: 1.3, flicker: .06 }

export function propFixtureGlow(prop: ResolvedPropV2): PropGlowV2 | null | undefined {
  if (prop.glow !== undefined) return prop.glow
  if ((prop.moduleKind || prop.mount || prop.pinnedMount) && propModuleKind(prop) === 'lamp' && acceptsPropRelationGeometry(prop)) {
    return moduleLampGlow
  }
}

/** The light is offset along the fixture's local depth axis, including a mirrored fixed light. */
export function propGlowPoint(prop: ResolvedPropV2): PointMm {
  if (prop.mount?.lightPositionMm) return prop.mount.lightPositionMm
  if (!prop.pinnedMount || propModuleKind(prop) !== 'lamp') return prop.positionMm
  const angle = prop.rotationDeg * Math.PI / 180
  const offset = prop.sizeMm.depth * (prop.scale ?? 1) * (prop.mirrored ? -.18 : .18)
  return { x: Math.round(prop.positionMm.x - Math.sin(angle) * offset), y: Math.round(prop.positionMm.y + Math.cos(angle) * offset) }
}

/** User meshes keep their own topology and dimensions. */
export function acceptsPropRelationGeometry(prop: PropV2): boolean {
  return !prop.token && !prop.modelAssetId && !prop.packAssetId && !prop.textureAssetId && !prop.sideTextureAssetId
    && prop.sizeMm.width > 0 && prop.sizeMm.depth > 0 && prop.sizeMm.height > 0 && prop.volumeKind !== 'flat'
}

/** Bounds along the authored local width, expressed in scaled millimetres. */
export function propJointSpanMm(prop: Pick<ResolvedPropV2, 'sizeMm' | 'scale' | 'joint'>): [number, number] {
  const half = prop.sizeMm.width * (prop.scale ?? 1) / 2
  return [-half + (prop.joint?.ends.start?.trimMm ?? 0), half - (prop.joint?.ends.end?.trimMm ?? 0)]
}

export function propJointFootprintsMm(prop: ResolvedPropV2): PointMm[][] {
  if (!prop.joint) return []
  const [start, end] = propJointSpanMm(prop)
  const depth = prop.sizeMm.depth * (prop.scale ?? 1) / 2
  const angle = prop.rotationDeg * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
  const corners = [[start, -depth], [end, -depth], [end, depth], [start, depth]].map(([x, y]) => ({
    x: Math.round(prop.positionMm.x + x * c - y * s), y: Math.round(prop.positionMm.y + x * s + y * c),
  }))
  const connectors = Object.values(prop.joint.ends).flatMap(end => end.polygonMm?.length ? [end.polygonMm] : [])
  return [corners, ...connectors]
}
