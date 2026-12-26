import type {
  BuildingProfileV2,
  BuildingStoreySectionV2,
  BuildingStoreys,
  RoofStyle,
  RoundTowerSpecV2,
} from './building-attributes.js'
import type { NaturalSurfaceV2 } from './natural-surface.js'
import type { PropModuleKindV2, ResolvedPropV2 } from './relations/prop-types.js'
import type {
  AutoArchIntentV2,
  AutoBridgeIntentV2,
  AutoDoorIntentV2,
  AutoStairIntentV2,
  DerivedRelationsViewV2,
  RoomFusionModeV2,
  WorldRelationsConfigV2,
} from './relations/types.js'
import type { Visuals3D } from './visuals.js'
import type {
  CameraViewpointV2, DerivedSpillV2, EnclosureV2, EscarpmentV2, FloatingRockShellV2, GroundSupportV2, LandscapeV2, Opening3DV2, ResolvedMaskVolumeV2,
  SkyV2, SpaceMembershipV2, TerrainDomainV2, TerrainExcavationV2, UnderwaterV2, WorldPointMm,
} from './spatial/types.js'

export * from './spatial/types.js'

export {
  BUILDING_ATTACHMENT_KINDS,
  buildCirclePolygonMm,
  DEFAULT_ROUND_TOWER_SEGMENTS,
  DEFAULT_STOREY_HEIGHT_MM,
  DEFAULT_WINDOW_SPACING_MM,
  FACADE_STYLES,
  MAX_BUILDING_ATTACHMENT_OVERRIDES,
  MAX_BUILDING_FACE_OVERRIDES,
  MAX_ROUND_TOWER_RADIUS_MM,
  MAX_ROUND_TOWER_SEGMENTS,
  MAX_STOREY_HEIGHT_MM,
  MAX_WINDOW_SPACING_MM,
  MIN_ROUND_TOWER_RADIUS_MM,
  MIN_ROUND_TOWER_SEGMENTS,
  MIN_STOREY_HEIGHT_MM,
  MIN_WINDOW_SPACING_MM,
  readBuildingRoomOverrides,
  resolveBuildingProfile,
  ROOF_STYLES,
} from './building-attributes.js'
export type {
  BuildingAttachmentKind,
  BuildingAttachmentOverrideV2,
  BuildingAttachmentsV2,
  BuildingFaceOverrideV2,
  BuildingProfileV2,
  BuildingRoomOverridesV2,
  BuildingStoreySectionV2,
  BuildingStoreys,
  FacadeStyleKind,
  ResolvedBuildingProfile,
  RoofStyle,
  RoundTowerSpecV2,
} from './building-attributes.js'
export type {
  AutoArchIntentV2,
  AutoBridgeIntentV2,
  AutoDoorIntentV2,
  AutoStairIntentV2,
  DerivedFoundationSegmentV2,
  DerivedFoundationV2,
  DerivedJunctionV2,
  DerivedRelationKindV2,
  DerivedRelationRecordV2,
  DerivedRelationsViewV2,
  RoomFusionModeV2,
  WorldRelationsConfigV2,
} from './relations/types.js'

/**
 * Sceneweave v2 L1 Core World Model — Pure, Renderer-Agnostic, Theme-Agnostic.
 *
 * Four core moats preserved:
 * 1. Integer millimetre coordinates & shared wall topology with wall-attached openings.
 * 2. Audience filtering (`gm` | `player`) happens BEFORE any 2D/3D rendering or export.
 * 3. Self-contained serializable blueprint (`schemaVersion: 2`) suitable for local save & AI authoring.
 * 4. Strict boundary validation on untrusted input while keeping `extras` open for pack evolution.
 */

export type Id = string
export type Audience = 'gm' | 'player'
export type Visibility = 'public' | 'gm'
export type TimeOfDay = 'dawn' | 'noon' | 'dusk' | 'night'
export type WeatherKind = 'clear' | 'rain' | 'snow' | 'fog'
export type ArtStyle2D = 'original' | 'handDrawn' | 'tea' | 'lineArt'
export type StageMode3D = 'plinth' | 'landscape'
export type RoofMode = 'exterior' | 'cutaway' | 'floor'
export type RoofMaterialKind = 'terracotta' | 'slate' | 'wood-shingle' | 'thatch' | 'stone'
export type WallStyleKind = 'tavern-masonry' | 'timber-cabin' | 'ruins-stone' | 'plaster-timber' | 'dungeon-stone' | 'cavern-rock'
export type RoomCarveKind = 'room' | 'dungeon' | 'cavern'

export type MaterialCategory =
  | 'wood-floor'
  | 'stone-floor'
  | 'basalt-floor'
  | 'dirt-floor'
  | 'ground-grass'
  | 'ground-moss'
  | 'ground-loam'
  | 'ground-gravel'
  | 'ground-rock'
  | 'water-stream'
  | 'path-gravel'
  | 'path-cobble'
  | 'bridge-timber'

export type PropCategory =
  // Tavern / Interior
  | 'trestle-table'
  | 'watch-table'
  | 'wooden-bench'
  | 'stool'
  | 'counter-kitchen'
  | 'stove-masonry'
  | 'bed'
  | 'barrel'
  | 'open-cask'
  | 'crate'
  | 'grain-sack'
  | 'cauldron'
  | 'lantern'
  | 'tableware'
  | 'market-stall'
  | 'anvil'
  | 'forge'
  | 'tool-rack'
  // Wilderness / Nature
  | 'pine-tree'
  | 'broadleaf-tree'
  | 'willow-tree'
  | 'dead-tree'
  | 'shrub'
  | 'fern'
  | 'grass-tuft'
  | 'flower-patch'
  | 'boulder'
  | 'fallen-log'
  | 'tent'
  | 'campfire'
  | 'bedroll'
  | 'trail-sign'
  | 'rucksack'
  | 'map-roll'
  | 'bridge-rail'
  // Ruins / Crypt
  | 'sarcophagus'
  | 'grave-slab'
  | 'broken-statue'
  | 'stone-altar'
  | 'brazier'
  | 'candle-cluster'
  | 'burial-urn'
  | 'ceremony-basin'
  | 'column-base'
  | 'fallen-column'
  | 'stone-bench'
  | 'rubble-pile'
  | 'iron-cage'
  | 'chain-ring'
  // Street / Town
  | 'street-lamp'
  | 'stone-well'
  | 'handcart'
  | 'notice-board'
  | 'wooden-fence'
  | 'hay-bale'
  // Fallback
  | 'generic'

