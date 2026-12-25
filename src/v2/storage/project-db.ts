import { Dexie } from 'dexie'
import type { Table } from 'dexie'
import { z } from 'zod'
import { filterWorldForAudience, parseWorldBlueprint, pointInPolygonMm, pointInResolvedMask, sameJsonValue, wallLengthMm } from '@sceneweave/core'
import type { Audience, BoundsMm, EmbeddedAssetV2, PointMm, WorldDocumentV2 } from '@sceneweave/core'
import { assetDataId, readBinary } from './archive-io.js'
import { getIncomingMapLinks, linkedSurvivingMap } from './home-index.js'
import { readStoredProject } from './project-reader.js'

export { getIncomingMapLinks } from './home-index.js'

export interface ProjectSummaryV2 {
  id: string
  name: string
  packId: string
  updatedAt: number
  roomCount: number
  propCount: number
}

export interface MapSummaryV2 extends ProjectSummaryV2 {
  containerId: string | null
  floors: { id: string; name: string; boundsMm: BoundsMm }[]
}

const id = z.string().min(1)
const name = z.string().trim().min(1).max(100)
const pointMm = z.strictObject({ x: z.number().int(), y: z.number().int() })
const location = z.strictObject({ mapId: id, floorId: id, pointMm })
const entrance = z.discriminatedUnion('kind', [
  location.extend({ kind: z.literal('point') }),
  z.strictObject({ kind: z.literal('door'), mapId: id, floorId: id, openingId: id }),
])
const mapLink = z.strictObject({
  id, name, source: entrance, target: location.nullable(),
  visibility: z.enum(['public', 'gm']), bidirectional: z.boolean(),
}).refine(link => link.source.mapId !== link.target?.mapId, '入口需要指向另一张地图。')
const container = z.discriminatedUnion('kind', [
  z.strictObject({ id, name, kind: z.literal('project'), parentId: z.null() }),
  z.strictObject({ id, name, kind: z.literal('group'), parentId: id }),
])

export type MapLocationV2 = z.infer<typeof location>
export type MapEntranceV2 = z.infer<typeof entrance>
export type MapLinkV2 = z.infer<typeof mapLink>
export type MapContainerV2 = z.infer<typeof container>

export interface MapDirectoryV2 {
  maps: MapSummaryV2[]
  containers: MapContainerV2[]
  links: MapLinkV2[]
}

export interface MapDirectoryImportV2 {
  containers: readonly MapContainerV2[]
  maps: readonly { doc: WorldDocumentV2; containerId: string | null }[]
  links: readonly MapLinkV2[]
}

export function parseMapLinkV2(value: unknown): MapLinkV2 {
  return mapLink.parse(value)
}

export function parseMapContainerV2(value: unknown): MapContainerV2 {
  return container.parse(value)
}

function inFloorBounds(point: PointMm, bounds: BoundsMm): boolean {
  return point.x >= bounds.x && point.x <= bounds.x + bounds.width
    && point.y >= bounds.y && point.y <= bounds.y + bounds.height
}

export function resolveMapLocation(
  doc: WorldDocumentV2, endpoint: MapLocationV2 | MapEntranceV2, audience: Audience = 'gm',
): MapLocationV2 | null {
  if (endpoint.mapId !== doc.id || !doc.floors.some(floor => floor.id === endpoint.floorId)) return null
  const view = filterWorldForAudience(doc, audience, endpoint.floorId)
  let point: PointMm
  if ('pointMm' in endpoint) {
    point = endpoint.pointMm
  } else {
    const wall = view.walls.find(candidate => candidate.openings.some(opening =>
      opening.kind === 'door' && opening.id === endpoint.openingId))
    const door = wall?.openings.find(opening => opening.id === endpoint.openingId)
    if (!wall || !door) return null
    const ratio = door.centerOffsetMm / wallLengthMm(wall)
    point = {
      x: Math.round(wall.startMm.x + (wall.endMm.x - wall.startMm.x) * ratio),
      y: Math.round(wall.startMm.y + (wall.endMm.y - wall.startMm.y) * ratio),
    }
  }
  if (!inFloorBounds(point, view.boundsMm)) return null
  if (audience === 'player' && (view.privacyMasks.some(mask => pointInResolvedMask(mask, point))
    || doc.rooms.some(room => room.floorId === endpoint.floorId && room.visibility === 'gm'
      && pointInPolygonMm(point, room.polygonMm)))) return null
  return { mapId: doc.id, floorId: endpoint.floorId, pointMm: { ...point } }
}

