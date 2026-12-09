import { readFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { applyAiPlanToStore } from '../ai/index.js'
import { generateProceduralWorld } from '../generators/index.js'
import { filterWorldForAudience } from '../core/audience.js'
import { WorldStore } from '../core/commands.js'
import { PackRegistry } from '../core/registry.js'
import { createBlankWorld, createCyberpunkHubStarter } from '../core/starter-scenes.js'
import type { PointMm } from '../core/world.js'
import { buildEchoisBlueprint } from '../exporters/echois-exporter.js'
import { buildScene3DBundle } from '../exporters/scene3d-exporter.js'
import { buildUvttDocument } from '../exporters/uvtt-exporter.js'
import { createCyberpunkIndustrialPack } from '../packs/cyberpunk-industrial/index.js'
import { createFantasyMedievalPack } from '../packs/fantasy-medieval/index.js'
import { exportProjectArchiveV2, importProjectArchiveV2 } from '../storage/project-archive.js'

import { createAssetLibraryStorage, createPropAndAssetsFromPersonalItem, exportAssetLibraryZip, importAssetLibraryZip } from '../storage/asset-library.js'
import { loadShowcase } from './StudioApp.js'

function rect(left: number, top: number, right: number, bottom: number): PointMm[] {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
}

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Expected an accepted edit or an existing entity')
  return value
}