export type PropNameOrigin = 'catalog' | 'generated' | 'custom'

export type PropVolumeKind =
  | 'flat'
  | 'box'
  | 'table'
  | 'seat'
  | 'round'
  | 'rock'
  | 'tree'
  | 'tent'
  | 'rail'
  | 'lamp'

export interface PointMm {
  x: number
  y: number
}

export interface BoundsMm {
  x: number
  y: number
  width: number
  height: number
}

export type MapLengthUnit = 'm' | 'ft' | 'cell'

export interface TacticalGridV2 {
  kind: 'square' | 'none' | 'hex'
  /** Square cell width or horizontal spacing between adjacent hex centers. */
  sizeMm: number
  /** A square grid intersection or the center of hex (0, 0). */
  originMm: PointMm
  unit: MapLengthUnit
}

export type WeatheringLevel = 'clean' | 'lived-in' | 'weathered' | 'ruined'
export type AtmosphereMood = 'bright' | 'warm' | 'grim' | 'night'

export const ATMOSPHERE_MOODS: readonly AtmosphereMood[] = ['bright', 'warm', 'grim', 'night']

export type LightingLook = 'miniature' | 'monumental'
export const LIGHTING_LOOKS: readonly LightingLook[] = ['miniature', 'monumental']

export interface EnvironmentV2 {
  globalWaterLevelMm?: number
  underwater?: UnderwaterV2
  sky?: SkyV2
  landscape?: LandscapeV2
  timeOfDay: TimeOfDay
  weather: WeatherKind
  mood?: AtmosphereMood
  lookStyle?: LightingLook
  weathering?: WeatheringLevel
  artStyle2D: ArtStyle2D
  sunAzimuthDeg: number
  sunElevationDeg: number
  /** Omitted in older blueprints, which use the plinth stage. */
  stageMode?: StageMode3D
  visuals3D?: Visuals3D
}

export function resolveLookStyle(env: Pick<EnvironmentV2, 'lookStyle'>): LightingLook {
  return env.lookStyle ?? 'miniature'
}

export function resolveMood(env: Pick<EnvironmentV2, 'mood' | 'timeOfDay' | 'weather'>, packId?: string): AtmosphereMood {
  if (env.mood !== undefined) return env.mood
  if (env.timeOfDay === 'night') return 'night'
  if (packId === 'cthulhu-investigation' || (env.weather === 'fog' && packId === 'fantasy-medieval')) return 'grim'
  if (env.timeOfDay === 'dusk' || env.timeOfDay === 'dawn') return 'warm'
  return 'bright'
}

export function moodEnvironmentPatch(mood: AtmosphereMood, packId?: string): Pick<EnvironmentV2, 'mood' | 'timeOfDay' | 'weather' | 'weathering' | 'sunElevationDeg'> {
  const weathering = packId === 'fairytale-riverside' ? 'clean' : 'lived-in'
  switch (mood) {
    case 'bright': return { mood, timeOfDay: 'noon', weather: 'clear', weathering, sunElevationDeg: 48 }
    case 'warm': return { mood, timeOfDay: 'dusk', weather: 'clear', weathering, sunElevationDeg: 18 }
    case 'grim': return { mood, timeOfDay: 'dusk', weather: 'fog', weathering: 'weathered', sunElevationDeg: 22 }
    case 'night': return { mood, timeOfDay: 'night', weather: 'clear', weathering, sunElevationDeg: 12 }
  }
}

export function defaultWeatheringForPack(packId: string, mood?: AtmosphereMood): WeatheringLevel {
  if (mood === 'grim' || packId === 'cthulhu-investigation') return 'weathered'
  if (packId === 'fairytale-riverside' || (packId === 'modern-urban' && mood === 'bright')) return 'clean'
  return 'lived-in'
}

export function resolveWeathering(env: Pick<EnvironmentV2, 'weathering' | 'mood'>, packId: string): WeatheringLevel {
  return env.weathering ?? defaultWeatheringForPack(packId, env.mood)
}

export function weatheringStrength(level: WeatheringLevel): number {
  return { clean: 0.25, 'lived-in': 0.6, weathered: 1, ruined: 1.55 }[level]
}

export interface FloorUnderlayV2 {
  assetId: Id
  boundsMm: BoundsMm
  /** Image opacity from 0 to 1. */
  opacity: number
  locked?: boolean
  /** Private to the GM unless explicitly made public. */
  visibility?: Visibility
}

/** Row-major vertex samples, in millimetres relative to the floor datum. */
export interface TerrainHeightfieldV2 {
  originMm: PointMm
  cellSizeMm: number
  cols: number
  rows: number
  /** Flat [count, elevationMm] pairs whose counts sum to cols * rows. */
  rleMm: number[]
}

export const MAX_TERRAIN_LANDFORMS = 128
export const MAX_TERRAIN_LANDFORM_RUNS = 262_144

interface TerrainLandformGeometryV2 {
  centerMm: PointMm
  radiusMm: number
  hardness: number
  falloff: 'smooth' | 'linear' | 'sharp'
  /** Cropped signed changes originally applied to the baked floor. */
  contribution: TerrainHeightfieldV2
}

