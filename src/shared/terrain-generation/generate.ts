import { visualBase } from '../visual/base.js'
import { z } from 'zod'
import type { Path, PointMm, SceneDocument, SurfaceRef, SurfaceStyle, TerrainArea } from '../model/scene.js'
import { LAYER_ENTITY_COLLECTIONS } from '../model/scene.js'
import { cloneJson, canonicalJson, inspectJsonInput, captureJson } from '../validation/json.js'
import { id, point, surfaceRef } from '../validation/primitives.js'
import { sceneDocumentSchema, validateSceneDocument } from '../validation/scene.js'
import { corridor, pointInPolygon, pointOnSurface, polygonDistance, polygonInside, polygonValid, polygonsOverlap, propFootprint, pathPolygon, supportedPolygon, terrainPoints, transformBounds, validateGeometry } from '../geometry/geometry.js'
import { withGeometryPairCounter } from '../geometry/edge-index.js'
import { visualCommandCost } from '../visual/commands.js'
import { connectionRouteChangeCost } from '../commands/outdoor.js'
import { assertTerrainConnectionClearances, checkTerrainRoute, searchTerrainRoute } from '../geometry/terrain-travel.js'
import { sampleConnectionRoute, smoothConnectionControls, straightRockStairRoute } from '../geometry/connection-route.js'
import { addCanyonAscent } from './canyon-ascent.js'
import { sampleVisualBoundary, signedVisualArea } from '../visual/geometry.js'
import type { CubicSegment, VisualBoundary, VisualEdgeLook } from '../visual/types.js'
import { emptyVisualSystem } from '../visual/types.js'
import { distanceToTerrainSegment, extractTerrainContours, simplifyTerrainContour, terrainHash32, terrainRandomUnit, terrainValueNoise } from './field.js'
import { sandCoastSegmentsV2, shorelineFieldV2 } from './shoreline-v2.js'
import { islandSkeletonV3 } from './shoreline-v3.js'
import { forestSkeletonV8, type ForestSkeletonV8 } from './forest-layout-v8.js'
import { coastSkeletonV9, shapeCoastalRidge } from './coast-layout-v9.js'
import { coastalAscentLayout, coastalEdgeDetailScale, groundCoverPatch, shapeCoastalReef, shapeCoastalRock, trailGrassOutline } from './coastal-ascent.js'
import { shapeCoastalFootSlope, shapeErodedCoastalRock } from './coastal-relief.js'
import { placeCoastalDressing, terrainProp } from './coastal-dressing.js'
import { SHORE_MATERIAL_IDS } from '../visual/shore-art.js'
import { COASTAL_ASCENT_VERSION, WEATHERED_COAST_VERSION, NATURAL_STONE_COAST_VERSION, ERODED_COAST_VERSION, type CoastalAscentVersion } from './recipe-capabilities.js'
export { COASTAL_ASCENT_VERSION, WEATHERED_COAST_VERSION, NATURAL_STONE_COAST_VERSION, ERODED_COAST_VERSION, type CoastalAscentVersion } from './recipe-capabilities.js'

import { BudgetUsageSchema, TaskBudgetProfileSchema, taskBudgetProfile, measureTaskBudget, assertTaskBudget, captureExecutionBudget, type ExecutionBudget, type BudgetUsage } from '../budget/task-budget.js'
import { naturalEdgeStyle, naturalEdgeStyleInputSchema } from '../visual/natural-edge-finish.js'
import { buildInlandTerrain, checkInlandCrossing, dressInlandTerrain } from './inland-terrain.js'
import { terrainGuideSchema, terrainRiverGuideFollowsFlow } from './terrain-guide.js'
import { CANYON_DETAIL_FINISH, INLAND_TERRAIN_VERSION } from './recipe-capabilities.js'
import { TerrainRouteGenerationError } from './route-failure.js'
export const TERRAIN_GENERATOR_VERSION = 'terrain-scene-v1' as const
export const TERRAIN_FIXED_SEEDS = Object.freeze(['terrain-v1-0', 'terrain-v1-1', 'terrain-v1-2', 'terrain-v1-3', 'terrain-v1-4'])
const routeInputSchema = z.object({ from: point, to: point, widthMm: z.number().int().min(400).max(3000), crossing: z.enum(['ground', 'ford', 'bridge']) }).strict()
const routeResultSchema = z.object({ pointsMm: z.array(point).min(2).max(32), widthMm: z.number().int().min(400).max(3000), expandedNodes: z.number().int().nonnegative().max(4096) }).strict()
export const terrainGenerationInputSchema = z.object({ sceneId: id, seed: z.string().min(1).max(128), kind: z.enum(['island', 'coast', 'river', 'lake', 'forest', 'hill', 'mixed']),
  algorithmVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  widthMm: z.number().int().min(24000).max(120000).default(24000), heightMm: z.number().int().min(18000).max(90000).default(18000), route: routeInputSchema.optional(),
}).strict().refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '首批地形范围宽高比须为1–1.8。')
  .refine(value => value.algorithmVersion !== 2 || value.kind === 'island' || value.kind === 'coast', '岸线算法2仅支持岩岛和海岸。')
  .refine(value => value.algorithmVersion !== 3 || value.kind === 'island', '岸线算法3仅支持岩岛。')
export const terrainGenerationInputV4Schema = z.object({ ...terrainGenerationInputSchema.shape, algorithmVersion: z.literal(4),
  budgetProfileId: TaskBudgetProfileSchema.shape.profileId, quality: z.enum(['standard','detailed']), edgeFinish: naturalEdgeStyleInputSchema.optional() }).strict()
  .refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '首批地形范围宽高比须为1–1.8。')
export type TerrainGenerationInputV4 = z.infer<typeof terrainGenerationInputV4Schema>
export type TerrainGenerationInputV5 = Omit<TerrainGenerationInputV4,'algorithmVersion'> & {algorithmVersion:5}
export const terrainGenerationInputV8Schema = z.object({ ...terrainGenerationInputV4Schema.shape, kind:z.literal('forest'), algorithmVersion:z.literal(8) }).strict()
  .refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '森林范围宽高比须为1–1.8。')
export type TerrainGenerationInputV8 = z.infer<typeof terrainGenerationInputV8Schema>
export const terrainGenerationInputV9Schema = z.object({ ...terrainGenerationInputV4Schema.shape, kind: z.literal('coast'), algorithmVersion: z.literal(9) }).strict()
  .refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '海岸范围宽高比须为1–1.8。')
export type TerrainGenerationInputV9 = z.infer<typeof terrainGenerationInputV9Schema>
export const terrainGenerationInputV10Schema = z.object({ ...terrainGenerationInputV4Schema.shape, kind: z.enum(['coast', 'island']), algorithmVersion: z.literal(COASTAL_ASCENT_VERSION) }).strict()
  .refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '沿海地形范围宽高比须为1–1.8。')
export type TerrainGenerationInputV10 = z.infer<typeof terrainGenerationInputV10Schema>
export const terrainGenerationInputV11Schema = z.object({ ...terrainGenerationInputV10Schema.shape, algorithmVersion: z.literal(WEATHERED_COAST_VERSION) }).strict()
  .refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '沿海地形范围宽高比须为1–1.8。')
export type TerrainGenerationInputV11 = z.infer<typeof terrainGenerationInputV11Schema>
export const terrainGenerationInputV12Schema = z.object({ ...terrainGenerationInputV11Schema.shape, algorithmVersion: z.literal(NATURAL_STONE_COAST_VERSION) }).strict()
  .refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '沿海地形范围宽高比须为1–1.8。')
export type TerrainGenerationInputV12 = z.infer<typeof terrainGenerationInputV12Schema>
export const terrainGenerationInputV13Schema = z.object({ ...terrainGenerationInputV12Schema.shape, algorithmVersion: z.literal(ERODED_COAST_VERSION) }).strict()
  .refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '沿海地形范围宽高比须为1–1.8。')
export type TerrainGenerationInputV13 = z.infer<typeof terrainGenerationInputV13Schema>
export const terrainGenerationInputV14Schema = z.object({ ...terrainGenerationInputV4Schema.shape,
  kind: z.enum(['river', 'forest', 'mixed', 'lake', 'hill']), algorithmVersion: z.literal(INLAND_TERRAIN_VERSION), guide: terrainGuideSchema.optional(),
  finish: z.literal(CANYON_DETAIL_FINISH).optional() }).strict()
  .refine(value => !value.finish || value.kind === 'river', '山涧地表外观适用于河谷。')
  .refine(value => value.widthMm / value.heightMm >= 1 && value.widthMm / value.heightMm <= 1.8, '内陆地形范围宽高比须为1–1.8。')
  .refine(value => !value.guide?.river || value.kind === 'river' || value.kind === 'mixed', '河道导向需要河谷或混合地形。')
  .refine(value => [...value.guide?.river?.centerlineMm ?? [], ...value.guide?.woodland?.boundaryMm ?? []]
    .every(p => p.x >= 0 && p.x <= value.widthMm && p.y >= 0 && p.y <= value.heightMm), '地形草图须位于选定画布范围内。')
  .refine(value => !value.guide?.river || terrainRiverGuideFollowsFlow(value.guide.river.centerlineMm, { width: value.widthMm, height: value.heightMm }),
    '请按上游到下游顺序点选河道。首尾间距需达到画布长向的15%。')
