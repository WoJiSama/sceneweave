import { describe, expect, it } from 'vitest'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'

const point = (x: number, y: number) => ({ x, y })

function setup() {
  const doc = createBlankWorld({ theme: 'indoor', widthMm: 12_000, heightMm: 12_000 })
  const floorId = doc.floors[0].id
  const store = new WorldStore(doc, { expandFloorBounds: true })
  const add = (x1: number, y1: number, x2: number, y2: number, layerId?: string) =>
    store.addWall({ floorId, startMm: point(x1, y1), endMm: point(x2, y2), layerId })!
  const wall = (id: string) => store.getSnapshot().walls.find(item => item.id === id)!
  return { store, add, floorId, wall }
}

describe('independent wall joints', () => {
  it('splits at a millimetre control point, retains the original id and moves intact openings to the correct wall', () => {
    const { store, add, wall } = setup()
    const layer = store.addLayer('围墙')!
    const wallId = add(1000, 1500, 11000, 1500, layer)
    expect(store.updateWall(wallId, { style: 'timber-cabin', thicknessMm: 280, heightMm: 2700, blocksSight: false })).toBe(true)
    const door = store.addOpening(wallId, { kind: 'door', centerOffsetMm: 1800, widthMm: 900, state: 'open', hingeSide: 'right' })!
    const window = store.addOpening(wallId, { kind: 'window', centerOffsetMm: 7000, widthMm: 1050, style: 'arched', secret: true })!
    const before = store.getSnapshot()
    expect(store.insertWallJoint(wallId, point(2800, 1500))).toBe(false)
    expect(store.insertWallJoint(wallId, point(1100, 1500))).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.insertWallJoint(wallId, point(6100.8, 1550))).toBe(true)
    const after = store.getSnapshot()
    const added = after.walls.find(item => item.id !== wallId)!
    expect(wall(wallId).endMm).toEqual(point(6101, 1500))
    expect(wall(wallId).openings).toMatchObject([{ id: door, wallId, centerOffsetMm: 1800, widthMm: 900, state: 'open', hingeSide: 'right' }])
    expect(added).toMatchObject({ layerId: layer, style: 'timber-cabin', thicknessMm: 280, blocksSight: false, startMm: point(6101, 1500) })
    expect(added.openings).toMatchObject([{ id: window, wallId: added.id, centerOffsetMm: 1899, widthMm: 1050, style: 'arched', secret: true }])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
  })

  it('moves connected ends in one edit while preserving layers, floor bounds and opening widths', () => {
    const { store, add, wall, floorId } = setup()
    const layer = store.addLayer('支墙')!
    const a = add(1000, 1000, 5000, 1000)
    const b = add(5000, 1000, 8000, 4000, layer)
    const c = add(5000, 1000, 5000, 5000)
    const elevated = add(5000, 1000, 6000, 500)
    expect(store.updateWall(elevated, { elevationMm: 500 })).toBe(true)
    const otherFloor = store.addFloor({ name: '楼上', elevationMm: 2700 })!
    const upstairs = store.addWall({ floorId: otherFloor, startMm: point(5000, 1000), endMm: point(6500, 1400) })!
    const door = store.addOpening(a, { kind: 'door', centerOffsetMm: 2000, widthMm: 1100, hingeSide: 'left' })!
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const locked = store.getSnapshot()
    expect(store.moveWallJoint(a, 'end', point(4400, -750))).toBe(false)
    expect(store.getSnapshot()).toBe(locked)
    expect(store.updateLayer(layer, { locked: false })).toBe(true)
    const ready = store.getSnapshot()
    expect(store.moveWallJoint(a, 'end', point(1100, 1000))).toBe(false)
    expect(store.getSnapshot()).toBe(ready)
    expect(store.moveWallJoint(a, 'end', point(4400, -750))).toBe(true)
    expect(wall(a).endMm).toEqual(point(4400, -750))
    expect(wall(b)).toMatchObject({ startMm: point(4400, -750), layerId: layer })
    expect(wall(c).startMm).toEqual(point(4400, -750))
    expect(wall(elevated).startMm).toEqual(point(5000, 1000))
    expect(wall(upstairs).startMm).toEqual(point(5000, 1000))
    expect(wall(a).openings).toMatchObject([{ id: door, wallId: a, widthMm: 1100, hingeSide: 'left' }])
    expect(store.getSnapshot().floors.find(floor => floor.id === floorId)!.boundsMm.y).toBeLessThanOrEqual(-750)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(ready)
  })

  it('removes a bend, reprojects each opening and swaps the hinge reference on a reversed segment', () => {
    const { store, add, wall } = setup()
    const a = add(1000, 1500, 6000, 3000)
    const b = add(10500, 1500, 6000, 3000)
    const door = store.addOpening(a, { kind: 'door', centerOffsetMm: 2000, hingeSide: 'left', swingDirection: 'outward' })!
    const window = store.addOpening(b, { kind: 'window', centerOffsetMm: 1800, hingeSide: 'right' })!
    const before = store.getSnapshot()
    expect(store.removeWallJoint(a, 'end')).toBe(true)
    const after = store.getSnapshot()
    expect(wall(b)).toBeUndefined()
    expect(wall(a)).toMatchObject({ id: a, startMm: point(1000, 1500), endMm: point(10500, 1500) })
    expect(wall(a).openings[0]).toMatchObject({ id: door, wallId: a, hingeSide: 'left', swingDirection: 'outward' })
    expect(wall(a).openings[0].centerOffsetMm).toBeCloseTo(2000 * 5000 / Math.hypot(5000, 1500))
    expect(wall(a).openings[1]).toMatchObject({ id: window, wallId: a, hingeSide: 'left' })
    expect(wall(a).openings[1].centerOffsetMm).toBeCloseTo(9500 - 1800 * 4500 / Math.hypot(4500, 1500))
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
  })

  it('rejects branch deletion, reversed overlaps, mismatched wall finishes and edits to room walls', () => {
    const { store, add, wall, floorId } = setup()
    const a = add(1000, 1000, 5000, 1000)
    const b = add(5000, 1000, 8000, 1000)
    const c = add(5000, 1000, 5000, 5000)
    expect(store.removeWallJoint(a, 'end')).toBe(false)
    expect(store.moveWallJoint(a, 'end', point(9000, 1000))).toBe(false)
    expect(store.deleteWall(c)).toBe(true)
    expect(store.updateWall(b, { thicknessMm: 500 })).toBe(true)
    expect(store.removeWallJoint(a, 'end')).toBe(false)
    expect(wall(a).endMm).toEqual(point(5000, 1000))
    const room = store.addRoom({ floorId, polygonMm: [point(1200, 6000), point(4200, 6000), point(4200, 9000), point(1200, 9000)] })!
    const wallId = store.getSnapshot().walls.find(item => item.roomIds.includes(room.roomId))!.id
    expect(store.insertWallJoint(wallId, point(2500, 6000))).toBe(false)
    expect(store.moveWallJoint(wallId, 'start', point(1000, 6000))).toBe(false)
    expect(store.removeWallJoint(wallId, 'end')).toBe(false)
  })

  it('leaves both walls unchanged when their openings would overlap after merging a bend', () => {
    const { store, add } = setup()
    const a = add(1000, 1000, 6000, 6000)
    const b = add(6000, 6000, 11000, 1000)
    expect(store.addOpening(a, { kind: 'door', centerOffsetMm: 6500, widthMm: 1000 })).toBeTruthy()
    expect(store.addOpening(b, { kind: 'window', centerOffsetMm: 570, widthMm: 1000 })).toBeTruthy()
    const before = store.getSnapshot()
    expect(store.removeWallJoint(a, 'end')).toBe(false)
    expect(store.getSnapshot()).toBe(before)
  })
})