export type TerrainLandformStampV2 = TerrainLandformGeometryV2 & (
  | { kind: 'hill'; heightMm: number }
  | { kind: 'plateau'; targetElevationMm: number; softCore?: boolean }
)

export type TerrainLandformV2 = TerrainLandformStampV2 & { id: Id }

export interface TerrainLandformEditV2 {
  id?: Id
  /** Original baked heightfield while dragging. Used to reject stale edits. */
  baseHeightfield?: TerrainHeightfieldV2
  heightfield: TerrainHeightfieldV2
  landform: TerrainLandformStampV2
}

export function hasNonZeroHeightfield(hf: TerrainHeightfieldV2 | undefined): boolean {
  return hf?.rleMm.some((value, i) => i % 2 === 1 && value !== 0) ?? false
}

export interface EnvironmentStrokeV2 {
  channel: 'fog' | 'shelter' | 'light'
  erase: boolean
  radiusMm: number
  strength: number
  softness: number
  pointsMm: PointMm[]
  visibility: Visibility
}

export interface FloorV2 {
  id: Id
  visibility?: Visibility
  terrainDomain?: TerrainDomainV2
  surfaceHostFloorId?: Id
  /** Rock shell for land formed by height brushes on a floor without ground paint. */
  floatingShell?: FloatingRockShellV2
  name: string
  index: number
  elevationMm: number
  boundsMm: BoundsMm
  underlay?: FloorUnderlayV2
  heightfield?: TerrainHeightfieldV2
  terrainLandforms?: TerrainLandformV2[]
  /** Keep the original convention for water without an explicit surface elevation. */
  implicitWaterLevel?: 'inset' | 'bed'
  nature?: NaturalSurfaceV2
  environmentPaint?: EnvironmentStrokeV2[]
  /** When enabled, uncarved space outside rooms renders as subterranean rock strata in 2D. */
  subterraneanBackdrop?: boolean
}

/** Old flat maps inset water below the floor, while sculpted maps used the bed elevation.
 * Retain that convention across terrain edits without touching private or locked water entities. */
export function withFloorHeightfield(floor: FloorV2, heightfield: TerrainHeightfieldV2 | undefined): FloorV2 {
  const sculpted = hasNonZeroHeightfield(floor.heightfield)
  const nextSculpted = hasNonZeroHeightfield(heightfield)
  const convention = floor.implicitWaterLevel ?? (sculpted ? 'bed' : 'inset')
  const next = { ...floor, heightfield }
  if (heightfield === undefined) {
    delete next.heightfield
    delete next.terrainLandforms
  }
  if (!sculpted && nextSculpted && floor.terrainDomain === 'patches') next.floatingShell ??= 'contour'
  if (nextSculpted === (convention === 'bed')) delete next.implicitWaterLevel
  else next.implicitWaterLevel = convention
  return next
}

export type SurfaceAssetRefV2 =
  | { source: 'pack'; packId: string; surfaceKey: string; tileSizeMm?: number }
  | { source: 'embedded'; assetId: Id; tileSizeMm?: number }

export const OPENING_STYLE_KINDS = [
  'single', 'double', 'archway', 'cavern-mouth', 'gate', 'iron-bars', 'sliding', 'glass',
  'mullion', 'arched', 'shuttered', 'barred', 'modern',
] as const
export type OpeningStyleKind = (typeof OPENING_STYLE_KINDS)[number]

export type OpeningAssetRefV2 =
  | { source: 'pack'; packId: string; frameFile?: string; leafFile?: string; windowFile?: string; shutterFile?: string }
  | { source: 'embedded'; modelAssetId?: Id; textureAssetId?: Id }

export interface RoofSpecV2 {
  style: RoofStyle
  material: RoofMaterialKind
  surfaceAssetRef?: SurfaceAssetRefV2 | null
  overhangMm: number
  pitchDeg: number
  ridgeAxis: 'auto' | 'x' | 'y'
  hasChimney?: boolean
  chimneyPositionMm?: PointMm
}

export type TownRoofTone = 'clay' | 'ochre' | 'slate' | 'teal' | 'sage' | 'plum'

/** A separate exterior for one unit of a shared building. Storeys include the playable ground floor. */
export interface FrontageV2 {
  storeys: BuildingStoreys
  roofTone: TownRoofTone
  terrace?: 'open' | 'garden' | 'stairs' | 'planters'
  /** Persistent per-unit facade and weathering seed (uint32). */
  facadeSeed?: number
  wallStyle: WallStyleKind
  roof: RoofSpecV2
}

export interface BuildingV2 {
  id: Id
  floorId: Id
  /** Optional explicit theme pack override. Omitted follows WorldDocumentV2.packId. */
  packId?: string
  name: string
  roomIds: Id[]
  wallStyle: WallStyleKind
  roof: RoofSpecV2
  /** Optional, deterministic exterior detailing. Authored walls and openings stay authoritative. */
  facade?: { seed: number; weathering: number }
  /** Optional first-class building attributes (storeys, facade style, attachments, overrides). */
  profile?: BuildingProfileV2
  visibility: Visibility
}

/** GM workspace grouping and editing controls. Player privacy is resolved independently. */
export interface UserLayerV2 {
  id: Id
  name: string
  order: number
  visible: boolean
  locked: boolean
  /** The assembly that owns the entities in this layer. Omitted for ordinary map layers. */
  assemblyId?: Id
}

export interface AssemblyV2 {
  id: Id
  name: string
  floorId: Id
  anchorMm: PointMm
  quarterTurns: 0 | 1 | 2 | 3
  editLayerId: Id
  parentId?: Id
  /** Provenance of an independent copy. Spatial operations use the current local content. */
  source?: { mapId: Id; floorId: Id; anchorMm?: PointMm; updatedAt?: number; includeBaseGround?: boolean }
  /** Compact baseline for local scenery overrides. Absent in copies placed before tracking was available. */
  scenery?: AssemblySceneryV2
}

