import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, hasAbsolutePropElevation, parseWorldBlueprint, type PropV2,
} from '@sceneweave/core'
import { compileEditingSupportQuery, prepareSpatialScene } from './spatial-query.js'
import { waterSupportAt } from './water-support.js'

const rect = (x: number, y: number, x1: number, y1: number) => [{ x, y }, { x: x1, y }, { x: x1, y: y1 }, { x, y: y1 }]

function fixture() {
  const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
  const floorId = doc.floors[0].id
  const item: PropV2 = {
    id: 'vessel', name: 'Vessel', category: 'generic', positionMm: { x: 5000, y: 5000 },
    elevationMm: 900, waterDraftMm: 300, rotationDeg: 0, sizeMm: { width: 1600, depth: 2800, height: 1100 },
    floorId, layer: 'object', visibility: 'public', extras: {},
  }
  doc.props.push(item)
  const find = (prop = item, rise = 0, drop = 0, audience: 'gm' | 'player' = 'gm') => {
    const scene = prepareSpatialScene(filterSceneForAudience(doc, audience))
    return waterSupportAt(scene, compileEditingSupportQuery(scene), prop, rise, drop)
  }
  return { doc, floorId, item, find }
}

describe('water support', () => {
  it('uses absolute base plus draft and returns the actual sea level', () => {
    const { doc, item, find } = fixture()
    doc.environment.globalWaterLevelMm = 1200
    expect(find()).toMatchObject({ kind: 'water', pointMm: { ...item.positionMm, elevationMm: 1200 } })
    expect(find({ ...item, elevationMm: 901 }, 0, 1)).toBeDefined()
    expect(find({ ...item, elevationMm: 899 }, 1, 0)).toBeDefined()
    expect(find({ ...item, elevationMm: 901 })).toBeUndefined()
    expect(find({ ...item, elevationMm: 899 })).toBeUndefined()
    expect(find({ ...item, elevationMm: 1200, waterDraftMm: 0 })).toBeDefined()
    expect(find({ ...item, elevationMm: 1200, waterDraftMm: undefined })).toBeUndefined()
  })

  it('uses the local surface and rejects dry banks, shallow draft clearance and other liquids', () => {
    const { doc, floorId, item, find } = fixture()
    doc.terrainAreas.push({
      id: 'pool', floorId, kind: 'water', polygonMm: rect(3500, 3500, 6500, 6500), priority: 2, material: 'water-stream',
      elevationMm: 0, visibility: 'public', fluid: { mode: 'still', bank: 'open', liquid: 'water', surfaceElevationMm: 1200 },
    })
    expect(find()).toMatchObject({ kind: 'water', floorId, entityId: 'pool', pointMm: { elevationMm: 1200 } })
    expect(find({ ...item, positionMm: { x: 7000, y: 5000 } })).toBeUndefined()
    expect(find({ ...item, elevationMm: -100, waterDraftMm: 1300 })).toBeUndefined()
    doc.terrainAreas.at(-1)!.fluid!.liquid = 'lava'
    expect(find()).toBeUndefined()
  })

  it('honors audience visibility and disabled layers for local water', () => {
    const { doc, floorId, find, item } = fixture()
    doc.terrainAreas.push({
      id: 'pool', floorId, kind: 'water', polygonMm: rect(3500, 3500, 6500, 6500), priority: 2, material: 'water-stream',
      elevationMm: 0, visibility: 'gm', fluid: { mode: 'still', bank: 'open', liquid: 'water', surfaceElevationMm: 1200 },
    })
    expect(find()).toBeDefined()
    expect(find(item, 0, 0, 'player')).toBeUndefined()
    doc.layers = [{ id: 'pool-layer', name: 'Pool', order: 0, visible: false, locked: false }]
    Object.assign(doc.terrainAreas.at(-1)!, { visibility: 'public', layerId: 'pool-layer' })
    expect(find()).toBeUndefined()
  })

  it('rejects privacy covers, sealed rooms, and a sea level flush with dry ground', () => {
    const { doc, floorId, item, find } = fixture()
    doc.environment.globalWaterLevelMm = 1200
    doc.privacyMasks.push({ id: 'cover', floorId, preservePublicRooms: false,
      polygonMm: rect(3500, 3500, 6500, 6500), bottomElevationMm: 800, topElevationMm: 2200 })
    expect(find()).toBeDefined()
    expect(find(item, 0, 0, 'player')).toBeUndefined()
    doc.enclosures = [{
      id: 'pavilion', floorId, baseElevationMm: 0, rotationDeg: 0, centerMm: item.positionMm,
      shape: { kind: 'glass-pavilion', widthMm: 5000, depthMm: 4000, heightMm: 4200 },
      frame: 'minimal', sealMedium: true, visibility: 'public',
    }]
    expect(find()).toBeUndefined()
    doc.enclosures = []
    doc.environment.globalWaterLevelMm = 0
    expect(find({ ...item, elevationMm: 0, waterDraftMm: 0 })).toBeUndefined()
  })

  it('round-trips both zero and positive drafts and rejects invalid millimeters', () => {
    const { doc, item } = fixture()
    for (const draft of [0, 300]) {
      item.waterDraftMm = draft
      const restored = parseWorldBlueprint(JSON.parse(JSON.stringify(doc))).props[0]
      expect(restored.waterDraftMm).toBe(draft)
      expect(hasAbsolutePropElevation(restored)).toBe(true)
    }
    for (const draft of [-1, 1.5]) {
      item.waterDraftMm = draft
      expect(() => parseWorldBlueprint(doc)).toThrow()
    }
  })
})
