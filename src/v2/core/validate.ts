import { z } from 'zod'
import { propModuleKinds } from './relations/prop-types.js'
import { pointInPolygonMm } from './audience.js'
import {
  BUILDING_ATTACHMENT_KINDS,
  buildCirclePolygonMm,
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
  ROOF_STYLES,
} from './building-attributes.js'
import { streetPatternAssets } from './district.js'
import { cleanPointsMm, isSimplePolylineMm, isSimpleRingMm, MAX_BRUSH_WIDTH_MM, MIN_BRUSH_WIDTH_MM, polylineLengthMm } from './drawing.js'
import { resolveExtensionRegistry, type ExtensionOptions } from './extensions.js'
import { isFluidGuideInsideMm, MAX_FLUID_BANK_OVERRIDES, MAX_FLUID_CENTERLINE_POINTS, MAX_FLUID_POLYGON_POINTS, MAX_FLUID_WIDTH_POINTS } from './fluid.js'
import { MAX_NATURAL_STROKE_POINTS, MAX_NATURAL_STROKES, NATURAL_BIOMES, NATURAL_SEASONS } from './natural-surface.js'
import { packIdPattern, packModelPath } from './pack-assets.js'
import { assertEditKeys, assertSafeJsonKeys, cloneSafeJson, isSafeJsonKey } from './safe-json.js'
import { storeSnapshots } from './store-snapshots.js'
import { distancePointToSegmentMm, WALL_SNAP_MM } from './topology.js'
import { visualsSchema } from './visuals.js'
import { createPrivateSpaceTest } from './spatial/edits.js'
import { escarpmentsSchema, floatingShellSchema, groundSupportSchema, spatialElevation, spatialEnvironmentFields, spatialWorldFields } from './spatial/schema.js'
import { checkSpatialReferences, protectSpatialVersion } from './spatial/validation.js'
import { isTrustedPublicBackdropProp, MAX_TERRAIN_LANDFORM_RUNS, MAX_TERRAIN_LANDFORMS, OPENING_STYLE_KINDS,
  type Id, type OpeningAssetRefV2, type SurfaceAssetRefV2, type WorldDocumentV2,
} from './world.js'

export { assertSafeJsonKeys } from './safe-json.js'

const id = z.string().min(1)
const mm = z.number().int()
const pointMm = z.object({ x: mm, y: mm })
const signText = z.string().trim().min(1).max(48).regex(/^[^\r\n\t]+$/u)
const mapLabel = z.strictObject({
  name: signText,
  landmark: z.boolean().optional(),
  offsetMm: pointMm.optional(),
  curveAlongHost: z.boolean().optional(),
}).optional()
const streetAddress = z.strictObject({ streetId: id, number: signText.max(12) }).optional()
const ringMm = z.array(pointMm).min(3)
const visibility = z.enum(['public', 'gm'])
const extras = z.record(z.string(), z.json()).optional()
const wallStyle = z.enum(['tavern-masonry', 'timber-cabin', 'ruins-stone', 'plaster-timber', 'dungeon-stone', 'cavern-rock'])
const material = z.enum([
  'wood-floor', 'stone-floor', 'basalt-floor', 'dirt-floor', 'ground-grass', 'ground-moss',
  'ground-loam', 'ground-gravel', 'ground-rock', 'water-stream', 'path-gravel', 'path-cobble', 'bridge-timber',
])
const propCategory = z.enum([
  'trestle-table', 'watch-table', 'wooden-bench', 'stool', 'counter-kitchen', 'stove-masonry', 'bed',
  'barrel', 'open-cask', 'crate', 'grain-sack', 'cauldron', 'lantern', 'tableware', 'market-stall', 'anvil',
  'forge', 'tool-rack', 'pine-tree', 'broadleaf-tree', 'willow-tree', 'dead-tree', 'shrub', 'fern',
  'grass-tuft', 'flower-patch', 'boulder', 'fallen-log', 'tent', 'campfire', 'bedroll', 'trail-sign',
  'rucksack', 'map-roll', 'bridge-rail', 'sarcophagus', 'grave-slab', 'broken-statue', 'stone-altar',
  'brazier', 'candle-cluster', 'burial-urn', 'ceremony-basin', 'column-base', 'fallen-column', 'stone-bench',
  'rubble-pile', 'iron-cage', 'chain-ring', 'street-lamp', 'stone-well', 'handcart', 'notice-board',
  'wooden-fence', 'hay-bale', 'generic',
])
export const nameOriginSchema = z.enum(['catalog', 'generated', 'custom'])
export const districtGenerationPacksSchema = z.strictObject({ buildings: id.optional(), props: id.optional(), surfaces: id.optional() })
const onFloor = { id, floorId: id }
const layerable = { ...onFloor, layerId: id.optional(), spaceId: id.optional(), supportElevationMm: spatialElevation.optional() }
export const userLayerSchema = z.object({ id, name: z.string().min(1).max(80), order: mm, visible: z.boolean(), locked: z.boolean(), assemblyId: id.optional() })
const boundsMm = z.object({ x: mm, y: mm, width: mm.nonnegative(), height: mm.nonnegative() })
const mapRegionSchema = z.object({
  id, name: z.string().trim().min(1).max(100), floorId: id,
  boundsMm: boundsMm.extend({ width: mm.positive(), height: mm.positive() }),
})
const sceneryBindings = z.array(z.object({
  sourceId: id, localId: id.optional(), fingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(), layerId: id.optional(),
  footprintMode: z.enum(['cells', 'physical']).optional(), sourceFootprintMode: z.enum(['cells', 'physical']).optional(),
})).superRefine((bindings, ctx) => {
  const sources = new Set<string>(), instances = new Set<string>()
  for (const [index, binding] of bindings.entries()) {
    if (sources.has(binding.sourceId) || (binding.localId !== undefined && instances.has(binding.localId))) {
      ctx.addIssue({ code: 'custom', path: [index], message: 'Expected unique source and local scenery IDs' })
    }
    sources.add(binding.sourceId)
    if (binding.localId !== undefined) instances.add(binding.localId)
  }
})
const assemblySchema = z.object({
  id, name: z.string().min(1).max(100), floorId: id, anchorMm: pointMm,
  quarterTurns: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  editLayerId: id, parentId: id.optional(),
  source: z.object({ mapId: id, floorId: id, anchorMm: pointMm.optional(), updatedAt: mm.nonnegative().optional(),
    includeBaseGround: z.boolean().optional() }).optional(),
  scenery: z.object({ version: z.literal(1), props: sceneryBindings, notes: sceneryBindings }).optional(),
})

export const tacticalGridSchema = z.object({
  kind: z.enum(['square', 'none', 'hex']), sizeMm: mm.positive(), originMm: pointMm, unit: z.enum(['m', 'ft', 'cell']),
})

const weatheringSchema = z.enum(['clean', 'lived-in', 'weathered', 'ruined'])

export const environmentSchema = z.object({
  ...spatialEnvironmentFields,
  timeOfDay: z.enum(['dawn', 'noon', 'dusk', 'night']),
  weather: z.enum(['clear', 'rain', 'snow', 'fog']),
  mood: z.enum(['bright', 'warm', 'grim', 'night']).optional(),
  lookStyle: z.enum(['miniature', 'monumental']).optional(),
  weathering: weatheringSchema.optional(),
  artStyle2D: z.enum(['original', 'handDrawn', 'tea', 'lineArt']),
  sunAzimuthDeg: z.number(),
  sunElevationDeg: z.number(),
  stageMode: z.enum(['plinth', 'landscape']).optional(),
  visuals3D: visualsSchema.optional(),
})

const underlaySchema = z.object({
  assetId: id, boundsMm: z.object({ x: mm, y: mm, width: mm.positive(), height: mm.positive() }),
  opacity: z.number().min(0).max(1), locked: z.boolean().optional(), visibility: visibility.optional(),
})
// Copy once into an owned, dense array. Check integers together with the
// run bounds below instead of allocating a schema result for every sample.
const terrainRuns = z.custom<number[]>(value =>
  Array.isArray(value) && value.length >= 2 && value.length <= 2 * 257 * 257
).transform(input => {
  const runs = new Array<number>(input.length)
  for (let i = 0; i < runs.length; i++) runs[i] = input[i]
  return runs
})
const heightfieldGridSchema = z.strictObject({
  originMm: pointMm, cellSizeMm: mm.min(250).max(10000), cols: mm.min(2).max(257), rows: mm.min(2).max(257),
  rleMm: terrainRuns,
})

function validTerrainRuns({ rleMm, cols, rows }: z.infer<typeof heightfieldGridSchema>, limit: number) {
  const size = cols * rows
  if (rleMm.length % 2 || rleMm.length > 2 * size) return false
  let total = 0
  for (let i = 0; i < rleMm.length; i += 2) {
    const count = rleMm[i], elevation = rleMm[i + 1]
    if (!Number.isSafeInteger(count) || !Number.isSafeInteger(elevation) || count <= 0 || Math.abs(elevation) > limit) return false
    total += count
    if (total > size) return false
  }
  return total === size
}

