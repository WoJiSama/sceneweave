import {
  ARCHIVE_LIMITS, inspectImageBytes, type BoundsMm, type EmbeddedAssetV2, type FloorUnderlayV2, type TacticalGridV2,
} from '@sceneweave/core'

export interface UnderlayImage {
  asset: EmbeddedAssetV2 & { dataUrl: string }
  width: number
  height: number
}

export interface UnderlayMapDraft {
  asset: EmbeddedAssetV2
  underlay: FloorUnderlayV2
  size: { widthMm: number; heightMm: number; grid: TacticalGridV2 }
}

export function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export function fitUnderlayBounds(bounds: BoundsMm, width: number, height: number): BoundsMm {
  const scale = Math.min(bounds.width / width, bounds.height / height)
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  return {
    x: bounds.x + Math.round((bounds.width - w) / 2),
    y: bounds.y + Math.round((bounds.height - h) / 2),
    width: w, height: h,
  }
}

function floorUnderlay(assetId: string, boundsMm: BoundsMm): FloorUnderlayV2 {
  return { assetId, opacity: 0.45, visibility: 'gm', boundsMm }
}

/** Preserve the inspected image bytes for storage and use the decoded aspect ratio for placement. */
export async function readUnderlayImage(file: File): Promise<UnderlayImage> {
  if (!file.size || file.size > ARCHIVE_LIMITS.imageBytes) throw new Error('请选择 20 MiB 以内的非空底图。')
  const buffer = await file.arrayBuffer()
  const { mimeType, width: pixelWidth, height: pixelHeight } = inspectImageBytes(new Uint8Array(buffer), false)
  const blob = new Blob([buffer], { type: mimeType })
  const bitmap = await createImageBitmap(blob)
  const { width, height } = bitmap
  bitmap.close()
  return {
    width, height,
    asset: { id: crypto.randomUUID(), mimeType, pixelWidth, pixelHeight, dataUrl: await readDataUrl(blob) },
  }
}

export async function readUnderlay(file: File, bounds: BoundsMm): Promise<{
  asset: EmbeddedAssetV2
  underlay: FloorUnderlayV2
}> {
  const { asset, width, height } = await readUnderlayImage(file)
  return { asset, underlay: floorUnderlay(asset.id, fitUnderlayBounds(bounds, width, height)) }
}

export function prepareUnderlayMap(
  { asset, width, height }: UnderlayImage, defaultBounds: BoundsMm, grid: TacticalGridV2, knownWidthMm?: number,
  originPx?: { x: number; y: number }, alignedAspectRatio?: number,
): UnderlayMapDraft | null {
  if (knownWidthMm === undefined) {
    return {
      asset,
      underlay: floorUnderlay(asset.id, fitUnderlayBounds(defaultBounds, width, height)),
      size: { widthMm: defaultBounds.width, heightMm: defaultBounds.height, grid },
    }
  }
  const depthMm = Math.round(knownWidthMm * (alignedAspectRatio ?? height / width))
  if (!Number.isSafeInteger(knownWidthMm) || knownWidthMm <= 0 || !Number.isSafeInteger(depthMm) || depthMm <= 0) return null
  const boundsMm = { x: 0, y: 0, width: knownWidthMm, height: depthMm }
  // Fit the original aspect ratio within an edge-aligned map, anchoring the image at the grid corner.
  const imageBounds = alignedAspectRatio === undefined ? boundsMm : { ...fitUnderlayBounds(boundsMm, width, height), x: 0, y: 0 }
  if (originPx) {
    const { x, y } = originPx
    if (!(x >= 0 && x < width && y >= 0 && y < height)) return null
    grid = { ...grid, originMm: { x: Math.round(imageBounds.width * x / width), y: Math.round(imageBounds.height * y / height) } }
  }
  return {
    asset,
    underlay: floorUnderlay(asset.id, imageBounds),
    size: { widthMm: knownWidthMm, heightMm: depthMm, grid },
  }
}
