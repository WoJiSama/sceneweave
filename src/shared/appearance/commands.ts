import { OperationRejected } from '../validation/operation-rejection.js'
import { reconcileDecorationMembers } from '../decorations/commands.js'
import { copyMap, copyMapSchema } from '../floors/copy-map.js'
import { applyMapBasisCommand, assertPublishedMapsUnchanged, isMapBasisCommand, mapBasisCommandSchemas } from '../floors/map-bases.js'
import { rebindPathAttachmentProofs } from '../path-attachments/state.js'
import { syncNewAttachmentProofs } from '../attachments/index.js'
import { terrainInlayIdentityProofs } from '../terrain-inlay/scene.js'
import { publishPathStyleSchema } from '../path-assembly/contracts.js'
import { publishPathStyle } from '../path-assembly/publish-style.js'
import { retainPathMemberAppearance } from '../path-assembly/commands.js'
import { publishPrefabRevision, publishPrefabRevisionSchema, syncPrefabRevision, syncPrefabRevisionSchema } from './prefab-revisions.js'
import { reconcileAggregateMembers } from '../aggregates/state.js'
import { syncAggregatePlacements } from '../aggregates/placement-members.js'
import { createFurnitureRoomQuery } from '../geometry/furniture-room.js'
import { propFootprint } from '../geometry/geometry.js'
import { assertCommandBudget, commandSelectionLimit, isManualTransactionBudget, measureCommandBudget, parseCommandBudgetProfile, type CommandBudgetProfile } from '../budget/command-budget.js'
import { definitionPresentation, propPresentation } from './presentation.js'
import { z } from 'zod'
import { inspectJsonInput, cloneJson, freezeJson } from '../validation/json.js'
import { roundMm } from '../commands/base.js'
import { createPublicVisibility } from '../geometry/visibility.js'
import { applyCommands, applySnapshotCommands, sceneCommandSchemaForBudget, refreshNativeDerivedTransitions, type SceneCommand } from '../commands/commands.js'
import { geometryIdentityIds } from '../commands/domain.js'
import { isBuildingCommand } from '../commands/building.js'
import { effectiveEditLocked, enumerateLayerEntities } from '../commands/layers.js'
import type { PointMm, Prop, SceneDocument, SurfaceRef } from '../model/scene.js'
import type { PreparationContext } from '../ports/runtime.js'
import { createHistoryIdentityTrace } from '../history/identity.js'
import { detachChangedAppearance } from '../terrain-generation/appearance-lifecycle.js'
import { pauseChangedCompositionAppearance } from '../terrain-generation/composition-lifecycle.js'
import { terrainCommandCost } from '../terrain-generation/cost.js'
import { addPropAppearanceSource, effectiveAdjustments, equalCompositionValue, freezeEffectivePropAppearance, inspectAppearanceScope, propAppearanceSnapshot, supportedAppearanceKinds, syncAppearanceGraph, syncAppearanceGraphSnapshot } from './graph.js'
import { appearanceAdjustmentSchema, certifyCompositionContent, certifyCompositionDraft, certifyDerivedCompositionDraft, getCertifiedCompositionContent, getCertifiedCompositionDraft, getCompositionCommitTransaction, releaseCompositionCommitTransaction, compositionIdSchema, tryApplyPropUpdateCompositionTransaction, type PropUpdateCompositionTransaction, validateCompositionContent, validateCompositionDraft } from '../validation/content.js'
import { captureTransactionContent, describeTransactionReceipt, describeTransactionStep, equalTransactionValue, type TransactionReceipt, type TransactionStep, type TransactionExecutionScope } from '../transaction/receipt.js'
import { COMPOSITION_LIMITS, type AdjustmentKind, type AppearanceAdjustment, type AppearanceScope, type CompositionCommand, type CompositionContent } from '../model/appearance.js'

export type { CompositionCommand } from '../model/appearance.js'

type ReceiptRegistry = WeakMap<object, WeakMap<object, WeakMap<object, TransactionReceipt>>>
const transactionReceipts: ReceiptRegistry = new WeakMap()
const issuedTransactionReceipts = new WeakSet<TransactionReceipt>()
const sameContent = (left: CompositionContent, right: CompositionContent) => left.document === right.document && left.historyIdentity === right.historyIdentity && left.appearance === right.appearance
function registerTransactionReceipt(receipt: TransactionReceipt): TransactionReceipt {
  issuedTransactionReceipts.add(receipt)
  // A net-noop belongs to this invocation only. The unchanged snapshot can
  // still carry an earlier committed edit that has not reached storage yet.
  if (sameContent(receipt.baseline, receipt.result)) return receipt
  const { result } = receipt
  let identities = transactionReceipts.get(result.document)
  if (!identities) { identities = new WeakMap(); transactionReceipts.set(result.document, identities) }
  let appearances = identities.get(result.historyIdentity)
  if (!appearances) { appearances = new WeakMap(); identities.set(result.historyIdentity, appearances) }
  appearances.set(result.appearance, receipt)
  return receipt
}
/** Exact executor-owned content only. Cloned receipts/snapshots and caller
 * changed-id lists cannot enter the registry. This is not adoption authority. */
export function getCompositionTransactionReceipt(input: unknown, baseline?: CompositionContent): TransactionReceipt | undefined {
  const result = getCertifiedCompositionContent(input) ?? getCertifiedCompositionDraft(input)
  if (!result) return
  const source = baseline === undefined ? undefined : getCertifiedCompositionContent(baseline) ?? getCertifiedCompositionDraft(baseline)
  if (baseline !== undefined && !source) return
  let receipt = transactionReceipts.get(result.document)?.get(result.historyIdentity)?.get(result.appearance)
  if (!receipt) {
    const commit = getCompositionCommitTransaction(result)
    if (commit && commit.result.document.revision === commit.baseline.document.revision + 1) {
      const previous = transactionReceipts.get(commit.baseline.document)?.get(commit.baseline.historyIdentity)?.get(commit.baseline.appearance)
      if (previous && previous.result.document.revision === previous.baseline.document.revision) {
        const step = describeTransactionStep(previous.result, result, 'revision', undefined, 0)
        receipt = registerTransactionReceipt(describeTransactionReceipt(previous.baseline, result, [...previous.steps, step], previous.budget.operationCost, previous.validation.mode))
      }
    }
  }
  if (!receipt || source && !sameContent(receipt.baseline, source)) return
  return receipt
}
export function isIssuedCompositionTransactionReceipt(receipt: TransactionReceipt): boolean { return issuedTransactionReceipts.has(receipt) }
export function releaseCompositionTransactionReceipt(receipt: TransactionReceipt): void {
  if (!issuedTransactionReceipts.delete(receipt)) return
  const entries = transactionReceipts.get(receipt.result.document)?.get(receipt.result.historyIdentity)
  if (entries?.get(receipt.result.appearance) === receipt) {
    entries.delete(receipt.result.appearance)
    const commit = getCompositionCommitTransaction(receipt.result)
    if (commit) releaseCompositionCommitTransaction(commit)
  }
}
/** Full materialization may capture a different immutable wrapper. Only exact
 * complete content equality transfers the existing execution receipt. New
 * appearance/resource writes require their own executor and fall back today. */