export const terrainHeightfieldSchema = heightfieldGridSchema.refine(grid => validTerrainRuns(grid, 50_000),
  { path: ['rleMm'], message: 'Expected positive runs with elevations in [-50000, 50000] covering every grid vertex' })

const terrainLandformShape = {
  id, centerMm: pointMm, radiusMm: mm.min(25).max(100_000), hardness: z.number().min(0).max(1),
  falloff: z.enum(['smooth', 'linear', 'sharp']),
  contribution: heightfieldGridSchema.refine(grid => validTerrainRuns(grid, 100_000), { path: ['rleMm'], message: 'Invalid terrain changes' }),
}

export const terrainLandformSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...terrainLandformShape, kind: z.literal('hill'), heightMm: mm.min(0).max(100_000) }),
  z.strictObject({ ...terrainLandformShape, kind: z.literal('plateau'), targetElevationMm: mm.min(-50_000).max(50_000),
    softCore: z.boolean().optional() }),
])

const terrainLandformsSchema = z.array(terrainLandformSchema).max(MAX_TERRAIN_LANDFORMS).refine(list => {
  const ids = new Set(list.map(item => item.id))
  return ids.size === list.length && list.reduce((n, item) => n + item.contribution.rleMm.length, 0) <= MAX_TERRAIN_LANDFORM_RUNS
}, 'Duplicate terrain landform or too many stored terrain changes')

const naturalFraction = z.number().min(0).max(1)
const naturalColor = z.string().regex(/^#[\da-f]{6}$/i)
const naturalBiome = z.enum(NATURAL_BIOMES)
const naturalStroke = {
  pointsMm: z.array(z.strictObject({ x: mm, y: mm })).min(1).max(MAX_NATURAL_STROKE_POINTS),
  radiusMm: mm.min(25).max(100000), strength: naturalFraction,
}
export const naturalSurfaceSchema = z.strictObject({
  enabled: z.boolean().optional(), biome: naturalBiome, season: z.enum(NATURAL_SEASONS), seed: mm.min(0).max(2147483647),
  wear: naturalFraction, wetness: naturalFraction,
  grass: z.strictObject({
    density: naturalFraction, heightMm: mm.min(10).max(2000), rootColor: naturalColor, tipColor: naturalColor,
    windStrength: naturalFraction, windAngleDeg: z.number().min(0).max(360), gust: naturalFraction,
    sheen: naturalFraction, clumping: naturalFraction, bend: naturalFraction, radiusMm: mm.min(100).max(5000),
    recoverySec: z.number().min(0).max(30),
  }),
  strokes: z.array(z.discriminatedUnion('kind', [
    z.strictObject({ ...naturalStroke, kind: z.literal('biome'), biome: naturalBiome }),
    z.strictObject({ ...naturalStroke, kind: z.enum(['wear', 'wetness', 'grass']), value: naturalFraction }),
    z.strictObject({ ...naturalStroke, kind: z.enum(['erase', 'lock', 'unlock']) }),
  ])).max(MAX_NATURAL_STROKES),
})

export const environmentPaintSchema = z.array(z.strictObject({
  ...naturalStroke, channel: z.enum(['fog', 'shelter', 'light']), erase: z.boolean(),
  softness: naturalFraction, visibility: z.enum(['public', 'gm']),
})).max(MAX_NATURAL_STROKES)

const floorSchema = z.object({
  visibility: visibility.optional(), terrainDomain: z.enum(['continuous', 'patches', 'none']).optional(), surfaceHostFloorId: id.optional(),
  id, name: z.string(), index: mm, elevationMm: mm, boundsMm, underlay: underlaySchema.optional(),
  heightfield: terrainHeightfieldSchema.optional(), terrainLandforms: terrainLandformsSchema.optional(),
  floatingShell: floatingShellSchema.optional(),
  implicitWaterLevel: z.enum(['inset', 'bed']).optional(),
  nature: naturalSurfaceSchema.optional(), environmentPaint: environmentPaintSchema.optional(),
  subterraneanBackdrop: z.boolean().optional(),
})

export const packIdSchema = z.string().regex(packIdPattern)

export const surfaceAssetRefSchema = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('pack'), packId: packIdSchema, surfaceKey: z.string().min(1), tileSizeMm: mm.positive().optional() }),
  z.strictObject({ source: z.literal('embedded'), assetId: id, tileSizeMm: mm.positive().optional() }),
])

export const openingStyleKindSchema = z.enum(OPENING_STYLE_KINDS)

export const openingAssetRefSchema = z.discriminatedUnion('source', [
  z.strictObject({
    source: z.literal('pack'),
    packId: packIdSchema,
    frameFile: z.string().regex(packModelPath).optional(),
    leafFile: z.string().regex(packModelPath).optional(),
    windowFile: z.string().regex(packModelPath).optional(),
    shutterFile: z.string().regex(packModelPath).optional(),
  }),
  z.strictObject({
    source: z.literal('embedded'),
    modelAssetId: id.optional(),
    textureAssetId: id.optional(),
  }),
])

export const facadeStyleKindSchema = z.enum(FACADE_STYLES)
export const buildingAttachmentKindSchema = z.enum(BUILDING_ATTACHMENT_KINDS)
export const buildingStoreysSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
])

export const roundTowerSpecSchema = z.strictObject({
  centerMm: pointMm,
  radiusMm: mm.min(MIN_ROUND_TOWER_RADIUS_MM).max(MAX_ROUND_TOWER_RADIUS_MM),
  segments: mm.min(MIN_ROUND_TOWER_SEGMENTS).max(MAX_ROUND_TOWER_SEGMENTS).optional(),
  phaseDeg: z.number().min(0).lt(360).optional(),
})

const storeySectionSchema = z.strictObject({
  sourceRoomId: id.optional(),
  storeyNumber: buildingStoreysSchema,
  storeys: buildingStoreysSchema,
  heightMm: mm.min(MIN_STOREY_HEIGHT_MM).max(MAX_STOREY_HEIGHT_MM),
  hasRoof: z.boolean(),
}).refine(section => section.storeyNumber + section.storeys <= 7, 'Storey section exceeds the sixth storey')

export const buildingAttachmentsSchema = z.strictObject({
  chimney: z.boolean().optional(),
  chimneyStyle: z.enum(['stone', 'brick', 'industrial']).optional(),
  dormers: z.enum(['none', 'auto', 'dense']).optional(),
  flowerboxes: z.boolean().optional(),
  flowerTone: z.enum(['warm', 'wild', 'ivory', 'herbs']).optional(),
  ivy: z.enum(['none', 'light', 'lush']).optional(),
  doorLantern: z.boolean().optional(),
  awning: z.boolean().optional(),
  balcony: z.boolean().optional(),
  towerPennant: z.boolean().optional(),
  pennantColor: z.string().min(1).max(32).optional(),
})

export const buildingFaceOverrideSchema = z.strictObject({
  facadeStyle: facadeStyleKindSchema.optional(),
  wallStyle: wallStyle.optional(),
  windowSpacingMm: mm.min(MIN_WINDOW_SPACING_MM).max(MAX_WINDOW_SPACING_MM).optional(),
  flowerboxes: z.boolean().optional(),
  ivy: z.enum(['none', 'light', 'lush']).optional(),
  awning: z.boolean().optional(),
  balcony: z.boolean().optional(),
  tint: z.string().min(1).max(32).optional(),
})

export const buildingAttachmentOverrideSchema = z.strictObject({
  id,
  kind: buildingAttachmentKindSchema,
  edgeIndex: mm.nonnegative().max(1024).optional(),
  alongRatio: z.number().min(0).max(1).optional(),
  positionMm: pointMm.optional(),
  offsetMm: mm.min(-10000).max(10000).optional(),
  deleted: z.boolean().optional(),
  pinned: z.boolean().optional(),
  color: z.string().min(1).max(32).optional(),
  style: z.string().min(1).max(64).optional(),
})

const safeNumericEdgeKey = z.string().regex(/^(0|[1-9]\d{0,3})$/)
const buildingRoomOverrideFields = {
  saltboxSide: z.union([z.literal(-1), z.literal(1)]).optional(),
  mirroredX: z.boolean().optional(),
  mirroredY: z.boolean().optional(),
  faceOverrides: z.record(safeNumericEdgeKey, buildingFaceOverrideSchema)
    .refine(record => Object.keys(record).length <= MAX_BUILDING_FACE_OVERRIDES, {
      message: `Expected at most ${MAX_BUILDING_FACE_OVERRIDES} face overrides`,
    })
    .optional(),
  attachmentOverrides: z.array(buildingAttachmentOverrideSchema)
    .max(MAX_BUILDING_ATTACHMENT_OVERRIDES)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, 'Expected unique attachment override IDs')
    .optional(),
}

