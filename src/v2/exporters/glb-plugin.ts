import type { ExporterPlugin, WorldViewV2 } from '@sceneweave/core'
import type { Object3D } from 'three'

export async function exportThreeGroupToGlb(root: Object3D): Promise<Uint8Array> {
  const glb = await import('./glb-exporter.js')
  return glb.exportThreeGroupToGlb(root)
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
