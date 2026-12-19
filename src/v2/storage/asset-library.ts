import { Dexie } from 'dexie'
import type { Table } from 'dexie'
import { strToU8, Unzip, UnzipInflate, unzipSync, zipSync } from 'fflate'
import type { UnzipFileInfo, Zippable } from 'fflate'
import { z } from 'zod'
import { dataUrlFromBytes, readBinary, verifyBinaryBytes } from './archive-io.js'
import { assertSafeJsonKeys, assetUsageRoleSchema, propSchema, tokenFootprintSchema, type TokenFootprintV2 } from '@sceneweave/core'
import type {
  AssetUsageRole, EmbeddedAssetV2, Id, OpeningAssetRefV2, PointMm, PropCategory, PropV2, PropVolumeKind, SurfaceAssetRefV2,
} from '@sceneweave/core'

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
  /** Optional usage roles declaring where this asset can be used (prop, token, door, window, architecture, surface). */
  roles?: AssetUsageRole[]
  /** Optional tile size in mm when used as a `'surface'` material (default 2000). */
  tileSizeMm?: number
  tokenFootprint?: TokenFootprintV2
  /** Embedded GLB model, when present. */
  modelAsset?: PersonalAssetBinaryV2
  /** Imported image or baked top-down thumbnail of the model. */
  textureAsset?: PersonalAssetBinaryV2
  /** Optional 3/4 card preview image separate from 2D top-down `textureAsset`. */
  previewAsset?: PersonalAssetBinaryV2
  createdAt: number
  updatedAt: number
}

export interface PersonalAssetUpdatePatch {
  name?: string
  roles?: AssetUsageRole[]
  tags?: string[]
  sizeMm?: PropV2['sizeMm']
  tileSizeMm?: number
  category?: PropCategory
  layer?: PropV2['layer']
  volumeKind?: PropVolumeKind
  tokenFootprint?: TokenFootprintV2 | null
}

/** Return effective usage roles for a personal asset, defaulting legacy records by footprint. */
export function effectivePersonalAssetRoles(
  item: Pick<PersonalAssetItemV2, 'roles' | 'tokenFootprint'>,
): AssetUsageRole[] {
  if (item.roles && item.roles.length > 0) return [...new Set(item.roles)]
  return item.tokenFootprint ? ['token'] : ['prop']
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
  roles: z.array(assetUsageRoleSchema).optional(),
  tileSizeMm: z.number().int().positive().optional(),
  createdAt: timestamp, updatedAt: timestamp,
  tokenFootprint: tokenFootprintSchema.optional(),
}
const hasMedia = (item: { modelAsset?: unknown; textureAsset?: unknown }) => !!(item.modelAsset || item.textureAsset)
const mediaRequired = 'A personal asset must contain a model or a texture'
const embedded = { dataUrl: z.string() }
const archived = { archiveEntry: z.string().refine(isAssetEntry, 'Unsafe asset library archive entry') }
const itemSchema = z.strictObject({
  ...itemFields,
  modelAsset: modelSchema.extend(embedded).optional(),
  textureAsset: textureSchema.extend(embedded).optional(),
  previewAsset: textureSchema.extend(embedded).optional(),
}).refine(hasMedia, mediaRequired)
const itemsSchema = z.array(itemSchema)
const manifestSchema = z.strictObject({
  format: z.literal('sceneweave-asset-library'), schemaVersion: z.literal(2),
  items: z.array(z.strictObject({
    ...itemFields,
    modelAsset: modelSchema.extend(archived).optional(),
    textureAsset: textureSchema.extend(archived).optional(),
    previewAsset: textureSchema.extend(archived).optional(),
  }).refine(hasMedia, mediaRequired)),
})

function assertArchiveSize(size: number): void {
  if (size > maxArchiveBytes) throw new Error('Asset library archive exceeds the 128 MiB uncompressed limit')
}

