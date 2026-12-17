import { Unzip, UnzipInflate, unzipSync, type UnzipFileInfo } from 'fflate'
import { ARCHIVE_LIMITS, assertSafeJsonKeys, inspectImageBytes, sha256Bytes, type EmbeddedAssetV2 } from '@sceneweave/core'

type PersonalAssetBinaryV2 = Omit<EmbeddedAssetV2, 'id'> & { dataUrl: string }
const maxBinaryBytes = ARCHIVE_LIMITS.imageBytes
export const maxUncompressedBytes = 128 * 1024 * 1024
const unzipChunkBytes = 16 * 1024
export const assetExtensions = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'model/gltf-binary': 'glb',
} as const satisfies Record<EmbeddedAssetV2['mimeType'], string>
const forbiddenNames = new Set(['__proto__', 'constructor', 'prototype'])

export type ArchivedAsset = Omit<EmbeddedAssetV2, 'dataUrl'> & { archiveEntry?: string }

export function isAssetEntry(name: string): boolean {
  const match = /^assets\/([a-z0-9_-]+)\.(?:png|jpg|webp|glb)$/i.exec(name)
  return match !== null && match[0] === name && !forbiddenNames.has(match[1].toLowerCase())
}

export function assertArchiveSize(byteLength: number): void {
  if (byteLength > maxUncompressedBytes) throw new Error('Project archive exceeds the 128 MB uncompressed limit')
}

export function decodeBase64(input: string, remainingBytes: number): Uint8Array {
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

export function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  const chunkLength = 12 * 1024 // A multiple of three so only the last chunk needs padding.
  for (let offset = 0; offset < bytes.length; offset += chunkLength) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkLength))))
  }
  return chunks.join('')
}


export function unpackArchive(bytes: Uint8Array, worldEntry = 'world.json'): Map<string, Uint8Array> {
  if (bytes.length > ARCHIVE_LIMITS.compressedBytes || bytes.length < 22) throw new Error('Invalid project ZIP archive')
  const expected = new Map<string, UnzipFileInfo>()
  let declaredBytes = 0
  // Check every central-directory name and size before starting decompression.
  unzipSync(bytes, { filter: entry => {
    if (entry.name !== worldEntry && !isAssetEntry(entry.name)) throw new Error(`Unsafe project archive path: ${entry.name}`)
    if (expected.size >= 65534) throw new Error('Too many archive entries')
    if (expected.has(entry.name)) throw new Error(`Duplicate project archive entry: ${entry.name}`)
    if (entry.compression !== 0 && entry.compression !== 8) throw new Error('Unsupported project archive compression')
    if (!Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0) throw new Error('Invalid project archive entry size')
    declaredBytes += entry.originalSize
    assertArchiveSize(declaredBytes)
    expected.set(entry.name, entry)
    return false
  } })
  if (!expected.has(worldEntry)) throw new Error(`Project archive is missing ${worldEntry}`)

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


/** Validate the self-contained GLB container without instantiating Three.js on project load. */
export function verifyEmbeddedGlb(bytes: Uint8Array): void {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 20 || bytes.length > maxBinaryBytes || header.getUint32(0, true) !== 0x46546c67
    || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.length) {
    throw new Error('Invalid GLB 2.0 header or length')
  }
  const jsonSize = header.getUint32(12, true)
  const jsonEnd = jsonSize + 20
  if (!jsonSize || jsonSize % 4 || jsonEnd > bytes.length || header.getUint32(16, true) !== 0x4e4f534a) {
    throw new Error('GLB 缺少有效的 JSON 数据块。')
  }
  const model = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, jsonEnd)))
  assertSafeJsonKeys(model)
  if (model?.asset?.version !== '2.0' || !Array.isArray(model.buffers ?? []) || !Array.isArray(model.images ?? [])
    || [...model.buffers ?? [], ...model.images ?? []].some(entry => !entry || typeof entry !== 'object'
      || (entry.uri !== undefined && (typeof entry.uri !== 'string' || !entry.uri.startsWith('data:'))))) {
    throw new Error('请选择内嵌网格和贴图的 GLB 2.0 模型。')
  }
  let binSize = 0
  for (let offset = jsonEnd; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new Error('GLB 数据块不完整。')
    const length = header.getUint32(offset, true)
    const type = header.getUint32(offset + 4, true)
    if (length % 4 || offset + 8 + length > bytes.length || type === 0x4e4f534a) throw new Error('GLB 数据块无效。')
    if (type === 0x004e4942) {
      if (offset !== jsonEnd) throw new Error('GLB 的 BIN 数据块位置无效。')
      binSize = length
    }
    offset += 8 + length
  }
  for (const [index, buffer] of (model.buffers ?? []).entries()) {
    if (!Number.isSafeInteger(buffer.byteLength) || buffer.byteLength <= 0 || buffer.byteLength > maxBinaryBytes
      || (!buffer.uri && (index !== 0 || buffer.byteLength > binSize || binSize - buffer.byteLength > 3))) {
      throw new Error('GLB 的内嵌网格数据不完整。')
    }
  }
}