export function completeCompositionTransactionReceipt(resultInput: CompositionContent, previous: TransactionReceipt): TransactionReceipt | undefined {
  if (!isIssuedCompositionTransactionReceipt(previous)) return
  const result = getCertifiedCompositionContent(resultInput)
  if (!result || previous.result.document.sceneId !== result.document.sceneId || previous.result.document.revision !== result.document.revision) return
  if (sameContent(previous.result, result)) return previous
  if (!equalTransactionValue(previous.result, result)) return
  return registerTransactionReceipt(describeTransactionReceipt(previous.baseline, result, previous.steps, previous.budget.operationCost, previous.validation.mode))
}
function registerPropReceipt(transaction: PropUpdateCompositionTransaction, initialCost = 0): TransactionReceipt {
  const steps = transaction.steps.map(step => describeTransactionStep(step.before, step.after, 'command', step.command, step.commandCost,
    { owner: 'prop', affectedIds: step.dependencyIds }, step.changes.flatMap(change => change.fields.map(field => ({ path: ['document', 'props', change.id, field],
      before: { present: true as const, value: change.before[field] }, after: { present: true as const, value: change.after[field] } })))))
  return registerTransactionReceipt(describeTransactionReceipt(transaction.baseline, transaction.result, steps, initialCost + steps.reduce((sum, step) => sum + step.commandCost, 0), 'prop-proof'))
}
/** Retains the existing closed Prop executor, while issuing the common result. */
export function tryApplyPropCompositionTransaction(input: unknown, commands: unknown): (PropUpdateCompositionTransaction & { readonly receipt: TransactionReceipt }) | undefined {
  const transaction = tryApplyPropUpdateCompositionTransaction(input, commands)
  return transaction ? Object.freeze({ ...transaction, receipt: registerPropReceipt(transaction) }) : undefined
}

