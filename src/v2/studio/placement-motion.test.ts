import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { placementMotion } from './placement-motion.js'

function addRoom(store: WorldStore, x: number) {
  return store.addRoom({ floorId: 'ground', polygonMm: [
    { x, y: 1000 }, { x: x + 3000, y: 1000 }, { x: x + 3000, y: 5000 }, { x, y: 5000 },
  ] })!
}

describe('placement motion', () => {
  it('groups the new roof, walls and floor, leaves the neighbour fixed and settles after a short stagger', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 30000, heightMm: 10000 }))
    const older = addRoom(store, 1000)
    const before = store.getSnapshot()
    const a = addRoom(store, 4000), b = addRoom(store, 10000)
    const doc = store.getSnapshot()
    const view = filterWorldForAudience(doc, 'gm')
    const shared = view.walls.find(wall => wall.roomIds.length === 2)!
    const outer = view.walls.find(wall => wall.roomIds.length === 1 && wall.roomIds.includes(a.roomId))!
    const sample = placementMotion(before, view)!
    const frame = sample(7000)!
    expect(frame.has(older.roomId)).toBe(false)
    expect(frame.has(older.buildingId)).toBe(false)
    expect(frame.has(shared.id)).toBe(false)
    expect(frame.has(a.buildingId)).toBe(false)
    expect(frame.get(b.roomId)).toBe(frame.get(b.buildingId))
    expect(frame.get(a.roomId)).toBe(frame.get(outer.id))
    expect(frame.get(a.roomId)).toMatchObject({ xMm: 5500, yMm: 3000, baseMm: 0 })
    sample(7030)
    expect(frame.get(a.roomId)!.scale).toBeGreaterThan(frame.get(b.roomId)!.scale)
    sample(7180)
    expect(frame.get(a.roomId)!.heightScale).toBeGreaterThan(1)
    sample(7300)
    expect(frame.get(a.roomId)!.heightScale).toBe(1)
    expect(sample(7340)).toBeUndefined()
    expect(store.getSnapshot()).toBe(doc)
    expect(placementMotion(doc, view)).toBeUndefined()
    expect(placementMotion(before, filterWorldForAudience(doc, 'player'))).toBeUndefined()
    expect(placementMotion(before, { ...view, sourceId: 'another' })).toBeUndefined()
  })
})
