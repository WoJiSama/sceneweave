import { pathAttachmentSchema } from '../path-attachments/contracts.js'
import { roomFurnishingPlanSchema } from '../furnishing/contracts.js'
import { waterSurfaceSchema } from '../ocean/contracts.js'
import { floorLinksSchema } from '../floors/links.js'
import { mapGridSchema, mapLayoutSchema, validateMapLayout } from '../floors/map-layout.js'
import { validateOcean } from '../ocean/validation.js'
import { attachmentSurfaceRecordSchema, attachmentRecordSchema } from '../attachments/contracts.js'
import { terrainFacadeSchema } from '../appearance/terrain-facade.js'
import { terrainEdgeFinishSchema } from '../visual/natural-edge-finish.js'
import { rockBodySchema, carvedStripSchema } from '../carved-rock/contracts.js'
import { terrainReliefSchema } from '../geometry/terrain-relief.js'
import { automaticRouteSchema, roadSurfaceSchema } from '../geometry/road-surface.js'
import { terrainInlaySchema } from '../terrain-inlay/persistence.js'
import { staircaseSchema } from '../stairs/contracts.js'
import { imageEnhancementMetadataSchema } from '../image-enhancement/metadata.js'
import { assetRefinementMetadataSchema } from '../asset-refinement/metadata.js'
import { validatePathAttachmentGeometry } from '../path-attachments/validation.js'
import { pathAssemblySchema, pathStyleDefaultsSchema } from '../path-assembly/contracts.js'
import { inspectPathAssemblies } from '../path-assembly/validation.js'
import { inspectBridgeRoadLinks } from '../path-assembly/bridge-link-geometry.js'
import { inspectPipeLinks } from '../path-assembly/pipe-geometry.js'
import { connectionRouteSchema } from '../geometry/connection-route.js'
import { routeWidthSectionsSchema } from '../geometry/route-width.js'
import { decorationSchema, decorationClusterSchema, DECORATION_LIMITS } from '../decorations/contracts.js'
import { validateDecorations } from '../decorations/validation.js'
import { surfaceRuleSchema, SURFACE_RULE_LIMITS } from '../surface-rules/contracts.js'
import { validateSurfaceRules } from '../surface-rules/validation.js'
import { createVisual2Schema, regionalSchema } from '../terrain-generation/contracts.js'
import { validateTerrainContracts } from '../terrain-generation/integrity.js'
import { createVisual3Schema, generation5Schema, legacyTerrainView } from '../terrain-generation/composition-contracts.js'
import { validateCompositionContracts } from '../terrain-generation/composition-integrity.js'
import { z } from 'zod'
import { inspectAttachments } from '../attachments/validation.js'
import { supportsWallReliefStyle } from '../appearance/wall-edge-profile.js'
import { inspectSceneWallReliefBudget } from '../appearance/wall-relief-budget.js'
import { aggregateCoordinatesSchema } from '../aggregates/schema.js'
import { sceneOutputBackgroundSchema } from './scene-background.js'
import { validateAggregateCoordinates } from '../aggregates/state.js'
import { assertCoordinateRoundTrip } from '../aggregates/scene-coordinates.js'
import { visualEnvironmentSchema, visualSystemSchema } from '../visual/schema.js'
import { sceneArtStyleSchema } from '../visual/art-style.js'
import { validateVisualSystem } from '../visual/diagnostics.js'
import { inspectJsonInput } from './json.js'
import { validateGeometry } from '../geometry/geometry.js'
import { geometryDocumentForValidation } from '../commands/domain.js'
import { inspectDependencies } from '../commands/dependencies.js'
import {pathCheckSchema,PATH_CHECK_LIMITS} from '../geometry/path-check-contracts.js'
import { USER_LAYER_LIMIT, type SceneDocument, type Issue } from '../model/scene.js'
import { openingHeightSchema, spatialWallHeight, wallHeightSchema } from '../model/building-height.js'
import { doorPresentationSchema } from '../model/door-presentation.js'
import { propVolumeSchema } from '../model/prop-volume.js'
import {
  id, int, positive, nonnegative, rank, angle, opacity, color, point, size, bounds, unique, ids, strings,
  versionRef, origin, identity, editable, visibility, layer, shadowClass, shadow, appearance, surfaceRef, groundRef,
  style, pathSurfaceStyle, edgeStyle, templateShape, overrideFields, anchor, movementCost, record, timestamp,
  floorArtwork,
} from './primitives.js'

