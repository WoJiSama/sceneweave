import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, getAssemblyFloors, resolveBuildingProfile, WorldStore, type WorldDocumentV2 } from '@sceneweave/core'
import { createProjectStorage, resolveMapLocation, type MapLinkV2 } from './project-db.js'
import { exportMapArchive, importMapArchive, prepareMapArchive } from './map-archive.js'

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='

function world(id: string) {
  const doc: WorldDocumentV2 = { ...createBlankWorld({ theme: 'indoor' }), id, name: id }
  const assetId = `asset-${id}`
  doc.assets[assetId] = { id: assetId, mimeType: 'image/png', dataUrl: png }
  doc.floors[0].underlay = { assetId, visibility: 'gm', opacity: .4, boundsMm: doc.floors[0].boundsMm }
  doc.assets.unused = { id: 'unused', mimeType: 'image/png' }
  return doc
}

function entrance(a: string, b: string): MapLinkV2 {
  return { id: `${a}-${b}`, name: '门', visibility: 'gm', bidirectional: true,
    source: { mapId: a, floorId: 'ground', kind: 'point', pointMm: { x: 1000, y: 2000 } },
    target: { mapId: b, floorId: 'ground', pointMm: { x: 3000, y: 4000 } } }
}

async function atlas() {
  const storage = createProjectStorage()
  const project = await storage.createContainer('project', '龙临城下')
  const city = await storage.createContainer('group', '王城', project.id)
  const shops = await storage.createContainer('group', '商业区', city.id)
  const inn = world('旅店')
  inn.floors.push({ ...inn.floors[0], index: 1, id: 'upper', name: '楼上', underlay: undefined })
  inn.regions = inn.floors.map(floor => ({ id: `frame-${floor.id}`, name: floor.name, floorId: floor.id, boundsMm: floor.boundsMm }))
  inn.notes.push({ id: 'note', floorId: 'upper', kind: 'clue', text: '线索', visibility: 'gm', positionMm: { x: 0, y: 0 } })
  await storage.saveProject(inn, shops.id)
  await storage.saveProject(world('街道'), city.id)
  await storage.saveProject(world('北部森林'), project.id)
  await storage.saveProject(world('龙穴'), project.id)
  await storage.putMapLink(entrance('街道', '旅店'))
  await storage.putMapLink(entrance('街道', '北部森林'))
  await storage.putMapLink(entrance('北部森林', '龙穴'))
  return { storage, scope: { kind: 'container' as const, containerId: city.id }, project }
}

