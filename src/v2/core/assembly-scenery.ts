import { assemblyPointTransform, addQuarterTurns } from './assembly-geometry.js'
import { filterWorldForAudience, pointInPolygonMm } from './audience.js'
import { sha256Bytes } from './image-inspect.js'
import { getTokenFootprintMm } from './map-token.js'
import { getTacticalGrid } from './tactical-grid.js'
import type { AssemblySceneryBindingV2, AssemblySceneryV2, AssemblyV2, Id, NoteV2, PropV2, RoomV2, WorldDocumentV2 } from './world.js'

export type AssemblySceneryMode = 'source' | 'keep-local'

type SceneChange = 'added' | 'changed' | 'removed'
type Scenery = Pick<WorldDocumentV2, 'props' | 'notes'>
type SceneryEntity = PropV2 | NoteV2
type SceneryIds = Record<keyof Scenery, ReadonlyMap<Id, Id>>

export interface AssemblySceneryChange {
  id: Id
  kind: 'prop' | 'token' | 'note'
  name: string
  sourceName?: string
  local?: SceneChange
  source?: SceneChange
  private?: boolean
}

export function assemblySceneryKeepIssue(doc: WorldDocumentV2, group: AssemblyV2, source: WorldDocumentV2): string | undefined {
  if (!group.scenery) return '这座建筑尚无布景基线。接受一次来源布景后，后续更新可识别本地改动。'
  if (source.assemblies?.length || doc.assemblies?.some(item => item.parentId === group.id)) {
    return '含子建筑的组合支持整体更新。若要保留子建筑内的布景，请单独更新该建筑。'
  }
}

function hashText(value: string): string {
  const bytes = new Uint8Array(value.length * 2)
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    bytes[2 * i] = code & 255
    bytes[2 * i + 1] = code >>> 8
  }
  return sha256Bytes(bytes)
}

function hashDataUrl(value: string): string {
  const bytes = new Uint8Array(value.length)
  for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i)
  return sha256Bytes(bytes)
}

function footprintMode(entity: SceneryEntity) {
  return 'token' in entity ? entity.token?.footprint.mode : undefined
}

function fingerprintScenery(doc: WorldDocumentV2, group: AssemblyV2, media: Map<string, string>) {
  const floors = new Map(doc.floors.map(floor => [floor.id, floor.elevationMm]))
  const datum = floors.get(group.floorId)!
  const grid = getTacticalGrid(doc)
  const localPoint = assemblyPointTransform(group.anchorMm, { x: 0, y: 0 }, addQuarterTurns(0, -group.quarterTurns))
  const asset = (id?: Id) => {
    if (id === undefined) return undefined
    const embedded = Object.hasOwn(doc.assets, id) && doc.assets[id]
    if (!embedded || embedded.id !== id || !embedded.dataUrl?.startsWith(`data:${embedded.mimeType};base64,`)) {
      throw new Error('布景引用的贴图或模型缺少内嵌文件。请检查素材后重试。')
    }
    let hash = media.get(embedded.dataUrl)
    if (!hash) {
      hash = hashDataUrl(embedded.dataUrl)
      media.set(embedded.dataUrl, hash)
    }
    return hash
  }
  return (entity: SceneryEntity) => {
    const common = { ...entity, id: undefined, layerId: undefined, floorId: undefined,
      relativeFloorMm: floors.get(entity.floorId)! - datum, positionMm: localPoint(entity.positionMm) }
    let value: object = common
    if ('category' in entity) {
      const { positionMm, relativeFloorMm } = common
      const fractionalAngle = ((entity.rotationDeg % 360 - group.quarterTurns * 90 + 720) % 360) * 1_000_000
      const token = entity.token
      const appearance = token?.appearance && { ...token.appearance, poses: token.appearance.poses.map(pose => ({
        ...pose, modelAssetId: asset(pose.modelAssetId), textureAssetId: asset(pose.textureAssetId),
      })) }
      value = { ...entity, id: undefined, layerId: undefined, floorId: undefined, roomId: undefined, relativeFloorMm, positionMm,
        elevationMm: entity.elevationMm - datum, rotationDeg: Math.round(fractionalAngle) % 360_000_000,
        textureAssetId: asset(entity.textureAssetId), sideTextureAssetId: asset(entity.sideTextureAssetId), modelAssetId: asset(entity.modelAssetId),
        token: token && { ...token, footprint: getTokenFootprintMm(token, grid), appearance },
      }
    }
    const text = JSON.stringify(value, (_key, field: unknown) => field && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) : field)
    return hashText(text)
  }
}