const id = compositionIdSchema, integer = z.number().finite().refine(Number.isSafeInteger), point = z.object({ x: integer, y: integer }).strict()
function compositionSchemasForLimit(limit: number, budget?: CommandBudgetProfile): z.ZodType<CompositionCommand[]> {
  const ids = z.array(id).min(1).max(limit).refine(values => new Set(values).size === values.length, 'ID不能重复')
  const scope = z.discriminatedUnion('kind', [z.object({ kind: z.literal('targets'), ids }).strict(), z.object({ kind: z.literal('layer'), layerId: id }).strict()])
  const surfaceRef = z.object({ kind: z.enum(['floor', 'room', 'terrainArea']), id }).strict()
  const version = z.object({ id, version: z.number().int().positive() }).strict()
  const c3Schema = z.discriminatedUnion('type', [
    copyMapSchema,
    ...mapBasisCommandSchemas,
    z.object({ type: z.literal('setAppearanceAdjustment'), scope, adjustment: appearanceAdjustmentSchema }).strict(),
    z.object({ type: z.literal('toggleAppearanceAdjustment'), scope, adjustmentId: id, enabled: z.boolean() }).strict(),
    z.object({ type: z.literal('removeAppearanceAdjustment'), scope, adjustmentId: id }).strict(),
    z.object({ type: z.literal('setAppearanceSource'), ids, sourceId: id }).strict(),
    publishPathStyleSchema,
    publishPrefabRevisionSchema,
    syncPrefabRevisionSchema,
    z.object({ type: z.literal('createPrefab'), id, definitionId: id, name: z.string().trim().min(1).max(80), ids: ids.max(128), anchorMm: point, licenseRef: id.optional(), tags: z.array(z.string().min(1).max(256)).max(64).optional() }).strict(),
    z.object({ type: z.literal('instantiatePrefab'), id, definitionRef: version, memberIds: z.record(id, id), anchorMm: point, rotationDeg: z.number().finite().min(0).lt(360).optional(), layerId: id, supportRef: surfaceRef.optional() }).strict(),
    z.object({ type: z.literal('duplicatePrefab'), id, newId: id, memberIds: z.record(id, id), offsetMm: point }).strict(),
    z.object({ type: z.literal('deletePrefab'), id, memberIds: z.array(id).max(128).refine(values => new Set(values).size === values.length) }).strict(),
    z.object({ type: z.literal('detachPrefabMember'), groupId: id, propId: id }).strict(),
    z.object({ type: z.literal('resetPrefabMember'), groupId: id, key: id, newId: id.optional(), supportRef: surfaceRef.optional() }).strict(),
  ])
  return z.array(z.union([c3Schema, sceneCommandSchemaForBudget(budget)])).max(limit)
}
const schemas = compositionSchemasForLimit(256)
const manualSchemas = new Map<number, z.ZodType<CompositionCommand[]>>()
function schemasForBudget(budget?: CommandBudgetProfile): z.ZodType<CompositionCommand[]> {
  const limit = commandSelectionLimit(budget)
  if (limit === 256) return schemas
  let schema = manualSchemas.get(limit)
  if (!schema) { schema = compositionSchemasForLimit(limit, budget); manualSchemas.set(limit, schema) }
  return schema
}
const c3Types = new Set(['copyMap', ...mapBasisCommandSchemas.map(schema => schema.shape.type.value), 'setAppearanceAdjustment', 'toggleAppearanceAdjustment', 'removeAppearanceAdjustment', 'setAppearanceSource', 'publishPathStyle', 'publishPrefabRevision', 'syncPrefabRevision', 'createPrefab', 'instantiatePrefab', 'duplicatePrefab', 'deletePrefab', 'detachPrefabMember', 'resetPrefabMember'])
const own = <T>(record: Record<string, T>, key: string): T | undefined => Object.hasOwn(record, key) ? record[key] : undefined
/** Internal changed-entity accounting receives only independently parsed JSON records. */
function equalOwnedEntity(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length
    && left.every((value, index) => equalOwnedEntity(value, right[index]))
  if (Array.isArray(right)) return false
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>, keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equalOwnedEntity(a[key], b[key]))
}
const required = <T>(record: Record<string, T>, key: string, label: string): T => { const value = own(record, key); if (!value) throw new Error(`${label}不存在：${key}。`); return value }
function assertUnlocked(document: SceneDocument, ids: readonly string[]): void {
  for (const id of ids) if (effectiveEditLocked(document, id)) throw new OperationRejected('locked_dependency', `实体、成员、图层或依赖已锁定：${id}。`)
}
function assertFresh(content: CompositionContent, id: string): void {
  if (geometryIdentityIds(content.document).has(id) || Object.hasOwn(content.document.userLayers, id) || Object.hasOwn(content.historyIdentity.propTokens, id) || Object.hasOwn(content.historyIdentity.prefabTokens, id) || Object.hasOwn(content.historyIdentity.outdoorTokens, id)
    || Object.hasOwn(content.historyIdentity.aggregateTokens ?? {}, id) || Object.hasOwn(content.historyIdentity.structureTokens ?? {}, id)) throw new Error(`新身份不能复用已占用/已分配 ID：${id}。`)
}
function assertSupport(document: SceneDocument, floorId: string, ref: SurfaceRef): void {
  if (ref.kind === 'floor') { if (ref.id !== floorId || !own(document.floors, ref.id)) throw new Error('支撑必须属于同一Floor。'); return }
  const support = ref.kind === 'room' ? required(document.rooms, ref.id, '支撑房间') : required(document.terrainAreas, ref.id, '支撑地形')
  if (support.floorId !== floorId) throw new Error('支撑必须属于同一Floor。')
  assertUnlocked(document, [support.id])
  if (ref.kind === 'room') assertSupport(document, floorId, document.rooms[ref.id].supportRef)
}
function topOrder(document: SceneDocument, prop: Prop): number {
  let rank = -1
  for (const other of Object.values(document.props)) if (other.floorId === prop.floorId && other.renderLayer === prop.renderLayer) rank = Math.max(rank, other.renderOrder)
  if (rank >= 10000) throw new Error('当前系统绘制带顺序达到严格格式上限。')
  return rank + 1
}
function memberOverrides(document: SceneDocument, id: string): void {
  for (const group of [...Object.values(document.prefabInstances), ...Object.values(document.scatterGroups)]) {
    const member = Object.values(group.members).find(member => member.propId === id)
    if (!member) continue
    member.overrideFields = [...new Set([...member.overrideFields, 'definitionRef' as const, 'appearance' as const, 'visualBoundsMm' as const, 'shadowClass' as const, 'shadowOverride' as const])]
    if ('state' in member) member.state = 'manual'
  }
}
function assertIndependent(document: SceneDocument, id: string): Prop {
  const prop = required(document.props, id, '物件')
  if ([...Object.values(document.prefabInstances), ...Object.values(document.scatterGroups)].some(group => Object.values(group.members).some(member => member.propId === id))) throw new Error('组合创建只支持独立物件；不能包含其他组合、散布或结构。')
  return prop
}
function transformed(position: PointMm, anchor: PointMm, angle: number): PointMm {
  const a = angle * Math.PI / 180
  return { x: roundMm(anchor.x + position.x * Math.cos(a) - position.y * Math.sin(a)), y: roundMm(anchor.y + position.x * Math.sin(a) + position.y * Math.cos(a)) }
}
const angle = (value: number) => ((value % 360) + 360) % 360
const memberIdsMatch = (keys: string[], memberIds: Record<string, string>) => keys.length === Object.keys(memberIds).length && keys.every(key => Object.hasOwn(memberIds, key)) && new Set(Object.values(memberIds)).size === keys.length

function createPrefab(content: CompositionContent, command: Extract<CompositionCommand, { type: 'createPrefab' }>): number {
  const document = content.document, graph = content.appearance, props = command.ids.map(id => assertIndependent(document, id))
  assertFresh(content, command.id); assertFresh(content, command.definitionId)
  if (command.id === command.definitionId) throw new Error('组合与定义必须使用独立ID。')
  assertUnlocked(document, command.ids)
  const floorId = props[0].floorId, layerId = document.entityLayers[props[0].id]
  if (props.some(prop => prop.floorId !== floorId || document.entityLayers[prop.id] !== layerId)) throw new Error('创建组合的成员须属于同一Floor和用户图层；请先明确移层。')
  const visibility = createPublicVisibility(document), privateTemplate = props.some(prop => !visibility.prop(prop))
  const licenseRef = command.licenseRef ?? props.flatMap(prop => prop.definitionRef ? [document.propDefinitions[prop.definitionRef.id].licenseRef] : prop.appearance.kind === 'image' ? [document.assets[prop.appearance.assetId].licenseRef] : []).at(0) ?? Object.values(document.propDefinitions)[0]?.licenseRef
  if (!licenseRef) throw new Error('新组合须有明确、已采用的许可。')
  const knownLicense = [...Object.values(document.assets), ...Object.values(document.propDefinitions), ...Object.values(document.prefabDefinitions), ...Object.values(document.materials)].some(item => item.licenseRef === licenseRef)
  if (!knownLicense) throw new Error('组合许可必须来自当前完整工程的已采用许可。')
  const members = props.map((prop, index) => {
    const { id: _id, floorId: _floor, editLocked: _lock, visibility: _visibility, roomId: _room, supportRef: _support, ...template } = cloneJson(prop)
    template.positionMm = { x: prop.positionMm.x - command.anchorMm.x, y: prop.positionMm.y - command.anchorMm.y }
    return { key: `member-${index + 1}`, propTemplate: template }
  })
  document.prefabDefinitions[command.definitionId] = { id: command.definitionId, catalogId: command.definitionId, version: 1, licenseRef, origin: { kind: 'original', attribution: 'Sceneweave user composition; member assets retain their individual provenance and licenses.', canEmbed: true }, name: command.name, tags: command.tags ?? [], members }
  document.prefabInstances[command.id] = { id: command.id, floorId, editLocked: false, visibility: privateTemplate ? 'gm' : 'public', definitionRef: { id: command.definitionId, version: 1 }, anchorMm: cloneJson(command.anchorMm), rotationDeg: 0, members: Object.fromEntries(members.map((member, index) => [member.key, { propId: props[index].id, overrideFields: [] }])) }
  document.entityLayers[command.id] = layerId
  graph.prefabAppearanceTemplates[command.definitionId] = { definitionRef: { id: command.definitionId, version: 1 }, visibility: privateTemplate ? 'gm' : 'public', members: {} }
  for (let index = 0; index < props.length; index++) {
    const prop = props[index], frozen = freezeEffectivePropAppearance(content, prop.id, prop)
    // The reusable fixed template captures this selection, never a live link to its old layer.
    Object.assign(graph.sources, frozen.appearance.sources)
    if (graph.version === 2) Object.assign(graph.presentations!, frozen.appearance.presentations)
    graph.prefabAppearanceTemplates[command.definitionId].members[members[index].key] = { sourceId: frozen.appearance.propSources[prop.id], adjustments: frozen.appearance.instanceAdjustments[prop.id] }
  }
  return props.length + 2
}