export const userLayerSchema = z.object({
  id, floorId: id, name: z.string().min(1).max(80).refine(value => value.trim() === value && value.length > 0, '图层名称须去除首尾空白且非空'),
  order: z.number().int().min(0).max(USER_LAYER_LIMIT - 1), editLocked: z.boolean(),
}).strict()

const sceneShape = {
  format: z.literal('sceneweave-scene'), schemaVersion: z.literal(1), sceneId: id, revision: nonnegative,
  title: z.string().min(1), createdAt: timestamp, updatedAt: timestamp,
  units: z.object({ world: z.literal('mm'), display: z.enum(['m', 'ft']), gridSizeMm: positive, snapMm: positive, gridVisible: z.boolean() }).strict(),
  exportBoundsMm: bounds,
  outputBackground: sceneOutputBackgroundSchema.optional(),
  artStyle: sceneArtStyleSchema.optional(),
  floors: record(z.object({ id, name: z.string(), boundsMm: bounds, outputBoundsMm: bounds.optional(), artwork: floorArtwork.optional(), environment: visualEnvironmentSchema.optional(), links: floorLinksSchema.optional(), underlayFloorId: id.optional(), mapGrid: mapGridSchema.optional() }).strict()),
  vertices: record(z.object({ ...editable, xMm: int, yMm: int }).strict()),
  regions: record(z.object({ ...editable, boundaryMm: z.array(point).min(3), kind: z.enum(['terrain', 'hazard', 'manualMask', 'partition']), name: z.string().trim().min(1).max(80).optional(),
    blocksMovement: z.boolean(), movementCostMultiplier: z.number().finite().min(1), visibility, preservePublicRooms: z.boolean().optional(),
    showOutlineInOutput: z.boolean().optional() }).strict()),
  generationMetadata: z.object({ generatorVersion: z.string(), seed: z.string(), summary: z.string().optional(), adoptedAt: timestamp }).strict().optional(),

  assets: record(z.object({ id, sha256: z.string().regex(/^[a-f0-9]{64}$/), mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    pixelWidth: positive, pixelHeight: positive, logicalSizeMm: size, licenseRef: id, origin, imageEnhancement: imageEnhancementMetadataSchema.optional(), imageRefinement: assetRefinementMetadataSchema.optional() }).strict()),
  presetSnapshot: z.object({ presetId: id, presetVersion: positive, distanceMode: z.enum(['metric', 'grid', 'abstract']), source: z.string(), gridSizeMm: positive,
    starterPalette: z.literal('standard-v1').optional() }).strict(),
  rooms: record(z.object({ ...editable, boundaryVertexIds: ids.min(3).max(256), purpose: z.string(), visibility,
    accessExpectation: z.enum(['unspecified', 'required', 'intentionalIsolation']), supportRef: groundRef, groundElevationMm: int, floorStyle: style, furnishingPlan: roomFurnishingPlanSchema.optional() }).strict()),
  walls: record(z.object({ ...editable, startVertexId: id, endVertexId: id, thicknessMm: positive, heightMm: wallHeightSchema.optional(), blocksMovement: z.boolean(), blocksSight: z.boolean(), topStyle: style, edgeProfile: z.literal('stone-blocks-v1').optional() }).strict().refine(wall => !wall.edgeProfile || supportsWallReliefStyle(wall.topStyle), '块石外缘需要遗迹石灰岩墙顶材质；更换材质前请先恢复平直外缘。')),
  openings: record(z.object({ ...editable, wallId: id, offsetReferenceVertexId: id, offsetMm: nonnegative, widthMm: positive,
    kind: z.enum(['door', 'window']), state: z.enum(['open', 'closed']), locked: z.boolean(), secret: z.boolean(), revealed: z.boolean(),
    vertical: openingHeightSchema.optional(), presentation: doorPresentationSchema.optional() }).strict()),
  props: record(z.object({ ...editable, ...templateShape, visibility, supportRef: surfaceRef, roomId: id.optional() }).strict()),
  notes: record(z.object({ ...editable, anchor, kind: z.enum(['note', 'clue', 'label']), title: z.string().optional(), text: z.string(), visibility, discovered: z.boolean().optional() }).strict()),
  propDefinitions: record(z.object({ ...identity, name: z.string(), tags: strings, defaultAppearance: appearance, defaultVisualBoundsMm: bounds,
    defaultFootprintMm: size, defaultFootprintOffsetMm: point, defaultBlocksMovement: z.boolean(), defaultBlocksSight: z.boolean(), defaultRenderLayer: layer, defaultShadowClass: shadowClass,
    defaultVolume: propVolumeSchema.optional() }).strict()),
  materials: record(z.object({ ...identity, name: z.string(), tags: strings, textureAssetId: id, defaultTileSizeMm: size,
    applicableSurfaces: z.array(z.enum(['room', 'wall', 'terrain', 'path'])).min(1).refine(unique, '适用表面不能重复'),
    defaultPathPaint: z.object({ alignment: z.literal('route'), rotationDeg: angle }).strict().optional(),
  }).strict().refine(material => !material.defaultPathPaint || material.applicableSurfaces.includes('path'), '材质须适用于道路才可设定沿线铺装。')),
  terrainAreas: record(z.object({ ...editable, visibility, boundaryMm: z.array(z.object({ id, segmentId: id, positionMm: point }).strict()).min(3).max(2048),
    groundElevationMm: int, coveragePriority: rank, surfaceStyle: style, blocksMovement: z.boolean(), blocksSight: z.boolean(), movementCostMultiplier: movementCost,
    rockBody: rockBodySchema.optional(), relief: terrainReliefSchema.optional(), reliefFinish: z.enum(['weathered-v1', 'weathered-v2', 'weathered-v3', 'canyon-strata-v1']).optional(),
    facade: terrainFacadeSchema.nullable().optional(), boundaryBlendMm: int.min(0).max(10000).optional(), waterSurface: waterSurfaceSchema.optional(),
    edgeFinish: terrainEdgeFinishSchema.optional() }).strict()),
  terrainEdges: record(z.object({ ...editable, visibility, source: z.object({ areaId: id, segmentId: id }).strict(), neighborAreaId: id.nullable(),
    kind: z.enum(['shore', 'cliff', 'materialTransition']), shoreline: z.boolean(), blocksMovement: z.boolean(), blocksSight: z.boolean(), surfaceStyle: style, styleOverride: edgeStyle.nullable(), shoreStyle: edgeStyle.optional() }).strict()),
  terrainConnections: record(z.object({ ...editable, visibility, kind: z.enum(['stairs', 'ramp']), from: z.object({ surfaceRef, positionMm: point }).strict(), to: z.object({ surfaceRef, positionMm: point }).strict(),
    widthMm: positive, openingId: id.nullable(), blocksMovement: z.boolean(), movementCostMultiplier: movementCost, surfaceStyle: style, route: connectionRouteSchema.optional(),
    carvedStrip: carvedStripSchema.optional(), terrainInlay: terrainInlaySchema.optional(), staircase: staircaseSchema.optional() }).strict()),
  pathAttachments: record(pathAttachmentSchema).optional(),
  attachmentSurfaces: attachmentSurfaceRecordSchema.optional(),
  attachments: attachmentRecordSchema.optional(),
  paths: record(z.object({ ...editable, visibility, centerlineMm: z.array(point).min(2).max(256), widthMm: positive, supportRefs: z.array(surfaceRef).min(1).refine(unique, '支撑引用不能重复'),
    automaticRoute: automaticRouteSchema.optional(), roadSurface: roadSurfaceSchema.optional(), roadFinish: z.literal('terrain-v1').optional(),
    widthSections: routeWidthSectionsSchema.optional(), staircase: staircaseSchema.optional(), boundaryBlendMm: int.min(0).max(10000).optional(),
    surfaceStyle: pathSurfaceStyle, movementCostMultiplier: movementCost, renderOrder: rank, assembly: pathAssemblySchema.optional() }).strict()),
  prefabDefinitions: record(z.object({ ...identity, name: z.string(), tags: strings, pathStyle: pathStyleDefaultsSchema.optional(), members: z.array(z.object({ key: id, propTemplate: z.object(templateShape).strict() }).strict()).min(1).max(128) }).strict()),
  prefabInstances: record(z.object({ ...editable, visibility, definitionRef: versionRef, anchorMm: point, rotationDeg: angle,
    members: record(z.object({ propId: id.nullable(), overrideFields }).strict()) }).strict()),
  scatterGroups: record(z.object({ ...editable, visibility,
    domain: z.discriminatedUnion('kind', [z.object({ kind: z.literal('area'), areaId: id, boundaryMm: z.array(point).min(3).max(512).optional() }).strict(),
      z.object({ kind: z.literal('path'), pathId: id }).strict(), z.object({ kind: z.literal('edgeBand'), edgeId: id, widthMm: positive }).strict()]),
    palette: z.array(z.object({ key: id, propDefinitionRef: versionRef, weight: positive }).strict()).min(1), seed: z.string().min(1).max(128), algorithmVersion: id,
    gridOriginMm: point, cellSizeMm: positive, densityFactor: opacity, minDistanceMm: positive,
    rotationRangeDeg: z.object({ min: angle, max: angle }).strict().refine(value => value.min <= value.max),
    members: z.record(z.string().regex(/^[a-f0-9]{64}$/), z.object({ propId: id.nullable(), state: z.enum(['managed', 'manual', 'deleted', 'detached']), overrideFields }).strict()),
    exclusions: z.array(z.object({ id, boundaryMm: z.array(point).min(3).max(512), reason: z.enum(['manual', 'delete', 'entrance']), sourceCandidateKey: z.string().regex(/^[a-f0-9]{64}$/).nullable() }).strict()).max(10000),
  }).strict()),
  styleThemes: record(z.object({ ...identity, name: z.string(), materialSuggestions: z.array(versionRef).refine(unique), propSuggestions: z.array(versionRef).refine(unique), prefabSuggestions: z.array(versionRef).refine(unique),
    outline: z.object({ widthMm: nonnegative, color }).strict(),
    openingStyle: z.object({ doorStrokeWidthMm: nonnegative, windowStrokeWidthMm: nonnegative, frameWidthMm: nonnegative, doorFill: color, windowFill: color }).strict(),
    edgeStyles: z.object({ shore: edgeStyle, cliff: edgeStyle, materialTransition: edgeStyle, path: edgeStyle }).strict(),
    shadowPresets: z.object({ none: shadow, furniture: shadow, vegetation: shadow, wall: shadow }).strict(),
    terrainCliff: z.object({ directionDeg: angle, offsetFactor: opacity, maxOffsetMm: nonnegative, blurMm: nonnegative, opacity, color }).strict(),
  }).strict()),
  activeStyleThemeRef: versionRef.nullable(),
  constraints: z.object({ entranceOpeningIds: ids, wallEndClearanceMm: nonnegative, minDoorWidthMm: positive.optional(), minPathWidthMm: positive.optional(),
    pathChecks: z.array(pathCheckSchema).max(PATH_CHECK_LIMITS.checks) }).strict(),

  userLayers: record(userLayerSchema), entityLayers: record(id),
  visual: createVisual3Schema(createVisual2Schema(visualSystemSchema)),
  generation: generation5Schema, mapMode: z.enum(['scene', 'regional']), regional: regionalSchema.nullable(), mapLayout: mapLayoutSchema.optional(),
  decorations: record(decorationSchema).refine(rows => Object.keys(rows).length <= DECORATION_LIMITS.instances, '轻量装饰数量超过4096保护值。'),
  decorationClusters: record(decorationClusterSchema).refine(rows => Object.keys(rows).length <= DECORATION_LIMITS.clusters, '簇状布景数量超过64保护值。'),
  surfaceRules: record(surfaceRuleSchema).refine(rows => Object.keys(rows).length <= SURFACE_RULE_LIMITS.rules, '地表规则数量超过128保护值。'),
}

