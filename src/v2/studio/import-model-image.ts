import { inspectImageBytes, type ImageHeader } from '@sceneweave/core'

const imageMimeByExtension = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp']])

export function modelTextureMime(name: string): string | undefined {
  return imageMimeByExtension.get(name.split('.').at(-1)?.toLowerCase() ?? '')
}

export function inspectModelTexture(data: Uint8Array<ArrayBuffer>, label: string, expected?: string, declared?: string): ImageHeader {
  const error = () => new Error(`贴图${label}的格式或内容无效。请替换为有效的静态 PNG、JPEG 或 WebP，并核对扩展名。`)
  let header: ImageHeader
  try { header = inspectImageBytes(data, false) } catch { throw error() }
  if (header.mimeType !== expected || (declared !== undefined && header.mimeType !== declared)) throw error()
  return header
}

export async function decodeModelTexture(data: Uint8Array<ArrayBuffer>, label: string, header: ImageHeader): Promise<ImageBitmap> {
  const error = () => new Error(`贴图${label}无法解码。请重新导出静态 PNG、JPEG 或 WebP。`)
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(new Blob([data], { type: header.mimeType })) } catch { throw error() }
  if (bitmap.width !== header.width || bitmap.height !== header.height) {
    bitmap.close()
    throw error()
  }
  return bitmap
}
