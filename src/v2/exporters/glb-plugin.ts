import type { ExporterPlugin, ResolvedMaskVolumeV2, WorldViewV2 } from '@sceneweave/core'
import type { Object3D } from 'three'

export interface StaticGlbOptions {
  /** Absolute world millimetres. The root is expressed in world metres. */
  playerMasks?: readonly ResolvedMaskVolumeV2[]
  /** Opt in to Meshopt and reduced-size texture maps. Other exports stay lossless. */
  compact?: boolean
}

export async function exportThreeGroupToGlb(root: Object3D, options?: StaticGlbOptions): Promise<Uint8Array> {
  const glb = await import('./glb-exporter.js')
  return glb.exportThreeGroupToGlb(root, options)
}

export function createGlbExporter(getSceneRoot: (view: WorldViewV2) => Object3D | null): ExporterPlugin {
  const extension = '.glb'
  return {
    id: 'glb', name: 'glTF Binary', extension,
    async exportView(view) {
      const root = getSceneRoot(view)
      if (!root) throw new Error('GLB export requires a scene root for the requested world view')
      const playerMasks = view.audience === 'player' ? view.privacyVolumes : undefined
      return { filename: `${view.name}${extension}`, mimeType: 'model/gltf-binary', data: await exportThreeGroupToGlb(root, { playerMasks }) }
    },
  }
}