function planMapDeletion(
  id: string, links: readonly MapLinkV2[], maps: Pick<ReadonlySet<string>, 'has'>, confirmed?: readonly MapLinkV2[],
) {
  const affected = getIncomingMapLinks(links, id, maps)
  if (confirmed) {
    const shown = new Map(confirmed.map(link => [link.id, JSON.stringify(parseMapLinkV2(link))]))
    if (shown.size !== affected.length || affected.some(link => shown.get(link.id) !== JSON.stringify(parseMapLinkV2(link)))) {
      throw new Error('引用已发生变化，请查看入口列表后重新确认删除。')
    }
  }
  const preservedIds = new Set(affected.map(link => link.id))
  const rest: MapLinkV2[] = affected.map(link => ({
    ...link,
    source: link.source.mapId === id && link.target ? { ...link.target, kind: 'point' } : link.source,
    target: null,
  }))
  const removed = links.filter(link => !preservedIds.has(link.id)).map(link => link.id)
  return { rest, removed }
}

interface ProjectRow {
  id: string
  doc: WorldDocumentV2
  updatedAt?: number
  assetRefs?: [assetId: string, dataId: string][]
  assetKeys?: string[]
}

interface AssetDataRow { id: string; dataUrl: string }

class ProjectDatabase extends Dexie {
  projects!: Table<ProjectRow, string>
  mapSummaries!: Table<MapSummaryV2, string>
  containers!: Table<MapContainerV2, string>
  mapLinks!: Table<MapLinkV2, string>
  assetData!: Table<AssetDataRow, string>

  constructor(indexedDB: IDBFactory, IDBKeyRange: typeof globalThis.IDBKeyRange) {
    super('sceneweave-v2-projects', { indexedDB, IDBKeyRange })
    this.version(1).stores({ projects: '&id, name, packId, updatedAt' })
    this.version(2).stores({
      projects: '&id, *assetKeys',
      mapSummaries: '&id, containerId',
      containers: '&id, parentId',
      mapLinks: '&id, source.mapId, target.mapId',
      assetData: '&id',
    }).upgrade(async transaction => {
      const summaries: MapSummaryV2[] = []
      await transaction.table<ProjectRow>('projects').each(row => {
        if (row.doc?.id !== row.id || !Array.isArray(row.doc.floors)
          || !Array.isArray(row.doc.rooms) || !Array.isArray(row.doc.props)) return
        summaries.push(makeMapSummary(row.doc, null, row.updatedAt ?? 0))
      })
      await transaction.table<MapSummaryV2>('mapSummaries').bulkPut(summaries)
    })
  }
}

const unavailableErrors = new Set([
  'MissingAPIError', 'SecurityError', 'NotAllowedError', 'NotSupportedError', 'InvalidStateError', 'UnknownError',
])

async function openProjectDatabase(): Promise<ProjectDatabase | undefined> {
  let database: ProjectDatabase | undefined
  try {
    const { indexedDB, IDBKeyRange } = globalThis
    if (!indexedDB || !IDBKeyRange) return undefined
    database = new ProjectDatabase(indexedDB, IDBKeyRange)
    await database.open()
    return database
  } catch (error) {
    database?.close()
    if (error && typeof error === 'object' && 'name' in error
      && typeof error.name === 'string' && unavailableErrors.has(error.name)) return undefined
    throw error
  }
}

export function makeMapSummary(doc: WorldDocumentV2, containerId: string | null, updatedAt = Date.now()): MapSummaryV2 {
  return {
    id: doc.id, name: doc.name, packId: doc.packId, updatedAt,
    containerId: doc.packId === 'miniatures' ? null : containerId,
    roomCount: doc.rooms.length, propCount: doc.props.length,
    floors: doc.floors.map(({ id, name, boundsMm }) => ({ id, name, boundsMm: { ...boundsMm } })),
  }
}

function newProjectId(): string {
  return globalThis.crypto.randomUUID?.() ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
}

type CheckedMedia = Map<string, { asset: EmbeddedAssetV2; dataId?: string }>
type MediaSource = EmbeddedAssetV2 & { dataUrl: string }

