import { MINIATURE_ID, sha256Bytes, type EmbeddedAssetV2, type MapTokenPoseV2, type TokenDesign, type WorldDocumentV2 } from '@sceneweave/core'
import type { StoredMiniature } from '@sceneweave/storage'
import { readDataUrl } from '../underlay-import.js'

async function loadMiniatureExportTools() {
  const [{ loadMapTokenBaker }, { exportThreeGroupToGlb }] = await Promise.all([
    import('@sceneweave/render-three'), import('@sceneweave/exporters/glb'),
  ])
  return { ...(await loadMapTokenBaker()), exportThreeGroupToGlb }
}

export async function exportWorkshopMiniatureGlb(design: TokenDesign, skin?: HTMLImageElement, base?: HTMLImageElement) {
  const { bakeCurrentMiniatureGlb, exportThreeGroupToGlb } = await loadMiniatureExportTools()
  return bakeCurrentMiniatureGlb(design, { skin, base }, exportThreeGroupToGlb)
}

export async function prepareMapMiniature(
  doc: WorldDocumentV2, skin?: HTMLImageElement, base?: HTMLImageElement,
): Promise<Omit<StoredMiniature, 'id'>> {
  const { bakeMapToken, exportThreeGroupToGlb } = await loadMiniatureExportTools()
  const design = doc.extensions![MINIATURE_ID] as TokenDesign
  const sourceAssets = Object.fromEntries([design.playerSkin?.assetId, design.baseStyle?.textureAssetId]
    .flatMap(id => id && Object.hasOwn(doc.assets, id) ? [[id, doc.assets[id]]] : []))
  const baked = await bakeMapToken(design, { skin, base }, exportThreeGroupToGlb)
  const assets = new Map<string, EmbeddedAssetV2>()
  const poses: MapTokenPoseV2[] = []
  for (const entry of baked) {
    const texBytes = new Uint8Array(await entry.png.arrayBuffer())
    const textureAssetId = `miniature-image-${sha256Bytes(texBytes)}`
    const modelAssetId = `miniature-model-${sha256Bytes(entry.glb)}`
    if (!assets.has(textureAssetId)) {
      assets.set(textureAssetId, { id: textureAssetId, mimeType: 'image/png', dataUrl: await readDataUrl(entry.png),
        pixelWidth: entry.widthPx, pixelHeight: entry.heightPx })
    }
    if (!assets.has(modelAssetId)) {
      const blob = new Blob([new Uint8Array(entry.glb)], { type: 'model/gltf-binary' })
      assets.set(modelAssetId, { id: modelAssetId, mimeType: 'model/gltf-binary', dataUrl: await readDataUrl(blob) })
    }
    poses.push({ id: entry.pose.id, name: entry.pose.name, modelAssetId, textureAssetId, sizeMm: entry.sizeMm })
  }
  return { name: doc.name, design, sourceAssets, assets: [...assets.values()],
    appearance: { poseId: design.activePose, poses, ...(design.base !== 'none' && { baseFootprintMm: design.footprintMm }) } }
}
