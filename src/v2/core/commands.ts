import { ZodError } from 'zod'
import {
  planAssemblyDuplicate, planAssemblyImport, planAssemblyMove, planAssemblyRemove, planAssemblyUpdate,
  type AssemblyImportV2, type AssemblyPlacementV2, type AssemblyReferenceV2, type AssemblyUpdateOptions,
} from './assembly.js'
import { collectUnmodifiedSceneryBindings, rebaseSceneryBindings, type AssemblySceneryMode } from './assembly-scenery.js'
import { filterWorldForAudience, pointInPolygonMm } from './audience.js'
import { bridgeRailIds } from './bridge-rails.js'
import { insertBuildingStamp, type BuildingStamp } from './building-stamp.js'
import type {
  BuildingAttachmentOverrideV2,
  BuildingFaceOverrideV2,
  BuildingProfileV2,
  BuildingStoreys,
} from './building-attributes.js'
import {
  applyAddRoundTower,
  applyDeleteBuildingAttachmentOverride,
  applyFlipRooms,
  applyPromoteStoreyToInteriorFloor,
  applyResizeRoundTower,
  applyRotateRooms,
  applySetBuildingFaceOverride,
  applySetBuildingStoreys,
  applyStretchRoomEdge,
  applyTransformPlanSelection,
  applyTranslateLinkedRooms,
  applyUpdateBuildingProfile,
  applyUpsertBuildingAttachmentOverride,
  type AddRoundTowerInput,
  type PlanSelection,
  type PlanSelectionTransform,
  type ResizeRoundTowerPatch,
  type StretchRoomEdgeOptions,
} from './building-transforms.js'
import { planDistrictBrush, planElasticStrip, planMergeDistricts, planSplitDistrict, planTransferDistrictRegion,
  type DistrictBrushMode, type DistrictDependencies, type DistrictRejection, type ElasticCavityFiller,
  type ElasticCavityFillOptions, type MergeDistrictOptions, type TransferDistrictOptions } from './district-ops.js'
import type { ElasticInsertRequest } from './elastic-insert.js'
import { planStructureGraft, type StructureGraftRequest } from './structure-graft.js'
import { districtGround, seamIntact, refreshDistricts, trackDistrictEdits, translateDistrict, type DistrictEdit, type DistrictPlanner } from './district.js'
import { cleanPointsMm, isSimpleRingMm, MIN_POLYGON_AREA_MM2, roundPointMm, translatePointMm } from './drawing.js'
import { isSafeExtensionId, resolveExtensionRegistry, type ExtensionOptions, type ExtensionRegistry } from './extensions.js'
import { expandedBoundsMm, previewFloorExpansion, type FloorExpansionMm } from './floor-bounds.js'
import { buildFluidFootprintMm, transformFluidSettingsMm } from './fluid.js'
import { getMapTokenAssetIds } from './map-token.js'
import type { NaturalSurfaceV2 } from './natural-surface.js'
import { getPackPropLabel, isPackDefaultPropName } from './pack-labels.js'
import { applyReorderEntityZ, type ZOrderDirection, type ZOrderTarget } from './reorder.js'
import { planDuplicateRoom, type DuplicateRoomOptions } from './room-copy.js'
import { carveRoomSpace as applyCarveRoomSpace, type RoomCarveInput, type RoomCarveResult } from './room-carve.js'
import { applyRelationGroup, type RelationGroupRef } from './relations/baked-groups.js'
import {
  applyBakeRoomFusion, applyPinDerivedRelation, applySetEntityAutoRelations, applySetRoomFusionMode,
  applySetWorldRelations, applyUnpinDerivedRelation, applyUpdateDerivedStyleIntent, sameDerivedPlacement,
  type DerivedStyleIntentPatch, type DerivedStyleSlot, type EntityAutoRelationsPatch,
  type PathAutoRelationsPatch, type RelationEntityRef, type RoomAutoRelationsPatch,
  type UnpinEntityRef, type WallAutoRelationsPatch,
} from './relations/commands.js'
import type { DerivedRelationRecordV2, RoomFusionModeV2, WorldRelationsConfigV2 } from './relations/types.js'
import { propModuleKind } from './relations/prop-types.js'
import { cloneSafeJson, freezeSnapshot, sameJsonValue } from './safe-json.js'
import { storeSnapshots } from './store-snapshots.js'
import { constructionSites, inferNewMembers, inferredHost, moveToSpace, type SpaceMemberCollection, type SpatialFloorOptions } from './spatial/edits.js'
import { footprintInside, matchesConstructionSite } from './spatial/ownership.js'
import { checkSpatialReferences, protectSpatialVersion } from './spatial/validation.js'
import type { CameraViewpointV2, EnclosureV2, EscarpmentV2, Opening3DV2, TerrainExcavationV2 } from './spatial/types.js'
import { getTacticalGrid } from './tactical-grid.js'
import { patchVisualModule, type VisualModule, type Visuals3D } from './visuals.js'
import {
  addRoomWithSharedWalls, attachRoomBuilding, clampOpeningOnWall, createWorldIdAllocator, DEFAULT_WALL_HEIGHT_MM, DEFAULT_WALL_STYLE,
  DEFAULT_WALL_THICKNESS_MM, removeRoomFromTopology, removeRoomReference, reshapeRoomWithSharedWalls, resizeWallWithOpenings, worldEntityIds,
} from './topology.js'
import type { AddRoomInput } from './topology.js'
import {
  assertSafeJsonKeys, environmentPaintSchema, environmentSchema, fluidSettingsSchema, mapTokenAppearanceSchema, naturalSurfaceSchema, parseWorldBlueprint, propSchema, roofSchema, tacticalGridSchema,
  parseOpeningSteps, parseWorldEdit, terrainHeightfieldSchema, terrainLandformSchema, tokenFootprintSchema, type OpeningAssets,
} from './validate.js'
import { insertWallJoint, moveWallJoint, removeWallJoint, type WallJointEnd } from './wall-joints.js'
import { hasNonZeroHeightfield, isTrustedPublicBackdropProp, MAX_TERRAIN_LANDFORM_RUNS, MAX_TERRAIN_LANDFORMS, withFloorHeightfield } from './world.js'
import type {
  AssemblyV2, BoundsMm, BuildingV2, DecalV2, EmbeddedAssetV2, EnvironmentV2, FloorV2, FloorUnderlayV2, FluidSettingsV2, FrontageV2, Id, LightV2, NoteV2, OpeningAssetRefV2, OpeningStyleKind, OpeningV2, PathV2, PointMm, PrivacyMaskV2, PropV2,
  MapTokenAppearanceV2, MaterialCategory, RoomV2, RoofSpecV2, SurfaceAssetRefV2, TacticalGridV2, TerrainAreaV2, TerrainHeightfieldV2, TerrainLandformEditV2,
  TokenFootprintV2, UserLayerV2,
  Visibility, WallStyleKind, WallV2, WorldDocumentV2, WorldViewV2,
} from './world.js'

export type { AddRoomInput } from './topology.js'
export type { BuildingStamp } from './building-stamp.js'
export type { DuplicateRoomOptions } from './room-copy.js'
export type { RoomCarveInput, RoomCarveResult } from './room-carve.js'
export type { ZOrderDirection, ZOrderTarget } from './reorder.js'
export type BatchEntityRef = { kind: 'prop' | 'light' | 'note'; id: Id }

export interface CreateDistrictInput {
  ground: {
    floorId: Id
    polygonMm: PointMm[]
    material: MaterialCategory
    layerId?: Id
    visibility?: Visibility
    elevationMm?: number
    priority?: number
    suppressFloatingShell?: boolean
  }
  district: Omit<DistrictEdit, 'areaId' | 'polygonMm'>
  site?: Id | null
}

export interface SwitchPackOptions {
  syncProps?: boolean
  syncBuildings?: boolean
  syncSurfaces?: boolean
}

export interface MapTokenPlacementV2 {
  name: string
  appearance: MapTokenAppearanceV2
  assets: EmbeddedAssetV2[]
  footprint: TokenFootprintV2
}

const layerCollections = {
  room: 'rooms', wall: 'walls', terrainArea: 'terrainAreas', path: 'paths', prop: 'props', light: 'lights', note: 'notes',
} as const
export type LayerEntityRef = { kind: keyof typeof layerCollections; id: Id }
export type LayerCollection = typeof layerCollections[LayerEntityRef['kind']] | 'privacyMasks'

export function isLayerLocked(doc: Pick<WorldDocumentV2, 'layers'>, layerId?: Id): boolean {
  return layerId !== undefined && !!doc.layers?.some(layer => layer.id === layerId && layer.locked)
}

/** Roof and exterior settings are shared across the rooms and walls of the whole building. */
export function isBuildingLocked(doc: WorldDocumentV2, building: BuildingV2): boolean {
  if (!doc.layers?.some(layer => layer.locked)) return false
  const members = new Set(building.roomIds)
  for (const room of doc.rooms) {
    if (room.buildingId === building.id || members.has(room.id)) {
      if (isLayerLocked(doc, room.layerId)) return true
      members.add(room.id)
    }
  }
  return doc.walls.some(wall => isLayerLocked(doc, wall.layerId)
    && (wall.buildingId === building.id || wall.roomIds.some(id => members.has(id))))
}

export function isLayerHidden(layers: readonly UserLayerV2[] | undefined, layerId?: Id): boolean {
  return layerId !== undefined && !!layers?.some(layer => layer.id === layerId && !layer.visible)
}

/** Occupants follow the destination room's assembly when crossing between groups. */
export function resolveAssemblyLayerId(doc: Pick<WorldDocumentV2, 'layers' | 'assemblies'>, room?: Pick<RoomV2, 'layerId'>, currentLayerId?: Id): Id | undefined {
  if (!room || !doc.assemblies?.length) return currentLayerId
  const owner = doc.layers?.find(layer => layer.id === currentLayerId)?.assemblyId
  const destination = doc.layers?.find(layer => layer.id === room.layerId)?.assemblyId
  return owner === destination ? currentLayerId : doc.assemblies.find(group => group.id === destination)?.editLayerId
}

const longitudinalProps = new Set<PropV2['category']>([
  'trestle-table', 'watch-table', 'counter-kitchen', 'tool-rack', 'wooden-bench', 'stone-bench', 'bridge-rail', 'fallen-log',
])

export function buildDefaultPropSightlinesMm(prop: Pick<PropV2, 'sizeMm' | 'category'>): [PointMm, PointMm][] {
  const { width, depth } = prop.sizeMm
  const x = Math.floor(width / 2), y = Math.floor(depth / 2)
  // A 1 × 1 mm footprint contains only one integer point.
  if (!x && !y) return []
  if (!x || !y || longitudinalProps.has(prop.category) || Math.max(width, depth) >= 1.5 * Math.min(width, depth)) {
    return width >= depth ? [[{ x: -x, y: 0 }, { x, y: 0 }]] : [[{ x: 0, y: -y }, { x: 0, y }]]
  }
  return [[{ x: -x, y: -y }, { x, y }], [{ x: -x, y }, { x, y: -y }]]
}

export function propRotationAxes(rotationDeg: number) {
  const radians = (rotationDeg % 360) * Math.PI / 180
  const cos = Math.cos(radians), sin = Math.sin(radians)
  return rotationDeg % 90 === 0 ? { cos: Math.round(cos), sin: Math.round(sin) } : { cos, sin }
}

export function transformPropSightlinesToWorldMm(prop: PropV2): [PointMm, PointMm][] {
  if (!prop.sightlineSegmentsMm?.length) return []
  const { cos, sin } = propRotationAxes(prop.rotationDeg)
  const scale = prop.scale ?? 1
  const transform = ({ x, y }: PointMm): PointMm => {
    const depth = prop.mirrored ? -y : y
    return { x: Math.round(prop.positionMm.x + (x * cos - depth * sin) * scale) + 0,
      y: Math.round(prop.positionMm.y + (x * sin + depth * cos) * scale) + 0 }
  }
  const segments: [PointMm, PointMm][] = []
  for (const [a, b] of prop.sightlineSegmentsMm) {
    const start = transform(a), end = transform(b)
    if (start.x !== end.x || start.y !== end.y) segments.push([start, end])
  }
  return segments
}

export class UndoStack<T> {
  private readonly past: T[] = []
  private readonly future: T[] = []

  constructor(private current: T) {}

  getSnapshot(): T {
    return this.current
  }

  push(next: T): boolean {
    if (Object.is(next, this.current)) return false
    this.past.push(this.current)
    this.current = next
    this.future.length = 0
    return true
  }

  canUndo(): boolean {
    return this.past.length > 0
  }

  canRedo(): boolean {
    return this.future.length > 0
  }

  undo(allow?: (target: T) => boolean): boolean {
    if (!this.canUndo() || (allow && !allow(this.past.at(-1)!))) return false
    this.future.push(this.current)
    this.current = this.past.pop()!
    return true
  }

  redo(allow?: (target: T) => boolean): boolean {
    if (!this.canRedo() || (allow && !allow(this.future.at(-1)!))) return false
    this.past.push(this.current)
    this.current = this.future.pop()!
    return true
  }
}

function worldIdsWithLayers(doc: WorldDocumentV2): Set<Id> {
  const ids = worldEntityIds(doc)
  for (const layer of doc.layers ?? []) ids.add(layer.id)
  for (const floor of doc.floors) for (const landform of floor.terrainLandforms ?? []) ids.add(landform.id)
  return ids
}

function canAssignLayer(doc: WorldDocumentV2, layerId?: Id): boolean {
  return layerId === undefined || (!!doc.layers?.some(layer => layer.id === layerId) && !isLayerLocked(doc, layerId))
}

function translateTerrainArea(area: TerrainAreaV2, offset: PointMm, floorId = area.floorId, elevationOffsetMm = 0): TerrainAreaV2 {
  const move = (point: PointMm) => translatePointMm(point, offset)
  return { ...area, floorId, elevationMm: area.elevationMm + elevationOffsetMm, polygonMm: area.polygonMm.map(move),
    fluid: transformFluidSettingsMm(area.fluid, move, undefined, elevationOffsetMm) }
}

function withEntityLayer<T extends { layerId?: Id }>(entity: T, layerId: Id | null): T {
  const next = { ...entity }
  if (layerId === null) delete next.layerId
  else next.layerId = layerId
  return next
}

/** Check the complete atomic edit, including indirect changes to shared walls and room occupants. */
function preservesLockedEntities(before: WorldDocumentV2, after: WorldDocumentV2): boolean {
  if (!before.layers?.some(layer => layer.locked)) return true
  const lockedIds = new Set(before.layers.filter(layer => layer.locked).map(layer => layer.id))
  const locked = (entity: { layerId?: Id }) => entity.layerId !== undefined && lockedIds.has(entity.layerId)
  for (const key of [...Object.values(layerCollections), 'privacyMasks', 'excavations', 'enclosures', 'escarpments'] as const) {
    if (before[key] === after[key]) continue
    const previous = (before[key] ?? []).filter(locked)
    const next = (after[key] ?? []).filter(locked)
    if (previous.length !== next.length || previous.some((entity, i) => !sameJsonValue(entity, next[i]))) return false
  }
  return true
}

function pickPatch<T extends object, K extends keyof T>(patch: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const picked: Partial<Pick<T, K>> = {}
  for (const key of keys) if (Object.hasOwn(patch, key)) picked[key] = patch[key]
  return picked
}

const CJK_RE = /[\u4e00-\u9fff]/

function formatStoreError(error: unknown): string {
  if (error instanceof ZodError) {
    const issue = error.issues[0]
    if (!issue) return '数据格式校验失败，请检查输入参数'
    const msg = issue.message
    if (CJK_RE.test(msg)) return msg
    if (msg.includes('Opening must fit on its wall')) return '门窗超出墙体范围，请调整位置或宽度'
    if (msg.includes('Wall must have distinct endpoints')) return '墙体起点和终点不能重合'
    if (msg.includes('Expected an embedded')) return '引用的素材不存在或类型不匹配'
    if (msg.includes('Expected unique')) return '存在重复的标识'
    if (msg.includes('integer')) return '坐标或尺寸必须为整数'
    if (msg.includes('too_small') || issue.code === 'too_small') return '数值过小，不符合要求'
    if (msg.includes('too_big') || issue.code === 'too_big') return '数值过大，不符合要求'
    const path = issue.path.length ? `（${issue.path.join('.')}）` : ''
    return `参数校验失败${path}：${msg}`
  }
  if (error instanceof Error) {
    const msg = error.message
    if (CJK_RE.test(msg)) return msg
    if (msg.includes('Shared wall already belongs to two rooms')) return '边界与已有两间房的共墙重合，请错开位置'
    if (msg.includes('A shared-wall split would cut through an opening')) return '边界穿过现有门窗，请避开门窗位置'
    if (msg.includes('An opening would not fit on its split wall')) return '拆分后的墙段放不下原有门窗，请调整边界'
    if (msg.includes('Room requires a simple polygon with sufficient area')) return '房间需要简单多边形且面积足够大'
    if (msg.includes('Unknown floor')) return '指定的楼层不存在'
    if (msg.includes('Unsafe JSON key')) return '包含不安全的字段名'
    return msg || '操作失败，请检查参数后重试'
  }
  return '操作失败，请检查参数后重试'
}

function deleteNullFields<T extends object>(obj: T, keys: readonly (keyof T)[]): T {
  const next = { ...obj }
  for (const key of keys) {
    if (Object.hasOwn(next, key) && next[key] === null) delete next[key]
  }
  return next
}

function mergeAssets(
  existing: Record<Id, EmbeddedAssetV2>,
  incoming?: readonly EmbeddedAssetV2[],
): { assets: Record<Id, EmbeddedAssetV2> } | { error: string } {
  if (!incoming?.length) return { assets: existing }
  const assets = { ...existing }
  for (const asset of incoming) {
    const clean: EmbeddedAssetV2 = {
      id: asset.id,
      mimeType: asset.mimeType,
      ...(asset.dataUrl !== undefined && { dataUrl: asset.dataUrl }),
      ...(asset.pixelWidth !== undefined && { pixelWidth: asset.pixelWidth }),
      ...(asset.pixelHeight !== undefined && { pixelHeight: asset.pixelHeight }),
    }
    if (Object.hasOwn(assets, clean.id) && !sameJsonValue(assets[clean.id], clean)) {
      return { error: `素材「${clean.id}」已存在且内容不一致` }
    }
    assets[clean.id] = clean
  }
  return { assets }
}

type PackPatch = { packId?: string | null }
type PropPatch = Partial<Omit<PropV2, 'id' | 'floorId' | 'token' | 'packId' | 'textureAssetId' | 'sideTextureAssetId' | 'modelAssetId' | 'nameOrigin'>>
  & { textureAssetId?: Id | null; sideTextureAssetId?: Id | null; modelAssetId?: Id | null; nameOrigin?: PropV2['nameOrigin'] | 'user' }
  & PackPatch
type RoomPatch = Partial<Pick<RoomV2, 'name' | 'purpose' | 'floorMaterial' | 'visibility' | 'elevationMm' | 'supportElevationMm' | 'mapLabel' | 'address'>>
  & { floorTextureAssetId?: Id | null; surfaceAssetRef?: SurfaceAssetRefV2 | null }
  & PackPatch
type WallPatch = Partial<Pick<WallV2, 'thicknessMm' | 'heightMm' | 'style' | 'blocksSight' | 'blocksMovement' | 'elevationMm' | 'startMm' | 'endMm'>>
  & { surfaceAssetRef?: SurfaceAssetRefV2 | null }
  & PackPatch
type OpeningNullablePatch = {
  name?: string | null
  style?: OpeningStyleKind | null
  packId?: string | null
  assetRef?: OpeningAssetRefV2 | null
  hingeSide?: 'left' | 'right' | null
  swingDirection?: 'inward' | 'outward' | null
  blocksSight?: boolean | null
  blocksMovement?: boolean | null
  gmNote?: string | null
}
type OpeningPatch = Partial<Pick<OpeningV2, 'kind' | 'widthMm' | 'sillMm' | 'heightMm' | 'state' | 'locked' | 'secret' | 'revealed' | 'centerOffsetMm'>>
  & OpeningNullablePatch
type OpeningInput = Pick<OpeningV2, 'kind' | 'centerOffsetMm'>
  & Partial<Pick<OpeningV2, 'widthMm' | 'sillMm' | 'heightMm' | 'secret' | 'state' | 'locked'
    | 'name' | 'style' | 'packId' | 'assetRef' | 'hingeSide' | 'swingDirection' | 'blocksSight' | 'blocksMovement' | 'gmNote'>>
type TerrainAreaPatch = Partial<Omit<TerrainAreaV2, 'id' | 'floorId' | 'packId' | 'textureAssetId'>>
  & { textureAssetId?: Id | null; surfaceAssetRef?: SurfaceAssetRefV2 | null }
  & PackPatch
type PathPatch = Partial<Omit<PathV2, 'id' | 'floorId' | 'packId'>>
  & { surfaceAssetRef?: SurfaceAssetRefV2 | null }
  & PackPatch
