import { createBlankWorld, filterWorldForAudience, layoutBuildingDetails, resolveBuildingProfile, WorldStore,
  type BuildingStoreys, type RoofSpecV2 } from '@sceneweave/core'
import { describe, expect, it } from 'vitest'
import { applyBuildingEdit, setRoomChimney } from './building-edit.js'

function row() {
  const world = createBlankWorld({ widthMm: 32_000, heightMm: 20_000, theme: 'indoor' })
  const store = new WorldStore(world)
  const floorId = world.floors[0].id
  const rect = (x: number) => [{ x, y: 3000 }, { x: x + 6000, y: 3000 }, { x: x + 6000, y: 9000 }, { x, y: 9000 }]
  const a = store.addRoom({ floorId, polygonMm: rect(3000) })!
  const b = store.addRoom({ floorId, polygonMm: rect(9000) })!
  const roof: RoofSpecV2 = { style: 'gable', material: 'terracotta', ridgeAxis: 'x', pitchDeg: 45, overhangMm: 220, hasChimney: true }
  for (const [roomId, storeys] of [[a.roomId, 4], [b.roomId, 3]] as const) {
    expect(store.updateRoomFrontage(roomId, { roof, roofTone: 'clay', wallStyle: 'tavern-masonry', storeys })).toBe(true)
  }
  const read = (roomId: string) => {
    const room = store.getSnapshot().rooms.find(item => item.id === roomId)!
    const building = store.getSnapshot().buildings.find(item => item.id === room.buildingId)!
    return { room, building, profile: resolveBuildingProfile(building, room) }
  }
  return { a, b, floorId, store, read }
}

describe('building edit commands for a legacy frontage', () => {
  it('adopts a detached legacy chimney without losing its authored position', () => {
    const world = createBlankWorld({ widthMm: 24_000, heightMm: 18_000, theme: 'indoor' })
    const store = new WorldStore(world)
    const point = { x: 5000, y: 2900 }
    const { roomId, buildingId } = store.addRoom({ floorId: world.floors[0].id, polygonMm: [
      { x: 2000, y: 1500 }, { x: 9500, y: 1500 }, { x: 9500, y: 5500 }, { x: 2000, y: 5500 },
    ] })!
    expect(store.updateBuildingRoof(buildingId, { hasChimney: true, chimneyPositionMm: point })).toBe(true)
    const read = () => ({ room: store.getSnapshot().rooms[0], building: store.getSnapshot().buildings[0] })
    const edit = (enabled: boolean) => {
      const { room, building } = read()
      return setRoomChimney(store, room, building, { enabled })
    }
    expect(edit(false)).toBe(true)
    expect(edit(true)).toBe(true)
    const { room, building } = read()
    expect(building.profile?.attachments?.chimney).toBe(true)
    expect(layoutBuildingDetails(filterWorldForAudience(store.getSnapshot(), 'gm'), room, building)
      .attachments.find(part => part.kind === 'chimney')?.positionMm).toEqual(point)
    expect(store.upsertBuildingAttachmentOverride(buildingId, { id: 'auto:chimney', kind: 'chimney', deleted: true }, roomId)).toBe(true)
    expect(edit(true)).toBe(true)
    expect(read().building.profile?.attachmentOverrides).toMatchObject([{ id: 'auto:chimney', deleted: false }])
  })

  it('edits the material, disables and restores a chimney for only the selected unit in one undo step each', () => {
    const { a, b, store, read } = row()
    const edit = (change: Parameters<typeof setRoomChimney>[3]) => {
      const { room, building } = read(b.roomId)
      return setRoomChimney(store, room, building, change)
    }
    const layout = (id: string) => {
      const { room, building } = read(id)
      return layoutBuildingDetails(filterWorldForAudience(store.getSnapshot(), 'gm'), room, building)
    }
    expect(read(a.roomId).building.id).toBe(read(b.roomId).building.id)
    expect(read(a.roomId).profile.attachmentOverrides).toBeUndefined()

    expect(edit({ style: 'brick' })).toBe(true)
    expect(layout(b.roomId).attachments.find(part => part.id === 'auto:chimney')?.style).toBe('brick')
    expect(layout(a.roomId).attachments.find(part => part.id === 'auto:chimney')?.style).toBeUndefined()
    const { room, building } = read(b.roomId)
    expect(applyBuildingEdit(store, room, building, { kind: 'attachment',
      item: { id: 'auto:chimney', kind: 'chimney', color: '#772244', deleted: true } })).toBe(true)
    expect(layout(b.roomId).attachments.some(detail => detail.kind === 'chimney')).toBe(false)
    const removed = store.getSnapshot()
    expect(edit({ enabled: false })).toBe(true)
    expect(read(b.roomId).room.frontage?.roof.hasChimney).toBe(false)
    expect(read(a.roomId).room.frontage?.roof.hasChimney).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(removed)
    expect(store.redo()).toBe(true)
    expect(edit({ enabled: true })).toBe(true)
    expect(layout(b.roomId).attachments.find(part => part.id === 'auto:chimney')).toMatchObject({ style: 'brick', color: '#772244' })
    expect(read(a.roomId).profile.attachmentOverrides).toBeUndefined()
    expect(store.undo()).toBe(true)
    expect(layout(b.roomId).attachments.some(detail => detail.kind === 'chimney')).toBe(false)
  })

  it('changes only the selected frontage and the actual height of its top segment after conversion', () => {
    const { a, b, store, read } = row()
    const set = (roomId: string, storeys: BuildingStoreys) => {
      const { room, building } = read(roomId)
      return applyBuildingEdit(store, room, building, { kind: 'storeys', storeys })
    }
    const upperA = store.promoteStoreyToInteriorFloor(a.roomId, 3)!
    const upperB = store.promoteStoreyToInteriorFloor(b.roomId, 2)!
    expect(upperA).toBeDefined()
    expect(upperB).toBeDefined()
    const before = store.getSnapshot()
    expect(set(a.roomId, 2)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(set(a.roomId, 3)).toBe(true)
    expect(read(a.roomId).room.frontage?.storeys).toBe(3)
    expect(read(a.roomId).profile.storeys).toBe(2)
    expect(read(upperA.roomId).profile.storeys).toBe(1)
    expect(read(b.roomId).room.frontage?.storeys).toBe(3)
    expect(read(upperB.roomId).profile.storeys).toBe(2)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    const reopened = new WorldStore(store.getSnapshot())
    const room = reopened.getSnapshot().rooms.find(item => item.id === upperA.roomId)!
    const building = reopened.getSnapshot().buildings.find(item => item.id === room.buildingId)!
    expect(resolveBuildingProfile(building, room).storeys).toBe(1)
    expect(set(b.roomId, 5)).toBe(true)
    expect(read(upperB.roomId).profile.storeys).toBe(4)
    expect(read(upperA.roomId).profile.storeys).toBe(1)
  })
})