describe('scoped map delivery', () => {
  it('opens a sliced upper floor as independent editable buildings and retains linked storeys in a complete package', async () => {
    const storage = createProjectStorage()
    const source = new WorldStore(world('独立楼层归档'))
    const rect = (x: number) => [{ x, y: 2000 }, { x: x + 7000, y: 2000 }, { x: x + 7000, y: 7600 }, { x, y: 7600 }]
    const tower = source.addRoundTower({ floorId: 'ground', centerMm: { x: 5000, y: 5000 }, radiusMm: 2650 })!
    const house = source.addRoom({ floorId: 'ground', polygonMm: rect(12_000), elevationMm: 400 })!
    expect(source.updateBuildingProfile(tower.buildingId, {
      storeys: 3, storeyHeightMm: 3200, facadeStyle: 'arched-stone', attachments: { towerPennant: true },
    })).toBe(true)
    expect(source.updateBuildingRoof(tower.buildingId, { style: 'spire', material: 'slate', pitchDeg: 61 })).toBe(true)
    expect(source.setBuildingFaceOverride(tower.buildingId, 0, { tint: '#684c3a' }, tower.roomId)).toBe(true)
    expect(source.upsertBuildingAttachmentOverride(tower.buildingId, {
      id: 'auto:pennant', kind: 'pennant', positionMm: { x: 5020, y: 5000 }, pinned: true,
    }, tower.roomId)).toBe(true)
    const roof = { style: 'saltbox' as const, material: 'wood-shingle' as const, overhangMm: 320, pitchDeg: 36, ridgeAxis: 'x' as const }
    expect(source.updateRoomFrontage(house.roomId, { storeys: 4, roofTone: 'sage', wallStyle: 'timber-cabin', roof })).toBe(true)
    expect(source.updateBuildingProfile(house.buildingId, { storeys: 4, storeyHeightMm: 2800, saltboxSide: -1 })).toBe(true)
    const upperTower = source.promoteStoreyToInteriorFloor(tower.roomId, 2)!
    const upperHouse = source.promoteStoreyToInteriorFloor(house.roomId, 2)!
    expect(upperHouse.floorId).toBe(upperTower.floorId)
    const original = source.getSnapshot()
    await storage.saveProject(original)
    const read = async (floorId?: string) => {
      const scope = floorId ? { kind: 'floor' as const, mapId: original.id, floorId } : { kind: 'map' as const, mapId: original.id }
      return importMapArchive(exportMapArchive(await prepareMapArchive(storage, scope))).maps[0].doc
    }

    const doc = await read(upperTower.floorId)
    const edit = new WorldStore(doc)
    const upperTowerRoom = doc.rooms.find(room => room.id === upperTower.roomId)!
    const upperHouseRoom = doc.rooms.find(room => room.id === upperHouse.roomId)!
    const originalTower = original.rooms.find(room => room.id === tower.roomId)!
    expect(upperTowerRoom).toMatchObject({ elevationMm: 3200, footprintKind: 'circle', tower: originalTower.tower })
    expect(upperHouseRoom).toMatchObject({ elevationMm: 3200, frontage: { storeys: 3, roof, roofTone: 'sage' } })
    expect(doc.rooms.every(room => !room.storeySection)).toBe(true)
    expect(doc.paths).toEqual([])
    const readProfile = (roomId: string) => {
      const snapshot = edit.getSnapshot()
      const room = snapshot.rooms.find(room => room.id === roomId)!
      return resolveBuildingProfile(snapshot.buildings.find(building => building.id === room.buildingId), room)
    }
    expect(readProfile(upperTower.roomId)).toMatchObject({
      storeys: 2, storeyHeightMm: 3200, facadeStyle: 'arched-stone',
      faceOverrides: { 0: { tint: '#684c3a' } },
      attachmentOverrides: [{ id: 'auto:pennant', positionMm: { x: 5020, y: 5000 } }],
    })
    expect(doc.buildings.find(building => building.id === upperTowerRoom.buildingId)!.roof).toMatchObject({
      style: 'spire', material: 'slate', pitchDeg: 61,
    })
    expect(readProfile(upperHouse.roomId)).toMatchObject({ storeys: 3, storeyHeightMm: 2800, saltboxSide: -1 })
    expect(edit.setBuildingStoreys(upperTowerRoom.buildingId!, 1)).toBe(true)
    expect(readProfile(upperTower.roomId).storeys).toBe(1)
    expect(readProfile(upperHouse.roomId).storeys).toBe(3)
    expect(edit.undo()).toBe(true)
    expect(readProfile(upperTower.roomId).storeys).toBe(2)
    expect(edit.redo()).toBe(true)
    expect(readProfile(upperTower.roomId).storeys).toBe(1)
    expect(edit.updateBuildingProfile(upperTowerRoom.buildingId!, { storeys: 3, storeyHeightMm: 3500 })).toBe(true)
    const converted = edit.promoteStoreyToInteriorFloor(upperTower.roomId, 2)!
    expect(edit.getSnapshot().rooms.find(room => room.id === converted.roomId)).toMatchObject({
      elevationMm: 6700, storeySection: { sourceRoomId: upperTower.roomId, storeyNumber: 2, storeys: 2 },
    })
    expect(edit.undo()).toBe(true)
    expect(readProfile(upperTower.roomId)).toMatchObject({ storeys: 3, storeyHeightMm: 3500 })
    expect(edit.redo()).toBe(true)
    const stored = createProjectStorage()
    const batch = importMapArchive(exportMapArchive({ containers: [], links: [], maps: [{ doc: edit.getSnapshot(), containerId: null }] }))
    await stored.importDirectory(batch)
    const saved = (await stored.loadProject(batch.maps[0].doc.id))!
    expect(saved.paths.some(path => path.stairConnection?.toRoomId === converted.roomId)).toBe(true)
    expect(() => new WorldStore(saved)).not.toThrow()

    const ground = await read('ground')
    expect(ground.rooms.every(room => !room.storeySection)).toBe(true)
    expect(ground.paths).toEqual([])
    expect(ground.rooms.map(room => resolveBuildingProfile(ground.buildings.find(building => building.id === room.buildingId), room).storeys))
      .toEqual([1, 1])
    expect(new WorldStore(ground).setBuildingStoreys(tower.buildingId, 2)).toBe(true)

    const complete = await read()
    expect(complete.rooms.map(room => room.storeySection)).toEqual(original.rooms.map(room => room.storeySection))
    expect(complete.paths).toEqual(original.paths)
    expect(new WorldStore(complete).setBuildingStoreys(tower.buildingId, 1)).toBe(false)
  })

  it('preserves other rooms in a shared building and opens legacy detached-floor packages', async () => {
    const storage = createProjectStorage()
    const source = new WorldStore(world('共墙分层归档'))
    const rect = (x: number) => [{ x, y: 3000 }, { x: x + 6000, y: 3000 }, { x: x + 6000, y: 9000 }, { x, y: 9000 }]
    const left = source.addRoom({ floorId: 'ground', polygonMm: rect(3000) })!
    const right = source.addRoom({ floorId: 'ground', polygonMm: rect(9000) })!
    expect(right.buildingId).toBe(left.buildingId)
    expect(source.updateBuildingProfile(left.buildingId, { storeys: 3, storeyHeightMm: 3300 })).toBe(true)
    expect(source.setBuildingFaceOverride(left.buildingId, 0, { tint: '#681234' }, left.roomId)).toBe(true)
    expect(source.setBuildingFaceOverride(right.buildingId, 0, { tint: '#123468' }, right.roomId)).toBe(true)
    const upper = source.promoteStoreyToInteriorFloor(left.roomId, 2)!
    const original = source.getSnapshot()
    await storage.saveProject(original)
    const ground = importMapArchive(exportMapArchive(await prepareMapArchive(storage, {
      kind: 'floor', mapId: original.id, floorId: 'ground',
    }))).maps[0].doc
    const profile = (room: typeof ground.rooms[number]) =>
      resolveBuildingProfile(ground.buildings.find(building => building.id === room.buildingId), room)
    expect(ground.buildings).toHaveLength(2)
    expect(profile(ground.rooms.find(room => room.id === left.roomId)!)).toMatchObject({ storeys: 1, faceOverrides: { 0: { tint: '#681234' } } })
    expect(profile(ground.rooms.find(room => room.id === right.roomId)!)).toMatchObject({ storeys: 3, faceOverrides: { 0: { tint: '#123468' } } })
    const shared = ground.walls.find(wall => wall.roomIds.length === 2)!
    expect(shared.roomIds).toEqual(expect.arrayContaining([left.roomId, right.roomId]))
    expect(() => new WorldStore(ground)).not.toThrow()

    const files = unzipSync(exportMapArchive(await prepareMapArchive(storage, {
      kind: 'floor', mapId: original.id, floorId: upper.floorId,
    })))
    const manifest = JSON.parse(strFromU8(files['maps.json']))
    manifest.maps[0].doc.rooms[0].storeySection = { storeyNumber: 2, storeys: 2, heightMm: 3300, hasRoof: true }
    const oldDoc = importMapArchive(zipSync({ ...files, 'maps.json': strToU8(JSON.stringify(manifest)) })).maps[0].doc
    const edit = new WorldStore(oldDoc)
    expect(oldDoc.rooms[0].storeySection).toBeUndefined()
    expect(edit.setBuildingStoreys(oldDoc.buildings[0].id, 1)).toBe(true)
    expect(resolveBuildingProfile(edit.getSnapshot().buildings[0], edit.getSnapshot().rooms[0]).storeys).toBe(1)
  })

  it('retains the scoped part of a building and remaps source provenance inside multi-map packages', async () => {
    const storage = createProjectStorage()
    const source = new WorldStore(world('地图包旅店'))
    const upper = source.addFloor({ name: '二楼', elevationMm: 3200 })!
    for (const floorId of ['ground', upper]) source.addRoom({ floorId, polygonMm: [
      { x: 2000, y: 2000 }, { x: 5800, y: 2000 }, { x: 5800, y: 5500 }, { x: 2000, y: 5500 },
    ] })
    const host = new WorldStore(world('地图包街道'))
    const assembly = host.placeAssembly(source.getSnapshot(), { floorId: 'ground', sourceFloorId: 'ground',
      anchorMm: { x: 9000, y: 8000 }, quarterTurns: 0 })
    const hostDoc = host.getSnapshot()
    const floorId = hostDoc.floors[1].id
    await storage.saveProject(hostDoc)
    const packet = await prepareMapArchive(storage, { kind: 'floor', mapId: hostDoc.id, floorId })
    const [sliced] = importMapArchive(exportMapArchive(packet)).maps
    expect(sliced.doc.assemblies?.[0]).toMatchObject({ id: assembly.id, floorId })
    expect(sliced.doc.assemblies?.[0].source).toBeUndefined()
    expect(sliced.doc.assemblies?.[0].scenery).toBeUndefined()
    expect(getAssemblyFloors(sliced.doc, assembly.id).map(floor => floor.id)).toEqual([floorId])
    expect(() => new WorldStore(sliced.doc)).not.toThrow()

    const city = new WorldStore(world('地图包王城'))
    const outer = city.placeAssembly(hostDoc, { floorId: 'ground', sourceFloorId: 'ground',
      anchorMm: { x: 13_000, y: 11_000 }, quarterTurns: 0 })
    const cityDoc = city.getSnapshot()
    const child = cityDoc.assemblies!.find(group => group.parentId === outer.id)!
    const cityFloor = cityDoc.floors[1].id
    await storage.saveProject(cityDoc)
    const topOnly = await prepareMapArchive(storage, { kind: 'floor', mapId: cityDoc.id, floorId: cityFloor })
    const [nestedSlice] = importMapArchive(exportMapArchive(topOnly)).maps
    expect(nestedSlice.doc.assemblies).toMatchObject([{ id: outer.id, floorId: cityFloor }, { id: child.id, floorId: cityFloor, parentId: outer.id }])
    expect(nestedSlice.doc.assemblies?.some(group => group.source)).toBe(false)
    expect(nestedSlice.doc.assemblies?.some(group => group.scenery)).toBe(false)
    expect(() => new WorldStore(nestedSlice.doc)).not.toThrow()

    const pair = importMapArchive(exportMapArchive({ containers: [], links: [], maps: [
      { doc: source.getSnapshot(), containerId: null }, { doc: hostDoc, containerId: null },
    ] }))
    expect(pair.maps[1].doc.assemblies?.[0].source?.mapId).toBe(pair.maps[0].doc.id)
    expect(pair.maps[1].doc.assemblies?.[0].scenery?.version).toBe(1)
  })

  it('reopens only the selected subtree offline, with fresh IDs, working links and one binary per content', async () => {
    const { storage, scope } = await atlas()
    const load = vi.spyOn(storage, 'loadProject')
    const data = await prepareMapArchive(storage, scope)
    expect(load.mock.calls.flat().sort()).toEqual(['旅店', '街道'])
    expect(data.containers.map(node => node.name)).toEqual(['王城', '商业区'])
    expect(data.links.map(link => link.target?.mapId ?? null)).toEqual(expect.arrayContaining(['旅店', null]))
    const bytes = exportMapArchive(data)
    const files = unzipSync(bytes)
    expect(Object.keys(files)).toHaveLength(2)
    const json = strFromU8(files['maps.json'])
    for (const forbidden of ['unused', '龙穴', '北部森林', 'data:image']) expect(json).not.toContain(forbidden)
    const copy = importMapArchive(bytes)
    const next = createProjectStorage()
    await next.importDirectory(copy)
    const reopened = await next.listDirectory()
    expect(reopened.maps).toHaveLength(2)
    const inn = reopened.maps.find(map => map.name === '旅店')!
    expect(inn.id).not.toBe('旅店')
    expect(reopened.links.find(link => link.target)?.target?.mapId).toBe(inn.id)
    const doc = (await next.loadProject(inn.id))!
    expect(doc.assets['asset-旅店'].dataUrl).toBe(png)
    expect(new WorldStore(doc).setName('新店')).toBe(true)
    await next.importDirectory(importMapArchive(bytes))
    expect((await next.listDirectory()).maps).toHaveLength(4)
    expect((await storage.loadProject('旅店'))!.assets.unused).toBeDefined()
  })

  it('keeps a real door attached to the newly imported street and sends the return trip to that door', async () => {
    const { storage, scope } = await atlas()
    const street = new WorldStore((await storage.loadProject('街道'))!)
    const [wallId] = street.addWallChain({ floorId: 'ground', pointsMm: [{ x: 1000, y: 3000 }, { x: 8000, y: 3000 }] })!
    const openingId = street.addOpening(wallId, { kind: 'door', centerOffsetMm: 2200 })!
    await storage.saveProject(street.getSnapshot())
    const link = entrance('街道', '旅店')
    await storage.putMapLink({ ...link, source: { kind: 'door', mapId: '街道', floorId: 'ground', openingId } })
    const batch = importMapArchive(exportMapArchive(await prepareMapArchive(storage, scope)))
    const next = createProjectStorage()
    await next.importDirectory(batch)
    const { links, maps } = await next.listDirectory()
    const door = links.find(item => item.source.kind === 'door')!
    const newStreetId = maps.find(map => map.name === '街道')!.id
    expect(newStreetId).not.toBe('街道')
    expect(door.source).toMatchObject({ mapId: newStreetId, openingId })
    expect(door.target?.mapId).toBe(maps.find(map => map.name === '旅店')!.id)
    expect(door.bidirectional).toBe(true)
    expect(resolveMapLocation((await next.loadProject(newStreetId))!, door.source)?.pointMm).toEqual({ x: 3200, y: 3000 })
  })

  it('includes just one additional hop, removes outgoing references on request, and keeps a single detached floor editable', async () => {
    const { storage, scope, project } = await atlas()
    const group = await prepareMapArchive(storage, scope, 'include')
    expect(group.maps.map(row => row.doc.id).sort()).toEqual(['北部森林', '旅店', '街道'])
    expect(group.links.every(link => link.target)).toBe(true)
    const removed = await prepareMapArchive(storage, scope, 'remove')
    expect(removed.links).toHaveLength(1)
    expect(removed.links[0].target?.mapId).toBe('旅店')
    const all = await prepareMapArchive(storage, { kind: 'container', containerId: project.id })
    expect(all.maps).toHaveLength(4)
    const single = await prepareMapArchive(storage, { kind: 'floor', mapId: '旅店', floorId: 'upper' })
    const upper = importMapArchive(exportMapArchive(single))
    expect(upper.links).toEqual([])
    expect(upper.maps[0].doc.floors.map(f => f.id)).toEqual(['upper'])
    expect(upper.maps[0].doc.regions?.map(region => region.id)).toEqual(['frame-upper'])
    expect(upper.maps[0].doc.assets).toEqual({})
    expect(upper.maps[0].doc.notes[0].text).toBe('线索')
    const reverse = await prepareMapArchive(storage, { kind: 'map', mapId: '旅店' })
    expect(reverse.links[0]).toMatchObject({ source: { mapId: '旅店', kind: 'point' }, target: null })
    expect((await storage.listDirectory()).links).toHaveLength(3)
  })

  it('refuses corrupt resources, unsafe names, duplicate maps, cycles, oversize and unknown references before import', async () => {
    const { storage, scope } = await atlas()
    const original = exportMapArchive(await prepareMapArchive(storage, scope))
    const files = unzipSync(original)
    const manifest = () => JSON.parse(strFromU8(files['maps.json']))
    const pack = (data: unknown) => zipSync({ ...files, 'maps.json': strToU8(JSON.stringify(data)) })
    const duplicate = manifest()
    duplicate.maps.push(duplicate.maps[0])
    expect(() => importMapArchive(pack(duplicate))).toThrow()
    const cyclic = manifest()
    cyclic.containers[1].parentId = cyclic.containers[1].id
    expect(() => importMapArchive(pack(cyclic))).toThrow()
    const outside = manifest()
    outside.links[0].source.mapId = 'external'
    expect(() => importMapArchive(pack(outside))).toThrow()
    expect(() => importMapArchive(zipSync({ ...files, '../extra': strToU8('abc') }))).toThrow()
    const corrupted = zipSync({ ...files, [Object.keys(files).find(path => path !== 'maps.json')!]: new Uint8Array(5) })
    expect(() => importMapArchive(corrupted)).toThrow()
    const oversized = original.slice()
    const offset = oversized.findIndex((_, i) => oversized[i] === 80 && oversized[i + 1] === 75 && oversized[i + 2] === 1 && oversized[i + 3] === 2)
    new DataView(oversized.buffer).setUint32(offset + 24, 150 * 1024 * 1024, true)
    expect(() => importMapArchive(oversized)).toThrow(/128 MB/)
  })
})