export type TerrainGenerationInputV14 = z.infer<typeof terrainGenerationInputV14Schema>
export type TerrainGenerationInput = z.infer<typeof terrainGenerationInputSchema> | TerrainGenerationInputV4 | TerrainGenerationInputV5 | TerrainGenerationInputV8 | TerrainGenerationInputV9 | TerrainGenerationInputV10 | TerrainGenerationInputV11 | TerrainGenerationInputV12 | TerrainGenerationInputV13 | TerrainGenerationInputV14
export interface TerrainManagedTarget { kind: 'terrainArea' | 'terrainConnection' | 'path' | 'prop' | 'visualBoundary' | 'visualEdgeLook'; id: string }
export interface TerrainGenerationResult {
  document: SceneDocument
  input: TerrainGenerationInput
  skeleton: { variant: number; name: string; bayDirection: PointMm; plateauCenterMm: PointMm; gridColumns: number; gridRows: number; simplificationErrorMm: number; fitErrorMm: number }
  activity: { id: string; boundaryMm: PointMm[]; supportRef: SurfaceRef }
  route?: z.infer<typeof routeResultSchema>
  executionUsage?: BudgetUsage
  managedTargets: TerrainManagedTarget[]
  cost: { physicalEntities: number; terrainPoints: number; terrainSegments: number; pathPoints: number; visualEntities: number; curveSegments: number; overlays: number; legacyTotal: number; recommendedGenerationRecords: number; total: number }
}
const safeCount = z.number().int().nonnegative().refine(Number.isSafeInteger)
export const terrainGenerationResultSchema = z.object({
  document: sceneDocumentSchema,
  input: terrainGenerationInputSchema,
  skeleton: z.object({ variant: z.number().int().min(0).max(4), name: z.string().min(1).max(80), bayDirection: z.object({ x: z.number().finite().min(-1).max(1), y: z.number().finite().min(-1).max(1) }).strict(),
    plateauCenterMm: point, gridColumns: z.literal(48), gridRows: z.literal(36), simplificationErrorMm: z.number().finite().positive().max(5000), fitErrorMm: safeCount }).strict(),
  activity: z.object({ id, boundaryMm: z.array(point).length(4), supportRef: surfaceRef }).strict(),
  route: routeResultSchema.optional(),
  managedTargets: z.array(z.object({ kind: z.enum(['terrainArea', 'terrainConnection', 'path', 'prop', 'visualBoundary', 'visualEdgeLook']), id }).strict()).max(256),
  cost: z.object({ physicalEntities: safeCount, terrainPoints: safeCount, terrainSegments: safeCount, pathPoints: safeCount, visualEntities: safeCount, curveSegments: safeCount, overlays: safeCount,
    legacyTotal: safeCount, recommendedGenerationRecords: safeCount, total: safeCount.refine(value => value <= 256) }).strict(),
}).strict().superRefine(validateTerrainGenerationResult)
function validateTerrainGenerationResult(result: TerrainGenerationResult, context: z.RefinementCtx): void {
  const cost = result.cost
  const connectionRouteCost = Object.values(result.document.terrainConnections).reduce((sum, connection) => sum + connectionRouteChangeCost(undefined, connection.route), 0)
  const localEdgeCost = Object.values(result.document.terrainAreas).reduce((sum, area) => sum + Object.keys(area.edgeFinish?.local ?? {}).length, 0)
  if (cost.legacyTotal !== cost.physicalEntities + cost.terrainPoints + cost.terrainSegments + cost.pathPoints + cost.visualEntities + cost.curveSegments + cost.overlays + connectionRouteCost + localEdgeCost
    || cost.total !== cost.legacyTotal + cost.recommendedGenerationRecords || cost.recommendedGenerationRecords !== generationRecordCost(result.managedTargets.length, result.activity.boundaryMm.length, result.route?.pointsMm.length ?? 0)) {
    context.addIssue({ code: 'custom', path: ['cost'], message: '生成实际展开成本向量不一致。' })
  }
  if (result.document.sceneId !== result.input.sceneId || !validateSceneDocument(result.document).ok || !supportedPolygon(result.document, result.activity.boundaryMm, result.activity.supportRef, 'visual-floor')) {
    context.addIssue({ code: 'custom', path: ['document'], message: '生成结果sceneId、完整几何或活动区不一致。' })
  }
  if (new Set(result.managedTargets.map(target => target.id)).size !== result.managedTargets.length) context.addIssue({ code: 'custom', path: ['managedTargets'], message: '生成管理目标不能重复。' })
  if (!!result.input.route !== !!result.route) context.addIssue({ code: 'custom', path: ['route'], message: '明确路线输入和完整结果须同时存在。' })
  if (result.route && result.input.route) {
    const route = result.route, path = result.document.paths['terrain-route']
    const checked = checkTerrainRoute(result.document, { floorId: 'visual-floor', pointsMm: route.pointsMm, widthMm: route.widthMm })
    if (!checked.ok || !path || canonicalJson(path.centerlineMm) !== canonicalJson(route.pointsMm) || path.widthMm !== route.widthMm
      || canonicalJson(path.supportRefs) !== canonicalJson(checked.supportRefs)
      || route.widthMm !== result.input.route.widthMm || canonicalJson(route.pointsMm[0]) !== canonicalJson(result.input.route.from)
      || canonicalJson(route.pointsMm.at(-1)) !== canonicalJson(result.input.route.to) || result.input.route.crossing === 'bridge'
      || result.input.route.crossing === 'ground' && checked.supportRefs.some(ref => ref.id === 'terrain-shallow')) {
      context.addIssue({ code: 'custom', path: ['route'], message: '路线端点、完整净宽或真实支撑与明确要求不一致。' })
    }
  }
  const document = result.document, expectedTargets: TerrainManagedTarget[] = [
    ...Object.keys(document.terrainAreas).map(id => ({ kind: 'terrainArea' as const, id })), ...Object.keys(document.terrainConnections).map(id => ({ kind: 'terrainConnection' as const, id })),
    ...Object.keys(document.paths).map(id => ({ kind: 'path' as const, id })), ...Object.keys(document.props).map(id => ({ kind: 'prop' as const, id })), ...Object.keys(visualBase(document)!.boundaries).map(id => ({ kind: 'visualBoundary' as const, id })),
    ...Object.keys(visualBase(document)!.edgeLooks).map(id => ({ kind: 'visualEdgeLook' as const, id })),
  ]
  const blank = cloneJson(document)
  for (const key of LAYER_ENTITY_COLLECTIONS) Object.assign(blank, { [key]: {} })
  blank.entityLayers = {}; blank.visual = {version:3,base:{version:2,base:emptyVisualSystem(),materializedEdges:{}},transitions:{}}
  const points = Object.values(document.terrainAreas).reduce((sum, area) => sum + area.boundaryMm.length, 0), curveSegments = Object.values(visualBase(document)!.boundaries).reduce((sum, boundary) => sum + boundary.segments.length, 0)
  if (JSON.stringify(expectedTargets) !== JSON.stringify(result.managedTargets) || cost.legacyTotal !== visualCommandCost(blank, document)
    || cost.terrainPoints !== points || cost.terrainSegments !== points || cost.pathPoints !== Object.values(document.paths).reduce((sum, path) => sum + path.centerlineMm.length, 0) || cost.curveSegments !== curveSegments
    || cost.physicalEntities !== LAYER_ENTITY_COLLECTIONS.reduce((sum, key) => sum + Object.keys(document[key]).length, 0)
    || cost.visualEntities !== (['boundaries', 'edgeLooks', 'lights', 'fogs', 'filters'] as const).reduce((sum, key) => sum + Object.keys(visualBase(document)![key]).length, 0)
    || cost.overlays !== Object.values(document.terrainAreas).reduce((sum, area) => sum + (area.surfaceStyle?.overlays.length ?? 0), 0)) {
    context.addIssue({ code: 'custom', path: ['cost'], message: '生成管理闭包或成本与实际完整文档不同。' })
  }
}
const FLOOR = 'visual-floor', GROUND = 'visual-layer-ground', PROPS = 'visual-layer-props', DETAILS = 'visual-layer-details'
// Exact record shape installed by composeTerrainDocument: fixed recipe, one
// intent with two skeleton nodes, rule plus output refs, ownership rows, one
// activity constraint including closed point/segment geometry, and its check.
export const terrainGenerationResultV4Schema = z.object({ ...terrainGenerationResultSchema.shape,
  input: terrainGenerationInputV4Schema,
  skeleton: terrainGenerationResultSchema.shape.skeleton.extend({gridColumns:z.number().int().min(2).max(256),gridRows:z.number().int().min(2).max(256)}).strict(),
  managedTargets: terrainGenerationResultSchema.shape.managedTargets.max(2048),
  cost: terrainGenerationResultSchema.shape.cost.extend({total:safeCount}).strict(),
  executionUsage: z.lazy(() => BudgetUsageSchema),
}).strict().superRefine(validateTerrainGenerationResult)
export const terrainGenerationResultV14Schema = z.object({ ...terrainGenerationResultV4Schema.shape,
  input: terrainGenerationInputV14Schema }).strict().superRefine((result, context) => {
    validateTerrainGenerationResult(result, context)
    if (result.input.kind !== 'river' && result.input.kind !== 'mixed') return
    try { checkInlandCrossing(result.document) }
    catch (error) { context.addIssue({ code: 'custom', path: ['document', 'paths'], message: error instanceof Error ? error.message : '河谷通路不完整。' }) }
  })
const generationRecordCost = (targets: number, activityPoints: number, routePoints = 0) => 1 + (1 + 2) + (1 + targets) + targets + (1 + activityPoints * 2) + 1 + (routePoints ? 2 * routePoints + 1 : 0)
const p = (x: number, y: number): PointMm => ({ x: Math.round(x), y: Math.round(y) })
const entity = (value: string, layerId = GROUND) => ({ id: value, floorId: FLOOR, layerId, visibility: 'public' as const, editLocked: false })
const variants = [
  { name: '西湾长岬', bay: { x: -1, y: -.25 }, rx: .37, ry: .34, lobe: .12 },
  { name: '北湾双肩', bay: { x: -.2, y: -1 }, rx: .38, ry: .33, lobe: -.1 },
  { name: '东南凹湾', bay: { x: .85, y: .65 }, rx: .36, ry: .35, lobe: .16 },
  { name: '南湾横脊', bay: { x: .15, y: 1 }, rx: .39, ry: .31, lobe: -.16 },
  { name: '东北双岬', bay: { x: .8, y: -.6 }, rx: .35, ry: .36, lobe: .08 },
] as const
// A broad activity shoulder with two or more narrow ridge ends. Different
// bends/axes keep the plateau from becoming the same central ellipse five times.
const highlandSkeletons = [
  { island: [.62, .48], knots: [[-.025, -.12, 1600], [0, 0, 2200], [-.025, .115, 1550]] },
  { island: [.47, .61], knots: [[-.15, -.015, 1500], [0, 0, 2200], [.13, -.07, 1500]] },
  { island: [.44, .41], knots: [[-.12, .07, 1600], [0, 0, 2200], [.11, .02, 1500]] },
  { island: [.49, .40], knots: [[-.13, .06, 1550], [0, 0, 2200], [.11, .065, 1550]] },
  { island: [.42, .60], knots: [[-.08, -.11, 1550], [-.075, -.015, 1850], [0, 0, 2200], [.11, -.015, 1500]] },
] as const

