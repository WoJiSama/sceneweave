import { inspectImageBytes, sanitizePngBytes, TOKEN_SKIN_EDGE } from '@sceneweave/core'
import type { EmbeddedAssetV2, TokenDesign, TokenSkinArms, WorldDocumentV2 } from '@sceneweave/core'

const skinLimitBytes = 256 * 1024
const pngPrefix = 'data:image/png;base64,'
const skinFormat = '请选择 64 × 64 像素的静态 PNG 皮肤。'

function checkSkinBytes(bytes: Uint8Array) {
  const { mimeType, width, height } = inspectImageBytes(bytes, false)
  if (mimeType !== 'image/png' || width !== TOKEN_SKIN_EDGE || height !== TOKEN_SKIN_EDGE) throw new Error(skinFormat)
}

export async function validateSkinAsset(design: TokenDesign, assets: WorldDocumentV2['assets']) {
  if (!design.playerSkin) return
  const asset = assets[design.playerSkin.assetId]
  const url = asset?.dataUrl
  if (asset?.mimeType !== 'image/png' || asset.pixelWidth !== TOKEN_SKIN_EDGE || asset.pixelHeight !== TOKEN_SKIN_EDGE
    || !url?.startsWith(pngPrefix) || url.length > pngPrefix.length + Math.ceil(skinLimitBytes / 3) * 4) {
    throw new Error('方块人工程缺少有效的 64 × 64 PNG 皮肤。')
  }
  checkSkinBytes(Uint8Array.from(atob(url.slice(pngPrefix.length)), c => c.charCodeAt(0)))
  await decodeSkinImage(url)
}

export async function decodeSkinImage(url: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = url
  try { await image.decode() } catch { throw new Error('无法读取这张皮肤 PNG。') }
  if (image.naturalWidth !== TOKEN_SKIN_EDGE || image.naturalHeight !== TOKEN_SKIN_EDGE) throw new Error(skinFormat)
  return image
}

export async function readPlayerSkin(blob: Blob, id: string): Promise<EmbeddedAssetV2> {
  if (blob.size > skinLimitBytes) throw new Error('请选择 256 KB 以内的皮肤 PNG。')
  const bytes = sanitizePngBytes(new Uint8Array(await blob.arrayBuffer()))
  checkSkinBytes(bytes)
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' })).catch(() => { throw new Error('无法读取这张皮肤 PNG。') })
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = TOKEN_SKIN_EDGE
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前浏览器无法保存皮肤。')
    context.drawImage(bitmap, 0, 0)
    return { id, mimeType: 'image/png', pixelWidth: TOKEN_SKIN_EDGE, pixelHeight: TOKEN_SKIN_EDGE, dataUrl: canvas.toDataURL('image/png') }
  } finally { bitmap.close() }
}

export async function loadSampleSkin(arms: TokenSkinArms, id: string) {
  const response = await fetch(import.meta.env.BASE_URL + 'assets/miniatures/wayfarer-skin-' + arms + '.png')
  if (!response.ok) throw new Error('无法载入示例皮肤。')
  return readPlayerSkin(await response.blob(), id)
}