/** The sole current persisted schema includes every supported capability. */
export const sceneDocumentSchema = z.object({ ...sceneShape,
  schemaVersion: z.literal(1),
  aggregateCoordinates: aggregateCoordinatesSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.aggregateCoordinates?.encoding === 'local') ctx.addIssue({ code: 'custom', message: '局部存储须先解码为完整世界视图。' })
  if ((value.mapMode === 'scene') !== (value.regional === null)) ctx.addIssue({ code: 'custom', message: '场景模式不携带区域数据，区域模式必须携带regional。' })
  if (value.mapMode === 'regional' && ['vertices','rooms','walls','openings','props','terrainAreas','terrainEdges','terrainConnections','paths','prefabInstances','scatterGroups','regions','decorations','decorationClusters','surfaceRules','pathAttachments','attachmentSurfaces','attachments'].some(key => Object.keys(value[key as 'props'] ?? {}).length)) ctx.addIssue({ code: 'custom', message: '区域模式不得携带物理场景实体、轻量装饰或地表规则。' })
})
export const nativeSceneSchema = sceneDocumentSchema

export type ValidationResult = { ok: true; document: SceneDocument; warnings: Issue[] } | { ok: false; errors: Issue[] }
/** Shape capture only. Domain inspection and snapshot certification have separate
 * owners; this result carries no scene-validation certificate. */
