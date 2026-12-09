import { Dexie } from 'dexie'
import type { Table } from 'dexie'
import { strToU8, Unzip, UnzipInflate, unzipSync, zipSync } from 'fflate'
import type { UnzipFileInfo, Zippable } from 'fflate'
import { z } from 'zod'
import { inspectImageBytes } from '../core/image-inspect.js'
import { assertSafeJsonKeys, propSchema } from '../core/validate.js'
import type { EmbeddedAssetV2, Id, PointMm, PropCategory, PropV2, PropVolumeKind } from '../core/world.js'

export interface PersonalAssetBinaryV2 {
  mimeType: EmbeddedAssetV2['mimeType']
  /** Embedded base64 bytes, suitable for persistence across browser sessions. */
  dataUrl: string
  pixelWidth?: number
  pixelHeight?: number
}

export interface PersonalAssetItemV2 {
  id: string
  name: string
  category: PropCategory
  layer: PropV2['layer']
  volumeKind?: PropVolumeKind
  sizeMm: PropV2['sizeMm']
  tags: string[]
  /** Embedded GLB model, when present. */
  modelAsset?: PersonalAssetBinaryV2
  /** Imported image or baked top-down thumbnail of the model. */
  textureAsset?: PersonalAssetBinaryV2
  createdAt: number
  updatedAt: number
}

type SaveAssetInput = Omit<PersonalAssetItemV2, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: number }
type ArchivedBinary = Omit<PersonalAssetBinaryV2, 'dataUrl'> & { archiveEntry: string }

const libraryEntry = 'library.json'
const maxArchiveBytes = 128 * 1024 * 1024
const maxBinaryBytes = 20 * 1024 * 1024
const unzipChunkBytes = 16 * 1024
const extensions = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'model/gltf-binary': 'glb',
} as const satisfies Record<PersonalAssetBinaryV2['mimeType'], string>
const forbiddenNames = new Set(['__proto__', 'constructor', 'prototype'])

function isAssetEntry(name: string): boolean {
  const match = /^assets\/([a-z0-9_-]+)\.(?:png|jpg|webp|glb)$/i.exec(name)
  return match !== null && match[0] === name && !forbiddenNames.has(match[1].toLowerCase())
}

const pixelDimension = z.number().int().positive().optional()
const dimensions = { pixelWidth: pixelDimension, pixelHeight: pixelDimension }
const modelSchema = z.strictObject({ mimeType: z.literal('model/gltf-binary'), ...dimensions })
const textureSchema = z.strictObject({ mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']), ...dimensions })
const nameSchema = z.string().min(1)
const timestamp = z.number().int().nonnegative()
const itemFields = {
  id: propSchema.shape.id, name: nameSchema, category: propSchema.shape.category, layer: propSchema.shape.layer,
  volumeKind: propSchema.shape.volumeKind, sizeMm: propSchema.shape.sizeMm.strict(), tags: z.array(z.string()),
  createdAt: timestamp, updatedAt: timestamp,
}
const hasMedia = (item: { modelAsset?: unknown; textureAsset?: unknown }) => !!(item.modelAsset || item.textureAsset)
const mediaRequired = 'A personal asset must contain a model or a texture'
const embedded = { dataUrl: z.string() }
const archived = { archiveEntry: z.string().refine(isAssetEntry, 'Unsafe asset library archive entry') }
const itemSchema = z.strictObject({
  ...itemFields,
  modelAsset: modelSchema.extend(embedded).optional(),
  textureAsset: textureSchema.extend(embedded).optional(),
}).refine(hasMedia, mediaRequired)
const itemsSchema = z.array(itemSchema)
const manifestSchema = z.strictObject({
  format: z.literal('sceneweave-asset-library'), schemaVersion: z.literal(2),
  items: z.array(z.strictObject({
    ...itemFields,
    modelAsset: modelSchema.extend(archived).optional(),
    textureAsset: textureSchema.extend(archived).optional(),
  }).refine(hasMedia, mediaRequired)),
})

function assertArchiveSize(size: number): void {
  if (size > maxArchiveBytes) throw new Error('Asset library archive exceeds the 128 MiB uncompressed limit')
}

function verifyBinaryBytes(asset: Omit<PersonalAssetBinaryV2, 'dataUrl'>, bytes: Uint8Array): void {
  if (!bytes.length || bytes.length > maxBinaryBytes) throw new Error('Asset library media is empty or exceeds 20 MiB')
  if (asset.mimeType === 'model/gltf-binary') {
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes.length < 12 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2
      || header.getUint32(8, true) !== bytes.length) {
      throw new Error('Invalid GLB 2.0 header or length')
    }
    return
  }
  const image = inspectImageBytes(bytes, false)
  if (image.mimeType !== asset.mimeType) throw new Error('Image bytes do not match their declared MIME type')
  if ((asset.pixelWidth !== undefined && asset.pixelWidth !== image.width)
    || (asset.pixelHeight !== undefined && asset.pixelHeight !== image.height)) {
    throw new Error('Image dimensions do not match its bytes')
  }
}

function readBinary(asset: PersonalAssetBinaryV2, archivedBytes = 0): Uint8Array {
  const prefix = `data:${asset.mimeType};base64,`
  if (!asset.dataUrl.startsWith(prefix)) throw new Error('Expected an embedded base64 data URL matching the asset MIME type')
  const base64 = asset.dataUrl.slice(prefix.length)
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const size = base64.length / 4 * 3 - padding
  if (!base64.length || base64.length % 4) throw new Error('Invalid embedded asset base64')
  if (size > maxBinaryBytes) throw new Error('Asset library media exceeds 20 MiB')
  assertArchiveSize(archivedBytes + size)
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

function dataUrlFromBytes(mimeType: PersonalAssetBinaryV2['mimeType'], bytes: Uint8Array): string {
  const chunks = [`data:${mimeType};base64,`]
  const chunkLength = 12 * 1024 // Only the last chunk can need padding.
  for (let offset = 0; offset < bytes.length; offset += chunkLength) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkLength))))
  }
  return chunks.join('')
}