export function prefabPlacementMembers(content: Pick<CompositionContent, 'document' | 'appearance'>, definitionId: string, anchor: PointMm, rotation: number) {
  const template = content.appearance.prefabAppearanceTemplates[definitionId]
  return content.document.prefabDefinitions[definitionId].members.map(({ key, propTemplate }) => ({
    key, propTemplate, positionMm: transformed(propTemplate.positionMm, anchor, rotation),
    rotationDeg: content.appearance.presentations?.[template.members[key].sourceId]?.mode === 'nearSide' ? 0 : angle(propTemplate.rotationDeg + rotation),
  }))
}

function instantiate(content: CompositionContent, command: Extract<CompositionCommand, { type: 'instantiatePrefab' }>): number {
  const document = content.document, graph = content.appearance, definition = required(document.prefabDefinitions, command.definitionRef.id, '固定组合定义')
  if (definition.version !== command.definitionRef.version) throw new Error('组合固定定义版本不匹配。')
  const template = required(graph.prefabAppearanceTemplates, definition.id, '组合外观模板'), layer = required(document.userLayers, command.layerId, '用户图层')
  if (layer.editLocked) throw new OperationRejected('locked_dependency', '目标图层已锁定。')
  const rotation = command.rotationDeg ?? 0, members = prefabPlacementMembers(content, definition.id, command.anchorMm, rotation)
  const support = command.supportRef ?? createFurnitureRoomQuery(document, layer.floorId)(members.map(member =>
    propFootprint({ ...member.propTemplate, positionMm: member.positionMm, rotationDeg: member.rotationDeg }))).supportRef
  assertFresh(content, command.id); assertSupport(document, layer.floorId, support)
  if (!memberIdsMatch(definition.members.map(member => member.key), command.memberIds) || Object.values(command.memberIds).includes(command.id)) throw new Error('组合放置须为每个固定成员明确给出不同新ID。')
  const privatePlacement = template.visibility === 'gm' || !createPublicVisibility(document).surface(support)
  document.prefabInstances[command.id] = { id: command.id, floorId: layer.floorId, editLocked: false, visibility: privatePlacement ? 'gm' : 'public', definitionRef: cloneJson(command.definitionRef), anchorMm: cloneJson(command.anchorMm), rotationDeg: rotation, members: {} }
  document.entityLayers[command.id] = layer.id
  for (const member of members) {
    const id = command.memberIds[member.key]; assertFresh(content, id)
    const prop: Prop = { ...cloneJson(member.propTemplate), id, floorId: layer.floorId, editLocked: false, visibility: privatePlacement ? 'gm' : 'public', supportRef: cloneJson(support), ...(support.kind === 'room' ? { roomId: support.id } : {}), positionMm: member.positionMm, rotationDeg: member.rotationDeg }
    prop.renderOrder = topOrder(document, prop); document.props[id] = prop; document.entityLayers[id] = layer.id
    document.prefabInstances[command.id].members[member.key] = { propId: id, overrideFields: [] }
    graph.propSources[id] = template.members[member.key].sourceId; graph.instanceAdjustments[id] = cloneJson(template.members[member.key].adjustments)
  }
  return definition.members.length + 1
}
function duplicate(content: CompositionContent, command: Extract<CompositionCommand, { type: 'duplicatePrefab' }>): number {
  const document = content.document, graph = content.appearance, source = required(document.prefabInstances, command.id, '组合'), entries = Object.entries(source.members).filter(([, member]) => member.propId !== null)
  const memberIds = new Set(entries.map(([, member]) => member.propId!))
  if (Object.values(document.attachments ?? {}).some(row => memberIds.has(row.child.id)) || Object.values(document.attachmentSurfaces ?? {}).some(row => memberIds.has(row.owner.id))) throw new Error('附着组合的复制需要明确完整关系候选；请先处理其附着。')
  if (!memberIdsMatch(entries.map(([key]) => key), command.memberIds) || Object.values(command.memberIds).includes(command.newId)) throw new Error('复制组合须为实际活成员明确给出不同新ID；已删除槽保持删除。')
  assertUnlocked(document, [source.id, ...entries.map(([, member]) => member.propId!) ]); assertFresh(content, command.newId)
  const visibility = createPublicVisibility(document), group = cloneJson(source)
  group.id = command.newId; group.editLocked = false; group.anchorMm = { x: source.anchorMm.x + command.offsetMm.x, y: source.anchorMm.y + command.offsetMm.y }
  document.prefabInstances[group.id] = group; document.entityLayers[group.id] = document.entityLayers[source.id]
  const ranks = { ground: 0, object: 1, canopy: 2 }
  entries.sort(([, a], [, b]) => { const x = document.props[a.propId!], y = document.props[b.propId!]; return ranks[x.renderLayer] - ranks[y.renderLayer] || x.renderOrder - y.renderOrder || x.id.localeCompare(y.id) })
  for (const [key, member] of entries) {
    const original = document.props[member.propId!], id = command.memberIds[key]; assertFresh(content, id)
    assertSupport(document, original.floorId, original.supportRef)
    if (original.roomId !== undefined) assertSupport(document, original.floorId, { kind: 'room', id: original.roomId })
    const prop = cloneJson(original); prop.id = id; prop.editLocked = false
    prop.positionMm = { x: original.positionMm.x + command.offsetMm.x, y: original.positionMm.y + command.offsetMm.y }
    if (!visibility.prop(original)) prop.visibility = 'gm'
    prop.renderOrder = topOrder(document, prop); document.props[id] = prop; document.entityLayers[id] = document.entityLayers[original.id]
    group.members[key].propId = id; graph.propSources[id] = graph.propSources[original.id]
    if (own(graph.instanceAdjustments, original.id)) graph.instanceAdjustments[id] = cloneJson(graph.instanceAdjustments[original.id])
  }
  return entries.length + 1
}
function resetMember(content: CompositionContent, command: Extract<CompositionCommand, { type: 'resetPrefabMember' }>): number {
  const document = content.document, graph = content.appearance, group = required(document.prefabInstances, command.groupId, '组合'), member = required(group.members, command.key, '组合成员槽')
  const definition = document.prefabDefinitions[group.definitionRef.id], template = definition.members.find(member => member.key === command.key)!
  const current = member.propId === null ? undefined : required(document.props, member.propId, '成员物件')
  assertUnlocked(document, [group.id, ...(current ? [current.id] : [])])
  if (current && command.newId !== undefined) throw new Error('现有成员重置须保留原身份。')
  if (!current && (!command.newId || !command.supportRef)) throw new Error('已删除成员重建须明确新ID和支撑表面。')
  const id = current?.id ?? command.newId!, support = command.supportRef ?? current!.supportRef
  if (!current) assertFresh(content, id)
  assertSupport(document, group.floorId, support)
  const visibility = createPublicVisibility(document)
  const privatePlacement = group.visibility === 'gm' || graph.prefabAppearanceTemplates[definition.id].visibility === 'gm' || (current !== undefined && !visibility.prop(current)) || !visibility.surface(support)
  const prop: Prop = { ...cloneJson(template.propTemplate), id, floorId: group.floorId, editLocked: false, supportRef: cloneJson(support), ...(support.kind === 'room' ? { roomId: support.id } : {}), visibility: privatePlacement ? 'gm' : 'public', positionMm: transformed(template.propTemplate.positionMm, group.anchorMm, group.rotationDeg), rotationDeg: graph.presentations?.[graph.prefabAppearanceTemplates[definition.id].members[command.key].sourceId]?.mode === 'nearSide' ? 0 : angle(template.propTemplate.rotationDeg + group.rotationDeg) }
  prop.renderOrder = current?.renderOrder ?? topOrder(document, prop); document.props[id] = prop; document.entityLayers[id] = document.entityLayers[group.id]
  group.members[command.key] = { propId: id, overrideFields: [] }
  const appearance = graph.prefabAppearanceTemplates[definition.id].members[command.key]
  graph.propSources[id] = appearance.sourceId; graph.instanceAdjustments[id] = cloneJson(appearance.adjustments)
  return 2
}