export function parseSceneDocument(input: unknown): { ok: true; document: SceneDocument } | Extract<ValidationResult, { ok: false }> {
  const jsonIssue = inspectJsonInput(input, { budgetCode: 'JSON_BUDGET', accessorCode: 'JSON_BUDGET' })
  if (jsonIssue) return { ok: false, errors: [jsonIssue] }
  const parsed = nativeSceneSchema.safeParse(input)
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map(issue => ({ code: 'SCHEMA', message: `${issue.path.join('.') || 'document'}: ${issue.message}` })) }
  return { ok: true, document: parsed.data as SceneDocument }
}

/** Pure domain inspection, never a snapshot certificate. The snapshot owner may
 * supply geometry established by its private, constrained derivation proof. */
export function inspectSceneDocumentDomains(document: SceneDocument, geometry: ReturnType<typeof validateGeometry>): ValidationResult {
  const dependencies = inspectDependencies(document)
  const oceanErrors = validateOcean(document)
  const errors = [...dependencies.errors, ...geometry.errors, ...validateVisualSystem(document), ...validateTerrainContracts(document), ...validateCompositionContracts(document), ...validateDecorations(document), ...validateSurfaceRules(document), ...validateAggregateCoordinates(document), ...validatePathAttachmentGeometry(document), ...inspectAttachments(document), ...inspectSceneWallReliefBudget(geometryDocumentForValidation(document))]
  errors.push(...oceanErrors, ...inspectPathAssemblies(document), ...inspectBridgeRoadLinks(document), ...inspectPipeLinks(document), ...validateMapLayout(document))
  for (const opening of Object.values(document.openings)) {
    const wall = Object.hasOwn(document.walls, opening.wallId) ? document.walls[opening.wallId] : undefined
    if (opening.presentation && opening.kind !== 'door') errors.push({ code: 'OPENING_PRESENTATION', entityId: opening.id, message: '开门表现仅适用于门。' })
    if (opening.vertical && wall && opening.vertical.sillMm + opening.vertical.heightMm > spatialWallHeight(wall)) {
      errors.push({ code: 'OPENING_HEIGHT', entityId: opening.id, message: '门窗底边与洞口高度之和须在所属墙高内。' })
    }
  }
  for (const area of Object.values(document.terrainAreas)) {
    if (area.edgeFinish) {
      const segments = new Set(area.boundaryMm.map(row => row.segmentId))
      if (Object.keys(area.edgeFinish.local).some(id => !segments.has(id))) {
        errors.push({ code: 'TERRAIN_EDGE_FINISH', entityId: area.id, message: '局部大样引用不存在的边段。' })
      }
    }
    if (area.relief && (area.facade || area.waterSurface || area.relief.offsetsMm.some(offset => !Number.isSafeInteger(area.groundElevationMm + offset)))) {
      errors.push({ code: 'TERRAIN_RELIEF', entityId: area.id, message: '连续起伏需要有效高程，适用于陆地及岩体顶部。' })
    }
    if (area.boundaryBlendMm && area.rockBody) errors.push({ code: 'TERRAIN_BLEND', entityId: area.id, message: '实体岩体使用真实侧壳，不能套用平面地形边缘羽化。' })
    if (area.facade && (area.waterSurface || area.rockBody || area.boundaryBlendMm)) errors.push({ code: 'TERRAIN_FACADE', entityId: area.id, message: '立面需要有清晰轮廓的实体平台或屋面。' })
  }
  if (!errors.length) try { assertCoordinateRoundTrip(document) } catch (cause) { errors.push({ code: 'AGGREGATE_COORDINATES', message: cause instanceof Error ? cause.message : String(cause) }) }
  return errors.length ? { ok: false, errors } : { ok: true, document, warnings: geometry.warnings }
}

/** Public validation always computes the complete geometry, including when a
 * caller passes a certified, frozen, or otherwise familiar scene object. */
export function validateSceneDocument(input: unknown): ValidationResult {
  const parsed = parseSceneDocument(input)
  return parsed.ok ? inspectSceneDocumentDomains(parsed.document, validateGeometry(geometryDocumentForValidation(parsed.document))) : parsed
}
export const sceneSchema = sceneDocumentSchema
export const validateScene = validateSceneDocument
