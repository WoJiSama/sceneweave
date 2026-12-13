import { strToU8, zipSync, type Zippable } from 'fflate'
import { ARCHIVE_LIMITS, ExtensionRegistry, filterWorldForAudience, type WorldViewV2 } from '@sceneweave/core'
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
    for (const [index, item] of maps.entries()) {
      const doc = await storage.loadProject(item.id)
      if (!doc) throw new Error('无法读取所选地图。')
      await host.ensureDocumentExtensionsReady(doc)
      const floors = doc.floors.filter(floor => scope.kind !== 'floor' || floor.id === scope.floorId)
      if (!floors.length) throw new Error('所选楼层已被移除。')
      for (const [level, floor] of floors.entries()) {
        const view = filterWorldForAudience(doc, 'player', floor.id, registry)
        views.push({ ...view, name: `地图 ${index + 1}`, floor: { ...view.floor, name: `楼层 ${level + 1}` } })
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
