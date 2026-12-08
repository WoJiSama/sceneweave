import type { Object3D } from 'three'
import type { ExporterPlugin } from '../core/pack.js'
import type { WorldViewV2 } from '../core/world.js'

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

export function createGlbExporter(getSceneRoot: (view: WorldViewV2) => Object3D | null): ExporterPlugin {
  const extension = '.glb'
  return {
    id: 'glb', name: 'glTF Binary', extension,
    async exportView(view) {
      const root = getSceneRoot(view)
      if (!root) throw new Error('GLB export requires a scene root for the requested world view')
      return { filename: `${view.name}${extension}`, mimeType: 'model/gltf-binary', data: await exportThreeGroupToGlb(root) }
    },
  }
}
