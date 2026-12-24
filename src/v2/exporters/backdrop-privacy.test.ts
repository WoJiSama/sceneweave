import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from '../core/audience.js'
import { projectEditorView, resolveWorldRelations } from '../core/relations/index.js'
import { createBlankWorld } from '../core/starter-scenes.js'
import type { PropV2, RoomV2, WallV2, WorldDocumentV2 } from '../core/world.js'
import { buildUvttDocument, createUvttExporter, type UvttDocumentV03 } from './uvtt-exporter.js'

function forestWorlds() {
  const worldA = createBlankWorld({ widthMm: 8000, heightMm: 8000 })
  worldA.relations = { enabled: true }
  const floorId = worldA.floors[0].id
  const pine: PropV2 = {
    id: 'backdrop-pine', name: 'Pine', category: 'pine-tree', volumeKind: 'tree', floorId,
    positionMm: { x: 2000, y: 2000 }, sizeMm: { width: 1000, depth: 1000, height: 3000 },
    elevationMm: 0, rotationDeg: 0, layer: 'canopy', visibility: 'public',
    isDecoration: true, publicBackdrop: true, autoVegetation: false,
  }
  const fern: PropV2 = {
    ...pine, id: 'backdrop-fern', name: 'Fern', category: 'fern', volumeKind: undefined, layer: 'object',
    positionMm: { x: 3000, y: 3000 }, sizeMm: { width: 600, depth: 300, height: 420 }, pinnedGrowth: 'vine',
  }
  const outsidePine: PropV2 = { ...pine, id: 'outside-pine', positionMm: { x: 6000, y: 6000 } }
  worldA.props = [pine, fern, outsidePine]
  const publicWall: WallV2 = {
    id: 'public-wall', floorId, roomIds: [], startMm: { x: 5000, y: 1000 }, endMm: { x: 8000, y: 1000 },
    thicknessMm: 200, heightMm: 2600, elevationMm: 0, style: 'ruins-stone', blocksSight: true, blocksMovement: true,
    openings: [{ id: 'public-door', wallId: 'public-wall', kind: 'door', centerOffsetMm: 1500, widthMm: 900,
      sillMm: 0, heightMm: 2000, state: 'closed', locked: false, secret: false, revealed: false }],
  }
  worldA.walls = [publicWall]

  const secretRoom: RoomV2 = {
    id: 'secret-room', floorId, name: 'Secret room', purpose: 'hideout', visibility: 'gm',
    polygonMm: [{ x: 1000, y: 1000 }, { x: 4000, y: 1000 }, { x: 4000, y: 4000 }, { x: 1000, y: 4000 }],
    elevationMm: 0, floorMaterial: 'stone-floor',
  }
  const chest: PropV2 = {
    id: 'secret-chest', floorId, roomId: secretRoom.id, name: 'Treasure chest', nameOrigin: 'custom', category: 'crate',
    positionMm: { x: 2500, y: 2500 }, sizeMm: { width: 900, depth: 500, height: 600 },
    elevationMm: 0, rotationDeg: 0, layer: 'object', visibility: 'gm',
  }
  const worldB: WorldDocumentV2 = {
    ...worldA, rooms: [secretRoom], props: [...worldA.props, chest],
    walls: [publicWall, {
      ...publicWall, id: 'secret-wall', roomIds: [secretRoom.id],
      startMm: secretRoom.polygonMm[0], endMm: secretRoom.polygonMm[1],
      openings: [{ ...publicWall.openings[0], id: 'secret-door', wallId: 'secret-wall', secret: true }],
    }],
    lights: [{ id: 'secret-light', floorId, roomId: secretRoom.id, positionMm: { x: 2700, y: 2700 },
      elevationMm: 2000, color: '#ffd080', intensity: 1, radiusMm: 1800, visibility: 'gm' }],
    notes: [{ id: 'secret-note', floorId, positionMm: { x: 3200, y: 2100 }, kind: 'clue',
      text: 'The treasure is in the chest.', visibility: 'gm' }],
  }
  return { worldA, worldB, outsidePine, chest }
}

describe('public backdrop privacy', () => {
  it('exports identical player UVTT geometry with or without the unmasked secret room', async () => {
    const { worldA, worldB } = forestWorlds()
    const playerA = filterWorldForAudience(worldA, 'player')
    const playerB = filterWorldForAudience(worldB, 'player')
    expect(playerB.props).toStrictEqual(playerA.props)
    expect(playerB.props.map(prop => prop.id)).toEqual(['backdrop-pine', 'backdrop-fern', 'outside-pine'])
    expect(playerB.notes).toEqual([])

    const exporter = createUvttExporter()
    const { data: dataA } = await exporter.exportView(playerA)
    const { data: dataB } = await exporter.exportView(playerB)
    expect(dataB).toBe(dataA)
    const uvtt: UvttDocumentV03 = JSON.parse(String(dataB))
    expect(uvtt.line_of_sight).toHaveLength(2)
    expect(uvtt.objects_line_of_sight).toEqual([])
    expect(uvtt.portals).toHaveLength(1)
    expect(uvtt.lights).toEqual([])
    expect(uvtt).toStrictEqual(buildUvttDocument({ ...playerB, props: [] }))

    const gm = buildUvttDocument(filterWorldForAudience(worldB, 'gm'))
    expect(gm.portals).toHaveLength(2)
    expect(gm.lights).toHaveLength(1)
  })

  it.each([
    { enabled: true, autoVegetation: true },
    { enabled: true, autoVegetation: false },
    { enabled: false, autoVegetation: false },
  ])('suppresses GM room scenery with $enabled / $autoVegetation relation switches', relations => {
    const { worldA, worldB, outsidePine, chest } = forestWorlds()
    const doc = { ...worldB, relations }
    const originalProps = structuredClone(doc.props)
    const gm = filterWorldForAudience(doc, 'gm')
    expect(gm.props).toStrictEqual([outsidePine, chest])

    const withoutRoom = projectEditorView(gm, source => ({ ...source, rooms: [], walls: worldA.walls }))
    const openForest = filterWorldForAudience({ ...worldA, relations }, 'gm')
    expect(withoutRoom.props).toStrictEqual([...openForest.props, chest])
    expect(resolveWorldRelations({ ...withoutRoom, rooms: doc.rooms, walls: doc.walls }).props).toStrictEqual(gm.props)
    expect(doc.props).toBe(worldB.props)
    expect(doc.props).toStrictEqual(originalProps)
  })

  it('reuses the source view with relations off when no scenery can be suppressed', () => {
    const { worldA, worldB, outsidePine, chest } = forestWorlds()
    const relations = { enabled: false, autoVegetation: false }
    const noSecretRoom = filterWorldForAudience({ ...worldA, relations }, 'gm')
    const noBackdrop = filterWorldForAudience({ ...worldB, relations, props: [chest] }, 'gm')
    const outsideRoom = filterWorldForAudience({ ...worldB, relations, props: [outsidePine, chest] }, 'gm')
    const player = filterWorldForAudience({ ...worldB, relations }, 'player')
    for (const view of [noSecretRoom, noBackdrop, outsideRoom, player]) {
      expect(resolveWorldRelations(view)).toBe(view)
    }
  })
})
