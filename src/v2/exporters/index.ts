import type { Object3D } from 'three'
import type { PackRegistry } from '../core/registry.js'
import type { WorldViewV2 } from '../core/world.js'
import { createEchoisBlueprintExporter } from './echois-exporter.js'
import { createGlbExporter } from './glb-exporter.js'
import { createScene3DJsonExporter } from './scene3d-exporter.js'
import { createUvttExporter } from './uvtt-exporter.js'

export * from './echois-exporter.js'
export * from './glb-exporter.js'
export * from './scene3d-exporter.js'
export * from './uvtt-exporter.js'

export interface ExporterHooks {
  getImagePngBase64?: (view: WorldViewV2) => Promise<string> | string
  getSceneRoot?: (view: WorldViewV2) => Object3D | null
}

export function registerDefaultExporters(registry: Pick<PackRegistry, 'registerExporter'>, hooks: ExporterHooks = {}): void {
  registry.registerExporter(createUvttExporter(hooks.getImagePngBase64))
  registry.registerExporter(createScene3DJsonExporter())
  if (hooks.getSceneRoot) registry.registerExporter(createGlbExporter(hooks.getSceneRoot))
  registry.registerExporter(createEchoisBlueprintExporter())
}
