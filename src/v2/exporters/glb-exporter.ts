import type { Object3D } from 'three'

const helperNames = new Set(['sky-dome', 'selection-ring', 'weather-rain', 'weather-snow', 'gm-privacy-overlay'])

function isRenderHelper(node: Object3D): boolean {
  return ('isLight' in node && node.isLight === true) || ('isSky' in node && node.isSky === true)
    || node.type === 'Sky' || helperNames.has(node.name)
}

export async function exportThreeGroupToGlb(root: Object3D): Promise<Uint8Array> {
  const [{ GLTFExporter }, { clone }, { Scene }] = await Promise.all([
    import('three/addons/exporters/GLTFExporter.js'),
    import('three/addons/utils/SkeletonUtils.js'),
    import('three'),
  ])
  // Clone the hierarchy with remapped skeletons while sharing its mesh resources.
  const exportRoot = root.visible && !isRenderHelper(root) ? clone(root) : new Scene()
  const helpers: Object3D[] = []
  exportRoot.traverse(node => {
    if (isRenderHelper(node)) helpers.push(node)
    node.userData = {}
  })
  for (const node of helpers) node.removeFromParent()

  const result = await new GLTFExporter().parseAsync(exportRoot, { binary: true, onlyVisible: true })
  if (!(result instanceof ArrayBuffer)) throw new Error('GLTFExporter did not return a binary GLB')
  return new Uint8Array(result)
}

export { createGlbExporter } from './glb-plugin.js'