/** Pure draft only. IO must materialize required bytes, resolve and fully validate before adoption. */
export function applyCompositionCommands(input: CompositionContent, inputCommands: readonly CompositionCommand[], context: PreparationContext, accounting?: CompositionOperationAccounting): CompositionContent {
  return applyCompositionCommandsInternal(input, inputCommands, context, false, accounting)
}
export interface CompositionOperationAccounting {
  budget?: CommandBudgetProfile
  terrainPairAccounting?: import('../budget/task-budget.js').TerrainPairAccounting
  /** Internal same-transaction fixed-source additions; never persisted in the document. */
  initialOperationCost?: number
  onOperationCost?: (cost: number) => void
  /** Executor-owned complete transaction, including net-noop intermediate work. */
  onPropUpdateTransaction?: (transaction: PropUpdateCompositionTransaction) => void
  onTransactionReceipt?: (receipt: TransactionReceipt) => void
  /** Immutable actual step, shared with budgeting and continuity consumers. */
  onTransactionStep?: (step: TransactionStep) => void
  /** Internal synchronous observer; do not retain or mutate the reused draft. */
  onSceneDraft?: (draft: Readonly<SceneDocument>, command: Readonly<SceneCommand>, commandCost: number) => void
  /** Includes synced appearance and identity. Inspect synchronously; never retain or mutate. */
  onContentDraft?: (draft: Readonly<CompositionContent>) => void
}
/** Internal immutable result; the controlled position/angle path retains its
 * complete content proof. Other drafts still require resolving/materialization. */