type NewEntity<T> = Omit<T, 'id'> & { id?: Id }
type WorldListener = (doc: WorldDocumentV2) => void
// Ownership changes must go through moveToSpace, including in untyped patches.
function changesSpace(before: { spaceId?: Id }, patch: object) {
  return 'spaceId' in patch && patch.spaceId !== before.spaceId
}
const SPACE_TRANSFER_REQUIRED = '请通过所属空间单独调整归属'
// Only a store can supply a validated, frozen snapshot to its own preview.
const previewSource = Symbol('previewSource')
const openingSnapshots = new WeakSet<WorldDocumentV2>()

/** A caller can freeze a draft's root while its nested rows remain mutable.
 * Only snapshots installed by WorldStore can back shared editor projections. */
export function isWorldStoreSnapshot(doc: WorldDocumentV2): boolean {
  return storeSnapshots.has(doc)
}

/** Copy only identity fields on a previously validated, immutable map.
 * Any editable input, extension payload or changed row requires normal parsing. */
export function copyWorldIdentity(doc: WorldDocumentV2, id: Id, name: string): WorldDocumentV2 {
  if (typeof id !== 'string' || !id || typeof name !== 'string') throw new Error('Invalid map identity')
  const copy = { ...doc, id, name }
  if (openingSnapshots.has(doc) && !doc.extensions) {
    // The project ID also participates in the spatial object's namespace.
    if (id !== doc.id && (['excavations', 'enclosures', 'cameraViewpoints', 'escarpments'] as const)
      .some(key => doc[key]?.some(item => item.id === id))) throw new Error('空间对象 ID 不能与现有 ID 重复')
    openingSnapshots.add(Object.freeze(copy))
  }
  return copy
}

export type SupportEntityKind = 'prop' | 'light'
export type SupportEditRequest = { kind: SupportEntityKind; id: Id; action: 'drop' | 'enable-airborne' }
export type SupportEditPolicy = (
  before: WorldDocumentV2, next: WorldDocumentV2, request?: SupportEditRequest,
) => WorldDocumentV2 | { error: string }

type WorldStoreOptions = ExtensionOptions & {
  readonly [previewSource]?: WorldStore
  readonly districtPlanner?: DistrictPlanner
  readonly elasticCavityFiller?: ElasticCavityFiller
  readonly supportEditPolicy?: SupportEditPolicy
  /** Grow floor bounds atomically with drawing edits in the studio. */
  readonly expandFloorBounds?: boolean
  /** Loader-only snapshot for one reversible automatic geometry migration. */
  readonly restoredGeometry?: WorldDocumentV2
}

type EditableCollection = 'terrainAreas' | 'paths' | 'lights' | 'notes'
type EditableEntity<K extends EditableCollection> = WorldDocumentV2[K][number]
type DeletableCollection = EditableCollection | 'walls' | 'props' | 'privacyMasks'
type EditResult<T> = { doc: WorldDocumentV2; result: T; sites?: ReadonlyMap<Id, Id | null>; supportRequest?: SupportEditRequest }

function withGroundSupport<T extends NewEntity<TerrainAreaV2>>(doc: WorldDocumentV2, input: T, site?: Id | null): T {
  const natural = !input.townSurface && typeof input.material === 'string'
    && (input.material.startsWith('ground-') || input.material === 'dirt-floor')
  if (input.kind === 'ground' && natural && !input.groundSupport && !input.spaceId && !site
    && doc.floors.find(f => f.id === input.floorId)?.terrainDomain === 'patches') {
    return { ...input, groundSupport: { mode: 'auto', shell: 'contour' } }
  }
  return input
}

type WallDimensions = { thicknessMm?: number; heightMm?: number; style?: WallStyleKind; packId?: string }

function withEntityPackId<T>(entity: T, packId: string | null | undefined): T {
  const next = { ...entity } as T & { packId?: string }
  if (packId == null) delete next.packId
  else next.packId = packId
  return next
}

function standaloneWall(id: Id, floor: FloorV2, startMm: PointMm, endMm: PointMm, input: WallDimensions): WallV2 {
  return {
    id, floorId: floor.id, startMm, endMm, elevationMm: floor.elevationMm,
    thicknessMm: input.thicknessMm ?? DEFAULT_WALL_THICKNESS_MM, heightMm: input.heightMm ?? DEFAULT_WALL_HEIGHT_MM,
    style: input.style ?? DEFAULT_WALL_STYLE, roomIds: [], openings: [], blocksSight: true, blocksMovement: true,
    ...(input.packId !== undefined && { packId: input.packId }),
  }
}

function roomExistsOnFloor(doc: WorldDocumentV2, roomId: unknown, floorId: Id): boolean {
  return roomId === undefined || doc.rooms.some(room =>
    room.id === roomId && room.floorId === floorId && room.purpose !== 'district-exterior')
}

type MovableEntity = PropV2 | LightV2 | NoteV2

function batchIds(items: readonly BatchEntityRef[]) {
  const ids = { prop: new Set<Id>(), light: new Set<Id>(), note: new Set<Id>() }
  for (const { kind, id } of items) ids[kind].add(id)
  return ids
}

function translateEntity<T extends MovableEntity>(doc: WorldDocumentV2, entity: T, offset: PointMm, rooms: RoomV2[], previousRooms = rooms): T | null {
  const positionMm = { x: entity.positionMm.x + offset.x, y: entity.positionMm.y + offset.y }
  if ('text' in entity) {
    return {
      ...entity,
      positionMm,
      ...(entity.curvePointsMm?.length
        ? { curvePointsMm: entity.curvePointsMm.map(pt => ({ x: pt.x + offset.x, y: pt.y + offset.y })) }
        : {}),
    }
  }
  const room = rooms.findLast(candidate => pointInPolygonMm(positionMm, candidate.polygonMm))
  const previousRoom = previousRooms.find(candidate => candidate.id === entity.roomId)
    ?? previousRooms.findLast(candidate => pointInPolygonMm(entity.positionMm, candidate.polygonMm))
  const layerId = resolveAssemblyLayerId(doc, room, entity.layerId)
  if (layerId !== entity.layerId && !canAssignLayer(doc, layerId)) return null
  const moved = withEntityLayer({ ...entity, positionMm, roomId: room?.id }, layerId ?? null)
  if (!room) delete moved.roomId
  if (room?.visibility !== 'gm' && (previousRoom?.visibility === 'gm' || previousRooms.some(candidate =>
    candidate.visibility === 'gm' && pointInPolygonMm(entity.positionMm, candidate.polygonMm)))) moved.visibility = 'gm'
  return moved
}

export class WorldStore {
  /** A serialized input is owned by the parser throughout every pause.
   * No caller-provided object can be installed without schema validation. */
  static *openSteps(text: string, options?: WorldStoreOptions, embedded?: OpeningAssets): Generator<void, WorldStore> {
    const extensions = resolveExtensionRegistry(options)
    const doc = yield* parseOpeningSteps(text, extensions, embedded)
    yield
    const snapshot = freezeSnapshot(doc)
    openingSnapshots.add(snapshot)
    return new WorldStore(snapshot, { ...options, extensions })
  }

  private districtPlanner?: DistrictPlanner
  private elasticCavityFiller?: ElasticCavityFiller
  private supportEditPolicy?: SupportEditPolicy
  private linkedDoors: ReadonlySet<Id> = new Set()
  private readonly collectionLocks = new Set<{ keys: ReadonlySet<LayerCollection>; blocked?: (key: LayerCollection) => void }>()
  private readonly history: UndoStack<WorldDocumentV2>
  private readonly listeners = new Set<WorldListener>()
  private readonly reservedIds: Set<Id>
  private readonly extensionRegistry: ExtensionRegistry
  private readonly expandFloorBounds: boolean
  private lastError: string | null = null

  constructor(doc: WorldDocumentV2, options?: WorldStoreOptions) {
    this.districtPlanner = options?.districtPlanner
    this.elasticCavityFiller = options?.elasticCavityFiller
    this.supportEditPolicy = options?.supportEditPolicy
    this.extensionRegistry = resolveExtensionRegistry(options)
    this.expandFloorBounds = options?.expandFloorBounds === true
    const source = options?.[previewSource]
    const initial = openingSnapshots.has(doc) && !doc.extensions || source && source.getSnapshot() === doc
      ? doc : freezeSnapshot(parseWorldBlueprint(doc, this.extensionRegistry))
    const prior = options?.restoredGeometry
    const restore = prior && prior.id === initial.id ? freezeSnapshot(parseWorldBlueprint(prior, this.extensionRegistry)) : undefined
    this.history = new UndoStack(restore ?? initial)
    if (restore) this.history.push(initial)
    storeSnapshots.add(initial)
    if (restore) storeSnapshots.add(restore)
    this.reservedIds = source ? new Set(source.reservedIds) : worldIdsWithLayers(initial)
  }

  getLastError(): string | null {
    return this.lastError
  }

  clearLastError(): void {
    this.lastError = null
  }

  setSupportEditPolicy(policy?: SupportEditPolicy): void {
    this.supportEditPolicy = policy
  }

  private fail(message: string): null {
    this.lastError = message
    return null
  }

  private failFalse(message: string): false {
    this.lastError = message
    return false
  }

  getSnapshot = (): WorldDocumentV2 => this.history.getSnapshot()

  /** Isolate gesture previews from persistence, notifications and the user's undo history. */
  previewCommand(command: (draft: WorldStore) => boolean): { doc: WorldDocumentV2 } | { error: string } {
    const draft = new WorldStore(this.getSnapshot(), {
      [previewSource]: this,
      districtPlanner: this.districtPlanner, elasticCavityFiller: this.elasticCavityFiller,
      expandFloorBounds: this.expandFloorBounds, extensions: this.extensionRegistry,
      supportEditPolicy: this.supportEditPolicy,
    })
    for (const { keys } of this.collectionLocks) draft.bindCollectionLocks([...keys])
    draft.linkedDoors = this.linkedDoors
    return command(draft) ? { doc: draft.getSnapshot() } : { error: draft.getLastError() ?? '当前位置无法放置' }
  }

  subscribe = (listener: WorldListener): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private notify(): true {
    for (const listener of [...this.listeners]) listener(this.getSnapshot())
    return true
  }

  private commit(next: WorldDocumentV2, skipDistrictPinning = false, parsed = false, supportRequest?: SupportEditRequest,
    checkSupport = true): boolean {
    if (!parsed) {
      next = protectSpatialVersion(next)
      if (next.relations?.spatialVersion) {
        let error: string | undefined
        checkSpatialReferences(next, (_, message) => { error ??= message })
        if (error) return this.failFalse(error)
      }
    }
    const exteriors = new Set(next.rooms.filter(r => r.purpose === 'district-exterior').map(r => r.id))
    if (exteriors.size && (next.props.some(p => p.roomId && exteriors.has(p.roomId)) ||
      next.lights.some(p => p.roomId && exteriors.has(p.roomId)))) return this.failFalse('仅外观建筑不能包含室内道具或灯光')
    const before = this.getSnapshot()
    if (checkSupport && this.supportEditPolicy) {
      try {
        const supported = this.supportEditPolicy(before, next, supportRequest)
        if ('error' in supported) return this.failFalse(supported.error)
        if (supported !== next) {
          if (!preservesLockedEntities(next, supported)) return this.failFalse('操作会影响已锁定图层上的对象')
          next = parseWorldEdit(before.extensions === next.extensions ? before : next, supported)
        }
        if (supportRequest && sameJsonValue(before, next)) return false
      } catch (error) {
        return this.failFalse(formatStoreError(error))
      }
    }
    if (!skipDistrictPinning) next = trackDistrictEdits(before, next)
    // Check the complete result, including indirect edits such as a shared wall
    // changing when a room moves. Fast-path commands also enter through here.
    for (const { keys, blocked } of this.collectionLocks) {
      for (const key of keys) {
        if (sameJsonValue(before[key], next[key]) &&
          ((key !== 'rooms' && key !== 'walls') || sameJsonValue(before.buildings, next.buildings)) &&
          (key !== 'terrainAreas' || sameJsonValue(before.districts, next.districts))) continue
        blocked?.(key)
        return this.failFalse('当前对象类型处于锁定编辑状态')
      }
    }
    if (!this.preservesLinkedDoors(next) || !this.history.push(freezeSnapshot(next))) return false
    storeSnapshots.add(next)
    for (const id of worldIdsWithLayers(next)) this.reservedIds.add(id)
    return this.notify()
  }

  private edit<T>(input: unknown, apply: (doc: WorldDocumentV2) => EditResult<T> | null, protectLayers = true, skipDistrictPinning = false): T | null {
    this.lastError = null
    const before = this.getSnapshot()
    let next: EditResult<T> | null
    let validated: WorldDocumentV2
    try {
      assertSafeJsonKeys(input)
      next = apply(before)
      if (!next || next.doc === before) return null
      if (!skipDistrictPinning) next.doc = refreshDistricts(before, next.doc, this.reservedIds, this.districtPlanner)
      if (next.doc.paths !== before.paths && next.doc.rooms.some(room => room.address)) {
        const streets = new Set(next.doc.paths.filter(path => path.kind === 'road').map(path => path.id))
        const removed = new Set(before.paths.filter(path => path.kind === 'road' && !streets.has(path.id)).map(path => path.id))
        if (removed.size) next.doc = { ...next.doc, rooms: next.doc.rooms.map(room => {
          if (!room.address || !removed.has(room.address.streetId)) return room
          const { address: _address, ...rest } = room
          return rest
        }) }
      }
      next.doc = inferNewMembers(before, next.doc, next.sites)
      if (protectLayers && !preservesLockedEntities(before, next.doc)) return this.fail('操作会影响已锁定图层上的对象')
      if (next.doc.extensions === before.extensions) {
        // An unrelated edit keeps the previously accepted payloads, including data from a hot-disabled plugin.
        validated = parseWorldEdit(before, next.doc)
      } else {
        validated = parseWorldBlueprint(next.doc, this.extensionRegistry)
      }
    } catch (error) {
      return this.fail(formatStoreError(error))
    }
    return (next.supportRequest || !sameJsonValue(before, validated))
      && this.commit(validated, skipDistrictPinning, true, next.supportRequest) ? next.result : null
  }

  private change(input: unknown, apply: (doc: WorldDocumentV2) => WorldDocumentV2 | EditResult<true> | null, protectLayers = true, skipDistrictPinning = false): boolean {
    return this.edit(input, doc => {
      const next = apply(doc)
      return next && ('doc' in next ? next : { doc: next, result: true as const })
    }, protectLayers, skipDistrictPinning) === true
  }

  private entityId(doc: WorldDocumentV2, kind: string, requested?: Id): Id | null {
    if (requested === undefined) return createWorldIdAllocator(doc, this.reservedIds)(kind)
    return this.reservedIds.has(requested) || worldEntityIds(doc).has(requested) ? null : requested
  }

  private encloseFloorPoints(doc: WorldDocumentV2, floorId: Id, points: readonly PointMm[]): WorldDocumentV2 {
    if (!this.expandFloorBounds) return doc
    const index = doc.floors.findIndex(floor => floor.id === floorId)
    if (index < 0) return doc
    const floor = doc.floors[index]
    const boundsMm = expandedBoundsMm(floor.boundsMm, points)
    return boundsMm === floor.boundsMm ? doc : { ...doc, floors: doc.floors.with(index, { ...floor, boundsMm }) }
  }

  private encloseRoomPoints(doc: WorldDocumentV2, roomId: Id): WorldDocumentV2 {
    if (!this.expandFloorBounds) return doc
    const room = doc.rooms.find(candidate => candidate.id === roomId)
    return room ? this.encloseFloorPoints(doc, room.floorId, room.polygonMm) : doc
  }

  private encloseChangedRooms(before: WorldDocumentV2, next: WorldDocumentV2): WorldDocumentV2 {
    if (!this.expandFloorBounds) return next
    const priorPolygons = new Map(before.rooms.map(room => [room.id, room.polygonMm]))
    let expanded = next
    for (const room of next.rooms) if (room.polygonMm !== priorPolygons.get(room.id)) {
      expanded = this.encloseFloorPoints(expanded, room.floorId, room.polygonMm)
    }
    return expanded
  }

  private addOnFloor<K extends EditableCollection>(
    key: K, kind: string, input: NewEntity<EditableEntity<K>>,
    pointsOf?: (entity: NewEntity<EditableEntity<K>>) => readonly PointMm[],
    site?: Id | null,
  ): Id | null {
    return this.edit(input, doc => {
      if (!doc.floors.some(floor => floor.id === input.floorId) || !canAssignLayer(doc, input.layerId)) return null
      if ('roomId' in input && !roomExistsOnFloor(doc, input.roomId, input.floorId)) return null
      const id = this.entityId(doc, kind, input.id)
      if (!id) return null
      const entity = { ...input, id }
      const next = { ...doc, [key]: [...doc[key], entity] }
      return { doc: pointsOf ? this.encloseFloorPoints(next, entity.floorId, pointsOf(entity)) : next, result: id, sites: constructionSites(site, id) }
    })
  }

  private updateOnFloor<K extends EditableCollection>(
    key: K, id: Id, patch: Partial<Omit<EditableEntity<K>, 'id' | 'floorId'>>,
    pointsOf?: (entity: EditableEntity<K>) => readonly PointMm[],
    prepare?: (before: EditableEntity<K>, proposed: EditableEntity<K>) => EditableEntity<K> | null,
  ): boolean {
    return this.change(patch, doc => {
      const entities: EditableEntity<K>[] = doc[key]
      const index = entities.findIndex(entity => entity.id === id)
      if (index < 0) return null
      const before = entities[index]
      if (changesSpace(before, patch)) return this.fail(SPACE_TRANSFER_REQUIRED)
      if (!canAssignLayer(doc, patch.layerId)) return null
      if ('roomId' in patch && !roomExistsOnFloor(doc, patch.roomId, before.floorId)) return null
      const proposed = { ...before, ...patch, id: before.id, floorId: before.floorId }
      const next = prepare ? prepare(before, proposed) : proposed
      if (!next) return null
      const changed = { ...doc, [key]: entities.with(index, next) }
      if (!this.expandFloorBounds || !pointsOf) return changed
      const points = pointsOf(next)
      const previousPoints = pointsOf(before)
      return !sameJsonValue(previousPoints, points)
        ? this.encloseFloorPoints(changed, next.floorId, points) : changed
    })
  }

  private deleteEntity(key: DeletableCollection, id: Id): boolean {
    return this.change(id, doc => {
      const remaining = doc[key].filter(entity => entity.id !== id)
      return remaining.length < doc[key].length ? { ...doc, [key]: remaining } : null
    })
  }

  setName(name: string): boolean {
    return this.change(name, doc => ({ ...doc, name }))
  }

  /** Temporary editing constraint. It does not change the document, its layers, or undo history. */
  bindCollectionLocks(keys: readonly LayerCollection[], blocked?: (key: LayerCollection) => void) {
    const lock = { keys: new Set(keys), blocked }
    if (keys.length) this.collectionLocks.add(lock)
    return () => { this.collectionLocks.delete(lock) }
  }

  /** Map links live outside the document's undo history. Protect their authored
   * doors across topology edits, automatic restoration and history traversal. */
  bindLinkedDoors(ids: Iterable<Id>) {
    const previous = this.linkedDoors
    const linked = new Set(ids)
    this.linkedDoors = linked
    return () => { if (this.linkedDoors === linked) this.linkedDoors = previous }
  }

  private preservesLinkedDoors(next: WorldDocumentV2): boolean {
    const before = this.getSnapshot()
    if (!this.linkedDoors.size || before.walls === next.walls) return true
    const needed = new Map<Id, Id>()
    for (const wall of before.walls) for (const door of wall.openings) {
      if (door.kind === 'door' && this.linkedDoors.has(door.id)) needed.set(door.id, wall.floorId)
    }
    for (const wall of next.walls) for (const door of wall.openings) {
      if (door.kind === 'door' && needed.get(door.id) === wall.floorId) needed.delete(door.id)
    }
    return !needed.size || this.failFalse('请先解除门的地图关联，再执行此操作。')
  }

  bindElasticCavityFiller(filler: ElasticCavityFiller) {
    const previous = this.elasticCavityFiller
    this.elasticCavityFiller = filler
    return () => { if (this.elasticCavityFiller === filler) this.elasticCavityFiller = previous }
  }

  /** Use the same locks, linked doors, spatial inference and schema for previews and commits. */
  private districtOperation<T extends { ok: true; doc: WorldDocumentV2 } | DistrictRejection>(
    preview: boolean, input: unknown, plan: (doc: WorldDocumentV2, deps: DistrictDependencies) => T,
  ): Extract<T, { ok: true }> | DistrictRejection {
    let proposal: T | undefined
    const apply = (store: WorldStore) => store.change(input, doc => {
      proposal = plan(doc, { reserved: store.reservedIds, planner: store.districtPlanner, filler: store.elasticCavityFiller })
      if (!proposal.ok) return store.fail(proposal.reason)
      return proposal.doc
    }, true, true)
    const result = preview ? this.previewCommand(apply) : apply(this)
      ? { doc: this.getSnapshot() } : { error: this.lastError ?? '分区没有变化。' }
    if (proposal && !proposal.ok) return proposal as DistrictRejection
    if ('error' in result) return { ok: false, reason: result.error }
    return { ...proposal, doc: result.doc } as Extract<T, { ok: true }>
  }

