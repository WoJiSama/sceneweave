import { ARCHIVE_LIMITS, ExtensionRegistry, MINIATURE_ID, sameJsonValue, tokenDescriptor, WorldStore,
  type OpeningAssets, type WorldDocumentV2 } from '@sceneweave/core'
import { runOpeningSteps } from './opening-steps.js'

export interface WorkspaceSession {
  store: WorldStore
  saved: WorldDocumentV2 | null
  pending: Promise<void> | null
  containerId: string | null
  preview: WorldDocumentV2 | null
  conflict?: string
}

export async function readArchiveBytes(file: File): Promise<Uint8Array> {
  if (file.size > ARCHIVE_LIMITS.compressedBytes) {
    throw new Error(`ZIP 工程包大小超出 ${ARCHIVE_LIMITS.compressedBytes / 1024 / 1024} MiB。`)
  }
  if (file.size < 22) throw new Error('ZIP 工程包不完整。')
  return new Uint8Array(await file.arrayBuffer())
}

export async function readProjectFile(file: File): Promise<WorldDocumentV2> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.json')) {
    const [text, { readProjectJsonV2 }] = await Promise.all([file.text(), import('@sceneweave/storage')])
    return readProjectJsonV2(text)
  }
  if (name.endsWith('.sceneweave2.zip')) {
    const [bytes, { readProjectArchiveV2 }] = await Promise.all([readArchiveBytes(file), import('@sceneweave/storage')])
    return readProjectArchiveV2(bytes)
  }
  throw new Error('请选择 .sceneweave2.zip 或 .json 工程文件。')
}

export async function openMapText(text: string, embedded?: OpeningAssets) {
  const store = await runOpeningSteps(WorldStore.openSteps(text, undefined, embedded))
  return store.getSnapshot()
}

/** Previews, local maps, imports and linked maps share one opening path.
 * The preview flag controls persistence only. Keep editor code out of the
 * home page and avoid loading map rendering for miniature projects. */
export async function makeWorkspaceSession(doc: WorldDocumentV2, saved: boolean, containerId: string | null,
  cached?: WorkspaceSession, preview = false, startIn3D = false): Promise<WorkspaceSession> {
  if (cached && sameJsonValue(cached.saved, doc)) {
    cached.containerId = containerId
    return cached
  }
  if (doc.packId === 'miniatures') {
    if (!Object.hasOwn(doc.extensions ?? {}, MINIATURE_ID)) throw new Error('棋子工程缺少骨架数据')
    const registry = new ExtensionRegistry()
    registry.register(tokenDescriptor)
    const store = new WorldStore(doc, { extensions: registry })
    const design = tokenDescriptor.parse(store.getSnapshot().extensions![MINIATURE_ID])
    const baseTextureId = design.baseStyle?.textureAssetId
    await Promise.all([
      design.playerSkin && import('./miniatures/player-skin.js').then(({ validateSkinAsset }) => validateSkinAsset(design, doc.assets)),
      baseTextureId && import('./miniatures/base-texture.js').then(({ validateBaseTexture }) => validateBaseTexture(doc.assets[baseTextureId])),
    ])
    return { store, saved: saved ? store.getSnapshot() : null, pending: null, preview: null, containerId: null }
  }

  const spatial = doc.relations?.spatialVersion !== undefined
  const mayNeedShell = doc.terrainAreas.some(({ groundSupport: s }) =>
    (s?.mode === 'auto' || s?.mode === 'floating') && s.shell === undefined)
    || doc.floors.some(f => f.terrainDomain === 'patches' && !f.floatingShell && !!f.heightfield)
  const geometry = spatial || mayNeedShell ? await import('./spatial-scene.js') : undefined
  const { next, restoredGeometry } = geometry?.prepareOpeningFloatingShells(doc) ?? { next: doc, restoredGeometry: undefined }
  const options = { expandFloorBounds: true, restoredGeometry }
  // Reuse an immutable checked snapshot. Never serialize a caller's raw
  // object before its descriptors and unknown keys have been inspected.
  const store = new WorldStore(next, options)
  const snapshot = store.getSnapshot()
  // Direct 3D entry can orbit the filtered floor outlines while the
  // workspace computes supports, spills and the separate portal projection.
  if (!startIn3D) await geometry?.prepareOpeningScene(snapshot)
  return { store, saved: saved ? next === doc ? snapshot : doc : null, pending: null, preview: preview ? snapshot : null, containerId }
}
