import type { StoredMiniatureSummary } from './miniature-library.js'
import type { MapContainerV2, MapDirectoryV2, MapLinkV2, MapSummaryV2 } from './project-db.js'

export type { MapContainerV2, MapDirectoryV2, MapLinkV2, MapSummaryV2 }

export type HomeMiniatureSummary = StoredMiniatureSummary

export function linkedSurvivingMap(link: MapLinkV2, mapId: string): string | undefined {
  if (link.target?.mapId === mapId) return link.source.mapId
  if (link.source.mapId === mapId && link.bidirectional) return link.target?.mapId
}

/** Includes return entrances from other local maps that will survive this deletion. */
export function getIncomingMapLinks(
  links: readonly MapLinkV2[], mapId: string, maps: Pick<ReadonlySet<string>, 'has'>,
): MapLinkV2[] {
  return links.filter(link => {
    const otherId = linkedSurvivingMap(link, mapId)
    return otherId !== undefined && maps.has(otherId)
  })
}

async function openExistingDatabase(name: string): Promise<IDBDatabase | undefined> {
  try {
    const { indexedDB } = globalThis
    if (!indexedDB) return
    if (typeof indexedDB.databases === 'function') {
      const databases = await indexedDB.databases()
      if (!databases.some(database => database.name === name)) return
    }

    return await new Promise<IDBDatabase | undefined>(resolve => {
      const request = indexedDB.open(name)
      let blocked = false
      request.onupgradeneeded = event => {
        // The database may be absent or may have been deleted after databases() returned.
        if (event.oldVersion === 0) request.transaction?.abort()
      }
      request.onerror = () => resolve(undefined)
      request.onblocked = () => {
        blocked = true
        resolve(undefined)
      }
      request.onsuccess = () => {
        const db = request.result
        if (blocked) {
          db.close()
          return
        }
        db.onversionchange = () => db.close()
        resolve(db)
      }
    })
  } catch {
    return undefined
  }
}

function readSummaryStores(db: IDBDatabase, names: string[]): Promise<unknown[][]> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(names, 'readonly')
    const requests = names.map(name => transaction.objectStore(name).getAll())
    transaction.oncomplete = () => resolve(requests.map(request => request.result))
    transaction.onabort = () => reject(transaction.error)
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isFloorSummary(row: unknown): boolean {
  return isRecord(row) && isId(row.id) && typeof row.name === 'string' && isRecord(row.boundsMm)
    && Number.isInteger(row.boundsMm.x) && Number.isInteger(row.boundsMm.y)
    && Number.isInteger(row.boundsMm.width) && Number.isInteger(row.boundsMm.height)
}

function isMapSummary(row: unknown): row is MapSummaryV2 {
  return isRecord(row) && isId(row.id) && typeof row.name === 'string' && isId(row.packId)
    && Number.isFinite(row.updatedAt) && Number.isInteger(row.roomCount) && Number.isInteger(row.propCount)
    && (row.containerId === null || isId(row.containerId))
    && Array.isArray(row.floors) && row.floors.every(isFloorSummary)
}

function isMapContainer(row: unknown): row is MapContainerV2 {
  return isRecord(row) && isId(row.id) && typeof row.name === 'string'
    && (row.kind === 'project' && row.parentId === null || row.kind === 'group' && isId(row.parentId))
}

function isMapLocation(row: unknown): boolean {
  return isRecord(row) && isId(row.mapId) && isId(row.floorId) && isRecord(row.pointMm)
    && Number.isInteger(row.pointMm.x) && Number.isInteger(row.pointMm.y)
}

function isMapLink(row: unknown): row is MapLinkV2 {
  if (!isRecord(row) || !isRecord(row.source)) return false
  const source = row.source
  const validSource = source.kind === 'point' ? isMapLocation(source)
    : source.kind === 'door' && isId(source.mapId) && isId(source.floorId) && isId(source.openingId)
  return validSource && isId(row.id) && typeof row.name === 'string' && typeof row.bidirectional === 'boolean'
    && (row.visibility === 'public' || row.visibility === 'gm') && (row.target === null || isMapLocation(row.target))
}

export async function readHomeMapDirectory(): Promise<MapDirectoryV2 | { needsFullStorage: true }> {
  const empty: MapDirectoryV2 = { maps: [], containers: [], links: [] }
  const db = await openExistingDatabase('sceneweave-v2-projects')
  if (!db) return empty
  try {
    const stores = db.objectStoreNames
    // Dexie's v1 schema has only the projects store. Leave its migration to full storage.
    if (stores.length === 1 && stores.contains('projects')) return { needsFullStorage: true }
    const names = ['mapSummaries', 'containers', 'mapLinks']
    if (!names.every(name => stores.contains(name))) return empty
    const [maps, containers, links] = await readSummaryStores(db, names)
    return {
      maps: maps.filter(isMapSummary).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
      containers: containers.filter(isMapContainer),
      links: links.filter(isMapLink),
    }
  } catch {
    return empty
  } finally {
    db.close()
  }
}

export async function readHomeMiniatures(): Promise<HomeMiniatureSummary[]> {
  const db = await openExistingDatabase('sceneweave-miniature-parts')
  if (!db) return []
  try {
    if (!db.objectStoreNames.contains('miniatures')) return []
    const [rows] = await readSummaryStores(db, ['miniatures'])
    return rows.flatMap(row => {
      if (!isRecord(row) || !isId(row.id) || typeof row.name !== 'string') return []
      const summary: HomeMiniatureSummary = { id: row.id, name: row.name }
      if (typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt)) summary.updatedAt = row.updatedAt
      if (typeof row.thumbnailDataUrl === 'string' && row.thumbnailDataUrl.startsWith('data:image/')) {
        summary.thumbnailDataUrl = row.thumbnailDataUrl
      }
      return [summary]
    }).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id))
  } catch {
    return []
  } finally {
    db.close()
  }
}