function collectProjectMedia(doc: WorldDocumentV2, validate: (asset: MediaSource) => void, prior?: CheckedMedia): CheckedMedia {
  const checked: CheckedMedia = new Map()
  for (const [id, asset] of Object.entries(doc.assets)) {
    if (asset.id !== id) throw new Error('工程素材标识不匹配。')
    if (asset.dataUrl === undefined) continue
    if (asset.dataUrl.startsWith('blob:')) throw new Error('工程引用了临时素材地址。请导入内嵌素材的完整工程。')
    const source = { ...asset, dataUrl: asset.dataUrl }
    const previous = prior?.get(id)
    if (previous && previous.asset.dataUrl === asset.dataUrl && previous.asset.mimeType === asset.mimeType
      && previous.asset.pixelWidth === asset.pixelWidth && previous.asset.pixelHeight === asset.pixelHeight) {
      checked.set(id, { asset: source, dataId: previous.dataId })
      continue
    }
    validate(source)
    checked.set(id, { asset: source })
  }
  return checked
}

async function snapshotMedia(doc: WorldDocumentV2, prior?: CheckedMedia): Promise<CheckedMedia> {
  const pending: MediaSource[] = []
  const media = collectProjectMedia(doc, asset => pending.push(asset), prior)
  const length = pending.reduce((n, asset) => n + asset.dataUrl.length, 0)
  // First autosave of an imported map can include several MiB of images.
  // Decode and verify before opening the transaction, even if workers are unavailable.
  if (length >= 256 * 1024 && typeof Worker !== 'undefined') {
    let worker: Worker | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    type Result = { ids: string[] } | { error: string }
    let result: Result | undefined
    try {
      worker = new Worker(new URL('./project-media.worker.ts', import.meta.url), { type: 'module' })
      const task = worker
      result = await new Promise<Result | undefined>(resolve => {
        timeout = setTimeout(() => resolve(undefined), 30_000)
        task.onmessage = (event: MessageEvent<Result>) => resolve(event.data)
        task.onerror = event => { event.preventDefault(); resolve(undefined) }
        task.onmessageerror = () => resolve(undefined)
        task.postMessage(pending)
      })
    } catch {
      // A browser or embedding policy may prevent worker creation.
    } finally {
      clearTimeout(timeout)
      worker?.terminate()
    }
    if (result && 'error' in result) throw new Error(result.error)
    if (result && result.ids.length === pending.length) {
      pending.forEach((asset, i) => { media.get(asset.id)!.dataId = result.ids[i] })
      return media
    }
  }
  for (const asset of pending) readBinary(asset)
  return media
}

/** Text blueprints can carry the same embedded bytes as ZIP imports. */
export function validateProjectMedia(doc: WorldDocumentV2): void {
  collectProjectMedia(doc, readBinary)
}

async function prepareProject(doc: WorldDocumentV2, media: CheckedMedia) {
  const row: ProjectRow = { id: doc.id, doc }
  const data = new Map<string, AssetDataRow>()
  const assets = { ...doc.assets }
  const assetRefs: NonNullable<ProjectRow['assetRefs']> = []
  for (const [assetId, item] of media) {
    const { asset } = item
    if (!asset.dataUrl) continue
    item.dataId ??= await assetDataId(asset.dataUrl)
    const dataId = item.dataId
    data.set(dataId, { id: dataId, dataUrl: asset.dataUrl })
    const { dataUrl: _, ...metadata } = asset
    assets[assetId] = metadata
    assetRefs.push([assetId, dataId])
  }
  if (!assetRefs.length) return { row, data }
  return { row: { ...row, doc: { ...doc, assets }, assetRefs, assetKeys: [...data.keys()] }, data }
}

async function discardUnusedAssets(db: ProjectDatabase, keys: readonly string[]) {
  for (const key of keys) {
    if (!(await db.projects.where('assetKeys').equals(key).firstKey())) await db.assetData.delete(key)
  }
}

async function persistProject(
  db: ProjectDatabase, project: Awaited<ReturnType<typeof prepareProject>>, previous?: ProjectRow,
) {
  const { row, data } = project
  if (data.size) {
    const present = new Set(await db.assetData.where('id').anyOf([...data.keys()]).primaryKeys())
    const added = [...data.values()].filter(asset => !present.has(asset.id))
    if (added.length) await db.assetData.bulkAdd(added)
  }
  await db.projects.put(row)
  await discardUnusedAssets(db, previous?.assetKeys?.filter(key => !data.has(key)) ?? [])
}