  previewSplitDistrict(areaId: Id, curve: PointMm[]) {
    return this.districtOperation(true, curve, (doc, deps) => planSplitDistrict(doc, areaId, curve, deps))
  }

  splitDistrict(areaId: Id, curve: PointMm[]) {
    return this.districtOperation(false, curve, (doc, deps) => planSplitDistrict(doc, areaId, curve, deps)).ok
  }

  previewMergeDistricts(a: Id, b: Id, options: MergeDistrictOptions = {}) {
    return this.districtOperation(true, options, (doc, deps) => planMergeDistricts(doc, a, b, options, deps))
  }

  mergeDistricts(a: Id, b: Id, options: MergeDistrictOptions = {}) {
    return this.districtOperation(false, options, (doc, deps) => planMergeDistricts(doc, a, b, options, deps)).ok
  }

  previewTransferDistrictRegion(a: Id, b: Id, lasso: PointMm[], options: TransferDistrictOptions = {}) {
    return this.districtOperation(true, [lasso, options], (doc, deps) => planTransferDistrictRegion(doc, a, b, lasso, options, deps))
  }

  transferDistrictRegion(a: Id, b: Id, lasso: PointMm[], options: TransferDistrictOptions = {}) {
    return this.districtOperation(false, [lasso, options], (doc, deps) => planTransferDistrictRegion(doc, a, b, lasso, options, deps)).ok
  }

  previewElasticInsertStrip(request: ElasticInsertRequest, options: ElasticCavityFillOptions = {}) {
    return this.districtOperation(true, [request, options], (doc, deps) => planElasticStrip(doc, request, options, deps))
  }

  elasticInsertStrip(request: ElasticInsertRequest, options: ElasticCavityFillOptions = {}) {
    return this.districtOperation(false, [request, options], (doc, deps) => planElasticStrip(doc, request, options, deps)).ok
  }

  previewStructureGraft(request: StructureGraftRequest) {
    return this.districtOperation(true, request, doc => planStructureGraft(doc, request))
  }

  graftStructure(request: StructureGraftRequest) {
    return this.districtOperation(false, request, doc => planStructureGraft(doc, request)).ok
  }

  previewDistrictBrush(areaId: Id, center: PointMm | PointMm[], radiusMm: number, mode: DistrictBrushMode) {
    const points = Array.isArray(center) ? center : [center]
    return this.districtOperation(true, points, (doc, deps) => planDistrictBrush(doc, areaId, points, radiusMm, mode, deps))
  }

  applyDistrictBrush(areaId: Id, center: PointMm | PointMm[], radiusMm: number, mode: DistrictBrushMode) {
    const points = Array.isArray(center) ? center : [center]
    return this.districtOperation(false, points, (doc, deps) => planDistrictBrush(doc, areaId, points, radiusMm, mode, deps)).ok
  }

  private refreshSeparatedSeams(next: WorldDocumentV2) {
    for (const d of next.districts ?? []) {
      const area = districtGround(next, d)
      if (area && d.members.some(m => m.seamEdgeMm && !seamIntact(next, area, m.seamEdgeMm))) {
        if (!this.districtPlanner) throw new Error('切缝分离需要地区规划器。')
        next = this.districtPlanner(next, d, this.reservedIds)
      }
    }
    return next
  }

  bindDistrictPlanner(planner: DistrictPlanner) {
    const previous = this.districtPlanner
    this.districtPlanner = planner
    return () => { if (this.districtPlanner === planner) this.districtPlanner = previous }
  }

  previewCreateDistrict(input: CreateDistrictInput | DistrictEdit): WorldDocumentV2 {
    const preview = this.previewCommand(draft => draft.createDistrict(input))
    if ('error' in preview) throw new Error(preview.error)
    return preview.doc
  }

  /** Draw the ground and its live contents together, or bind an existing ground by areaId. */
  createDistrict(input: CreateDistrictInput | DistrictEdit, expected = this.getSnapshot()): boolean {
    return this.change(input, doc => {
      if (doc !== expected) return this.fail('地图已变化，请重新预览分区')
      if (!this.districtPlanner) return this.fail('地区规划器尚未就绪。')
      const drawing = 'ground' in input
      const ground = drawing ? input.ground : doc.terrainAreas.find(a => a.id === input.areaId && a.kind === 'ground')
      if (!ground) return this.fail('找不到指定的地面')
      const floor = doc.floors.find(f => f.id === ground.floorId)
      if (!floor) return this.fail('找不到指定的楼层')
      if (!canAssignLayer(doc, ground.layerId)) return this.fail('目标图层不存在或已锁定')
      const polygonMm = drawing ? ground.polygonMm : input.polygonMm ?? ground.polygonMm
      if (!polygonMm.every(p => Number.isSafeInteger(p.x) && Number.isSafeInteger(p.y))
        || !isSimpleRingMm(polygonMm, MIN_POLYGON_AREA_MM2)) return this.fail('分区需要无自交的简单多边形')

      const site = drawing ? input.site : undefined
      let withGround = doc
      let edit: DistrictEdit
      if (drawing) {
        const areaId = createWorldIdAllocator(doc, this.reservedIds)('terrain')
        const area: TerrainAreaV2 = {
          id: areaId, floorId: floor.id, kind: 'ground', polygonMm, material: ground.material,
          visibility: ground.visibility ?? 'public', elevationMm: ground.elevationMm ?? floor.elevationMm,
          priority: ground.priority ?? 0, ...(ground.layerId !== undefined && { layerId: ground.layerId }),
        }
        const supported = input.ground.suppressFloatingShell === true ? area : withGroundSupport(doc, area, site)
        withGround = this.encloseFloorPoints({ ...doc, terrainAreas: [...doc.terrainAreas, supported] }, floor.id, polygonMm)
        edit = { ...input.district, areaId, polygonMm }
      } else {
        edit = input
      }
      const next = this.districtPlanner(withGround, edit, this.reservedIds)
      const planned = next.districts?.find(d => d.areaId === edit.areaId)
      if (!planned) return this.fail('规划器未创建分区')
      const sites = site === undefined ? undefined : constructionSites(site, [
        edit.areaId, ...planned.members.flatMap(m => m.entityId ? [m.entityId] : []), ...(planned.roadId ? [planned.roadId] : []),
      ])
      return { doc: next, result: true, sites }
    })
  }

  previewDistrict(edit: DistrictEdit): WorldDocumentV2 {
    if (!this.districtPlanner) throw new Error('地区规划器尚未就绪。')
    assertSafeJsonKeys(edit)
    const before = this.getSnapshot()
    const next = this.refreshSeparatedSeams(this.districtPlanner(before, edit, this.reservedIds))
    if (!preservesLockedEntities(before, next)) throw new Error('地区内有已锁定的图层。')
    return next
  }

  updateDistrict(edit: DistrictEdit, expected = this.getSnapshot()): boolean {
    return this.change(edit, doc => doc === expected ? this.previewDistrict(edit) : null)
  }

  freezeDistrict(areaId: Id): boolean {
    return this.change(areaId, doc => {
      const district = doc.districts?.find(d => d.areaId === areaId)
      if (!district || isLayerLocked(doc, districtGround(doc, district)?.layerId)) return null
      return { ...doc, districts: doc.districts!.filter(d => d.areaId !== areaId) }
    })
  }

  /** Keep the original walls, opening IDs and the neighbouring homes. */
  openDistrictInterior(roomId: Id, tavern = false): boolean {
    return this.change(roomId, doc => {
      const index = doc.rooms.findIndex(r => r.id === roomId)
      const room = doc.rooms[index]
      if (!room || room.purpose !== 'district-exterior' || isLayerLocked(doc, room.layerId)) return null
      const doors = doc.walls.filter(w => w.roomIds.length === 1 && w.roomIds[0] === roomId)
        .flatMap(w => w.openings.filter(o => o.kind === 'door' && !o.secret))
      const entrance = doors[0]
      if (!entrance) return null
      const walls = doc.walls.map(w => w.id !== entrance.wallId ? w : { ...w,
        openings: w.openings.map(o => o.id !== entrance.id ? o : { ...o, locked: false, state: 'open' as const }) })
      const rooms = doc.rooms.with(index, { ...room, name: tavern ? '河畔酒馆' : room.name, purpose: tavern ? 'tavern' : 'home' })
      if (!tavern) return { ...doc, rooms, walls }
      // District lots face their first edge. Leave an aisle to the door and keep the furniture against the rear wall.
      const [a, b, , d] = room.polygonMm
      if (room.polygonMm.length !== 4 || !d || doc.props.some(p => p.floorId === room.floorId &&
        (p.roomId === roomId || pointInPolygonMm(p.positionMm, room.polygonMm)))) return null
      const width = Math.hypot(b.x - a.x, b.y - a.y), depth = Math.hypot(d.x - a.x, d.y - a.y)
      if (width < 3200 || depth < 3800) return null
      const allocate = createWorldIdAllocator(doc, this.reservedIds)
      const rotationDeg = Math.round(Math.atan2(b.y - a.y, b.x - a.x) * 180000 / Math.PI) / 1000
      const props = [...doc.props]
      const furniture = (category: PropV2['category'], name: string, x: number, y: number, w: number, h: number, height: number) => {
        const positionMm = roundPointMm({ x: a.x + (b.x - a.x) * x / width + (d.x - a.x) * y / depth,
          y: a.y + (b.y - a.y) * x / width + (d.y - a.y) * y / depth })
        if (!pointInPolygonMm(positionMm, room.polygonMm)) throw new Error('家具超出房间。')
        props.push({ id: allocate('prop'), category, name, roomId, positionMm, floorId: room.floorId, layerId: room.layerId,
          elevationMm: room.elevationMm, rotationDeg, visibility: room.visibility, layer: 'object', sizeMm: { width: w, depth: h, height } })
      }
      furniture('counter-kitchen', '酒馆吧台', width / 2, depth - 650, 1650, 600, 940)
      furniture('stool', '吧凳', width / 2 - 500, depth - 1390, 380, 380, 460)
      furniture('stool', '吧凳', width / 2 + 500, depth - 1390, 380, 380, 460)
      furniture('barrel', '麦酒桶', 540, depth - 1800, 550, 550, 850)
      return { ...doc, rooms, walls, props }
    })
  }

  setPackId(packId: string): boolean {
    return this.change(packId, doc => ({ ...doc, packId }))
  }

  /** Migrate all floors together without converting automatic district content into local edits. */
  switchPack(packId: string, options: SwitchPackOptions = {}): boolean {
    return this.change({ packId, options }, doc => {
      if (typeof packId !== 'string' || !packId.trim()) return null
      if (Object.values(options).some(value => value !== undefined && typeof value !== 'boolean')) return null
      const prevPackId = doc.packId
      const syncProps = options.syncProps ?? true
      const syncBuildings = options.syncBuildings ?? true
      const syncSurfaces = options.syncSurfaces ?? true
      const bindings = collectUnmodifiedSceneryBindings(doc)
      const migrate = <T extends { packId?: string }>(entity: T, sync: boolean): T =>
        sync ? withEntityPackId(entity, null) : entity.packId === undefined ? withEntityPackId(entity, prevPackId) : entity
      const buildings = doc.buildings.map(building => migrate(building, syncBuildings))
      if (buildings.some((building, i) => !sameJsonValue(building, doc.buildings[i]) && isBuildingLocked(doc, doc.buildings[i]))) return null
      const props = doc.props.map(prop => {
        if (prop.token || prop.modelAssetId || prop.textureAssetId || prop.sideTextureAssetId) return prop
        const next = migrate(prop, syncProps)
        const translate = prop.nameOrigin === 'catalog' || (prop.nameOrigin === undefined
          && isPackDefaultPropName(prop.name, prop.category, prop.packId ?? prevPackId))
        return syncProps && translate && !prop.moduleKind ? { ...next, name: getPackPropLabel(packId, prop.category) } : next
      })
      const districts = doc.districts?.map(district => {
        const generationPacks = { ...district.generationPacks }
        for (const [kind, sync] of [['buildings', syncBuildings], ['props', syncProps], ['surfaces', syncSurfaces]] as const) {
          if (sync) delete generationPacks[kind]
          else generationPacks[kind] ??= prevPackId
        }
        const next: typeof district = { ...district, generationPacks }
        if (!Object.keys(generationPacks).length) delete next.generationPacks
        return next
      })
      const next = { ...doc, packId, props, buildings, rooms: doc.rooms.map(room => migrate(room, syncBuildings)),
        walls: doc.walls.map(wall => migrate(wall, syncBuildings)), terrainAreas: doc.terrainAreas.map(area => migrate(area, syncSurfaces)),
        paths: doc.paths.map(path => migrate(path, syncSurfaces)), ...(districts && { districts }) }
      return rebaseSceneryBindings(next, bindings)
    }, true, true)
  }

  replaceDocument(doc: WorldDocumentV2, options?: { checkSupport?: boolean }): boolean {
    const before = this.getSnapshot()
    if (doc === before) return false
    let next: WorldDocumentV2
    try {
      next = parseWorldBlueprint(doc, this.extensionRegistry)
    } catch {
      return false
    }
    return this.getSnapshot() === before && !sameJsonValue(before, next)
      && this.commit(next, false, false, undefined, options?.checkSupport === true)
  }

  placeAssembly(source: WorldDocumentV2, input: AssemblyImportV2): AssemblyV2 {
    assertSafeJsonKeys(source)
    assertSafeJsonKeys(input)
    const { doc, assembly } = planAssemblyImport(this.getSnapshot(), source, input, this.reservedIds)
    if (!this.change(input, () => doc)) throw new Error('无法保存建筑。请检查楼层、图层或素材后重试。')
    return assembly
  }

  moveAssembly(id: Id, input: AssemblyPlacementV2, references: readonly AssemblyReferenceV2[] = []): AssemblyV2 {
    assertSafeJsonKeys(input)
    assertSafeJsonKeys(references)
    const before = this.getSnapshot()
    const previous = before.assemblies?.find(group => group.id === id)
    if (previous && previous.floorId === input.floorId && previous.quarterTurns === input.quarterTurns
      && sameJsonValue(previous.anchorMm, input.anchorMm)) return previous
    const { doc, assembly } = planAssemblyMove(before, id, input, references)
    if (!this.change(input, () => doc)) throw new Error('无法移动建筑。请检查参与移动的图层。')
    return assembly
  }

  duplicateAssembly(id: Id, input: AssemblyPlacementV2): AssemblyV2 {
    assertSafeJsonKeys(input)
    const { doc, assembly } = planAssemblyDuplicate(this.getSnapshot(), id, input, this.reservedIds)
    if (!this.change(input, () => doc)) throw new Error('无法复制建筑。请检查楼层、图层或素材后重试。')
    return assembly
  }

  updateAssemblyFromSource(id: Id, source: WorldDocumentV2, updatedAt: number, references: readonly AssemblyReferenceV2[], mode: AssemblySceneryMode = 'source', options: AssemblyUpdateOptions = {}): AssemblyV2 {
    assertSafeJsonKeys(source)
    assertSafeJsonKeys(references)
    assertSafeJsonKeys(options)
    const { doc, assembly } = planAssemblyUpdate(this.getSnapshot(), id, source, updatedAt, references, mode, this.reservedIds, options)
    if (!this.change(references, () => doc)) throw new Error('无法更新建筑。请检查楼层、图层或素材后重试。')
    return assembly
  }

  removeAssembly(id: Id, references: readonly AssemblyReferenceV2[] = []): boolean {
    assertSafeJsonKeys(references)
    const doc = planAssemblyRemove(this.getSnapshot(), id, references)
    return this.change(id, () => doc)
  }

  /** Replace one namespace, or remove it with undefined. Geometry stays shared with the previous snapshot. */
  setExtensionData(extensionId: string, data: unknown): boolean {
    if (!isSafeExtensionId(extensionId)) return false
    const before = this.getSnapshot()
    const extensions = { ...before.extensions }
    const present = Object.hasOwn(extensions, extensionId)
    if (data === undefined) {
      if (!present) return false
      delete extensions[extensionId]
    } else {
      let value: unknown
      try {
        value = this.extensionRegistry.validateDocumentExtensions({ [extensionId]: data })[extensionId]
      } catch {
        return false
      }
      if (this.getSnapshot() !== before || (present && sameJsonValue(extensions[extensionId], value))) return false
      extensions[extensionId] = value
    }
    const next: WorldDocumentV2 = { ...before, extensions }
    if (!Object.keys(extensions).length) delete next.extensions
    return this.commit(next)
  }

  /** The updater edits an isolated copy of the stored wire payload. */
  patchExtensionData<T = Record<string, unknown>>(extensionId: string, updater: (current: T | undefined) => T | undefined): boolean {
    if (!isSafeExtensionId(extensionId)) return false
    const before = this.getSnapshot()
    const current = before.extensions && Object.hasOwn(before.extensions, extensionId) ? before.extensions[extensionId] : undefined
    let next: T | undefined
    try {
      next = updater(current === undefined ? undefined : cloneSafeJson(current) as T)
    } catch {
      return false
    }
    return this.getSnapshot() === before && this.setExtensionData(extensionId, next)
  }

  private commitRelief(next: WorldDocumentV2): boolean {
    const doc = this.getSnapshot()
    // Only the affected districts need the planner. Keep the fast sculpt
    // path for ordinary worlds without a terrain-dependent water district.
    return this.districtPlanner && doc.districts?.some(d => d.kind === 'water' && (d.waterForm ?? 'auto') === 'auto')
      ? this.change(null, () => next)
      : this.commit(next)
  }

  setEnvironment(patch: Partial<EnvironmentV2>): boolean {
    const doc = this.getSnapshot()
    assertSafeJsonKeys(patch)
    const next = { ...doc.environment, ...patch }
    if ('mood' in patch && patch.mood === undefined) delete next.mood
    if ('lookStyle' in patch && patch.lookStyle === undefined) delete next.lookStyle
    if ('weathering' in patch && patch.weathering === undefined) delete next.weathering
    const environment = environmentSchema.parse(next)
    if (environment.mood === undefined) delete environment.mood
    if (environment.lookStyle === undefined) delete environment.lookStyle
    if (environment.stageMode === undefined) delete environment.stageMode
    if (environment.visuals3D === undefined) delete environment.visuals3D
    for (const key of ['globalWaterLevelMm', 'sky', 'landscape', 'underwater'] as const) {
      if (environment[key] === undefined) delete environment[key]
    }
    if (sameJsonValue(environment, doc.environment)) return false
    if (environment.globalWaterLevelMm !== doc.environment.globalWaterLevelMm) return this.commitRelief({ ...doc, environment })
    return this.commit({ ...doc, environment })
  }

  setVisualModule<K extends VisualModule>(key: K, patch: Visuals3D[K] | null): boolean {
    assertSafeJsonKeys(patch)
    const current = this.getSnapshot().environment.visuals3D
    return this.setEnvironment({ visuals3D: patchVisualModule(current, key, patch) })
  }

  setGrid(grid: TacticalGridV2): boolean {
    const doc = this.getSnapshot()
    let next: TacticalGridV2
    try {
      assertSafeJsonKeys(grid)
      next = tacticalGridSchema.parse(grid)
    } catch {
      return false
    }
    return !sameJsonValue(getTacticalGrid(doc), next) && this.commit({ ...doc, grid: next })
  }

  addLayer(name: string): Id | null {
    return this.edit(name, doc => {
      const layers = doc.layers ?? []
      const id = createWorldIdAllocator(doc, this.reservedIds)('layer')
      const lastOrder = layers.reduce((highest, layer) => Math.max(highest, layer.order), -1)
      const order = Math.min(lastOrder + 1, Number.MAX_SAFE_INTEGER)
      return { doc: { ...doc, layers: [...layers, { id, name, order, visible: true, locked: false }] }, result: id }
    })
  }

  updateLayer(layerId: Id, patch: Partial<Pick<UserLayerV2, 'name' | 'visible' | 'locked' | 'order'>>): boolean {
    return this.change(patch, doc => {
      const layers = doc.layers ?? []
      const index = layers.findIndex(layer => layer.id === layerId)
      if (index < 0) return null
      const fields = pickPatch(patch, ['name', 'visible', 'locked', 'order'])
      return { ...doc, layers: layers.with(index, { ...layers[index], ...fields }) }
    })
  }

