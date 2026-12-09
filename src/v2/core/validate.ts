import { z } from 'zod'
import { resolveExtensionRegistry, type ExtensionOptions } from './extensions.js'
import { assertSafeJsonKeys } from './safe-json.js'
import type { WorldDocumentV2 } from './world.js'

export { assertSafeJsonKeys } from './safe-json.js'

const id = z.string().min(1)
const mm = z.number().int()
const pointMm = z.object({ x: mm, y: mm })
const ringMm = z.array(pointMm).min(3)
const visibility = z.enum(['public', 'gm'])
const extras = z.record(z.string(), z.json()).optional()
const wallStyle = z.enum(['tavern-masonry', 'timber-cabin', 'ruins-stone', 'plaster-timber'])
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
  'rubble-pile', 'iron-cage', 'chain-ring', 'generic',
])
const onFloor = { id, floorId: id }
const layerable = { ...onFloor, layerId: id.optional() }
export const userLayerSchema = z.object({ id, name: z.string().min(1).max(80), order: mm, visible: z.boolean(), locked: z.boolean() })
const boundsMm = z.object({ x: mm, y: mm, width: mm.nonnegative(), height: mm.nonnegative() })

export const environmentSchema = z.object({
  timeOfDay: z.enum(['dawn', 'noon', 'dusk', 'night']),
  weather: z.enum(['clear', 'rain', 'snow', 'fog']),
  artStyle2D: z.enum(['original', 'handDrawn', 'tea', 'lineArt']),
  sunAzimuthDeg: z.number(),
  sunElevationDeg: z.number(),
  stageMode: z.enum(['plinth', 'landscape']).optional(),
})

const underlaySchema = z.object({
  assetId: id, boundsMm: z.object({ x: mm, y: mm, width: mm.positive(), height: mm.positive() }),
  opacity: z.number().min(0).max(1), locked: z.boolean().optional(), visibility: visibility.optional(),
})
export const terrainHeightfieldSchema = z.strictObject({
  originMm: pointMm, cellSizeMm: mm.min(250).max(10000), cols: mm.min(2).max(257), rows: mm.min(2).max(257),
  rleMm: z.array(mm).min(2).max(2 * 257 * 257),
}).refine(({ rleMm, cols, rows }) => {
  const size = cols * rows
  if (rleMm.length % 2 || rleMm.length > 2 * size) return false
  let total = 0
  for (let i = 0; i < rleMm.length; i += 2) {
    const count = rleMm[i], elevation = rleMm[i + 1]
    if (count <= 0 || elevation < -50000 || elevation > 50000) return false
    total += count
    if (total > size) return false
  }
  return total === size
}, { path: ['rleMm'], message: 'Expected positive runs with elevations in [-50000, 50000] covering every grid vertex' })

const floorSchema = z.object({
  id, name: z.string(), index: mm, elevationMm: mm, boundsMm, underlay: underlaySchema.optional(),
  heightfield: terrainHeightfieldSchema.optional(),
})

export const roofSchema = z.object({
  style: z.enum(['gable', 'hip', 'flat', 'none']),
  material: z.enum(['terracotta', 'slate', 'wood-shingle', 'thatch', 'stone']),
  overhangMm: mm.nonnegative(),
  pitchDeg: z.number().min(0).max(90),
  ridgeAxis: z.enum(['auto', 'x', 'y']),
  hasChimney: z.boolean().optional(),
  chimneyPositionMm: pointMm.optional(),
})