function parseInput(input: unknown): TerrainGenerationInput {
  const issue = inspectJsonInput(input)
  if (issue) throw new Error(issue.message)
  return terrainGenerationInputSchema.parse(input)
}
function paint(scene: SceneDocument, key: string): SurfaceStyle {
  const definition = scene.materials[key]
  if (!definition) throw new Error(`生成缺少固定素材：${key}。`)
  return { base: { materialRef: { id: definition.id, version: definition.version }, tileSizeMm: { ...definition.defaultTileSizeMm }, rotationDeg: 0,
    alignment: 'world', originMm: p(0, 0), tint: null, opacity: 1 }, overlays: [] }
}
function materialKey(kind: TerrainGenerationInput['kind'], purpose: 'water' | 'low' | 'high'): string {
  const palette = kind === 'coast' ? 'coast' : 'island'
  const suffix = palette === 'island' ? { water: 'shallows', low: 'strata', high: 'moss' } : { water: 'deep-water', low: 'wet-sand', high: 'dry-sand' }
  return `refined-material-${palette}-material-${suffix[purpose]}`
}
function addTerrain(scene: SceneDocument, value: string, points: PointMm[], input: TerrainGenerationInput, purpose: 'water' | 'low' | 'high', overrides: Partial<Pick<TerrainArea, 'groundElevationMm' | 'coveragePriority' | 'blocksMovement' | 'movementCostMultiplier'>> = {}): TerrainArea {
  if (signedVisualArea(points) < 0) points = [...points].reverse()
  const area: TerrainArea = { id: value, floorId: FLOOR, editLocked: false, visibility: 'public', boundaryMm: points.map((positionMm, index) => ({ id: `${value}-p${index}`, segmentId: `${value}-s${index}`, positionMm: { ...positionMm } })),
    groundElevationMm: overrides.groundElevationMm ?? (purpose === 'water' ? 0 : purpose === 'low' ? 800 : 2600),
    coveragePriority: overrides.coveragePriority ?? (purpose === 'water' ? 0 : purpose === 'low' ? 1 : 2),
    surfaceStyle: paint(scene, materialKey(input.kind, purpose)), blocksMovement: overrides.blocksMovement ?? purpose === 'water', blocksSight: false,
    movementCostMultiplier: overrides.movementCostMultiplier ?? 1 }
  scene.terrainAreas[value] = area; scene.entityLayers[value] = GROUND
  return area
}
function cubicBoundary(value: string, points: PointMm[], closed: boolean, input: TerrainGenerationInput, monotoneShore = false): VisualBoundary {
  const scale = Math.max(input.widthMm / 24000, input.heightMm / 18000)
  const segmentCount = closed ? points.length : points.length - 1
  const segments: CubicSegment[] = (monotoneShore || input.algorithmVersion === 2 && input.kind === 'coast') && !closed
    ? sandCoastSegmentsV2(value, points) : Array.from({ length: segmentCount }, (_, index) => {
    const start = points[index], end = points[(index + 1) % points.length], before = points[index ? index - 1 : closed ? points.length - 1 : 0], after = points[index + 2 < points.length ? index + 2 : closed ? (index + 2) % points.length : points.length - 1]
    const boundedControl = (anchor: PointMm, dx: number, dy: number) => {
      // Version 4 keeps the chosen sampling precision. Bound tangents by the
      // adjacent source edges so a short contour edge cannot acquire a loop
      // that the legacy coarse sampler happened to miss.
      const localLimit = input.algorithmVersion === 4 ? Math.min(
        Math.hypot(end.x-start.x,end.y-start.y),Math.hypot(start.x-before.x,start.y-before.y)||Infinity,
        Math.hypot(after.x-end.x,after.y-end.y)||Infinity) * .2 : 1000 * scale
      const length = Math.hypot(dx, dy), factor = Math.min(1, localLimit / Math.max(1, length))
      return p(anchor.x + dx * factor, anchor.y + dy * factor)
    }
    return { id: `${value}-c${index}`, start: { ...start }, control1: boundedControl(start, (end.x - before.x) / 6, (end.y - before.y) / 6),
      control2: boundedControl(end, -(after.x - start.x) / 6, -(after.y - start.y) / 6), end: { ...end } }
  })
  return { ...entity(value), closed, segments, sampleSpacingMm: Math.min(20000, Math.round((value === 'terrain-high-curve' ? 1600 : 1800) * scale)), toleranceMm: Math.min(1000, Math.round(90 * scale)), binding: { kind: 'decoration' } }
}
function addBoundArea(scene: SceneDocument, curve: VisualBoundary, input: TerrainGenerationInput, purpose: 'low' | 'high', value = `terrain-${purpose}`): TerrainArea {
  const area = addTerrain(scene, value, sampleVisualBoundary(curve).points, input, purpose)
  curve.binding = { kind: 'terrain', sides: [{ areaId: area.id, startPointId: area.boundaryMm[0].id, endPointId: area.boundaryMm[0].id, reverse: false }] }
  visualBase(scene)!.boundaries[curve.id] = curve
  return area
}
function addLook(scene: SceneDocument, boundaryId: string, kind: VisualEdgeLook['kind'], input: TerrainGenerationInput, side: VisualEdgeLook['side'] = 'right'): void {
  const value = `${boundaryId}-${kind}`
  visualBase(scene)!.edgeLooks[value] = { ...entity(value, DETAILS), boundaryId, kind, side, widthMm: kind === 'cliff' ? 700 : 380, color: kind === 'cliff' ? '#91816A' : '#8AAC94',
    accentColor: kind === 'cliff' ? '#D8C7A5' : '#D8DDC0', opacity: .82, intensity: .85, seed: `${TERRAIN_GENERATOR_VERSION}/${terrainHash32(input.seed).toString(16)}/${kind}`, repeatMm: 320, enabled: true }
}
function assertBlank(base: SceneDocument, input: TerrainGenerationInput): SceneDocument {
  const checked = validateSceneDocument(base)
  if (!checked.ok) throw new Error('地形生成基线不是有效完整场景。')
  const scene = checked.document
  if (scene.sceneId !== input.sceneId || scene.visual?.version !== 3 || scene.generation?.version !== 5) throw new Error('地形生成须绑定确切sceneId及当前完整空白视图。')
  if (LAYER_ENTITY_COLLECTIONS.some(key => Object.keys(scene[key]).length) || Object.keys(scene.entityLayers).length
    || Object.keys(scene.floors).length !== 1 || scene.floors[FLOOR]?.boundsMm.x !== 0 || scene.floors[FLOOR]?.boundsMm.y !== 0
    || scene.floors[FLOOR]?.boundsMm.width !== input.widthMm || scene.floors[FLOOR]?.boundsMm.height !== input.heightMm) throw new Error('首批地形生成仅接受相同世界范围的独立空白工程。')
  for (const layerId of [GROUND, PROPS, DETAILS]) if (!scene.userLayers[layerId] || scene.userLayers[layerId].floorId !== FLOOR || scene.userLayers[layerId].editLocked) throw new Error('地形生成所需图层缺失或已锁定。')
  if (JSON.stringify(visualBase(scene)) !== JSON.stringify(emptyVisualSystem()) || Object.keys(scene.visual.transitions).length || Object.keys(scene.visual.base.materializedEdges).length || Object.keys(scene.surfaceRules).length || Object.keys(scene.decorations).length || Object.keys(scene.decorationClusters).length || Object.values(scene.generation).some(value => value && typeof value === 'object' && Object.keys(value).length && value !== scene.generation.legacy) || Object.entries(scene.generation.legacy).some(([key,value])=>key!=='version' && Object.keys(value).length)) throw new Error('首批地形生成不能覆盖已有视觉效果。')
  return cloneJson(scene)
}

/** One full geometric validation expands every pair in its current physical
 * edge closure. Repeated searches/validations each charge this work again. */
function chargeGeometryCheck(scene:SceneDocument,meter?:ExecutionBudget):void {
  if(!meter)return
  const edges=Object.values(scene.terrainAreas).reduce((sum,row)=>sum+row.boundaryMm.length,0)
    +Object.values(scene.paths).reduce((sum,row)=>sum+row.centerlineMm.length*2+2,0)
    +Object.keys(scene.props).length*4+Object.keys(scene.terrainConnections).length*4
    +Object.values(scene.regions).reduce((sum,row)=>sum+row.boundaryMm.length,0)
  meter.charge({intersectionPairs:edges*edges})
}

function measureGeometryChecks<T>(meter: ExecutionBudget, check: () => T): T {
  let pending = 0
  const flush = () => {
    if (!pending) return
    const intersectionPairs = pending
    pending = 0
    meter.charge({ intersectionPairs })
  }
  try {
    return withGeometryPairCounter(count => {
      pending += count
      if (pending >= 256) flush()
    }, check)
  } finally { flush() }
}
function findStairs(scene: SceneDocument, low: TerrainArea, high: TerrainArea, input: TerrainGenerationInput, activity: TerrainGenerationResult['activity'],meter?:ExecutionBudget,kind:'stairs'|'ramp'='stairs', coastal = false): void {
  const ring = terrainPoints(high), scale = Math.min(input.widthMm / 24000, input.heightMm / 18000)
  let lastErrors = ''
  const candidates: { index: number; length: number; a: PointMm; b: PointMm }[] = ring.map((a, index) => {
    let end = index + 1
    // The physical stairs width is independent of tessellation density. A
    // fixed v4 search window spans adjacent samples before checking the full
    // corridor, rather than requiring one sampled edge to be 1m long.
    if (input.algorithmVersion === 4) while (end - index < Math.floor(ring.length / 3)
      && Math.hypot(ring[end % ring.length].x-a.x,ring[end % ring.length].y-a.y) < 1800 * Math.min(scale,1.5)) end++
    const b = ring[end % ring.length]
    return {index,a,b,length:Math.hypot(b.x-a.x,b.y-a.y)}
  })
    .sort((a, b) => b.length - a.length || a.index - b.index)
  for (const candidate of candidates) {
    if (candidate.length < 1000) continue
    const dx = candidate.b.x - candidate.a.x, dy = candidate.b.y - candidate.a.y, nx = -dy / candidate.length, ny = dx / candidate.length
    const offsets = coastal ? [1450, 1650, 1900, 2200, 1050] : (input.algorithmVersion === 3 || input.algorithmVersion === 4) ? [850, 1050, 1250, 1650, 2100] : [1250, 1650, 2100]
    for (const fraction of [.5, .35, .65]) for (const offset of offsets) {
      const center = { x: candidate.a.x + dx * fraction, y: candidate.a.y + dy * fraction }, distance = offset * Math.min(scale, 1.5)
      const from = p(center.x - nx * distance, center.y - ny * distance), to = p(center.x + nx * distance, center.y + ny * distance)
      if (!pointOnSurface(scene, from, { kind: 'terrainArea', id: low.id }, FLOOR) || !pointOnSurface(scene, to, { kind: 'terrainArea', id: high.id }, FLOOR)) continue
      if (polygonDistance(corridor(from, to, 1500), activity.boundaryMm) < 100) continue
      const value = 'terrain-stairs'
      scene.terrainConnections[value] = { id: value, floorId: FLOOR, editLocked: false, visibility: 'public', kind, from: { surfaceRef: { kind: 'terrainArea', id: low.id }, positionMm: from },
        to: { surfaceRef: { kind: 'terrainArea', id: high.id }, positionMm: to }, widthMm: 1500, openingId: null, blocksMovement: false, movementCostMultiplier: 1, surfaceStyle: paint(scene, materialKey(input.kind, 'low')) }
      scene.entityLayers[value] = GROUND
      chargeGeometryCheck(scene,meter)
      const geometry = validateGeometry(scene)
      lastErrors = geometry.errors.map(issue => issue.code).join(',')
      if (!geometry.errors.length) {
        if (!coastal) return
        const stairs = scene.terrainConnections[value]
        shapeCoastalRidge(high, low, to, activity, input.seed, meter)
        stairs.route = straightRockStairRoute(from, to, 'terrain-coast-step-segment', 310)
        chargeGeometryCheck(scene, meter)
        try {
          assertTerrainConnectionClearances(scene, [{ connectionId: value, minWidthMm: 1500, approachDepthMm: 500 }])
          return
        } catch (error) {
          lastErrors = error instanceof Error ? error.message : String(error)
          delete high.relief
        }
      }
      delete scene.terrainConnections[value]; delete scene.entityLayers[value]
    }
  }
  throw new Error(`生成高台未找到满足1500mm完整净宽与单一有效地面转换的真实台阶（${lastErrors || '候选端点不在有效支撑'}）。`)
}