async function readProjectRow(row: ProjectRow | undefined, db: ProjectDatabase | undefined) {
  if (!row) return undefined
  let world = row.doc
  if (db && row.assetRefs?.length) {
    const rows = await db.assetData.bulkGet(row.assetKeys ?? [])
    const dataUrls = new Map(rows.flatMap(asset => asset ? [[asset.id, asset.dataUrl] as const] : []))
    const assets = { ...world.assets }
    for (const [assetId, dataId] of row.assetRefs) {
      const dataUrl = dataUrls.get(dataId)
      if (!Object.hasOwn(assets, assetId) || !dataUrl?.startsWith(`data:${assets[assetId].mimeType};base64,`)) {
        throw new Error('找不到本地地图所需的内嵌素材。')
      }
      assets[assetId] = { ...assets[assetId], dataUrl }
    }
    world = { ...world, assets }
  }
  return world
}

function verifyProjectId(doc: WorldDocumentV2, id: string) {
  if (doc.id !== id) throw new Error('Saved project ID does not match its record')
  return doc
}

function validateContainerParent(node: MapContainerV2, nodes: ReadonlyMap<string, MapContainerV2>) {
  const visited = new Set([node.id])
  let parentId = node.parentId
  while (parentId !== null) {
    if (visited.has(parentId)) throw new Error('不能将分组移到其自身或子分组。')
    const parent = nodes.get(parentId)
    if (!parent) throw new Error('找不到上级工程或分组。')
    visited.add(parentId)
    parentId = parent.parentId
  }
}

function compareSummaries(a: ProjectSummaryV2, b: ProjectSummaryV2) {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)
}

export class ProjectSaveConflictError extends Error {
  constructor() {
    super('此工程的本机存档已在另一窗口更改。')
    this.name = 'ProjectSaveConflictError'
  }
}

function verifyExpectedProject(current: WorldDocumentV2 | undefined, expected: WorldDocumentV2 | null): void {
  if (!sameJsonValue(current ?? null, expected)) {
    throw new ProjectSaveConflictError()
  }
}

