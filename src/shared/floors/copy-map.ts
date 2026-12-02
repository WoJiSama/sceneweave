import { z } from 'zod'
import { geometryIdentityIds } from '../commands/domain.js'
import { canvasGroundId } from '../model/canvas-ground.js'
import type { CompositionContent } from '../model/appearance.js'
import { DECORATION_COLLECTIONS, LAYER_ENTITY_COLLECTIONS, SURFACE_RULE_COLLECTIONS, type SceneDocument } from '../model/scene.js'
import type { PreparationContext } from '../ports/runtime.js'
import { materializedBoundaryHash } from '../terrain-generation/integrity.js'
import { resolveFloorOutput } from './output.js'
import { mapGrid, mapNameSchema } from './map-layout.js'
import { initialMapLayout } from './map-commands.js'
import { id } from '../validation/primitives.js'
import { canonicalJson, cloneJson } from '../validation/json.js'
import { sha256Text } from '../validation/hash.js'
import { assemblyMemberFingerprint, fenceRouteFingerprint } from '../path-assembly/validation.js'
import { derivePathAttachmentAnchor } from '../path-attachments/validation.js'
import { terrainInlayHash } from '../terrain-inlay/scene.js'
import { refreshTerrainTransition } from '../visual/transition.js'

export const copyMapSchema = z.object({ type: z.literal('copyMap'), floorId: id, newFloorId: id, name: mapNameSchema, placeId: id.optional() }).strict()
export type CopyMap = z.infer<typeof copyMapSchema>

const entityTables = [...LAYER_ENTITY_COLLECTIONS, ...DECORATION_COLLECTIONS, ...SURFACE_RULE_COLLECTIONS,
  'pathAttachments', 'userLayers'] as const
const visualTables = ['boundaries', 'edgeLooks', 'lights', 'fogs', 'filters'] as const
type FloorRow = { id: string; floorId: string; editLocked?: boolean }