export const buildingProfileSchema = z.strictObject({
  storeys: buildingStoreysSchema.optional(),
  storeyHeightMm: mm.min(MIN_STOREY_HEIGHT_MM).max(MAX_STOREY_HEIGHT_MM).optional(),
  facadeStyle: facadeStyleKindSchema.optional(),
  windowSpacingMm: mm.min(MIN_WINDOW_SPACING_MM).max(MAX_WINDOW_SPACING_MM).optional(),
  attachments: buildingAttachmentsSchema.optional(),
  ...buildingRoomOverrideFields,
  roomOverrides: z.record(id, z.strictObject(buildingRoomOverrideFields)).optional(),
})

export const roofSchema = z.object({
  style: z.enum(ROOF_STYLES),
  material: z.enum(['terracotta', 'slate', 'wood-shingle', 'thatch', 'stone']),
  surfaceAssetRef: surfaceAssetRefSchema.nullish(),
  overhangMm: mm.nonnegative(),
  pitchDeg: z.number().min(0).max(90),
  ridgeAxis: z.enum(['auto', 'x', 'y']),
  hasChimney: z.boolean().optional(),
  chimneyPositionMm: pointMm.optional(),
})

const buildingSchema = z.object({
  ...onFloor, packId: id.optional(), name: z.string(), roomIds: z.array(id), wallStyle, roof: roofSchema, visibility,
  facade: z.strictObject({ seed: z.number().int().min(0).max(0xffffffff), weathering: z.number().min(0).max(1) }).optional(),
  profile: buildingProfileSchema.optional(),
})
export const frontageSchema = z.strictObject({
  storeys: buildingStoreysSchema,
  roofTone: z.enum(['clay', 'ochre', 'slate', 'teal', 'sage', 'plum']),
  terrace: z.enum(['open', 'garden', 'stairs', 'planters']).optional(),
  facadeSeed: z.number().int().min(0).max(0xffffffff).optional(),
  wallStyle, roof: roofSchema,
})
export const roomFusionModeSchema = z.enum(['open-merge', 'party-door', 'exterior-only'])

export const worldRelationsConfigSchema = z.strictObject({
  enabled: z.boolean(),
  spatialVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  districtCrossings: z.literal(false).optional(),
  autoBridge: z.boolean().optional(),
  autoArchway: z.boolean().optional(),
  autoRoadDoor: z.boolean().optional(),
  autoSlopeStairs: z.boolean().optional(),
  autoRoomFusion: z.boolean().optional(),
  autoWallClip: z.boolean().optional(),
  autoRoadMerge: z.boolean().optional(),
  autoSlopeFoundation: z.boolean().optional(),
  autoPropJoin: z.boolean().optional(),
  autoMount: z.boolean().optional(),
  autoWaterMerge: z.boolean().optional(),
  autoWaterfront: z.boolean().optional(),
  autoVegetation: z.boolean().optional(),
})

export const autoDoorIntentSchema = z.strictObject({
  style: openingStyleKindSchema.optional(),
  packId: packIdSchema.optional(),
  assetRef: openingAssetRefSchema.nullish(),
  widthMm: mm.positive().max(20000).optional(),
  heightMm: mm.positive().max(20000).optional(),
  sillMm: mm.nonnegative().max(5000).optional(),
  hingeSide: z.enum(['left', 'right']).optional(),
  swingDirection: z.enum(['inward', 'outward']).optional(),
})

export const autoArchIntentSchema = z.strictObject({
  style: openingStyleKindSchema.optional(),
  packId: packIdSchema.optional(),
  assetRef: openingAssetRefSchema.nullish(),
  widthMm: mm.positive().max(20000).optional(),
  heightMm: mm.positive().max(20000).optional(),
  lowFenceHeightMm: mm.min(200).max(3000).optional(),
})

export const autoBridgeIntentSchema = z.strictObject({
  material: material.optional(),
  surfaceAssetRef: surfaceAssetRefSchema.nullish(),
  packId: packIdSchema.optional(),
  railing: z.boolean().optional(),
  widthDeltaMm: mm.min(-500).max(2000).optional(),
})

export const autoStairIntentSchema = z.strictObject({
  material: material.optional(),
  surfaceAssetRef: surfaceAssetRefSchema.nullish(),
  packId: packIdSchema.optional(),
  railing: z.boolean().optional(),
  slopeThreshold: z.number().min(0.05).max(2.0).optional(),
})

const pinnedRelationKeysSchema = z.array(z.string().min(1).max(160)).max(128)

