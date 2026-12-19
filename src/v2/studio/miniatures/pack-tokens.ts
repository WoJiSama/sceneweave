import {
  ARCHIVE_LIMITS, inspectImageBytes, packAssetManifestSchema, packIdPattern, sha256Bytes,
  type MapTokenPlacementV2, type PackTokenEntry, type TokenFootprintV2,
} from '@sceneweave/core'
import { verifyEmbeddedGlb } from '@sceneweave/storage'
import { readDataUrl } from '../underlay-import.js'

declare const __SCENEWEAVE_ASSET_PACKS__: readonly string[] | undefined
const installedPacks = typeof __SCENEWEAVE_ASSET_PACKS__ === 'undefined' ? [] : __SCENEWEAVE_ASSET_PACKS__

export interface InstalledPackToken extends PackTokenEntry {
  key: string
  modelUrl: string
  thumbnailUrl: string
}

/** In 2D, only request installed manifests and the selected thumbnail. The model is needed at placement. */
export async function listInstalledPackTokens(packIds = installedPacks, signal?: AbortSignal): Promise<InstalledPackToken[]> {
  const ids = [...new Set(packIds.filter(id => packIdPattern.test(id)))].sort()
  const groups = await Promise.all(ids.map(async packId => {
    const root = `${import.meta.env.BASE_URL}assets/packs/${packId}/`
    try {
      const response = await fetch(root + 'manifest.json', { signal })
      if (!response.ok) return []
      const parsed = packAssetManifestSchema.safeParse(await response.json())
      if (!parsed.success || parsed.data.packId !== packId || parsed.data.license !== 'CC0-1.0') return []
      return (parsed.data.tokens ?? []).flatMap(entry => entry.license === 'CC0-1.0' && entry.thumbnail ? [{
        ...entry, key: `${packId}/${entry.id}`, modelUrl: root + entry.file, thumbnailUrl: root + entry.thumbnail,
      }] : [])
    } catch {
      // An offline optional pack must not prevent using the personal library or another pack.
      return []
    }
  }))
  return groups.flat()
}

async function readPackAsset(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  if (Number(response.headers.get('content-length')) > ARCHIVE_LIMITS.imageBytes) {
    throw new Error('单项棋子素材不能超过 20 MiB。')
  }
  return new Uint8Array(await response.arrayBuffer())
}

export async function preparePackToken(
  token: InstalledPackToken, footprint: TokenFootprintV2, signal?: AbortSignal,
): Promise<MapTokenPlacementV2> {
  const [model, image] = await Promise.all([
    readPackAsset(token.modelUrl, signal), readPackAsset(token.thumbnailUrl, signal),
  ])
  verifyEmbeddedGlb(model)
  const { mimeType, width, height } = inspectImageBytes(image)
  if (mimeType !== 'image/png') throw new Error('棋子俯视图须为透明 PNG。')
  const modelAssetId = `miniature-model-${sha256Bytes(model)}`
  const textureAssetId = `miniature-image-${sha256Bytes(image)}`
  const [modelUrl, textureUrl] = await Promise.all([
    readDataUrl(new Blob([model], { type: 'model/gltf-binary' })), readDataUrl(new Blob([image], { type: mimeType })),
  ])
  return {
    name: token.name, footprint,
    assets: [
      { id: modelAssetId, mimeType: 'model/gltf-binary', dataUrl: modelUrl },
      { id: textureAssetId, mimeType, dataUrl: textureUrl, pixelWidth: width, pixelHeight: height },
    ],
    appearance: {
      poseId: 'standing',
      poses: [{ id: 'standing', name: '站立', modelAssetId, textureAssetId, sizeMm: token.sizeMm }],
      ...(token.baseFootprintMm && { baseFootprintMm: token.baseFootprintMm }),
    },
  }
}
