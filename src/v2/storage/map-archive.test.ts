import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, getAssemblyFloors, WorldStore, type WorldDocumentV2 } from '@sceneweave/core'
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
