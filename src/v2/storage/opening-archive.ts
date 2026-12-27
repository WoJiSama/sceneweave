import type { EmbeddedAssetV2 } from '@sceneweave/core'
import { assertArchiveSize, assetExtensions, encodeBase64, isAssetEntry, unpackArchive, verifyBinaryBytes } from './archive-io.js'

export interface OpeningArchive {
  text: string
  embedded: (metadata: unknown) => [string, string][]
}

type ArchiveSource = { assets?: Record<string, EmbeddedAssetV2 & { archiveEntry?: unknown }> }

/** Check the container here and each binary in the opening parser's
 * manifest callback. There is only one JSON parse of the entire world. */
export function readOpeningArchive(input: Uint8Array | Map<string, Uint8Array>): OpeningArchive {
  const files = input instanceof Uint8Array ? unpackArchive(input) : input
  const world = files.get('world.json')
  if (!world) throw new Error('Project archive is missing world.json')
  const owned = new Map<string, Uint8Array>()
  let total = 0
  for (const [name, bytes] of files) {
    total += bytes.length
    assertArchiveSize(total)
    if (name === 'world.json') continue
    if (!isAssetEntry(name)) throw new Error(`Unsafe project archive path: ${name}`)
    // Keep the delayed manifest callback independent of a caller's mutable
    // Map. A ZIP unpacked here already owns its binary arrays.
    owned.set(name, input instanceof Uint8Array ? bytes : new Uint8Array(bytes))
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(world)
  return { text, embedded: assets => readArchiveAssets(owned, { assets }) }
}

/** Both the synchronous importer and the workspace require the same
 * one-to-one mapping of metadata to verified, self-contained media. */
export function readArchiveAssets(files: Map<string, Uint8Array>, source: unknown): [string, string][] {
  files.delete('world.json')
  const raw = source as ArchiveSource
  const embedded: [string, string][] = []
  for (const [id, asset] of Object.entries(raw?.assets ?? {})) {
    const entry = asset?.archiveEntry
    if (asset?.dataUrl !== undefined) throw new Error(`Asset ${id} must use a binary archive entry`)
    if (entry === undefined) continue
    if (typeof entry !== 'string' || !isAssetEntry(entry) || typeof asset.mimeType !== 'string' ||
        !Object.hasOwn(assetExtensions, asset.mimeType) || !entry.endsWith(`.${assetExtensions[asset.mimeType]}`)) {
      throw new Error(`Invalid archive entry for asset ${id}`)
    }
    const data = files.get(entry)
    if (!data) throw new Error(`Missing or duplicate archive entry for asset ${id}`)
    verifyBinaryBytes(asset, data)
    embedded.push([id, `data:${asset.mimeType};base64,${encodeBase64(data)}`])
    files.delete(entry)
  }
  if (files.size) throw new Error('Project archive contains unreferenced asset entries')
  return embedded
}
