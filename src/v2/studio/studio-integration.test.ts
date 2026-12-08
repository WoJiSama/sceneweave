import { describe, expect, it } from 'vitest'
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

function rect(left: number, top: number, right: number, bottom: number): PointMm[] {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
}

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Expected an accepted edit or an existing entity')
  return value
}

describe('Studio authoring journey', () => {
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
