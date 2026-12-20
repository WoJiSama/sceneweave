import type { BuildingV2, Id, PointMm, RoomV2, WallStyleKind } from './world.js'

export const ROOF_STYLES = ['gable', 'hip', 'gambrel', 'saltbox', 'battlement', 'spire', 'flat', 'terrace', 'none'] as const
export type RoofStyle = (typeof ROOF_STYLES)[number]

export const FACADE_STYLES = ['shuttered', 'half-timber', 'arched-stone', 'shopfront', 'bay-balcony'] as const
export type FacadeStyleKind = (typeof FACADE_STYLES)[number]

export const BUILDING_ATTACHMENT_KINDS = [
  'chimney',
  'dormer',
  'flowerbox',
  'ivy',
  'awning',
  'balcony',
  'pennant',
  'door-lantern',
] as const
export type BuildingAttachmentKind = (typeof BUILDING_ATTACHMENT_KINDS)[number]

export type BuildingStoreys = 1 | 2 | 3 | 4 | 5 | 6

export const DEFAULT_ROUND_TOWER_SEGMENTS = 16
export const MIN_ROUND_TOWER_RADIUS_MM = 800
export const MAX_ROUND_TOWER_RADIUS_MM = 25000
export const MIN_ROUND_TOWER_SEGMENTS = 12
export const MAX_ROUND_TOWER_SEGMENTS = 36

export const MIN_STOREY_HEIGHT_MM = 2000
export const MAX_STOREY_HEIGHT_MM = 6000
export const DEFAULT_STOREY_HEIGHT_MM = 2700

export const MIN_WINDOW_SPACING_MM = 900
export const MAX_WINDOW_SPACING_MM = 6000
export const DEFAULT_WINDOW_SPACING_MM = 1800

export const MAX_BUILDING_FACE_OVERRIDES = 32
export const MAX_BUILDING_ATTACHMENT_OVERRIDES = 64

export interface RoundTowerSpecV2 {
  centerMm: PointMm
  radiusMm: number
  segments?: number
  /** Angle of the first vertex, measured counterclockwise from the positive x axis. */
  phaseDeg?: number
}

export interface BuildingAttachmentsV2 {
  chimney?: boolean
  chimneyStyle?: 'stone' | 'brick' | 'industrial'
  dormers?: 'none' | 'auto' | 'dense'
  flowerboxes?: boolean
  flowerTone?: 'warm' | 'wild' | 'ivory' | 'herbs'
  ivy?: 'none' | 'light' | 'lush'
  doorLantern?: boolean
  awning?: boolean
  balcony?: boolean
  towerPennant?: boolean
  pennantColor?: string
}

export interface BuildingFaceOverrideV2 {
  facadeStyle?: FacadeStyleKind
  wallStyle?: WallStyleKind
  windowSpacingMm?: number
  flowerboxes?: boolean
  ivy?: 'none' | 'light' | 'lush'
  awning?: boolean
  balcony?: boolean
  tint?: string
}

export interface BuildingAttachmentOverrideV2 {
  id: Id
  kind: BuildingAttachmentKind
  edgeIndex?: number
  alongRatio?: number
  positionMm?: PointMm
  offsetMm?: number
  deleted?: boolean
  pinned?: boolean
  color?: string
  style?: string
}

export interface BuildingRoomOverridesV2 {
  mirroredX?: boolean
  mirroredY?: boolean
  saltboxSide?: -1 | 1
  faceOverrides?: Record<string, BuildingFaceOverrideV2>
  attachmentOverrides?: BuildingAttachmentOverrideV2[]
}

export interface BuildingStoreySectionV2 {
  /** References the original room when this editable room was converted from an upper storey. */
  sourceRoomId?: Id
  storeyNumber: BuildingStoreys
  storeys: BuildingStoreys
  heightMm: number
  hasRoof: boolean
}

export interface BuildingProfileV2 extends BuildingRoomOverridesV2 {
  storeys?: BuildingStoreys
  storeyHeightMm?: number
  facadeStyle?: FacadeStyleKind
  windowSpacingMm?: number
  attachments?: BuildingAttachmentsV2
  roomOverrides?: Record<Id, BuildingRoomOverridesV2>
}

function roundIntMm(value: number): number {
  const rounded = Math.round(value) + 0
  if (!Number.isSafeInteger(rounded)) {
    throw new RangeError('Millimetre coordinate exceeds safe integer range')
  }
  return rounded
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) throw new RangeError('Expected a finite integer')
  return Math.max(min, Math.min(max, Math.round(value))) + 0
}

/**
 * Deterministic CCW regular polygon approximating a round tower footprint in integer millimetres.
 * Starts at angle 0 (+x) and guarantees no duplicate adjacent vertices.
 */