const roomSchema = z.object({
  mapLabel, address: streetAddress,
  ...layerable, packId: id.optional(), buildingId: id.optional(), name: z.string(), purpose: z.string(), polygonMm: ringMm,
  holesMm: z.array(ringMm).max(32).optional(),
  carveKind: z.enum(['room', 'dungeon', 'cavern']).optional(),
  footprintKind: z.enum(['polygon', 'circle']).optional(),
  tower: roundTowerSpecSchema.optional(),
  storeySection: storeySectionSchema.optional(),
  elevationMm: mm, floorMaterial: material, floorTextureAssetId: id.optional(),
  surfaceAssetRef: surfaceAssetRefSchema.nullish(), visibility,
  frontage: frontageSchema.optional(),
  fusionMode: roomFusionModeSchema.optional(),
  autoDoor: z.boolean().optional(),
  autoWaterfront: z.boolean().optional(),
  bakedWaterGroup: id.optional(),
  autoDoorIntent: autoDoorIntentSchema.optional(),
  pinnedAutoDoor: z.boolean().optional(),
}).superRefine((room, ctx) => {
  const ring = room.polygonMm
  if (room.footprintKind !== 'circle' && !room.tower) return
  if (room.footprintKind === 'circle' && room.tower) {
    const tower = room.tower
    const first = ring[0]
    const phaseDeg = tower.phaseDeg ?? (first ? Math.atan2(first.y - tower.centerMm.y, first.x - tower.centerMm.x) * 180 / Math.PI : 0)
    try {
      const projection = buildCirclePolygonMm(tower.centerMm, tower.radiusMm, tower.segments, phaseDeg)
      const matched = (points: typeof ring, outline: typeof ring) => points.every(point => outline.some((a, i) =>
        distancePointToSegmentMm(point, a, outline[(i + 1) % outline.length]).distMm <= WALL_SNAP_MM + 2))
      if (matched(ring, projection) && matched(projection, ring)) return
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
    }
  }
  ctx.addIssue({ code: 'custom', path: ['tower'], message: '圆塔参数与房间轮廓不一致' })
})
const pinnedSource = z.strictObject({ kind: z.enum(['path', 'room', 'wall']), id, key: z.string().min(1).max(160), bakedWaterGroup: id.optional() })
export const openingSchema = z.object({
  pinnedSource: pinnedSource.optional(),
  id, wallId: id, kind: z.enum(['door', 'window']), centerOffsetMm: z.number().nonnegative(),
  widthMm: mm.positive(), sillMm: mm.nonnegative(), heightMm: mm.positive(),
  state: z.enum(['open', 'closed']), locked: z.boolean(), secret: z.boolean(), revealed: z.boolean(),
  name: z.string().optional(),
  style: openingStyleKindSchema.optional(),
  packId: packIdSchema.optional(),
  assetRef: openingAssetRefSchema.nullish(),
  hingeSide: z.enum(['left', 'right']).optional(),
  swingDirection: z.enum(['inward', 'outward']).optional(),
  blocksSight: z.boolean().optional(),
  blocksMovement: z.boolean().optional(),
  gmNote: z.string().optional(),
})
const wallSchema = z.object({
  ...layerable, packId: id.optional(), buildingId: id.optional(), startMm: pointMm, endMm: pointMm,
  thicknessMm: mm.positive(), heightMm: mm.positive(), elevationMm: mm, style: wallStyle,
  surfaceAssetRef: surfaceAssetRefSchema.nullish(),
  roomIds: z.array(id), blocksSight: z.boolean(), blocksMovement: z.boolean(), openings: z.array(openingSchema),
  autoArchway: z.boolean().optional(),
  autoArchIntent: autoArchIntentSchema.optional(),
  autoWallClip: z.boolean().optional(),
  pinnedRelationKeys: pinnedRelationKeysSchema.optional(),
}).superRefine((wall, ctx) => {
  const length = Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y)
  if (length === 0) ctx.addIssue({ code: 'custom', path: ['endMm'], message: 'Wall must have distinct endpoints' })
  wall.openings.forEach((opening, index) => {
    if (opening.wallId !== wall.id) {
      ctx.addIssue({ code: 'custom', path: ['openings', index, 'wallId'], message: 'Opening must reference its containing wall' })
    }
    const halfWidth = opening.widthMm / 2
    if (opening.centerOffsetMm - halfWidth < 0 || opening.centerOffsetMm + halfWidth > length + 1e-6) {
      ctx.addIssue({ code: 'custom', path: ['openings', index, 'centerOffsetMm'], message: 'Opening must fit on its wall' })
    }
  })
})
const fluidContactBank = z.enum(['soil', 'sand', 'rock', 'wood', 'masonry', 'metal'])
const fluidBank = z.enum([...fluidContactBank.options, 'auto', 'open'])
const fluidRatio = z.number().min(0).max(1)
const fluidBankWidth = mm.min(0).max(6000)
const fluidWidth = mm.min(MIN_BRUSH_WIDTH_MM).max(MAX_BRUSH_WIDTH_MM)
const fluidBankAnchor = z.strictObject({
  pointMm, outwardMm: pointMm.refine(({ x, y }) => {
    const length = Math.hypot(x, y)
    return length >= 990 && length <= 1010
  }, 'Expected an outward unit vector scaled to 1000'),
  guideDistanceMm: mm.nonnegative().optional(), guideSide: z.union([z.literal(-1), z.literal(1)]).optional(),
})
const fluidBankOverride = z.strictObject({
  start: fluidBankAnchor, end: fluidBankAnchor, lengthMm: mm.positive(), patch: z.strictObject({
    bank: fluidBank.optional(), hard: z.boolean().optional(), decorative: z.boolean().optional(),
    bankWidthMm: fluidBankWidth.optional(), wetness: fluidRatio.optional(),
  }),
})
export const fluidSettingsSchema = z.strictObject({
  liquid: z.enum(['water', 'coolant', 'lava']), mode: z.enum(['still', 'river', 'canal']), bank: fluidBank,
  surfaceElevationMm: mm.optional(), depthMm: mm.min(1).max(100_000).optional(),
  centerlineMm: z.array(pointMm).min(2).max(MAX_FLUID_CENTERLINE_POINTS).optional(), reversed: z.boolean().optional(),
  footprint: z.literal('stroke').optional(), widthMm: fluidWidth.optional(),
  widthPoints: z.array(z.strictObject({ distanceMm: mm.nonnegative(), widthMm: fluidWidth })).max(MAX_FLUID_WIDTH_POINTS).optional(),
  speedMmPerSec: mm.min(0).max(10_000).optional(), bankWidthMm: fluidBankWidth.optional(),
  bankOverrides: z.array(fluidBankOverride).max(MAX_FLUID_BANK_OVERRIDES).optional(),
  opacity: fluidRatio.optional(), bedMaterial: material.optional(), erosion: fluidRatio.optional(), wetness: fluidRatio.optional(),
  ripple: fluidRatio.optional(), glint: fluidRatio.optional(), foam: fluidRatio.optional(), decorationDensity: fluidRatio.optional(),
  seed: mm.min(0).max(0xffffffff).optional(), styleVersion: z.literal(1).optional(),
}).superRefine((fluid, ctx) => {
  const { centerlineMm, footprint, widthPoints } = fluid
  if ((footprint === 'stroke' && !centerlineMm) || (centerlineMm && centerlineMm.length <= MAX_FLUID_CENTERLINE_POINTS && !isSimplePolylineMm(centerlineMm))) {
    ctx.addIssue({ code: 'custom', path: ['centerlineMm'], message: 'Expected a simple fluid guide with distinct points' })
  }
  if (widthPoints?.length && centerlineMm && centerlineMm.length <= MAX_FLUID_CENTERLINE_POINTS) {
    const lengthMm = Math.round(polylineLengthMm(centerlineMm))
    if (footprint !== 'stroke' || widthPoints.some((point, i) => point.distanceMm > lengthMm
      || (i > 0 && point.distanceMm <= widthPoints[i - 1].distanceMm))) {
      ctx.addIssue({ code: 'custom', path: ['widthPoints'], message: 'Expected ordered, unique width stations along a brush guide' })
    }
  } else if (widthPoints?.length) {
    ctx.addIssue({ code: 'custom', path: ['widthPoints'], message: 'Width stations require a brush guide' })
  }
})

const terrainSchema = z.object({
  groundSupport: groundSupportSchema.optional(),
  mapLabel,
  townSurface: z.boolean().optional(),
  ...layerable, packId: id.optional(), kind: z.enum(['ground', 'water']), polygonMm: ringMm, elevationMm: mm,
  priority: mm, material, textureAssetId: id.optional(), surfaceAssetRef: surfaceAssetRefSchema.nullish(),
  visibility, fluid: fluidSettingsSchema.optional(), fluidContact: fluidContactBank.optional(),
  furrowAngleDeg: z.number().finite().optional(), autoCrossings: z.boolean().optional(),
  autoWaterMerge: z.boolean().optional(),
  bakedWaterGroup: id.optional(),
}).superRefine((area, ctx) => {
  if (area.kind === 'ground') {
    if (area.autoCrossings !== undefined) ctx.addIssue({ code: 'custom', path: ['autoCrossings'], message: 'Crossings require water' })
    if (area.fluid) ctx.addIssue({ code: 'custom', path: ['fluid'], message: 'Fluid settings require a liquid area' })
    return
  }
  if (area.furrowAngleDeg !== undefined) ctx.addIssue({ code: 'custom', path: ['furrowAngleDeg'], message: 'Furrows require a ground area' })
  if (area.groundSupport) ctx.addIssue({ code: 'custom', path: ['groundSupport'], message: '水面不能独立生成岩底' })
  if (area.fluidContact) ctx.addIssue({ code: 'custom', path: ['fluidContact'], message: 'Contact material requires a solid surface' })
  if (area.polygonMm.length > MAX_FLUID_POLYGON_POINTS || !isSimpleRingMm(cleanPointsMm(area.polygonMm, true), 1)) {
    ctx.addIssue({ code: 'custom', path: ['polygonMm'], message: `Expected a simple water polygon with at most ${MAX_FLUID_POLYGON_POINTS} vertices` })
  } else if (area.fluid?.centerlineMm && !isFluidGuideInsideMm(area.fluid.centerlineMm, area.polygonMm)) {
    ctx.addIssue({ code: 'custom', path: ['fluid', 'centerlineMm'], message: 'Fluid guide must stay inside the water polygon' })
  }
  if (area.fluid?.surfaceElevationMm !== undefined && Math.abs(area.fluid.surfaceElevationMm - area.elevationMm) > 100_000) {
    ctx.addIssue({ code: 'custom', path: ['fluid', 'surfaceElevationMm'], message: 'Fluid surface must be within 100 metres of its physical terrain elevation' })
  }
})
const pathSchema = z.object({
  mapLabel,
  bridgeProfile: z.enum(['jetty', 'arch']).optional(),
  pinnedSource: pinnedSource.optional(),
  townSurface: z.boolean().optional(),
  ...layerable, packId: id.optional(), kind: z.enum(['road', 'bridge', 'stairs', 'ramp']), centerlineMm: z.array(pointMm).min(2),
  widthMm: mm.positive(), elevationMm: mm, fromElevationMm: mm.optional(), toElevationMm: mm.optional(),
  stairConnection: z.strictObject({ fromRoomId: id, toRoomId: id }).optional(),
  stepCount: mm.min(2).max(64).optional(), railing: z.boolean().optional(), material,
  surfaceAssetRef: surfaceAssetRefSchema.nullish(), visibility,
  autoBridge: z.boolean().optional(),
  autoBridgeIntent: autoBridgeIntentSchema.optional(),
  autoStairs: z.boolean().optional(),
  autoStairIntent: autoStairIntentSchema.optional(),
  pinnedRelationKeys: pinnedRelationKeysSchema.optional(),
}).refine(path => !path.stairConnection || (path.kind === 'stairs' && path.stairConnection.fromRoomId !== path.stairConnection.toRoomId
  && (path.toElevationMm ?? 0) > (path.fromElevationMm ?? path.elevationMm)), 'Expected an ascending stair with distinct rooms')
const glow = z.object({
  color: z.string(), radiusMm: mm.nonnegative(), intensity: z.number().nonnegative(), flicker: z.number().nonnegative().optional(),
})

const propSizeMm = z.object({ width: mm.positive(), depth: mm.positive(), height: mm.nonnegative() })
export const tokenFootprintSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('cells'), columns: mm.positive(), rows: mm.positive() }),
  z.object({ mode: z.literal('physical'), widthMm: mm.positive(), depthMm: mm.positive() }),
])
export const mapTokenAppearanceSchema = z.object({
  poseId: id,
  poses: z.array(z.object({ id, name: z.string().min(1).max(80), modelAssetId: id, textureAssetId: id, sizeMm: propSizeMm })).min(1).max(32),
  baseFootprintMm: mm.positive().optional(),
}).refine(({ poseId, poses }) => new Set(poses.map(pose => pose.id)).size === poses.length && poses.some(pose => pose.id === poseId),
  { path: ['poseId'], message: 'Expected an active pose and unique pose IDs' })