function floorRows<T extends FloorRow>(table: Record<string, T> | undefined, floorId: string): T[] {
  return Object.values(table ?? {}).filter(row => row.floorId === floorId).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function floorTables(scene: SceneDocument): (Record<string, FloorRow> | undefined)[] {
  return [...entityTables.map(key => scene[key]), ...visualTables.map(key => scene.visual.base.base[key]),
    scene.visual.base.materializedEdges, scene.visual.transitions, scene.aggregateCoordinates?.groups]
}

export function copiedMapId(namespace: string, sourceId: string): string {
  return `map-${sha256Text(canonicalJson([namespace, sourceId])).slice(0, 40)}`
}

export function copiedMapAnchor(floorId: string, sourceId: string, destination: string): string {
  return sourceId === canvasGroundId(floorId) ? canvasGroundId(destination) : copiedMapId(destination, sourceId)
}

export function mapFloorDigest({ document: scene, appearance }: Pick<CompositionContent, 'document' | 'appearance'>, floorId: string): string {
  const floor = scene.floors[floorId], rows = floorTables(scene).map(table => floorRows(table, floorId))
  const ids = new Set(rows.flat().map(row => row.id))
  const layers = [...ids].map(id => [id, scene.entityLayers[id] ?? null, appearance.propSources[id] ?? null, appearance.surfaceSources[id] ?? null,
    appearance.instanceAdjustments[id] ?? null, appearance.layerAdjustments[id] ?? null])
  const surfaces = Object.values(scene.attachmentSurfaces ?? {}).filter(row => ids.has(row.owner.id))
  const attachments = Object.values(scene.attachments ?? {}).filter(row => ids.has(row.child.id))
  const { outputBoundsMm: _bounds, links: _links, underlayFloorId: _underlay, mapGrid: _grid, ...settings } = floor
  const output = resolveFloorOutput(scene, floorId)
  const geometry = rows.map((batch, index) => {
    if (entityTables[index] === 'pathAttachments') return floorRows(scene.pathAttachments, floorId).map(({ proofs: _proofs, ...row }) => row)
    if (entityTables[index] === 'terrainConnections') return floorRows(scene.terrainConnections, floorId).map(connection => {
      if (!connection.terrainInlay) return connection
      const { lineageId: _lineage, connectionBirthToken: _birth, sourceProofs: _proofs, ...inlay } = connection.terrainInlay
      return { ...connection, terrainInlay: inlay }
    })
    return batch
  })
  return sha256Text(canonicalJson({ settings, output, grid: mapGrid(scene, floorId), rows: geometry, layers,
    surfaces: Object.fromEntries(surfaces.map(({ proofs: _proofs, ...row }) => [row.id, row])),
    attachments: Object.fromEntries(attachments.map(({ proofs: _proofs, ...row }) => [row.id, row])) }))
}

/** Call only for a pristine, dependency-free instance level being replaced. */
export function discardInstanceFloor(content: CompositionContent, floorId: string): number {
  const { document: scene, appearance } = content
  const tables = floorTables(scene).map(table => ({ table, rows: floorRows(table, floorId) }))
  const ids = new Set(tables.flatMap(batch => batch.rows.map(row => row.id)))
  const surfaces = Object.values(scene.attachmentSurfaces ?? {}).filter(row => ids.has(row.owner.id))
  const attachments = Object.values(scene.attachments ?? {}).filter(row => ids.has(row.child.id))
  for (const row of surfaces) delete scene.attachmentSurfaces![row.id]
  for (const row of attachments) delete scene.attachments![row.id]
  for (const { table, rows } of tables) for (const row of rows) delete table![row.id]
  for (const id of ids) {
    delete scene.entityLayers[id]
    delete appearance.propSources[id]
    delete appearance.surfaceSources[id]
    delete appearance.instanceAdjustments[id]
    delete appearance.layerAdjustments[id]
  }
  delete scene.floors[floorId]
  return 1 + ids.size + surfaces.length + attachments.length
}

export function canReplaceInstanceFloor(scene: SceneDocument, floorId: string): boolean {
  const floor = scene.floors[floorId]
  if (floor.links?.length || floor.underlayFloorId || Object.values(scene.floors).some(row =>
    row.underlayFloorId === floorId || row.links?.some(link => link.targetFloorId === floorId))) return false
  if (floorTables(scene).some(table => floorRows(table, floorId).some(row => row.editLocked))) return false
  const openingIds = new Set(floorRows(scene.openings, floorId).map(row => row.id))
  if (scene.constraints.entranceOpeningIds.some(id => openingIds.has(id))) return false
  return true
}

// Only identity fields, reference arrays and known id-keyed geometry dictionaries
// are rewritten. Labels, recipe seeds, fixed definitions and image identity stay intact.
const identityFields = new Set(['id', 'segmentId', 'neighborAreaId', 'parentId', 'originalSurfaceId', 'floorId', 'layerId',
  'entityId', 'roomId', 'wallId', 'startVertexId', 'endVertexId', 'offsetReferenceVertexId', 'propId', 'areaId', 'edgeId',
  'openingId', 'pathId', 'connectionId', 'boundaryId', 'surfaceId', 'deckId', 'clusterId', 'startPointId', 'endPointId', 'targetBoundaryId',
  'referenceVertexId', 'throughOpeningIds', 'boundaryVertexIds', 'vertexIds', 'triangleVertexIds', 'ids', 'vertices',
  'devicePropId', 'platformId', 'segmentIds', 'sourceSegmentId', 'sourceSegmentIds', 'faceIds', 'surfaceIds', 'wallVertexIds', 'roomBoundaryVertexIds',
  'hostAreaId', 'sourceAreaId', 'attachmentId', 'walkSurfaceId', 'excludedSegmentIds', 'sectionIds', 'walkFaceIds', 'lowerFaceId',
  'topVertexId', 'shoulderVertexId', 'kneeVertexId', 'footVertexId', 'centerVertexId', 'leftVertexId', 'rightVertexId',
  'centerlineVertexIds', 'footprintVertexIds', 'walkBoundaryVertexIds'])
const fixedReferences = new Set(['assetRef', 'definitionRef', 'propDefinitionRef', 'materialRef', 'material', 'themeRef', 'sourceAssetRef'])
const keyedGeometry = new Set(['verticesMm', 'faces', 'local'])

function rewriteMapIds<T>(input: T, ids: ReadonlyMap<string, string>): T {
  const rewrite = (value: unknown, field: string): unknown => {
    if (typeof value === 'string') return identityFields.has(field) ? ids.get(value) ?? value : value
    if (Array.isArray(value)) return value.map(item => rewrite(item, field))
    if (!value || typeof value !== 'object' || fixedReferences.has(field)) return cloneJson(value)
    return Object.fromEntries(Object.entries(value).map(([key, child]) =>
      [keyedGeometry.has(field) ? ids.get(key) ?? key : key, rewrite(child, key)]))
  }
  return rewrite(input, '') as T
}

function allocateNestedGeometry(scene: SceneDocument, floorId: string, allocate: (id: string) => void) {
  const style = (row: { overlays: { id: string }[] } | null | undefined) => row?.overlays.forEach(overlay => allocate(overlay.id))
  for (const room of floorRows(scene.rooms, floorId)) style(room.floorStyle)
  for (const wall of floorRows(scene.walls, floorId)) style(wall.topStyle)
  for (const area of floorRows(scene.terrainAreas, floorId)) {
    area.boundaryMm.forEach(row => { allocate(row.id); allocate(row.segmentId) })
    const shell = area.rockBody?.shell
    if (shell) {
      Object.keys(shell.verticesMm).forEach(allocate)
      Object.keys(shell.faces).forEach(allocate)
      shell.sections.forEach(row => allocate(row.id))
    }
    style(area.surfaceStyle)
  }
  for (const edge of floorRows(scene.terrainEdges, floorId)) style(edge.surfaceStyle)
  for (const link of floorRows(scene.terrainConnections, floorId)) {
    const strip = link.carvedStrip, inlay = link.terrainInlay
    if (strip) {
      Object.keys(strip.verticesMm).forEach(allocate)
      Object.keys(strip.faces).forEach(allocate)
      strip.stations.forEach(row => allocate(row.id))
      strip.cutCells.forEach(row => allocate(row.id))
    }
    if (inlay) {
      Object.keys(inlay.geometry.verticesMm).forEach(allocate)
      Object.keys(inlay.geometry.faces).forEach(allocate)
    }
    const route = link.route ?? inlay?.originalConnection.route
    route?.segments.forEach(row => allocate(row.id))
    style(link.surfaceStyle)
  }
  for (const path of floorRows(scene.paths, floorId)) style(path.surfaceStyle)
  for (const scatter of floorRows(scene.scatterGroups, floorId)) scatter.exclusions.forEach(row => allocate(row.id))
  for (const boundary of floorRows(scene.visual.base.base.boundaries, floorId)) boundary.segments.forEach(segment => allocate(segment.id))
}

export function copyMap(content: CompositionContent, command: CopyMap, context: PreparationContext, stableIds = false): { ids: Map<string, string>; cost: number } {
  const { document: scene, appearance, historyIdentity } = content, { floorId, newFloorId } = command
  const floor = Object.hasOwn(scene.floors, floorId) ? scene.floors[floorId] : undefined
  if (!floor || scene.mapMode !== 'scene') throw new Error('请选择一个完整场景的现存平面图。')
  scene.mapLayout ??= initialMapLayout(scene)
  const occupied = geometryIdentityIds(scene)
  for (const key of ['propTokens', 'prefabTokens', 'outdoorTokens', 'structureTokens', 'aggregateTokens', 'generationTokens', 'terrainTokens',
    'presentationTokens', 'decorationTokens', 'surfaceRuleTokens'] as const) Object.keys(historyIdentity[key] ?? {}).forEach(id => occupied.add(id))
  Object.keys(scene.userLayers).forEach(id => occupied.add(id))
  const reserve = (id: string) => {
    if (occupied.has(id)) throw new Error('地图副本必须分配未使用的身份。')
    occupied.add(id)
    return id
  }
  const ids = new Map([[floorId, reserve(newFloorId)]])
  if (scene.terrainAreas[canvasGroundId(floorId)]) ids.set(canvasGroundId(floorId), reserve(canvasGroundId(newFloorId)))
  const allocate = (id: string) => { if (!ids.has(id)) ids.set(id, reserve(stableIds ? copiedMapAnchor(floorId, id, newFloorId) : context.ids.nextId())) }
  const visual = scene.visual.base.base
  const tables = floorTables(scene)
  const batches = tables.map(table => ({ table, rows: floorRows(table, floorId) }))
  batches.forEach(({ rows }) => rows.forEach(row => allocate(row.id)))
  allocateNestedGeometry(scene, floorId, allocate)
  const surfaces = Object.values(scene.attachmentSurfaces ?? {}).filter(row => ids.has(row.owner.id))
  const attachments = Object.values(scene.attachments ?? {}).filter(row => ids.has(row.child.id))
  for (const row of [...surfaces, ...attachments]) allocate(row.id)
  const managedProps = new Set<string>()
  const assemblies = [...floorRows(scene.paths, floorId).map(path => path.assembly), ...floorRows(visual.boundaries, floorId).map(boundary => boundary.fence)]
  for (const assembly of assemblies) for (const member of Object.values(assembly?.members ?? {})) {
    if (member.state === 'placed' && scene.props[member.propId]
      && member.fingerprint === assemblyMemberFingerprint(scene.props[member.propId], scene.entityLayers[member.propId])) {
      managedProps.add(ids.get(member.propId)!)
    }
  }

  const { links: _links, underlayFloorId: _underlay, ...settings } = cloneJson(floor)
  const output = resolveFloorOutput(scene, floorId).boundsMm
  if (Object.keys(scene.floors).length === 1 && !floor.outputBoundsMm) floor.outputBoundsMm = { ...output }
  scene.floors[newFloorId] = { ...settings, id: newFloorId, name: command.name, outputBoundsMm: { ...output }, mapGrid: cloneJson(mapGrid(scene, floorId)) }
  for (const { table, rows } of batches) for (const source of rows) {
    const value = rewriteMapIds(source, ids)
    table![value.id] = value
  }
  for (const attachment of floorRows(scene.pathAttachments, newFloorId)) {
    attachment.anchor = derivePathAttachmentAnchor(scene, attachment)
  }
  for (const connection of floorRows(scene.terrainConnections, newFloorId)) {
    const inlay = connection.terrainInlay
    if (!inlay) continue
    inlay.originalConnectionHash = terrainInlayHash(inlay.originalConnection)
    inlay.sourceProofs.forEach(proof => { proof.geometryHash = terrainInlayHash(inlay.geometry.sources.find(source => source.id === proof.areaId)!) })
  }
  for (const source of surfaces) {
    const row = rewriteMapIds(source, ids)
    scene.attachmentSurfaces![row.id] = row
  }
  for (const source of attachments) {
    const row = rewriteMapIds(source, ids)
    scene.attachments![row.id] = row
  }
  for (const [source, target] of ids) {
    const layer = scene.entityLayers[source]
    if (layer) scene.entityLayers[target] = ids.get(layer) ?? layer
    if (appearance.propSources[source]) appearance.propSources[target] = appearance.propSources[source]
    if (appearance.surfaceSources[source]) appearance.surfaceSources[target] = appearance.surfaceSources[source]
    if (appearance.instanceAdjustments[source]) appearance.instanceAdjustments[target] = cloneJson(appearance.instanceAdjustments[source])
    if (appearance.layerAdjustments[source]) appearance.layerAdjustments[target] = cloneJson(appearance.layerAdjustments[source])
  }
  for (const edge of floorRows(scene.visual.base.materializedEdges, newFloorId)) {
    edge.inputHash = materializedBoundaryHash(visual.boundaries[edge.boundaryId])
  }
  for (const transition of floorRows(scene.visual.transitions, newFloorId)) {
    scene.visual.transitions[transition.id] = refreshTerrainTransition(scene, transition)
  }
  const refreshMembers = (members: NonNullable<SceneDocument['paths'][string]['assembly']>['members']) => {
    for (const member of Object.values(members)) if (member.state === 'placed' && managedProps.has(member.propId)) {
      member.fingerprint = assemblyMemberFingerprint(scene.props[member.propId], scene.entityLayers[member.propId])
    }
  }
  for (const path of floorRows(scene.paths, newFloorId)) if (path.assembly) refreshMembers(path.assembly.members)
  for (const boundary of floorRows(visual.boundaries, newFloorId)) if (boundary.fence) {
    boundary.fence.routeFingerprint = fenceRouteFingerprint(boundary)
    refreshMembers(boundary.fence.members)
  }
  if (command.placeId) {
    const place = scene.mapLayout?.places[command.placeId]
    if (!place) throw new Error('复制的目标地点已不存在。')
    place.levels.push({ floorId: newFloorId, offsetMm: { x: 0, y: 0 } })
  }
  return { ids, cost: 1 + surfaces.length + attachments.length + batches.reduce((n, batch) => n + batch.rows.length, 0) }
}
