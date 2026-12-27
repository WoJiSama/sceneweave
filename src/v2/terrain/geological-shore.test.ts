import { expect, it } from 'vitest'
import { createBlankWorld, createGroundSamplerMm, filterWorldForAudience, type TerrainAreaV2 } from '@sceneweave/core'
import { createFluidField, geologicalShores } from './fluid.js'
import { gradeGeologicalShore } from './geological-shore.js'

function water(id: string, x: number, bank: 'masonry' | 'soil' | 'open'): TerrainAreaV2 {
  return { id, kind: 'water', priority: 1, visibility: 'public', floorId: 'ground', elevationMm: -300,
    polygonMm: [{ x, y: 2000 }, { x: x + 2400, y: 2000 }, { x: x + 2400, y: 6000 }, { x, y: 6000 }],
    material: 'water-stream', fluid: { liquid: 'water', mode: 'still', bank, surfaceElevationMm: -120 } }
}

it.each(['gm', 'player'] as const)('matches visible and protected edges of the complete %s fluid field', audience => {
  const doc = createBlankWorld()
  const hidden = { ...water('secret', 3000, 'soil'), visibility: 'gm' as const }
  doc.terrainAreas.push(water('pond', 1500, 'soil'), hidden, water('stone', 5200, 'masonry'), water('open', 7500, 'open'))
  doc.privacyMasks.push({ id: 'mask', floorId: 'ground', polygonMm: water('mask', 6000, 'open').polygonMm, preservePublicRooms: false })
  const view = filterWorldForAudience(doc, audience)
  const field = createFluidField(view)
  const expected = field.areas.flatMap(area => {
    const profile = field.profile(area)!
    return profile.boundaries.filter(edge => edge.visible).map(({ startMm, endMm, outward, lengthMm, kind, hard }) => ({
      area, level: profile.surfaceElevationMm, segment: { startMm, endMm, outward, lengthMm, kind, hard },
    }))
  })
  expect(geologicalShores(view)).toEqual(expected)
  expect(gradeGeologicalShore(view, createGroundSamplerMm(view))).toBeDefined()
})

it('skips grading only when there is no soft bank with positive water depth', () => {
  const doc = createBlankWorld()
  doc.terrainAreas.push(water('stone', 1000, 'masonry'), { ...water('dry', 5000, 'soil'), elevationMm: -120 })
  const view = filterWorldForAudience(doc, 'gm')
  expect(gradeGeologicalShore(view, createGroundSamplerMm(view))).toBeUndefined()
  doc.terrainAreas.push(water('pond', 8000, 'soil'))
  const wet = filterWorldForAudience(doc, 'gm')
  expect(gradeGeologicalShore(wet, createGroundSamplerMm(wet))).toBeDefined()
})