describe('Studio authoring journey', () => {
  it('keeps a generated project editable through an AI turn, archive reload and undo', () => {
    const dungeon = generateProceduralWorld({ archetype: 'dungeon', seed: 83 })
    const store = new WorldStore(dungeon)
    const report = applyAiPlanToStore(store, {
      mode: 'patch', summary: 'Light the entrance', operations: [{ type: 'addLight',
        positionMm: { x: 500, y: 500 }, color: '#ffe5af', radiusMm: 2200, intensity: 1 }],
    }, dungeon.floors[0].id)
    expect(report).toMatchObject({ ok: true, stats: { lightsAdded: 1 } })
    const restored = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    expect(restored.id).toBe(dungeon.id)
    expect(restored.lights).toHaveLength(dungeon.lights.length + 1)
    expect(filterWorldForAudience(restored, 'player').rooms).toHaveLength(dungeon.rooms.length - 1)
    store.undo()
    expect(store.getSnapshot()).toEqual(dungeon)
    expect(store.canUndo()).toBe(false)
  })

  it('edits shared rooms, archives the full project, and exports only the player view', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor' }))
    const floorId = store.getSnapshot().floors[0].id
    const hall = required(store.addRoom({ floorId, name: 'Public hall', polygonMm: rect(1000, 1000, 5000, 6000) }))
    const vault = required(store.addRoom({ floorId, name: 'Hidden vault', polygonMm: rect(5000, 1000, 9000, 6000) }))
    expect(store.getSnapshot().walls).toHaveLength(7)
    expect(vault.buildingId).toBe(hall.buildingId)
    const shared = store.getSnapshot().walls.filter(wall => wall.roomIds.length === 2)
    expect(shared).toHaveLength(1)
    expect(shared[0].roomIds).toEqual([hall.roomId, vault.roomId])
    const entranceWall = required(store.getSnapshot().walls.find(wall => wall.startMm.x === 1000 && wall.endMm.x === 1000))
    const entrance = required(store.addOpening(entranceWall.id, { kind: 'door', centerOffsetMm: 2500, state: 'open' }))
    const secretDoor = required(store.addOpening(shared[0].id, { kind: 'door', centerOffsetMm: 2000, secret: true }))
    expect(store.updateRoom(vault.roomId, { visibility: 'gm' })).toBe(true)
    const mask = required(store.addPrivacyMask({ floorId, polygonMm: rect(4800, 800, 9300, 6200) }))

    const privatePosition = { x: 7000, y: 4200 }
    const privateAsset = {
      id: 'vault-icon', mimeType: 'image/png', pixelWidth: 1, pixelHeight: 1,
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4m+n9HwAGCQKB2IKg4gAAAABJRU5ErkJggg==',
    } as const
    const publicProp = {
      floorId, category: 'crate', layer: 'object', visibility: 'public', elevationMm: 0, rotationDeg: 0,
      name: 'Hall crate', positionMm: { x: 3200, y: 3400 }, sizeMm: { width: 600, depth: 600, height: 500 },
    } as const
    const crate = required(store.addProp(publicProp))
    const relic = required(store.addProp({
      ...publicProp, category: 'sarcophagus', roomId: vault.roomId, name: 'Vault relic', positionMm: privatePosition,
      glow: { color: '#ee5544', radiusMm: 1800, intensity: 2 },
    }, privateAsset))
    const lamp = required(store.addLight({
      floorId, roomId: vault.roomId, positionMm: privatePosition, elevationMm: 1800,
      color: '#ee5544', radiusMm: 1800, intensity: 2, visibility: 'public',
    }))
    const clue = required(store.addNote({
      floorId, positionMm: privatePosition, kind: 'clue', text: 'Hidden access phrase', visibility: 'gm',
    }))
    const bridge = required(store.addPath({
      floorId, kind: 'bridge', centerlineMm: [{ x: 11000, y: 3000 }, { x: 14500, y: 4400 }],
      widthMm: 1600, elevationMm: 300, material: 'bridge-timber', visibility: 'public',
    }))

    const doc = store.getSnapshot()
    const restored = importProjectArchiveV2(exportProjectArchiveV2(doc))
    expect(restored).toEqual(doc)
    expect(restored.assets[privateAsset.id]).toEqual(privateAsset)
    const gm = filterWorldForAudience(restored, 'gm', floorId)
    expect(gm.rooms.map(room => room.id)).toContain(vault.roomId)
    expect(gm.walls.flatMap(wall => wall.openings.map(opening => opening.id))).toContain(secretDoor)
    expect(gm.props.map(prop => prop.id)).toContain(relic)
    expect(gm.lights.map(light => light.id)).toContain(lamp)
    expect(gm.notes.map(note => note.id)).toContain(clue)

    const player = filterWorldForAudience(restored, 'player', floorId)
    expect(player.rooms.map(room => room.id)).toEqual([hall.roomId])
    expect(player.walls.flatMap(wall => wall.roomIds)).not.toContain(vault.roomId)
    expect(player.walls.flatMap(wall => wall.openings.map(opening => opening.id))).toEqual([entrance])
    expect(player.props.map(prop => prop.id)).toEqual([crate])
    expect(player.paths).toMatchObject([{ id: bridge, kind: 'bridge', material: 'bridge-timber' }])
    expect(player.lights).toEqual([])
    expect(player.notes).toEqual([])
    expect(player.assets).toEqual({})
    expect(player.privacyMasks).not.toHaveLength(0)
    expect(player.privacyMasks.map(region => region.id)).not.toContain(mask)

    const uvtt = buildUvttDocument(player)
    expect(uvtt.portals).toMatchObject([{ position: { x: 1, y: 3.5 }, closed: false }])
    expect(uvtt.lights).toEqual([])
    expect(uvtt.line_of_sight).toContainEqual([{ x: 5, y: 1 }, { x: 5, y: 6 }])
    const scene3d = buildScene3DBundle(player)
    expect(scene3d).toMatchObject({ audience: 'player', units: 'm', rooms: [{ id: hall.roomId }],
      props: [{ id: crate }], lights: [], paths: [{ id: bridge, width: 1.6 }], assets: {} })
    expect(scene3d.walls.flatMap(wall => wall.openings.map(opening => opening.id))).toEqual([entrance])
    const echois = buildEchoisBlueprint(player)
    expect(echois.blueprint.structures.map(structure => structure.t)).toEqual(['building', 'room'])
    expect(echois.blueprint.customProps).toMatchObject([{ t: 'crate' }])
    expect(echois.fitsSingleVarBudget).toBe(true)
    const output = JSON.stringify([player, uvtt, scene3d, echois.blueprint])
    for (const secret of [vault.roomId, secretDoor, relic, lamp, clue, privateAsset.id, 'Hidden vault', 'Vault relic', 'Hidden access phrase']) {
      expect(output).not.toContain(JSON.stringify(secret))
    }
  })

  it('switches the active pack in place with undo and round-trips the selected theme', () => {
    const fantasy = createFantasyMedievalPack()
    const industrial = createCyberpunkIndustrialPack()
    const registry = new PackRegistry<typeof import('three'), import('three').Object3D, import('three').Texture>()
    registry.registerPack(fantasy)
    registry.registerPack(industrial)
    try {
      const store = new WorldStore(createCyberpunkHubStarter())
      const original = store.getSnapshot()
      expect(registry.getPack(filterWorldForAudience(original, 'gm').packId)).toBe(industrial)
      expect(store.setPackId(fantasy.id)).toBe(true)
      const themed = store.getSnapshot()
      expect(themed).toEqual({ ...original, packId: fantasy.id })
      expect(registry.getPack(filterWorldForAudience(themed, 'player').packId)).toBe(fantasy)
      expect(industrial.getAtmosphere('night', 'rain')).not.toEqual(fantasy.getAtmosphere('night', 'rain'))
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toBe(original)
      expect(store.redo()).toBe(true)
      const restored = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
      expect(buildScene3DBundle(filterWorldForAudience(restored, 'player')).packId).toBe(fantasy.id)
    } finally {
      registry.disposeAll()
    }
  })
})