function activityArea(scene: SceneDocument, center: PointMm, input: TerrainGenerationInput, meter?: ExecutionBudget): TerrainGenerationResult['activity'] {
  const scale = Math.min(input.widthMm / 24000, input.heightMm / 18000), width = 2400 * scale, height = 2000 * scale
  const supportRef: SurfaceRef = { kind: 'terrainArea', id: 'terrain-high' }
  const positions = meter ? [[0, 0], [0, -240], [0, 240], [320, 0], [-320, 0], [280, 240], [-280, -240]] : [[0, 0]]
  if (input.algorithmVersion === INLAND_TERRAIN_VERSION) {
    const high = scene.terrainAreas[supportRef.id], alternatives = Object.values(scene.terrainAreas)
      .filter(area => area !== high && area.relief && !area.blocksMovement && !area.waterSurface)
      .sort((a, b) => b.groundElevationMm - a.groundElevationMm || (a.id < b.id ? -1 : 1))
    for (const area of [high, ...alternatives]) {
      const bounds = terrainPoints(area), ref = { kind: 'terrainArea' as const, id: area.id }
      const left = Math.min(...bounds.map(p => p.x)), right = Math.max(...bounds.map(p => p.x))
      const top = Math.min(...bounds.map(p => p.y)), bottom = Math.max(...bounds.map(p => p.y))
      if (right - left < width || bottom - top < height) continue
      const candidates = Array.from({ length: 42 }, (_, i) => p(left + width / 2 + (right - left - width) * (i % 7) / 6,
        top + height / 2 + (bottom - top - height) * Math.floor(i / 7) / 5))
      for (const pt of [center, ...candidates.sort((a, b) => Math.hypot(a.x-center.x, a.y-center.y) - Math.hypot(b.x-center.x, b.y-center.y))]) {
        const boundaryMm = [p(pt.x - width / 2, pt.y - height / 2), p(pt.x + width / 2, pt.y - height / 2),
          p(pt.x + width / 2, pt.y + height / 2), p(pt.x - width / 2, pt.y + height / 2)]
        meter?.charge({ intersectionPairs: bounds.length * 4 })
        if (supportedPolygon(scene, boundaryMm, ref, FLOOR)) return { id: 'terrain-activity', boundaryMm, supportRef: ref }
      }
    }
    throw new Error('岩架没有足够的完整活动空间，请缩窄河框或增加两侧岸地。')
  }
  const outline = terrainPoints(scene.terrainAreas[supportRef.id])
  for (const [dx, dy] of positions) {
    const x = center.x + dx * scale, y = center.y + dy * scale
    const boundaryMm = [p(x - width / 2, y - height / 2), p(x + width / 2, y - height / 2), p(x + width / 2, y + height / 2), p(x - width / 2, y + height / 2)]
    meter?.charge({intersectionPairs: outline.length * boundaryMm.length})
    if (supportedPolygon(scene, boundaryMm, supportRef, FLOOR)) return { id: 'terrain-activity', boundaryMm, supportRef }
  }
  throw new Error('明确活动区不在高台有效支撑内。')
}
function placeProps(scene: SceneDocument, input: TerrainGenerationInput, activity: TerrainGenerationResult['activity'],meter?:ExecutionBudget,
  coastalShape?: ReturnType<typeof coastSkeletonV9>, ascent = false): void {
  const island = ['tree-north-asym', 'tree-windbent', 'tree-split-crown', 'rock-north-ridge', 'rock-layered-shelf', 'rock-tidepool']
  const coast = ['grass-wind', 'grass-fan', 'reef-split', 'reef-shelf', 'reef-pool']
  const coastBanks = ['driftwood', 'pebbles', 'reef-shelf', 'wrack', 'reef-pool']
  const coastInland = ['grass-wind', 'grass-fan', 'grass-wind', 'reef-split', 'grass-fan', 'pebbles']
  const slopeDebris = ['grass-wind', 'reef-split', 'grass-fan', 'reef-shelf', 'grass-wind', 'reef-pool']
  const palette = input.kind === 'coast' ? 'coast' : 'island'
  const islandSlope = ['shrub-coastal-heath', 'rock-layered-shelf', 'debris-scree', 'tree-windbent', 'shrub-scree-sedge', 'rock-north-ridge', 'shrub-coastal-heath', 'tree-split-crown']
  const keys = ascent && palette === 'island' ? islandSlope : input.kind === 'forest' ? island.filter(key => key.startsWith('tree-'))
    : input.kind === 'hill' ? island.filter(key => key.startsWith('rock-'))
      : input.kind === 'mixed' ? [...island.slice(0, 3), ...island.slice(3)] : palette === 'island' ? island : coast
  const protectedConnections = Object.values(scene.terrainConnections).map(connection => corridor(connection.from.positionMm, connection.to.positionMm, connection.widthMm + 800, true))
  const protectedRoutes = Object.values(scene.paths).map(pathPolygon)
  const inlandCover = ascent && coastalShape ? scene.terrainAreas['terrain-low'].surfaceStyle?.overlays.find(row => row.id === 'terrain-coast-inland-cover') : undefined
  // World-cell keys are independent streams; changing one definition does not reorder coast geometry.
  const candidates: { key: string; x: number; y: number; order: number }[] = []
  for (let y = 1; y < 9; y++) for (let x = 1; x < 12; x++) {
    const key = `${x}/${y}`, jitterX = terrainRandomUnit(input.seed, `props/${key}/x`) - .5, jitterY = terrainRandomUnit(input.seed, `props/${key}/y`) - .5
    candidates.push({ key, x: input.widthMm * (x + jitterX * .6) / 12, y: input.heightMm * (y + jitterY * .6) / 9, order: terrainHash32(`${input.seed}/props/${key}/order`) })
  }
  candidates.sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : 1))
  for (const candidate of candidates) {
    const count = Object.keys(scene.props).length
    if (count >= (ascent ? Math.min(34, Math.round(18 * Math.sqrt(input.widthMm / 24000))) : coastalShape ? 24 : input.algorithmVersion === 3 ? 4 : 8)) break
    let key = keys[count % keys.length]
    if (coastalShape) {
      const distance = candidate.y - coastalShape.shorelineAt(candidate.x)
      if (!ascent && (distance < 550 || distance > input.heightMm * .54)) continue
      const onBeach = inlandCover ? !pointInPolygon(candidate, inlandCover.boundaryMm) : candidate.y < coastalShape.duneAt(candidate.x) + 230
      const nearby = ascent ? terrainValueNoise(input.seed, 'coastal-ascent/dressing-clumps', candidate.x / (input.widthMm * .21), candidate.y / (input.heightMm * .21))
        : terrainValueNoise(input.seed, 'coast-v9/dressing-clumps', candidate.x / 7200, candidate.y / 5400)
      if (!onBeach && nearby < -.23) continue
      const choices = onBeach ? coastBanks : ascent ? slopeDebris : coastInland
      key = choices[Math.floor(terrainRandomUnit(input.seed, `coast-v9/props/${candidate.key}/kind`) * choices.length)]
    }
    const definition = scene.propDefinitions[`refined-prop-${palette}-${key}`]
    if (!definition) throw new Error(`生成缺少固定物件：${input.kind}/${key}。`)
    const supports = ['terrain-high', 'terrain-bench', 'terrain-forest', 'terrain-low'].filter(id => !!scene.terrainAreas[id])
    const supportId = supports.find(id => pointOnSurface(scene, p(candidate.x, candidate.y), { kind: 'terrainArea', id }, FLOOR))
    if (!supportId) continue
    const positionMm = p(candidate.x, candidate.y)
    const tree = key.startsWith('tree')
    if (tree && scene.terrainAreas['terrain-forest'] && supportId !== 'terrain-forest') continue
    const slopeScale = palette === 'coast' && /^(grass|reef)-/.test(key)
      ? Math.min(2.65, 1 + Math.sqrt(input.widthMm / 24000 - 1) * .64) : 1
    const scale = ascent ? slopeScale * ((tree ? .68 : .93) + terrainRandomUnit(input.seed, `coastal-ascent/props/${candidate.key}/size`) * (tree ? .27 : .64))
      : coastalShape ? (key.startsWith('grass-') ? 1.22 : .64) + terrainRandomUnit(input.seed, `coast-v9/props/${candidate.key}/size`) * .56 : tree ? .7 : .65
    const value = `terrain-prop-${count}`
    const rotation = tree ? 0 : Math.floor(terrainRandomUnit(input.seed, `props/${candidate.key}/rotation`) * 360)
    const prop = terrainProp(definition, value, FLOOR, supportId, positionMm, scale, rotation)
    const footprint = propFootprint(prop), visualBounds = [p(positionMm.x + prop.visualBoundsMm.x, positionMm.y + prop.visualBoundsMm.y), p(positionMm.x + prop.visualBoundsMm.x + prop.visualBoundsMm.width, positionMm.y + prop.visualBoundsMm.y),
      p(positionMm.x + prop.visualBoundsMm.x + prop.visualBoundsMm.width, positionMm.y + prop.visualBoundsMm.y + prop.visualBoundsMm.height), p(positionMm.x + prop.visualBoundsMm.x, positionMm.y + prop.visualBoundsMm.y + prop.visualBoundsMm.height)]
    if (ascent && transformBounds(prop.visualBoundsMm, positionMm, prop.rotationDeg)
      .some(q => q.x < 0 || q.x > input.widthMm || q.y < 0 || q.y > input.heightMm)) continue
    if (!supportedPolygon(scene, footprint, prop.supportRef, FLOOR) || polygonDistance(footprint, activity.boundaryMm) < 300 || (protectedConnections.some(band => polygonDistance(footprint, band) < 200) || protectedRoutes.some(band => polygonDistance(footprint, band) < 300))
      || tree && polygonsOverlap(visualBounds, activity.boundaryMm) || Object.values(scene.props).some(other => polygonDistance(footprint, propFootprint(other)) < 650)) continue
    scene.props[value] = prop; scene.entityLayers[value] = prop.renderLayer === 'ground' ? DETAILS : PROPS
    if (!ascent) {
      chargeGeometryCheck(scene,meter)
      if (validateGeometry(scene).errors.length) { delete scene.props[value]; delete scene.entityLayers[value] }
    }
  }
  if (Object.keys(scene.props).length < 4) throw new Error('在保护活动区与台阶后没有足够合法树石位置。')
}

export const COASTAL_TRAIL_IDS = ['terrain-foothill-trail', 'terrain-bench-trail', 'terrain-summit-trail'] as const
export const COASTAL_STAIR_IDS = ['terrain-stairs', 'terrain-summit-stairs'] as const

function addCoastalTrail(scene: SceneDocument, land: TerrainArea[], layout: ReturnType<typeof coastalAscentLayout>, seed: string, weathered: boolean, eroded: boolean) {
  const { scale, widthMm, trails } = layout
  const grass = paint(scene, SHORE_MATERIAL_IDS.grass).base
  const dirt = paint(scene, SHORE_MATERIAL_IDS.sandDry)
  dirt.base.tint = weathered ? '#DDCFB4' : '#EBDBCA'
  const ref = (area: TerrainArea) => ({ kind: 'terrainArea' as const, id: area.id })
  if (layout.inland) {
    land[0].surfaceStyle!.overlays.push({ id: 'terrain-coast-inland-cover', boundaryMm: layout.inland,
      paint: { ...grass, tint: '#C5D1B1', opacity: .93 }, blendWidthMm: Math.round(330 * scale), renderOrder: 0 })
  }
  if (layout.islandOutline) {
    // The tide shelf lies on the lower water surface. The real island and reefs
    // occlude its interior in both views, including when the upper land is edited.
    const water = scene.terrainAreas['terrain-water'], shallow = paint(scene, SHORE_MATERIAL_IDS.waterShallow).base
    for (const [i, ring] of [layout.islandOutline, ...layout.reefs].entries()) {
      const center = ring.reduce((sum, q) => ({ x: sum.x + q.x / ring.length, y: sum.y + q.y / ring.length }), { x: 0, y: 0 })
      const boundaryMm = ring.map((q, j) => {
        const dx = q.x - center.x, dy = q.y - center.y, length = Math.hypot(dx, dy) || 1
        const distance = (i ? 550 : 1250) * scale * (.78 + .60 * terrainRandomUnit(seed, `shelf/${i}/${j}`))
        return p(q.x + dx / length * distance, q.y + dy / length * distance)
      })
      water.surfaceStyle!.overlays.push({ id: `terrain-tidal-shelf-${i}`, boundaryMm, paint: { ...shallow, opacity: .78 },
        blendWidthMm: Math.round((i ? 360 : 670) * scale), renderOrder: 0 })
    }
  }
  for (const [i, [center, rx, ry, angle, owner]] of layout.vergePatches.entries()) {
    const boundaryMm = groundCoverPatch(center, rx * scale, ry * scale, seed, `grassland/${i}`, angle)
    land[owner].surfaceStyle!.overlays.push({ id: `terrain-ascent-grassland-${i}`, boundaryMm,
      paint: { ...grass, tint: i % 3 === 0 ? '#AFC2A0' : '#E2D9AE', opacity: i % 3 === 2 ? .64 : .78 },
      blendWidthMm: Math.round((eroded ? 445 : 330) * scale), renderOrder: 1 })
  }
  for (const [i, [center, rx, ry, angle, owner]] of layout.outcrops.entries()) {
    const stone = paint(scene, SHORE_MATERIAL_IDS.rockDry).base
    land[owner].surfaceStyle!.overlays.push({ id: `terrain-ascent-outcrop-${i}`,
      boundaryMm: groundCoverPatch(center, rx * scale, ry * scale, seed, `outcrop/${i}`, angle),
      paint: { ...stone, tint: eroded ? '#B5B096' : '#D1CEC2', opacity: eroded ? .59 : .86 },
      blendWidthMm: Math.round((eroded ? 425 : 190) * scale), renderOrder: 1 })
  }
  for (const [i, stops] of trails.entries()) {
    const owner = land[i], id = COASTAL_TRAIL_IDS[i]
    const segments = smoothConnectionControls(stops).map((segment, index) => ({ id: `${id}-${index}`, ...segment }))
    const centerlineMm = sampleVisualBoundary({ segments, closed: false, sampleSpacingMm: Math.round(scale * 1300), toleranceMm: Math.round(scale * 56) }).points
    const road: Path = { id, floorId: FLOOR, visibility: 'public', editLocked: false, centerlineMm, widthMm,
      supportRefs: [ref(owner)], renderOrder: 0, movementCostMultiplier: 1, boundaryBlendMm: eroded ? Math.round(Math.min(385, 185 * scale)) : weathered ? 88 : 116,
      surfaceStyle: eroded ? { ...dirt, base: { ...dirt.base, tint: '#D0BD96' } } : dirt }
    if (!polygonValid(pathPolygon(road), true)) road.centerlineMm = stops
    scene.paths[id] = road
    scene.entityLayers[id] = GROUND
    const verge = trailGrassOutline(stops, widthMm, scale, seed, i)
    owner.surfaceStyle!.overlays.push({ id: `${id}-grass`, boundaryMm: verge,
      paint: { ...grass, tint: eroded ? '#AFBB91' : weathered ? '#B5C79A' : '#D4DBB1', opacity: eroded ? .71 : weathered ? .91 : .83 },
      blendWidthMm: eroded ? Math.min(550, Math.round(395 * scale)) : weathered ? Math.min(185, Math.round(125 * scale)) : Math.min(275, Math.round(167 * scale)), renderOrder: 2 })
  }
  for (const [i, cap] of [trails[0][0], trails[2].at(-1)!].entries()) {
    land[i ? 2 : 0].surfaceStyle!.overlays.push({ id: `terrain-ascent-clearing-${i}`,
      boundaryMm: groundCoverPatch(cap, 1510 * scale, 920 * scale, seed, `clearing/${i}`, .14),
      paint: { ...dirt.base, ...(eroded ? { tint: '#CEBA95' } : {}), opacity: eroded ? .76 : .92 },
      blendWidthMm: eroded ? Math.min(670, Math.round(400 * scale)) : Math.min(435, Math.round(240 * scale)), renderOrder: 3 })
  }
  for (const [i, id] of COASTAL_STAIR_IDS.entries()) {
    const from = trails[i].at(-1)!, to = trails[i + 1][0]
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    const rise = land[i + 1].groundElevationMm - land[i].groundElevationMm
    const depth = weathered ? Math.round(length * .84 / Math.ceil(rise / 190)) : Math.round(Math.min(670, (i ? 247 : 284) * scale))
    const route = straightRockStairRoute(from, to, `${id}-run`, depth)
    route.renderProfile = eroded ? 'naturalRockSteps10' : weathered ? 'naturalRockSteps9' : 'naturalRockSteps8'
    if (layout.stairBends) {
      const points = [from, layout.stairBends[i], to]
      route.segments = points.slice(1).map((end, index) => ({ id: `${id}-run-${index}`, start: points[index], control1: points[index], control2: end, end }))
      route.centerlineMm = sampleConnectionRoute(route)
    }
    // The worn ground under both ends is shared with the adjoining road paint.
    const dx = (to.x - from.x) / length, dy = (to.y - from.y) / length
    for (const [j, end] of [from, to].entries()) {
      const inset = Math.min(widthMm * .20, length * .14) * (j ? -1 : 1)
      const center = p(end.x + dx * inset, end.y + dy * inset)
      land[i + j].surfaceStyle!.overlays.push({ id: `${id}-landing-${j}`,
        boundaryMm: groundCoverPatch(center, widthMm * .71, widthMm * .64, seed, `${id}/wear/${j}`, Math.atan2(dy, dx)),
        paint: { ...dirt.base, ...(eroded ? { tint: '#CEBA95', opacity: .82 } : {}) }, blendWidthMm: eroded ? 260 : 115, renderOrder: 4 })
    }
    const surfaceStyle = paint(scene, SHORE_MATERIAL_IDS.rockDry)
    surfaceStyle.base.tint = eroded ? '#D2D2C6' : weathered ? '#DCE4EA' : '#D9D1BE'
    if (weathered) surfaceStyle.base.tileSizeMm = { width: 1250, height: 1250 }
    scene.terrainConnections[id] = { id, floorId: FLOOR, visibility: 'public', editLocked: false, kind: 'stairs',
      from: { surfaceRef: ref(land[i]), positionMm: from }, to: { surfaceRef: ref(land[i + 1]), positionMm: to },
      widthMm: widthMm + 190, openingId: null, blocksMovement: false, movementCostMultiplier: 1, surfaceStyle, route }
    scene.entityLayers[id] = GROUND
  }
}