function verifyItemMedia(item: PersonalAssetItemV2): PersonalAssetItemV2 {
  if (item.modelAsset) readBinary(item.modelAsset)
  if (item.textureAsset) readBinary(item.textureAsset)
  return item
}

function parseItem(value: unknown): PersonalAssetItemV2 {
  assertSafeJsonKeys(value)
  return verifyItemMedia(itemSchema.parse(value))
}

class AssetLibraryDatabase extends Dexie {
  assets!: Table<PersonalAssetItemV2, string>

  constructor(indexedDB: IDBFactory, IDBKeyRange: typeof globalThis.IDBKeyRange) {
    super('sceneweave-v2-asset-library', { indexedDB, IDBKeyRange })
    this.version(1).stores({ assets: '&id, name, category, updatedAt' })
  }
}

const unavailableErrors = new Set([
  'MissingAPIError', 'SecurityError', 'NotAllowedError', 'NotSupportedError', 'InvalidStateError', 'UnknownError',
])

async function openAssetDatabase(): Promise<AssetLibraryDatabase | undefined> {
  let db: AssetLibraryDatabase | undefined
  try {
    const { indexedDB, IDBKeyRange } = globalThis
    if (!indexedDB || !IDBKeyRange) return undefined
    db = new AssetLibraryDatabase(indexedDB, IDBKeyRange)
    await db.open()
    return db
  } catch (error) {
    db?.close()
    if (error && typeof error === 'object' && 'name' in error
      && typeof error.name === 'string' && unavailableErrors.has(error.name)) return undefined
    throw error
  }
}

function newAssetId(): string {
  return globalThis.crypto.randomUUID?.() ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
}

