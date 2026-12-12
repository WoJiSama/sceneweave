import { Dexie, type Table } from 'dexie'
import { tokenBaseProfileSchema, tokenKitSchema } from '@sceneweave/core'
import type { EmbeddedAssetV2, TokenBaseProfile, TokenKit } from '@sceneweave/core'

type StoredKit = { id: string; kit: TokenKit }
export interface StoredMiniatureBase {
  id: string
  name: string
  profile: TokenBaseProfile
  texture?: EmbeddedAssetV2
}

function parseBase(row: StoredMiniatureBase): StoredMiniatureBase {
  const profile = tokenBaseProfileSchema.parse(row.profile)
  const name = row.name.trim()
  if (!name || name.length > 80 || profile.style.textureAssetId !== row.texture?.id) throw new Error('底座样式数据无效。')
  return { ...row, name, profile }
}

export function createMiniatureLibrary() {
  const db = new Dexie('sceneweave-miniature-parts')
  db.version(1).stores({ kits: '&id' })
  db.version(2).stores({ bases: '&id' })
  const kits: Table<StoredKit, string> = db.table('kits')
  const bases: Table<StoredMiniatureBase, string> = db.table('bases')
  return {
    async list() {
      return (await kits.toArray()).map(row => ({ id: row.id, kit: tokenKitSchema.parse(row.kit) }))
    },
    async add(kit: TokenKit) {
      const row = { id: crypto.randomUUID(), kit: tokenKitSchema.parse(kit) }
      await kits.add(row)
      return row
    },
    async listBases() { return (await bases.toArray()).map(parseBase) },
    async addBase(base: Omit<StoredMiniatureBase, 'id'>) {
      const row = parseBase({ ...base, id: crypto.randomUUID() })
      await bases.add(row)
      return row
    },
    close() { db.close() },
  }
}