const mapTokenSchema = z.object({
  footprint: tokenFootprintSchema, authoredScaleAndAnchor: z.literal(true).optional(), appearance: mapTokenAppearanceSchema.optional(),
})

const fixtureOffsetMm = pointMm.extend({ elevationMm: mm }).strict().optional()
const propFields = z.object({
  moduleKind: z.enum(propModuleKinds).optional(),
  pinnedMount: z.enum(['wall', 'door-post', 'bridge-post']).optional(),
  pinnedGrowth: z.enum(['moss', 'vine']).optional(),
  mountSource: z.strictObject({
    offsetMm: pointMm.strict(), elevationOffsetMm: mm, rotationOffsetDeg: z.number(), sizeMm: propSizeMm.strict(),
    mirrored: z.boolean().optional(), scale: z.number().positive().optional(),
  }).optional(),
  autoJoin: z.boolean().optional(),
  bakedJoinGroup: id.optional(),
  autoMount: z.boolean().optional(),
  autoVegetation: z.boolean().optional(),
  ...layerable, packId: id.optional(), name: z.string(), nameOrigin: nameOriginSchema.optional(), category: propCategory, positionMm: pointMm, elevationMm: mm, airborne: z.literal(true).optional(), rotationDeg: z.number(),
  sizeMm: propSizeMm, scale: z.number().positive().optional(), waterDraftMm: mm.nonnegative().optional(), fixtureOffsetMm,
  mirrored: z.boolean().optional(),
  modelSeed: z.number().int().min(0).max(0xffffffff).optional(),
  packAssetId: z.string().min(1).nullish(),
  modelVariant: mm.nonnegative().nullish(),
  sightlineSegmentsMm: z.array(z.tuple([pointMm, pointMm]).refine(([a, b]) => a.x !== b.x || a.y !== b.y,
    { message: 'Sightline endpoints must be distinct' })).max(32).optional(),
  layer: z.enum(['ground', 'object', 'canopy']), visibility, roomId: id.optional(), isDecoration: z.boolean().optional(), fluidContact: fluidContactBank.optional(),
  volumeKind: z.enum(['flat', 'box', 'table', 'seat', 'round', 'rock', 'tree', 'tent', 'rail', 'lamp']).optional(),
  textureAssetId: id.optional(), sideTextureAssetId: id.optional(), modelAssetId: id.optional(),
  glow: glow.nullish(), tint: z.string().nullish(), token: mapTokenSchema.optional(), extras,
})

export const propSchema = propFields.extend({
  publicBackdrop: z.literal(true).optional(),
}).refine(prop => !prop.publicBackdrop || isTrustedPublicBackdropProp(prop),
  { path: ['publicBackdrop'], message: '公开背景仅限无房间归属、无自定义内容的公开景观装饰' })

const lightSchema = glow.extend({ ...layerable, positionMm: pointMm, elevationMm: mm, fixtureOffsetMm, airborne: z.literal(true).optional(), visibility, roomId: id.optional() })
const maskSchema = z.object({
  ...layerable, polygonMm: ringMm, preservePublicRooms: z.boolean(),
  bottomElevationMm: spatialElevation.optional(), topElevationMm: spatialElevation.optional(),
}).refine(mask => mask.bottomElevationMm === undefined ? mask.topElevationMm === undefined
  : mask.topElevationMm !== undefined && mask.topElevationMm > mask.bottomElevationMm, '遮罩需同时设置底部和顶部，顶部必须高于底部')
const notePinToneSchema = z.enum(['crimson', 'amber', 'cobalt', 'emerald', 'slate'])
const mapLetteringStyleSchema = z.enum(['region', 'river', 'road', 'landmark', 'banner'])
const decalKindSchema = z.enum([
  'bloodstain', 'scorch', 'floor-crack', 'arcane-circle', 'woven-rug',
  'footprints', 'wagon-ruts', 'rubble', 'oil-puddle', 'chalk-sigil',
])
const noteSchema = z.object({
  ...layerable, positionMm: pointMm, title: z.string().optional(), text: z.string(),
  kind: z.enum(['note', 'clue', 'label']), visibility,
  pinNumber: mm.min(1).max(99).optional(),
  pinTone: notePinToneSchema.optional(),
  curvePointsMm: z.array(pointMm).min(2).max(64).optional(),
  labelStyle: mapLetteringStyleSchema.optional(),
  fontScale: z.number().finite().min(0.5).max(3).optional(),
})
const decalSchema = z.object({
  ...layerable,
  kind: decalKindSchema,
  positionMm: pointMm,
  widthMm: mm.min(200).max(20_000),
  depthMm: mm.min(200).max(20_000),
  rotationDeg: z.number().finite(),
  opacity: z.number().finite().min(0.15).max(1),
  tint: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  seed: mm,
  visibility,
  label: z.string().max(80).optional(),
})
const assetSchema = z.object({
  id, mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'model/gltf-binary']),
  dataUrl: z.string().optional(), pixelWidth: mm.positive().optional(), pixelHeight: mm.positive().optional(),
}).refine(asset => asset.dataUrl === undefined || asset.dataUrl.startsWith(`data:${asset.mimeType};base64,`)
  || asset.dataUrl.startsWith('blob:'), { path: ['dataUrl'], message: 'Expected an embedded data URL or object URL' })

const localProp = propFields.omit({
  id: true, floorId: true, layerId: true, visibility: true, roomId: true, token: true, extras: true,
}).strict()
const streetHouse = z.strictObject({
  name: z.string().max(180), packId: id.optional(), purpose: z.string().max(180), rule: z.enum(['repeat', 'unique']),
  vary: z.boolean(), yardDepthMm: mm.min(0).max(20000), positionMm: pointMm,
  polygonMm: ringMm.max(128).refine(points => points.length <= 128 && isSimpleRingMm(points, 0)), floorMaterial: material, floorTextureAssetId: id.optional(),
  wallStyle, wallHeightMm: mm.positive(), wallThicknessMm: mm.positive(), roof: roofSchema,
  facade: buildingSchema.shape.facade, frontage: frontageSchema.omit({ roof: true, wallStyle: true }).optional(),
  openings: z.array(openingSchema.omit({ id: true, wallId: true, secret: true, revealed: true })
    .extend({ edgeIndex: mm.nonnegative(), centerOffsetMm: mm.nonnegative() }).strict()).max(128),
  furniture: z.array(localProp).max(128),
}).refine(h => h.openings.every(o => o.edgeIndex < h.polygonMm.length && o.sillMm + o.heightMm <= h.wallHeightMm)
  && (h.purpose !== 'district-exterior' || h.furniture.length === 0))

export const streetPatternSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), name: z.string().trim().min(1).max(64),
  lengthMm: mm.min(3000).max(300000), roadWidthMm: mm.positive(), roadMaterial: material,
  lampSpacingMm: mm.min(0).max(200000).refine(n => !n || n >= 2000),
  houses: z.array(streetHouse).min(1).max(64),
  scenery: z.array(z.strictObject({ rule: z.enum(['repeat', 'scatter', 'unique']), prop: localProp })).max(512),
}).refine(t => t.houses.every(h => h.positionMm.x >= 0 && h.positionMm.x <= t.lengthMm) &&
  t.scenery.every(s => s.prop.positionMm.x >= 0 && s.prop.positionMm.x <= t.lengthMm) &&
  t.houses.reduce((n, h) => n + h.furniture.length, t.scenery.length) <= 1024)

const districtSchema = z.strictObject({
  forestRole: z.enum(['backdrop', 'solid']).optional(),
  id: id.optional(), originKey: id.optional(),
  domain: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('ground'), areaId: id }),
    z.strictObject({ kind: z.literal('outline'), polygonMm: ringMm.max(2048).refine(p => isSimpleRingMm(p, 0)),
      visibility: visibility.optional(), layerId: id.optional(), elevationMm: mm.optional(), spaceId: id.optional() }),
  ]).optional(),
  areaId: id, floorId: id, anchorMm: pointMm, kind: z.enum(['meadow', 'forest', 'village', 'water', 'farmland', 'plateau']),
  waterForm: z.enum(['auto', 'river', 'lake']).optional(), plateauHeightMm: mm.min(600).max(12000).optional(),
  seed: mm, density: mm.min(0).max(100), roadId: id.optional(), roadAnchorMm: pointMm.optional(), side: z.enum(['left', 'right', 'both']),
  pattern: streetPatternSchema.optional(), generationPacks: districtGenerationPacksSchema.optional(),
  members: z.array(z.strictObject({
    kind: z.enum(['prop', 'room', 'yard', 'terrain', 'escarpment', 'path']), slot: z.string().min(1).max(160), entityId: id.optional(),
    clearedId: id.optional(), pinned: z.boolean().optional(), clearedAnchorMm: pointMm.optional(),
    seamHeld: z.boolean().optional(), seamEdgeMm: z.tuple([pointMm, pointMm]).optional(), originKey: id.optional(),
  })).max(50_000),
})

