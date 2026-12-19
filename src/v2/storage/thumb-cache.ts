import { Dexie } from 'dexie'
import type { Table } from 'dexie'

export type ThumbView = 'card' | 'top'

export interface ThumbCacheEntry {
  key: string
  dataUrl: string
  width: number
  height: number
  updatedAt: number
}

export type ThumbCacheInput = Omit<ThumbCacheEntry, 'updatedAt'> & { updatedAt?: number }

export const THUMB_CACHE_DB_NAME = 'sceneweave-v2-thumb-cache'
export const DEFAULT_MAX_THUMB_ENTRIES = 500

const unavailableErrors = new Set([
  'MissingAPIError', 'SecurityError', 'NotAllowedError', 'NotSupportedError', 'InvalidStateError', 'UnknownError',
])

export function makeThumbCacheKey(source: string, version: string, file: string, view: ThumbView = 'card'): string {
  return `${encodeURIComponent(source)}|${encodeURIComponent(version)}|${encodeURIComponent(file)}|${view}`
}

function validateEntry(entry: ThumbCacheEntry): ThumbCacheEntry {
  if (typeof entry.key !== 'string' || entry.key.length === 0) {
    throw new Error('Thumbnail cache key must be a non-empty string')
  }
  if (typeof entry.dataUrl !== 'string' || !entry.dataUrl.startsWith('data:image/')) {
    throw new Error('Thumbnail cache dataUrl must be an image data URL')
  }
  if (!Number.isInteger(entry.width) || entry.width <= 0 || !Number.isInteger(entry.height) || entry.height <= 0) {
    throw new Error('Thumbnail cache dimensions must be positive integers')
  }
  if (!Number.isSafeInteger(entry.updatedAt) || entry.updatedAt < 0) {
    throw new Error('Thumbnail cache updatedAt must be a non-negative integer')
  }
  return {
    key: entry.key,
    dataUrl: entry.dataUrl,
    width: entry.width,
    height: entry.height,
    updatedAt: entry.updatedAt,
  }
}

class ThumbCacheDatabase extends Dexie {
  thumbs!: Table<ThumbCacheEntry, string>

  constructor(indexedDB: IDBFactory, IDBKeyRange: typeof globalThis.IDBKeyRange) {
    super(THUMB_CACHE_DB_NAME, { indexedDB, IDBKeyRange })
    this.version(1).stores({ thumbs: '&key, updatedAt' })
  }
}

async function openThumbDatabase(): Promise<ThumbCacheDatabase | undefined> {
  let db: ThumbCacheDatabase | undefined
  try {
    const { indexedDB, IDBKeyRange } = globalThis
    if (!indexedDB || !IDBKeyRange) return undefined
    db = new ThumbCacheDatabase(indexedDB, IDBKeyRange)
    await db.open()
    return db
  } catch (error) {
    db?.close()
    if (error && typeof error === 'object' && 'name' in error
      && typeof error.name === 'string' && unavailableErrors.has(error.name)) {
      return undefined
    }
    throw error
  }
}

export interface ThumbCache {
  getThumb(key: string): Promise<ThumbCacheEntry | undefined>
  putThumb(entry: ThumbCacheInput): Promise<ThumbCacheEntry>
  getManyThumbs(keys: readonly string[]): Promise<Map<string, ThumbCacheEntry>>
  pruneOlderThan(maxEntries?: number): Promise<number>
  clearThumbs(): Promise<void>
}

export function createThumbCache(): ThumbCache {
  const memory = new Map<string, ThumbCacheEntry>()
  let database: Promise<ThumbCacheDatabase | undefined> | undefined
  const getDatabase = () => database ??= openThumbDatabase().catch(error => {
    database = undefined
    throw error
  })

  async function getThumb(key: string): Promise<ThumbCacheEntry | undefined> {
    if (typeof key !== 'string' || key.length === 0) return undefined
    const db = await getDatabase()
    const row = db ? await db.thumbs.get(key) : memory.get(key)
    return row ? { ...row } : undefined
  }

  async function putThumb(input: ThumbCacheInput): Promise<ThumbCacheEntry> {
    const entry = validateEntry({
      key: input.key,
      dataUrl: input.dataUrl,
      width: input.width,
      height: input.height,
      updatedAt: input.updatedAt ?? Date.now(),
    })
    const db = await getDatabase()
    if (db) await db.thumbs.put(entry)
    else memory.set(entry.key, entry)
    return { ...entry }
  }

  async function getManyThumbs(keys: readonly string[]): Promise<Map<string, ThumbCacheEntry>> {
    const result = new Map<string, ThumbCacheEntry>()
    const uniqueKeys = [...new Set(keys.filter(key => typeof key === 'string' && key.length > 0))]
    if (!uniqueKeys.length) return result
    const db = await getDatabase()
    if (db) {
      const rows = await db.thumbs.bulkGet(uniqueKeys)
      for (const row of rows) {
        if (row) result.set(row.key, { ...row })
      }
      return result
    }
    for (const key of uniqueKeys) {
      const row = memory.get(key)
      if (row) result.set(key, { ...row })
    }
    return result
  }

  async function pruneOlderThan(maxEntries = DEFAULT_MAX_THUMB_ENTRIES): Promise<number> {
    const limit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : DEFAULT_MAX_THUMB_ENTRIES
    const db = await getDatabase()
    if (db) {
      return db.transaction('rw', db.thumbs, async () => {
        const count = await db.thumbs.count()
        if (count <= limit) return 0
        if (limit === 0) {
          await db.thumbs.clear()
          return count
        }
        const excess = count - limit
        const rows = await db.thumbs.orderBy('updatedAt').toArray()
        rows.sort((a, b) => a.updatedAt - b.updatedAt || a.key.localeCompare(b.key))
        const keysToDelete = rows.slice(0, excess).map(row => row.key)
        await db.thumbs.bulkDelete(keysToDelete)
        return keysToDelete.length
      })
    }
    if (memory.size <= limit) return 0
    if (limit === 0) {
      const removed = memory.size
      memory.clear()
      return removed
    }
    const rows = [...memory.values()].sort((a, b) => a.updatedAt - b.updatedAt || a.key.localeCompare(b.key))
    const excess = rows.length - limit
    for (let i = 0; i < excess; i++) memory.delete(rows[i].key)
    return excess
  }

  async function clearThumbs(): Promise<void> {
    const db = await getDatabase()
    if (db) await db.thumbs.clear()
    else memory.clear()
  }

  return { getThumb, putThumb, getManyThumbs, pruneOlderThan, clearThumbs }
}

let defaultThumbCache: ThumbCache | undefined

export function getThumbCache(): ThumbCache {
  return defaultThumbCache ??= createThumbCache()
}
