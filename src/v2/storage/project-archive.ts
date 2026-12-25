import { strToU8, zipSync } from 'fflate'
import type { Zippable } from 'fflate'
import { parseWorldBlueprint } from '@sceneweave/core'
import type { WorldDocumentV2 } from '@sceneweave/core'

import { assertArchiveSize, assetExtensions, decodeBase64, encodeBase64, isAssetEntry, maxUncompressedBytes, unpackArchive, verifyBinaryBytes, type ArchivedAsset } from './archive-io.js'

const worldEntry = 'world.json'

export function exportProjectArchiveV2(doc: WorldDocumentV2): Uint8Array {
  const world = parseWorldBlueprint(doc)
  const entries: Zippable = {}
  let assetBytes = 0
  const assets = Object.fromEntries(Object.entries(world.assets).map(([id, { dataUrl, ...asset }], index) => {
    const metadata: ArchivedAsset = asset
    if (dataUrl !== undefined) {
      if (dataUrl.startsWith('blob:')) throw new Error(`Embed the bytes for asset ${id} before exporting the project`)
      const prefix = `data:${asset.mimeType};base64,`
      const bytes = decodeBase64(dataUrl.slice(prefix.length), maxUncompressedBytes - assetBytes)
      verifyBinaryBytes(asset, bytes)
      assetBytes += bytes.length
      const safeId = id.replace(/[^a-z0-9_-]/gi, '_').slice(0, 80)
      const entry = `assets/${index}-${safeId}.${assetExtensions[asset.mimeType]}`
      entries[entry] = [bytes, { level: 0 }]
      metadata.archiveEntry = entry
    }
    return [id, metadata]
  }))
  const jsonBytes = strToU8(JSON.stringify({ ...world, assets }))
  assertArchiveSize(assetBytes + jsonBytes.length)
  entries[worldEntry] = jsonBytes
  return zipSync(entries, { level: 3 })
}

export function importProjectArchiveV2(bytes: Uint8Array): WorldDocumentV2 {
  const files = unpackArchive(bytes)
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get(worldEntry)))
  const doc = parseWorldBlueprint(raw)
  const archiveAssets = (raw as { assets: Record<string, { archiveEntry?: unknown }> }).assets
  files.delete(worldEntry)
  for (const [id, asset] of Object.entries(doc.assets)) {
    const entry = archiveAssets[id].archiveEntry
    if (asset.dataUrl !== undefined) throw new Error(`Asset ${id} must use a binary archive entry`)
    if (entry === undefined) continue
    if (typeof entry !== 'string' || !isAssetEntry(entry) || !entry.endsWith(`.${assetExtensions[asset.mimeType]}`)) {
      throw new Error(`Invalid archive entry for asset ${id}`)
    }
    const assetBytes = files.get(entry)
    if (!assetBytes) throw new Error(`Missing or duplicate archive entry for asset ${id}`)
    verifyBinaryBytes(asset, assetBytes)
    asset.dataUrl = `data:${asset.mimeType};base64,${encodeBase64(assetBytes)}`
    files.delete(entry)
  }
  if (files.size) throw new Error('Project archive contains unreferenced asset entries')
  // The schema already owns and validated the whole document. The only
  // additions are canonical URLs constructed here from verified bytes.
  return doc
}