export interface AssemblySceneryBindingV2 {
  sourceId: Id
  /** Absent when a locally deleted object was suppressed during an update. */
  localId?: Id
  /** Absent when the source removed an object and the local decision is still retained. */
  fingerprint?: string
  layerId?: Id
  footprintMode?: TokenFootprintV2['mode']
  sourceFootprintMode?: TokenFootprintV2['mode']
}

export interface AssemblySceneryV2 {
  version: 1
  props: AssemblySceneryBindingV2[]
  notes: AssemblySceneryBindingV2[]
}

/** Explicitly published text. Entity names and room purposes remain editing metadata. */
export interface MapLabelV2 {
  name: string
  landmark?: boolean
  /** Relative to the entity's geometric anchor, in world millimetres. */
  offsetMm?: PointMm
  /** Follow road/river centerline curve automatically when available (default true). */
  curveAlongHost?: boolean
}

export interface StreetAddressV2 {
  streetId: Id
  number: string
}

export type MapLabelMode = 'auto' | 'full' | 'none'

export interface RoomV2 extends SpaceMembershipV2 {
  id: Id
  floorId: Id
  mapLabel?: MapLabelV2
  address?: StreetAddressV2
  /** Optional explicit theme pack override. Omitted follows WorldDocumentV2.packId. */
  packId?: string
  layerId?: Id
  buildingId?: Id
  name: string
  purpose: string
  /** Ordered closed polygon vertices in integer millimetres. */
  polygonMm: PointMm[]
  /** Optional interior solid rock/pillar cutouts inside the room footprint. */
  holesMm?: PointMm[][]
  /** Optional room/dungeon/cavern carving archetype; omitted defaults to `'room'`. */
  carveKind?: RoomCarveKind
  /** Optional footprint shape descriptor; omitted defaults to `'polygon'`. */
  footprintKind?: 'polygon' | 'circle'
  /** Parametric round-tower metadata when `footprintKind === 'circle'`. */
  tower?: RoundTowerSpecV2
  /** Editable and exterior-only floors in this contiguous vertical section. */
  storeySection?: BuildingStoreySectionV2
  elevationMm: number
  floorMaterial: MaterialCategory
  floorTextureAssetId?: Id
  surfaceAssetRef?: SurfaceAssetRefV2 | null
  frontage?: FrontageV2
  fusionMode?: RoomFusionModeV2
  autoDoor?: boolean
  autoWaterfront?: boolean
  /** Explicit membership survives switching off automatic shoreline adaptation. */
  bakedWaterGroup?: Id
  autoDoorIntent?: AutoDoorIntentV2
  pinnedAutoDoor?: boolean
  visibility: Visibility
}

export interface PinnedSourceV2 {
  kind: 'path' | 'room' | 'wall'
  id: Id
  key: string
  /** Only a doorway fixed together with its pier is released with the group. */
  bakedWaterGroup?: Id
}

export interface OpeningV2 {
  pinnedSource?: PinnedSourceV2
  id: Id
  wallId: Id
  kind: 'door' | 'window'
  /** Distance in mm from wall.startMm along the wall vector to opening center or start (always centerMm here). */
  centerOffsetMm: number
  widthMm: number
  sillMm: number
  heightMm: number
  state: 'open' | 'closed'
  locked: boolean
  secret: boolean
  revealed: boolean
  name?: string
  style?: OpeningStyleKind
  packId?: string
  assetRef?: OpeningAssetRefV2 | null
  hingeSide?: 'left' | 'right'
  swingDirection?: 'inward' | 'outward'
  blocksSight?: boolean
  blocksMovement?: boolean
  gmNote?: string
}

export function effectiveOpeningBlocksSight(opening: OpeningV2): boolean {
  if (opening.blocksSight !== undefined) return opening.blocksSight
  if (opening.secret && !opening.revealed) return true
  if (opening.kind === 'window') {
    return opening.style === 'shuttered' && opening.state === 'closed'
  }
  if (opening.style === 'archway' || opening.style === 'cavern-mouth' || opening.style === 'iron-bars' || opening.style === 'glass') return false
  return opening.state !== 'open' || opening.locked
}

export function effectiveOpeningBlocksMovement(opening: OpeningV2): boolean {
  if (opening.blocksMovement !== undefined) return opening.blocksMovement
  if (opening.secret && !opening.revealed) return true
  if (opening.kind === 'window') return true
  if (opening.style === 'archway' || opening.style === 'cavern-mouth') return false
  return opening.state !== 'open' || opening.locked
}

export interface WallV2 extends SpaceMembershipV2 {
  id: Id
  floorId: Id
  /** Optional explicit theme pack override. Omitted follows WorldDocumentV2.packId. */
  packId?: string
  layerId?: Id
  buildingId?: Id
  startMm: PointMm
  endMm: PointMm
  thicknessMm: number
  heightMm: number
  elevationMm: number
  style: WallStyleKind
  surfaceAssetRef?: SurfaceAssetRefV2 | null
  /** Adjacent room IDs (0, 1 = exterior wall, 2 = interior shared wall). */
  roomIds: Id[]
  blocksSight: boolean
  blocksMovement: boolean
  openings: OpeningV2[]
  autoArchway?: boolean
  autoArchIntent?: AutoArchIntentV2
  autoWallClip?: boolean
  pinnedRelationKeys?: string[]
}

export type FluidLiquidV2 = 'water' | 'coolant' | 'lava'
export type FluidModeV2 = 'still' | 'river' | 'canal'
export type FluidContactBankV2 = 'soil' | 'sand' | 'rock' | 'wood' | 'masonry' | 'metal'
export type FluidBankV2 = 'auto' | 'open' | FluidContactBankV2

export interface FluidBankAnchorV2 {
  pointMm: PointMm
  /** An outward unit direction scaled to 1000 and rounded, independent of flowing direction. */
  outwardMm: PointMm
  guideDistanceMm?: number
  guideSide?: -1 | 1
}