export function createSceneryBaseline(doc: WorldDocumentV2, group: AssemblyV2, source: Scenery, content: Scenery, ids: SceneryIds): AssemblySceneryV2 {
  const fingerprint = fingerprintScenery(doc, group, new Map())
  const bindings = (values: SceneryEntity[], originals: SceneryEntity[], mapping: ReadonlyMap<Id, Id>) => {
    const byId = new Map(values.map(value => [value.id, value]))
    return originals.map(original => {
      const sourceId = original.id
      const localId = mapping.get(sourceId)!
      const entity = byId.get(localId)!
      return { sourceId, localId, layerId: entity.layerId, fingerprint: fingerprint(entity),
        footprintMode: footprintMode(entity), sourceFootprintMode: footprintMode(original) }
    })
  }
  return { version: 1, props: bindings(content.props, source.props, ids.props), notes: bindings(content.notes, source.notes, ids.notes) }
}

export function remapSceneryBaseline(
  scenery: AssemblySceneryV2 | undefined, ids: SceneryIds, layer: (id: Id) => Id | undefined, fixFootprint: boolean,
): AssemblySceneryV2 | undefined {
  if (!scenery) return undefined
  const remap = (bindings: AssemblySceneryBindingV2[], mapping: ReadonlyMap<Id, Id>) => bindings.map(binding => ({
    ...binding, localId: binding.localId === undefined ? undefined : mapping.get(binding.localId),
    layerId: binding.layerId === undefined ? undefined : layer(binding.layerId),
    footprintMode: fixFootprint && binding.footprintMode === 'cells' ? 'physical' as const : binding.footprintMode,
  }))
  return { version: 1, props: remap(scenery.props, ids.props), notes: remap(scenery.notes, ids.notes) }
}

type UnmodifiedSceneryBindings = ReadonlyMap<Id, ReadonlySet<Id>>

/** Capture untouched bindings before a global appearance migration. Deletions remain untouched. */
export function collectUnmodifiedSceneryBindings(doc: WorldDocumentV2): UnmodifiedSceneryBindings {
  const result = new Map<Id, Set<Id>>()
  const entities = new Map<Id, SceneryEntity>([...doc.props, ...doc.notes].map(entity => [entity.id, entity]))
  const media = new Map<string, string>()
  for (const group of doc.assemblies ?? []) {
    if (!group.scenery) continue
    const fingerprint = fingerprintScenery(doc, group, media)
    const ids = new Set<Id>()
    for (const binding of [...group.scenery.props, ...group.scenery.notes]) {
      const entity = binding.localId === undefined ? undefined : entities.get(binding.localId)
      if (entity && binding.layerId === entity.layerId && binding.footprintMode === footprintMode(entity)
        && binding.fingerprint === fingerprint(entity)) ids.add(entity.id)
    }
    if (ids.size) result.set(group.id, ids)
  }
  return result
}

/** Recompute only baselines proven unmodified before migration, retaining genuine overrides. */
export function rebaseSceneryBindings(doc: WorldDocumentV2, bindings: UnmodifiedSceneryBindings): WorldDocumentV2 {
  if (!bindings.size) return doc
  const entities = new Map<Id, SceneryEntity>([...doc.props, ...doc.notes].map(entity => [entity.id, entity]))
  const media = new Map<string, string>()
  return { ...doc, assemblies: doc.assemblies?.map(group => {
    const ids = bindings.get(group.id)
    if (!ids || !group.scenery) return group
    const fingerprint = fingerprintScenery(doc, group, media)
    const rebase = (items: AssemblySceneryBindingV2[]) => items.map(binding => {
      const entity = binding.localId === undefined || !ids.has(binding.localId) ? undefined : entities.get(binding.localId)
      return entity ? { ...binding, fingerprint: fingerprint(entity) } : binding
    })
    return { ...group, scenery: { ...group.scenery, props: rebase(group.scenery.props), notes: rebase(group.scenery.notes) } }
  }) }
}

function sceneryName(entity?: SceneryEntity): string {
  const name = entity && ('name' in entity ? entity.name : entity.title || entity.text)
  return name?.trim().slice(0, 100) || '未命名'
}

function changesFor(entity: SceneryEntity | undefined, id: Id, kind: 'prop' | 'note', local?: SceneChange, source?: SceneChange): AssemblySceneryChange {
  return { id, kind: entity && 'token' in entity && entity.token ? 'token' : kind, name: sceneryName(entity), local, source }
}

function playerScenery(doc: WorldDocumentV2) {
  const published = new Map<Id, Set<Id>>()
  return (entity: SceneryEntity) => {
    let onFloor = published.get(entity.floorId)
    if (!onFloor) {
      const view = filterWorldForAudience({ ...doc, extensions: undefined }, 'player', entity.floorId)
      onFloor = new Set([...view.props, ...view.notes].map(item => item.id))
      published.set(entity.floorId, onFloor)
    }
    return onFloor.has(entity.id)
  }
}