export function checkCoastalTrail(scene: SceneDocument) {
  const paths = COASTAL_TRAIL_IDS.map(id => scene.paths[id]), stairs = COASTAL_STAIR_IDS.map(id => scene.terrainConnections[id])
  if (paths.some(path => !path) || stairs.some(stair => !stair)) throw new Error('沿海登高路线缺少路段或石阶。')
  const equal = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y
  for (const [i, stair] of stairs.entries()) {
    const from = scene.terrainAreas[stair.from.surfaceRef.id], to = scene.terrainAreas[stair.to.surfaceRef.id]
    if (!from || !to || to.groundElevationMm <= from.groundElevationMm
      || !equal(paths[i].centerlineMm.at(-1)!, stair.from.positionMm) || !equal(paths[i + 1].centerlineMm[0], stair.to.positionMm)) {
      throw new Error('登高石阶须接到前后两段道路，并从较低支撑面登上实际岩台。')
    }
  }
  const pointsMm = paths.flatMap((path, i) => [...path.centerlineMm, ...(stairs[i]?.route?.centerlineMm.slice(1, -1) ?? [])])
  const result = checkTerrainRoute(scene, { floorId: paths[0].floorId, pointsMm, widthMm: 1100 })
  if (!result.ok) throw new Error(`山脚到峰顶的完整通行带未通过：${result.issues.map(issue => `${issue.entityId ?? ''}${issue.code} ${issue.message}`).join('；')}`)
  return result
}

function ellipseRing(center: PointMm, radiusX: number, radiusY: number, steps = 16, phase = 0): PointMm[] {
  return Array.from({ length: steps }, (_, index) => {
    const angle = phase + index * Math.PI * 2 / steps
    return p(center.x + Math.cos(angle) * radiusX, center.y + Math.sin(angle) * radiusY)
  })
}

function addT3Boundary(scene: SceneDocument, id: string, area: TerrainArea, input: TerrainGenerationInput, look: VisualEdgeLook['kind'] = 'grass'): void {
  const ring = terrainPoints(area)
  const scale=Math.min(input.widthMm/24000,input.heightMm/18000)
  const curve: VisualBoundary = { ...entity(id), closed: true, sampleSpacingMm: input.algorithmVersion===4?Math.min(20000,Math.round((input.quality==='detailed'?700:1200)*scale)):20000, toleranceMm: input.algorithmVersion===4?Math.min(1000,Math.round((input.quality==='detailed'?45:80)*scale)):90,
    segments: ring.map((start, index) => { const end = ring[(index + 1) % ring.length]; return { id: `${id}-c${index}`, start: { ...start }, control1: { ...start }, control2: { ...end }, end: { ...end } } }), binding: { kind: 'decoration' } }
  area.boundaryMm = sampleVisualBoundary(curve).points.map((positionMm, index) => ({ id: `${area.id}-p${index}`, segmentId: `${area.id}-s${index}`, positionMm }))
  curve.binding = { kind: 'terrain', sides: [{ areaId: area.id, startPointId: area.boundaryMm[0].id, endPointId: area.boundaryMm[0].id, reverse: false }] }
  visualBase(scene)!.boundaries[id] = curve
  addLook(scene, id, look, input)
}

function t3Rectangle(x: number, y: number, width: number, height: number): PointMm[] {
  return [p(x, y), p(x + width, y), p(x + width, y + height), p(x, y + height)]
}

function addT3River(scene: SceneDocument, input: TerrainGenerationInput, width: number, height: number, variant: number): { water: TerrainArea; shallow: TerrainArea | null } {
  const centreX = width * (.42 + variant * .035), halfWidth = Math.max(1200, Math.round(width * .055)), midY = height * (.52 + (variant % 2 ? .04 : -.03)), gap = 1800
  const margin = 1000
  const northMid = Math.round((margin + midY - gap) / 2), bend = Math.round(width * .009)
  const north = [p(centreX - halfWidth, margin), p(centreX + halfWidth, margin), p(centreX + halfWidth - bend, northMid),
    p(centreX + halfWidth, midY - gap), p(centreX - halfWidth, midY - gap), p(centreX - halfWidth - bend, northMid)]
  const southMid = Math.round((midY + gap + height - margin) / 2)
  const south = [p(centreX - halfWidth, midY + gap), p(centreX + halfWidth, midY + gap), p(centreX + halfWidth + bend, southMid),
    p(centreX + halfWidth, height - margin), p(centreX - halfWidth, height - margin), p(centreX - halfWidth + bend, southMid)]
  const waterNorth = addTerrain(scene, 'terrain-water-north', north, input, 'water', { coveragePriority: 2 })
  const waterSouth = addTerrain(scene, 'terrain-water-south', south, input, 'water', { coveragePriority: 2 })
  addT3Boundary(scene, 'terrain-river-north-curve', waterNorth, input, 'shore')
  addT3Boundary(scene, 'terrain-river-south-curve', waterSouth, input, 'shore')
  const shallow = addTerrain(scene, 'terrain-shallow', t3Rectangle(centreX - halfWidth, midY - gap, halfWidth * 2, gap * 2), input, 'water',
    { groundElevationMm: 200, coveragePriority: 3, blocksMovement: false, movementCostMultiplier: 1.35 })
  shallow.surfaceStyle = paint(scene, materialKey(input.kind, 'low'))
  shallow.surfaceStyle.base.tint = '#B7C5A3'
  addT3Boundary(scene, 'terrain-shallow-curve', shallow, input, 'grass')
  // Keep both endpoints strictly inside their declared support. A boundary
  // point is valid for pointOnSurface but contributes no interior transition
  // interval to the full corridor checker.
  const shallowLeft = p(centreX - halfWidth + 700, midY), shallowRight = p(centreX + halfWidth - 700, midY)
  const low = scene.terrainAreas['terrain-low']
  if (low) {
    scene.terrainConnections['terrain-shallow-left'] = { id: 'terrain-shallow-left', floorId: FLOOR, editLocked: false, visibility: 'public', kind: 'ramp',
      from: { surfaceRef: { kind: 'terrainArea', id: low.id }, positionMm: p(shallowLeft.x - 1200, shallowLeft.y) }, to: { surfaceRef: { kind: 'terrainArea', id: shallow.id }, positionMm: shallowLeft },
      widthMm: 1400, openingId: null, blocksMovement: false, movementCostMultiplier: 1.2, surfaceStyle: paint(scene, materialKey(input.kind, 'water')) }
    scene.terrainConnections['terrain-shallow-right'] = { id: 'terrain-shallow-right', floorId: FLOOR, editLocked: false, visibility: 'public', kind: 'ramp',
      from: { surfaceRef: { kind: 'terrainArea', id: shallow.id }, positionMm: shallowRight }, to: { surfaceRef: { kind: 'terrainArea', id: low.id }, positionMm: p(shallowRight.x + 1200, shallowRight.y) },
      widthMm: 1400, openingId: null, blocksMovement: false, movementCostMultiplier: 1.2, surfaceStyle: paint(scene, materialKey(input.kind, 'low')) }
    scene.entityLayers['terrain-shallow-left'] = GROUND; scene.entityLayers['terrain-shallow-right'] = GROUND
  }
  return { water: waterNorth, shallow }
}