export function createProjectStorage() {
  // A new edit usually reuses the same embedded bytes. Release the lookup with its undo snapshot.
  const checkedMedia = new WeakMap<WorldDocumentV2, CheckedMedia>()
  const memory = new Map<string, ProjectRow>()
  const summaries = new Map<string, MapSummaryV2>()
  const containers = new Map<string, MapContainerV2>()
  const links = new Map<string, MapLinkV2>()
  let database: Promise<ProjectDatabase | undefined> | undefined
  const getDatabase = () => database ??= openProjectDatabase().catch(error => {
    database = undefined
    throw error
  })

  async function listDirectory(): Promise<MapDirectoryV2> {
    const db = await getDatabase()
    if (!db) return structuredClone({
      maps: [...summaries.values()].sort(compareSummaries),
      containers: [...containers.values()],
      links: [...links.values()],
    })
    return db.transaction('r', [db.mapSummaries, db.containers, db.mapLinks], async () => {
      const [maps, containers, links] = await Promise.all([
        db.mapSummaries.toArray(), db.containers.toArray(), db.mapLinks.toArray(),
      ])
      return { maps: maps.sort(compareSummaries), containers, links }
    })
  }

  async function listProjects(): Promise<ProjectSummaryV2[]> {
    const db = await getDatabase()
    const rows = db ? await db.mapSummaries.toArray() : [...summaries.values()]
    return rows.map(({ id, name, packId, updatedAt, roomCount, propCount }) =>
      ({ id, name, packId, updatedAt, roomCount, propCount })).sort(compareSummaries)
  }

  async function loadProject(id: string): Promise<WorldDocumentV2 | undefined> {
    const db = await getDatabase()
    // Read a consistent snapshot, then release the transaction before
    // waiting for the worker to validate large terrain and object lists.
    const world = db
      ? await db.transaction('r', [db.projects, db.assetData], async () => readProjectRow(await db.projects.get(id), db))
      : memory.get(id)?.doc
    if (!world) return
    const doc = verifyProjectId(db ? await readStoredProject(world) : parseWorldBlueprint(world), id)
    checkedMedia.set(doc, await snapshotMedia(doc))
    return doc
  }

  async function saveProject(
    doc: WorldDocumentV2, containerId?: string | null, expected?: WorldDocumentV2 | null,
  ): Promise<MapSummaryV2> {
    const world = parseWorldBlueprint(doc)
    if (world.packId === 'miniatures') containerId = null
    const media = await snapshotMedia(world, expected ? checkedMedia.get(expected) : undefined)
    checkedMedia.set(doc, media)
    const db = await getDatabase()
    if (!db) {
      if (expected !== undefined) verifyExpectedProject(memory.get(world.id)?.doc, expected)
      if (containerId != null && !containers.has(containerId)) throw new Error('找不到目标工程或分组。')
      const summary = makeMapSummary(world, containerId === undefined ? summaries.get(world.id)?.containerId ?? null : containerId)
      memory.set(world.id, { id: world.id, doc: world })
      summaries.set(world.id, summary)
      return structuredClone(summary)
    }
    const project = await prepareProject(world, media)
    return db.transaction('rw', [db.projects, db.mapSummaries, db.containers, db.assetData], async () => {
      if (containerId != null && !(await db.containers.get(containerId))) throw new Error('找不到目标工程或分组。')
      const [previous, previousSummary] = await Promise.all([db.projects.get(world.id), db.mapSummaries.get(world.id)])
      if (expected !== undefined) {
        const before = await readProjectRow(previous, db)
        verifyExpectedProject(before && verifyProjectId(parseWorldBlueprint(before), world.id), expected)
      }
      const summary = makeMapSummary(world, containerId === undefined ? previousSummary?.containerId ?? null : containerId)
      await persistProject(db, project, previous)
      await db.mapSummaries.put(summary)
      return summary
    })
  }

  async function deleteProject(id: string, confirmed?: readonly MapLinkV2[]): Promise<void> {
    const db = await getDatabase()
    if (db) {
      await db.transaction('rw', [db.projects, db.mapSummaries, db.mapLinks, db.assetData], async () => {
        const [outgoing, incoming, previous] = await Promise.all([
          db.mapLinks.where('source.mapId').equals(id).toArray(),
          db.mapLinks.where('target.mapId').equals(id).toArray(),
          db.projects.get(id),
        ])
        const connected = [...outgoing, ...incoming]
        const others = new Set(connected.flatMap(link => {
          const otherId = linkedSurvivingMap(link, id)
          return otherId === undefined ? [] : [otherId]
        }))
        const maps = new Set(await db.mapSummaries.where('id').anyOf([...others]).primaryKeys())
        const { rest, removed } = planMapDeletion(id, connected, maps, confirmed)
        await db.mapLinks.bulkPut(rest)
        await db.mapLinks.bulkDelete(removed)
        await db.projects.delete(id)
        await db.mapSummaries.delete(id)
        await discardUnusedAssets(db, previous?.assetKeys ?? [])
      })
    } else {
      const connected = [...links.values()].filter(link => link.source.mapId === id || link.target?.mapId === id)
      const { rest, removed } = planMapDeletion(id, connected, summaries, confirmed)
      for (const link of rest) links.set(link.id, link)
      for (const id of removed) links.delete(id)
      memory.delete(id)
      summaries.delete(id)
    }
  }

  async function duplicateProject(id: string, newName?: string): Promise<WorldDocumentV2 | undefined> {
    const source = await loadProject(id)
    if (!source) return undefined
    const db = await getDatabase()
    const summary = db ? await db.mapSummaries.get(id) : summaries.get(id)
    const copy = { ...source, id: newProjectId(), name: newName ?? `${source.name} (copy)` }
    await importDirectory({ maps: [{ doc: copy, containerId: summary?.containerId ?? null }], containers: [], links: [] })
    return copy
  }

  async function renameProject(id: string, newName: string): Promise<void> {
    newName = name.parse(newName)
    const db = await getDatabase()
    if (db) {
      await db.transaction('rw', [db.projects, db.mapSummaries], async () => {
        const row = await db.projects.get(id)
        if (!row || !(await db.mapSummaries.update(id, { name: newName, updatedAt: Date.now() }))) {
          throw new Error('找不到要重命名的地图。')
        }
        await db.projects.put({ ...row, doc: { ...row.doc, name: newName } })
      })
    } else {
      const row = memory.get(id)
      const summary = summaries.get(id)
      if (!row || !summary) throw new Error('找不到要重命名的地图。')
      memory.set(id, { ...row, doc: { ...row.doc, name: newName } })
      summaries.set(id, { ...summary, name: newName, updatedAt: Date.now() })
    }
  }

  async function moveProject(id: string, containerId: string | null): Promise<void> {
    function move(summary: MapSummaryV2) {
      if (summary.packId === 'miniatures' && containerId !== null) throw new Error('棋子草稿保存在棋子工坊。')
      summary.containerId = containerId
    }
    const db = await getDatabase()
    if (db) {
      await db.transaction('rw', [db.mapSummaries, db.containers], async () => {
        if (containerId !== null && !(await db.containers.get(containerId))) throw new Error('找不到目标工程或分组。')
        if (!(await db.mapSummaries.update(id, move))) throw new Error('找不到要移动的地图。')
      })
    } else {
      if (containerId !== null && !containers.has(containerId)) throw new Error('找不到目标工程或分组。')
      const summary = summaries.get(id)
      if (!summary) throw new Error('找不到要移动的地图。')
      move(summary)
    }
  }

  async function createContainer(kind: MapContainerV2['kind'], newName: string, parentId: string | null = null) {
    const node = parseMapContainerV2({ id: newProjectId(), name: newName, kind, parentId })
    await importDirectory({ maps: [], containers: [node], links: [] })
    return node
  }

  async function renameContainer(id: string, newName: string): Promise<void> {
    newName = name.parse(newName)
    const db = await getDatabase()
    if (db) {
      if (!(await db.containers.update(id, { name: newName }))) throw new Error('找不到要重命名的目录。')
    } else {
      const node = containers.get(id)
      if (!node) throw new Error('找不到要重命名的目录。')
      containers.set(id, { ...node, name: newName })
    }
  }

  async function moveContainer(id: string, parentId: string): Promise<void> {
    const db = await getDatabase()
    const makeMovedGroup = (nodes: ReadonlyMap<string, MapContainerV2>) => {
      const node = nodes.get(id)
      if (node?.kind !== 'group') throw new Error('找不到要移动的分组。')
      const moved = { ...node, parentId }
      validateContainerParent(moved, nodes)
      return moved
    }
    if (db) {
      await db.transaction('rw', db.containers, async () => {
        const nodes = new Map((await db.containers.toArray()).map(node => [node.id, node]))
        await db.containers.put(makeMovedGroup(nodes))
      })
    } else containers.set(id, makeMovedGroup(containers))
  }

  async function deleteContainer(id: string): Promise<void> {
    const db = await getDatabase()
    function requireEmpty(hasMaps: boolean, hasGroups: boolean) {
      if (hasMaps || hasGroups) throw new Error('请先移出目录内的地图和子分组。')
    }
    if (db) {
      await db.transaction('rw', [db.containers, db.mapSummaries], async () => {
        const contained = db.mapSummaries.where('containerId').equals(id)
        const [maps, group] = await Promise.all([
          contained.toArray(),
          db.containers.where('parentId').equals(id).firstKey(),
        ])
        requireEmpty(maps.some(map => map.packId !== 'miniatures'), group !== undefined)
        // Older imports could leave drafts grouped with maps.
        if (maps.length) await contained.modify({ containerId: null })
        await db.containers.delete(id)
      })
    } else {
      requireEmpty(
        [...summaries.values()].some(map => map.containerId === id && map.packId !== 'miniatures'),
        [...containers.values()].some(node => node.parentId === id),
      )
      containers.delete(id)
    }
  }

  async function putMapLink(link: MapLinkV2): Promise<void> {
    const value = parseMapLinkV2(link)
    const db = await getDatabase()
    if (db) {
      await db.transaction('rw', [db.projects, db.mapSummaries, db.mapLinks, db.assetData], async () => {
        const [source, target, previous] = await Promise.all([
          db.projects.get(value.source.mapId).then(row => row?.doc),
          value.target && db.mapSummaries.get(value.target.mapId),
          db.mapLinks.get(value.id),
        ])
        validateLinkEndpoints(value, source, target ?? undefined, previous)
        await db.mapLinks.put(value)
      })
    } else {
      validateLinkEndpoints(value, memory.get(value.source.mapId)?.doc, value.target
        ? summaries.get(value.target.mapId) : undefined, links.get(value.id))
      links.set(value.id, value)
    }
  }

  async function deleteMapLink(id: string): Promise<void> {
    const db = await getDatabase()
    if (db) await db.mapLinks.delete(id)
    else links.delete(id)
  }

  async function loadMapLink(id: string): Promise<MapLinkV2 | undefined> {
    const db = await getDatabase()
    const link = db ? await db.mapLinks.get(id) : links.get(id)
    return link && parseMapLinkV2(link)
  }

  async function importDirectory(batch: MapDirectoryImportV2): Promise<void> {
    const importedNodes = batch.containers.map(parseMapContainerV2)
    const importedLinks = batch.links.map(parseMapLinkV2)
    const importedMaps = batch.maps.map(({ doc, containerId }) => {
      const world = parseWorldBlueprint(doc)
      return { world, media: collectProjectMedia(world, readBinary), summary: makeMapSummary(world, containerId) }
    })
    const importedWorlds = new Map(importedMaps.map(({ world }) => [world.id, world]))
    const db = await getDatabase()
    const checkBatch = (nodes: Map<string, MapContainerV2>, maps: Map<string, MapSummaryV2>, linkIds: Set<string>) => {
      for (const node of importedNodes) {
        if (nodes.has(node.id)) throw new Error('导入的工程或分组标识已存在。')
        nodes.set(node.id, node)
      }
      for (const node of importedNodes) validateContainerParent(node, nodes)
      for (const { summary } of importedMaps) {
        if (maps.has(summary.id)) throw new Error('导入的地图标识已存在。')
        if (summary.containerId !== null && !nodes.has(summary.containerId)) throw new Error('找不到目标工程或分组。')
        maps.set(summary.id, summary)
      }
      for (const link of importedLinks) {
        if (linkIds.has(link.id)) throw new Error('导入的入口标识已存在。')
        validateLinkEndpoints(link, importedWorlds.get(link.source.mapId),
          link.target ? maps.get(link.target.mapId) : undefined)
        linkIds.add(link.id)
      }
    }
    if (db) {
      const prepared: Awaited<ReturnType<typeof prepareProject>>[] = []
      for (const { world, media } of importedMaps) prepared.push(await prepareProject(world, media))
      await db.transaction('rw', [db.projects, db.mapSummaries, db.containers, db.mapLinks, db.assetData], async () => {
        const [nodes, maps, linkIds] = await Promise.all([
          db.containers.toArray(), db.mapSummaries.toArray(), db.mapLinks.toCollection().primaryKeys(),
        ])
        checkBatch(new Map(nodes.map(node => [node.id, node])), new Map(maps.map(map => [map.id, map])), new Set(linkIds))
        for (const project of prepared) {
          if (await db.projects.where('id').equals(project.row.id).count()) {
            throw new Error('导入的地图标识已存在。')
          }
          await persistProject(db, project)
        }
        await db.mapSummaries.bulkAdd(importedMaps.map(({ summary }) => summary))
        await db.containers.bulkAdd(importedNodes)
        await db.mapLinks.bulkAdd(importedLinks)
      })
    } else {
      checkBatch(new Map(containers), new Map(summaries), new Set(links.keys()))
      for (const { world, summary } of importedMaps) {
        memory.set(world.id, { id: world.id, doc: world })
        summaries.set(summary.id, summary)
      }
      for (const node of importedNodes) containers.set(node.id, node)
      for (const link of importedLinks) links.set(link.id, link)
    }
  }

  return {
    usesIndexedDB: async () => !!await getDatabase(),
    listProjects, listDirectory, loadProject, saveProject, deleteProject, duplicateProject, renameProject, moveProject,
    createContainer, renameContainer, moveContainer, deleteContainer, putMapLink, loadMapLink, deleteMapLink, importDirectory,
  }
}

function validateLinkEndpoints(
  link: MapLinkV2, source: WorldDocumentV2 | undefined, target: MapSummaryV2 | undefined, previous?: MapLinkV2,
) {
  if (previous && previous.source.mapId !== link.source.mapId) throw new Error('入口的来源地图已发生变化。')
  if (!source || source.packId === 'miniatures' || !resolveMapLocation(source, link.source)) {
    throw new Error('找不到入口对应的来源楼层、门或坐标。')
  }
  if (!link.target || !target) return
  const floor = target.floors.find(floor => floor.id === link.target?.floorId)
  if (target.packId === 'miniatures' || !floor
    || (floor.boundsMm.width > 0 && floor.boundsMm.height > 0 && !inFloorBounds(link.target.pointMm, floor.boundsMm))) {
    throw new Error('找不到入口对应的目标楼层或落点。')
  }
}