export interface FluidBankPatchV2 {
  bank?: FluidBankV2
  hard?: boolean
  decorative?: boolean
  bankWidthMm?: number
  wetness?: number
}

export interface FluidBankOverrideV2 {
  /** Endpoints are ordered along the positively oriented boundary ring. */
  start: FluidBankAnchorV2
  end: FluidBankAnchorV2
  lengthMm: number
  /** An empty patch restores the area's automatic response over this interval. */
  patch: FluidBankPatchV2
}

export interface FluidWidthPointV2 {
  /** Distance down the authored centreline, independent of flowing direction. */
  distanceMm: number
  widthMm: number
}

export interface FluidSettingsV2 {
  liquid: FluidLiquidV2
  mode: FluidModeV2
  bank: FluidBankV2
  surfaceElevationMm?: number
  depthMm?: number
  centerlineMm?: PointMm[]
  reversed?: boolean
  /** Brush-authored bodies extend their saved polygon when the width changes. */
  footprint?: 'stroke'
  widthMm?: number
  widthPoints?: FluidWidthPointV2[]
  speedMmPerSec?: number
  bankOverrides?: FluidBankOverrideV2[]
  bankWidthMm?: number
  opacity?: number
  bedMaterial?: MaterialCategory
  erosion?: number
  wetness?: number
  ripple?: number
  glint?: number
  foam?: number
  decorationDensity?: number
  seed?: number
  styleVersion?: 1
}

export interface TerrainAreaV2 extends SpaceMembershipV2 {
  groundSupport?: GroundSupportV2
  id: Id
  floorId: Id
  mapLabel?: MapLabelV2
  /** Optional explicit theme pack override. Omitted follows WorldDocumentV2.packId. */
  packId?: string
  layerId?: Id
  kind: 'ground' | 'water'
  /** Use the pack's quieter urban surface when available. */
  townSurface?: boolean
  polygonMm: PointMm[]
  elevationMm: number
  priority: number
  material: MaterialCategory
  textureAssetId?: Id
  surfaceAssetRef?: SurfaceAssetRefV2 | null
  visibility: Visibility
  /** Water appearance and editable flow geometry. The physical bed remains elevationMm. */
  fluid?: FluidSettingsV2
  /** Derive road crossings on this water when the map has no explicit relation settings. */
  autoCrossings?: boolean
  autoWaterMerge?: boolean
  bakedWaterGroup?: Id
  /** Explicit contact material when this is a ground surface. */
  fluidContact?: FluidContactBankV2
  /** Direction of agricultural rows, in degrees along the field's principal axis. */
  furrowAngleDeg?: number
}

export interface PathV2 extends SpaceMembershipV2 {
  id: Id
  floorId: Id
  mapLabel?: MapLabelV2
  /** Optional explicit theme pack override. Omitted follows WorldDocumentV2.packId. */
  packId?: string
  layerId?: Id
  kind: 'road' | 'bridge' | 'stairs' | 'ramp'
  bridgeProfile?: 'jetty' | 'arch'
  pinnedSource?: PinnedSourceV2
  townSurface?: boolean
  centerlineMm: PointMm[]
  widthMm: number
  elevationMm: number
  /** Stairs and ramps default to elevationMm at the start and elevationMm + 1200 at the end. */
  fromElevationMm?: number
  toElevationMm?: number
  /** Rooms at the two endpoints of an automatically placed interior stair. */
  stairConnection?: { fromRoomId: Id; toRoomId: Id }
  /** Explicit tread count. A solid flight otherwise uses one riser per roughly 180 mm of rise. */
  stepCount?: number
  /** Optional side railings on stairs, ramps and bridges. */
  railing?: boolean
  material: MaterialCategory
  surfaceAssetRef?: SurfaceAssetRefV2 | null
  autoBridge?: boolean
  autoBridgeIntent?: AutoBridgeIntentV2
  autoStairs?: boolean
  autoStairIntent?: AutoStairIntentV2
  pinnedRelationKeys?: string[]
  visibility: Visibility
}

/** A cross section of a path deck. Distances are measured along the original polyline. */
export interface PathSectionMm {
  center: PointMm
  left: PointMm
  right: PointMm
  distanceMm: number
}

function deckSection(center: PointMm, distanceMm: number, nx: number, ny: number): PathSectionMm {
  return { center, distanceMm, left: { x: center.x + nx, y: center.y + ny }, right: { x: center.x - nx, y: center.y - ny } }
}

