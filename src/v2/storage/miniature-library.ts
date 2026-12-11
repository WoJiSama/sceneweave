import { Dexie, type Table } from 'dexie'
import { tokenKitSchema, type TokenKit } from '@sceneweave/core'

type StoredKit = { id: string; kit: TokenKit }
export function createMiniatureLibrary() {
  const db = new Dexie('sceneweave-miniature-parts')
  db.version(1).stores({ kits: '&id' })
  const kits: Table<StoredKit, string> = db.table('kits')
  return {
    async list() {
      return (await kits.toArray()).map(row => ({ id: row.id, kit: tokenKitSchema.parse(row.kit) }))
    },
    async add(kit: TokenKit) {
      const row = { id: crypto.randomUUID(), kit: tokenKitSchema.parse(kit) }
      await kits.add(row)
      return row
    },
    close() { db.close() },
  }
}
