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
  const staticWater = new Set<BufferGeometry>()
  exportRoot.traverse(node => {
    if (isRenderHelper(node)) helpers.push(node)
    if (node.userData.fluidDecoration) node.visible = true
    if (node instanceof Mesh && node.name === 'water-surface' && node.geometry.hasAttribute('fluidControl')) {
      // The baked colours and PBR material travel with the model. UV flow and wake fields only serve the viewport.
      node.geometry = node.geometry.clone()
      staticWater.add(node.geometry)
      // The live surface's UVs encode longitudinal and lateral flow, not a material texture.
      if (!node.material.map) node.geometry.deleteAttribute('uv')
      for (const key of Object.keys(node.geometry.attributes)) if (key.startsWith('fluid')) node.geometry.deleteAttribute(key)
    }
    node.userData = {}
  })
  for (const node of helpers) node.removeFromParent()

  try {
    const result = await new GLTFExporter().parseAsync(exportRoot, { binary: true, onlyVisible: true })
    if (!(result instanceof ArrayBuffer)) throw new Error('GLTFExporter did not return a binary GLB')
    return new Uint8Array(result)
  } finally {
    for (const geometry of staticWater) geometry.dispose()
  }
}

export { createGlbExporter } from './glb-plugin.js'