  deleteLayer(layerId: Id): boolean {
    return this.change(layerId, doc => {
      const layer = doc.layers?.find(candidate => candidate.id === layerId)
      if (!layer || doc.assemblies?.some(group => group.editLayerId === layerId)) return null
      const fallback = doc.assemblies?.find(group => group.id === layer.assemblyId)?.editLayerId ?? null
      const clear = <T extends { layerId?: Id }>(entity: T) => entity.layerId === layerId ? withEntityLayer(entity, fallback) : entity
      return { ...doc, layers: doc.layers!.filter(layer => layer.id !== layerId), rooms: doc.rooms.map(clear), walls: doc.walls.map(clear),
        ...(doc.enclosures && { enclosures: doc.enclosures.map(clear) }),
        ...(doc.excavations && { excavations: doc.excavations.map(clear) }),
        ...(doc.escarpments && { escarpments: doc.escarpments.map(clear) }),
        terrainAreas: doc.terrainAreas.map(clear), paths: doc.paths.map(clear), props: doc.props.map(clear),
        lights: doc.lights.map(clear), privacyMasks: doc.privacyMasks.map(clear), notes: doc.notes.map(clear) }
    }, false)
  }

  setEntityLayer(ref: LayerEntityRef, layerId: Id | null): boolean {
    return this.change({ ref, layerId }, doc => {
      if (layerId !== null && !canAssignLayer(doc, layerId)) return null
      const key = layerCollections[ref.kind]
      const entity = doc[key].find(item => item.id === ref.id)
      if (!entity || isLayerLocked(doc, entity.layerId) || entity.layerId === (layerId ?? undefined)) return null
      return { ...doc, [key]: doc[key].map(item => item === entity ? withEntityLayer(item, layerId) : item) }
    })
  }

  addFloor(input: { name: string; elevationMm?: number; boundsMm?: BoundsMm } & SpatialFloorOptions): Id | null {
    return this.edit(input, doc => {
      const last = doc.floors.reduce((top, floor) => floor.index > top.index ? floor : top)
      const id = createWorldIdAllocator(doc, this.reservedIds)('floor')
      const elevationMm = input.elevationMm ?? last.elevationMm + 3000
      const floor: FloorV2 = {
        id, name: input.name, index: last.index + 1, elevationMm,
        terrainDomain: input.terrainDomain ?? (input.surfaceHostFloorId ? 'none' : elevationMm > 0 ? 'patches' : 'continuous'),
        ...(input.surfaceHostFloorId && { surfaceHostFloorId: input.surfaceHostFloorId }),
        ...(input.visibility && { visibility: input.visibility }),
        ...(input.floatingShell && { floatingShell: input.floatingShell }),
        boundsMm: input.boundsMm ?? last.boundsMm,
      }
      return { doc: { ...doc, floors: [...doc.floors, floor] }, result: id }
    })
  }

  setFloorSpatial(floorId: Id, patch: SpatialFloorOptions): boolean {
    return this.change(patch, doc => {
      const i = doc.floors.findIndex(floor => floor.id === floorId)
      if (i < 0) return this.fail('找不到指定的楼层')
      const previous = doc.floors[i]
      const floor = { ...previous, ...pickPatch(patch, ['visibility', 'terrainDomain', 'surfaceHostFloorId', 'floatingShell']) }
      if (floor.terrainDomain !== 'none' || floor.surfaceHostFloorId === undefined) delete floor.surfaceHostFloorId
      if (floor.terrainDomain !== 'patches') delete floor.floatingShell
      else if (previous.terrainDomain !== 'patches' && hasNonZeroHeightfield(floor.heightfield)) floor.floatingShell ??= 'contour'
      return { ...doc, floors: doc.floors.with(i, floor) }
    })
  }

  renameFloor(floorId: Id, name: string): boolean {
    return this.change(name, doc => {
      const index = doc.floors.findIndex(floor => floor.id === floorId)
      return index < 0 ? this.fail('找不到指定的楼层') : { ...doc, floors: doc.floors.with(index, { ...doc.floors[index], name }) }
    })
  }

  updateFloorElevation(floorId: Id, elevationMm: number): boolean {
    return this.change(elevationMm, doc => {
      const index = doc.floors.findIndex(floor => floor.id === floorId)
      return index < 0 ? this.fail('找不到指定的楼层') : { ...doc, floors: doc.floors.with(index, { ...doc.floors[index], elevationMm }) }
    })
  }

  private boundsForFloorExpansion(doc: WorldDocumentV2, floor: FloorV2): BoundsMm {
    if (floor.boundsMm.width && floor.boundsMm.height) return floor.boundsMm
    // An auto-fit floor's new permanent bounds can be seen by both audiences.
    return filterWorldForAudience({ ...doc, extensions: undefined }, 'player', floor.id).boundsMm
  }

  previewFloorExpansion(floorId: Id, expansionMm: FloorExpansionMm): BoundsMm | null {
    const doc = this.getSnapshot()
    const floor = doc.floors.find(candidate => candidate.id === floorId)
    if (!floor) return null
    try {
      assertSafeJsonKeys(expansionMm)
      return previewFloorExpansion(this.boundsForFloorExpansion(doc, floor), expansionMm)
    } catch {
      return null
    }
  }

  expandFloor(floorId: Id, expansionMm: FloorExpansionMm): boolean {
    return this.change(expansionMm, doc => {
      const index = doc.floors.findIndex(floor => floor.id === floorId)
      if (index < 0) return null
      const floor = doc.floors[index]
      const bounds = this.boundsForFloorExpansion(doc, floor)
      const boundsMm = previewFloorExpansion(bounds, expansionMm)
      return boundsMm && boundsMm !== bounds ? { ...doc, floors: doc.floors.with(index, { ...floor, boundsMm }) } : null
    })
  }

  setFloorHeightfield(floorId: Id, heightfield: TerrainHeightfieldV2 | undefined, options?: { replaceLandforms?: boolean }): boolean {
    const doc = this.getSnapshot()
    const index = doc.floors.findIndex(floor => floor.id === floorId)
    if (index < 0) return false
    const floor = doc.floors[index]
    const clearLandforms = Boolean(floor.terrainLandforms?.length && (options?.replaceLandforms || heightfield === undefined))
    if (floor.heightfield === heightfield && !clearLandforms) return false
    if (heightfield !== undefined) {
      try {
        assertSafeJsonKeys(heightfield)
        heightfield = terrainHeightfieldSchema.parse(heightfield)
        if (floor.heightfield && sameJsonValue(floor.heightfield, heightfield) && !clearLandforms) return false
      } catch {
        return false
      }
    }
    const updated = withFloorHeightfield(floor, heightfield)
    if (clearLandforms) delete updated.terrainLandforms
    return this.commitRelief({ ...doc, floors: doc.floors.with(index, updated) })
  }

  commitTerrainLandform(floorId: Id, edit: TerrainLandformEditV2): Id | null {
    const doc = this.getSnapshot()
    const index = doc.floors.findIndex(floor => floor.id === floorId)
    if (index < 0) return null
    const floor = doc.floors[index]
    const previous = floor.terrainLandforms ?? []
    const at = edit.id === undefined ? -1 : previous.findIndex(item => item.id === edit.id)
    if (edit.id !== undefined && (at < 0 || !edit.baseHeightfield || !sameJsonValue(edit.baseHeightfield, floor.heightfield))) return null
    const id = edit.id ?? this.entityId(doc, 'landform')
    if (!id) return null
    try {
      assertSafeJsonKeys(edit.landform)
      assertSafeJsonKeys(edit.heightfield)
      const heightfield = terrainHeightfieldSchema.parse(edit.heightfield)
      const landform = terrainLandformSchema.parse({ ...edit.landform, id })
      const all = at < 0 ? [...previous, landform] : previous.with(at, landform)
      let size = all.reduce((count, item) => count + item.contribution.rleMm.length, 0)
      // The oldest large stamps become ordinary sculpted ground when the editable history is full.
      for (let offset = 0; all.length > MAX_TERRAIN_LANDFORMS || size > MAX_TERRAIN_LANDFORM_RUNS;) {
        if (all[offset].id === id) offset++
        const [baked] = all.splice(offset, 1)
        size -= baked.contribution.rleMm.length
      }
      if (sameJsonValue(heightfield, floor.heightfield) && sameJsonValue(all, previous)) return null
      const next = { ...withFloorHeightfield(floor, heightfield), terrainLandforms: all }
      return this.commitRelief({ ...doc, floors: doc.floors.with(index, next) }) ? id : null
    } catch {
      return null
    }
  }

  setEnvironmentPaint(floorId: Id, strokes: FloorV2['environmentPaint']): boolean {
    return this.change(strokes ?? [], doc => {
      const index = doc.floors.findIndex(floor => floor.id === floorId)
      const parsed = environmentPaintSchema.safeParse(strokes ?? [])
      if (index < 0 || !parsed.success || sameJsonValue(doc.floors[index].environmentPaint ?? [], parsed.data)) return null
      const floor = { ...doc.floors[index] }
      if (parsed.data.length) floor.environmentPaint = parsed.data
      else delete floor.environmentPaint
      return { ...doc, floors: doc.floors.with(index, floor) }
    })
  }

  setFloorNature(floorId: Id, nature: NaturalSurfaceV2 | undefined): boolean {
    const doc = this.getSnapshot()
    const index = doc.floors.findIndex(floor => floor.id === floorId)
    if (index < 0 || doc.floors[index].nature === nature) return false
    const floor = { ...doc.floors[index] }
    if (nature === undefined) delete floor.nature
    else {
      try {
        assertSafeJsonKeys(nature)
        const next = naturalSurfaceSchema.parse(nature)
        if (sameJsonValue(floor.nature, next)) return false
        floor.nature = next
      } catch {
        return false
      }
    }
    return this.commit({ ...doc, floors: doc.floors.with(index, floor) })
  }

  setFloorUnderlay(floorId: Id, underlay: FloorUnderlayV2 | null): boolean {
    return this.change(underlay, doc => {
      const index = doc.floors.findIndex(floor => floor.id === floorId)
      if (index < 0 || (underlay !== null && !Object.hasOwn(doc.assets, underlay.assetId))) return null
      const floor = { ...doc.floors[index] }
      if (underlay === null) delete floor.underlay
      else floor.underlay = underlay
      return { ...doc, floors: doc.floors.with(index, floor) }
    })
  }

  setFloorSubterraneanBackdrop(floorId: Id, enabled: boolean): boolean {
    return this.change({ floorId, enabled }, doc => {
      const index = doc.floors.findIndex(floor => floor.id === floorId)
      if (index < 0) return this.fail('找不到指定的楼层')
      const floor = doc.floors[index]
      if (Boolean(floor.subterraneanBackdrop) === enabled) return null
      const nextFloor: FloorV2 = { ...floor }
      if (enabled) nextFloor.subterraneanBackdrop = true
      else delete nextFloor.subterraneanBackdrop
      return { ...doc, floors: doc.floors.with(index, nextFloor) }
    })
  }

  saveMapRegion(input: { id?: Id; name: string; floorId: Id; boundsMm: BoundsMm }): Id | null {
    return this.edit(input, doc => {
      const regions = doc.regions ?? []
      const index = regions.findIndex(region => region.id === input.id && region.floorId === input.floorId)
      if (input.id !== undefined && index < 0) return null
      const id = input.id ?? createWorldIdAllocator(doc, this.reservedIds)('region')
      const region = { id, name: input.name, floorId: input.floorId, boundsMm: input.boundsMm }
      return { doc: { ...doc, regions: index < 0 ? [...regions, region] : regions.with(index, region) }, result: id }
    })
  }

  deleteMapRegion(id: Id): boolean {
    return this.change(id, doc => {
      if (!doc.regions?.some(region => region.id === id)) return null
      return { ...doc, regions: doc.regions.filter(region => region.id !== id) }
    })
  }

  deleteFloor(floorId: Id): boolean {
    return this.change(floorId, doc => {
      const floors = doc.floors.filter(floor => floor.id !== floorId)
      if (!floors.length) return this.fail('至少需要保留一个楼层')
      if (floors.length === doc.floors.length) return this.fail('找不到指定的楼层')
      const keep = (entity: { floorId: Id }) => entity.floorId !== floorId
      const opening = doc.opening3D
      const resetOpening = opening?.kind === 'viewpoint'
        ? doc.cameraViewpoints?.some(c => c.id === opening.viewpointId && !keep(c)) : opening?.floorId === floorId
      if (doc.floors.some(f => f.surfaceHostFloorId === floorId)
        || doc.excavations?.some(c => keep(c) && c.terrainFloorId === floorId)) return this.fail('该楼层仍被其他楼层或洞腔使用，请先更换宿主')
      for (const room of doc.rooms) if (!keep(room) && room.storeySection) doc = removeRoomFromTopology(doc, room.id)
      const removedRooms = new Map(doc.rooms.filter(room => !keep(room)).map(room => [room.id, room]))
      const detachRoom = <T extends PropV2 | LightV2>(entity: T): T => {
        const room = entity.roomId === undefined ? undefined : removedRooms.get(entity.roomId)
        return room ? removeRoomReference(entity, room) : entity
      }
      return {
        ...doc, floors, ...(doc.regions && { regions: doc.regions.filter(keep) }),
        ...(doc.excavations && { excavations: doc.excavations.filter(keep) }),
        ...(doc.escarpments && { escarpments: doc.escarpments.filter(keep) }),
        ...(doc.enclosures && { enclosures: doc.enclosures.filter(keep) }),
        ...(doc.cameraViewpoints && { cameraViewpoints: doc.cameraViewpoints.filter(keep) }),
        ...(resetOpening && { opening3D: undefined }),
        ...(doc.environment.landscape?.baseFloorId === floorId && { environment: { ...doc.environment, landscape: undefined } }),
        buildings: doc.buildings.filter(keep), rooms: doc.rooms.filter(keep), walls: doc.walls.filter(keep),
        terrainAreas: doc.terrainAreas.filter(keep), paths: doc.paths.filter(keep), props: doc.props.filter(keep).map(detachRoom),
        lights: doc.lights.filter(keep).map(detachRoom), privacyMasks: doc.privacyMasks.filter(keep), notes: doc.notes.filter(keep),
        ...(doc.decals && { decals: doc.decals.filter(keep) }),
      }
    })
  }

  private addSpace(key: 'enclosures' | 'excavations' | 'escarpments', input: NewEntity<EnclosureV2> | NewEntity<TerrainExcavationV2> | NewEntity<EscarpmentV2>) {
    return this.edit(input, doc => {
      if (!canAssignLayer(doc, input.layerId)) return this.fail('目标图层不存在或已锁定')
      const id = this.entityId(doc, key === 'excavations' ? 'excavation' : key === 'escarpments' ? 'escarpment' : 'enclosure', input.id)
      if (!id) return this.fail('该空间 ID 已存在')
      const entity = inferredHost(doc, { ...input, id })
      const outline = 'polygonMm' in entity ? entity.polygonMm
        : 'guideMm' in entity && entity.visibility === 'public' && !entity.spaceId ? entity.guideMm : undefined
      const next = outline ? this.encloseFloorPoints(doc, input.floorId, outline) : doc
      return { doc: { ...next, [key]: [...doc[key] ?? [], entity] }, result: id }
    })
  }

  private editSpace(key: 'excavations' | 'enclosures' | 'cameraViewpoints' | 'escarpments', id: Id,
    patch: Partial<TerrainExcavationV2 | EnclosureV2 | CameraViewpointV2 | EscarpmentV2> | null) {
    return this.change(patch, doc => {
      const list = doc[key]
      const row = list?.find(item => item.id === id)
      if (!list || !row) return this.fail('找不到空间对象')
      if (key === 'escarpments' && 'layerId' in row && isLayerLocked(doc, row.layerId)) return this.fail('目标图层已锁定，无法修改')
      if (patch && (changesSpace(row, patch) || ('floorId' in patch && patch.floorId !== row.floorId))) {
        return this.fail(SPACE_TRANSFER_REQUIRED)
      }
      if (patch && 'layerId' in patch && !canAssignLayer(doc, patch.layerId)) return this.fail('目标图层不存在或已锁定')
      const result = { ...doc, [key]: patch ? list.map(item => item.id === id ? { ...item, ...patch, id } : item)
        : list.filter(item => item.id !== id) }
      if (!patch && doc.opening3D?.kind === 'viewpoint' && doc.opening3D.viewpointId === id) delete result.opening3D
      if (patch && 'polygonMm' in patch && patch.polygonMm) {
        return this.encloseFloorPoints(result, patch.floorId ?? row.floorId, patch.polygonMm)
      }
      if (patch && 'guideMm' in patch && patch.guideMm) {
        if ('guideMm' in row && (patch.visibility ?? row.visibility) === 'public' && !row.spaceId) {
          return this.encloseFloorPoints(result, row.floorId, patch.guideMm)
        }
      }
      return result
    })
  }

  addEscarpment(input: NewEntity<EscarpmentV2>) {
    return this.addSpace('escarpments', input)
  }

  updateEscarpment(id: Id, patch: Partial<Omit<EscarpmentV2, 'id'>>) {
    return this.editSpace('escarpments', id, patch)
  }

  deleteEscarpment(id: Id) {
    return this.editSpace('escarpments', id, null)
  }

  addExcavation(input: NewEntity<TerrainExcavationV2>) {
    return this.addSpace('excavations', input)
  }

  updateExcavation(id: Id, patch: Partial<Omit<TerrainExcavationV2, 'id'>>) {
    return this.editSpace('excavations', id, patch)
  }

  deleteExcavation(id: Id) {
    return this.editSpace('excavations', id, null)
  }

  addEnclosure(input: NewEntity<EnclosureV2>) {
    return this.addSpace('enclosures', input)
  }

  updateEnclosure(id: Id, patch: Partial<Omit<EnclosureV2, 'id'>>) {
    return this.editSpace('enclosures', id, patch)
  }

  deleteEnclosure(id: Id) {
    return this.editSpace('enclosures', id, null)
  }

  addCameraViewpoint(input: Omit<NewEntity<CameraViewpointV2>, 'visibility'> & { visibility?: Visibility }) {
    return this.edit(input, doc => {
      const id = this.entityId(doc, 'viewpoint', input.id)
      if (!id) return this.fail('该机位 ID 已存在')
      const camera = { ...input, id, visibility: input.visibility ?? 'gm' }
      return { doc: { ...doc, cameraViewpoints: [...doc.cameraViewpoints ?? [], camera] }, result: id }
    })
  }

  updateCameraViewpoint(id: Id, patch: Partial<Omit<CameraViewpointV2, 'id'>>) {
    return this.editSpace('cameraViewpoints', id, patch)
  }

  deleteCameraViewpoint(id: Id) {
    return this.editSpace('cameraViewpoints', id, null)
  }

  setOpening3D(opening: Opening3DV2 | null) {
    return this.change(opening, doc => {
      const next = { ...doc }
      if (opening) next.opening3D = opening
      else delete next.opening3D
      return next
    })
  }

  setEntitySpace(key: SpaceMemberCollection, id: Id, spaceId: Id | null) {
    return this.change({ key, id, spaceId }, doc => moveToSpace(doc, key, id, spaceId))
  }

  addRoom(input: AddRoomInput): { roomId: Id; buildingId: Id } | null {
    return this.edit(input, doc => {
      if (!canAssignLayer(doc, input.layerId)) return this.fail('目标图层不存在或已锁定')
      const next = addRoomWithSharedWalls(doc, input, this.reservedIds)
      return { doc: this.encloseRoomPoints(next.doc, next.roomId), result: { roomId: next.roomId, buildingId: next.buildingId } }
    })
  }

  /** One result per unit. Joined units share their building ID, even if the last stamp bridges two rows. */
  addBuildingsBatch(stamps: readonly BuildingStamp[]): Id[] {
    return this.edit(stamps, doc => {
      if (stamps.length === 0) return null
      const batchRooms = new Set<Id>()
      for (const stamp of stamps) {
        if (!canAssignLayer(doc, stamp.room.layerId)) return null
        const placed = insertBuildingStamp(doc, stamp, this.reservedIds, batchRooms)
        if (!placed) return null
        doc = this.encloseRoomPoints(placed.doc, placed.roomId)
        batchRooms.add(placed.roomId)
      }
      const ids = doc.rooms.filter(r => batchRooms.has(r.id)).map(r => r.buildingId!)
      return { doc, result: ids }
    }) ?? []
  }

  updateRoom(roomId: Id, patch: RoomPatch, assets?: readonly EmbeddedAssetV2[]): boolean {
    return this.change({ patch, assets }, doc => {
      const index = doc.rooms.findIndex(room => room.id === roomId)
      if (index < 0) return this.fail('找不到指定的房间')
      if (isLayerLocked(doc, doc.rooms[index].layerId)) return this.fail('目标图层已锁定，无法修改')
      const merged = mergeAssets(doc.assets, assets)
      if ('error' in merged) return this.fail(merged.error)
      const fields = pickPatch(patch, ['name', 'purpose', 'floorMaterial', 'visibility', 'elevationMm', 'supportElevationMm', 'floorTextureAssetId', 'surfaceAssetRef', 'mapLabel', 'address'])
      let room = deleteNullFields({ ...doc.rooms[index], ...fields } as RoomV2, ['floorTextureAssetId', 'surfaceAssetRef'])
      if (Object.hasOwn(patch, 'packId')) room = withEntityPackId(room, patch.packId)
      return { ...doc, rooms: doc.rooms.with(index, room), assets: merged.assets }
    })
  }