export function buildCirclePolygonMm(
  centerMm: PointMm,
  radiusMm: number,
  segments = DEFAULT_ROUND_TOWER_SEGMENTS,
  phaseDeg = 0,
): PointMm[] {
  if (!Number.isFinite(centerMm?.x) || !Number.isFinite(centerMm?.y)) {
    throw new RangeError('Expected finite tower center coordinates')
  }
  const cx = roundIntMm(centerMm.x)
  const cy = roundIntMm(centerMm.y)
  const r = clampInt(radiusMm, MIN_ROUND_TOWER_RADIUS_MM, MAX_ROUND_TOWER_RADIUS_MM)
  const segs = clampInt(segments, MIN_ROUND_TOWER_SEGMENTS, MAX_ROUND_TOWER_SEGMENTS)

  const vertices: PointMm[] = []
  for (let i = 0; i < segs; i++) {
    const angle = (phaseDeg * Math.PI) / 180 + (i * 2 * Math.PI) / segs
    const pt: PointMm = {
      x: roundIntMm(cx + Math.cos(angle) * r),
      y: roundIntMm(cy + Math.sin(angle) * r),
    }
    const prev = vertices[vertices.length - 1]
    if (!prev || prev.x !== pt.x || prev.y !== pt.y) {
      vertices.push(pt)
    }
  }
  if (vertices.length > 1) {
    const first = vertices[0]
    const last = vertices[vertices.length - 1]
    if (first.x === last.x && first.y === last.y) {
      vertices.pop()
    }
  }
  if (vertices.length < 3) {
    throw new RangeError('Round tower polygon collapsed below 3 distinct vertices')
  }
  return vertices
}

export type ResolvedBuildingProfile = Required<
  Pick<BuildingProfileV2, 'storeys' | 'storeyHeightMm' | 'facadeStyle' | 'windowSpacingMm' | 'saltboxSide'>
> &
  BuildingProfileV2

/** Legacy building-level overrides belong to the first room only. */
export function readBuildingRoomOverrides(building: BuildingV2 | undefined, roomId: Id): BuildingRoomOverridesV2 | undefined {
  const profile = building?.profile
  if (!profile) return
  const inherit = building.roomIds[0] === roomId
  const scoped = profile.roomOverrides?.[roomId]
  const faceOverrides = scoped?.faceOverrides ?? (inherit ? profile.faceOverrides : undefined)
  const attachmentOverrides = scoped?.attachmentOverrides ?? (inherit ? profile.attachmentOverrides : undefined)
  if (scoped || faceOverrides || attachmentOverrides) return { ...scoped, ...(faceOverrides && { faceOverrides }), ...(attachmentOverrides && { attachmentOverrides }) }
}

export function mapBuildingOverridePositions(profile: BuildingProfileV2, point: (value: PointMm) => PointMm): BuildingProfileV2 {
  const transform = (overrides: BuildingRoomOverridesV2) => overrides.attachmentOverrides?.map(item =>
    item.positionMm ? { ...item, positionMm: point(item.positionMm) } : item)
  return { ...profile,
    ...(profile.attachmentOverrides && { attachmentOverrides: transform(profile) }),
    ...(profile.roomOverrides && { roomOverrides: Object.fromEntries(Object.entries(profile.roomOverrides).map(([id, overrides]) =>
      [id, { ...overrides, ...(overrides.attachmentOverrides && { attachmentOverrides: transform(overrides) }) }])) }) }
}

export function resolveBuildingProfile(
  building?: BuildingV2,
  room?: RoomV2,
): ResolvedBuildingProfile {
  const profile = building?.profile
  const roomOverrides = room ? readBuildingRoomOverrides(building, room.id) : profile
  const faceOverrides = roomOverrides?.faceOverrides
  const attachmentOverrides = roomOverrides?.attachmentOverrides
  const section = room?.storeySection
  return {
    ...profile,
    ...(profile?.faceOverrides !== faceOverrides && { faceOverrides }),
    ...(profile?.attachmentOverrides !== attachmentOverrides && { attachmentOverrides }),
    ...(roomOverrides?.mirroredX !== undefined && { mirroredX: roomOverrides.mirroredX }),
    ...(roomOverrides?.mirroredY !== undefined && { mirroredY: roomOverrides.mirroredY }),
    storeys: section?.storeys ?? room?.frontage?.storeys ?? profile?.storeys ?? 1,
    storeyHeightMm: section?.heightMm ?? profile?.storeyHeightMm ?? DEFAULT_STOREY_HEIGHT_MM,
    facadeStyle: profile?.facadeStyle ?? 'shuttered',
    windowSpacingMm: profile?.windowSpacingMm ?? DEFAULT_WINDOW_SPACING_MM,
    saltboxSide: roomOverrides?.saltboxSide ?? profile?.saltboxSide ?? 1,
  }
}
