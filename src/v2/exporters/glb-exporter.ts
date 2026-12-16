import type { BufferGeometry, Object3D } from 'three'

const helperNames = new Set(['sky-dome', 'selection-ring', 'water-selection', 'weather-rain', 'weather-snow', 'gm-privacy-overlay'])

function isRenderHelper(node: Object3D): boolean {
  return ('isLight' in node && node.isLight === true) || ('isSky' in node && node.isSky === true)
    || node.type === 'Sky' || helperNames.has(node.name)
}

export async function exportThreeGroupToGlb(root: Object3D): Promise<Uint8Array> {
  const [{ GLTFExporter }, { clone }, { Mesh, Scene }] = await Promise.all([
    import('three/addons/exporters/GLTFExporter.js'),
    import('three/addons/utils/SkeletonUtils.js'),
    import('three'),
  ])
  // Clone the hierarchy with remapped skeletons while sharing its mesh resources.
  const exportRoot = root.visible && !isRenderHelper(root) ? clone(root) : new Scene()
  const helpers: Object3D[] = []
  const staticGeometry = new Set<BufferGeometry>()
  exportRoot.traverse(node => {
    if (isRenderHelper(node)) helpers.push(node)
    if (node.userData.fluidDecoration) node.visible = true
    if (node instanceof Mesh) {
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
    }
    node.userData = {}
  })
  for (const node of helpers) node.removeFromParent()

  try {
    const result = await new GLTFExporter().parseAsync(exportRoot, { binary: true, onlyVisible: true })
    if (!(result instanceof ArrayBuffer)) throw new Error('GLTFExporter did not return a binary GLB')
    return new Uint8Array(result)
  } finally {
    for (const geometry of staticGeometry) geometry.dispose()
  }
}

export { createGlbExporter } from './glb-plugin.js'