export function verifyBinaryBytes(asset: Omit<PersonalAssetBinaryV2, 'dataUrl'>, bytes: Uint8Array): void {
  if (!bytes.length || bytes.length > maxBinaryBytes) throw new Error('Asset library media is empty or exceeds 20 MiB')
  if (asset.mimeType === 'model/gltf-binary') return verifyEmbeddedGlb(bytes)
  const image = inspectImageBytes(bytes, false)
  if (image.mimeType !== asset.mimeType) throw new Error('Image bytes do not match their declared MIME type')
  if ((asset.pixelWidth !== undefined && asset.pixelWidth !== image.width)
    || (asset.pixelHeight !== undefined && asset.pixelHeight !== image.height)) {
    throw new Error('Image dimensions do not match its bytes')
  }
}

export function readBinary(asset: PersonalAssetBinaryV2, archivedBytes = 0): Uint8Array {
  const prefix = `data:${asset.mimeType};base64,`
  if (!asset.dataUrl.startsWith(prefix)) throw new Error('Expected an embedded base64 data URL matching the asset MIME type')
  const base64 = asset.dataUrl.slice(prefix.length)
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const size = base64.length / 4 * 3 - padding
  if (!base64.length || base64.length % 4) throw new Error('Invalid embedded asset base64')
  if (size > maxBinaryBytes) throw new Error('Asset library media exceeds 20 MiB')
  if (archivedBytes + size > maxUncompressedBytes) throw new Error('Asset library archive exceeds the 128 MiB uncompressed limit')
  if (/[^A-Za-z0-9+/]/.test(base64.slice(0, base64.length - padding))) throw new Error('Invalid embedded asset base64')
  const bytes = new Uint8Array(size)
  const chunkLength = 16 * 1024 // Decode complete base64 quartets without a second full-size binary string.
  let written = 0
  for (let offset = 0; offset < base64.length; offset += chunkLength) {
    const chunk = atob(base64.slice(offset, offset + chunkLength))
    for (let i = 0; i < chunk.length; i++) bytes[written++] = chunk.charCodeAt(i)
  }
  verifyBinaryBytes(asset, bytes)
  return bytes
}

export async function assetDataId(dataUrl: string): Promise<string> {
  const bytes = new TextEncoder().encode(dataUrl)
  const subtle = globalThis.crypto?.subtle
  return subtle
    ? Array.from(new Uint8Array(await subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
    : sha256Bytes(bytes)
}

export function dataUrlFromBytes(mimeType: PersonalAssetBinaryV2['mimeType'], bytes: Uint8Array): string {
  const chunks = [`data:${mimeType};base64,`]
  const chunkLength = 12 * 1024 // Only the last chunk can need padding.
  for (let offset = 0; offset < bytes.length; offset += chunkLength) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkLength))))
  }
  return chunks.join('')
}
