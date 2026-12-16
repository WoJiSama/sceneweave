import { Dexie } from 'dexie'
import { assertSafeJsonKeys, streetPatternAssets, streetPatternSchema, type StreetPatternV2, type WorldDocumentV2 } from '@sceneweave/core'
import { readBinary } from './archive-io.js'

export interface StreetPatternRecord {
  pattern: StreetPatternV2
  assets: WorldDocumentV2['assets']
}

function checkedRecord({ pattern, assets }: StreetPatternRecord): StreetPatternRecord {
  assertSafeJsonKeys({ pattern, assets })
  const clean = streetPatternSchema.parse(pattern)
  let total = 0
  const binaries = Object.fromEntries([...streetPatternAssets(clean)].map(id => {
    const asset = Object.hasOwn(assets, id) && assets[id]
    if (!asset || asset.id !== id || !asset.dataUrl) throw new Error('样板缺少内嵌素材。')
    const { dataUrl, mimeType, pixelWidth, pixelHeight } = asset
    total += readBinary({ dataUrl, mimeType, pixelWidth, pixelHeight }, total).byteLength
    return [id, { id, dataUrl, mimeType, pixelWidth, pixelHeight }]
  }))
  return { pattern: clean, assets: binaries }
}

/** A shelf is local to this browser. Placed streets keep their own copy in the world. */
export function createDistrictLibrary() {
  let db: Dexie | undefined
  const memory = new Map<string, StreetPatternRecord>()
  function table() {
    if (!globalThis.indexedDB) return
    if (!db) {
      db = new Dexie('sceneweave-v2-districts')
      db.version(1).stores({ streets: '&pattern.id' })
    }
    return db.table<StreetPatternRecord, string>('streets')
  }
  return {
    async list() {
      const items = await table()?.toArray() ?? [...memory.values()]
      return items.map(checkedRecord).sort((a, b) => a.pattern.name.localeCompare(b.pattern.name, 'zh-CN'))
    },
    async save(record: StreetPatternRecord) {
      const entry = checkedRecord(record)
      const shelf = table()
      if (shelf) await shelf.add(entry)
      else {
        if (memory.has(entry.pattern.id)) throw new Error('此样板已保存。')
        memory.set(entry.pattern.id, entry)
      }
      return checkedRecord(entry)
    },
    async remove(id: string) {
      const shelf = table()
      if (shelf) await shelf.delete(id)
      else memory.delete(id)
    },
  }
}
