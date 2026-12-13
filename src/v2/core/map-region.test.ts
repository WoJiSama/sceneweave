import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, serializeWorldBlueprint, WorldStore } from './index.js'

const boundsMm = { x: 5000, y: 1000, width: 6000, height: 4000 }
const input = { name: '王城内秘密库房', floorId: 'ground', boundsMm }

describe('GM framing regions', () => {
  it('persists the crop without changing world geometry, grid or audience views', () => {
    const store = new WorldStore(createBlankWorld())
    const initial = store.getSnapshot()
    const id = store.saveMapRegion(input)!
    expect(id).toBeTruthy()
    const saved = store.getSnapshot()
    expect(saved).toEqual({ ...initial, regions: [{ ...input, id }] })
    expect(parseWorldBlueprint(serializeWorldBlueprint(saved))).toEqual(saved)
    for (const audience of ['gm', 'player'] as const) {
      expect(filterWorldForAudience(saved, audience)).toEqual(filterWorldForAudience(initial, audience))
    }
    const next = { ...input, id, name: '缩小取景', boundsMm: { ...boundsMm, height: 1500 } }
    expect(store.saveMapRegion(next)).toBe(id)
    expect(store.getSnapshot().regions).toEqual([next])
    expect(store.deleteMapRegion(id)).toBe(true)
    store.undo()
    expect(store.getSnapshot().regions).toEqual([next])
    store.undo()
    expect(store.getSnapshot()).toEqual(saved)
    store.undo()
    expect(store.getSnapshot()).toEqual(initial)
    store.redo()
    expect(store.getSnapshot()).toEqual(saved)
  })

  it('rejects bad selections, duplicate identifiers, missing floors and edits to removed regions', () => {
    const store = new WorldStore(createBlankWorld())
    for (const attempt of [{ name: '  ' }, { id: 'missing' }, { floorId: 'removed' },
      ...[{ x: -1 }, { y: -1 }, { height: 0 }, { width: 0.4 }, { width: 20000 }, { height: Number.MAX_SAFE_INTEGER }]
        .map(patch => ({ boundsMm: { ...boundsMm, ...patch } }))]) {
      expect(store.saveMapRegion({ ...input, ...attempt })).toBeNull()
    }
    expect(store.canUndo()).toBe(false)
    const region = { ...input, id: 'a' }
    expect(() => parseWorldBlueprint({ ...store.getSnapshot(), regions: [region, region] })).toThrow()
  })

  it('removes only the bookmarks on the deleted floor and restores them with it', () => {
    const store = new WorldStore(createBlankWorld())
    const upper = store.addFloor({ name: '楼上' })!
    store.saveMapRegion(input)
    store.saveMapRegion({ ...input, floorId: upper })
    const saved = store.getSnapshot()
    expect(saved.regions).toHaveLength(2)
    expect(store.deleteFloor(upper)).toBe(true)
    expect(store.getSnapshot().regions).toEqual(saved.regions!.slice(0, 1))
    store.undo()
    expect(store.getSnapshot()).toEqual(saved)
  })
})