describe('Studio native projects and reusable assets', () => {
  it.each(['fantasy', 'wilderness', 'ruins'] as const)('opens the native %s showcase', async key => {
    const fetchArchive = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      expect(url).toBe(`${import.meta.env.BASE_URL}assets/home-scenes/projects/${key}.sceneweave2.zip`)
      const file = new URL(`../../../public/assets/home-scenes/projects/${key}.sceneweave2.zip`, import.meta.url)
      return new Response(new Uint8Array(await readFile(file)))
    })
    try {
      const doc = await loadShowcase(key)
      expect(fetchArchive).toHaveBeenCalledTimes(1)
      expect(doc.schemaVersion).toBe(2)
      expect(doc.props.length).toBeGreaterThan(0)
      expect(Object.values(doc.assets).some(asset => asset.dataUrl?.startsWith('data:'))).toBe(true)
      expect(new WorldStore(doc).getSnapshot().floors.length).toBeGreaterThan(0)
    } finally { fetchArchive.mockRestore() }
  })

  it('places a library backup in a fresh project and keeps private tracing media out of player exports', async () => {
    const image = { mimeType: 'image/png', pixelWidth: 1, pixelHeight: 1,
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4m+n9HwAGCQKB2IKg4gAAAABJRU5ErkJggg==' } as const
    const library = createAssetLibraryStorage()
    const original = await library.saveAsset({ name: '刻印', category: 'generic', layer: 'object', tags: [],
      sizeMm: { width: 400, height: 300, depth: 200 }, textureAsset: image })
    const bytes = exportAssetLibraryZip([original])
    await library.deleteAsset(original.id)
    await library.importMany(importAssetLibraryZip(bytes))
    const item = required(await library.getAsset(original.id))
    expect(item).toEqual(original)
    const store = new WorldStore(createBlankWorld())
    const floor = store.getSnapshot().floors[0]
    const { assets, prop } = createPropAndAssetsFromPersonalItem(item, floor.id, { x: 500, y: 1000 })
    for (const asset of assets) expect(store.upsertAsset(asset)).toBe(true)
    const id = required(store.addProp(prop))
    const noteId = required(store.addNote({ floorId: floor.id, positionMm: prop.positionMm, kind: 'note', text: '密记', visibility: 'gm' }))
    const selection = [{ kind: 'prop', id }, { kind: 'note', id: noteId }] as const
    expect(store.batchMoveEntities(floor.id, selection, { x: 50, y: -20 })).toBe(true)
    expect(store.batchRotateProps([id], 90)).toBe(true)
    const copies = required(store.batchDuplicateEntities(floor.id, selection))
    expect(copies).toHaveLength(2)
    expect(store.getSnapshot().props.at(-1)).toMatchObject({ positionMm: { x: 1050, y: 1480 }, rotationDeg: 90, textureAssetId: prop.textureAssetId })
    expect(store.batchDeleteEntities(copies)).toBe(true)
    expect(store.undo()).toBe(true)
    const reference = { ...image, id: 'private-reference',
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII=' }
    expect(store.upsertAsset(reference)).toBe(true)
    const underlay = { assetId: reference.id, boundsMm: floor.boundsMm, opacity: 0.45, visibility: 'gm' } as const
    expect(store.setFloorUnderlay(floor.id, underlay)).toBe(true)
    const doc = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    expect(filterWorldForAudience(doc, 'gm').floor.underlay).toEqual(underlay)
    const player = filterWorldForAudience(doc, 'player')
    expect(player.floor.underlay).toBeUndefined()
    expect(player.assets).toHaveProperty(prop.textureAssetId!)
    for (const output of [player, buildScene3DBundle(player), buildEchoisBlueprint(player), buildUvttDocument(player)]) {
      expect(JSON.stringify(output)).not.toContain(reference.id)
      expect(JSON.stringify(output)).not.toContain(reference.dataUrl)
      expect(JSON.stringify(output)).not.toContain('密记')
    }
    expect(store.setFloorUnderlay(floor.id, { ...underlay, visibility: 'public' })).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').assets[reference.id]).toEqual(reference)
  })
})