  /** Apply the reviewed list in a single history entry. Never renumber unrelated households. */
  assignStreetNumbers(changes: readonly { roomId: Id; address: NonNullable<RoomV2['address']> }[]): boolean {
    return this.change(changes, doc => {
      const byRoom = new Map(changes.map(change => [change.roomId, change.address]))
      if (!changes.length || byRoom.size !== changes.length) return null
      const rooms = doc.rooms.map(room => {
        const address = byRoom.get(room.id)
        if (!address || room.visibility !== 'public') return room
        byRoom.delete(room.id)
        return { ...room, address }
      })
      return byRoom.size ? null : { ...doc, rooms }
    })
  }

  setBuildingPackId(buildingId: Id, packId: string | null, scope: 'building' | 'unit' = 'building', roomId?: Id): boolean {
    return this.change({ buildingId, packId, scope, roomId }, doc => {
      const building = doc.buildings.find(item => item.id === buildingId)
      if (!building || isBuildingLocked(doc, building) || (scope !== 'building' && scope !== 'unit')) return null
      if (scope === 'unit' && (!roomId || !building.roomIds.includes(roomId))) return null
      const members = new Set(scope === 'unit' ? [roomId!] : building.roomIds)
      return { ...doc,
        buildings: doc.buildings.map(item => item === building && (scope === 'building' || building.roomIds.length === 1) ? withEntityPackId(item, packId) : item),
        rooms: doc.rooms.map(room => members.has(room.id) ? withEntityPackId(room, packId) : room),
        walls: doc.walls.map(wall => wall.roomIds.length === 1 && members.has(wall.roomIds[0]) ? withEntityPackId(wall, packId) : wall) }
    })
  }

  reshapeRoom(roomId: Id, polygonMm: readonly PointMm[]): boolean {
    return this.change(polygonMm, doc => {
      const room = doc.rooms.find(other => other.id === roomId)
      if (!room || isLayerLocked(doc, room.layerId)) return null
      const next = reshapeRoomWithSharedWalls(doc, roomId, polygonMm, this.reservedIds)
      return next && next !== doc ? this.encloseRoomPoints(next, roomId) : next
    })
  }

  moveRoom(roomId: Id, deltaMm: PointMm): boolean {
    return this.change(deltaMm, doc => {
      const room = doc.rooms.find(other => other.id === roomId)
      if (!room || isLayerLocked(doc, room.layerId)) return null
      const offset = roundPointMm(deltaMm)
      if (!offset.x && !offset.y) return null
      if (room.tower || room.storeySection) {
        const moved = applyTranslateLinkedRooms(doc, roomId, offset, this.reservedIds)
        return moved && this.encloseChangedRooms(doc, moved)
      }
      const polygonMm = room.polygonMm.map(point => translatePointMm(point, offset))
      const next = reshapeRoomWithSharedWalls(doc, roomId, polygonMm, this.reservedIds, offset)
      return next && next !== doc ? this.encloseRoomPoints(next, roomId) : next
    })
  }

  duplicateRoom(roomId: Id, deltaMm?: PointMm, options?: DuplicateRoomOptions): Id | null {
    return this.edit({ roomId, deltaMm, options }, doc => {
      const planned = planDuplicateRoom(doc, roomId, deltaMm, options, this.reservedIds)
      if (!planned) return this.fail('目标位置与现有房间重叠、已锁定或无法复制，请换一处空白位置重试。')
      return { doc: this.encloseRoomPoints(planned.doc, planned.roomId), result: planned.roomId }
    })
  }

  carveRoomSpace(input: RoomCarveInput): RoomCarveResult | null {
    return this.edit(input, doc => {
      if (!canAssignLayer(doc, input.layerId)) return this.fail('目标图层不存在或已锁定')
      const carved = applyCarveRoomSpace(doc, input, this.reservedIds)
      if (!carved) return null
      let nextDoc = carved.doc
      for (const roomId of carved.result.affectedRoomIds) {
        nextDoc = this.encloseRoomPoints(nextDoc, roomId)
      }
      return { doc: nextDoc, result: carved.result }
    })
  }

  reorderEntityZ(floorId: Id, target: ZOrderTarget, direction: ZOrderDirection): boolean {
    return this.change({ floorId, target, direction }, doc => applyReorderEntityZ(doc, floorId, target, direction))
  }

  deleteRoom(roomId: Id): boolean {
    return this.change(roomId, doc => {
      const district = doc.districts?.find(d => d.members.some(m => m.kind === 'room' && m.entityId === roomId))
      const house = district?.members.find(m => m.entityId === roomId)
      if (house?.slot.startsWith('street:')) {
        // Retire only untouched additions. Hand-furnished interiors follow normal room deletion.
        const yard = district?.members.find(m => m.slot === house.slot.replace(':house:', ':yard:'))
        if (yard?.entityId && !yard.pinned) doc = { ...doc, terrainAreas: doc.terrainAreas.filter(a => a.id !== yard.entityId) }
        if (!house.pinned) doc = { ...doc, props: doc.props.filter(p => p.roomId !== roomId) }
      }
      return removeRoomFromTopology(doc, roomId)
    })
  }

  addWall(input: WallDimensions & { floorId: Id; startMm: PointMm; endMm: PointMm; layerId?: Id }, site?: Id | null): Id | null {
    return this.edit(input, doc => {
      const floor = doc.floors.find(candidate => candidate.id === input.floorId)
      if (!floor || !canAssignLayer(doc, input.layerId)) return null
      const id = createWorldIdAllocator(doc, this.reservedIds)('wall')
      const wall = standaloneWall(id, floor, input.startMm, input.endMm, input)
      if (input.layerId !== undefined) wall.layerId = input.layerId
      return { doc: this.encloseFloorPoints({ ...doc, walls: [...doc.walls, wall] }, wall.floorId, [wall.startMm, wall.endMm]),
        result: id, sites: constructionSites(site, id) }
    })
  }

  addWallChain(input: WallDimensions & { floorId: Id; pointsMm: readonly PointMm[]; layerId?: Id }, site?: Id | null): Id[] {
    return this.edit(input, doc => {
      const floor = doc.floors.find(candidate => candidate.id === input.floorId)
      if (!floor || !canAssignLayer(doc, input.layerId)) return null
      const points = cleanPointsMm(input.pointsMm, false)
      if (points.length < 2) return null
      const allocate = createWorldIdAllocator(doc, this.reservedIds)
      const walls = points.slice(1).map((end, i) => {
        const wall = standaloneWall(allocate('wall'), floor, points[i], end, input)
        if (input.layerId !== undefined) wall.layerId = input.layerId
        return wall
      })
      const ids = walls.map(wall => wall.id)
      return { doc: this.encloseFloorPoints({ ...doc, walls: [...doc.walls, ...walls] }, floor.id, points), result: ids, sites: constructionSites(site, ids) }
    }) ?? []
  }

  private changeWallJoint(
    wallId: Id, input: unknown,
    apply: (doc: WorldDocumentV2, wall: WallV2) => ReturnType<typeof insertWallJoint>,
  ): boolean {
    return this.change(input, doc => {
      const wall = doc.walls.find(candidate => candidate.id === wallId)
      if (!wall) return this.fail('找不到指定的墙体')
      if (isLayerLocked(doc, wall.layerId)) return this.fail('目标图层已锁定，无法修改')
      const result = apply(doc, wall)
      if ('error' in result) return this.fail(result.error)
      const next = { ...doc, walls: result.walls }
      return result.changedPoints ? this.encloseFloorPoints(next, wall.floorId, result.changedPoints) : next
    })
  }

  insertWallJoint(wallId: Id, pointMm: PointMm): boolean {
    return this.changeWallJoint(wallId, { wallId, pointMm }, (doc, wall) =>
      insertWallJoint(doc.walls, wall, pointMm, createWorldIdAllocator(doc, this.reservedIds)))
  }

  moveWallJoint(wallId: Id, end: WallJointEnd, pointMm: PointMm): boolean {
    return this.changeWallJoint(wallId, { wallId, end, pointMm }, (doc, wall) =>
      moveWallJoint(doc.walls, wall, end, pointMm))
  }

  removeWallJoint(wallId: Id, end: WallJointEnd): boolean {
    return this.changeWallJoint(wallId, { wallId, end }, (doc, wall) => removeWallJoint(doc.walls, wall, end))
  }

  private changeWall(wallId: Id, input: unknown, apply: (wall: WallV2, doc: WorldDocumentV2) => { wall: WallV2; assets?: Record<Id, EmbeddedAssetV2> } | WallV2 | null): boolean {
    return this.change(input, doc => {
      const index = doc.walls.findIndex(wall => wall.id === wallId)
      if (index < 0) return this.fail('找不到指定的墙体')
      if (isLayerLocked(doc, doc.walls[index].layerId)) return this.fail('目标图层已锁定，无法修改')
      const previous = doc.walls[index]
      const applied = apply(previous, doc)
      if (!applied) return null
      const wall = 'wall' in applied ? applied.wall : applied
      const assets = 'wall' in applied && applied.assets ? applied.assets : doc.assets
      const next = { ...doc, walls: doc.walls.with(index, wall), assets }
      return !sameJsonValue(wall.startMm, previous.startMm) || !sameJsonValue(wall.endMm, previous.endMm)
        ? this.encloseFloorPoints(next, wall.floorId, [wall.startMm, wall.endMm]) : next
    })
  }

  updateWall(wallId: Id, patch: WallPatch, assets?: readonly EmbeddedAssetV2[]): boolean {
    return this.changeWall(wallId, { patch, assets }, (wall, doc) => {
      const merged = mergeAssets(doc.assets, assets)
      if ('error' in merged) return this.fail(merged.error)
      const fields = pickPatch(patch, ['thicknessMm', 'heightMm', 'style', 'blocksSight', 'blocksMovement', 'elevationMm', 'surfaceAssetRef'])
      let next = deleteNullFields({ ...wall, ...fields } as WallV2, ['surfaceAssetRef'])
      if (Object.hasOwn(patch, 'packId')) next = withEntityPackId(next, patch.packId)
      if (patch.startMm !== undefined || patch.endMm !== undefined) {
        const resized = resizeWallWithOpenings(
          next,
          patch.startMm === undefined ? next.startMm : roundPointMm(patch.startMm),
          patch.endMm === undefined ? next.endMm : roundPointMm(patch.endMm),
        )
        if (!resized) return this.fail('墙体长度至少 200 毫米，且须容纳现有门窗')
        next = resized
      }
      return { wall: next, assets: merged.assets }
    })
  }

  updateWallGeometry(wallId: Id, patch: { startMm?: PointMm; endMm?: PointMm }): boolean {
    return this.changeWall(wallId, patch, wall => {
      const resized = resizeWallWithOpenings(wall,
        patch.startMm === undefined ? wall.startMm : roundPointMm(patch.startMm),
        patch.endMm === undefined ? wall.endMm : roundPointMm(patch.endMm))
      return resized ?? this.fail('墙体长度至少 200 毫米，且须容纳现有门窗')
    })
  }

  moveWall(wallId: Id, deltaMm: PointMm): boolean {
    return this.changeWall(wallId, deltaMm, wall => {
      const offset = roundPointMm(deltaMm)
      return { ...wall, startMm: translatePointMm(wall.startMm, offset), endMm: translatePointMm(wall.endMm, offset) }
    })
  }

  deleteWall(wallId: Id): boolean {
    return this.deleteEntity('walls', wallId)
  }

  addOpening(wallId: Id, input: OpeningInput, assets?: readonly EmbeddedAssetV2[]): Id | null {
    return this.edit({ input, assets }, doc => {
      const index = doc.walls.findIndex(wall => wall.id === wallId)
      if (index < 0) return this.fail('找不到指定的墙体')
      const wall = doc.walls[index]
      if (isLayerLocked(doc, wall.layerId)) return this.fail('目标图层已锁定，无法修改')
      const merged = mergeAssets(doc.assets, assets)
      if ('error' in merged) return this.fail(merged.error)
      const door = input.kind === 'door'
      const exterior = door && doc.rooms.some(r => wall.roomIds.includes(r.id) && r.purpose === 'district-exterior')
      const placement = clampOpeningOnWall(wall, input.centerOffsetMm, input.widthMm ?? (door ? 900 : 1000))
      if (!placement) return this.fail('墙体剩余空间不足，无法放置门窗')
      const id = createWorldIdAllocator({ ...doc, assets: merged.assets }, this.reservedIds)('opening')
      const extras = pickPatch(input, ['name', 'style', 'packId', 'assetRef', 'hingeSide', 'swingDirection', 'blocksSight', 'blocksMovement', 'gmNote'])
      const opening: OpeningV2 = {
        ...placement, id, wallId, kind: input.kind, sillMm: input.sillMm ?? (door ? 0 : 900),
        heightMm: input.heightMm ?? (door ? 2000 : 1000), state: exterior ? 'closed' : input.state ?? 'closed',
        locked: exterior || (input.locked ?? false), secret: input.secret ?? false, revealed: false,
        ...extras,
      }
      if (opening.assetRef === null) delete opening.assetRef
      return { doc: { ...doc, walls: doc.walls.with(index, { ...wall, openings: [...wall.openings, opening] }), assets: merged.assets }, result: id }
    })
  }

  updateOpening(wallId: Id, openingId: Id, patch: OpeningPatch, assets?: readonly EmbeddedAssetV2[]): boolean {
    return this.change({ patch, assets }, doc => {
      const wallIndex = doc.walls.findIndex(wall => wall.id === wallId)
      if (wallIndex < 0) return this.fail('找不到指定的墙体')
      const wall = doc.walls[wallIndex]
      if (isLayerLocked(doc, wall.layerId)) return this.fail('目标图层已锁定，无法修改')
      const index = wall.openings.findIndex(opening => opening.id === openingId)
      if (index < 0) return this.fail('找不到指定的门窗')
      const merged = mergeAssets(doc.assets, assets)
      if ('error' in merged) return this.fail(merged.error)
      const before = wall.openings[index]
      const fields = pickPatch(patch, [
        'kind', 'widthMm', 'sillMm', 'heightMm', 'state', 'locked', 'secret', 'revealed', 'centerOffsetMm',
        'name', 'style', 'packId', 'assetRef', 'hingeSide', 'swingDirection', 'blocksSight', 'blocksMovement', 'gmNote',
      ])
      let opening = deleteNullFields(
        { ...before, ...fields } as OpeningV2,
        ['name', 'style', 'packId', 'assetRef', 'hingeSide', 'swingDirection', 'blocksSight', 'blocksMovement', 'gmNote'],
      )
      if (opening.kind === 'door' && (!opening.locked || opening.state === 'open') &&
        doc.rooms.some(r => wall.roomIds.includes(r.id) && r.purpose === 'district-exterior')) {
        return this.fail('仅外观建筑的门必须保持关闭且锁定')
      }
      if (opening.centerOffsetMm !== before.centerOffsetMm || opening.widthMm !== before.widthMm) {
        const placement = clampOpeningOnWall(wall, opening.centerOffsetMm, opening.widthMm, openingId)
        if (!placement) return this.fail('墙体剩余空间不足，无法调整门窗')
        opening = { ...opening, ...placement }
      }
      return { ...doc, walls: doc.walls.with(wallIndex, { ...wall, openings: wall.openings.with(index, opening) }), assets: merged.assets }
    })
  }

  deleteOpening(wallId: Id, openingId: Id): boolean {
    return this.change(openingId, doc => {
      const index = doc.walls.findIndex(wall => wall.id === wallId)
      if (index < 0) return this.fail('找不到指定的墙体')
      const wall = doc.walls[index]
      if (isLayerLocked(doc, wall.layerId)) return this.fail('目标图层已锁定，无法修改')
      const openings = wall.openings.filter(opening => opening.id !== openingId)
      return openings.length === wall.openings.length ? this.fail('找不到指定的门窗') : { ...doc, walls: doc.walls.with(index, { ...wall, openings }) }
    })
  }

  toggleOpeningState(wallId: Id, openingId: Id): boolean {
    this.lastError = null
    const doc = this.getSnapshot()
    const wallIndex = doc.walls.findIndex(wall => wall.id === wallId)
    if (wallIndex < 0) return this.failFalse('找不到指定的墙体')
    const wall = doc.walls[wallIndex]
    const index = wall.openings.findIndex(opening => opening.id === openingId)
    if (index < 0) return this.failFalse('找不到指定的门窗')
    if (isLayerLocked(doc, wall.layerId)) return this.failFalse('目标图层已锁定，无法修改')
    if (wall.openings[index].locked) return this.failFalse('门窗已锁定，无法切换开关状态')
    const opening = wall.openings[index]
    const state = opening.state === 'open' ? 'closed' : 'open'
    const openings = wall.openings.with(index, { ...opening, state })
    return this.commit({ ...doc, walls: doc.walls.with(wallIndex, { ...wall, openings }) })
  }

  /** Only change this unit and its exterior walls. The party walls belong to both neighbours. */
  updateRoomFrontage(roomId: Id, patch: Partial<FrontageV2>, attachment?: BuildingAttachmentOverrideV2): boolean {
    return this.change({ patch, attachment }, doc => {
      const index = doc.rooms.findIndex(room => room.id === roomId)
      const room = doc.rooms[index]
      const owner = doc.buildings.findIndex(b => b.id === room?.buildingId && b.roomIds.includes(roomId))
      const building = doc.buildings[owner]
      if (!room || !building || isLayerLocked(doc, room.layerId)
        || (building.roomIds.length === 1 && isBuildingLocked(doc, building))) return null
      const frontage = { ...room.frontage, ...patch }
      if (!frontage.roof || !frontage.roofTone || !frontage.wallStyle || !frontage.storeys) return null
      const { roof, wallStyle, storeys, roofTone, terrace, facadeSeed } = frontage
      const section = room.storeySection
      if (patch.storeys !== undefined && section?.sourceRoomId) return this.fail('请在原建筑上调整总层数')
      const converted = patch.storeys === undefined ? [] : doc.rooms.filter(item => item.storeySection?.sourceRoomId === roomId)
      if (converted.some(item => item.storeySection!.storeyNumber > storeys)) return this.fail('总层数不能低于已转为室内的楼层')
      const nextRooms = doc.rooms.with(index, { ...room, frontage: { roof, wallStyle, storeys, roofTone,
        ...(terrace !== undefined && { terrace }), ...(facadeSeed !== undefined && { facadeSeed }) } })
      const top = converted.find(item => item.storeySection?.hasRoof) ?? (section?.hasRoof ? room : undefined)
      if (patch.storeys !== undefined && top?.storeySection) {
        const topIndex = top.id === room.id ? index : nextRooms.findIndex(item => item.id === top.id)
        nextRooms[topIndex] = { ...nextRooms[topIndex], storeySection: {
          ...top.storeySection, storeys: (storeys - top.storeySection.storeyNumber + 1) as BuildingStoreys,
        } }
      }
      const next = {
        ...doc, rooms: nextRooms,
        buildings: building.roomIds.length === 1 ? doc.buildings.with(owner, { ...building, roof, wallStyle }) : doc.buildings,
        walls: patch.wallStyle === undefined ? doc.walls : doc.walls.map(wall =>
          wall.roomIds.length === 1 && wall.roomIds[0] === roomId ? { ...wall, style: wallStyle } : wall),
      }
      const chimneyToggle = room.frontage && patch.roof?.hasChimney !== undefined
        && patch.roof.hasChimney !== room.frontage.roof.hasChimney
      const override = attachment ?? (chimneyToggle
        ? { id: 'auto:chimney', kind: 'chimney' as const, ...(roof.hasChimney && { deleted: false }) } : undefined)
      return override ? applyUpsertBuildingAttachmentOverride(next, building.id, override, roomId) : next
    })
  }

  updateBuildingRoof(buildingId: Id, patch: Partial<RoofSpecV2>, assets?: readonly EmbeddedAssetV2[]): boolean {
    return this.change({ patch, assets }, doc => {
      const index = doc.buildings.findIndex(building => building.id === buildingId)
      const before = doc.buildings[index]
      if (!before) return this.fail('找不到指定的建筑')
      if (isBuildingLocked(doc, before)) return this.fail('建筑所属图层已锁定，无法修改')
      const merged = mergeAssets(doc.assets, assets)
      if ('error' in merged) return this.fail(merged.error)
      const roof = deleteNullFields(roofSchema.parse({ ...before.roof, ...patch }) as RoofSpecV2, ['surfaceAssetRef'])
      const profile = before.profile?.attachments?.chimney !== undefined && patch.hasChimney !== undefined
        ? { ...before.profile, attachments: { ...before.profile.attachments, chimney: patch.hasChimney } }
        : before.profile
      // A hand-drawn extension uses the building roof. Its controls leave adjacent units intact.
      const owned = doc.rooms.filter(room => room.buildingId === buildingId)
      const rooms = owned.length && owned.every(room => room.frontage) ? doc.rooms.map(room => room.buildingId === buildingId && room.frontage
        ? { ...room, frontage: { ...room.frontage, roof: deleteNullFields({ ...room.frontage.roof, ...patch } as RoofSpecV2, ['surfaceAssetRef']) } }
        : room) : doc.rooms
      return { ...doc, assets: merged.assets, rooms, buildings: doc.buildings.with(index, { ...before, roof, ...(profile && { profile }) }) }
    })
  }

