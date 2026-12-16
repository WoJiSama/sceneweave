import { expect, it } from 'vitest'
import { createBlankWorld, WorldStore } from '@sceneweave/core'
import { planDistrict, resizeDistrict } from '@sceneweave/generators'
import {
  createProjectStorage, exportMapArchive, exportProjectArchiveV2, importMapArchive, importProjectArchiveV2,
  prepareMapArchive, resolveMapLocation,
} from '@sceneweave/storage'

it('round-trips editable districts, cleared slots and bidirectional door links in offline map packages', async () => {
  const store = new WorldStore({ ...createBlankWorld({ theme: 'outdoor', widthMm: 36000, heightMm: 32000 }), id: 'street' },
    { districtPlanner: planDistrict })
  const area = store.getSnapshot().terrainAreas[0]
  expect(store.updateDistrict({ areaId: area.id, kind: 'village', seed: 19, density: 75, side: 'both' })).toBe(true)
  const [inn, shop] = store.getSnapshot().rooms
  store.openDistrictInterior(inn.id, true)
  store.deleteProp(store.getSnapshot().props.find(p => p.layer === 'canopy')!.id)
  const village = store.getSnapshot()
  const door = village.walls.filter(w => w.roomIds.includes(shop.id)).flatMap(w => w.openings).find(o => o.kind === 'door')!
  const single = importProjectArchiveV2(exportProjectArchiveV2(village))
  expect(single.districts).toEqual(village.districts)
  expect(single.rooms).toEqual(village.rooms)
  expect(single.props).toEqual(village.props)
  const inside = { ...createBlankWorld({ theme: 'indoor' }), id: 'shop', name: '河畔商店' }
  const source = { kind: 'door' as const, mapId: village.id, floorId: area.floorId, openingId: door.id }
  const target = { mapId: inside.id, floorId: inside.floors[0].id, pointMm: { x: 3000, y: 3000 } }
  const storage = createProjectStorage()
  await storage.saveProject(village)
  await storage.saveProject(inside)
  await storage.putMapLink({ id: 'link', name: '商店', source, target, bidirectional: true, visibility: 'gm' })
  const floor = await prepareMapArchive(storage, { kind: 'floor', mapId: village.id, floorId: area.floorId })
  expect(floor.maps[0].doc.districts).toEqual(village.districts)
  expect(floor.links[0].target).toBeNull()
  const project = await prepareMapArchive(storage, { kind: 'map', mapId: village.id }, 'include')
  const copy = importMapArchive(exportMapArchive(project))
  const offline = createProjectStorage()
  await offline.importDirectory(copy)
  const { maps, links } = await offline.listDirectory()
  expect(maps).toHaveLength(2)
  const [link] = links
  expect(link.bidirectional).toBe(true)
  expect(link.source).toMatchObject({ kind: 'door', openingId: door.id })
  expect(link.source.mapId).not.toBe(village.id)
  const opened = (await offline.loadProject(link.source.mapId))!
  const destination = (await offline.loadProject(link.target!.mapId))!
  expect(resolveMapLocation(destination, link.target!)?.pointMm).toEqual(target.pointMm)
  const reopened = new WorldStore(opened, { districtPlanner: planDistrict })
  const polygonMm = resizeDistrict(area.polygonMm, { x: 0, y: 0, width: 108000, height: 32000 })
  expect(reopened.updateTerrainArea(area.id, { polygonMm })).toBe(true)
  const larger = reopened.getSnapshot()
  expect(larger.rooms.length).toBeGreaterThan(village.rooms.length * 2)
  expect(resolveMapLocation(larger, link.source)?.pointMm).toEqual(resolveMapLocation(village, source)?.pointMm)
  expect(larger.districts![0].members.filter(m => !m.entityId)).toEqual(village.districts![0].members.filter(m => !m.entityId))
  expect(larger.props.filter(p => p.roomId === inn.id)).toEqual(village.props.filter(p => p.roomId === inn.id))
})