function finalizeT3Result(scene: SceneDocument, blank: SceneDocument, input: TerrainGenerationInput, variant: number, bay: PointMm,
  plateauCenterMm: PointMm, activity: TerrainGenerationResult['activity'], route?: TerrainGenerationResult['route'],meter?:ExecutionBudget): TerrainGenerationResult {
  const measured = meter && input.algorithmVersion === INLAND_TERRAIN_VERSION && input.finish === CANYON_DETAIL_FINISH
  if (!measured) chargeGeometryCheck(scene,meter)
  const checked = measured ? measureGeometryChecks(meter, () => validateSceneDocument(scene)) : validateSceneDocument(scene)
  if (!checked.ok) throw new Error(checked.errors.map(issue => `${issue.entityId ?? ''}:${issue.code}`).join('；'))
  const document = checked.document, managedTargets: TerrainManagedTarget[] = [
    ...Object.keys(document.terrainAreas).map(id => ({ kind: 'terrainArea' as const, id })), ...Object.keys(document.terrainConnections).map(id => ({ kind: 'terrainConnection' as const, id })),
    ...Object.keys(document.paths).map(id => ({ kind: 'path' as const, id })), ...Object.keys(document.props).map(id => ({ kind: 'prop' as const, id })), ...Object.keys(visualBase(document)!.boundaries).map(id => ({ kind: 'visualBoundary' as const, id })),
    ...Object.keys(visualBase(document)!.edgeLooks).map(id => ({ kind: 'visualEdgeLook' as const, id })),
  ]
  const terrainPointsCount = Object.values(document.terrainAreas).reduce((sum, area) => sum + area.boundaryMm.length, 0), legacyTotal = visualCommandCost(blank, document)
  const physicalEntities = LAYER_ENTITY_COLLECTIONS.reduce((sum, key) => sum + Object.keys(document[key]).length, 0)
  const visualEntities = (['boundaries', 'edgeLooks', 'lights', 'fogs', 'filters'] as const).reduce((sum, key) => sum + Object.keys(visualBase(document)![key]).length, 0)
  const curveSegments = Object.values(visualBase(document)!.boundaries).reduce((sum, boundary) => sum + boundary.segments.length, 0)
  const overlays = Object.values(document.terrainAreas).reduce((sum, area) => sum + (area.surfaceStyle?.overlays.length ?? 0), 0)
  const recommendedGenerationRecords = generationRecordCost(managedTargets.length, activity.boundaryMm.length, route?.pointsMm.length ?? 0), total = legacyTotal + recommendedGenerationRecords
  if (input.algorithmVersion !== 4 && input.algorithmVersion !== INLAND_TERRAIN_VERSION && total > 256) throw new Error(`完整生成实际成本${total}超过256（旧实体/采样/控制${legacyTotal}，规则/管理/活动${recommendedGenerationRecords}）。`)
  const boundaries = Object.values(visualBase(document)!.boundaries)
  const names = { island: '岩岛', coast: '海岸', river: '林间渡河', lake: '静水内湖', forest: '林缘空地', hill: '缓坡丘陵', mixed: '河谷混合地貌' } as const
  return { document, input, skeleton: { variant, name: names[input.kind], bayDirection: bay,
    plateauCenterMm, gridColumns: 48, gridRows: 36, simplificationErrorMm: 200, fitErrorMm: maximumFitDisplacement(...boundaries) }, activity, ...(route ? { route } : {}), managedTargets,
    cost: { physicalEntities, terrainPoints: terrainPointsCount, terrainSegments: terrainPointsCount, pathPoints: Object.values(document.paths).reduce((sum, path) => sum + path.centerlineMm.length, 0), visualEntities, curveSegments, overlays, legacyTotal, recommendedGenerationRecords, total } }
}

function addT3Ramp(scene: SceneDocument, low: TerrainArea, high: TerrainArea, input: TerrainGenerationInput,meter?:ExecutionBudget): void {
  const ring = terrainPoints(high), left = Math.min(...ring.map(point => point.x)), right = Math.max(...ring.map(point => point.x)),
    top = Math.min(...ring.map(point => point.y)), bottom = Math.max(...ring.map(point => point.y)), y = Math.round((top + bottom) / 2)
  const from = p(left - 1200, y), to = p(left + 1200, y), id = 'terrain-stairs'
  scene.terrainConnections[id] = { id, floorId: FLOOR, editLocked: false, visibility: 'public', kind: 'ramp',
    from: { surfaceRef: { kind: 'terrainArea', id: low.id }, positionMm: from }, to: { surfaceRef: { kind: 'terrainArea', id: high.id }, positionMm: to },
    widthMm: 1500, openingId: null, blocksMovement: false, movementCostMultiplier: 1, surfaceStyle: paint(scene, materialKey(input.kind, 'low')) }
  scene.entityLayers[id] = GROUND
  chargeGeometryCheck(scene,meter)
  const errors = validateGeometry(scene).errors
  if (errors.length) { delete scene.terrainConnections[id]; delete scene.entityLayers[id]; throw new Error(`T3高差连接未通过完整几何检查：${errors.map(issue => `${issue.entityId ?? ''}:${issue.code}`).join(',')}`) }
  if (right <= left) throw new Error('T3高地区域必须有正宽度。')
}

function addT3Route(scene: SceneDocument, input: TerrainGenerationInput,meter?:ExecutionBudget): TerrainGenerationResult['route'] {
  if (!input.route) return undefined
  const request = input.route, searchScene = cloneJson(scene)
  if (request.crossing === 'ground' && searchScene.terrainAreas['terrain-shallow']) searchScene.terrainAreas['terrain-shallow'].blocksMovement = true
  chargeGeometryCheck(scene,meter)
  const found = searchTerrainRoute(searchScene, { floorId: FLOOR, ...request, gridMm: 1500, maxNodes: 2048, maxSegments: 31 })
  meter?.charge({gridNodes:found.expandedNodes})
  if (!found.ok) throw new TerrainRouteGenerationError('terrain_route_search_failed', `指定路线未通过有限搜索：${found.issues.map(issue => issue.message).join('；')}`)
  const checked = checkTerrainRoute(scene, { floorId: FLOOR, pointsMm: found.points, widthMm: request.widthMm })
  if (!checked.ok) throw new TerrainRouteGenerationError('terrain_route_clearance_failed', `指定路线完整转角净宽未通过：${checked.issues.map(issue => issue.message).join('；')}`)
  const id = 'terrain-route'
  scene.paths[id] = { id, floorId: FLOOR, visibility: 'public', editLocked: false, centerlineMm: found.points.map(point => ({ ...point })), widthMm: request.widthMm,
    supportRefs: checked.supportRefs, surfaceStyle: paint(scene, materialKey(input.kind, 'low')), movementCostMultiplier: 1, renderOrder: 0 }
  scene.paths[id].surfaceStyle!.base.tint = '#CCAE85'
  scene.entityLayers[id] = DETAILS
  return { pointsMm: found.points.map(point => ({ ...point })), widthMm: request.widthMm, expandedNodes: found.expandedNodes }
}

function generateT3TerrainDocument(blank: SceneDocument, input: TerrainGenerationInput, variant: number, bay: PointMm,meter?:ExecutionBudget,forestLayout?:ForestSkeletonV8): TerrainGenerationResult {
  const { widthMm: width, heightMm: height, seed } = input, scene = cloneJson(blank), bounds = t3Rectangle(0, 0, width, height)
  const low = addTerrain(scene, 'terrain-low', bounds, input, 'low')
  const highCenter = forestLayout?.plateauCenterMm ?? (input.kind === 'lake' ? p(width * .76, height * .72) : input.kind === 'river' || input.kind === 'mixed' ? p(width * .8, height * (.28 + (variant % 2) * .025))
    : input.kind === 'forest' ? p(width * .72, height * .45) : p(width * (.5 + (variant - 2) * .035), height * .45))
  const highHalfWidth = width * (input.kind === 'river' || input.kind === 'mixed' ? .13 : .18)
  const high = addTerrain(scene, 'terrain-high', forestLayout?.plateauPointsMm ?? [p(highCenter.x - highHalfWidth, highCenter.y - height * .1),
    p(highCenter.x - width * .025, highCenter.y - height * .16), p(highCenter.x + highHalfWidth, highCenter.y - height * .07),
    p(highCenter.x + highHalfWidth - width * .015, highCenter.y + height * .1), p(highCenter.x - width * .035, highCenter.y + height * .16),
    p(highCenter.x - highHalfWidth, highCenter.y + height * .1)], input, 'high', { coveragePriority: 4 })
  addT3Boundary(scene, 'terrain-high-curve', high, input, 'cliff')
  if (input.kind === 'river' || input.kind === 'mixed') addT3River(scene, input, width, height, variant)
  if (input.kind === 'lake') {
    const lake = addTerrain(scene, 'terrain-lake', ellipseRing(p(width * .34, height * .43), width * .2, height * .25, 12, variant * .13), input, 'water', { coveragePriority: 3 })
    addT3Boundary(scene, 'terrain-lake-curve', lake, input, 'shore')
  }
  if (input.kind === 'forest' || input.kind === 'mixed' || input.kind === 'lake') {
    const forestPoints = forestLayout?.forestPointsMm ?? (input.kind === 'lake' ? [p(width * .62, height * .12), p(width * .83, height * .1), p(width * .92, height * .23), p(width * .88, height * .42), p(width * .63, height * .4), p(width * .59, height * .25)] : [p(width * .08, height * .16), p(width * .28, height * .1), p(width * .34, height * .28), p(width * .3, height * .55),
      p(width * .13, height * .62), p(width * .05, height * .4)])
    const forest = addTerrain(scene, 'terrain-forest', forestPoints, input, 'low', { coveragePriority: 2, blocksMovement: false, movementCostMultiplier: 1.35 })
    forest.surfaceStyle = paint(scene, materialKey(input.kind, 'high'))
    addT3Boundary(scene, 'terrain-forest-curve', forest, input, 'grass')
  }
  if ('edgeFinish' in input && input.edgeFinish) {
    const base = naturalEdgeStyle(input.edgeFinish)
    for (const area of Object.values(scene.terrainAreas)) {
      if (area === high || area.id.startsWith('terrain-water') || area.id === 'terrain-lake') area.edgeFinish = { base: { ...base }, local: {} }
    }
  }
  const activity = activityArea(scene, highCenter, input)
  if(forestLayout)findStairs(scene,low,high,input,activity,meter,'ramp')
  else addT3Ramp(scene, low, high, input,meter)
  const route = addT3Route(scene, input,meter)
  placeProps(scene, input, activity,meter)
  const fixedIndex = TERRAIN_FIXED_SEEDS.indexOf(seed), direction = variants[fixedIndex >= 0 ? fixedIndex : variant].bay
  const result=finalizeT3Result(scene, blank, input, variant, direction, highCenter, activity, route,meter)
  return forestLayout ? {...result,skeleton:{...result.skeleton,name:forestLayout.name}} : result
}

