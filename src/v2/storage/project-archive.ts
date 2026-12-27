import { strToU8, zipSync } from 'fflate'
import type { Zippable } from 'fflate'
import { parseWorldBlueprint, parseWorldBlueprintJson } from '@sceneweave/core'
import type { WorldDocumentV2 } from '@sceneweave/core'

import { assertArchiveSize, assetExtensions, decodeBase64, maxUncompressedBytes, unpackArchive, verifyBinaryBytes, type ArchivedAsset } from './archive-io.js'
import { readArchiveAssets } from './opening-archive.js'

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
  const { source: raw, doc } = parseWorldBlueprintJson(new TextDecoder('utf-8', { fatal: true }).decode(files.get(worldEntry)))
  for (const [id, url] of readArchiveAssets(files, raw)) doc.assets[id].dataUrl = url
  // The schema already owns and validated the whole document. The only
  // additions are canonical URLs constructed here from verified bytes.
  return doc
}
