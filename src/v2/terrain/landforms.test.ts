import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, WorldStore } from '@sceneweave/core'
import { describe, expect, it } from 'vitest'
import { decodeHeightfieldRle, sampleHeightfieldMm } from './heightfield.js'
import { beginTerrainLandformEdit } from './landforms.js'
import { beginTerrainStroke } from './sculpt.js'

function setup() {
  const doc = createBlankWorld({ theme: 'outdoor', widthMm: 14_000, heightMm: 12_000 })
  const store = new WorldStore(doc)
  const floor = () => store.getSnapshot().floors[0]
  return { store, floor, floorId: floor().id }
}

describe('editable terrain landforms', () => {
  it('moves and resizes a registered hill while preserving a later brush stroke, and records one undo', () => {
    const { store, floor, floorId } = setup()
    const centerMm = { x: 3000, y: 3000 }
    const paint = beginTerrainStroke(floor(), centerMm, { mode: 'raise', radiusMm: 2500, strengthMm: 1700 })
    const id = store.commitTerrainLandform(floorId, { heightfield: paint.draft, landform: paint.landform! })!
    expect(id).toEqual(expect.any(String))
    expect(floor().terrainLandforms?.[0].contribution.cols).toBeLessThan(paint.draft.cols)
    const later = beginTerrainStroke(floor(), { x: 2700, y: 3000 }, { mode: 'raise', radiusMm: 1250, strengthMm: 530 })
    store.setFloorHeightfield(floorId, later.draft)
    const before = store.getSnapshot()
    const stamp = floor().terrainLandforms![0]
    const change = beginTerrainLandformEdit(floor(), stamp)!
    expect(change({ centerMm, radiusMm: 2500, verticalMm: 0 })).toBeUndefined()
    const center = { x: 8500, y: 8000 }
    const edit = change({ centerMm: center, radiusMm: 3100, verticalMm: 330 })!
    expect(edit.landform).toMatchObject({ kind: 'hill', centerMm: center, radiusMm: 3100, heightMm: 2030 })
    expect(store.commitTerrainLandform(floorId, edit)).toBe(id)
    const terrain = floor().heightfield!
    expect(sampleHeightfieldMm(terrain, centerMm.x, centerMm.y)).toBeGreaterThan(0)
    expect(sampleHeightfieldMm(terrain, centerMm.x, centerMm.y)).toBeLessThan(540)
    expect(sampleHeightfieldMm(terrain, center.x, center.y)).toBeGreaterThan(1700)
    expect(store.commitTerrainLandform(floorId, edit)).toBeNull()
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(floor().terrainLandforms?.[0].centerMm).toEqual(center)
  })

  it('replays an absolute plateau over the destination and omits editing data from the player view', () => {
    const { store, floor, floorId } = setup()
    const hills = beginTerrainStroke(floor(), { x: 9500, y: 9500 }, { mode: 'raise', radiusMm: 2500, strengthMm: 4600 })
    store.setFloorHeightfield(floorId, hills.draft)
    const centerMm = { x: 3000, y: 3000 }
    const paint = beginTerrainStroke(floor(), centerMm,
      { mode: 'plateau', radiusMm: 2000, strengthMm: 900, targetElevationMm: 1250, hardness: .4 })
    const id = store.commitTerrainLandform(floorId, { heightfield: paint.draft, landform: paint.landform! })
    const nextCenter = { x: 9000, y: 9000 }
    const edit = beginTerrainLandformEdit(floor(), floor().terrainLandforms![0])!({
      centerMm: nextCenter, radiusMm: 2700, verticalMm: 200,
    })!
    expect(store.commitTerrainLandform(floorId, edit)).toBe(id)
    const field = floor().heightfield!
    expect(sampleHeightfieldMm(field, nextCenter.x, nextCenter.y)).toBe(1450)
    expect(sampleHeightfieldMm(field, centerMm.x, centerMm.y)).toBe(0)
    const saved = parseWorldBlueprint(JSON.parse(JSON.stringify(store.getSnapshot())))
    expect(saved.floors[0].terrainLandforms).toEqual(floor().terrainLandforms)
    const player = filterWorldForAudience(saved, 'player')
    expect(player.floor.terrainLandforms).toBeUndefined()
    expect(player.floor.heightfield).toEqual(field)

    store.setFloorHeightfield(floorId, undefined)
    expect(floor().terrainLandforms).toBeUndefined()
    expect(store.undo()).toBe(true)
    expect(floor().terrainLandforms?.[0].id).toBe(id)
  })

  it('retains legacy and freehand terrain without a synthetic stamp', () => {
    const { store, floor, floorId } = setup()
    const stroke = beginTerrainStroke(floor(), { x: 1500, y: 1500 }, { mode: 'raise', radiusMm: 1250, strengthMm: 900 })
    stroke.advance({ x: 6000, y: 2000 }, true)
    expect(stroke.landform).toBeUndefined()
    store.setFloorHeightfield(floorId, stroke.draft)
    expect(floor().terrainLandforms).toBeUndefined()
    expect(decodeHeightfieldRle(floor().heightfield!)).toEqual(decodeHeightfieldRle(stroke.draft))
  })
})