/** Drawing and picking share unrounded cross sections. Every division retains the bends it crosses. */
export function measurePathDeckMm(path: PathV2) {
  const points = path.centerlineMm.filter((point, i, all) => !i || point.x !== all[i - 1].x || point.y !== all[i - 1].y)
  if (points.length < 2 || path.widthMm <= 0) return
  const half = path.widthMm / 2
  const edges = points.slice(1).map((point, i) => {
    const dx = point.x - points[i].x
    const dy = point.y - points[i].y
    const length = Math.hypot(dx, dy)
    return { length, nx: -dy / length, ny: dx / length }
  })
  let lengthMm = 0
  const corners = points.map((point, i) => {
    const before = edges[Math.max(0, i - 1)]
    const after = edges[Math.min(i, edges.length - 1)]
    if (i) lengthMm += before.length
    // Bisect the turn so both legs share one edge. Limit the miter at switchbacks.
    const x = before.nx + after.nx
    const y = before.ny + after.ny
    const norm = Math.hypot(x, y)
    if (norm < 1e-6) return deckSection(point, lengthMm, half * after.nx, half * after.ny)
    const scale = half * Math.min(2 / norm, 2) / norm
    return deckSection(point, lengthMm, x * scale, y * scale)
  })
  function split(divisions: number): PathSectionMm[][] {
    const spans: PathSectionMm[][] = []
    let edgeIndex = 0
    let start = corners[0]
    for (let i = 1; i <= divisions; i++) {
      const endDistance = lengthMm * (i / divisions)
      const span = [start]
      while (corners[edgeIndex + 1].distanceMm < endDistance - 1e-7) span.push(corners[++edgeIndex])
      const a = corners[edgeIndex]
      const b = corners[edgeIndex + 1]
      if (Math.abs(b.distanceMm - endDistance) < 1e-7) {
        start = b
        edgeIndex++
      } else {
        const edge = edges[edgeIndex]
        const along = endDistance - a.distanceMm
        const t = along / edge.length
        const center = { x: a.center.x + (b.center.x - a.center.x) * t, y: a.center.y + (b.center.y - a.center.y) * t }
        const corner = t < 0.5 ? a : b
        const blend = Math.max(0, 1 - Math.min(along, edge.length - along) / Math.min(edge.length / 2, path.widthMm))
        const nx = edge.nx * half
        const ny = edge.ny * half
        start = deckSection(center, endDistance, nx + (corner.left.x - corner.center.x - nx) * blend,
          ny + (corner.left.y - corner.center.y - ny) * blend)
      }
      span.push(start)
      spans.push(span)
    }
    return spans
  }
  return { lengthMm, corners, split, fromElevationMm: path.fromElevationMm ?? path.elevationMm,
    toElevationMm: path.toElevationMm ?? path.elevationMm + 1200 }
}

export interface PropGlowV2 {
  color: string
  radiusMm: number
  intensity: number
  flicker?: number
}

export type TokenFootprintV2 = { mode: 'cells'; columns: number; rows: number }
  | { mode: 'physical'; widthMm: number; depthMm: number }

export interface MapTokenPoseV2 {
  id: Id
  name: string
  modelAssetId: Id
  textureAssetId: Id
  sizeMm: PropV2['sizeMm']
}

export interface MapTokenAppearanceV2 {
  poseId: Id
  poses: MapTokenPoseV2[]
  baseFootprintMm?: number
}

export interface MapTokenV2 {
  footprint: TokenFootprintV2
  /** A baked GLB carries its own metre scale and placement origin. */
  authoredScaleAndAnchor?: true
  /** GM editor snapshots reference baked visual assets for all available poses. */
  appearance?: MapTokenAppearanceV2
}

export interface PropV2 extends SpaceMembershipV2 {
  id: Id
  floorId: Id
  /** Optional explicit theme pack override. Omitted follows WorldDocumentV2.packId. */
  packId?: string
  layerId?: Id
  name: string
  nameOrigin?: PropNameOrigin
  category: PropCategory
  moduleKind?: PropModuleKindV2
  /** A mounted prop can keep its form and pose without retaining its host's ID. */
  pinnedMount?: 'wall' | 'door-post' | 'bridge-post'
  pinnedGrowth?: 'moss' | 'vine'
  /** Original free-standing pose, relative to the frozen fixture so a copy can be released in place. */
  mountSource?: {
    offsetMm: PointMm
    elevationOffsetMm: number
    rotationOffsetDeg: number
    sizeMm: PropV2['sizeMm']
    mirrored?: boolean
    scale?: number
  }
  autoJoin?: boolean
  bakedJoinGroup?: Id
  autoMount?: boolean
  autoVegetation?: boolean
  /** Center position in world mm. */
  positionMm: PointMm
  /** Base elevation off floor datum in mm (includes table/crate contact height). */
  elevationMm: number
  /** Depth from the waterline to the base in mm. Enables floating with an absolute base elevation. */
  waterDraftMm?: number
  /** World-axis offset from a lamp's absolute base to its bracket or suspension point. */
  fixtureOffsetMm?: WorldPointMm
  /** Intentional suspension. Elevation is absolute when enabled. */
  airborne?: true
  rotationDeg: number
  /** Reverse the instance's local depth axis. */
  mirrored?: boolean
  /** Physical footprint size in mm (width = local X, depth = local Y in 2D plan). */
  sizeMm: { width: number; depth: number; height: number }
  scale?: number
  /** Public procedural model variation, independent of this instance's ID and transform. */
  modelSeed?: number
  /** Explicit pack model or architecture asset ID (e.g. `fantasy-medieval:models/props-crate-apple.glb`). */
  packAssetId?: string | null
  /** Explicit non-negative variant index for the chosen pack model. */
  modelVariant?: number | null
  /** Sight blockers in integer millimetres relative to the prop centre, before scale and rotation. */
  sightlineSegmentsMm?: [PointMm, PointMm][]
  layer: 'ground' | 'object' | 'canopy'
  visibility: Visibility
  roomId?: Id
  isDecoration?: boolean
  /** Explicit public scenery may overlap a hidden room, but never bypass a player mask. */
  publicBackdrop?: true
  fluidContact?: FluidContactBankV2
  /** Optional Tier-B fallback volume kind & embedded 2D texture / GLB asset. */
  volumeKind?: PropVolumeKind
  textureAssetId?: Id
  sideTextureAssetId?: Id
  modelAssetId?: Id
  glow?: PropGlowV2 | null
  tint?: string | null
  token?: MapTokenV2
  extras?: Record<string, unknown>
}

export const PUBLIC_BACKDROP_CATEGORIES: readonly PropCategory[] = Object.freeze([
  'pine-tree', 'broadleaf-tree', 'willow-tree', 'dead-tree', 'shrub', 'fern', 'grass-tuft', 'flower-patch', 'fallen-log',
] as const)

/** These non-vegetation symbols are public scenery only in their generated form.
 * Never grant the same exemption to ordinary furniture or custom art. */
export const DISTRICT_SCENERY_NAMES = Object.freeze({
  boulder: '岩石', 'hay-bale': '干草垛', 'grain-sack': '粮袋', handcart: '手推车', 'wooden-fence': '木栅栏',
} as const)