export function createAssetLibraryStorage() {
  const memory = new Map<string, PersonalAssetItemV2>()
  let database: Promise<AssetLibraryDatabase | undefined> | undefined
  const getDatabase = () => database ??= openAssetDatabase().catch(error => {
    database = undefined
    throw error
  })

  async function listAssets(): Promise<PersonalAssetItemV2[]> {
    const db = await getDatabase()
    const rows = db ? await db.assets.toArray() : [...memory.values()]
    return rows.map(parseItem).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  }

  async function getAsset(id: string): Promise<PersonalAssetItemV2 | undefined> {
    const db = await getDatabase()
    const row = db ? await db.assets.get(id) : memory.get(id)
    return row === undefined ? undefined : parseItem(row)
  }

  async function editAsset<T extends PersonalAssetItemV2 | undefined>(
    id: string, change: (existing: PersonalAssetItemV2 | undefined) => T,
  ): Promise<T> {
    const db = await getDatabase()
    if (db) return db.transaction('rw', db.assets, async () => {
      const row = await db.assets.get(id)
      const item = change(row === undefined ? undefined : parseItem(row))
      if (item) await db.assets.put(item)
      return item
    })
    const item = change(memory.get(id))
    if (item) memory.set(id, itemSchema.parse(item))
    return item
  }

  async function saveAsset(input: SaveAssetInput): Promise<PersonalAssetItemV2> {
    assertSafeJsonKeys(input)
    const now = Date.now()
    const { id = newAssetId(), createdAt = now } = input
    const item = verifyItemMedia(itemSchema.parse({ ...input, id, createdAt, updatedAt: now }))
    return editAsset(id, existing => ({ ...item, createdAt: existing?.createdAt ?? item.createdAt }))
  }

  async function renameAsset(id: string, name: string): Promise<PersonalAssetItemV2 | undefined> {
    const newName = nameSchema.parse(name)
    return editAsset(id, item => item && { ...item, name: newName, updatedAt: Date.now() })
  }

  async function deleteAsset(id: string): Promise<void> {
    const db = await getDatabase()
    if (db) await db.assets.delete(id)
    else memory.delete(id)
  }

  /** Restore original timestamps. Within a batch, the last record for an ID wins. */
  async function importMany(items: readonly PersonalAssetItemV2[]): Promise<PersonalAssetItemV2[]> {
    assertSafeJsonKeys(items)
    const byId = new Map<string, PersonalAssetItemV2>()
    for (const item of itemsSchema.parse(items)) byId.set(item.id, verifyItemMedia(item))
    const rows = [...byId.values()]
    const db = await getDatabase()
    if (db) await db.transaction('rw', db.assets, () => db.assets.bulkPut(rows))
    else for (const row of rows) memory.set(row.id, itemSchema.parse(row))
    return rows
  }

  return { listAssets, getAsset, saveAsset, renameAsset, deleteAsset, importMany }
}

export function exportAssetLibraryZip(items: readonly PersonalAssetItemV2[]): Uint8Array {
  assertSafeJsonKeys(items)
  const entries: Zippable = {}
  let mediaBytes = 0
  function archiveBinary(binary: PersonalAssetBinaryV2, stem: string): ArchivedBinary {
    const bytes = readBinary(binary, mediaBytes)
    mediaBytes += bytes.length
    const { dataUrl: _dataUrl, ...metadata } = binary
    const archiveEntry = `${stem}.${extensions[binary.mimeType]}`
    entries[archiveEntry] = [bytes, { level: 0 }]
    return { ...metadata, archiveEntry }
  }
  const records = itemsSchema.parse(items).map(({ modelAsset, textureAsset, ...item }, index) => {
    const safeId = item.id.replace(/[^a-z0-9_-]/gi, '_').slice(0, 80)
    const stem = `assets/${index}-${safeId}`
    return {
      ...item,
      modelAsset: modelAsset && archiveBinary(modelAsset, stem),
      textureAsset: textureAsset && archiveBinary(textureAsset, stem),
    }
  })
  const manifest = strToU8(JSON.stringify({ format: 'sceneweave-asset-library', schemaVersion: 2, items: records }))
  assertArchiveSize(mediaBytes + manifest.length)
  entries[libraryEntry] = manifest
  return zipSync(entries, { level: 3 })
}

