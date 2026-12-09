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
  /** Omitted in older blueprints, which use the plinth stage. */
  stageMode?: StageMode3D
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

export interface FloorV2 {
  id: Id
  name: string
  index: number
  elevationMm: number
  boundsMm: BoundsMm
  underlay?: FloorUnderlayV2
  heightfield?: TerrainHeightfieldV2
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

/** GM workspace grouping and editing controls. Player privacy is resolved independently. */
export interface UserLayerV2 {
  id: Id
  name: string
  order: number
  visible: boolean
  locked: boolean
}

export interface RoomV2 {
  id: Id
  floorId: Id
  layerId?: Id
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
  layerId?: Id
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
  layerId?: Id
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
  layerId?: Id
  kind: 'road' | 'bridge' | 'stairs' | 'ramp'
  centerlineMm: PointMm[]
  widthMm: number
  elevationMm: number
  /** Stairs and ramps default to elevationMm at the start and elevationMm + 1200 at the end. */
  fromElevationMm?: number
  toElevationMm?: number
  /** Explicit tread count. A solid flight otherwise uses one riser per roughly 180 mm of rise. */
  stepCount?: number
  /** Optional side railings on stairs, ramps and bridges. */
  railing?: boolean
  material: MaterialCategory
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

export interface PropV2 {
  id: Id
  floorId: Id
  layerId?: Id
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
  /** Sight blockers in integer millimetres relative to the prop centre, before scale and rotation. */
  sightlineSegmentsMm?: [PointMm, PointMm][]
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
  layerId?: Id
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
  layerId?: Id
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
  layers?: UserLayerV2[]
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
  environment: EnvironmentV2
  floor: FloorV2
  boundsMm: BoundsMm
  layers?: UserLayerV2[]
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
  /** Player views contain only projections explicitly published by registered filters. */
  extensions?: Record<string, unknown>
}