/** Pure complete-result generator. No clock, DOM, bitmap, network or shared mutable PRNG is read. */
export function generateTerrainDocument(base: SceneDocument, rawInput: unknown): TerrainGenerationResult {
  return generateTerrainCore(base, parseInput(rawInput))
}
export function generateTerrainDocumentV4(base: SceneDocument, rawInput: unknown): TerrainGenerationResult {
  const input=terrainGenerationInputV4Schema.parse(captureJson(rawInput))
  return generateTerrainCore(base,input)
}
/** Only the independent v8 entry can select a new forest skeleton. */
export function generateForestGeometryV8(base:SceneDocument,rawInput:unknown):TerrainGenerationResult {
  const input=terrainGenerationInputV8Schema.parse(captureJson(rawInput))
  return generateTerrainCore(base,{...input,algorithmVersion:4},true)
}
export function generateCoastGeometryV9(base: SceneDocument, rawInput: unknown): TerrainGenerationResult {
  const input = terrainGenerationInputV9Schema.parse(captureJson(rawInput))
  return generateTerrainCore(base, { ...input, algorithmVersion: 4 }, false, coastSkeletonV9(input))
}
export function generateCoastalGeometryV10(base: SceneDocument, rawInput: unknown): TerrainGenerationResult {
  const input = terrainGenerationInputV10Schema.parse(captureJson(rawInput))
  return generateTerrainCore(base, { ...input, algorithmVersion: 4 }, false, input.kind === 'coast' ? coastSkeletonV9(input) : undefined, COASTAL_ASCENT_VERSION)
}
export function generateCoastalGeometryV11(base: SceneDocument, rawInput: unknown): TerrainGenerationResult {
  const input = terrainGenerationInputV11Schema.parse(captureJson(rawInput))
  return generateTerrainCore(base, { ...input, algorithmVersion: 4 }, false, input.kind === 'coast' ? coastSkeletonV9(input) : undefined, WEATHERED_COAST_VERSION)
}
export function generateCoastalGeometryV12(base: SceneDocument, rawInput: unknown): TerrainGenerationResult {
  const input = terrainGenerationInputV12Schema.parse(captureJson(rawInput))
  return generateTerrainCore(base, { ...input, algorithmVersion: 4 }, false, input.kind === 'coast' ? coastSkeletonV9(input) : undefined, NATURAL_STONE_COAST_VERSION)
}
export function generateCoastalGeometryV13(base: SceneDocument, rawInput: unknown): TerrainGenerationResult {
  const input = terrainGenerationInputV13Schema.parse(captureJson(rawInput))
  return generateTerrainCore(base, { ...input, algorithmVersion: 4 }, false, input.kind === 'coast' ? coastSkeletonV9(input) : undefined, ERODED_COAST_VERSION)
}
export function generateTerrainDocumentV14(base: SceneDocument, raw: unknown) {
  const input = terrainGenerationInputV14Schema.parse(captureJson(raw))
  if (input.route?.crossing === 'bridge') throw new TerrainRouteGenerationError('terrain_route_bridge_unsupported', '河谷已有接通两岸崖路的木桥。自定路线暂不支持另指定造桥位置。')
  const blank = assertBlank(base, input), scene = cloneJson(blank)
  const budget = taskBudgetProfile(input.budgetProfileId), meter = captureExecutionBudget(budget)
  meter.charge({ candidateAttempts: 1 })
  const fixed = TERRAIN_FIXED_SEEDS.indexOf(input.seed), variant = fixed >= 0 ? fixed : terrainHash32(input.seed + '/skeleton') % 5
  const plan = buildInlandTerrain(scene, input, variant, meter)
  const activity = activityArea(scene, plan.center, input, meter)
  if (plan.detailedCanyon) addCanyonAscent(scene, plan, activity, meter)
  const route = addT3Route(scene, input, meter)
  dressInlandTerrain(scene, input, plan, activity.boundaryMm, meter)
  const center = p((activity.boundaryMm[0].x + activity.boundaryMm[2].x) / 2, (activity.boundaryMm[0].y + activity.boundaryMm[2].y) / 2)
  const result = finalizeT3Result(scene, blank, input, variant, variants[variant].bay, center, activity, route, meter)
  const parseResult = () => terrainGenerationResultV14Schema.parse({ ...result, executionUsage: meter.snapshot(),
    skeleton: { ...result.skeleton, name: plan.name } })
  const validated = plan.detailedCanyon ? measureGeometryChecks(meter, parseResult) : parseResult()
  const usage = meter.snapshot()
  assertTaskBudget(budget, measureTaskBudget(blank, validated.document, undefined, usage))
  return { ...validated, executionUsage: usage }
}
function generateTerrainCore(base:SceneDocument,input:TerrainGenerationInput,forestV8=false,coastV9?: ReturnType<typeof coastSkeletonV9>,
  ascentVersion?: CoastalAscentVersion):TerrainGenerationResult {
  const blank = assertBlank(base, input)
  const budget = input.algorithmVersion === 4 ? taskBudgetProfile(input.budgetProfileId) : undefined
  const meter = budget ? captureExecutionBudget(budget) : undefined
  if (input.route?.crossing === 'bridge') throw new TerrainRouteGenerationError('terrain_route_bridge_unsupported', '当前不支持生成桥梁或跨层桥洞；请选择已有地面或真实浅滩，不会以道路图片替代桥梁支撑。')
  if (input.route && ['island', 'coast'].includes(input.kind)) throw new Error('指定路线当前仅适用于河谷、内湖、森林、丘陵或混合配方。')
  const fixedIndex = TERRAIN_FIXED_SEEDS.indexOf(input.seed), variant = fixedIndex >= 0 ? fixedIndex : terrainHash32(`${input.seed}/skeleton`) % variants.length
  const recipe = variants[variant], bayLength = Math.hypot(recipe.bay.x, recipe.bay.y), bay = { x: recipe.bay.x / bayLength, y: recipe.bay.y / bayLength }
  if (['river', 'lake', 'forest', 'hill', 'mixed'].includes(input.kind)) {
    meter?.charge({candidateAttempts:1})
    const result=generateT3TerrainDocument(blank,input,variant,bay,meter,forestV8?forestSkeletonV8(input,variant):undefined)
    if(budget)assertTaskBudget(budget,measureTaskBudget(blank,result.document,undefined,meter!.snapshot()))
    return meter?{...result,executionUsage:meter.snapshot()}:result
  }
  const { widthMm: width, heightMm: height, seed } = input, scale = Math.min(width / 24000, height / 18000), centre = p(width * .5, height * .5)
  const eroded = ascentVersion === ERODED_COAST_VERSION
  const naturalStones = eroded || ascentVersion === NATURAL_STONE_COAST_VERSION
  const ascent = ascentVersion ? coastalAscentLayout(input, coastV9, naturalStones, eroded) : undefined
  const weathered = naturalStones || ascentVersion === WEATHERED_COAST_VERSION
  const highland = highlandSkeletons[variant]
  const islandV3 = !ascent && input.kind==='island' && (input.algorithmVersion === 3 || input.algorithmVersion === 4) ? islandSkeletonV3(input, variant) : undefined
  const plateauCenter = ascent?.center ?? coastV9?.plateauCenter ?? islandV3?.plateauCenter ?? (input.kind === 'island' ? p(width * highland.island[0], height * highland.island[1])
    : p(width * (.28 + variant * .105), height * .76))
  const ridge = coastV9?.ridge ?? islandV3?.ridge ?? highland.knots.map(([x, y, radius]) => ({ x: plateauCenter.x + width * x, y: plateauCenter.y + height * y, radius: radius * scale }))
  const qualityColumns=input.algorithmVersion===4?(input.quality==='detailed'?{small:80,standard:112,expanded:160}:{small:64,standard:80,expanded:96})[input.budgetProfileId]:48
  const columns = qualityColumns, rows = input.algorithmVersion===4?Math.max(2,Math.round(columns*height/width)):36, grid = { widthMm: width, heightMm: height, columns, rows }
  const islandField = (x: number, y: number) => {
    const dx = (x - centre.x) / (width * recipe.rx), dy = (y - centre.y) / (height * recipe.ry), along = dx * bay.x + dy * bay.y, across = dx * bay.y - dy * bay.x
    const bayDistance = ((along - .74) / .34) ** 2 + (across / .28) ** 2, bayCut = .92 / (1 + bayDistance * bayDistance)
    const noise = terrainValueNoise(seed, 'land/low', x / (width * .3), y / (height * .3)) * .14 + terrainValueNoise(seed, 'land/middle', x / (width * .12), y / (height * .12)) * .035
    return Math.round((1 - dx * dx - dy * dy - bayCut + recipe.lobe * across * along + noise) * 1000000) / 1000000
  }
  const coastField = (x: number, y: number) => {
    const u = x / width, bayX = .2 + variant * .13, cove = Math.max(0, 1 - ((u - bayX) / .19) ** 2), cape = Math.max(0, 1 - ((u - ((bayX + .43) % .8 + .1)) / .23) ** 2)
    const shore = height * (.38 + .16 * cove * cove - .12 * cape * cape + terrainValueNoise(seed, 'coast/low', u * 3.5, .37) * .045 + terrainValueNoise(seed, 'coast/middle', u * 8, .73) * .018)
    return Math.round(y - shore)
  }
  const plateauField = (x: number, y: number) => {
    let field = -Infinity
    for (let index = 1; index < ridge.length; index++) {
      const a = ridge[index - 1], b = ridge[index], dx = b.x - a.x, dy = b.y - a.y
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)))
      const radius = a.radius + (b.radius - a.radius) * t, nx = (x - a.x - dx * t) / radius, ny = (y - a.y - dy * t) / radius
      field = Math.max(field, 1 - nx * nx - ny * ny)
    }
    const shaped = field + terrainValueNoise(seed, 'plateau/low', x / (width * .18), y / (height * .18)) * .08
    const inland = coastV9 ? Math.min(shaped, (y - coastV9.shorelineAt(x) - height * .055) / (2000 * scale)) : shaped
    return Math.round(inland * 1000000) / 1000000
  }
  const shorelineAt = ascent?.shorelineAt
  const lowField = shorelineAt ? (x: number, y: number) => Math.round(y - shorelineAt(x)) : coastV9 ? coastV9.field
    : islandV3?.field ?? ((input.algorithmVersion === 2 || input.algorithmVersion === 4) ? shorelineFieldV2(input, variant, bay, recipe) : input.kind === 'island' ? islandField : coastField)
  const metered=(field:(x:number,y:number)=>number)=>(x:number,y:number)=>{meter?.charge({fieldEvaluations:1});return field(x,y)}
  const fieldCount = Number(!ascent?.islandOutline) + Number(!ascent)
  meter?.charge({gridNodes:(columns+1)*(rows+1)*fieldCount})
  const lowContours = ascent?.islandOutline ? [] : extractTerrainContours(grid, metered(lowField)), highContours = ascent ? [] : extractTerrainContours(grid, metered(plateauField))
  if ((!ascent?.islandOutline && (lowContours.length !== 1 || lowContours[0].closed !== (input.kind === 'island')))
    || !ascent && (highContours.length !== 1 || !highContours[0].closed)) throw new Error('首批生成出现额外分量/孔洞或意外开放边界；未静默删除。')
  const failures: string[] = []
  for (const error of input.algorithmVersion===4 ? [input.quality==='detailed'?80:140] : [140, 220, 340, 500]) {
    meter?.charge({candidateAttempts:1})
    try {
      const scene = cloneJson(blank), lowPoints = ascent?.islandOutline ?? simplifyTerrainContour(lowContours[0], error * scale), highPoints = ascent?.summit ?? simplifyTerrainContour(highContours[0], error * scale)
      if (lowPoints.length > (input.algorithmVersion===4?32:24) || highPoints.length > (input.algorithmVersion===4?32:20)) throw new Error(`轮廓复杂度超过有限控制段预算（${lowPoints.length}/${highPoints.length}）。`)
      const lowCurve = cubicBoundary('terrain-coast-curve', lowPoints, input.kind === 'island', input, !!coastV9), highCurve = cubicBoundary('terrain-high-curve', highPoints, true, input)
      if (islandV3 && input.algorithmVersion !== 4) {
        // Preserve the broad corners under the same physical/display sampling.
        // The explicit v3 candidate reserves real budget for two reef entities.
        lowCurve.sampleSpacingMm = Math.min(20000, Math.round(3000 * scale))
        highCurve.sampleSpacingMm = Math.min(20000, Math.round(2200 * scale))
        lowCurve.toleranceMm = highCurve.toleranceMm = Math.min(1000, Math.round(180 * scale))
      }
      if(input.algorithmVersion===4){
        const spacing=(ascent ? input.quality === 'detailed' ? 1250 : 1720 : input.quality==='detailed'?700:1200)*scale
        const tolerance=(ascent ? input.quality === 'detailed' ? 68 : 104 : input.quality==='detailed'?45:80)*scale
        lowCurve.sampleSpacingMm=highCurve.sampleSpacingMm=Math.min(20000,Math.round(spacing))
        lowCurve.toleranceMm=highCurve.toleranceMm=Math.min(1000,Math.round(tolerance))
      }
      const benchSampling = { spacing: highCurve.sampleSpacingMm, tolerance: highCurve.toleranceMm }
      if (eroded) {
        if (input.kind === 'coast') { benchSampling.spacing = Math.round(1330 * scale); benchSampling.tolerance = Math.round(75 * scale) }
        highCurve.sampleSpacingMm = Math.round(1120 * scale)
        highCurve.toleranceMm = Math.round(53 * scale)
      }
      const samples = sampleVisualBoundary(lowCurve).points
      let low: TerrainArea
      if (input.kind === 'island') {
        addTerrain(scene, 'terrain-water', [p(0, 0), p(width, 0), p(width, height), p(0, height)], input, 'water')
        low = addBoundArea(scene, lowCurve, input, 'low')
      } else {
        low = addTerrain(scene, 'terrain-low', [...samples, p(width, height), p(0, height)], input, 'low')
        const water = addTerrain(scene, 'terrain-water', [p(0, 0), p(width, 0), ...[...samples].reverse()], input, 'water')
        lowCurve.binding = { kind: 'terrain', sides: [{ areaId: low.id, startPointId: low.boundaryMm[0].id, endPointId: low.boundaryMm[samples.length - 1].id, reverse: false },
          { areaId: water.id, startPointId: water.boundaryMm[2].id, endPointId: water.boundaryMm.at(-1)!.id, reverse: true }] }
        visualBase(scene)!.boundaries[lowCurve.id] = lowCurve
      }
      const high = addBoundArea(scene, highCurve, input, 'high')
      if (!polygonInside(terrainPoints(high), terrainPoints(low))) throw new Error('高台完整轮廓不完全位于陆地内。')
      for (const [index, points] of (ascent?.reefs ?? islandV3?.reefs ?? []).entries()) {
        if (polygonsOverlap(points, terrainPoints(low))) throw new Error('离岸礁石与主陆块重叠。')
        const groundElevationMm = naturalStones ? [235, 510, 760, 640, 285][index] : 320 + (index * 271 % 830)
        const reef = addTerrain(scene, `terrain-reef-${index}`, points, input, 'low', ascent ? { groundElevationMm } : {})
        if (naturalStones) shapeCoastalReef(reef, index, seed, scale, meter)
      }
      if (ascent) {
        const benchCurve = cubicBoundary('terrain-bench-curve', ascent.bench, true, input)
        benchCurve.sampleSpacingMm = benchSampling.spacing
        benchCurve.toleranceMm = benchSampling.tolerance
        const bench = addBoundArea(scene, benchCurve, input, 'high', 'terrain-bench')
        if (!polygonInside(terrainPoints(bench), terrainPoints(low)) || !polygonInside(terrainPoints(high), terrainPoints(bench))) throw new Error('登高岩台没有完整包住峰顶，或越过真实岸线。')
        bench.groundElevationMm = ascent.benchHeightMm
        high.groundElevationMm = ascent.summitHeightMm
        high.coveragePriority = 3
        for (const area of [bench, high]) area.surfaceStyle = paint(scene, SHORE_MATERIAL_IDS.rockDry)
        addCoastalTrail(scene, [low, bench, high], ascent, seed, weathered, eroded)
      }
      const activity = activityArea(scene, plateauCenter, input, ascent ? meter : undefined)
      if (!ascent) findStairs(scene, low, high, input, activity, meter, 'stairs', !!coastV9)
      if (coastV9 && !ascent) {
        const stairs = scene.terrainConnections['terrain-stairs']
        stairs.surfaceStyle = paint(scene, SHORE_MATERIAL_IDS.rockDry)
        stairs.surfaceStyle.base.tint = '#909f9b'
        high.surfaceStyle = paint(scene, SHORE_MATERIAL_IDS.rockDry)
        const water = scene.terrainAreas['terrain-water']
        const wash = paint(scene, SHORE_MATERIAL_IDS.waterShallow).base
        wash.opacity = .32
        water.surfaceStyle!.overlays.push({ id: 'terrain-coast-tidal-shelf', paint: wash, blendWidthMm: Math.round(400 * scale), renderOrder: 0,
          boundaryMm: [...samples.map(({ x, y }) => p(x, y - coastV9.shallowsWidth(x))), ...[...samples].reverse()] })
        const dunes = Array.from({ length: 25 }, (_, i) => {
          const x = Math.round(width * i / 24)
          return { x, y: coastV9.duneAt(x) }
        })
        const grass = paint(scene, SHORE_MATERIAL_IDS.grass)
        grass.base.opacity = .94
        grass.base.tint = '#a6b5a0'
        const inland = [...dunes, p(width, height), p(0, height)]
        if (!polygonInside(inland, terrainPoints(low))) throw new Error('海岸草地跨入真实水面。')
        low.surfaceStyle!.overlays.push({ id: 'terrain-coast-inland-cover', boundaryMm: inland, paint: grass.base,
          blendWidthMm: Math.round(550 * scale), renderOrder: 0 })
        const crestCover = ellipseRing(plateauCenter, 1520 * scale, 1830 * scale, 11, .35)
        if (polygonInside(crestCover, terrainPoints(high))) high.surfaceStyle.overlays.push({ id: 'terrain-coast-ridge-grass', boundaryMm: crestCover,
          paint: { ...grass.base, opacity: .72 }, blendWidthMm: Math.round(540 * scale), renderOrder: 0 })
        const lowOutline = terrainPoints(low), highOutline = terrainPoints(high)
        for (let i = 1; i <= 7; i++) {
          const x = width * (.08 + .84 * terrainRandomUnit(seed, `coast-v9/ground-cover/${i}/x`))
          const inlandY = coastV9.duneAt(x)
          const t = .18 + .52 * terrainRandomUnit(seed, `coast-v9/ground-cover/${i}/y`)
          const center = p(x, inlandY + (height - inlandY) * t)
          const boundaryMm = ellipseRing(center, scale * 2200, scale * 1000, 13, i * .4).map((point, index) => {
            const variation = .72 + .52 * terrainRandomUnit(seed, `coast-v9/ground-cover/${i}/${index}`)
            return p(center.x + (point.x - center.x) * variation, center.y + (point.y - center.y) * variation)
          })
          if (!polygonInside(boundaryMm, inland) || !polygonInside(boundaryMm, lowOutline) || polygonsOverlap(boundaryMm, highOutline)) continue
          const paint = { ...grass.base, tint: i % 2 ? '#788b70' : '#b7b189', opacity: i % 2 ? .64 : .72 }
          low.surfaceStyle!.overlays.push({ id: `terrain-coast-grass-${i}`, boundaryMm, paint, blendWidthMm: Math.round(440 * scale), renderOrder: i })
        }
      }
      addLook(scene, lowCurve.id, 'shore', input); if (input.kind === 'island') addLook(scene, lowCurve.id, 'cliff', input)
      addLook(scene, highCurve.id, 'cliff', input)
      if (ascent) for (const look of Object.values(visualBase(scene)!.edgeLooks)) look.repeatMm = Math.round(400 * scale)
      if (input.kind === 'island' && !ascent) addLook(scene, highCurve.id, 'grass', input, 'left')
      if (!naturalStones) {
        if (weathered) placeCoastalDressing(scene, seed, activity.boundaryMm, FLOOR, DETAILS, PROPS)
        else placeProps(scene, input, activity,meter,coastV9,!!ascent)
      }
      if (ascent) {
        const bench = scene.terrainAreas['terrain-bench']
        if (eroded) {
          shapeCoastalFootSlope(low, bench, scene.paths[COASTAL_TRAIL_IDS[0]], ascent.center, ascent.slopeToe, scale, meter)
          shapeErodedCoastalRock(bench, low, scene.paths['terrain-bench-trail'], undefined, seed, scale, ascent.bayDirection.x, ascent.slopeToe, meter)
          shapeErodedCoastalRock(high, bench, scene.paths['terrain-summit-trail'], activity.boundaryMm, seed, scale, ascent.bayDirection.x, undefined, meter)
        } else {
          shapeCoastalRock(bench, scene.paths['terrain-bench-trail'], undefined, seed, scale, meter, weathered ? bench.groundElevationMm - low.groundElevationMm : undefined)
          shapeCoastalRock(high, scene.paths['terrain-summit-trail'], activity.boundaryMm, seed, scale, meter, weathered ? high.groundElevationMm - bench.groundElevationMm : undefined)
        }
      }
      if (naturalStones && input.algorithmVersion === 4) {
        placeCoastalDressing(scene, seed, activity.boundaryMm, FLOOR, DETAILS, PROPS, coastalEdgeDetailScale(scale, input.quality))
      }
      if ('edgeFinish' in input && input.edgeFinish) {
        const base = naturalEdgeStyle(input.edgeFinish)
        for (const area of [high, low, scene.terrainAreas['terrain-bench']]) if (area) area.edgeFinish = { base: { ...base }, local: {} }
      }
      chargeGeometryCheck(scene,meter)
      const checked = validateSceneDocument(scene)
      if (!checked.ok) throw new Error(checked.errors.map(issue => `${issue.entityId ?? ''}:${issue.code}`).join('；'))
      if (ascent) { chargeGeometryCheck(scene, meter); checkCoastalTrail(checked.document) }
      const document = checked.document, managedTargets: TerrainManagedTarget[] = [
        ...Object.keys(document.terrainAreas).map(id => ({ kind: 'terrainArea' as const, id })), ...Object.keys(document.terrainConnections).map(id => ({ kind: 'terrainConnection' as const, id })),
        ...Object.keys(document.paths).map(id => ({ kind: 'path' as const, id })), ...Object.keys(document.props).map(id => ({ kind: 'prop' as const, id })), ...Object.keys(visualBase(document)!.boundaries).map(id => ({ kind: 'visualBoundary' as const, id })),
        ...Object.keys(visualBase(document)!.edgeLooks).map(id => ({ kind: 'visualEdgeLook' as const, id })),
      ]
      const terrainPointsCount = Object.values(document.terrainAreas).reduce((sum, area) => sum + area.boundaryMm.length, 0), legacyTotal = visualCommandCost(blank, document)
      const physicalEntities = LAYER_ENTITY_COLLECTIONS.reduce((sum, key) => sum + Object.keys(document[key]).length, 0), visualEntities = (['boundaries', 'edgeLooks', 'lights', 'fogs', 'filters'] as const).reduce((sum, key) => sum + Object.keys(visualBase(document)![key]).length, 0)
      const curveSegments = Object.values(visualBase(document)!.boundaries).reduce((sum, boundary) => sum + boundary.segments.length, 0), overlays = Object.values(document.terrainAreas).reduce((sum, area) => sum + (area.surfaceStyle?.overlays.length ?? 0), 0)
      const recommendedGenerationRecords = generationRecordCost(managedTargets.length, activity.boundaryMm.length), total = legacyTotal + recommendedGenerationRecords
      if (input.algorithmVersion !== 4 && total > 256) throw new Error(`完整生成实际成本${total}超过256（旧实体/采样/控制${legacyTotal}，规则/管理/活动${recommendedGenerationRecords}）。`)
      if(budget)assertTaskBudget(budget,measureTaskBudget(blank,document,undefined,meter!.snapshot()))
      return { document, input, ...(meter?{executionUsage:meter.snapshot()}:{}), skeleton: { variant, name: ascent?.name ?? coastV9?.name ?? islandV3?.name ?? recipe.name, bayDirection: ascent?.bayDirection ?? coastV9?.bayDirection ?? islandV3?.bayDirection ?? bay, plateauCenterMm: plateauCenter, gridColumns: columns, gridRows: rows, simplificationErrorMm: error * scale, fitErrorMm: maximumFitDisplacement(lowCurve, highCurve) }, activity, managedTargets,
        cost: { physicalEntities, terrainPoints: terrainPointsCount, terrainSegments: terrainPointsCount, pathPoints: Object.values(document.paths).reduce((sum, path) => sum + path.centerlineMm.length, 0), visualEntities, curveSegments, overlays, legacyTotal, recommendedGenerationRecords, total } }
    } catch (error) { failures.push(error instanceof Error ? error.message : '未知几何失败。') }
  }
  throw new Error(`${input.algorithmVersion===4?'固定质量档位地形准备未满足硬要求':'四轮有界地形准备均未满足硬要求'}：${failures.join(' | ')}`)
}

/** Convex-hull bound on cubic distance from its source chord, including mm quantization. */
function maximumFitDisplacement(...boundaries: VisualBoundary[]): number {
  let maximum = 0
  for (const boundary of boundaries) for (const segment of boundary.segments) maximum = Math.max(maximum,
    distanceToTerrainSegment(segment.control1, segment.start, segment.end), distanceToTerrainSegment(segment.control2, segment.start, segment.end))
  return Math.ceil(maximum) + 1
}
