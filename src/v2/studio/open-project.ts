import { ARCHIVE_LIMITS, ExtensionRegistry, MINIATURE_ID, sameJsonValue, tokenDescriptor, WorldStore,
  type WorldDocumentV2 } from '@sceneweave/core'
import { runOpeningSteps } from './opening-steps.js'
import type { ShowcaseProgress } from './studio-showcases.js'

export async function readShowcaseBytes(response: Response, maxBytes: number, name: string,
  report?: (progress: ShowcaseProgress) => void) {
  // Fetch decodes compressed HTTP bodies, but Content-Length counts encoded bytes.
  const encoding = response.headers.get('Content-Encoding')
  const length = Number(response.headers.get('Content-Length'))
  const total = (!encoding || encoding.toLowerCase() === 'identity') && Number.isSafeInteger(length) && length > 0
    ? length : undefined
  const tooLarge = () => new Error(`ZIP 工程包大小超出 ${maxBytes / 1024 / 1024} MiB。`)
  if (total && total > maxBytes) {
    await response.body?.cancel()
    throw tooLarge()
  }
  report?.({ name, received: 0, total })
  let received = 0
  let update: ReturnType<typeof setTimeout> | undefined
  const stream = response.body && typeof TransformStream !== 'undefined'
    ? response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          received += chunk.byteLength
          if (received > maxBytes) throw tooLarge()
          if (total && received > total) throw new Error('示范场景大小与下载信息不符，请重试。')
          // Coalesce packets, including the last burst before a network stall.
          if (report && update === undefined) {
            update = setTimeout(() => {
              update = undefined
              report({ name, received, total })
            }, 100)
          }
          controller.enqueue(chunk)
        },
      }))
    : null
  const buffer = await (stream ? new Response(stream) : response).arrayBuffer()
    .finally(() => clearTimeout(update))
  const bytes = new Uint8Array(buffer)
  if (bytes.length > maxBytes) throw tooLarge()
  if (!bytes.length || (total && bytes.length !== total)) throw new Error('示范场景下载不完整，请重试。')
  report?.({ name, received: bytes.length, total: bytes.length, complete: true })
  return bytes
}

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
  const store = spatial && !next.extensions
    ? await runOpeningSteps(WorldStore.openSteps(JSON.stringify(next), options))
    : new WorldStore(next, options)
  const snapshot = store.getSnapshot()
  await geometry?.prepareOpeningScene(snapshot, startIn3D)
  return { store, saved: saved ? next === doc ? snapshot : doc : null, pending: null, preview: preview ? snapshot : null, containerId }
}