const worldFields = z.object({
  ...spatialWorldFields,
  escarpments: escarpmentsSchema(surfaceAssetRefSchema),
  format: z.literal('sceneweave-world'), schemaVersion: z.literal(2), id, name: z.string(), packId: id,
  grid: tacticalGridSchema.optional(),
  layers: z.array(userLayerSchema).max(4096).refine(layers => layers.filter(layer => !layer.assemblyId).length <= 64).optional(),
  assemblies: z.array(assemblySchema).max(4096).optional(),
  regions: z.array(mapRegionSchema).max(4096).optional(),
  districts: z.array(districtSchema).max(4096).optional(),
  relations: worldRelationsConfigSchema.optional(),
  environment: environmentSchema, floors: z.array(floorSchema).min(1), buildings: z.array(buildingSchema),
  rooms: z.array(roomSchema), walls: z.array(wallSchema), terrainAreas: z.array(terrainSchema),
  paths: z.array(pathSchema), props: z.array(propSchema), lights: z.array(lightSchema),
  privacyMasks: z.array(maskSchema), notes: z.array(noteSchema),
  decals: z.array(decalSchema).max(4096).optional(),
  assets: z.record(id, assetSchema), extras,
  extensions: z.record(z.string(), z.unknown()).optional(),
})

function checkWorldRelations(doc: WorldDocumentV2, ctx: z.RefinementCtx) {
  checkSpatialReferences(doc, (path, message) => ctx.addIssue({ code: 'custom', path, message }))
  if (doc.rooms.some(room => room.address)) {
    const roads = new Map(doc.paths.filter(path => path.kind === 'road').map(path => [path.id, path.floorId]))
    for (const [i, room] of doc.rooms.entries()) {
      if (room.address && roads.get(room.address.streetId) !== room.floorId) {
        ctx.addIssue({ code: 'custom', path: ['rooms', i, 'address'], message: '门牌必须关联本层的街道' })
      }
    }
  }
  if (doc.buildings.some(building => building.profile?.roomOverrides) || doc.rooms.some(room => room.storeySection)
    || doc.paths.some(path => path.stairConnection)) {
    const rooms = new Map(doc.rooms.map(room => [room.id, room]))
    const floorIds = new Set(doc.floors.map(floor => floor.id))
    const converted = new Set<Id>()
    const linked = new Set<Id>()
    for (const [i, building] of doc.buildings.entries()) {
      if (!building.profile?.roomOverrides) continue
      const members = new Set(building.roomIds)
      if (Object.keys(building.profile.roomOverrides).some(id => !members.has(id) || rooms.get(id)?.floorId !== building.floorId)) {
        ctx.addIssue({ code: 'custom', path: ['buildings', i, 'profile', 'roomOverrides'], message: '逐面覆写必须属于该建筑中的房间' })
      }
    }
    for (const [i, room] of doc.rooms.entries()) {
      const section = room.storeySection
      if (!section?.sourceRoomId) continue
      const source = rooms.get(section.sourceRoomId)
      const key = JSON.stringify([section.sourceRoomId, section.storeyNumber])
      if (section.storeyNumber === 1 || !source?.storeySection || source.storeySection.storeyNumber !== 1 || source.floorId === room.floorId
        || !floorIds.has(room.floorId) || room.elevationMm !== source.elevationMm + (section.storeyNumber - 1) * section.heightMm
        || section.heightMm !== source.storeySection.heightMm || converted.has(key)) {
        ctx.addIssue({ code: 'custom', path: ['rooms', i, 'storeySection'], message: '室内楼层与原建筑楼层或标高不一致' })
      }
      converted.add(key)
    }
    for (const [i, path] of doc.paths.entries()) {
      if (!path.stairConnection) continue
      const from = rooms.get(path.stairConnection.fromRoomId), to = rooms.get(path.stairConnection.toRoomId)
      const key = JSON.stringify(path.stairConnection)
      if (!from || !to || path.centerlineMm.length < 2 || from.floorId === to.floorId || !floorIds.has(to.floorId) || from.floorId !== path.floorId
        || from.elevationMm !== path.fromElevationMm || to.elevationMm !== path.toElevationMm
        || !pointInPolygonMm(path.centerlineMm[0], from.polygonMm) || !pointInPolygonMm(path.centerlineMm.at(-1)!, to.polygonMm)
        || linked.has(key)) {
        ctx.addIssue({ code: 'custom', path: ['paths', i, 'stairConnection'], message: '楼梯起终点须位于关联楼层的房间内' })
      }
      linked.add(key)
    }
  }
  const exteriors = new Set(doc.rooms.filter(r => r.purpose === 'district-exterior').map(r => r.id))
  if (exteriors.size && (doc.props.some(p => p.roomId && exteriors.has(p.roomId)) ||
    doc.lights.some(p => p.roomId && exteriors.has(p.roomId)) ||
    doc.walls.some(w => w.roomIds.some(id => exteriors.has(id)) && w.openings.some(o =>
      o.kind === 'door' && (!o.locked || o.state !== 'closed'))))) {
    ctx.addIssue({ code: 'custom', path: ['rooms'], message: 'Exterior buildings cannot contain local interiors or passable doors' })
  }
  if (doc.districts?.length) {
    const grounds = new Map(doc.terrainAreas.filter(a => a.kind === 'ground').map(a => [a.id, a]))
    const roads = new Map(doc.paths.filter(a => a.kind === 'road').map(a => [a.id, a]))
    const rooms = new Map(doc.rooms.map(r => [r.id, r]))
    const props = new Map(doc.props.filter(p => !p.token).map(p => [p.id, p]))
    const memberEntities = { prop: props, room: rooms, yard: grounds, path: new Map(doc.paths.map(p => [p.id, p])),
      terrain: new Map(doc.terrainAreas.map(a => [a.id, a])), escarpment: new Map(doc.escarpments?.map(c => [c.id, c])) }
    const owners = new Set<string>(), assigned = new Set<string>()
    const groundIds = new Set(doc.districts.map(d => d.areaId))
    const districtIds = new Set<string>()
    const districtSpaces = new Map([...grounds.values(), ...doc.excavations ?? [], ...doc.enclosures ?? [],
      ...doc.escarpments ?? []].map(space => [space.id, space.floorId]))
    const isPrivateSpace = createPrivateSpaceTest(doc)
    doc.districts.forEach((district, i) => {
      const area = grounds.get(district.areaId), slots = new Set<string>()
      const domain = district.domain
      const outline = domain?.kind === 'outline'
      if (owners.has(district.areaId) || districtIds.has(district.id ?? district.areaId) ||
        (district.id !== undefined && district.id !== district.areaId && groundIds.has(district.id)) ||
        (district.forestRole && district.kind !== 'forest') ||
        (district.waterForm !== undefined && district.kind !== 'water') ||
        (district.plateauHeightMm !== undefined && district.kind !== 'plateau') ||
        (!outline && !area) || (area && area.floorId !== district.floorId) ||
        (domain?.kind === 'ground' && domain.areaId !== district.areaId) ||
        (outline && domain.layerId && !doc.layers?.some(l => l.id === domain.layerId)) ||
        (outline && domain.spaceId && (districtSpaces.get(domain.spaceId) !== district.floorId ||
          (domain.visibility !== 'gm' && isPrivateSpace(domain.spaceId)))) ||
        (district.kind !== 'village' && (district.roadId !== undefined || district.pattern)) ||
        (district.pattern && [...streetPatternAssets(district.pattern)].some(key => !Object.hasOwn(doc.assets, key))) ||
        (!!district.roadId !== !!district.roadAnchorMm) ||
        !doc.floors.some(f => f.id === district.floorId) ||
        (district.roadId && roads.get(district.roadId)?.floorId !== district.floorId)) {
        ctx.addIssue({ code: 'custom', path: ['districts', i], message: 'Invalid district ground or road' })
      }
      owners.add(district.areaId)
      districtIds.add(district.id ?? district.areaId)
      for (const { slot, kind, entityId, clearedId, pinned, seamHeld, seamEdgeMm, clearedAnchorMm, originKey } of district.members) {
        const key = JSON.stringify([originKey ?? district.originKey ?? district.areaId, slot])
        const prop = entityId ? props.get(entityId) : undefined
        const sampleSlot = /^street:([a-zA-Z0-9_-]{1,64}):(house|yard|prop|lamp):(0|[1-9]\d{0,2}):(0|-?[1-9]\d{0,14})$/.exec(slot)
        const sample = district.pattern
        const ecologySlot = /^eco:(water|farmland|plateau|village):[a-z0-9-]+:\d+$/.test(slot)
        const validSlot = ecologySlot ? ['prop', 'terrain', 'escarpment', 'path'].includes(kind) : sampleSlot ? (pinned || !entityId || (sample && sample.id === sampleSlot[1] &&
          (sampleSlot[2] === 'lamp' ? sampleSlot[3] === '0' && sample.lampSpacingMm > 0 && prop?.volumeKind === 'lamp'
            : sampleSlot[2] === 'prop' ? Number(sampleSlot[3]) < sample.scenery.length && !prop?.roomId
            : Number(sampleSlot[3]) < sample.houses.length))) &&
          (kind === 'room' ? sampleSlot[2] === 'house' : kind === 'yard' ? sampleSlot[2] === 'yard' :
            kind === 'prop' && (sampleSlot[2] === 'prop' || sampleSlot[2] === 'lamp'))
          : kind === 'room' ? /^home:(left|right):-?\d+$/.test(slot)
          : kind === 'prop' && (slot.startsWith('manual:') ? pinned && entityId && slot === 'manual:' + entityId
            : /^(tree|plant):-?\d+:-?\d+$/.test(slot))
        const unedited = !pinned && entityId && !sampleSlot
        const autoRoad = /^eco:village:road:\d+$/.test(slot)
        if (!validSlot || (autoRoad && (kind !== 'path' || (unedited && memberEntities.path.get(entityId)?.kind !== 'road'))) ||
          (pinned && !entityId) || (entityId && clearedId) || slots.has(key) ||
          (clearedAnchorMm && entityId) || (!!seamHeld !== !!seamEdgeMm) ||
          (seamHeld && (!entityId || pinned || kind !== 'prop' || (!ecologySlot && !/^(tree|plant):/.test(slot)) ||
            (seamEdgeMm![0].x === seamEdgeMm![1].x && seamEdgeMm![0].y === seamEdgeMm![1].y))) ||
          (unedited && kind === 'room' && rooms.get(entityId)?.purpose !== 'district-exterior') ||
          (unedited && kind === 'prop' && (!prop || prop.roomId || (ecologySlot && slot.split(':')[2] !== prop.category) ||
            (!ecologySlot && !prop.publicBackdrop && !['pine-tree', 'broadleaf-tree', 'fern', 'grass-tuft', 'flower-patch'].includes(prop.category)))) ||
          (entityId && (assigned.has(entityId) || groundIds.has(entityId) ||
          memberEntities[kind].get(entityId)?.floorId !== district.floorId))) {
          ctx.addIssue({ code: 'custom', path: ['districts', i, 'members'], message: 'Invalid district member' })
          break
        }
        slots.add(key)
        if (entityId) assigned.add(entityId)
      }
    })
  }
  if (doc.regions?.length) {
    const frames = new Map(doc.floors.map(floor => [floor.id, floor.boundsMm]))
    const seen = new Set<string>()
    doc.regions.forEach(({ id, floorId, boundsMm: box }, index) => {
      const frame = frames.get(floorId)
      if (seen.has(id) || !frame || box.x < frame.x || box.y < frame.y
        || !Number.isSafeInteger(box.x + box.width) || !Number.isSafeInteger(box.y + box.height)
        || box.x + box.width > frame.x + frame.width || box.y + box.height > frame.y + frame.height) {
        ctx.addIssue({ code: 'custom', path: ['regions', index], message: 'Expected a unique region inside its floor' })
      }
      seen.add(id)
    })
  }
  if (doc.assemblies?.length || doc.layers?.some(layer => layer.assemblyId !== undefined)) {
    const assemblies = new Map(doc.assemblies?.map(group => [group.id, group]))
    const layers = new Map(doc.layers?.map(layer => [layer.id, layer]))
    const floorIds = new Set(doc.floors.map(floor => floor.id))
    const validParents = new Set<string>()
    doc.assemblies?.forEach((group, index) => {
      if (assemblies.size !== doc.assemblies!.length || !floorIds.has(group.floorId) || layers.get(group.editLayerId)?.assemblyId !== group.id) {
        ctx.addIssue({ code: 'custom', path: ['assemblies', index], message: 'Expected unique assembly, an existing floor and an owned editing layer' })
      }
      const visited = new Set<string>()
      let parent: typeof group | undefined = group
      while (parent && !validParents.has(parent.id)) {
        visited.add(parent.id)
        if (parent.parentId === undefined) break
        if (visited.has(parent.parentId) || !assemblies.has(parent.parentId)) {
          ctx.addIssue({ code: 'custom', path: ['assemblies', index, 'parentId'], message: 'Expected an existing acyclic parent assembly' })
          return
        }
        parent = assemblies.get(parent.parentId)
      }
      for (const id of visited) validParents.add(id)
    })
    doc.layers?.forEach((layer, index) => {
      if (layer.assemblyId !== undefined && (!assemblies.has(layer.assemblyId) || layers.size !== doc.layers!.length)) {
        ctx.addIssue({ code: 'custom', path: ['layers', index, 'assemblyId'], message: 'Expected a unique layer with an existing assembly' })
      }
    })
  }
  let privateSpace: ReturnType<typeof createPrivateSpaceTest> | undefined
  for (const [index, prop] of doc.props.entries()) {
    if (prop.publicBackdrop && prop.spaceId) {
      privateSpace ??= createPrivateSpaceTest(doc)
      if (privateSpace(prop.spaceId)) {
        ctx.addIssue({ code: 'custom', path: ['props', index, 'spaceId'], message: '公开背景不能属于私密空间' })
      }
    }
    const appearance = prop.token?.appearance
    if (!appearance) continue
    const active = appearance.poses.find(pose => pose.id === appearance.poseId)
    if (active?.modelAssetId !== prop.modelAssetId || active?.textureAssetId !== prop.textureAssetId
      || appearance.poses.some(pose => doc.assets[pose.modelAssetId]?.mimeType !== 'model/gltf-binary'
        || doc.assets[pose.textureAssetId]?.mimeType !== 'image/png')) {
      ctx.addIssue({ code: 'custom', path: ['props', index, 'token', 'appearance'], message: 'Expected embedded assets for every token pose' })
    }
  }
  const isImageAsset = (assetId: string) => {
    const asset = Object.hasOwn(doc.assets, assetId) ? doc.assets[assetId] : undefined
    return asset !== undefined && (asset.mimeType === 'image/png' || asset.mimeType === 'image/jpeg' || asset.mimeType === 'image/webp')
  }
  const isModelAsset = (assetId: string) => {
    const asset = Object.hasOwn(doc.assets, assetId) ? doc.assets[assetId] : undefined
    return asset?.mimeType === 'model/gltf-binary'
  }
  const checkSurfaceAssetRef = (ref: SurfaceAssetRefV2 | null | undefined, path: (string | number)[]) => {
    if (ref?.source === 'embedded' && !isImageAsset(ref.assetId)) {
      ctx.addIssue({ code: 'custom', path, message: 'Expected an embedded image asset for surfaceAssetRef' })
    }
  }
  const checkOpeningAssetRef = (ref: OpeningAssetRefV2 | null | undefined, path: (string | number)[], label: string) => {
    if (ref?.source !== 'embedded') return
    if (ref.modelAssetId !== undefined && !isModelAsset(ref.modelAssetId)) {
      ctx.addIssue({ code: 'custom', path: [...path, 'modelAssetId'], message: `Expected an embedded GLB model asset for ${label}` })
    }
    if (ref.textureAssetId !== undefined && !isImageAsset(ref.textureAssetId)) {
      ctx.addIssue({ code: 'custom', path: [...path, 'textureAssetId'], message: `Expected an embedded image asset for ${label}` })
    }
  }
  doc.buildings.forEach((building, i) => checkSurfaceAssetRef(building.roof.surfaceAssetRef, ['buildings', i, 'roof', 'surfaceAssetRef']))
  doc.rooms.forEach((room, i) => {
    checkSurfaceAssetRef(room.surfaceAssetRef, ['rooms', i, 'surfaceAssetRef'])
    checkSurfaceAssetRef(room.frontage?.roof.surfaceAssetRef, ['rooms', i, 'frontage', 'roof', 'surfaceAssetRef'])
    checkOpeningAssetRef(room.autoDoorIntent?.assetRef, ['rooms', i, 'autoDoorIntent', 'assetRef'], 'autoDoorIntent')
  })
  doc.walls.forEach((wall, i) => {
    checkSurfaceAssetRef(wall.surfaceAssetRef, ['walls', i, 'surfaceAssetRef'])
    checkOpeningAssetRef(wall.autoArchIntent?.assetRef, ['walls', i, 'autoArchIntent', 'assetRef'], 'autoArchIntent')
    wall.openings.forEach((opening, j) => {
      checkOpeningAssetRef(opening.assetRef, ['walls', i, 'openings', j, 'assetRef'], 'opening')
    })
  })
  doc.terrainAreas.forEach((area, i) => checkSurfaceAssetRef(area.surfaceAssetRef, ['terrainAreas', i, 'surfaceAssetRef']))
  doc.paths.forEach((path, i) => {
    checkSurfaceAssetRef(path.surfaceAssetRef, ['paths', i, 'surfaceAssetRef'])
    checkSurfaceAssetRef(path.autoBridgeIntent?.surfaceAssetRef, ['paths', i, 'autoBridgeIntent', 'surfaceAssetRef'])
    checkSurfaceAssetRef(path.autoStairIntent?.surfaceAssetRef, ['paths', i, 'autoStairIntent', 'surfaceAssetRef'])
  })
}