function isGeneratedDistrictScenery(prop: PropV2) {
  return prop.nameOrigin === 'generated' && prop.layer === 'object' && prop.modelSeed !== undefined
    && Object.hasOwn(DISTRICT_SCENERY_NAMES, prop.category)
    && prop.name === DISTRICT_SCENERY_NAMES[prop.category as keyof typeof DISTRICT_SCENERY_NAMES]
    && prop.packAssetId === undefined && prop.fluidContact === undefined && prop.volumeKind === undefined
    && prop.mountSource === undefined && prop.pinnedMount === undefined && prop.pinnedGrowth === undefined
}

/** Space ownership is checked against the complete document during validation. */
export function isTrustedPublicBackdropProp(prop: PropV2): boolean {
  return prop.publicBackdrop === true && prop.visibility === 'public' && prop.isDecoration === true
    && (PUBLIC_BACKDROP_CATEGORIES.includes(prop.category) || isGeneratedDistrictScenery(prop))
    && (prop.nameOrigin === undefined || prop.nameOrigin === 'catalog' || prop.nameOrigin === 'generated')
    && prop.roomId === undefined && prop.token === undefined && prop.extras === undefined
    && prop.modelAssetId === undefined && prop.textureAssetId === undefined && prop.sideTextureAssetId === undefined
    && prop.glow === undefined && prop.sightlineSegmentsMm === undefined
    // A lamp module or fixture volume emits light even without an explicit glow.
    && prop.moduleKind === undefined
    && (prop.volumeKind === undefined || prop.volumeKind === 'tree')
}

export interface LightV2 extends SpaceMembershipV2 {
  id: Id
  floorId: Id
  layerId?: Id
  positionMm: PointMm
  elevationMm: number
  /** World-axis offset from the emitter to its physical fixture, without a host ID. */
  fixtureOffsetMm?: WorldPointMm
  airborne?: true
  color: string
  radiusMm: number
  intensity: number
  flicker?: number
  visibility: Visibility
  roomId?: Id
}

/** Draft and suspension are measured from an absolute base, as are landed and airborne poses. */
export function hasAbsolutePropElevation(prop: Pick<PropV2, 'airborne' | 'elevationMm' | 'supportElevationMm' | 'waterDraftMm' | 'fixtureOffsetMm'>): boolean {
  return prop.airborne === true || prop.waterDraftMm !== undefined || prop.fixtureOffsetMm !== undefined ||
    prop.supportElevationMm === prop.elevationMm
}

export interface PrivacyMaskV2 extends SpaceMembershipV2 {
  bottomElevationMm?: number
  topElevationMm?: number
  id: Id
  floorId: Id
  layerId?: Id
  polygonMm: PointMm[]
  /** When true, public room interiors are subtracted before rendering/export. */
  preservePublicRooms: boolean
}

export type NotePinTone = 'crimson' | 'amber' | 'cobalt' | 'emerald' | 'slate'
export type MapLetteringStyle = 'region' | 'river' | 'road' | 'landmark' | 'banner'

export interface NoteV2 extends SpaceMembershipV2 {
  id: Id
  floorId: Id
  layerId?: Id
  positionMm: PointMm
  title?: string
  text: string
  kind: 'note' | 'clue' | 'label'
  visibility: Visibility
  /** Optional numbered encounter pin badge (1..99), rendered as a brass/wax-seal medallion. */
  pinNumber?: number
  /** Visual color accent for numbered encounter pins. */
  pinTone?: NotePinTone
  /** Optional curved polyline path (world mm) for freehand river/road/region cartographic lettering. */
  curvePointsMm?: PointMm[]
  /** Typography hierarchy for cartographic map lettering. */
  labelStyle?: MapLetteringStyle
  /** Relative typography scale multiplier (0.5..3, default 1). */
  fontScale?: number
}

export type DecalKind =
  | 'bloodstain'
  | 'scorch'
  | 'floor-crack'
  | 'arcane-circle'
  | 'woven-rug'
  | 'footprints'
  | 'wagon-ruts'
  | 'rubble'
  | 'oil-puddle'
  | 'chalk-sigil'

export interface DecalV2 extends SpaceMembershipV2 {
  id: Id
  floorId: Id
  layerId?: Id
  kind: DecalKind
  positionMm: PointMm
  widthMm: number
  depthMm: number
  rotationDeg: number
  /** Visual opacity in [0.15, 1]. */
  opacity: number
  /** Optional CSS hex tint override (e.g. `#8b1e24`). */
  tint?: string
  /** Deterministic procedural variation seed. */
  seed: number
  visibility: Visibility
  label?: string
}

export interface EmbeddedAssetV2 {
  id: Id
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'model/gltf-binary'
  /** Data URL or object URL for browser runtime; omitted in pure metadata-only JSON. */
  dataUrl?: string
  pixelWidth?: number
  pixelHeight?: number
}

/** A GM bookmark for framing part of a floor. It never changes the floor or the tactical grid. */
export interface MapRegionV2 {
  id: Id
  name: string
  floorId: Id
  boundsMm: BoundsMm
}

/** Local X follows the road. Positive Y points to its right. */
export type StreetPatternPropV2 = Omit<PropV2, 'id' | 'floorId' | 'layerId' | 'visibility' | 'roomId' | 'token' | 'extras' | 'publicBackdrop'>

export interface StreetPatternHouseV2 {
  name: string
  /** Optional explicit theme pack override. Omitted follows WorldDocumentV2.packId. */
  packId?: string
  purpose: string
  rule: 'repeat' | 'unique'
  vary: boolean
  yardDepthMm: number
  positionMm: PointMm
  /** Outline, chimney and furniture relative to positionMm. */
  polygonMm: PointMm[]
  floorMaterial: MaterialCategory
  floorTextureAssetId?: Id
  wallStyle: WallStyleKind
  wallHeightMm: number
  wallThicknessMm: number
  roof: RoofSpecV2
  facade?: BuildingV2['facade']
  frontage?: Omit<FrontageV2, 'roof' | 'wallStyle'>
  openings: (Pick<OpeningV2, 'kind' | 'centerOffsetMm' | 'widthMm' | 'sillMm' | 'heightMm' | 'state' | 'locked'> &
    { edgeIndex: number })[]
  furniture: StreetPatternPropV2[]
}