export function reconcileAssemblyScenery(
  before: WorldDocumentV2, group: AssemblyV2, local: Scenery, after: WorldDocumentV2, incoming: AssemblySceneryV2,
  nextRooms: RoomV2[], alignedFloors: ReadonlySet<Id>, mode: AssemblySceneryMode,
) {
  const baseline = group.scenery
  const list: AssemblySceneryChange[] = []
  const retainedIds = new Set<Id>()
  if (!baseline) return { changes: list, retainedIds, scenery: incoming, props: after.props, notes: after.notes }
  const fingerprint = fingerprintScenery(before, group, new Map())
  const wasPublic = playerScenery(before), remainsPublic = playerScenery(after)
  const keep = mode === 'keep-local'

  function reconcile<T extends SceneryEntity>(kind: 'prop' | 'note', previous: T[], candidate: T[], oldBindings: AssemblySceneryBindingV2[], newBindings: AssemblySceneryBindingV2[]) {
    const previousEntities = new Map(previous.map(entity => [entity.id, entity]))
    const nextEntities = new Map(candidate.map(entity => [entity.id, entity]))
    const bindings = new Map(newBindings.map(binding => [binding.sourceId, binding]))
    const addedLocally = new Map(previousEntities)

    function retain(entity: T, updated?: T, previousLayerId?: Id): T {
      if (!alignedFloors.has(entity.floorId)) throw new Error('新版缺少本地布景所在高程的楼层。可另放新版副本，或选择使用来源布景。')
      const layerId = entity.layerId === previousLayerId && updated?.layerId !== undefined ? updated.layerId : entity.layerId
      const visibility = !wasPublic(entity) || (updated && !remainsPublic(updated)) ? 'gm' : entity.visibility
      const item = { ...entity, layerId, visibility }
      retainedIds.add(item.id)
      if ('category' in item) item.roomId = nextRooms.findLast(room => room.floorId === item.floorId
        && pointInPolygonMm(item.positionMm, room.polygonMm))?.id
      return item
    }

    const trackedSourceIds = new Set<Id>()
    for (const original of oldBindings) {
      trackedSourceIds.add(original.sourceId)
      const current = original.localId === undefined ? undefined : previousEntities.get(original.localId)
      if (current) addedLocally.delete(current.id)
      const updated = bindings.get(original.sourceId)
      const revised = updated?.localId === undefined ? undefined : nextEntities.get(updated.localId)
      const changedLocally = current && (original.fingerprint !== fingerprint(current) || original.layerId !== current.layerId
        || original.footprintMode !== footprintMode(current))
      const wouldReveal = keep && current && revised && !wasPublic(current) && remainsPublic(revised)
      const localChange = !current ? 'removed' : (changedLocally || wouldReveal) ? 'changed' : undefined
      const sourceChange = original.fingerprint === updated?.fingerprint && original.sourceFootprintMode === updated?.sourceFootprintMode ? undefined
        : updated ? original.fingerprint === undefined ? 'added' : 'changed' : 'removed'
      if (!localChange && !sourceChange) continue
      const change = changesFor(current ?? revised, original.sourceId, kind, localChange, sourceChange)
      if (sourceChange && revised && sceneryName(revised) !== change.name) change.sourceName = sceneryName(revised)
      if (keep && localChange) {
        if (revised) nextEntities.delete(revised.id)
        const retained = current && retain(current, revised, original.layerId)
        if (retained) {
          nextEntities.set(retained.id, retained)
          change.private = retained.visibility === 'gm' && current?.visibility === 'public'
        }
        bindings.set(original.sourceId, { ...updated, sourceId: original.sourceId, localId: retained?.id })
      }
      if (current || revised) list.push(change)
    }
    for (const binding of newBindings) {
      if (!trackedSourceIds.has(binding.sourceId)) {
        const revised = binding.localId === undefined ? undefined : nextEntities.get(binding.localId)
        list.push(changesFor(revised, binding.sourceId, kind, undefined, 'added'))
      }
    }
    for (const entity of addedLocally.values()) {
      const change = changesFor(entity, entity.id, kind, 'added')
      if (keep) {
        fingerprint(entity)
        const retained = retain(entity)
        nextEntities.set(retained.id, retained)
        change.private = retained.visibility === 'gm' && entity.visibility === 'public'
      }
      list.push(change)
    }
    return { entities: [...nextEntities.values()], bindings: [...bindings.values()] }
  }

  const props = reconcile('prop', local.props, after.props, baseline.props, incoming.props)
  const notes = reconcile('note', local.notes, after.notes, baseline.notes, incoming.notes)
  const scenery = { version: 1 as const, props: props.bindings, notes: notes.bindings }
  return { changes: list, retainedIds, scenery, props: props.entities, notes: notes.entities }
}
