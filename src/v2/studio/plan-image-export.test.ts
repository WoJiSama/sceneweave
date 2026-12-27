import { describe, expect, it } from 'vitest'
import { createBlankWorld, defaultPlanViewSliceConfig, type PointMm } from '@sceneweave/core'
import { planImageLabels, resolvePlanImageSlice } from './plan-image-export.js'
import { projectForExport } from './spatial-scene.js'

function rectangle(x: number, y: number, size: number): PointMm[] {
  return [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }]
}

function multilevelPlan() {
  const doc = createBlankWorld({ theme: 'indoor' })
  const [ground] = doc.floors
  doc.floors.push(
    { ...ground, id: 'deck', index: 1, name: 'Public deck', elevationMm: 12000, terrainDomain: 'none' },
    { ...ground, id: 'private-roof', index: 2, name: 'Hidden roof', elevationMm: 29000, visibility: 'gm', terrainDomain: 'none' },
  )
  doc.excavations = [{
    id: 'private-vault', floorId: ground.id, terrainFloorId: ground.id, visibility: 'gm',
    polygonMm: rectangle(3000, 3000, 5000), bottomElevationMm: -4100, clearHeightMm: 3000,
  }]
  const [material] = doc.terrainAreas
  doc.terrainAreas = [
    { ...material, id: 'under-deck', polygonMm: rectangle(3500, 3500, 1250), mapLabel: { name: 'Covered label' } },
    { ...material, id: 'open-yard', polygonMm: rectangle(10000, 10000, 1250), mapLabel: { name: 'Open label' } },
    { ...material, id: 'deck-area', floorId: 'deck', elevationMm: 12000,
      polygonMm: rectangle(2800, 2800, 3000), mapLabel: { name: 'Upper label' } },
    { ...material, id: 'private-area', floorId: 'private-roof', elevationMm: 29000,
      polygonMm: rectangle(7200, 2500, 3500), mapLabel: { name: 'Private label' } },
  ]
  doc.environment.globalWaterLevelMm = 34000
  return doc
}

describe('publication of a plan image', () => {
  it('recomputes automatic height after removing private levels and the editor’s chosen secret space', () => {
    const doc = multilevelPlan()
    const gm = projectForExport(doc, 'gm', 'ground', true)
    const player = projectForExport(doc, 'player', 'ground', true)
    const config = { ...defaultPlanViewSliceConfig(), aboveCue: 'outline' as const }
    const secret = resolvePlanImageSlice(gm.view, gm.scene!, config, 'private-vault', false)
    const published = resolvePlanImageSlice(player.view, player.scene!, config, 'private-vault', false)
    expect(secret).toMatchObject({ elevationMm: -2000, config: { aboveCue: 'none' } })
    expect(published).toMatchObject({ elevationMm: 2800, displayFloorId: 'ground', showOcean: false })
    expect(published.layers.map(layer => layer.role)).toEqual(['active', 'hidden'])
    expect(JSON.stringify(published)).not.toMatch(/private-vault|private-roof|Hidden roof|Private label/)
    expect(() => resolvePlanImageSlice(player.view, gm.scene!, config, undefined, false)).toThrow(/受众/)
  })

  it('preserves manual height in a visible export and confines the legend to visible, unoccluded labels', () => {
    const { view, scene } = projectForExport(multilevelPlan(), 'player', 'ground', true)
    const config = { ...defaultPlanViewSliceConfig(), elevationMm: 34000 }
    const published = resolvePlanImageSlice(view, scene!, config, undefined, false)
    expect(published).toMatchObject({ elevationMm: 34000, showOcean: true, hasUpperSolids: true })
    expect(planImageLabels(view, view.boundsMm, published).map(label => label.name)).toEqual(['Upper label', 'Open label'])
  })

  it('recovers the active floor at its automatic height when explicitly exporting only that layer', () => {
    const { view, scene } = projectForExport(multilevelPlan(), 'player', 'deck', true)
    const config = { ...defaultPlanViewSliceConfig(), elevationMm: -4400 }
    expect(resolvePlanImageSlice(view, scene!, config, undefined, false).displayFloorId).toBeUndefined()
    const isolated = resolvePlanImageSlice(view, scene!, config, undefined, true)
    expect(isolated).toMatchObject({ displayFloorId: 'deck', config: { elevationMm: 'auto', belowMode: 'none' } })
    expect(isolated.layers.map(layer => layer.role)).toEqual(['hidden', 'active'])
  })
})