function verifyItemMedia(item: PersonalAssetItemV2): PersonalAssetItemV2 {
  if (item.modelAsset) readBinary(item.modelAsset)
  if (item.textureAsset) readBinary(item.textureAsset)
  if (item.previewAsset) readBinary(item.previewAsset)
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

  async function updateAsset(id: string, patch: PersonalAssetUpdatePatch): Promise<PersonalAssetItemV2 | undefined> {
    assertSafeJsonKeys(patch)
    return editAsset(id, item => {
      if (!item) return undefined
      const next: PersonalAssetItemV2 = { ...item, updatedAt: Date.now() }
      if (patch.name !== undefined) next.name = patch.name
      if (patch.roles !== undefined) next.roles = [...patch.roles]
      if (patch.tags !== undefined) next.tags = [...patch.tags]
      if (patch.sizeMm !== undefined) next.sizeMm = { ...patch.sizeMm }
      if (patch.tileSizeMm !== undefined) next.tileSizeMm = patch.tileSizeMm
      if (patch.category !== undefined) next.category = patch.category
      if (patch.layer !== undefined) next.layer = patch.layer
      if (patch.volumeKind !== undefined) next.volumeKind = patch.volumeKind
      if (patch.tokenFootprint !== undefined) {
        if (patch.tokenFootprint === null) delete next.tokenFootprint
        else next.tokenFootprint = structuredClone(patch.tokenFootprint)
      }
      return verifyItemMedia(itemSchema.parse(next))
    })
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

  return { listAssets, getAsset, saveAsset, renameAsset, updateAsset, deleteAsset, importMany }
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
  const records = itemsSchema.parse(items).map(({ modelAsset, textureAsset, previewAsset, ...item }, index) => {
    const safeId = item.id.replace(/[^a-z0-9_-]/gi, '_').slice(0, 80)
    const stem = `assets/${index}-${safeId}`
    return {
      ...item,
      modelAsset: modelAsset && archiveBinary(modelAsset, stem),
      textureAsset: textureAsset && archiveBinary(textureAsset, stem),
      previewAsset: previewAsset && archiveBinary(previewAsset, `${stem}-preview`),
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
  const items = manifest.items.map(({ modelAsset, textureAsset, previewAsset, ...metadata }) => {
    const item: PersonalAssetItemV2 = metadata
    if (modelAsset) item.modelAsset = restoreBinary(modelAsset)
    if (textureAsset) item.textureAsset = restoreBinary(textureAsset)
    if (previewAsset) item.previewAsset = restoreBinary(previewAsset)
    return item
  })
  if (files.size) throw new Error('Asset library archive contains unreferenced entries')
  return items
}

/** Build independent world data. Repeated placements of an item can reuse its embedded asset IDs. */
export function createPropAndAssetsFromPersonalItem(
  item: PersonalAssetItemV2, floorId: Id, positionMm: PointMm, assetIdPrefix = 'personal',
): { prop: Omit<PropV2, 'id'>; assets: EmbeddedAssetV2[] } {
  const { id, name, category, sizeMm, layer, volumeKind, modelAsset, textureAsset, tokenFootprint } = parseItem(item)
  assertSafeJsonKeys(positionMm)
  const prop: Omit<PropV2, 'id'> = {
    floorId: propSchema.shape.floorId.parse(floorId), positionMm: propSchema.shape.positionMm.strict().parse(positionMm),
    name, category, sizeMm, layer, elevationMm: 0, rotationDeg: 0, visibility: 'public',
  }
  if (volumeKind !== undefined) prop.volumeKind = volumeKind
  if (tokenFootprint) prop.token = { footprint: tokenFootprint }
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

/** Build embedded world assets and typed opening/surface references from a personal library item. */
export function createEmbeddedAssetsFromPersonalItem(
  item: PersonalAssetItemV2, assetIdPrefix = 'personal',
): {
  modelAsset?: EmbeddedAssetV2
  textureAsset?: EmbeddedAssetV2
  openingAssetRef: OpeningAssetRefV2
  surfaceAssetRef?: SurfaceAssetRefV2
  assets: EmbeddedAssetV2[]
} {
  const { id, modelAsset: rawModel, textureAsset: rawTexture, tileSizeMm } = parseItem(item)
  const assets: EmbeddedAssetV2[] = []
  let modelAsset: EmbeddedAssetV2 | undefined
  let textureAsset: EmbeddedAssetV2 | undefined
  if (rawModel) {
    modelAsset = { id: `${assetIdPrefix}-${id}-model`, ...rawModel }
    assets.push(modelAsset)
  }
  if (rawTexture) {
    textureAsset = { id: `${assetIdPrefix}-${id}-texture`, ...rawTexture }
    assets.push(textureAsset)
  }
  const openingAssetRef: OpeningAssetRefV2 = {
    source: 'embedded',
    ...(modelAsset && { modelAssetId: modelAsset.id }),
    ...(textureAsset && { textureAssetId: textureAsset.id }),
  }
  const surfaceAssetRef: SurfaceAssetRefV2 | undefined = textureAsset
    ? { source: 'embedded', assetId: textureAsset.id, tileSizeMm: tileSizeMm ?? 2000 }
    : undefined
  return { modelAsset, textureAsset, openingAssetRef, surfaceAssetRef, assets }
}
