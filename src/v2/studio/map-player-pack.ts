import { strToU8, zipSync, type Zippable } from 'fflate'
import { ARCHIVE_LIMITS, ExtensionRegistry, filterSceneForAudience, type WorldViewV2 } from '@sceneweave/core'
import { bindGeologyToView, geologyForView, prepareSpatialScene } from '@sceneweave/terrain'
import { renderWorldView2DToCanvas } from '@sceneweave/render-canvas2d'
import { selectMapScope, type MapArchiveScope, type MapArchiveSource } from '@sceneweave/storage'
import { defaultExtensions } from './extension-catalog.js'
import { StudioExtensionHost } from './extension-host.js'

export async function preparePlayerPack(storage: MapArchiveSource, scope: MapArchiveScope): Promise<WorldViewV2[]> {
  const { maps } = selectMapScope(await storage.listDirectory(), scope)
  const registry = new ExtensionRegistry()
  const host = new StudioExtensionHost(registry)
  host.setPlugins(defaultExtensions)
  const views: WorldViewV2[] = []
  try {
    let index = 0
    for (const item of maps) {
      const doc = await storage.loadProject(item.id)
      if (!doc) throw new Error('无法读取所选地图。')
      await host.ensureDocumentExtensionsReady(doc)
      const projected = filterSceneForAudience(doc, 'player', registry)
      const scene = projected.excavations.length || projected.floors.some(view => !!view.floor.surfaceHostFloorId)
        ? prepareSpatialScene(projected) : projected
      const floors = scene.floors.filter(view => scope.kind !== 'floor' || view.floor.id === scope.floorId)
      if (!floors.length) {
        if (scope.kind === 'floor') throw new Error('所选楼层不可用于玩家交付。')
        continue
      }
      index++
      for (const [level, view] of floors.entries()) {
        const page = { ...view, name: `地图 ${index}`, floor: { ...view.floor, name: `楼层 ${level + 1}` } }
        if (scene.excavations.length || view.floor.surfaceHostFloorId) bindGeologyToView(page, geologyForView(view))
        views.push(page)
      }
    }
  } finally {
    host.dispose()
  }
  return views
}

// Only flattened player images and neutral sequence numbers cross the delivery boundary.
export async function exportPlayerPack(views: readonly WorldViewV2[]): Promise<Uint8Array> {
  if (!views.length || views.some(view => view.audience !== 'player')) throw new Error('请选择玩家地图。')
  const entries: Zippable = {}
  const indexes = new Map<string, number>()
  const pages = []
  let bytes = 0
  for (const [i, view] of views.entries()) {
    if (!indexes.has(view.sourceId)) indexes.set(view.sourceId, indexes.size + 1)
    const filename = `maps/${String(i + 1).padStart(3, '0')}.png`
    const canvas = await renderWorldView2DToCanvas(view, { longEdgePx: 2048, showGrid: true })
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('无法生成玩家图片。')
    canvas.width = canvas.height = 0
    bytes += blob.size
    if (bytes > ARCHIVE_LIMITS.expandedBytes) throw new Error('玩家包过大，请分组交付。')
    entries[filename] = new Uint8Array(await blob.arrayBuffer())
    pages.push({ map: indexes.get(view.sourceId), image: filename })
  }
  entries['index.json'] = strToU8(JSON.stringify({ format: 'sceneweave-player', version: 1, pages }))
  return zipSync(entries, { level: 0 })
}