  updateBuildingFacade(buildingId: Id, patch: Partial<NonNullable<BuildingV2['facade']>>): boolean {
    return this.change(patch, doc => {
      const index = doc.buildings.findIndex(building => building.id === buildingId)
      const before = doc.buildings[index]
      if (!before?.facade || isBuildingLocked(doc, before)) return null
      const facade = { ...before.facade, ...patch }
      return { ...doc, buildings: doc.buildings.with(index, { ...before, facade }) }
    })
  }

  updateBuildingWallStyle(buildingId: Id, wallStyle: WallStyleKind): boolean {
    return this.change(wallStyle, doc => {
      const index = doc.buildings.findIndex(building => building.id === buildingId)
      if (index < 0) return null
      const building = doc.buildings[index]
      if (isBuildingLocked(doc, building)) return null
      const roomIds = new Set(building.roomIds)
      for (const room of doc.rooms) if (room.buildingId === buildingId) roomIds.add(room.id)
      const individual = new Set(doc.rooms.filter(room => room.frontage && roomIds.has(room.id)).map(room => room.id))
      const mixed = individual.size > 0 && individual.size < roomIds.size
      return {
        ...doc, buildings: doc.buildings.with(index, { ...building, wallStyle }),
        rooms: mixed ? doc.rooms : doc.rooms.map(room => room.frontage && roomIds.has(room.id)
          ? { ...room, frontage: { ...room.frontage, wallStyle } } : room),
        walls: doc.walls.map(wall => {
          if (mixed && wall.roomIds.some(id => individual.has(id))) return wall
          return wall.floorId === building.floorId && (wall.buildingId === buildingId || wall.roomIds.some(id => roomIds.has(id)))
            ? { ...wall, style: wallStyle } : wall
        }),
      }
    })
  }

  addRoundTower(input: AddRoundTowerInput): { roomId: Id; buildingId: Id } | null {
    return this.edit(input, doc => {
      if (!canAssignLayer(doc, input.layerId)) return this.fail('目标图层不存在或已锁定')
      const next = applyAddRoundTower(doc, input, this.reservedIds)
      if (!next) return this.fail('圆塔参数无效，请检查圆心、半径与分段数')
      return {
        doc: this.encloseRoomPoints(next.doc, next.roomId),
        result: { roomId: next.roomId, buildingId: next.buildingId },
      }
    })
  }

  resizeRoundTower(roomId: Id, patch: ResizeRoundTowerPatch): boolean {
    return this.change({ roomId, patch }, doc => {
      const room = doc.rooms.find(r => r.id === roomId)
      if (!room || isLayerLocked(doc, room.layerId)) return this.fail('圆塔不存在或所在图层已锁定')
      const next = applyResizeRoundTower(doc, roomId, patch, this.reservedIds)
      if (!next) return this.fail('无法调整圆塔尺寸或位置')
      return this.encloseChangedRooms(doc, next)
    })
  }

  flipRooms(roomIds: readonly Id[], axis: 'x' | 'y'): boolean {
    return this.change({ roomIds, axis }, doc => {
      const targetSet = new Set(roomIds)
      if (doc.rooms.some(r => targetSet.has(r.id) && isLayerLocked(doc, r.layerId))) {
        return this.fail('目标房间所在图层已锁定，无法翻转')
      }
      const next = applyFlipRooms(doc, roomIds, axis, this.reservedIds)
      if (!next) return this.fail('无法翻转所选房间')
      return this.encloseChangedRooms(doc, next)
    })
  }

  rotateRooms(roomIds: readonly Id[], deltaDeg: number, pivotMm?: PointMm): boolean {
    return this.change({ roomIds, deltaDeg, pivotMm }, doc => {
      const targetSet = new Set(roomIds)
      if (doc.rooms.some(r => targetSet.has(r.id) && isLayerLocked(doc, r.layerId))) {
        return this.fail('目标房间所在图层已锁定，无法旋转')
      }
      const next = applyRotateRooms(doc, roomIds, deltaDeg, pivotMm, this.reservedIds)
      if (!next) return this.fail('无法旋转所选房间')
      return this.encloseChangedRooms(doc, next)
    })
  }

  scaleRooms(roomIds: readonly Id[], factor: number, pivotMm?: PointMm): boolean {
    const floorId = this.getSnapshot().rooms.find(room => room.id === roomIds[0])?.floorId
    return floorId !== undefined && this.transformPlanSelection(floorId, { roomIds }, { kind: 'scale', factor, pivotMm })
  }

  transformPlanSelection(floorId: Id, selection: PlanSelection, transform: PlanSelectionTransform): boolean {
    return this.change({ floorId, selection, transform }, doc => {
      const propIds = new Set(selection.propIds), lightIds = new Set(selection.lightIds), noteIds = new Set(selection.noteIds)
      const roomIds = new Set(selection.roomIds)
      const locked = (items: readonly { id: Id; layerId?: Id }[], ids: ReadonlySet<Id>) =>
        items.some(item => ids.has(item.id) && isLayerLocked(doc, item.layerId))
      if (locked(doc.rooms, roomIds) || locked(doc.props, propIds) || locked(doc.lights, lightIds) || locked(doc.notes, noteIds)) {
        return this.fail('所选对象所在图层已锁定')
      }
      const transformed = applyTransformPlanSelection(doc, floorId, selection, transform, this.reservedIds)
      if (!transformed) return this.fail('选区变换与建筑、门窗或楼梯冲突')
      if (transformed === doc) return doc
      const previousRooms = doc.rooms.filter(room => room.floorId === floorId)
      const rooms = transformed.rooms.filter(room => room.floorId === floorId)
      const previousPolygons = new Map(previousRooms.map(room => [room.id, room.polygonMm]))
      const movingRooms = new Map(rooms.filter(room => room.polygonMm !== previousPolygons.get(room.id)).map(room => [room.id, room]))
      let blocked = false
      const attach = <T extends PropV2 | LightV2>(entities: T[], original: readonly T[], ids: ReadonlySet<Id>) => {
        if (!ids.size) return entities
        const map = new Map(original.filter(entity => ids.has(entity.id)).map(entity => [entity.id, entity]))
        return entities.map(item => {
          const prior = map.get(item.id)
          if (!prior) return item
          const owner = prior.roomId && movingRooms.get(prior.roomId)
          if (owner && pointInPolygonMm(item.positionMm, owner.polygonMm)) return item
          const offset = { x: item.positionMm.x - prior.positionMm.x, y: item.positionMm.y - prior.positionMm.y }
          if (!offset.x && !offset.y) return item
          const moved = translateEntity(transformed, prior, offset, rooms, previousRooms)
          if (!moved) { blocked = true; return item }
          return withEntityLayer({ ...item, roomId: moved.roomId, visibility: moved.visibility === 'gm' ? 'gm' : item.visibility }, moved.layerId ?? null)
        })
      }
      const props = attach(transformed.props, doc.props, propIds)
      const lights = attach(transformed.lights, doc.lights, lightIds)
      if (blocked) return this.fail('选区变换会移入已锁定的建筑图层')
      const expanded = this.encloseChangedRooms(doc, { ...transformed, props, lights })
      return this.encloseFloorPoints(expanded, floorId, [
        ...props.filter(prop => propIds.has(prop.id)).map(prop => prop.positionMm),
        ...lights.filter(light => lightIds.has(light.id)).map(light => light.positionMm),
        ...transformed.notes.filter(note => noteIds.has(note.id)).map(note => note.positionMm),
      ])
    })
  }

  ensureRoomBuilding(roomId: Id): Id | null {
    const doc = this.getSnapshot()
    const room = doc.rooms.find(item => item.id === roomId)
    const known = room && doc.buildings.find(item => item.floorId === room.floorId && item.id === room.buildingId && item.roomIds.includes(roomId))
    if (known) return known.id
    return this.edit(roomId, current => {
      if (!room || isLayerLocked(current, room.layerId)) return this.fail('房间不存在或所在图层已锁定')
      const attached = attachRoomBuilding(current, room, this.reservedIds)
      return { doc: attached.doc, result: attached.buildingId }
    })
  }

  updateRoomBuildingProfile(roomId: Id, patch: Partial<BuildingProfileV2>): Id | null {
    return this.edit({ roomId, patch }, doc => {
      const room = doc.rooms.find(item => item.id === roomId)
      if (!room || isLayerLocked(doc, room.layerId)) return this.fail('房间不存在或所在图层已锁定')
      const attached = attachRoomBuilding(doc, room, this.reservedIds)
      const building = attached.doc.buildings.find(item => item.id === attached.buildingId)!
      if (isBuildingLocked(attached.doc, building)) return this.fail('建筑所属图层已锁定')
      const next = applyUpdateBuildingProfile(attached.doc, building.id, patch)
      return next && { doc: next, result: building.id }
    })
  }

  stretchRoomEdge(
    roomId: Id,
    edgeIndex: number,
    deltaNormalMm: number,
    options?: StretchRoomEdgeOptions,
  ): { movedPropIds: Id[] } | null {
    return this.edit({ roomId, edgeIndex, deltaNormalMm, options }, doc => {
      const room = doc.rooms.find(r => r.id === roomId)
      if (!room) return this.fail('找不到指定的房间')
      if (isLayerLocked(doc, room.layerId)) return this.fail('目标图层已锁定，无法修改')
      const res = applyStretchRoomEdge(doc, roomId, edgeIndex, deltaNormalMm, options, this.reservedIds)
      if ('error' in res) return this.fail(res.error)
      return { doc: this.encloseRoomPoints(res.doc, roomId), result: { movedPropIds: res.movedPropIds } }
    })
  }

  updateBuildingProfile(buildingId: Id, patch: Partial<BuildingProfileV2>): boolean {
    return this.change({ buildingId, patch }, doc => {
      const building = doc.buildings.find(b => b.id === buildingId)
      if (!building || isBuildingLocked(doc, building)) return this.fail('建筑不存在或所属图层已锁定')
      return applyUpdateBuildingProfile(doc, buildingId, patch)
    })
  }

  setBuildingFaceOverride(buildingId: Id, edgeIndex: number, patch: BuildingFaceOverrideV2 | null, roomId?: Id): boolean {
    return this.change({ buildingId, edgeIndex, patch, roomId }, doc => {
      const building = doc.buildings.find(b => b.id === buildingId)
      if (!building || isLayerLocked(doc, doc.rooms.find(room => room.id === (roomId ?? building.roomIds[0]))?.layerId)) return this.fail('建筑不存在或所属图层已锁定')
      return applySetBuildingFaceOverride(doc, buildingId, edgeIndex, patch, roomId)
    })
  }

  upsertBuildingAttachmentOverride(buildingId: Id, override: BuildingAttachmentOverrideV2, roomId?: Id): boolean {
    return this.change({ buildingId, override, roomId }, doc => {
      const building = doc.buildings.find(b => b.id === buildingId)
      if (!building || isLayerLocked(doc, doc.rooms.find(room => room.id === (roomId ?? building.roomIds[0]))?.layerId)) return this.fail('建筑不存在或所属图层已锁定')
      return applyUpsertBuildingAttachmentOverride(doc, buildingId, override, roomId)
    })
  }

  deleteBuildingAttachmentOverride(buildingId: Id, overrideId: Id, roomId?: Id): boolean {
    return this.change({ buildingId, overrideId, roomId }, doc => {
      const building = doc.buildings.find(b => b.id === buildingId)
      if (!building || isLayerLocked(doc, doc.rooms.find(room => room.id === (roomId ?? building.roomIds[0]))?.layerId)) return this.fail('建筑不存在或所属图层已锁定')
      return applyDeleteBuildingAttachmentOverride(doc, buildingId, overrideId, roomId)
    })
  }

  setBuildingStoreys(buildingId: Id, storeys: BuildingStoreys): boolean {
    return this.change({ buildingId, storeys }, doc => {
      const building = doc.buildings.find(b => b.id === buildingId)
      if (!building || isBuildingLocked(doc, building)) return this.fail('建筑不存在或所属图层已锁定')
      return applySetBuildingStoreys(doc, buildingId, storeys)
    })
  }

  promoteStoreyToInteriorFloor(
    roomId: Id,
    storeyNumber: number,
  ): { floorId: Id; roomId: Id; stairPathId?: Id } | null {
    return this.edit({ roomId, storeyNumber }, doc => {
      const room = doc.rooms.find(r => r.id === roomId)
      if (!room || isLayerLocked(doc, room.layerId)) return this.fail('房间不存在或所在图层已锁定')
      const attached = attachRoomBuilding(doc, room, this.reservedIds)
      const res = applyPromoteStoreyToInteriorFloor(attached.doc, roomId, storeyNumber, this.reservedIds)
      if (!res) return this.fail('无法将该楼层升级为可编辑室内楼层')
      return {
        doc: res.doc,
        result: {
          floorId: res.floorId,
          roomId: res.roomId,
          ...(res.stairPathId !== undefined && { stairPathId: res.stairPathId }),
        },
      }
    })
  }

  private moveFloorShape(key: 'terrainAreas' | 'paths' | 'privacyMasks', id: Id, deltaMm: PointMm): boolean {
    return this.change(deltaMm, doc => {
      const offset = roundPointMm(deltaMm)
      if (!offset.x && !offset.y) return null
      const shapes: (TerrainAreaV2 | PathV2 | PrivacyMaskV2)[] = doc[key]
      const index = shapes.findIndex(shape => shape.id === id)
      const district = key === 'terrainAreas' && doc.districts?.find(d => d.areaId === id)
      if (index < 0) {
        if (!district || district.domain?.kind !== 'outline' || isLayerLocked(doc, district.domain.layerId)) return null
        const next = this.refreshSeparatedSeams(translateDistrict(doc, district, offset))
        const polygon = district.domain.polygonMm.map(point => translatePointMm(point, offset))
        return this.encloseFloorPoints(next, district.floorId, polygon)
      }
      const shape = shapes[index]
      if ('layerId' in shape && isLayerLocked(doc, shape.layerId)) return null
      const move = (point: PointMm) => translatePointMm(point, offset)
      const moved = 'centerlineMm' in shape ? { ...shape, centerlineMm: shape.centerlineMm.map(move) }
        : 'kind' in shape ? translateTerrainArea(shape, offset) : { ...shape, polygonMm: shape.polygonMm.map(move) }
      const shifted = { ...doc, [key]: shapes.with(index, moved) }
      if ('centerlineMm' in moved && moved.kind === 'bridge') {
        const ids = bridgeRailIds(doc.paths, doc.props, id)
        if (ids.size) {
          const points = [...moved.centerlineMm]
          if (doc.props.some(p => ids.has(p.id) && isLayerLocked(doc, p.layerId))) return null
          shifted.props = doc.props.map(p => {
            if (!ids.has(p.id)) return p
            const positionMm = move(p.positionMm)
            points.push(positionMm)
            return { ...p, positionMm }
          })
          return this.encloseFloorPoints(shifted, moved.floorId, points)
        }
      }
      const next = district ? this.refreshSeparatedSeams(translateDistrict(shifted, district, offset)) : shifted
      return key === 'privacyMasks' ? next
        : this.encloseFloorPoints(next, moved.floorId, 'centerlineMm' in moved ? moved.centerlineMm : moved.polygonMm)
    })
  }

  addTerrainArea(input: NewEntity<TerrainAreaV2>, site?: Id | null): Id | null {
    return this.addOnFloor('terrainAreas', 'terrain', withGroundSupport(this.getSnapshot(), input, site), area => area.polygonMm, site)
  }

  /** A shoreline can split into multiple water polygons around islands. Undo them together. */
  addWaterAreas(areas: readonly Omit<TerrainAreaV2, 'id'>[]): boolean {
    return this.change(areas, doc => {
      if (!areas.length || areas.some(a => a.kind !== 'water' || !canAssignLayer(doc, a.layerId)
        || !doc.floors.some(f => f.id === a.floorId))) return null
      const allocate = createWorldIdAllocator(doc, this.reservedIds)
      const additions = areas.map(area => ({ ...area, id: allocate('terrain') }))
      return { ...doc, terrainAreas: [...doc.terrainAreas, ...additions] }
    })
  }

  excavateWaterBed(id: Id, surfaceElevationMm: number, depthMm: number, heightfield?: TerrainHeightfieldV2): boolean {
    return this.change({ id, surfaceElevationMm, depthMm, heightfield }, doc => {
      const index = doc.terrainAreas.findIndex(area => area.id === id && area.kind === 'water')
      const area = doc.terrainAreas[index]
      if (!area || area.visibility !== 'public' || isLayerLocked(doc, area.layerId) || isLayerHidden(doc.layers, area.layerId)) return null
      if (heightfield && !matchesConstructionSite(area, null, doc.excavations)) {
        return this.fail('洞内水域不能改变山体地表，请调整洞底或水位。')
      }
      const fluid: FluidSettingsV2 = area.fluid ?? { liquid: 'water', mode: 'still', bank: 'auto' }
      const elevationMm = Math.min(area.elevationMm, surfaceElevationMm - depthMm)
      const next = { ...area, elevationMm, fluid: { ...fluid, surfaceElevationMm, depthMm } }
      const floors = heightfield !== undefined ? doc.floors.map(f => f.id === area.floorId ? withFloorHeightfield(f, heightfield) : f) : doc.floors
      return { ...doc, floors, terrainAreas: doc.terrainAreas.with(index, next) }
    })
  }

  updateTerrainArea(id: Id, patch: TerrainAreaPatch, assets?: readonly EmbeddedAssetV2[]): boolean {
    const { packId, textureAssetId, surfaceAssetRef, ...fields } = patch
    const normalized: Partial<Omit<TerrainAreaV2, 'id' | 'floorId'>> = {
      ...fields,
      ...(Object.hasOwn(patch, 'packId') && { packId: packId ?? undefined }),
      ...(Object.hasOwn(patch, 'textureAssetId') && { textureAssetId: textureAssetId ?? undefined }),
      ...(Object.hasOwn(patch, 'surfaceAssetRef') && { surfaceAssetRef: surfaceAssetRef ?? undefined }),
    }
    return this.change({ patch, assets }, doc => {
      const index = doc.terrainAreas.findIndex(area => area.id === id)
      if (index < 0) return this.fail('找不到指定的地形区域')
      const before = doc.terrainAreas[index]
      if (changesSpace(before, patch)) return this.fail(SPACE_TRANSFER_REQUIRED)
      if (isLayerLocked(doc, before.layerId)) return this.fail('目标图层已锁定，无法修改')
      if (!canAssignLayer(doc, normalized.layerId)) return this.fail('目标图层不存在或已锁定')
      const merged = mergeAssets(doc.assets, assets)
      if ('error' in merged) return this.fail(merged.error)
      const proposed = { ...before, ...normalized, id: before.id, floorId: before.floorId }
      const original = before.fluid
      let { fluid, polygonMm } = proposed
      const editedPolygon = !sameJsonValue(polygonMm, before.polygonMm)
      if (fluid && !sameJsonValue(fluid, original)) {
        fluid = fluidSettingsSchema.parse(fluid)
        const centerlineChanged = !sameJsonValue(fluid.centerlineMm, original?.centerlineMm)
        if (fluid.footprint === 'stroke' && !editedPolygon && (original?.footprint !== 'stroke' || centerlineChanged
          || fluid.widthMm !== original.widthMm || !sameJsonValue(fluid.widthPoints, original.widthPoints))) {
          const footprint = buildFluidFootprintMm(fluid)
          if ('reason' in footprint) return this.fail('水域笔刷轮廓无效')
          polygonMm = footprint.polygonMm
        }
      } else if (editedPolygon && fluid?.footprint === 'stroke') {
        fluid = { ...fluid, footprint: undefined, widthPoints: undefined }
      }
      let next = deleteNullFields({ ...proposed, fluid, polygonMm } as TerrainAreaV2, ['textureAssetId', 'surfaceAssetRef'])
      if (Object.hasOwn(patch, 'textureAssetId') && patch.textureAssetId === null) delete next.textureAssetId
      if (Object.hasOwn(patch, 'surfaceAssetRef') && patch.surfaceAssetRef === null) delete next.surfaceAssetRef
      if (patch.packId === null) next = withEntityPackId(next, null)
      const changed = { ...doc, terrainAreas: doc.terrainAreas.with(index, next), assets: merged.assets }
      if (!this.expandFloorBounds) return changed
      return !sameJsonValue(before.polygonMm, next.polygonMm)
        ? this.encloseFloorPoints(changed, next.floorId, next.polygonMm) : changed
    })
  }

  setTerrainFluid(id: Id, fluid: FluidSettingsV2 | undefined): boolean {
    if (this.getSnapshot().terrainAreas.find(area => area.id === id)?.kind !== 'water') return false
    return this.updateTerrainArea(id, { fluid })
  }

