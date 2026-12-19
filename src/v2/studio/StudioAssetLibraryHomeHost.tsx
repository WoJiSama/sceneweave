import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ARCHIVE_LIMITS,
  inspectImageBytes,
  type AssetUsageRole,
  type PropV2,
  type TokenFootprintV2,
} from '@sceneweave/core'
import {
  createAssetLibraryStorage,
  exportAssetLibraryZip,
  importAssetLibraryZip,
  type PersonalAssetBinaryV2,
  type PersonalAssetItemV2,
} from '@sceneweave/storage'
import { loadUnifiedAssetCatalog, type UnifiedAssetCatalog } from './asset-catalog.js'
import { AssetImportDialog, type AssetImportPayload } from './AssetImportDialog.js'
import { downloadBlob } from './download-blob.js'
import { notifyToast } from './feedback.js'
import { FeedbackOverlay } from './FeedbackOverlay.js'
import {
  StudioAssetLibraryHome,
  type PersonalAssetUpdatePatch as HomePersonalAssetUpdatePatch,
} from './StudioAssetLibraryHome.js'
import { bakePersonalModelThumbnails, requestLazyModelThumb } from './thumb-baker.js'
import { readDataUrl } from './underlay-import.js'

const FAVORITES_STORAGE_KEY = 'sceneweave.asset-favorites.v2'
const MAX_LIBRARY_ZIP_BYTES = 128 * 1024 * 1024
const MAX_CONVERT_MODEL_BYTES = 32 * 1024 * 1024
const DEFAULT_DIALOG_SIZE_MM = 1200

const IMAGE_EXTENSIONS = new Set(['png', 'webp', 'jpg', 'jpeg'])
const MODEL_EXTENSIONS = new Set(['glb', 'gltf', 'obj', 'zip'])

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readFavoriteIds(): Set<string> {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((item): item is string => typeof item === 'string'))
  } catch {
    return new Set()
  }
}

function writeFavoriteIds(ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify([...ids]))
  } catch {
    // Ignore storage quota or private-browsing failures for favorites.
  }
}

function sanitizeSizeMm(size: PropV2['sizeMm']): PropV2['sizeMm'] {
  return {
    width: Math.max(50, Math.round(size.width)),
    depth: Math.max(50, Math.round(size.depth)),
    height: Math.max(20, Math.round(size.height)),
  }
}

function aspectPreservedModelSizeMm(
  requested: PropV2['sizeMm'],
  measured: { width: number; depth: number; height: number },
): PropV2['sizeMm'] {
  const untouchedDefault = requested.width === DEFAULT_DIALOG_SIZE_MM
    && requested.depth === DEFAULT_DIALOG_SIZE_MM
    && requested.height === DEFAULT_DIALOG_SIZE_MM
  if (!untouchedDefault) return sanitizeSizeMm(requested)

  const longest = Math.max(measured.width, measured.depth, measured.height)
  if (!Number.isFinite(longest) || longest <= 0) return sanitizeSizeMm(requested)
  const scale = DEFAULT_DIALOG_SIZE_MM / longest
  return {
    width: Math.max(50, Math.round(measured.width * scale)),
    depth: Math.max(50, Math.round(measured.depth * scale)),
    height: Math.max(20, Math.round(measured.height * scale)),
  }
}

function aspectPreservedImageSizeMm(
  requested: PropV2['sizeMm'],
  pixelWidth: number,
  pixelHeight: number,
): PropV2['sizeMm'] {
  const untouchedFootprint = requested.width === DEFAULT_DIALOG_SIZE_MM
    && requested.depth === DEFAULT_DIALOG_SIZE_MM
  if (!untouchedFootprint) return sanitizeSizeMm(requested)

  const longest = Math.max(requested.width, requested.depth)
  const scale = longest / Math.max(pixelWidth, pixelHeight)
  return {
    width: Math.max(50, Math.round(pixelWidth * scale)),
    depth: Math.max(50, Math.round(pixelHeight * scale)),
    height: Math.max(20, Math.round(requested.height)),
  }
}