const worldSchema = worldFields.superRefine(checkWorldRelations)

// A fresh JSON parse has no accessors, cycles or sparse arrays. Inspect
// unknown keys too, before the field schemas strip them. Raw object input
// must continue to go through the descriptor checks in parseWorldBlueprint.
function checkParsedKeys(value: unknown): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    // A JSON array has only numeric keys. Dense heightfields often have
    // tens of thousands of primitive entries with no nested keys.
    for (const child of value) if (child && typeof child === 'object') checkParsedKeys(child)
    return
  }
  for (const key of Object.keys(value)) {
    if (!isSafeJsonKey(key)) throw new Error(`Unsafe JSON key: ${key}`)
    checkParsedKeys((value as Record<string, unknown>)[key])
  }
}

/** JSON text has no inherited data properties, getters or cycles. Check
 * every key, including unrecognized nested fields, before exposing it. */
export function parseSafeJsonText(text: string): unknown {
  const raw: unknown = JSON.parse(text)
  checkParsedKeys(raw)
  return raw
}

const openingTerrain = { floors: true, terrainAreas: true, escarpments: true } as const
const openingStructures = { buildings: true, rooms: true, walls: true } as const
const openingContents = { paths: true, props: true, notes: true, decals: true, lights: true } as const
const openingSchemas = {
  terrain: worldFields.pick(openingTerrain),
  structures: worldFields.pick(openingStructures),
  contents: worldFields.pick(openingContents),
  rest: worldFields.omit({ ...openingTerrain, ...openingStructures, ...openingContents }),
}
// A first opening touches dozens of schema shapes only once. Avoid
// compiling a function for each one on the interaction's critical path.
const openingParse = { jitless: true }
type EmbeddedUrls = readonly (readonly [string, string])[]
export type OpeningAssets = EmbeddedUrls | ((metadata: unknown) => EmbeddedUrls)

