import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, WorldStore, type PropV2 } from '@sceneweave/core'
import { planPropFill } from '@sceneweave/generators'
import { exportProjectArchiveV2, importProjectArchiveV2 } from '@sceneweave/storage'
import { visibleLayerView2D } from '@sceneweave/render-canvas2d'
import { buildScene3DBundle } from '../exporters/scene3d-exporter.js'
import { fillPlanOptions, fillSamples, fillTargets, presetSettings } from './fill-settings.js'
import { catalogProp } from './furniture.js'
import { getPropCatalogItem, PROP_CATALOG } from './prop-catalog.js'

const sample: PropV2 = {
  ...catalogProp(getPropCatalogItem('crate')!), id: 'original', floorId: 'ground', positionMm: { x: 2200, y: 2500 },
}

describe('fill recipe resolution', () => {
  it('chooses a useful layout from the target surface and allows every catalog entry on its own', () => {
    for (const theme of ['outdoor', 'indoor', 'cyberpunk'] as const) {
      const doc = createBlankWorld({ theme })
      const [target] = fillTargets(doc, filterWorldForAudience(doc, 'gm'))
      expect(target.defaultPreset).toBe(theme === 'outdoor' ? 'grove' : 'warehouse')
      const settings = presetSettings(target.defaultPreset)
      for (const { category } of PROP_CATALOG) {
        const { options } = fillPlanOptions({ ...settings, count: '1', entries: [{ category, weight: '1' }] }, target, new Map())
        const placed = planPropFill(doc, target, options!)
        expect(placed).toHaveLength(1)
        expect(placed[0].category).toEqual(category)
      }
    }
  })

  it('rechecks masks, layer visibility and private samples on every reuse', () => {
    const doc = createBlankWorld()
    doc.props = [{ ...sample, extras: { gm: 'note' } }, { ...sample, id: 'hidden', layerId: 'secret' }]
    doc.layers = [{ id: 'secret', visible: false, locked: false, name: '秘密', order: 0 }]
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'private', visibility: 'gm' })
    doc.privacyMasks = [{ id: 'mask', floorId: sample.floorId, preservePublicRooms: false,
      polygonMm: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }] }]
    const view = visibleLayerView2D(filterWorldForAudience(doc, 'gm'))
    const [outside, inside] = fillTargets(doc, view)
    const recipe = { ...presetSettings('warehouse'), entries: [{ sampleId: 'original', weight: '2' }] }
    const samples = fillSamples(doc, view, new Set(['hidden']), recipe)
    expect(samples.has('hidden')).toBe(false)
    expect(samples.get('original')?.item).not.toHaveProperty('extras')
    expect(fillPlanOptions(recipe, outside, samples).options).toBeUndefined()
    expect(fillPlanOptions(recipe, inside, samples).options?.items).toHaveLength(1)
    const player = filterWorldForAudience(doc, 'player')
    expect(fillTargets(doc, player)).toEqual([])
    expect(fillSamples(doc, player, new Set(), recipe).size).toBe(0)
    expect(fillPlanOptions(recipe, inside, new Map()).options).toBeUndefined()
  })

  it('copies the actual instance transforms and shares the embedded media in both archive and player bundle', async () => {
    const doc = createBlankWorld({ widthMm: 40_000, heightMm: 28_000 })
    const bytes = await readFile(new URL('../../../public/assets/models/crate.glb', import.meta.url))
    doc.assets.glb = { id: 'glb', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,' + bytes.toString('base64') }
    doc.assets.top = { id: 'top', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4m+n9HwAGCQKB2IKg4gAAAABJRU5ErkJggg==' }
    doc.assets.private = { ...doc.assets.top, id: 'private' }
    doc.props.push({ ...sample, modelAssetId: 'glb', textureAssetId: 'top', rotationDeg: 35, scale: 1.5 },
      { ...sample, id: 'gm', textureAssetId: 'private', visibility: 'gm' })
    const view = filterWorldForAudience(doc, 'gm')
    const [target] = fillTargets(doc, view)
    const settings = { ...presetSettings('warehouse'), count: '120', spacing: '0.325', min: '100', max: '100',
      entries: [{ sampleId: 'original', weight: '1' }] }
    const { options } = fillPlanOptions(settings, target, fillSamples(doc, view, new Set()))
    expect(options?.spacingMm).toBe(325)
    const store = new WorldStore(doc)
    const ids = store.addPropsBatch(planPropFill(doc, target, options!), { requireAll: true })
    expect(ids).toHaveLength(120)
    const loaded = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    expect(loaded).toEqual(store.getSnapshot())
    const bundle = buildScene3DBundle(filterWorldForAudience(loaded, 'player'))
    expect(bundle.assets).toEqual({ glb: doc.assets.glb, top: doc.assets.top })
    expect(bundle.props.map(p => p.id)).toEqual(['original', ...ids])
    for (const p of bundle.props) expect(p).toMatchObject({
      modelAssetId: 'glb', textureAssetId: 'top', scale: 1.5, yawRadians: 35 * (-Math.PI / 180),
    })
  })
})
