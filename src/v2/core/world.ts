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
export type RoofMode = 'exterior' | 'cutaway' | 'floor'
export type RoofStyle = 'gable' | 'hip' | 'flat' | 'none'
export type RoofMaterialKind = 'terracotta' | 'slate' | 'wood-shingle' | 'thatch' | 'stone'
export type WallStyleKind = 'tavern-masonry' | 'timber-cabin' | 'ruins-stone' | 'plaster-timber'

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
  // Fallback
  | 'generic'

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

export interface EnvironmentV2 {
  timeOfDay: TimeOfDay
  weather: WeatherKind
  artStyle2D: ArtStyle2D
  sunAzimuthDeg: number
  sunElevationDeg: number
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

export interface FloorV2 {
  id: Id
  name: string
  index: number
  elevationMm: number
  boundsMm: BoundsMm
  underlay?: FloorUnderlayV2
}

export interface RoofSpecV2 {
  style: RoofStyle
  material: RoofMaterialKind
  overhangMm: number
  pitchDeg: number
  ridgeAxis: 'auto' | 'x' | 'y'
  hasChimney?: boolean
  chimneyPositionMm?: PointMm
}

export interface BuildingV2 {
  id: Id
  floorId: Id
  name: string
  roomIds: Id[]
  wallStyle: WallStyleKind
  roof: RoofSpecV2
  visibility: Visibility
}

export interface RoomV2 {
  id: Id
  floorId: Id
  buildingId?: Id
  name: string
  purpose: string
  /** Ordered closed polygon vertices in integer millimetres. */
  polygonMm: PointMm[]
  elevationMm: number
  floorMaterial: MaterialCategory
  floorTextureAssetId?: Id
  visibility: Visibility
}

export interface OpeningV2 {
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
}

export interface WallV2 {
  id: Id
  floorId: Id
  buildingId?: Id
  startMm: PointMm
  endMm: PointMm
  thicknessMm: number
  heightMm: number
  elevationMm: number
  style: WallStyleKind
  /** Adjacent room IDs (0, 1 = exterior wall, 2 = interior shared wall). */
  roomIds: Id[]
  blocksSight: boolean
  blocksMovement: boolean
  openings: OpeningV2[]
}

export interface TerrainAreaV2 {
  id: Id
  floorId: Id
  kind: 'ground' | 'water'
  polygonMm: PointMm[]
  elevationMm: number
  priority: number
  material: MaterialCategory
  textureAssetId?: Id
  visibility: Visibility
}

export interface PathV2 {
  id: Id
  floorId: Id
  kind: 'road' | 'bridge'
  centerlineMm: PointMm[]
  widthMm: number
  elevationMm: number
  material: MaterialCategory
  visibility: Visibility
}

export interface PropGlowV2 {
  color: string
  radiusMm: number
  intensity: number
  flicker?: number
}

export interface PropV2 {
  id: Id
  floorId: Id
  name: string
  category: PropCategory
  /** Center position in world mm. */
  positionMm: PointMm
  /** Base elevation off floor datum in mm (includes table/crate contact height). */
  elevationMm: number
  rotationDeg: number
  /** Physical footprint size in mm (width = local X, depth = local Y in 2D plan). */
  sizeMm: { width: number; depth: number; height: number }
  scale?: number
  layer: 'ground' | 'object' | 'canopy'
  visibility: Visibility
  roomId?: Id
  isDecoration?: boolean
  /** Optional Tier-B fallback volume kind & embedded 2D texture / GLB asset. */
  volumeKind?: PropVolumeKind
  textureAssetId?: Id
  sideTextureAssetId?: Id
  modelAssetId?: Id
  glow?: PropGlowV2 | null
  tint?: string | null
  extras?: Record<string, unknown>
}

export interface LightV2 {
  id: Id
  floorId: Id
  positionMm: PointMm
  elevationMm: number
  color: string
  radiusMm: number
  intensity: number
  flicker?: number
  visibility: Visibility
  roomId?: Id
}

export interface PrivacyMaskV2 {
  id: Id
  floorId: Id
  polygonMm: PointMm[]
  /** When true, public room interiors are subtracted before rendering/export. */
  preservePublicRooms: boolean
}

export interface NoteV2 {
  id: Id
  floorId: Id
  positionMm: PointMm
  title?: string
  text: string
  kind: 'note' | 'clue' | 'label'
  visibility: Visibility
}

export interface EmbeddedAssetV2 {
  id: Id
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'model/gltf-binary'
  /** Data URL or object URL for browser runtime; omitted in pure metadata-only JSON. */
  dataUrl?: string
  pixelWidth?: number
  pixelHeight?: number
}

export interface WorldDocumentV2 {
  format: 'sceneweave-world'
  schemaVersion: 2
  id: Id
  name: string
  packId: string
  environment: EnvironmentV2
  floors: FloorV2[]
  buildings: BuildingV2[]
  rooms: RoomV2[]
  walls: WallV2[]
  terrainAreas: TerrainAreaV2[]
  paths: PathV2[]
  props: PropV2[]
  lights: LightV2[]
  privacyMasks: PrivacyMaskV2[]
  notes: NoteV2[]
  assets: Record<Id, EmbeddedAssetV2>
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
  environment: EnvironmentV2
  floor: FloorV2
  boundsMm: BoundsMm
  buildings: BuildingV2[]
  rooms: RoomV2[]
  walls: WallV2[]
  terrainAreas: TerrainAreaV2[]
  paths: PathV2[]
  props: PropV2[]
  lights: LightV2[]
  /** Resolved solid privacy masks (present only for `player` audience, or translucent overlay for `gm`). */
  privacyMasks: ResolvedMaskPolygonV2[]
  notes: NoteV2[]
  assets: Record<Id, EmbeddedAssetV2>
}
