import { Dexie } from 'dexie'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createThumbCache, DEFAULT_MAX_THUMB_ENTRIES, getThumbCache, makeThumbCacheKey, THUMB_CACHE_DB_NAME,
  type ThumbCacheInput,
} from './thumb-cache.js'

const sampleDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function makeEntry(overrides: Partial<ThumbCacheInput> = {}): ThumbCacheInput {
  return {
    key: makeThumbCacheKey('fantasy-medieval', 'v1', 'models/props-barrel.glb'),
    dataUrl: sampleDataUrl,
    width: 128,
    height: 128,
    updatedAt: 1000,
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('makeThumbCacheKey', () => {
  it('builds deterministic unique keys per source, version, file, and view', () => {
    const card = makeThumbCacheKey('fantasy-medieval', 'v1', 'models/props-crate-wooden.glb')
    const top = makeThumbCacheKey('fantasy-medieval', 'v1', 'models/props-crate-wooden.glb', 'top')
    const v2 = makeThumbCacheKey('fantasy-medieval', 'v2', 'models/props-crate-wooden.glb', 'card')
    const delim = makeThumbCacheKey('a|b', 'v1', 'c|d.glb', 'card')
    const delimAlt = makeThumbCacheKey('a', 'b|v1', 'c|d.glb', 'card')
    expect(card).toBe(makeThumbCacheKey('fantasy-medieval', 'v1', 'models/props-crate-wooden.glb', 'card'))
    expect(card).not.toBe(top)
    expect(card).not.toBe(v2)
    expect(delim).not.toBe(delimAlt)
  })
})

describe.each(['IndexedDB', 'memory'] as const)('thumb cache in %s', backend => {
  function openCache() {
    vi.stubGlobal('indexedDB', backend === 'IndexedDB' ? new IDBFactory() : undefined)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    return createThumbCache()
  }

  it('stores, reads, overwrites, batches, and clears isolated thumbnail entries', async () => {
    const cache = openCache()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(500)
    const entryA = makeEntry({ key: makeThumbCacheKey('pack', 'v1', 'a.glb'), updatedAt: undefined })
    const entryB = makeEntry({ key: makeThumbCacheKey('pack', 'v1', 'b.glb', 'top'), width: 96, height: 96, updatedAt: 600 })

    expect(await cache.getThumb(entryA.key)).toBeUndefined()
    expect(await cache.getThumb('')).toBeUndefined()
    expect((await cache.getManyThumbs([])).size).toBe(0)

    const savedA = await cache.putThumb(entryA)
    expect(savedA).toStrictEqual({ ...entryA, updatedAt: 500 })
    savedA.width = 1
    expect(await cache.getThumb(entryA.key)).toStrictEqual({ ...entryA, updatedAt: 500 })

    await cache.putThumb(entryB)
    const batch = await cache.getManyThumbs([entryA.key, entryB.key, 'missing', entryA.key, ''])
    expect(batch.size).toBe(2)
    expect(batch.get(entryA.key)).toStrictEqual({ ...entryA, updatedAt: 500 })
    expect(batch.get(entryB.key)).toStrictEqual(entryB)

    clock.mockReturnValue(700)
    const updated = await cache.putThumb({ ...entryA, width: 256, updatedAt: undefined })
    expect(updated).toStrictEqual({ ...entryA, width: 256, updatedAt: 700 })
    expect(await cache.getThumb(entryA.key)).toStrictEqual(updated)

    await cache.clearThumbs()
    expect(await cache.getThumb(entryA.key)).toBeUndefined()
    expect(await cache.getThumb(entryB.key)).toBeUndefined()
  })

  it('prunes the oldest entries down to the requested cap with deterministic tie-breaking', async () => {
    const cache = openCache()
    await cache.putThumb(makeEntry({ key: 'k-3', updatedAt: 30 }))
    await cache.putThumb(makeEntry({ key: 'k-1b', updatedAt: 10 }))
    await cache.putThumb(makeEntry({ key: 'k-1a', updatedAt: 10 }))
    await cache.putThumb(makeEntry({ key: 'k-2', updatedAt: 20 }))
    await cache.putThumb(makeEntry({ key: 'k-4', updatedAt: 40 }))

    expect(await cache.pruneOlderThan(10)).toBe(0)
    expect(await cache.pruneOlderThan(3)).toBe(2)
    expect(await cache.getThumb('k-1a')).toBeUndefined()
    expect(await cache.getThumb('k-1b')).toBeUndefined()
    expect(await cache.getThumb('k-2')).toBeDefined()
    expect(await cache.getThumb('k-3')).toBeDefined()
    expect(await cache.getThumb('k-4')).toBeDefined()

    expect(await cache.pruneOlderThan(0)).toBe(3)
    expect(await cache.getThumb('k-4')).toBeUndefined()
  })

  it('rejects invalid thumbnail entries without writing them', async () => {
    const cache = openCache()
    const invalidCases: ThumbCacheInput[] = [
      makeEntry({ key: '' }),
      makeEntry({ dataUrl: 'blob:expired' }),
      makeEntry({ dataUrl: 'data:text/plain;base64,QQ==' }),
      makeEntry({ width: 0 }),
      makeEntry({ height: -1 }),
      makeEntry({ width: 12.5 }),
      makeEntry({ updatedAt: -5 }),
    ]
    for (const invalid of invalidCases) {
      await expect(cache.putThumb(invalid)).rejects.toThrow()
    }
    expect(await cache.getThumb(makeEntry().key)).toBeUndefined()
  })
})

describe('thumb cache IndexedDB specifics', () => {
  it('uses the expected database name and store schema and shares data across instances', async () => {
    const indexedDB = new IDBFactory()
    vi.stubGlobal('indexedDB', indexedDB)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)

    const first = createThumbCache()
    const entry = makeEntry()
    await first.putThumb(entry)

    const second = createThumbCache()
    expect(await second.getThumb(entry.key)).toStrictEqual(entry)

    const raw = new Dexie(THUMB_CACHE_DB_NAME, { indexedDB, IDBKeyRange })
    try {
      await raw.open()
      const table = raw.table('thumbs')
      expect(table.schema.primKey.name).toBe('key')
      expect(table.schema.indexes.map(index => index.name)).toEqual(['updatedAt'])
    } finally {
      raw.close()
    }
  })

  it('defaults pruneOlderThan cap to 500 entries', async () => {
    vi.stubGlobal('indexedDB', undefined)
    expect(DEFAULT_MAX_THUMB_ENTRIES).toBe(500)
    const cache = createThumbCache()
    for (let i = 0; i < 502; i++) {
      await cache.putThumb(makeEntry({ key: `item-${String(i).padStart(3, '0')}`, updatedAt: i }))
    }
    expect(await cache.pruneOlderThan()).toBe(2)
    expect(await cache.getThumb('item-000')).toBeUndefined()
    expect(await cache.getThumb('item-001')).toBeUndefined()
    expect(await cache.getThumb('item-002')).toBeDefined()
    expect(await cache.getThumb('item-501')).toBeDefined()
  })

  it('falls back to memory when IndexedDB is blocked by browser policy', async () => {
    const open = vi.fn(() => { throw new DOMException('Blocked', 'SecurityError') })
    vi.stubGlobal('indexedDB', { open })
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const cache = createThumbCache()
    const entry = makeEntry()
    await cache.putThumb(entry)
    expect(await cache.getThumb(entry.key)).toStrictEqual(entry)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('propagates unexpected open failures and retries on next call', async () => {
    const indexedDB = new IDBFactory()
    vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    vi.stubGlobal('indexedDB', indexedDB)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const cache = createThumbCache()
    await expect(cache.getThumb('k')).rejects.toMatchObject({ name: 'QuotaExceededError' })
    const entry = makeEntry()
    await cache.putThumb(entry)
    expect(await createThumbCache().getThumb(entry.key)).toStrictEqual(entry)
  })

  it('exposes a lazy singleton via getThumbCache()', () => {
    expect(getThumbCache()).toBe(getThumbCache())
  })
})
