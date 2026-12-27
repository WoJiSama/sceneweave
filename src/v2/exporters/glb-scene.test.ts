import { expect, it } from 'vitest'
import { createBlankWorld, filterSceneForAudience, filterWorldForAudience } from '@sceneweave/core'
import { prepareStaticGlbExport } from './glb-scene.js'

it('always requests a high-quality static scene even for a single filtered floor', () => {
  const doc = createBlankWorld()
  const floorId = doc.floors[0].id
  doc.environment.globalWaterLevelMm = 1500
  const shelter = {
    floorId, baseElevationMm: 0, centerMm: { x: 4000, y: 4000 }, rotationDeg: 0,
    sealMedium: true, frame: 'minimal',
    shape: { kind: 'glass-pavilion', widthMm: 3000, depthMm: 2000, heightMm: 2500 },
  } as const
  doc.enclosures = [{ ...shelter, id: 'public-glass', visibility: 'public' },
    { ...shelter, id: 'private-glass', visibility: 'gm' }]
  const view = filterWorldForAudience(doc, 'player')
  const context = prepareStaticGlbExport(view)
  expect(context.engineOptions).toEqual({ quality: 'high', automaticQuality: false, staticExport: true })
  expect(context.spatial).toMatchObject({ composition: 'single', staticExport: true })
  expect(context.spatial.scene.floors).toEqual([view])
  expect(context.spatial.scene.environment.globalWaterLevelMm).toBe(1500)
  expect(context.spatial.scene.enclosures.map(item => item.id)).toEqual(['public-glass'])
})

it('requires one projected audience across every storey of a whole-world export', () => {
  const doc = createBlankWorld()
  doc.floors.push({ ...doc.floors[0], id: 'upper', elevationMm: 3000, index: 1 })
  const view = filterWorldForAudience(doc, 'player')
  const scene = filterSceneForAudience(doc, 'player')
  const context = prepareStaticGlbExport(view, scene, true)
  expect(context.spatial).toEqual({ composition: 'world', scene, staticExport: true })
  expect(context.views).toBe(scene.floors)
  expect(context.playerMasks).toBe(scene.privacyVolumes)
  expect(() => prepareStaticGlbExport(view, undefined, true)).toThrow('整景')
  expect(() => prepareStaticGlbExport(view, { ...scene, floors: [filterWorldForAudience(doc, 'gm')] }, true)).toThrow('受众')
  expect(() => prepareStaticGlbExport(view, filterSceneForAudience({ ...doc, id: 'another-project' }, 'player'))).toThrow('受众')
})
