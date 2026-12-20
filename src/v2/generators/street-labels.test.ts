import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  collectMapLabels, filterWorldForAudience, mapLabelAnchor, parseWorldBlueprint, planStreetNumbers, WorldStore,
} from '@sceneweave/core'
import { createProjectStorage, exportProjectArchiveV2, importProjectArchiveV2 } from '@sceneweave/storage'
import { generateProceduralWorld } from './index.js'

function town() {
  return importProjectArchiveV2(readFileSync(new URL('../../../public/assets/home-scenes/projects/terraced.sceneweave2.zip', import.meta.url)))
}

it('numbers the 86 front doors of the featured sample and indexes the public signs in the selected area', () => {
  const world = town()
  const view = filterWorldForAudience(world, 'player')
  const labels = collectMapLabels(view)
  const homes = labels.filter(item => item.kind === 'room')
  expect(new Set(homes.map(item => item.address)).size).toBe(86)
  expect(homes.every(item => !!item.address)).toBe(true)
  expect(labels.some(item => item.name === '白鹭桥')).toBe(true)
  const inn = homes.find(item => item.name === '余烬酒馆')!
  expect(inn.address).toBe('河湾街-13')
  expect(collectMapLabels(view, { ...inn.positionMm, width: 1, height: 1 })).toEqual([inn])
  expect(planStreetNumbers(view)).toEqual([])
  expect(() => planStreetNumbers(filterWorldForAudience(world, 'gm'))).toThrow()
})

it('renames a street without rewriting its addresses and detaches them atomically on deletion', async () => {
  const world = town()
  const store = new WorldStore(world)
  const room = world.rooms.find(room => room.mapLabel?.name === '余烬酒馆')!
  const street = room.address!.streetId
  const read = () => collectMapLabels(filterWorldForAudience(store.getSnapshot(), 'player')).find(item => item.id === room.id)
  expect(store.updatePath(street, { mapLabel: { name: '河滨街' } })).toBe(true)
  expect(store.reversePathDirection(street)).toBe(true)
  expect(store.switchPack('modern-urban')).toBe(true)
  expect(store.deleteRoom(world.rooms[0].id)).toBe(true)
  expect(read()?.address).toBe('河滨街-13')
  expect(store.updateRoom(room.id, {
    name: '主持人工作名', mapLabel: { name: '渡口茶庄', offsetMm: { x: 300, y: -200 } },
    address: { streetId: street, number: '13甲' },
  })).toBe(true)
  expect(read()).toMatchObject({ name: '渡口茶庄', address: '河滨街-13甲' })
  const snapshot = store.getSnapshot()
  expect(importProjectArchiveV2(exportProjectArchiveV2(snapshot))).toEqual(snapshot)
  const storage = createProjectStorage()
  await storage.saveProject(snapshot)
  expect(await storage.loadProject(snapshot.id)).toEqual(snapshot)
  expect(store.deletePath(street)).toBe(true)
  expect(read()).toMatchObject({ name: '渡口茶庄', address: '' })
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toEqual(snapshot)
  expect(store.redo()).toBe(true)
  expect(read()?.address).toBe('')
})

it('keeps masked names, hidden streets and unpublished working names out of the player index and numbering', () => {
  const world = town()
  const inn = world.rooms.find(room => room.mapLabel?.name === '余烬酒馆')!
  const street = world.paths.find(path => path.id === inn.address!.streetId)!
  const { x, y } = mapLabelAnchor(inn)
  world.privacyMasks.push({ id: 'covered', floorId: inn.floorId, preservePublicRooms: false,
    polygonMm: [{ x: x - 100, y: y - 100 }, { x: x + 100, y: y - 100 }, { x: x + 100, y: y + 100 }, { x: x - 100, y: y + 100 }] })
  inn.mapLabel!.offsetMm = { x: 500, y: 0 }
  const view = filterWorldForAudience(world, 'player')
  expect(JSON.stringify(view)).not.toContain('余烬酒馆')
  expect(view.rooms.find(room => room.id === inn.id)?.address).toBeUndefined()
  expect(planStreetNumbers(view).some(item => item.roomId === inn.id)).toBe(false)
  expect(inn.mapLabel?.name).toBe('余烬酒馆')
  world.privacyMasks = []
  street.visibility = 'gm'
  expect(JSON.stringify(filterWorldForAudience(world, 'player'))).not.toContain('河湾街')
  inn.visibility = 'gm'
  expect(JSON.stringify(filterWorldForAudience(world, 'player'))).not.toContain('余烬酒馆')
  world.rooms.forEach(room => { delete room.address; delete room.mapLabel })
  expect(collectMapLabels(filterWorldForAudience(world, 'player')).some(item => item.kind === 'room')).toBe(false)
})

it('only proposes numbers for public exterior doors and applies the preview in one undoable change', () => {
  const world = generateProceduralWorld({ archetype: 'street', size: 'small', seed: 42 })
  expect(world.rooms.every(room => room.address)).toBe(true)
  const protectedRoom = world.rooms[0]
  for (const room of world.rooms.slice(1)) delete room.address
  world.rooms[1].visibility = 'gm'
  const door = world.walls.find(wall => wall.roomIds.includes(world.rooms[2].id)
    && wall.openings.some(item => item.kind === 'door'))!.openings.find(item => item.kind === 'door')!
  door.secret = true
  door.revealed = false
  const store = new WorldStore(world)
  const changes = planStreetNumbers(filterWorldForAudience(store.getSnapshot(), 'player'))
  expect(changes).toHaveLength(world.rooms.length - 3)
  expect(changes.some(item => world.rooms.slice(0, 3).some(room => room.id === item.roomId))).toBe(false)
  expect(store.assignStreetNumbers(changes)).toBe(true)
  expect(store.getSnapshot().rooms[0].address).toEqual(protectedRoom.address)
  expect(planStreetNumbers(filterWorldForAudience(store.getSnapshot(), 'player'))).toHaveLength(0)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toEqual(world)
  expect(store.redo()).toBe(true)
})

it('rejects invalid text, fractional offsets and addresses on another floor or a bridge', () => {
  const doc = town()
  const room = doc.rooms[0]
  const store = new WorldStore(doc)
  expect(store.updateRoom(room.id, { mapLabel: { name: '   ' } })).toBe(false)
  expect(store.updateRoom(room.id, { mapLabel: { name: '店铺', offsetMm: { x: .5, y: 10 } } })).toBe(false)
  expect(store.updateRoom(room.id, { address: { streetId: 'river-bridge', number: '1' } })).toBe(false)
  doc.floors.push({ ...doc.floors[0], id: 'upper', index: 1, elevationMm: 3000 })
  doc.paths.find(path => path.id === room.address!.streetId)!.floorId = 'upper'
  expect(() => parseWorldBlueprint(doc)).toThrow(/本层/)
})