const buildingSchema = z.object({
  ...onFloor, name: z.string(), roomIds: z.array(id), wallStyle, roof: roofSchema, visibility,
})
const roomSchema = z.object({
  ...layerable, buildingId: id.optional(), name: z.string(), purpose: z.string(), polygonMm: ringMm,
  elevationMm: mm, floorMaterial: material, floorTextureAssetId: id.optional(), visibility,
})
const openingSchema = z.object({
  id, wallId: id, kind: z.enum(['door', 'window']), centerOffsetMm: z.number().nonnegative(),
  widthMm: mm.positive(), sillMm: mm.nonnegative(), heightMm: mm.positive(),
  state: z.enum(['open', 'closed']), locked: z.boolean(), secret: z.boolean(), revealed: z.boolean(),
})
const wallSchema = z.object({
  ...layerable, buildingId: id.optional(), startMm: pointMm, endMm: pointMm,
  thicknessMm: mm.positive(), heightMm: mm.positive(), elevationMm: mm, style: wallStyle,
  roomIds: z.array(id), blocksSight: z.boolean(), blocksMovement: z.boolean(), openings: z.array(openingSchema),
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
const terrainSchema = z.object({
  ...layerable, kind: z.enum(['ground', 'water']), polygonMm: ringMm, elevationMm: mm,
  priority: mm, material, textureAssetId: id.optional(), visibility,
})
const pathSchema = z.object({
  ...layerable, kind: z.enum(['road', 'bridge', 'stairs', 'ramp']), centerlineMm: z.array(pointMm).min(2),
  widthMm: mm.positive(), elevationMm: mm, fromElevationMm: mm.optional(), toElevationMm: mm.optional(),
  stepCount: mm.min(2).max(64).optional(), railing: z.boolean().optional(), material, visibility,
})
const glow = z.object({
  color: z.string(), radiusMm: mm.nonnegative(), intensity: z.number().nonnegative(), flicker: z.number().nonnegative().optional(),
})

export const propSchema = z.object({
  ...layerable, name: z.string(), category: propCategory, positionMm: pointMm, elevationMm: mm, rotationDeg: z.number(),
  sizeMm: z.object({ width: mm.positive(), depth: mm.positive(), height: mm.nonnegative() }), scale: z.number().positive().optional(),
  sightlineSegmentsMm: z.array(z.tuple([pointMm, pointMm]).refine(([a, b]) => a.x !== b.x || a.y !== b.y,
    { message: 'Sightline endpoints must be distinct' })).max(32).optional(),
  layer: z.enum(['ground', 'object', 'canopy']), visibility, roomId: id.optional(), isDecoration: z.boolean().optional(),
  volumeKind: z.enum(['flat', 'box', 'table', 'seat', 'round', 'rock', 'tree', 'tent', 'rail', 'lamp']).optional(),
  textureAssetId: id.optional(), sideTextureAssetId: id.optional(), modelAssetId: id.optional(),
  glow: glow.nullish(), tint: z.string().nullish(), extras,
})

const lightSchema = glow.extend({ ...layerable, positionMm: pointMm, elevationMm: mm, visibility, roomId: id.optional() })
const maskSchema = z.object({ ...onFloor, polygonMm: ringMm, preservePublicRooms: z.boolean() })
const noteSchema = z.object({
  ...layerable, positionMm: pointMm, title: z.string().optional(), text: z.string(),
  kind: z.enum(['note', 'clue', 'label']), visibility,
})
const assetSchema = z.object({
  id, mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'model/gltf-binary']),
  dataUrl: z.string().optional(), pixelWidth: mm.positive().optional(), pixelHeight: mm.positive().optional(),
}).refine(asset => asset.dataUrl === undefined || asset.dataUrl.startsWith(`data:${asset.mimeType};base64,`)
  || asset.dataUrl.startsWith('blob:'), { path: ['dataUrl'], message: 'Expected an embedded data URL or object URL' })

const worldSchema = z.object({
  format: z.literal('sceneweave-world'), schemaVersion: z.literal(2), id, name: z.string(), packId: id,
  layers: z.array(userLayerSchema).max(64).optional(),
  environment: environmentSchema, floors: z.array(floorSchema).min(1), buildings: z.array(buildingSchema),
  rooms: z.array(roomSchema), walls: z.array(wallSchema), terrainAreas: z.array(terrainSchema),
  paths: z.array(pathSchema), props: z.array(propSchema), lights: z.array(lightSchema),
  privacyMasks: z.array(maskSchema), notes: z.array(noteSchema), assets: z.record(id, assetSchema), extras,
  extensions: z.record(z.string(), z.unknown()).optional(),
})

export function parseWorldBlueprint(input: unknown, options?: ExtensionOptions): WorldDocumentV2 {
  const value: unknown = typeof input === 'string' ? JSON.parse(input) : input
  assertSafeJsonKeys(value)
  // Inspect the original namespace map before schema enumeration can discard non-JSON properties.
  const rawExtensions = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'extensions')?.value : undefined
  const extensions = resolveExtensionRegistry(options).validateDocumentExtensions(rawExtensions)
  const doc = worldSchema.parse(value)
  if (extensions !== undefined) doc.extensions = extensions
  return doc
}

export function serializeWorldBlueprint(doc: WorldDocumentV2, options?: ExtensionOptions): string {
  return JSON.stringify(parseWorldBlueprint(doc, options), null, 2)
}