export function applyCompositionDraftCommands(input: CompositionContent, inputCommands: readonly CompositionCommand[], context: PreparationContext, accounting?: CompositionOperationAccounting): CompositionContent {
  return applyCompositionCommandsInternal(input, inputCommands, context, true, accounting)
}
function applyCompositionCommandsInternal(input: CompositionContent, inputCommands: readonly CompositionCommand[], context: PreparationContext, ownedDraft: boolean, accounting?: CompositionOperationAccounting): CompositionContent {
  const budget = accounting?.budget ? parseCommandBudgetProfile(accounting.budget) : undefined
  const terrainPairAccounting = accounting?.terrainPairAccounting
  const manual = isManualTransactionBudget(budget)
  const onSceneDraft = accounting?.onSceneDraft
  const onContentDraft = accounting?.onContentDraft
  const initialCost = accounting?.initialOperationCost === undefined ? 0 : accounting.initialOperationCost
  if (!Number.isSafeInteger(initialCost) || initialCost < 0 || (!budget && initialCost > 256)) throw new Error('初始事务预算须为0–256安全整数。')
  const source = ownedDraft ? certifyCompositionContent(input) : validateCompositionContent(input), issue = inspectJsonInput(inputCommands)
  if (issue) throw new Error(`组合指令无效：${issue.message}`)
  const parsed = schemasForBudget(budget).safeParse(inputCommands)
  if (!parsed.success) {
    const limit = commandSelectionLimit(budget)
    if (Array.isArray(inputCommands) && inputCommands.length > limit) {
      throw new Error(`组合指令共 ${inputCommands.length} 条，单事务最多 ${limit} 条。`)
    }
    const details = parsed.error.issues.flatMap(problem => {
      if (problem.code !== 'invalid_union' || problem.path.length !== 1 || typeof problem.path[0] !== 'number') return [problem]
      // An unmatched command family reports an invalid union at the type discriminator.
      const matchingBranches = problem.errors.filter(issues => issues.some(issue =>
        issue.code !== 'invalid_union' || issue.path.length !== 1 || issue.path[0] !== 'type'))
      if (matchingBranches.length !== 1) return [problem]
      return matchingBranches[0].map(issue => ({ ...issue, path: [...problem.path, ...issue.path] }))
    }).map(problem => {
      const [index, ...field] = problem.path
      const label = typeof index === 'number' ? `第 ${index + 1} 条指令` : '输入'
      return `${label}${field.length ? `（${field.map(String).join('.')}）` : ''}：${problem.message}`
    })
    throw new Error(`组合指令无效：${details.join('；')}`)
  }
  const commands = parsed.data as CompositionCommand[]
  for (const command of commands) if (['createTerrainArea', 'createTerrainEdge', 'createTerrainConnection', 'createPath', 'createScatter', 'createRegion', 'createFloor', 'bindPathAttachment', 'createRoom', 'addOpening'].includes(command.type) && 'id' in command) assertFresh(source, command.id)
  for (const command of commands) {
    if (command.type === 'createAggregateGroup') assertFresh(source, command.group.id)
    else if (command.type === 'splitAggregateGroup') for (const part of command.parts) assertFresh(source, part.id)
    else if (command.type === 'mergeAggregateGroups') assertFresh(source, command.newId)
  }
  if (!commands.length) { accounting?.onOperationCost?.(initialCost); return getCertifiedCompositionContent(input) ?? source }
  // This owner consumes the real write set before any whole-document clone,
  // appearance reconciliation or identity trace loses the baseline references.
  const propTransaction = ownedDraft && !Object.keys(source.document.attachments ?? {}).length && !Object.keys(source.document.attachmentSurfaces ?? {}).length
    ? tryApplyPropUpdateCompositionTransaction(source, commands) : undefined
  if (propTransaction) {
    accounting?.onPropUpdateTransaction?.(propTransaction)
    const operationCost = manual ? propTransaction.changes.length : propTransaction.steps.length
    if (!budget && initialCost + operationCost > 256) throw new OperationRejected('operation_budget', '展开后的组合事务超过256条操作预算，不能拆批绕过。')
    const common = registerPropReceipt(propTransaction, initialCost)
    for (const [index, step] of propTransaction.steps.entries()) {
      onSceneDraft?.(step.after.document, step.command, step.commandCost)
      onContentDraft?.(step.after)
      accounting?.onTransactionStep?.(common.steps[index])
    }
    onContentDraft?.(propTransaction.result)
    if (budget) assertCommandBudget(budget, measureCommandBudget(source.document, propTransaction.result.document,
      { before: source, after: propTransaction.result }, undefined, budget, terrainPairAccounting))
    accounting?.onOperationCost?.(initialCost + operationCost)
    accounting?.onTransactionReceipt?.(common)
    return propTransaction.result
  }
  const isComposition = commands.map(command => c3Types.has(command.type))
  if (isComposition.some(Boolean) && isComposition.some(value => !value)) throw new Error('外观/组件操作与普通场景操作须分别预览采用，不能混批绕过锁或资源准备。')
  // Ordinary commands own their new scene below; do not clone a scene that is
  // immediately replaced. Composition commands still require mutable members.
  let content = ownedDraft && !isComposition[0]
    ? { document: source.document, historyIdentity: source.historyIdentity, appearance: source.appearance }
    : cloneJson(source), cost = 0, generationCost = 0
  const transactionSteps: TransactionStep[] = []
  let observedContent = source
  const observeTransaction = (next: CompositionContent, command: Readonly<CompositionCommand> | undefined, commandCost: number, scope?: TransactionExecutionScope) => {
    if (!ownedDraft) return
    // Ordinary synchronization already owns a new snapshot. Composition
    // commands reuse a mutable draft and must detach their observation once.
    const after = isComposition[0] ? captureTransactionContent(next) : freezeJson(next)
    const step = describeTransactionStep(observedContent, after, command ? 'command' : 'reconcile', command, commandCost, scope)
    transactionSteps.push(step)
    observedContent = after
    accounting?.onTransactionStep?.(step)
  }
  const identityTrace = createHistoryIdentityTrace(source.historyIdentity, source.document, context, { initializeStructures: commands.some(command => command.type === 'initializeStructureIdentity' || ['createFloor', 'renameFloor', 'setFloorOutputBounds', 'setFloorEnvironment', 'deleteEmptyFloor', 'addAttachmentSurface', 'bindPropAttachment', 'createCarvedMountainPath'].includes(command.type)) })
  const consume = (value: number) => { cost += value; if (!budget && initialCost + cost + generationCost > 256) throw new OperationRejected('operation_budget', '展开后的组合事务超过256条操作预算，不能拆批绕过。') }
  if (!isComposition[0]) {
    const sceneCommands = commands as SceneCommand[]
    const structuralBatch = sceneCommands.every(command => isBuildingCommand(command) || ['moveVertex', 'setWallThickness', 'reverseWall', 'splitWall'].includes(command.type))
    // Position/rotation and member overrides cannot change fixed sources,
    // mappings, presentations or adjustments. Only this owned, fully checked
    // input may carry the unchanged graph through to final draft validation.
    const unchangedAppearance = ownedDraft && sceneCommands.every(command => command.type === 'updateProp')
      && !Object.values(source.document.visual.base.base.boundaries).some(boundary => boundary.fence?.pipeLinks)
    const fixedUprightPropIds = new Set([
      ...Object.keys(source.document.props).filter(id => propPresentation(source.appearance, id)?.mode === 'nearSide'),
      ...Object.values(source.document.decorations ?? {}).filter(row => definitionPresentation(source.appearance, row.definitionRef)?.mode === 'nearSide').map(row => row.id),
    ])
    let accounting = source, expandedPreflightCost = initialCost
    const observer = { budget, terrainPairAccounting, fixedUprightPropIds, appearance: source.appearance, historyIdentity: source.historyIdentity,
      remainingOperationBudget: () => Math.max(0, 256 - expandedPreflightCost),
      finalizeNativeDraft: (before: SceneDocument, after: SceneDocument) => {
        const current = identityTrace.capture(after)
        syncNewAttachmentProofs(before, after, current)
        return current
      },
      budgetContent: { before: source, after: () => accounting },
      onSceneDraft: (draft: Readonly<SceneDocument>, command: Readonly<SceneCommand>, commandCost: number, scope?: TransactionExecutionScope) => {
      onSceneDraft?.(draft, command, commandCost)
        expandedPreflightCost += commandCost

        // Intermediate geometry can require a later command's junction repair.
        // Capture real identities for accounting now; finish validates the
        // complete atomic result after every command has been observed.
        const snapshot = { document: draft as SceneDocument, historyIdentity: structuralBatch ? identityTrace.capture(draft) : identityTrace.finish(draft as SceneDocument), appearance: accounting.appearance }
        const next = unchangedAppearance ? { ...snapshot, document: cloneJson(snapshot.document) }
          : syncAppearanceGraph(snapshot, accounting.document, [command])
        // Manual admission is measured from complete content by its own meter.
        // Keep legacy expansion accounting only for the paths that consume it.
        if (!manual) {
          const estimated = terrainCommandCost(accounting.document, draft as SceneDocument)
          const actual = terrainCommandCost(accounting.document, next.document, { before: accounting, after: next })
          const physicalCost = commandCost - (estimated.total - estimated.items.physicalAndVisual)
          consume(Math.max(1, physicalCost, actual.items.physicalAndVisual) + actual.total - actual.items.physicalAndVisual)
        }
        accounting = next
        onContentDraft?.(next)
        observeTransaction(next, command, commandCost, scope)
    } }
    content.document = ownedDraft
      ? applySnapshotCommands(source.document, sceneCommands, context, { ...observer, preserveNoopIdentity: false })
      : applyCommands(source.document, sceneCommands, context, observer)
    content = accounting
  } else {
    const appearanceOnly = commands.every(command => ['setAppearanceAdjustment', 'toggleAppearanceAdjustment', 'removeAppearanceAdjustment', 'setAppearanceSource'].includes(command.type))
    const anyAppearance = commands.some(command => ['setAppearanceAdjustment', 'toggleAppearanceAdjustment', 'removeAppearanceAdjustment', 'setAppearanceSource'].includes(command.type))
    if (anyAppearance && !appearanceOnly) throw new Error('新外观派生须先完成资源准备，再保存/放置固定组合。')
    for (const command of commands) {
      const beforeTerrain = cloneJson(content), beforeCost = cost
      if (command.type === 'copyMap' || isMapBasisCommand(command)) {
        consume(command.type === 'copyMap' ? copyMap(content, command, context).cost : applyMapBasisCommand(content, command, context))
        const identity = identityTrace.capture(content.document)
        syncNewAttachmentProofs(beforeTerrain.document, content.document, identity)
        for (const connection of Object.values(content.document.terrainConnections)) {
          if (connection.terrainInlay && !Object.hasOwn(beforeTerrain.document.terrainConnections, connection.id)) {
            Object.assign(connection.terrainInlay, terrainInlayIdentityProofs(connection.id, connection.terrainInlay.geometry.sources, identity))
          }
        }
        if (content.document.pathAttachments) {
          content.document = rebindPathAttachmentProofs(content.document, identity) as SceneDocument
        }
      } else switch (command.type) {
        case 'setAppearanceAdjustment': case 'toggleAppearanceAdjustment': case 'removeAppearanceAdjustment': {
          const graph = content.appearance, record = command.scope.kind === 'layer' ? graph.layerAdjustments : graph.instanceAdjustments
          let kinds: AdjustmentKind[]
          if (command.type === 'setAppearanceAdjustment') kinds = [command.adjustment.kind]
          else {
            const keys = command.scope.kind === 'layer' ? [command.scope.layerId] : inspectAppearanceScope(content, command.scope, undefined, budget).targetIds
            kinds = [...new Set(keys.map(key => {
              const existing = (record[key] ?? []).find(item => item.id === command.adjustmentId)
              if (!existing) throw new Error(`调整记录不存在：${key}/${command.adjustmentId}。`)
              return existing.kind
            }))]
          }
          const plan = inspectAppearanceScope(content, command.scope, kinds, budget); consume(plan.commandCost)
          const keys = command.scope.kind === 'layer' ? [command.scope.layerId] : plan.targetIds
          for (const key of keys) {
            const list = record[key] ?? [], adjustmentId = command.type === 'setAppearanceAdjustment' ? command.adjustment.id : command.adjustmentId, existing = list.find(item => item.id === adjustmentId)
            const enabledAdjustment = command.type === 'setAppearanceAdjustment' ? (command.adjustment.enabled ? command.adjustment : undefined) : command.type === 'toggleAppearanceAdjustment' && command.enabled ? existing : undefined
            if (enabledAdjustment?.kind === 'opacity' && enabledAdjustment.value !== 1 && plan.targetIds.some(id => Object.hasOwn(content.appearance.surfaceSources, id))) throw new Error('严格场景材质底面必须完全不透明；包含材质表面的范围不能采用小于1的透明度。')
            if (command.type === 'setAppearanceAdjustment') {
              if (existing && existing.kind !== command.adjustment.kind) throw new Error('调整记录的固定ID不能改为另一属性。')
              record[key] = [...list.filter(item => item.id !== adjustmentId).map(item => command.adjustment.enabled && item.kind === command.adjustment.kind ? { ...item, enabled: false } : item), cloneJson(command.adjustment)]
            } else if (command.type === 'toggleAppearanceAdjustment') {
              if (command.enabled) for (const item of list) if (item.kind === existing!.kind) item.enabled = false
              existing!.enabled = command.enabled
            }
            else record[key] = list.filter(item => item.id !== adjustmentId)
          }
          if (command.scope.kind === 'targets') {
            plan.targetIds.forEach(id => memberOverrides(content.document, id))
            retainPathMemberAppearance(content.document, plan.targetIds)
          }
          break
        }
        case 'setAppearanceSource': {
          const sourceNode = required(content.appearance.sources, command.sourceId, '固定外观源'), plan = inspectAppearanceScope(content, { kind: 'targets', ids: command.ids }, undefined, budget)
          consume(plan.commandCost)
          for (const id of plan.targetIds) {
            if (sourceNode.kind === 'prop' && own(content.document.props, id)) content.appearance.propSources[id] = sourceNode.id
            else if (sourceNode.kind === 'surface' && !own(content.document.props, id)) content.appearance.surfaceSources[id] = sourceNode.id
            else throw new Error('外观源类型与显式目标不符。')
            memberOverrides(content.document, id)
          }
          retainPathMemberAppearance(content.document, plan.targetIds)
          break
        }
        case 'publishPathStyle': assertFresh(content, command.id); consume(publishPathStyle(content, command)); break
        case 'publishPrefabRevision': assertFresh(content, command.definitionId); consume(publishPrefabRevision(content, command)); break
        case 'syncPrefabRevision': consume(syncPrefabRevision(content, command)); break
        case 'createPrefab': consume(createPrefab(content, command)); break
        case 'instantiatePrefab': consume(instantiate(content, command)); break
        case 'duplicatePrefab': consume(duplicate(content, command)); break
        case 'resetPrefabMember': consume(resetMember(content, command)); break
        case 'detachPrefabMember': {
          const group = required(content.document.prefabInstances, command.groupId, '组合'), prop = required(content.document.props, command.propId, '成员物件'), member = Object.values(group.members).find(member => member.propId === prop.id)
          if (!member) throw new Error('此物件不是指定组合的活成员。')
          assertUnlocked(content.document, [group.id, prop.id]); consume(2)
          if (!createPublicVisibility(content.document).prop(prop)) prop.visibility = 'gm'
          member.propId = null
          break
        }
        case 'deletePrefab': {
          const document = content.document, group = required(document.prefabInstances, command.id, '组合'), live = Object.values(group.members).flatMap(member => member.propId ?? [])
          if (command.memberIds.length !== live.length || live.some(id => !command.memberIds.includes(id))) throw new Error('删除组合须明确确认全部当前活成员，不能隐式展开。')
          assertUnlocked(document, [group.id, ...live]); consume(live.length + 1)
          if (Object.values(document.notes).some(note => note.anchor.type === 'entity' && note.anchor.entityId === group.id) || document.constraints.pathChecks.some(check => [check.from, check.to].some(anchor => anchor.type === 'entity' && anchor.entityId === group.id))) throw new Error('组合仍有注记/路径依赖，不能删除。')
          content.document = live.length ? applyCommands(document, live.map(id => ({ type: 'deleteProp', id })), context, { budget, historyIdentity: content.historyIdentity }) : document
          delete content.document.prefabInstances[group.id]; delete content.document.entityLayers[group.id]
          break
        }
        default: throw new Error('不支持的组合操作。')
      }
      if (beforeTerrain) {
        consume(syncAggregatePlacements(beforeTerrain.document, content.document))
        reconcileDecorationMembers(beforeTerrain.document, content.document)
        consume(refreshNativeDerivedTransitions(beforeTerrain.document, content.document))
        detachChangedAppearance(beforeTerrain, content)
        pauseChangedCompositionAppearance(beforeTerrain, content)
        content.historyIdentity = identityTrace.finish(content.document)
        const expanded = terrainCommandCost(beforeTerrain.document, content.document, { before: beforeTerrain, after: content })
        consume(Math.max(1, cost - beforeCost, expanded.items.physicalAndVisual) - (cost - beforeCost))
        generationCost += expanded.total - expanded.items.physicalAndVisual
        if (!budget && initialCost + cost + generationCost > 256) throw new OperationRejected('operation_budget', '外观、实体与生成记录累计展开超过256条操作预算。')
      }
      onContentDraft?.(content)
      observeTransaction(content, command, cost - beforeCost)
    }
    const beforeSync = content
    content = syncAppearanceGraph(content)
    {
      generationCost += terrainCommandCost(beforeSync.document, content.document, { before: beforeSync, after: content }).total
      if (!budget && initialCost + cost + generationCost > 256) throw new OperationRejected('operation_budget', '固定源保全与组合事务累计展开超过256条操作预算。')
    }
  }
  let operationCost = cost + generationCost
  {
    // Snapshot-command results can already be privately frozen. Detachment
    // owns a detached generation branch rather than mutating that witness.
    const beforeFinal = content
    content = { ...content, document: cloneJson(content.document) }
    consume(refreshNativeDerivedTransitions(beforeFinal.document, content.document))
    detachChangedAppearance(source, content)
    pauseChangedCompositionAppearance(source, content)
    content.historyIdentity = identityTrace.finish(content.document)
    const finalDelta = terrainCommandCost(beforeFinal.document, content.document, { before: beforeFinal, after: content })
    generationCost += finalDelta.total - finalDelta.items.physicalAndVisual
    const expanded = terrainCommandCost(source.document, content.document, { before: source, after: content })
    operationCost = Math.max(cost + generationCost, expanded.total)
    if (!budget && initialCost + operationCost > 256) throw new OperationRejected('operation_budget', '外观、实体与生成记录实际展开超过256条操作预算。')
  }
  content.historyIdentity = identityTrace.finish(content.document)
  reconcileAggregateMembers(source.document, content.document)
  assertPublishedMapsUnchanged(source, content)
  onContentDraft?.(content)
  const result = ownedDraft
    ? commands.every(command => command.type === 'updateProp') ? certifyDerivedCompositionDraft(content, source.document) : certifyCompositionDraft(content)
    : validateCompositionDraft(content)
  if (budget) assertCommandBudget(budget, measureCommandBudget(source.document, result.document,
    { before: source, after: result }, undefined, budget, terrainPairAccounting))
  accounting?.onOperationCost?.(initialCost + operationCost)
  if (ownedDraft) {
    observeTransaction(result, undefined, 0)
    const receipt = registerTransactionReceipt(describeTransactionReceipt(source, result, transactionSteps, initialCost + operationCost, 'full'))
    accounting?.onTransactionReceipt?.(receipt)
  }
  return result
}
