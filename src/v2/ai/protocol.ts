import { z } from 'zod'
import { assertSafeJsonKeys, environmentSchema, parseWorldBlueprint, propSchema } from '@sceneweave/core'
import type { MaterialCategory, WallStyleKind } from '@sceneweave/core'

const id = z.string().min(1)
const roundMm = (value: number) => Math.round(value) + 0
const roundedMm = z.number().transform(roundMm).pipe(z.int())
const positiveMm = roundedMm.pipe(z.number().positive())
const nonnegativeMm = roundedMm.pipe(z.number().nonnegative())
const point = propSchema.shape.positionMm.strict().extend({ x: roundedMm, y: roundedMm })
const polygonMm = z.array(point).min(3)
const visibility = propSchema.shape.visibility.optional()
export const aiMaterialSchema = z.enum([
  'wood-floor', 'stone-floor', 'basalt-floor', 'dirt-floor', 'ground-grass', 'ground-moss',
  'ground-loam', 'ground-gravel', 'ground-rock', 'water-stream', 'path-gravel', 'path-cobble', 'bridge-timber',
] satisfies MaterialCategory[])
export const aiWallStyleSchema = z.enum(['tavern-masonry', 'timber-cabin', 'ruins-stone', 'plaster-timber'] satisfies WallStyleKind[])

export const aiOperationSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('setName'), name: z.string() }),
  z.strictObject({ type: z.literal('setPackId'), packId: id }),
  z.strictObject({ type: z.literal('switchPack'), packId: id, syncProps: z.boolean().optional(),
    syncBuildings: z.boolean().optional(), syncSurfaces: z.boolean().optional() }),
  z.strictObject({ type: z.literal('setEnvironment'), patch: environmentSchema.strict().partial() }),
  z.strictObject({ type: z.literal('addRoom'), name: z.string(), purpose: z.string().optional(), polygonMm,
    floorMaterial: aiMaterialSchema.optional(), wallStyle: aiWallStyleSchema.optional(), visibility, packId: id.optional() }),
  z.strictObject({ type: z.literal('updateRoom'), roomId: id, packId: id.nullable().optional() }),
  z.strictObject({ type: z.literal('deleteRoom'), roomId: id }),
  z.strictObject({ type: z.literal('addWall'), startMm: point, endMm: point, style: aiWallStyleSchema.optional(),
    thicknessMm: positiveMm.optional(), heightMm: positiveMm.optional(), packId: id.optional() }),
  z.strictObject({ type: z.literal('updateWall'), wallId: id, packId: id.nullable().optional() }),
  z.strictObject({ type: z.literal('addOpening'), wallId: id, kind: z.enum(['door', 'window']), centerOffsetMm: roundedMm,
    widthMm: positiveMm.optional(), secret: z.boolean().optional(), state: z.enum(['open', 'closed']).optional(), locked: z.boolean().optional() }),
  z.strictObject({ type: z.literal('addTerrainArea'), kind: z.enum(['ground', 'water']), polygonMm, material: aiMaterialSchema,
    elevationMm: roundedMm.optional(), priority: z.int().optional(), visibility, packId: id.optional() }),
  z.strictObject({ type: z.literal('updateTerrainArea'), terrainAreaId: id, packId: id.nullable().optional() }),
  z.strictObject({ type: z.literal('addPath'), kind: z.enum(['road', 'bridge']), centerlineMm: z.array(point).min(2),
    widthMm: positiveMm, material: aiMaterialSchema, elevationMm: roundedMm.optional(), visibility, packId: id.optional() }),
  z.strictObject({ type: z.literal('updatePath'), pathId: id, packId: id.nullable().optional() }),
  z.strictObject({ type: z.literal('addProp'), name: z.string(), category: propSchema.shape.category, positionMm: point,
    sizeMm: propSchema.shape.sizeMm.strict().extend({ width: positiveMm, depth: positiveMm, height: nonnegativeMm }).optional(),
    rotationDeg: z.number().optional(), elevationMm: roundedMm.optional(),
    layer: propSchema.shape.layer.optional(), visibility, tint: propSchema.shape.tint, packId: id.optional(),
    glow: propSchema.shape.glow.unwrap().unwrap().strict().extend({ radiusMm: nonnegativeMm }).nullish() }),
  z.strictObject({ type: z.literal('updateProp'), propId: id, packId: id.nullable().optional() }),
  z.strictObject({ type: z.literal('moveProp'), propId: id, positionMm: point, rotationDeg: z.number().optional() }),
  z.strictObject({ type: z.literal('deleteProp'), propId: id }),
  z.strictObject({ type: z.literal('addLight'), positionMm: point, color: z.string(), radiusMm: nonnegativeMm,
    intensity: z.number().nonnegative(), elevationMm: roundedMm.optional(), visibility }),
  z.strictObject({ type: z.literal('addPrivacyMask'), polygonMm, preservePublicRooms: z.boolean().optional() }),
  z.strictObject({ type: z.literal('addNote'), positionMm: point, text: z.string(), title: z.string().optional(),
    kind: z.enum(['note', 'clue', 'label']).optional(), visibility }),
  z.strictObject({ type: z.literal('clearFloor') }),
])
export type AiOperationV2 = z.infer<typeof aiOperationSchema>

function roundBlueprintMm(world: unknown, preserveOpeningOffsets = false): unknown {
  function visit(value: unknown, measurement = false): unknown {
    if (measurement && typeof value === 'number' && Number.isFinite(value)) return roundMm(value)
    if (Array.isArray(value)) return value.map(item => visit(item, measurement))
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      if (key === 'extras' || key === 'assets' || (preserveOpeningOffsets && key === 'centerOffsetMm')) return [key, child]
      return [key, visit(child, measurement || key.endsWith('Mm'))]
    }))
  }
  return visit(world)
}

function parseRoundedBlueprint(world: unknown) {
  try {
    return parseWorldBlueprint(roundBlueprintMm(world))
  } catch (error) {
    if (!(error instanceof z.ZodError) || !error.issues.every(issue =>
      issue.code === 'custom' && issue.path[0] === 'walls' && issue.path.at(-1) === 'centerOffsetMm')) throw error
    // An exact-fit opening in an existing blueprint can need a fractional center.
    return parseWorldBlueprint(roundBlueprintMm(world, true))
  }
}

// The input schema is also the schema advertised to MCP clients.
export const aiPlanInputSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('patch'), summary: z.string(), operations: z.array(aiOperationSchema).max(128) }),
  z.strictObject({ mode: z.literal('replace'), summary: z.string(), world: z.looseObject({}).describe('Complete WorldDocumentV2 blueprint') }),
])
export const aiPlanSchema = z.preprocess((input, ctx) => {
  try { assertSafeJsonKeys(input) } catch (error) {
    ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Unsafe plan' })
    return z.NEVER
  }
  return input
}, aiPlanInputSchema).transform((plan, ctx) => {
  if (plan.mode === 'patch') return plan
  try { return { ...plan, world: parseRoundedBlueprint(plan.world) } } catch (error) {
    ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid world blueprint' })
    return z.NEVER
  }
})
export type AiPlanV2 = z.infer<typeof aiPlanSchema>

export function parseAiPlanFromText(rawText: string): AiPlanV2 {
  const text = rawText.trim()
  const fenced = text.startsWith('{') ? null : /(?:^|\n)[ \t]*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```(?=\s|$)/i.exec(text)
  const input: unknown = JSON.parse(fenced?.[1] ?? text)
  return aiPlanSchema.parse(input)
}
