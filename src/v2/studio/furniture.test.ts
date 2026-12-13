import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { arrangeFurniture, furnitureForFloor, furnitureSets } from './furniture.js'

const center = { x: 3000, y: 3000 }
const set = furnitureSets[0]

describe('room furniture sets', () => {
  it('places rotated benches and table atomically and keeps each piece editable', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    const items = furnitureForFloor(set, filterWorldForAudience(before, 'gm'), center, 90)
    expect(items.map(item => item.positionMm)).toEqual([center, { x: 3800, y: 3000 }, { x: 2200, y: 3000 }])
    expect(items.every(item => item.rotationDeg === 90)).toBe(true)
    expect(store.addPropsBatch(items)).toHaveLength(3)
    const after = store.getSnapshot()
    expect(after.props).toHaveLength(3)
    store.undo()
    expect(store.getSnapshot()).toEqual(before)
    store.redo()
    expect(store.getSnapshot()).toEqual(after)
    expect(store.updateProp(after.props[0].id, { rotationDeg: 45 })).toBe(true)
    expect(store.getSnapshot().props[1]).toEqual(after.props[1])
  })

  it('guards whole sets against partial placement and protects a secret room', () => {
    const store = new WorldStore(createBlankWorld())
    store.addRoom({ floorId: 'ground', name: '库房', visibility: 'gm', floorMaterial: 'wood-floor',
      polygonMm: [{ x: 1000, y: 1000 }, { x: 5000, y: 1000 }, { x: 5000, y: 5000 }, { x: 1000, y: 5000 }] })
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    expect(() => furnitureForFloor(set, view, { x: 3000, y: 4900 }, 0)).toThrow('房间边界')
    expect(() => furnitureForFloor(set, view, { x: 500, y: 500 }, 45)).toThrow('地图范围')
    for (const group of furnitureSets) {
      const items = furnitureForFloor(group, view, center, 45)
      expect(items.every(item => item.roomId && item.visibility === 'gm')).toBe(true)
      expect(arrangeFurniture(group, center, 45).every(item => Number.isInteger(item.positionMm.x) && Number.isInteger(item.positionMm.y))).toBe(true)
      expect(store.addPropsBatch(items)).toHaveLength(group.parts.length)
    }
    expect(filterWorldForAudience(store.getSnapshot(), 'player').props).toEqual([])
  })
})
