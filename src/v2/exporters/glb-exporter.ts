import type { BufferGeometry, Material, Object3D } from 'three'
import { indexStaticGeometry, normalizeExportNormals } from './glb-index.js'
import { exportTextures } from './glb-textures.js'
import { packStaticGlb } from './glb-packing.js'
import type { StaticGlbOptions } from './glb-plugin.js'

const helperNames = new Set(['sky-dome', 'selection-ring', 'water-selection', 'weather-rain', 'weather-snow', 'gm-privacy-overlay'])

function isRenderHelper(node: Object3D): boolean {
  return ('isLight' in node && node.isLight === true) || ('isSky' in node && node.isSky === true)
    || node.type === 'Sky' || helperNames.has(node.name) || node.userData.lightProxy === true
    || node.userData.exportExclude === true || node.userData.viewportOnly === true || node.userData.hideInStaticExport === true
}

export async function exportThreeGroupToGlb(root: Object3D, options: StaticGlbOptions = {}): Promise<Uint8Array> {
  const [{ GLTFExporter }, { clone }, three] = await Promise.all([
    import('three/addons/exporters/GLTFExporter.js'),
    import('three/addons/utils/SkeletonUtils.js'),
    import('three'),
  ])
  const { Mesh, Scene } = three
  // Clone the hierarchy with remapped skeletons while sharing its mesh resources.
  let exportRoot = root.visible && !isRenderHelper(root) ? clone(root) : new Scene()
  let coverMaterial: Material | undefined
  const helpers: Object3D[] = []
  const staticGeometry = new Set<BufferGeometry>()
  const textures = exportTextures(!!options.compact)
  const indexed = new Map<BufferGeometry, BufferGeometry>()
  function prepareNode(node: Object3D) {
    if (node instanceof Mesh) {
      node.material = Array.isArray(node.material) ? node.material.map(textures.prepare) : textures.prepare(node.material)
      // Playable water and distant extensions use the same flow attributes.
      // Keep baked colours, terrain UVs and PBR materials on the static mesh.
      const water = node.geometry.hasAttribute('fluidControl')
      if (water || node.geometry.hasAttribute('naturalShoulder') || node.geometry.hasAttribute('naturalRoadEdge')) {
        const geometry = node.geometry.clone()
        node.geometry = geometry
        staticGeometry.add(geometry)
        geometry.deleteAttribute('naturalShoulder')
        geometry.deleteAttribute('naturalRoadEdge')
        if (water) {
          // Untextured water uses UVs only for the flow direction and distance.
          const materials = Array.isArray(node.material) ? node.material : [node.material]
          if (!materials.some(material => material.map)) geometry.deleteAttribute('uv')
          for (const key of Object.keys(geometry.attributes)) if (key.startsWith('fluid')) geometry.deleteAttribute(key)
        }
      }
      if (!indexed.has(node.geometry)) {
        const result = indexStaticGeometry(node.geometry)
        if (result) staticGeometry.add(result)
        const normalized = normalizeExportNormals(result ?? node.geometry)
        if (normalized) staticGeometry.add(normalized)
        indexed.set(node.geometry, normalized ?? result ?? node.geometry)
      }
      node.geometry = indexed.get(node.geometry)!
    }
    node.userData = {}
  }

  try {
    if (options.playerMasks?.length) {
      const { redactMaskedGeometry } = await import('./glb-privacy.js')
      const cover = redactMaskedGeometry(exportRoot, options.playerMasks, staticGeometry)
      if (cover) {
        coverMaterial = cover.material
        exportRoot = new Scene().add(exportRoot, cover)
      }
    }
    exportRoot.traverse(node => {
      if (isRenderHelper(node)) helpers.push(node)
      else if (node.userData.fluidDecoration) node.visible = true
    })
    for (const node of helpers) node.removeFromParent()
    exportRoot.traverseVisible(prepareNode)
    const result = await new GLTFExporter().parseAsync(exportRoot, {
      binary: true, onlyVisible: true, maxTextureSize: options.compact ? 512 : Infinity,
    })
    if (!(result instanceof ArrayBuffer)) throw new Error('GLTFExporter did not return a binary GLB')
    return packStaticGlb(result, options)
  } finally {
    coverMaterial?.dispose()
    textures.dispose()
    for (const geometry of staticGeometry) geometry.dispose()
  }
}

export { createGlbExporter } from './glb-plugin.js'