  moveTerrainArea(id: Id, deltaMm: PointMm): boolean {
    return this.moveFloorShape('terrainAreas', id, deltaMm)
  }

  moveTerrainAreaToFloor(id: Id, floorId: Id): boolean {
    return this.change({ id, floorId }, doc => {
      const index = doc.terrainAreas.findIndex(area => area.id === id)
      const area = doc.terrainAreas[index], target = doc.floors.find(floor => floor.id === floorId)
      if (!area || !target || area.floorId === floorId || isLayerLocked(doc, area.layerId)) return null
      const source = doc.floors.find(floor => floor.id === area.floorId)
      if (!source) return null
      const moved = translateTerrainArea(area, { x: 0, y: 0 }, floorId, target.elevationMm - source.elevationMm)
      delete moved.bakedWaterGroup
      return this.encloseFloorPoints({ ...doc, terrainAreas: doc.terrainAreas.with(index, moved) }, floorId, moved.polygonMm)
    })
  }

  duplicateTerrainArea(id: Id, options: { floorId?: Id; offsetMm?: PointMm } = {}): Id | null {
    return this.edit(options, doc => {
      const area = doc.terrainAreas.find(area => area.id === id)
      if (!area || isLayerLocked(doc, area.layerId)) return null
      const source = doc.floors.find(floor => floor.id === area.floorId)
      const target = options.floorId === undefined ? source : doc.floors.find(floor => floor.id === options.floorId)
      if (!source || !target) return null
      const offset = roundPointMm(options.offsetMm ?? (source === target ? { x: 500, y: 500 } : { x: 0, y: 0 }))
      const nextId = this.entityId(doc, 'terrain')!
      const duplicate = { ...translateTerrainArea(area, offset, target.id, target.elevationMm - source.elevationMm), id: nextId }
      delete duplicate.bakedWaterGroup
      return { doc: this.encloseFloorPoints({ ...doc, terrainAreas: [...doc.terrainAreas, duplicate] }, target.id, duplicate.polygonMm), result: nextId }
    })
  }

  deleteTerrainArea(id: Id): boolean {
    if (!this.supportEditPolicy) return this.deleteEntity('terrainAreas', id)
    return this.change(id, doc => {
      const area = doc.terrainAreas.find(item => item.id === id)
      if (!area || isLayerLocked(doc, area.layerId)) return null
      const release = <T extends PropV2 | LightV2>(item: T): T => {
        if (item.spaceId !== id) return item
        const next = { ...item }
        delete next.spaceId
        if (area.visibility === 'gm') next.visibility = 'gm'
        return next
      }
      return { ...doc, terrainAreas: doc.terrainAreas.filter(item => item.id !== id),
        props: doc.props.map(release), lights: doc.lights.map(release) }
    })
  }

  addPath(input: NewEntity<PathV2>, site?: Id | null): Id | null {
    return this.addOnFloor('paths', 'path', input, path => path.centerlineMm, site)
  }

  addGradedRoad(input: NewEntity<PathV2>, heightfield: TerrainHeightfieldV2, site?: Id | null): Id | null {
    const space = input.spaceId ?? site
    if (site || this.getSnapshot().excavations?.some(c => c.floorId === input.floorId &&
      (space === undefined ? footprintInside(input.centerlineMm, c.polygonMm, false) : c.id === space))) {
      // The road belongs on the tunnel floor. Never grade the rock above it.
      return input.kind === 'road' ? this.addPath(input, site) : null
    }
    return this.edit({ input, heightfield }, doc => {
      if (!heightfield || input.kind !== 'road' || input.visibility !== 'public' || !canAssignLayer(doc, input.layerId)
        || isLayerHidden(doc.layers, input.layerId) || !doc.floors.some(f => f.id === input.floorId)) return null
      const id = this.entityId(doc, 'path', input.id)
      if (!id) return null
      const floors = doc.floors.map(f => f.id === input.floorId ? withFloorHeightfield(f, heightfield) : f)
      const next = { ...doc, floors, paths: [...doc.paths, { ...input, id }] }
      return { doc: this.encloseFloorPoints(next, input.floorId, input.centerlineMm), result: id, sites: constructionSites(site, id) }
    })
  }

  updatePath(id: Id, patch: PathPatch, assets?: readonly EmbeddedAssetV2[]): boolean {
    const { packId, surfaceAssetRef, ...fields } = patch
    const normalized: Partial<Omit<PathV2, 'id' | 'floorId'>> = {
      ...fields,
      ...(Object.hasOwn(patch, 'packId') && { packId: packId ?? undefined }),
      ...(Object.hasOwn(patch, 'surfaceAssetRef') && { surfaceAssetRef: surfaceAssetRef ?? undefined }),
    }
    return this.change({ patch, assets }, doc => {
      const index = doc.paths.findIndex(path => path.id === id)
      if (index < 0) return this.fail('找不到指定的路径')
      const before = doc.paths[index]
      if (changesSpace(before, patch)) return this.fail(SPACE_TRANSFER_REQUIRED)
      if (isLayerLocked(doc, before.layerId)) return this.fail('目标图层已锁定，无法修改')
      if (!canAssignLayer(doc, normalized.layerId)) return this.fail('目标图层不存在或已锁定')
      const merged = mergeAssets(doc.assets, assets)
      if ('error' in merged) return this.fail(merged.error)
      let next = deleteNullFields({ ...before, ...normalized, id: before.id, floorId: before.floorId } as PathV2, ['surfaceAssetRef'])
      if (next.kind !== 'bridge') delete next.bridgeProfile
      if (Object.hasOwn(patch, 'surfaceAssetRef') && patch.surfaceAssetRef === null) delete next.surfaceAssetRef
      if (patch.packId === null) next = withEntityPackId(next, null)
      const changed = { ...doc, paths: doc.paths.with(index, next), assets: merged.assets }
      if (!this.expandFloorBounds) return changed
      return !sameJsonValue(before.centerlineMm, next.centerlineMm)
        ? this.encloseFloorPoints(changed, next.floorId, next.centerlineMm) : changed
    })
  }

  reversePathDirection(id: Id): boolean {
    return this.change(id, doc => {
      const index = doc.paths.findIndex(path => path.id === id)
      if (index < 0) return this.fail('找不到指定的路径')
      const path = doc.paths[index]
      if (isLayerLocked(doc, path.layerId)) return this.fail('目标图层已锁定，无法修改')
      const centerlineMm = path.centerlineMm.slice().reverse()
      const next: PathV2 = { ...path, centerlineMm }
      if (path.fromElevationMm !== undefined || path.toElevationMm !== undefined
        || path.kind === 'stairs' || path.kind === 'ramp') {
        const from = path.fromElevationMm ?? path.elevationMm
        const to = path.toElevationMm ?? path.elevationMm + 1200
        next.fromElevationMm = to
        next.toElevationMm = from
      }
      return { ...doc, paths: doc.paths.with(index, next) }
    })
  }

  movePath(id: Id, deltaMm: PointMm): boolean {
    return this.moveFloorShape('paths', id, deltaMm)
  }

  deletePath(id: Id): boolean {
    return this.deleteEntity('paths', id)
  }

  addProp(input: NewEntity<PropV2>, asset?: EmbeddedAssetV2, site?: Id | null): Id | null {
    return this.edit({ input, asset }, doc => {
      if (!doc.floors.some(floor => floor.id === input.floorId) || !roomExistsOnFloor(doc, input.roomId, input.floorId)) return null
      if (!canAssignLayer(doc, input.layerId)) return null
      let assets = doc.assets
      let prop = input
      if (asset) {
        const { id, mimeType, dataUrl, pixelWidth, pixelHeight } = asset
        const embedded = { id, mimeType, dataUrl, pixelWidth, pixelHeight }
        if (Object.hasOwn(assets, id) && !sameJsonValue(assets[id], embedded)) return null
        assets = { ...assets, [id]: embedded }
        if (mimeType === 'model/gltf-binary') {
          prop = { ...input, modelAssetId: input.modelAssetId ?? id }
        } else if (input.sideTextureAssetId !== id) {
          prop = { ...input, textureAssetId: input.textureAssetId ?? id }
        }
      }
      const id = this.entityId({ ...doc, assets }, 'prop', input.id)
      return id ? { doc: { ...doc, props: [...doc.props, { ...prop, id }], assets }, result: id, sites: constructionSites(site, id) } : null
    })
  }

  placeMapToken(input: MapTokenPlacementV2 & {
    floorId: Id; positionMm: PointMm; layerId?: Id; elevationMm?: number; spaceId?: Id; supportElevationMm?: number; rotationDeg?: number; visibility?: Visibility
    airborne?: true
  }, site?: Id | null): Id | null {
    return this.edit(input, doc => {
      const floor = doc.floors.find(floor => floor.id === input.floorId)
      if (!floor || !canAssignLayer(doc, input.layerId)) return null
      const appearance = mapTokenAppearanceSchema.parse(input.appearance)
      const footprint = tokenFootprintSchema.parse(input.footprint)
      const token = { appearance, footprint }
      const supplied = new Map(input.assets.map(asset => [asset.id, asset]))
      const assets = { ...doc.assets }
      for (const id of getMapTokenAssetIds(token)) {
        const incoming = supplied.get(id)
        const existing = Object.hasOwn(assets, id) ? assets[id] : undefined
        if (existing && incoming && !sameJsonValue(existing, incoming)) return null
        const asset = existing ?? incoming
        if (!asset?.dataUrl?.startsWith(`data:${asset.mimeType};base64,`)) return null
        assets[id] = asset
      }
      if (appearance.poses.some(pose => assets[pose.modelAssetId].mimeType !== 'model/gltf-binary'
        || assets[pose.textureAssetId].mimeType !== 'image/png')) return null

      const pose = appearance.poses.find(pose => pose.id === appearance.poseId)!
      const positionMm = roundPointMm(input.positionMm)
      const room = input.supportElevationMm === undefined ? doc.rooms.findLast(room => room.floorId === floor.id && matchesConstructionSite(room, site, doc.excavations)
        && pointInPolygonMm(positionMm, room.polygonMm)) : undefined
      const id = this.entityId({ ...doc, assets }, 'prop')!
      const prop: PropV2 = {
        id, floorId: floor.id, name: input.name, category: 'generic', layer: 'object', volumeKind: 'flat',
        positionMm, elevationMm: input.elevationMm ?? floor.elevationMm, rotationDeg: input.rotationDeg ?? 0,
        ...(input.airborne !== undefined && { airborne: input.airborne }),
        ...(input.spaceId && { spaceId: input.spaceId }),
        ...(input.supportElevationMm !== undefined && { supportElevationMm: input.supportElevationMm }),
        ...(input.layerId !== undefined && { layerId: input.layerId }), ...(room && { roomId: room.id }),
        visibility: room?.visibility === 'gm' ? 'gm' : (input.visibility ?? 'public'),
        sizeMm: pose.sizeMm, modelAssetId: pose.modelAssetId, textureAssetId: pose.textureAssetId, token,
      }
      return { doc: { ...doc, props: [...doc.props, prop], assets }, result: id, sites: constructionSites(site, id) }
    })
  }

  setMapTokenPose(propId: Id, poseId: Id): boolean {
    return this.change(poseId, doc => {
      const index = doc.props.findIndex(prop => prop.id === propId)
      const previous = doc.props[index]
      const token = previous?.token
      const appearance = token?.appearance
      if (!token || !appearance || appearance.poseId === poseId || isLayerLocked(doc, previous.layerId)) return null
      const pose = appearance.poses.find(pose => pose.id === poseId)
      if (!pose || doc.assets[pose.modelAssetId]?.mimeType !== 'model/gltf-binary'
        || doc.assets[pose.textureAssetId]?.mimeType !== 'image/png') return null
      const prop: PropV2 = { ...previous, sizeMm: pose.sizeMm, modelAssetId: pose.modelAssetId, textureAssetId: pose.textureAssetId,
        token: { ...token, appearance: { ...appearance, poseId } } }
      return { ...doc, props: doc.props.with(index, prop) }
    })
  }

  setMapTokenFootprint(propId: Id, footprint: TokenFootprintV2): boolean {
    return this.change(footprint, doc => {
      const index = doc.props.findIndex(prop => prop.id === propId)
      const previous = doc.props[index]
      if (!previous?.token || isLayerLocked(doc, previous.layerId)) return null
      const token = { ...previous.token, footprint: tokenFootprintSchema.parse(footprint) }
      return { ...doc, props: doc.props.with(index, { ...previous, token }) }
    })
  }

  addPropsBatch(inputs: readonly NewEntity<PropV2>[], options?: { requireAll?: boolean; site?: Id | null }): Id[] {
    return this.edit(inputs, doc => {
      const floors = new Map(doc.floors.map(floor => [floor.id, floor]))
      const rooms = new Map(doc.rooms.filter(r => r.purpose !== 'district-exterior').map(room => [room.id, room.floorId]))
      const reserved = new Set(this.reservedIds)
      const accepted: { prop: PropV2; requestedId?: Id }[] = []
      for (const input of inputs) {
        const requestedId = input?.id
        if (requestedId !== undefined && reserved.has(requestedId)) continue
        const parsed = propSchema.safeParse({ ...input, id: requestedId === undefined ? 'prop' : requestedId })
        if (!parsed.success) continue
        const prop = parsed.data
        const bounds = floors.get(prop.floorId)?.boundsMm
        if (!bounds || !canAssignLayer(doc, prop.layerId) || (prop.roomId !== undefined && rooms.get(prop.roomId) !== prop.floorId)) continue
        const { x, y } = prop.positionMm
        if (x < bounds.x || x > bounds.x + bounds.width || y < bounds.y || y > bounds.y + bounds.height) continue
        if (requestedId !== undefined) reserved.add(requestedId)
        accepted.push({ prop: { ...prop, positionMm: roundPointMm(prop.positionMm) }, requestedId })
      }
      if (!accepted.length || (options?.requireAll && accepted.length !== inputs.length)) return null
      // Allocate after validating explicit IDs so a generated ID cannot displace a later valid item.
      const allocate = createWorldIdAllocator(doc, reserved)
      const props = accepted.map(({ prop, requestedId }) => ({ ...prop, id: requestedId ?? allocate('prop') }))
      const ids = props.map(prop => prop.id)
      return { doc: { ...doc, props: [...doc.props, ...props] }, result: ids, sites: constructionSites(options?.site, ids) }
    }) ?? []
  }

  updateProp(propId: Id, patch: PropPatch, assets?: readonly EmbeddedAssetV2[]): boolean {
    this.lastError = null
    const doc = this.getSnapshot()
    const index = doc.props.findIndex(prop => prop.id === propId)
    if (index < 0) return this.failFalse('找不到指定的道具')
    const before = doc.props[index]
    if (changesSpace(before, patch)) return this.failFalse(SPACE_TRANSFER_REQUIRED)
    if (isLayerLocked(doc, before.layerId)) return this.failFalse('目标图层已锁定，无法修改')
    try {
      assertSafeJsonKeys(patch)
      if (assets?.length) assertSafeJsonKeys(assets)
    } catch (error) {
      this.lastError = formatStoreError(error)
      throw error
    }
    if (!canAssignLayer(doc, patch.layerId)) return this.failFalse('目标图层不存在或已锁定')
    const merged = mergeAssets(doc.assets, assets)
    if ('error' in merged) return this.failFalse(merged.error)
    const proposed = { ...before, ...patch, id: before.id, floorId: before.floorId, token: before.token }
    const releasing = before.pinnedGrowth ? patch.autoVegetation === true : patch.autoMount === true
    if (releasing || 'moduleKind' in patch && patch.moduleKind !== before.moduleKind ||
      patch.category && patch.category !== before.category) {
      const free = (before.pinnedMount || before.pinnedGrowth) && before.mountSource
      if (free && releasing) {
        proposed.positionMm = patch.positionMm ?? { x: before.positionMm.x + free.offsetMm.x, y: before.positionMm.y + free.offsetMm.y }
        proposed.elevationMm = patch.elevationMm ?? before.elevationMm + free.elevationOffsetMm
        proposed.rotationDeg = patch.rotationDeg ?? before.rotationDeg + free.rotationOffsetDeg
        proposed.sizeMm = patch.sizeMm ?? free.sizeMm
        proposed.scale = patch.scale ?? free.scale
        proposed.mirrored = patch.mirrored ?? free.mirrored
        if (proposed.scale === undefined) delete proposed.scale
        if (proposed.mirrored === undefined) delete proposed.mirrored
      }
      delete proposed.pinnedMount
      delete proposed.pinnedGrowth
      delete proposed.mountSource
    }
    if (patch.nameOrigin === 'user' || (patch.name !== undefined && patch.name !== before.name && patch.nameOrigin === undefined)) {
      proposed.nameOrigin = 'custom'
    }
    // Recheck an inherited exemption after normalizing the edited prop. New claims must pass the schema as supplied.
    const recheckBackdrop = before.publicBackdrop && proposed.publicBackdrop === true
    if (recheckBackdrop) delete proposed.publicBackdrop
    let prop: PropV2
    try {
      prop = propSchema.parse(patch.packId === null ? withEntityPackId(proposed, null) : proposed)
    } catch (error) {
      this.lastError = formatStoreError(error)
      throw error
    }
      // Imported objects may already store explicit nulls. Normalizing them
      // during a drag turns a transform into a model edit and breaks batching.
      for (const key of ['packAssetId', 'modelVariant', 'tint', 'textureAssetId', 'sideTextureAssetId', 'modelAssetId'] as const) {
        if (patch[key] === null) delete prop[key]
      }
    // On an automatically lit lamp, absence means 'use the pack light'.
      if (prop.glow === null && (patch.glow === null || propModuleKind(before) === 'lamp') && propModuleKind(prop) !== 'lamp') delete prop.glow
    if (!before.token) delete prop.token
    if (recheckBackdrop && isTrustedPublicBackdropProp({ ...prop, publicBackdrop: true })) prop.publicBackdrop = true
    if (before.token?.appearance && (before.modelAssetId !== prop.modelAssetId || before.textureAssetId !== prop.textureAssetId)) {
      return this.failFalse('棋子外观模型与贴图不可单独替换')
    }
    const assetsChanged = merged.assets !== doc.assets
    if (!assetsChanged && sameJsonValue(prop, before)) return false
    const next = { ...doc, props: doc.props.with(index, prop), assets: merged.assets }
    return before.publicBackdrop === prop.publicBackdrop ? this.commit(next) : this.change(patch, () => next)
  }

  setPropSightlines(propId: Id, segmentsMm: [PointMm, PointMm][] | null): boolean {
    return this.change(segmentsMm, doc => {
      const index = doc.props.findIndex(prop => prop.id === propId)
      if (index < 0) return null
      const prop = { ...doc.props[index] }
      if (segmentsMm === null) delete prop.sightlineSegmentsMm
      else {
        prop.sightlineSegmentsMm = segmentsMm
        delete prop.publicBackdrop
      }
      return { ...doc, props: doc.props.with(index, prop) }
    })
  }

  duplicateProp(propId: Id, offsetMm: PointMm = { x: 300, y: 300 }): Id | null {
    return this.edit(offsetMm, doc => {
      const source = doc.props.find(prop => prop.id === propId)
      if (!source) return null
      const id = createWorldIdAllocator(doc, this.reservedIds)('prop')
      const positionMm = { x: source.positionMm.x + offsetMm.x, y: source.positionMm.y + offsetMm.y }
      const copy = { ...source, id, positionMm }
      delete copy.bakedJoinGroup
      return { doc: { ...doc, props: [...doc.props, copy] }, result: id }
    })
  }

  deleteProp(propId: Id): boolean {
    return this.deleteEntity('props', propId)
  }

  addLight(input: NewEntity<LightV2>, site?: Id | null): Id | null {
    return this.addOnFloor('lights', 'light', input, undefined, site)
  }

  updateLight(id: Id, patch: Partial<Omit<LightV2, 'id' | 'floorId'>>): boolean {
    return this.updateOnFloor('lights', id, patch)
  }

  setEntityAirborne(kind: SupportEntityKind, id: Id, airborne: boolean): boolean {
    return this.change({ kind, id, airborne }, doc => {
      const key = kind === 'prop' ? 'props' : 'lights'
      const entity = doc[key].find(item => item.id === id)
      if (!entity || isLayerLocked(doc, entity.layerId) || !!entity.airborne === airborne) return null
      if (!airborne && this.supportEditPolicy) {
        return { doc: { ...doc }, result: true, supportRequest: { kind, id, action: 'drop' } }
      }
      const apply = <T extends PropV2 | LightV2>(item: T): T => {
        if (item.id !== id) return item
        if (airborne) return { ...item, airborne: true }
        const { airborne: _airborne, ...grounded } = item
        return grounded as T
      }
      const next = key === 'props' ? { ...doc, props: doc.props.map(apply) } : { ...doc, lights: doc.lights.map(apply) }
      return { doc: next, result: true,
        ...(airborne && this.supportEditPolicy && { supportRequest: { kind, id, action: 'enable-airborne' } }) }
    })
  }

