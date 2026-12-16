import { ARCHIVE_LIMITS, inspectImageBytes, sanitizePngBytes } from '@sceneweave/core'
import type { EmbeddedAssetV2 } from '@sceneweave/core'

const maxSide = 1024
const pngPrefix = 'data:image/png;base64,'
const maxEncodedLength = pngPrefix.length + Math.ceil(5 * 1024 * 1024 / 3) * 4

export async function readBaseTexture(file: File): Promise<Omit<EmbeddedAssetV2, 'id'>> {
  if (file.size > ARCHIVE_LIMITS.imageBytes) throw new Error('底座花纹图片需小于 20 MiB。')
  const bytes = sanitizePngBytes(new Uint8Array(await file.arrayBuffer()))
  const header = inspectImageBytes(bytes, false)
  const bitmap = await createImageBitmap(new Blob([bytes], { type: header.mimeType })).catch(() => { throw new Error('无法读取底座花纹图片。') })
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前浏览器无法保存底座花纹。')
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return { mimeType: 'image/png', dataUrl: canvas.toDataURL('image/png'), pixelWidth: canvas.width, pixelHeight: canvas.height }
  } finally { bitmap.close() }
}

export async function decodeBaseTexture(url: string) {
  const image = new Image()
  image.src = url
  await image.decode().catch(() => { throw new Error('无法读取底座花纹图片。') })
  return image
}

export async function validateBaseTexture(asset: EmbeddedAssetV2 | undefined) {
  const url = asset?.dataUrl
  if (asset?.mimeType !== 'image/png' || !url?.startsWith(pngPrefix) || url.length > maxEncodedLength) {
    throw new Error('棋子工程缺少有效的底座花纹图片。')
  }
  const header = inspectImageBytes(Uint8Array.from(atob(url.slice(pngPrefix.length)), c => c.charCodeAt(0)))
  if (header.mimeType !== 'image/png' || header.width > maxSide || header.height > maxSide
    || header.width !== asset.pixelWidth || header.height !== asset.pixelHeight) {
    throw new Error('底座花纹图片的尺寸与工程记录不符。')
  }
  const image = await decodeBaseTexture(url)
  if (image.naturalWidth !== header.width || image.naturalHeight !== header.height) throw new Error('底座花纹尺寸不符。')
}