function unpackLibrary(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length < 22) throw new Error('Invalid asset library ZIP archive')
  const expected = new Map<string, UnzipFileInfo>()
  let declaredBytes = 0
  // Returning false for every entry inspects the complete central directory without inflating anything.
  unzipSync(bytes, { filter: entry => {
    if (entry.name !== libraryEntry && !isAssetEntry(entry.name)) throw new Error(`Unsafe asset library archive path: ${entry.name}`)
    if (expected.has(entry.name)) throw new Error(`Duplicate asset library archive entry: ${entry.name}`)
    if (entry.compression !== 0 && entry.compression !== 8) throw new Error('Unsupported asset library archive compression')
    if (!Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0) throw new Error('Invalid asset library archive entry size')
    declaredBytes += entry.originalSize
    assertArchiveSize(declaredBytes)
    if (entry.name !== libraryEntry && entry.originalSize > maxBinaryBytes) throw new Error('Asset library media exceeds 20 MiB')
    expected.set(entry.name, entry)
    return false
  } })
  if (!expected.has(libraryEntry)) throw new Error('Asset library archive is missing library.json')

  const files = new Map<string, Uint8Array>()
  const unzip = new Unzip(file => {
    const entry = expected.get(file.name)
    if (!entry || file.compression !== entry.compression || (file.size !== undefined && file.size !== entry.size)
      || (file.originalSize !== undefined && file.originalSize !== entry.originalSize)) {
      throw new Error(`Invalid asset library archive entry: ${file.name}`)
    }
    expected.delete(file.name)
    const contents = new Uint8Array(entry.originalSize)
    let written = 0
    file.ondata = (error, chunk, final) => {
      if (error) throw error
      if (written + chunk.length > contents.length) throw new Error(`Asset library entry exceeds its declared size: ${file.name}`)
      contents.set(chunk, written)
      written += chunk.length
      if (final) {
        if (written !== contents.length) throw new Error(`Truncated asset library archive entry: ${file.name}`)
        files.set(file.name, contents)
      }
    }
    file.start()
  })
  unzip.register(UnzipInflate)
  const entryCount = expected.size
  for (let offset = 0; offset < bytes.length; offset += unzipChunkBytes) {
    const end = Math.min(offset + unzipChunkBytes, bytes.length)
    unzip.push(bytes.subarray(offset, end), end === bytes.length)
  }
  if (files.size !== entryCount) throw new Error('Asset library archive contains incomplete entries')
  return files
}

export function importAssetLibraryZip(bytes: Uint8Array): PersonalAssetItemV2[] {
  const files = unpackLibrary(bytes)
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get(libraryEntry)))
  assertSafeJsonKeys(raw)
  const manifest = manifestSchema.parse(raw)
  files.delete(libraryEntry)
  function restoreBinary({ archiveEntry, ...metadata }: ArchivedBinary): PersonalAssetBinaryV2 {
    if (!archiveEntry.endsWith(`.${extensions[metadata.mimeType]}`)) throw new Error(`Invalid asset library archive extension: ${archiveEntry}`)
    const media = files.get(archiveEntry)
    if (!media) throw new Error(`Missing or duplicate asset library archive reference: ${archiveEntry}`)
    verifyBinaryBytes(metadata, media)
    files.delete(archiveEntry)
    return { ...metadata, dataUrl: dataUrlFromBytes(metadata.mimeType, media) }
  }
  const items = manifest.items.map(({ modelAsset, textureAsset, ...metadata }) => {
    const item: PersonalAssetItemV2 = metadata
    if (modelAsset) item.modelAsset = restoreBinary(modelAsset)
    if (textureAsset) item.textureAsset = restoreBinary(textureAsset)
    return item
  })
  if (files.size) throw new Error('Asset library archive contains unreferenced entries')
  return items
}

/** Build independent world data. Repeated placements of an item can reuse its embedded asset IDs. */
export function createPropAndAssetsFromPersonalItem(
  item: PersonalAssetItemV2, floorId: Id, positionMm: PointMm, assetIdPrefix = 'personal',
): { prop: Omit<PropV2, 'id'>; assets: EmbeddedAssetV2[] } {
  const { id, name, category, sizeMm, layer, volumeKind, modelAsset, textureAsset } = parseItem(item)
  assertSafeJsonKeys(positionMm)
  const prop: Omit<PropV2, 'id'> = {
    floorId: propSchema.shape.floorId.parse(floorId), positionMm: propSchema.shape.positionMm.strict().parse(positionMm),
    name, category, sizeMm, layer, elevationMm: 0, rotationDeg: 0, visibility: 'public',
  }
  if (volumeKind !== undefined) prop.volumeKind = volumeKind
  const assets: EmbeddedAssetV2[] = []
  if (modelAsset) {
    prop.modelAssetId = `${assetIdPrefix}-${id}-model`
    assets.push({ id: prop.modelAssetId, ...modelAsset })
  }
  if (textureAsset) {
    prop.textureAssetId = `${assetIdPrefix}-${id}-texture`
    assets.push({ id: prop.textureAssetId, ...textureAsset })
  }
  return { prop, assets }
}
