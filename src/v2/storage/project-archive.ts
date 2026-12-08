import { strToU8, Unzip, UnzipInflate, unzipSync, zipSync } from 'fflate'
import type { UnzipFileInfo, Zippable } from 'fflate'
import { parseWorldBlueprint } from '../core/validate.js'
import type { EmbeddedAssetV2, WorldDocumentV2 } from '../core/world.js'

const maxUncompressedBytes = 128 * 1024 * 1024
const unzipChunkBytes = 16 * 1024
const worldEntry = 'world.json'
const assetExtensions = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'model/gltf-binary': 'glb',
} as const satisfies Record<EmbeddedAssetV2['mimeType'], string>
const forbiddenNames = new Set(['__proto__', 'constructor', 'prototype'])

type ArchivedAsset = Omit<EmbeddedAssetV2, 'dataUrl'> & { archiveEntry?: string }

function isAssetEntry(name: string): boolean {
  const match = /^assets\/([a-z0-9_-]+)\.(?:png|jpg|webp|glb)$/i.exec(name)
  return match !== null && match[0] === name && !forbiddenNames.has(match[1].toLowerCase())
}

function assertArchiveSize(byteLength: number): void {
  if (byteLength > maxUncompressedBytes) throw new Error('Project archive exceeds the 128 MB uncompressed limit')
}

function decodeBase64(input: string, remainingBytes: number): Uint8Array {
  const base64 = input.replace(/[\t\n\f\r ]/g, '')
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const firstPadding = base64.indexOf('=')
  if (firstPadding !== -1 && firstPadding !== base64.length - padding) throw new Error('Invalid embedded asset base64')
  const size = Math.floor(base64.length * 3 / 4) - padding
  assertArchiveSize(maxUncompressedBytes - remainingBytes + size)
  const bytes = new Uint8Array(size)
  const chunkLength = 16 * 1024
  let written = 0
  for (let offset = 0; offset < base64.length; offset += chunkLength) {
    const binary = atob(base64.slice(offset, offset + chunkLength))
    for (let i = 0; i < binary.length; i++) bytes[written++] = binary.charCodeAt(i)
  }
  if (written !== size) throw new Error('Invalid embedded asset base64')
  return bytes
}

function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  const chunkLength = 12 * 1024 // A multiple of three so only the last chunk needs padding.
  for (let offset = 0; offset < bytes.length; offset += chunkLength) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkLength))))
  }
  return chunks.join('')
}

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

function unpackArchive(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length < 22) throw new Error('Invalid project ZIP archive')
  const expected = new Map<string, UnzipFileInfo>()
  let declaredBytes = 0
  // Check every central-directory name and size before starting decompression.
  unzipSync(bytes, { filter: entry => {
    if (entry.name !== worldEntry && !isAssetEntry(entry.name)) throw new Error(`Unsafe project archive path: ${entry.name}`)
    if (expected.has(entry.name)) throw new Error(`Duplicate project archive entry: ${entry.name}`)
    if (entry.compression !== 0 && entry.compression !== 8) throw new Error('Unsupported project archive compression')
    if (!Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0) throw new Error('Invalid project archive entry size')
    declaredBytes += entry.originalSize
    assertArchiveSize(declaredBytes)
    expected.set(entry.name, entry)
    return false
  } })
  if (!expected.has(worldEntry)) throw new Error('Project archive is missing world.json')

  const files = new Map<string, Uint8Array>()
  const unzip = new Unzip(file => {
    const entry = expected.get(file.name)
    if (!entry || file.compression !== entry.compression
      || (file.size !== undefined && file.size !== entry.size)
      || (file.originalSize !== undefined && file.originalSize !== entry.originalSize)) {
      throw new Error(`Invalid project archive entry: ${file.name}`)
    }
    expected.delete(file.name)
    const contents = new Uint8Array(entry.originalSize)
    let written = 0
    file.ondata = (error, chunk, final) => {
      if (error) throw error
      if (written + chunk.length > contents.length) throw new Error(`Project archive entry exceeds its declared size: ${file.name}`)
      contents.set(chunk, written)
      written += chunk.length
      if (!final) return
      if (written !== contents.length) throw new Error(`Truncated project archive entry: ${file.name}`)
      files.set(file.name, contents)
    }
    file.start()
  })
  unzip.register(UnzipInflate)
  const entryCount = expected.size
  // Small compressed chunks bound the temporary output even when an entry understates its size.
  for (let offset = 0; offset < bytes.length; offset += unzipChunkBytes) {
    const end = Math.min(offset + unzipChunkBytes, bytes.length)
    unzip.push(bytes.subarray(offset, end), end === bytes.length)
  }
  if (files.size !== entryCount) throw new Error('Project archive contains incomplete entries')
  return files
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
    asset.dataUrl = `data:${asset.mimeType};base64,${encodeBase64(assetBytes)}`
    files.delete(entry)
  }
  if (files.size) throw new Error('Project archive contains unreferenced asset entries')
  return parseWorldBlueprint(doc)
}