export interface StreetPatternV2 {
  id: Id
  name: string
  lengthMm: number
  roadWidthMm: number
  roadMaterial: MaterialCategory
  lampSpacingMm: number
  houses: StreetPatternHouseV2[]
  scenery: { rule: 'repeat' | 'unique' | 'scatter'; prop: StreetPatternPropV2 }[]
}

export interface DistrictGenerationPacksV2 {
  buildings?: string
  props?: string
  surfaces?: string
}

/** Authored on an existing ground polygon. Binding keys are local to that ground, never to a building row. */
export type DistrictDomainV2 = { kind: 'ground'; areaId: Id } | {
  kind: 'outline'
  polygonMm: PointMm[]
  layerId?: Id
  visibility?: Visibility
  elevationMm?: number
  spaceId?: Id
}

export interface DistrictV2 {
  /** Keep the generation role even if the last canopy is erased or moved into another piece. */
  forestRole?: 'backdrop' | 'solid'
  /** Legacy worlds use areaId as their stable binding key. */
  id?: Id
  domain?: DistrictDomainV2
  originKey?: string
  areaId: Id
  floorId: Id
  anchorMm: PointMm
  kind: 'meadow' | 'forest' | 'village' | 'water' | 'farmland' | 'plateau'
  waterForm?: 'auto' | 'river' | 'lake'
  plateauHeightMm?: number
  seed: number
  density: number
  roadId?: Id
  roadAnchorMm?: PointMm
  pattern?: StreetPatternV2
  generationPacks?: DistrictGenerationPacksV2
  side: 'both' | 'left' | 'right'
  members: DistrictMemberV2[]
}

export type DistrictVNext = DistrictV2

export interface DistrictMemberV2 {
  /** Position at deletion, independent of later seed changes. */
  clearedAnchorMm?: PointMm
  seamHeld?: boolean
  seamEdgeMm?: [PointMm, PointMm]
  /** Foreign slots stay in their original namespace after a preserve transfer. */
  originKey?: string
  slot: string
  kind: 'prop' | 'room' | 'yard' | 'terrain' | 'escarpment' | 'path'
  /** Missing for a deliberately cleared slot. An automatic retreat leaves no binding. */
  entityId?: Id
  /** Do not allocate the retired object's ID to a different lot when reopening a smaller map. */
  clearedId?: Id
  pinned?: boolean
}

export interface WorldDocumentV2 {
  format: 'sceneweave-world'
  schemaVersion: 2
  id: Id
  name: string
  packId: string
  /** Older maps omit this field and use a 1 m square grid at the world origin. */
  grid?: TacticalGridV2
  environment: EnvironmentV2
  floors: FloorV2[]
  escarpments?: EscarpmentV2[]
  excavations?: TerrainExcavationV2[]
  enclosures?: EnclosureV2[]
  cameraViewpoints?: CameraViewpointV2[]
  opening3D?: Opening3DV2
  layers?: UserLayerV2[]
  assemblies?: AssemblyV2[]
  regions?: MapRegionV2[]
  districts?: DistrictV2[]
  relations?: WorldRelationsConfigV2
  buildings: BuildingV2[]
  rooms: RoomV2[]
  walls: WallV2[]
  terrainAreas: TerrainAreaV2[]
  paths: PathV2[]
  props: PropV2[]
  lights: LightV2[]
  privacyMasks: PrivacyMaskV2[]
  notes: NoteV2[]
  decals?: DecalV2[]
  assets: Record<Id, EmbeddedAssetV2>
  /** Per-plugin JSON payloads, keyed by a safe extension ID. */
  extensions?: Record<string, unknown>
  extras?: Record<string, unknown>
}

/** Audience-filtered mask polygon (outer ring + optional inner holes subtracted for public rooms). */
export interface ResolvedMaskPolygonV2 {
  id: Id
  floorId: Id
  outerMm: PointMm[]
  holesMm: PointMm[][]
}

/**
 * Pure audience-filtered view consumed by 2D renderers, Three.js 3D renderer, and all exporters.
 * When `audience === 'player'`, NO secret rooms, NO unrevealed secret openings, NO GM props/lights/notes
 * exist anywhere in this structure.
 */
export interface WorldViewV2 {
  sourceId: Id
  name: string
  packId: string
  audience: Audience
  grid?: TacticalGridV2
  environment: EnvironmentV2
  floor: FloorV2
  boundsMm: BoundsMm
  layers?: UserLayerV2[]
  buildings: BuildingV2[]
  rooms: RoomV2[]
  walls: WallV2[]
  terrainAreas: TerrainAreaV2[]
  paths: PathV2[]
  props: ResolvedPropV2[]
  lights: LightV2[]
  /** Resolved solid privacy masks (present only for `player` audience, or translucent overlay for `gm`). */
  privacyMasks: ResolvedMaskPolygonV2[]
  privacyVolumes?: ResolvedMaskVolumeV2[]
  escarpments?: EscarpmentV2[]
  excavations?: TerrainExcavationV2[]
  enclosures?: EnclosureV2[]
  spatialReferences?: { floorId: Id; polygonMm: PointMm[] }[]
  spills?: readonly DerivedSpillV2[]
  notes: NoteV2[]
  decals?: DecalV2[]
  assets: Record<Id, EmbeddedAssetV2>
  /** Player views contain only projections explicitly published by registered filters. */
  extensions?: Record<string, unknown>
  relations?: WorldRelationsConfigV2
  derivedRelations?: DerivedRelationsViewV2
}