  dropEntityToSupport(kind: SupportEntityKind, id: Id): boolean {
    if (!this.supportEditPolicy) return false
    return this.change({ kind, id }, doc => {
      const entity = (kind === 'prop' ? doc.props : doc.lights).find(item => item.id === id)
      if (!entity || isLayerLocked(doc, entity.layerId)) return null
      return { doc: { ...doc }, result: true, supportRequest: { kind, id, action: 'drop' } }
    })
  }

  deleteLight(id: Id): boolean {
    return this.deleteEntity('lights', id)
  }

  addPrivacyMask(input: Omit<PrivacyMaskV2, 'id' | 'preservePublicRooms'> & { preservePublicRooms?: boolean }, site?: Id | null): Id | null {
    return this.edit(input, doc => {
      if (!doc.floors.some(floor => floor.id === input.floorId) || !canAssignLayer(doc, input.layerId)) return this.fail('楼层或图层无效')
      const id = createWorldIdAllocator(doc, this.reservedIds)('mask')
      const mask = { id, floorId: input.floorId, polygonMm: input.polygonMm, preservePublicRooms: input.preservePublicRooms ?? true,
        ...pickPatch(input, ['bottomElevationMm', 'topElevationMm', 'spaceId']),
        ...(input.layerId !== undefined && { layerId: input.layerId }) }
      return { doc: { ...doc, privacyMasks: [...doc.privacyMasks, mask] }, result: id, sites: constructionSites(site, id) }
    })
  }

  updatePrivacyMask(id: Id, patch: Partial<Pick<PrivacyMaskV2, 'preservePublicRooms' | 'bottomElevationMm' | 'topElevationMm'>> & { layerId?: Id | null }): boolean {
    return this.change(patch, doc => {
      const index = doc.privacyMasks.findIndex(mask => mask.id === id)
      if (index < 0) return this.fail('找不到指定的隐私遮罩')
      const before = doc.privacyMasks[index]
      if (isLayerLocked(doc, before.layerId)) return this.fail('目标图层已锁定，无法修改')
      let next: PrivacyMaskV2 = { ...before, ...pickPatch(patch, ['bottomElevationMm', 'topElevationMm']) }
      if (Object.hasOwn(patch, 'preservePublicRooms') && patch.preservePublicRooms !== undefined) {
        next = { ...next, preservePublicRooms: patch.preservePublicRooms }
      }
      if (Object.hasOwn(patch, 'layerId')) {
        if (patch.layerId !== null && patch.layerId !== undefined && !canAssignLayer(doc, patch.layerId)) {
          return this.fail('目标图层不存在或已锁定')
        }
        next = withEntityLayer(next, patch.layerId ?? null)
      }
      return { ...doc, privacyMasks: doc.privacyMasks.with(index, next) }
    })
  }

  movePrivacyMask(id: Id, deltaMm: PointMm): boolean {
    return this.moveFloorShape('privacyMasks', id, deltaMm)
  }

  deletePrivacyMask(id: Id): boolean {
    return this.deleteEntity('privacyMasks', id)
  }

  addNote(input: NewEntity<NoteV2>, site?: Id | null): Id | null {
    return this.addOnFloor('notes', 'note', input, undefined, site)
  }

  updateNote(id: Id, patch: Partial<Omit<NoteV2, 'id' | 'floorId'>>): boolean {
    return this.updateOnFloor('notes', id, patch)
  }

  deleteNote(id: Id): boolean {
    return this.deleteEntity('notes', id)
  }

  addDecal(input: NewEntity<DecalV2>): Id | null {
    return this.edit(input, doc => {
      if (!doc.floors.some(floor => floor.id === input.floorId)) return this.fail('找不到目标楼层')
      if (!canAssignLayer(doc, input.layerId)) return this.fail('目标图层不存在或已锁定')
      const id = this.entityId(doc, 'decal', input.id)
      if (!id) return this.fail('该贴花 ID 已存在')
      const decal: DecalV2 = {
        ...input,
        id,
        positionMm: { x: Math.round(input.positionMm.x), y: Math.round(input.positionMm.y) },
        widthMm: Math.max(200, Math.min(20_000, Math.round(input.widthMm))),
        depthMm: Math.max(200, Math.min(20_000, Math.round(input.depthMm))),
        rotationDeg: Number.isFinite(input.rotationDeg) ? input.rotationDeg : 0,
        opacity: Math.max(0.15, Math.min(1, Number.isFinite(input.opacity) ? input.opacity : 0.88)),
        seed: Math.round(Number.isFinite(input.seed) ? input.seed : 1),
      }
      return { doc: { ...doc, decals: [...(doc.decals ?? []), decal] }, result: id }
    })
  }

  updateDecal(id: Id, patch: Partial<Omit<DecalV2, 'id' | 'floorId'>>): boolean {
    return this.change({ id, patch }, doc => {
      const decals = doc.decals ?? []
      const index = decals.findIndex(item => item.id === id)
      if (index < 0) return null
      const current = decals[index]
      if (isLayerLocked(doc, current.layerId)) return this.fail('目标图层已锁定，无法修改')
      if (patch.layerId !== undefined && patch.layerId !== current.layerId && !canAssignLayer(doc, patch.layerId)) {
        return this.fail('目标图层不存在或已锁定')
      }
      const next: DecalV2 = {
        ...current,
        ...patch,
        positionMm: patch.positionMm
          ? { x: Math.round(patch.positionMm.x), y: Math.round(patch.positionMm.y) }
          : current.positionMm,
        widthMm: patch.widthMm !== undefined
          ? Math.max(200, Math.min(20_000, Math.round(patch.widthMm)))
          : current.widthMm,
        depthMm: patch.depthMm !== undefined
          ? Math.max(200, Math.min(20_000, Math.round(patch.depthMm)))
          : current.depthMm,
        opacity: patch.opacity !== undefined
          ? Math.max(0.15, Math.min(1, Number.isFinite(patch.opacity) ? patch.opacity : current.opacity))
          : current.opacity,
      }
      if (patch.layerId === undefined && 'layerId' in patch) delete next.layerId
      if (patch.tint === undefined && 'tint' in patch) delete next.tint
      if (patch.label === undefined && 'label' in patch) delete next.label
      return { ...doc, decals: decals.with(index, next) }
    })
  }

  moveDecals(floorId: Id, ids: readonly Id[], deltaMm: PointMm): boolean {
    return this.change({ floorId, ids, deltaMm }, doc => {
      if (!Number.isFinite(deltaMm.x) || !Number.isFinite(deltaMm.y)) return null
      const dx = Math.round(deltaMm.x)
      const dy = Math.round(deltaMm.y)
      if (dx === 0 && dy === 0) return null
      const decals = doc.decals ?? []
      const idSet = new Set(ids)
      let changed = false
      const next = decals.map(item => {
        if (item.floorId !== floorId || !idSet.has(item.id) || isLayerLocked(doc, item.layerId)) return item
        changed = true
        return { ...item, positionMm: { x: item.positionMm.x + dx, y: item.positionMm.y + dy } }
      })
      return changed ? { ...doc, decals: next } : null
    })
  }

  deleteDecal(id: Id): boolean {
    return this.deleteDecals([id])
  }

  deleteDecals(ids: readonly Id[]): boolean {
    return this.change({ ids }, doc => {
      const decals = doc.decals ?? []
      const idSet = new Set(ids)
      if (!decals.some(item => idSet.has(item.id))) return null
      const remaining = decals.filter(item => !idSet.has(item.id) || isLayerLocked(doc, item.layerId))
      if (remaining.length === decals.length) return this.fail('目标图层已锁定，无法删除')
      return { ...doc, decals: remaining }
    })
  }

  batchMoveEntities(floorId: Id, items: readonly BatchEntityRef[], deltaMm: PointMm): boolean {
    return this.change({ items, deltaMm }, doc => {
      if (!Number.isFinite(deltaMm.x) || !Number.isFinite(deltaMm.y)) return null
      const offset = { x: Math.round(deltaMm.x), y: Math.round(deltaMm.y) }
      if (offset.x === 0 && offset.y === 0) return null
      const ids = batchIds(items)
      const rooms = doc.rooms.filter(room => room.floorId === floorId)
      let blocked = false
      const move = <T extends MovableEntity>(entities: T[], selected: Set<Id>) => entities.map(entity => {
        if (entity.floorId !== floorId || !selected.has(entity.id) || isLayerLocked(doc, entity.layerId)) return entity
        const moved = translateEntity(doc, entity, offset, rooms)
        if (moved === null) blocked = true
        return moved ?? entity
      })
      const moved = { ...doc, props: move(doc.props, ids.prop), lights: move(doc.lights, ids.light), notes: move(doc.notes, ids.note) }
      return blocked ? null : moved
    })
  }

  batchRotateProps(ids: readonly Id[], deltaDeg: number): boolean {
    return this.change({ ids, deltaDeg }, doc => {
      if (!Number.isFinite(deltaDeg)) return null
      const selected = new Set(ids)
      const props = doc.props.map(prop => {
        if (!selected.has(prop.id) || isLayerLocked(doc, prop.layerId)) return prop
        const angle = (prop.rotationDeg % 360 + deltaDeg % 360) % 360
        return { ...prop, rotationDeg: angle > 0 ? angle : (angle + 360) % 360 }
      })
      return { ...doc, props }
    })
  }

  batchDeleteEntities(items: readonly BatchEntityRef[]): boolean {
    return this.change(items, doc => {
      const ids = batchIds(items)
      const keep = (kind: BatchEntityRef['kind'], entity: MovableEntity) => !ids[kind].has(entity.id) || isLayerLocked(doc, entity.layerId)
      return { ...doc, props: doc.props.filter(prop => keep('prop', prop)), lights: doc.lights.filter(light => keep('light', light)),
        notes: doc.notes.filter(note => keep('note', note)) }
    })
  }

  batchDuplicateEntities(floorId: Id, items: readonly BatchEntityRef[], offsetMm: PointMm = { x: 500, y: 500 }): BatchEntityRef[] | null {
    return this.edit({ items, offsetMm }, doc => {
      const rooms = doc.rooms.filter(room => room.floorId === floorId)
      const allocate = createWorldIdAllocator(doc, this.reservedIds)
      const result: BatchEntityRef[] = []
      const next = { ...doc, props: [...doc.props], lights: [...doc.lights], notes: [...doc.notes] }
      const copies = new Map<Id, PropV2[]>()
      function copier<T extends MovableEntity>(kind: BatchEntityRef['kind'], entities: T[]) {
        const sources = new Map(entities.filter(entity => entity.floorId === floorId).map(entity => [entity.id, entity]))
        return (sourceId: Id) => {
          const source = sources.get(sourceId)
          if (!source || isLayerLocked(doc, source.layerId)) return true
          sources.delete(sourceId)
          const duplicate = translateEntity(doc, source, offsetMm, rooms)
          if (!duplicate) return false
          const id = allocate(kind)
          const copy = { ...duplicate, id }
          if ('bakedJoinGroup' in copy && copy.bakedJoinGroup) {
            const group = copies.get(copy.bakedJoinGroup) ?? []
            group.push(copy)
            copies.set(copy.bakedJoinGroup, group)
          }
          entities.push(copy)
          result.push({ kind, id })
          return true
        }
      }
      const copy = { prop: copier('prop', next.props), light: copier('light', next.lights), note: copier('note', next.notes) }
      for (const { kind, id } of items) if (!copy[kind](id)) return null
      for (const group of copies.values()) {
        if (group.length < 2) delete group[0].bakedJoinGroup
        else {
          const id = allocate('relation-group')
          for (const prop of group) prop.bakedJoinGroup = id
        }
      }
      return result.length ? { doc: next, result } : null
    })
  }

  upsertAsset(asset: EmbeddedAssetV2): boolean {
    return this.change(asset, doc => ({ ...doc, assets: { ...doc.assets, [asset.id]: asset } }))
  }

  upsertAssets(assets: readonly EmbeddedAssetV2[]): boolean {
    return this.change(assets, doc => {
      if (!assets.length) return null
      const merged = mergeAssets(doc.assets, assets)
      if ('error' in merged) return this.fail(merged.error)
      return { ...doc, assets: merged.assets }
    })
  }

  setWorldRelations(patch: Partial<WorldRelationsConfigV2> | null): boolean {
    return this.change(patch, doc => applySetWorldRelations(doc, patch))
  }

  bakeRelationGroup(ref: RelationGroupRef): boolean {
    return this.editRelationGroup(ref, false)
  }

  releaseRelationGroup(ref: RelationGroupRef): boolean {
    return this.editRelationGroup(ref, true)
  }

  private editRelationGroup(ref: RelationGroupRef, release: boolean): boolean {
    return this.change(ref, doc => {
      const result = applyRelationGroup(doc, ref, release, this.reservedIds)
      return typeof result === 'string' ? this.fail(result) : result
    })
  }

  setRoomFusionMode(roomId: Id, mode: RoomFusionModeV2 | null): boolean {
    return this.change({ roomId, mode }, doc => applySetRoomFusionMode(doc, roomId, mode))
  }

  setEntityAutoRelations(ref: { kind: 'room'; id: Id }, patch: RoomAutoRelationsPatch): boolean
  setEntityAutoRelations(ref: { kind: 'wall'; id: Id }, patch: WallAutoRelationsPatch): boolean
  setEntityAutoRelations(ref: { kind: 'path'; id: Id }, patch: PathAutoRelationsPatch): boolean
  setEntityAutoRelations(ref: RelationEntityRef, patch: EntityAutoRelationsPatch): boolean {
    return this.change({ ref, patch }, doc => applySetEntityAutoRelations(doc, ref, patch))
  }

  updateDerivedStyleIntent(
    owner: DerivedRelationRecordV2['intentOwner'],
    slot: DerivedStyleSlot,
    patch: DerivedStyleIntentPatch | null,
  ): boolean {
    return this.change({ owner, slot, patch }, doc => applyUpdateDerivedStyleIntent(doc, owner, slot, patch))
  }

  pinDerivedRelation(
    record: DerivedRelationRecordV2,
    view: WorldViewV2,
    overridePatch?: Partial<OpeningV2> | Partial<PathV2>,
  ): Id | null {
    const before = this.getSnapshot()
    if (view.audience !== 'gm' || view.sourceId !== before.id || !before.relations?.enabled ||
      !before.floors.some(floor => floor.id === view.floor.id)) return this.fail('当前工程没有此联动结果')
    const current = filterWorldForAudience(before, 'gm', view.floor.id)
    if (!sameDerivedPlacement(record, current, view)) return this.fail('联动结果已变化，请重新选择')
    if (record.kind === 'wall-mount' || record.kind === 'bridge-mount') {
      if (overridePatch) return null
      return this.pinPropMount(record.entityId, record.key) ? record.entityId : null
    }
    return this.edit({ record, overridePatch }, doc => {
      const applied = applyPinDerivedRelation(doc, record, current, overridePatch, this.reservedIds)
      if (!applied) return null
      const path = applied.doc.paths.find(p => p.id === applied.entityId)
      const wall = !path && applied.doc.walls.find(w => w.openings.some(o => o.id === applied.entityId))
      // An exterior wall shared with even one public room remains visible.
      const publicTarget = path ? path.visibility === 'public' : wall && (!wall.roomIds.length ||
        doc.rooms.some(room => wall.roomIds.includes(room.id) && room.visibility === 'public'))
      if (publicTarget && !sameDerivedPlacement(record, current, filterWorldForAudience(doc, 'player', view.floor.id))) {
        return this.fail('联动结果包含玩家不可见的来源，无法固定为公开对象')
      }
      return { doc: applied.doc, result: applied.entityId }
    })
  }

  /** Freeze only the visible shape and transform. Never persist a hidden
   * opening, wall id, computed lighting data or transient bridge id. */
  pinPropMount(propId: Id, relationKey?: string): boolean {
    return this.pinPropShape(propId, 'mount', relationKey)
  }

  pinPropGrowth(propId: Id): boolean {
    return this.pinPropShape(propId, 'growth')
  }

  private pinPropShape(propId: Id, kind: 'mount' | 'growth', relationKey?: string): boolean {
    const doc = this.getSnapshot()
    const source = doc.props.find(prop => prop.id === propId)
    if (!source || isLayerLocked(doc, source.layerId)) return this.failFalse('找不到物件或其图层已锁定')
    const visible = (audience: 'gm' | 'player') =>
      filterWorldForAudience(doc, audience, source.floorId).props.find(prop => prop.id === propId)
    const effective = visible('gm')
    if (!effective?.[kind] || source.pinnedMount || source.pinnedGrowth || (relationKey && effective.mount?.relationKey !== relationKey)) {
      return this.failFalse('联动位置已改变，请重新选择物件')
    }
    if (source.visibility === 'public') {
      const publicProp = visible('player')
      const placement = (prop: typeof effective) => [prop[kind], prop.positionMm, prop.elevationMm, prop.sizeMm, prop.rotationDeg, prop.scale, prop.mirrored]
      if (!publicProp?.[kind] || !sameJsonValue(placement(publicProp), placement(effective))) {
        return this.failFalse('该位置在玩家视图中不可见，无法把它固定为公开物件')
      }
    }
    const { positionMm, elevationMm, sizeMm, rotationDeg, scale, mirrored } = effective
    return this.updateProp(propId, { positionMm, elevationMm, sizeMm, rotationDeg, scale, mirrored,
      mountSource: {
        offsetMm: { x: source.positionMm.x - positionMm.x, y: source.positionMm.y - positionMm.y },
        elevationOffsetMm: source.elevationMm - elevationMm, rotationOffsetDeg: source.rotationDeg - rotationDeg,
        sizeMm: source.sizeMm, ...(source.scale !== undefined && { scale: source.scale }),
        ...(source.mirrored !== undefined && { mirrored: source.mirrored }),
      },
      ...(kind === 'growth' ? { pinnedGrowth: effective.growth, autoVegetation: false }
        : { pinnedMount: effective.mount!.kind, autoMount: false }) })
  }

  restoreAutoOpening(owner: { kind: 'room' | 'wall'; id: Id }, key: string): boolean {
    const doc = this.getSnapshot()
    const original = (owner.kind === 'room' ? doc.rooms : doc.walls).find(item => item.id === owner.id)
    if (!original || isLayerLocked(doc, original.layerId)) return this.failFalse('来源已删除或图层锁定')
    // Party doors used to store the style owner (a room) on the opening,
    // although the suppression key always lives on the shared wall.
    const partyDoor = key.startsWith('fusion-door:')
    if (partyDoor && owner.kind === 'room') {
      const candidates = doc.walls.filter(wall => wall.floorId === original.floorId && wall.roomIds.includes(owner.id)
        && wall.pinnedRelationKeys?.includes(key))
      if (candidates.length !== 1) return this.failFalse('无法确定共墙门的来源，请先检查共墙')
      return this.restoreAutoOpening({ kind: 'wall', id: candidates[0].id }, key)
    }
    const matches = doc.walls.filter(wall => wall.floorId === original.floorId).flatMap(wall =>
      wall.openings.filter(o => {
        const pin = o.pinnedSource
        if (!pin || pin.key !== key) return false
        if (pin.kind === owner.kind && pin.id === owner.id) return true
        return partyDoor && pin.kind === 'room' && wall.id === owner.id && wall.roomIds.includes(pin.id)
          && wall.pinnedRelationKeys?.includes(key)
      }))
    if (matches.length > 1) return this.failFalse('多个门洞指向同一来源，请先检查副本')
    const opening = matches[0]
    if (opening?.pinnedSource?.bakedWaterGroup) return this.failFalse('请先解除水域与桩台组合')
    if (partyDoor && opening?.pinnedSource?.kind === 'room') {
      const room = doc.rooms.find(room => room.id === opening.pinnedSource!.id && room.floorId === original.floorId)
      if (!room || isLayerLocked(doc, room.layerId)) return this.failFalse('共墙门的来源房间已删除或图层锁定')
    }
    return this.unpinDerivedRelation(owner, key, opening ? { kind: 'opening', wallId: opening.wallId, id: opening.id } : undefined)
  }

  unpinDerivedRelation(
    owner: DerivedRelationRecordV2['intentOwner'],
    relationKey: string,
    removeEntity?: UnpinEntityRef,
  ): boolean {
    return this.change({ owner, relationKey, removeEntity }, doc =>
      applyUnpinDerivedRelation(doc, owner, relationKey, removeEntity))
  }

  bakeRoomFusion(roomIds: readonly Id[]): Id | null {
    return this.edit(roomIds, doc => {
      const applied = applyBakeRoomFusion(doc, roomIds, this.reservedIds)
      return applied && { doc: applied.doc, result: applied.roomId }
    })
  }

  canUndo(): boolean {
    return this.history.canUndo()
  }

  canRedo(): boolean {
    return this.history.canRedo()
  }

  undo(): boolean {
    this.lastError = null
    return this.history.undo(next => this.preservesLinkedDoors(next)) && this.notify()
  }

  redo(): boolean {
    this.lastError = null
    return this.history.redo(next => this.preservesLinkedDoors(next)) && this.notify()
  }
}