export function StudioAssetLibraryHomeHost() {
  const library = useMemo(() => createAssetLibraryStorage(), [])
  const [catalog, setCatalog] = useState<UnifiedAssetCatalog>({ entries: [], packSummaries: [] })
  const [busy, setBusy] = useState(false)
  const [favoriteIds, setFavoriteIds] = useState<ReadonlySet<string>>(() => readFavoriteIds())
  const [importDialog, setImportDialog] = useState<{ open: boolean; defaultRoles?: AssetUsageRole[] }>({ open: false })

  const revisionRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const refreshCatalog = useCallback(async () => {
    const revision = ++revisionRef.current
    const personalItems = await library.listAssets()
    const next = await loadUnifiedAssetCatalog(personalItems)
    if (mountedRef.current && revision === revisionRef.current) {
      setCatalog(next)
    }
  }, [library])

  useEffect(() => {
    void refreshCatalog().catch(error => {
      if (mountedRef.current) {
        notifyToast(`读取素材库失败：${detail(error)}`, { tone: 'error' })
      }
    })
  }, [refreshCatalog])

  const handleToggleFavorite = useCallback((entryId: string) => {
    setFavoriteIds(prev => {
      const next = new Set(prev)
      if (next.has(entryId)) next.delete(entryId)
      else next.add(entryId)
      writeFavoriteIds(next)
      return next
    })
  }, [])

  const handleOpenImport = useCallback((defaultRole?: AssetUsageRole) => {
    setImportDialog({
      open: true,
      defaultRoles: defaultRole ? [defaultRole] : undefined,
    })
  }, [])

  const handleConfirmImport = useCallback(async (payload: AssetImportPayload) => {
    const ext = payload.file.name.split('.').at(-1)?.toLowerCase() ?? ''
    const isImage = IMAGE_EXTENSIONS.has(ext)
    const isModel = MODEL_EXTENSIONS.has(ext)
    if (!isImage && !isModel) {
      throw new Error('不支持的文件格式，请选择 .glb / .gltf / .obj / .zip / .png / .webp / .jpg。')
    }

    let sizeMm: PropV2['sizeMm']
    let modelAsset: PersonalAssetBinaryV2 | undefined
    let textureAsset: PersonalAssetBinaryV2 | undefined
    let previewAsset: PersonalAssetBinaryV2 | undefined

    if (isModel) {
      const needsConvert = ext === 'gltf' || ext === 'obj' || ext === 'zip'
      const maxBytes = needsConvert ? MAX_CONVERT_MODEL_BYTES : ARCHIVE_LIMITS.imageBytes
      if (!payload.file.size || payload.file.size > maxBytes) {
        throw new Error(`请选择 ${maxBytes / 1024 / 1024} MiB 以内的非空模型文件。`)
      }
      const { convertStaticModel, measureStaticModel } = await import('./import-model.js')
      const buffer = needsConvert ? await convertStaticModel(payload.file) : await payload.file.arrayBuffer()
      const measured = await measureStaticModel(buffer)
      sizeMm = aspectPreservedModelSizeMm(payload.sizeMm, measured)

      const glbBytes = new Uint8Array(buffer)
      const mimeType = 'model/gltf-binary' as const
      const dataUrl = await readDataUrl(new Blob([glbBytes], { type: mimeType }))
      modelAsset = { mimeType, dataUrl }

      const baked = await bakePersonalModelThumbnails(glbBytes)
      textureAsset = baked.topDown
      previewAsset = baked.cardPreview
    } else {
      if (!payload.file.size || payload.file.size > ARCHIVE_LIMITS.imageBytes) {
        throw new Error(`请选择 ${ARCHIVE_LIMITS.imageBytes / 1024 / 1024} MiB 以内的非空图片文件。`)
      }
      const buffer = await payload.file.arrayBuffer()
      const rawBytes = new Uint8Array(buffer)
      const { mimeType, width: pixelWidth, height: pixelHeight } = inspectImageBytes(rawBytes, false)
      const blob = new Blob([rawBytes], { type: mimeType })
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(blob)
        try {
          if (bitmap.width !== pixelWidth || bitmap.height !== pixelHeight) {
            throw new Error('图片解码后的尺寸与文件不一致。')
          }
        } finally {
          bitmap.close()
        }
      }
      const dataUrl = await readDataUrl(blob)
      textureAsset = { mimeType, dataUrl, pixelWidth, pixelHeight }
      sizeMm = aspectPreservedImageSizeMm(payload.sizeMm, pixelWidth, pixelHeight)
    }

    const tokenFootprint: TokenFootprintV2 | undefined = payload.tokenFootprint
      ? payload.tokenFootprint.mode === 'physical'
        ? { mode: 'physical', widthMm: sizeMm.width, depthMm: sizeMm.depth }
        : payload.tokenFootprint
      : undefined

    await library.saveAsset({
      name: payload.name,
      roles: payload.roles,
      tags: payload.tags,
      sizeMm,
      ...(payload.tileSizeMm !== undefined ? { tileSizeMm: payload.tileSizeMm } : {}),
      ...(tokenFootprint ? { tokenFootprint } : {}),
      category: 'generic',
      layer: 'object',
      volumeKind: isImage ? 'flat' : 'box',
      ...(modelAsset ? { modelAsset } : {}),
      ...(textureAsset ? { textureAsset } : {}),
      ...(previewAsset ? { previewAsset } : {}),
    })

    await refreshCatalog()
    if (mountedRef.current) setImportDialog({ open: false })
    notifyToast('已导入到个人素材库', { tone: 'info' })
  }, [library, refreshCatalog])

  const handleUpdatePersonalItem = useCallback(async (
    personalItemId: string,
    patch: HomePersonalAssetUpdatePatch,
  ) => {
    setBusy(true)
    try {
      const updated = await library.updateAsset(personalItemId, {
        name: patch.name,
        roles: patch.roles,
        tags: patch.tags,
        ...(patch.defaultSizeMm ? { sizeMm: patch.defaultSizeMm } : {}),
        ...(patch.tileSizeMm !== undefined ? { tileSizeMm: patch.tileSizeMm } : {}),
      })
      await refreshCatalog()
      if (!updated) {
        notifyToast('找不到该个人素材，可能已被删除。', { tone: 'warning' })
      }
    } catch (error) {
      notifyToast(`保存素材信息失败：${detail(error)}`, { tone: 'error' })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [library, refreshCatalog])

  const handleDeletePersonalItem = useCallback(async (personalItemId: string) => {
    setBusy(true)
    try {
      await library.deleteAsset(personalItemId)
      await refreshCatalog()
      notifyToast('已删除个人素材', { tone: 'info' })
    } catch (error) {
      notifyToast(`删除个人素材失败：${detail(error)}`, { tone: 'error' })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [library, refreshCatalog])

  const handleExportLibraryZip = useCallback(async () => {
    setBusy(true)
    try {
      const items = await library.listAssets()
      const bytes = new Uint8Array(exportAssetLibraryZip(items))
      downloadBlob(new Blob([bytes], { type: 'application/zip' }), '个人素材库.sceneweave-assets.zip')
      notifyToast(`已导出 ${items.length} 项个人素材`, { tone: 'info' })
    } catch (error) {
      notifyToast(`导出素材库失败：${detail(error)}`, { tone: 'error' })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [library])

  const handleImportLibraryZip = useCallback(async (file: File) => {
    setBusy(true)
    try {
      if (!file.size || file.size > MAX_LIBRARY_ZIP_BYTES) {
        notifyToast('请选择 128 MiB 以内的非空素材库 ZIP 文件。', { tone: 'warning' })
        return
      }
      const bytes = new Uint8Array(await file.arrayBuffer())
      let items: PersonalAssetItemV2[]
      try {
        items = importAssetLibraryZip(bytes)
      } catch {
        notifyToast('无法读取素材库 ZIP，请选择完整的个人素材库压缩包。', { tone: 'error' })
        return
      }
      const imported = await library.importMany(items)
      await refreshCatalog()
      notifyToast(
        imported.length > 0 ? `已导入 ${imported.length} 项个人素材` : '素材库 ZIP 中没有可导入的素材',
        { tone: 'info' },
      )
    } catch (error) {
      notifyToast(`导入素材库失败：${detail(error)}`, { tone: 'error' })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [library, refreshCatalog])

  return (
    <div id="sw-asset-library-home" tabIndex={-1}>
      <StudioAssetLibraryHome
        entries={catalog.entries}
        packSummaries={catalog.packSummaries}
        favoriteIds={favoriteIds}
        busy={busy}
        onOpenImport={() => handleOpenImport()}
        onExportLibraryZip={() => { void handleExportLibraryZip() }}
        onImportLibraryZip={file => { void handleImportLibraryZip(file) }}
        onToggleFavorite={handleToggleFavorite}
        onUpdatePersonalItem={handleUpdatePersonalItem}
        onDeletePersonalItem={handleDeletePersonalItem}
        onRequestThumb={requestLazyModelThumb}
      />
      <AssetImportDialog
        open={importDialog.open}
        defaultRoles={importDialog.defaultRoles}
        allowPlaceOption={false}
        onConfirmImport={handleConfirmImport}
        onClose={() => setImportDialog({ open: false })}
      />
      <FeedbackOverlay />
    </div>
  )
}

export default StudioAssetLibraryHomeHost