/** Validate a serialized opening snapshot in independently schedulable
 * groups, then apply the usual cross-collection rules to the whole world. */
export function* parseOpeningSteps(text: string, options: ExtensionOptions, embedded?: OpeningAssets): Generator<void, WorldDocumentV2> {
  const raw = parseSafeJsonText(text)
  // ZIP media arrives separately so the original world text never has to
  // be serialized again. Only strings enter our private parse, before the
  // ordinary asset schema and every cross-collection check.
  if (embedded) {
    const assets = (raw as { assets?: Record<string, { dataUrl?: unknown }> })?.assets
    // Give the archive reader only a copy of the manifest. The original
    // stays private even if the caller retains or modifies that copy.
    const urls = typeof embedded === 'function' ? embedded(cloneSafeJson(assets ?? {})) : embedded
    for (const [id, url] of urls) {
      if (typeof id !== 'string' || typeof url !== 'string' || !url.startsWith('data:') ||
          !assets || !Object.hasOwn(assets, id) || !assets[id] || typeof assets[id] !== 'object' ||
          Object.hasOwn(assets[id], 'dataUrl')) throw new Error('Invalid archived asset')
      assets[id].dataUrl = url
    }
  }
  yield
  const extensions = resolveExtensionRegistry(options).validateDocumentExtensions(
    raw && typeof raw === 'object' ? Object.getOwnPropertyDescriptor(raw, 'extensions')?.value : undefined)
  const a = openingSchemas.terrain.parse(raw, openingParse)
  // The schema owns these dense number arrays. Avoid a second allocation
  // of every sample in the generic deep freeze of the final snapshot.
  for (const floor of a.floors) if (floor.heightfield) Object.freeze(floor.heightfield.rleMm)
  yield
  const b = openingSchemas.structures.parse(raw, openingParse)
  yield
  const c = openingSchemas.contents.parse(raw, openingParse)
  yield
  const rest = openingSchemas.rest.parse(raw, openingParse)
  const doc = checkedRelations.parse({ ...rest, ...a, ...b, ...c })
  if (extensions !== undefined) doc.extensions = extensions
  return protectSpatialVersion(doc)
}

// These collections have no array-level refinements or size limits. Other
// collections (including floors, layers and excavations) retain the complete
// collection schema whenever the array itself changes.
const independentRows = ['buildings', 'rooms', 'walls', 'terrainAreas', 'paths', 'props', 'lights', 'privacyMasks', 'notes'] as const
const worldKeys = Object.keys(worldFields.shape) as (keyof typeof worldFields.shape)[]
const checkedRelations = z.custom<WorldDocumentV2>().superRefine(checkWorldRelations)

/** Only validated WorldStore snapshots supply unchanged fields and rows.
 * Reassemble the whole document BEFORE the cross-entity checks run. */
export function parseWorldEdit(before: WorldDocumentV2, next: WorldDocumentV2): WorldDocumentV2 {
  if (!storeSnapshots.has(before)) {
    assertSafeJsonKeys(next)
    const parsed = worldSchema.parse(next)
    if (before.extensions !== undefined) parsed.extensions = before.extensions
    else delete parsed.extensions
    return protectSpatialVersion(parsed)
  }
  const trusted = new Set<object>()
  for (const value of Object.values(before)) if (value && typeof value === 'object') trusted.add(value)
  const rows = new Map<string, Set<object>>()
  for (const key of independentRows) {
    if (Object.getOwnPropertyDescriptor(next, key)?.value === before[key]) continue
    const original = new Set<object>(before[key])
    rows.set(key, original)
    for (const item of original) trusted.add(item)
  }
  assertEditKeys(next, trusted)
  const result = { ...before }
  for (const key of worldKeys) {
    if (key === 'extensions' || next[key] === before[key]) continue
    const schema = worldFields.shape[key]
    const original = rows.get(key)
    const value = next[key]
    let parsed: unknown
    if (original && Array.isArray(value)) {
      const indices: number[] = []
      const changed: object[] = []
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) throw new Error('Expected dense collection')
        if (original.has(value[i])) continue
        indices.push(i)
        changed.push(value[i])
      }
      // A single gesture usually changes just one row and its walls.
      // Avoid compiling every nested shape on that first gesture.
      const updates = schema.parse(changed, changed.length <= 16 ? openingParse : undefined) as object[]
      const merged: object[] = Array.prototype.slice.call(value)
      for (const [i, row] of updates.entries()) merged[indices[i]] = row
      parsed = merged
    } else parsed = schema.parse(value)
    if (parsed === undefined && !Object.hasOwn(next, key)) delete result[key]
    else Object.assign(result, { [key]: parsed })
  }
  return protectSpatialVersion(checkedRelations.parse(result))
}

function parseCheckedWorld(value: unknown, options?: ExtensionOptions): WorldDocumentV2 {
  // Inspect the original namespace map before schema enumeration can discard non-JSON properties.
  const rawExtensions = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'extensions')?.value : undefined
  const extensions = resolveExtensionRegistry(options).validateDocumentExtensions(rawExtensions)
  const doc = worldSchema.parse(value)
  if (extensions !== undefined) doc.extensions = extensions
  return protectSpatialVersion(doc)
}

/** Preserve the original fields needed by archive readers alongside the
 * schema-owned document. Only a fresh, private JSON parse can use this scan. */
export function parseWorldBlueprintJson(text: string, options?: ExtensionOptions) {
  const source = parseSafeJsonText(text)
  return { source, doc: parseCheckedWorld(source, options) }
}

export function parseWorldBlueprint(input: unknown, options?: ExtensionOptions): WorldDocumentV2 {
  if (typeof input === 'string') return parseWorldBlueprintJson(input, options).doc
  assertSafeJsonKeys(input)
  return parseCheckedWorld(input, options)
}

export function serializeWorldBlueprint(doc: WorldDocumentV2, options?: ExtensionOptions): string {
  return JSON.stringify(parseWorldBlueprint(doc, options), null, 2)
}
