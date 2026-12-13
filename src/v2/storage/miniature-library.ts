import { Dexie, type Table } from 'dexie'
import { assertSafeJsonKeys, mapTokenAppearanceSchema, tokenBaseProfileSchema, tokenKitSchema, tokenSchema } from '@sceneweave/core'
import type { EmbeddedAssetV2, MapTokenAppearanceV2, TokenBaseProfile, TokenDesign, TokenKit } from '@sceneweave/core'
import { readBinary } from './archive-io.js'

type StoredKit = { id: string; kit: TokenKit }
export interface StoredMiniatureBase {
  id: string
  name: string
  profile: TokenBaseProfile
  texture?: EmbeddedAssetV2
}

export interface StoredMiniatureSummary {
  id: string
  name: string
  updatedAt?: number
  thumbnailDataUrl?: string
}

export interface StoredMiniature extends StoredMiniatureSummary {
  design: TokenDesign
  sourceAssets: Record<string, EmbeddedAssetV2>
  appearance: MapTokenAppearanceV2
  assets: EmbeddedAssetV2[]
}

type MiniaturePayload = Omit<StoredMiniature, 'name' | 'updatedAt' | 'thumbnailDataUrl'>

function parseMiniature(row: StoredMiniature): StoredMiniature {
  assertSafeJsonKeys(row)
  const name = row.name.trim()
  if (!name) throw new Error('请填写棋子名称。')
  const design = tokenSchema.parse(row.design)
  const appearance = mapTokenAppearanceSchema.parse(row.appearance)
  const sourceIds = new Set([design.playerSkin?.assetId, design.baseStyle?.textureAssetId])
  const sourceAssets = Object.fromEntries(Object.entries(row.sourceAssets).filter(([id]) => sourceIds.has(id)))
  if ((design.playerSkin && !Object.hasOwn(sourceAssets, design.playerSkin.assetId))
    || (design.base !== 'none' && design.baseStyle?.pattern === 'image' && !Object.hasOwn(sourceAssets, design.baseStyle.textureAssetId!))) {
    throw new Error('棋子缺少皮肤或底座图片。')
  }

  const declared = new Map(row.assets.map(asset => [asset.id, asset]))
  const assets = new Map<string, EmbeddedAssetV2>()
  for (const pose of appearance.poses) {
    if (!design.poses.some(source => source.id === pose.id)) throw new Error('棋子姿势与造型不一致。')
    const model = declared.get(pose.modelAssetId)
    const image = declared.get(pose.textureAssetId)
    if (model?.mimeType !== 'model/gltf-binary' || image?.mimeType !== 'image/png') throw new Error('棋子姿势缺少地图图像或模型。')
    assets.set(model.id, model)
    assets.set(image.id, image)
  }
  let totalBytes = 0
  for (const asset of [...Object.values(sourceAssets), ...assets.values()]) {
    if (!asset.dataUrl) throw new Error('棋子素材必须包含实际文件。')
    totalBytes += readBinary({ ...asset, dataUrl: asset.dataUrl }, totalBytes).length
  }
  return { id: row.id, name, design, sourceAssets, appearance, assets: [...assets.values()] }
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
  db.version(3).stores({ miniatures: '&id', miniaturePayloads: '&id' })
  const kits: Table<StoredKit, string> = db.table('kits')
  const bases: Table<StoredMiniatureBase, string> = db.table('bases')
  const miniatures: Table<StoredMiniatureSummary, string> = db.table('miniatures')
  const payloads: Table<MiniaturePayload, string> = db.table('miniaturePayloads')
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
    async listMiniatures() {
      return (await miniatures.toArray()).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id))
    },
    async getMiniature(id: string): Promise<StoredMiniature | undefined> {
      const row = await db.transaction('r', miniatures, payloads, async () => {
        const [summary, payload] = await Promise.all([miniatures.get(id), payloads.get(id)])
        return summary && payload ? { ...payload, ...summary } : undefined
      })
      if (!row) return
      const { updatedAt, thumbnailDataUrl } = row
      return { ...parseMiniature(row), ...(updatedAt !== undefined && { updatedAt }), ...(thumbnailDataUrl && { thumbnailDataUrl }) }
    },
    async addMiniature(input: Omit<MiniaturePayload, 'id'> & { name: string }): Promise<StoredMiniatureSummary> {
      const { name, ...payload } = parseMiniature({ ...input, id: crypto.randomUUID() })
      const { appearance, assets } = payload
      const pose = appearance.poses.find(pose => pose.id === appearance.poseId) ?? appearance.poses[0]
      const thumbnailDataUrl = assets.find(asset => asset.id === pose.textureAssetId)?.dataUrl
      const summary = { id: payload.id, name, updatedAt: Date.now(), ...(thumbnailDataUrl && { thumbnailDataUrl }) }
      await db.transaction('rw', miniatures, payloads, async () => {
        await miniatures.add(summary)
        await payloads.add(payload)
      })
      return summary
    },
    async renameMiniature(id: string, name: string): Promise<StoredMiniatureSummary | undefined> {
      name = name.trim()
      if (!name || name.length > 100) throw new Error('棋子名称须为 1 至 100 个字符。')
      return db.transaction('rw', miniatures, async () => {
        const previous = await miniatures.get(id)
        if (!previous) return
        const summary = { ...previous, name, updatedAt: Date.now() }
        await miniatures.put(summary)
        return summary
      })
    },
    async deleteMiniature(id: string): Promise<boolean> {
      return db.transaction('rw', miniatures, payloads, async () => {
        const existed = Boolean(await miniatures.get(id))
        await Promise.all([miniatures.delete(id), payloads.delete(id)])
        return existed
      })
    },
    close() { db.close() },
  }
}
