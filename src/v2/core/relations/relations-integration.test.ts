import { describe, expect, it } from 'vitest'
import { buildUvttDocument } from '../../exporters/uvtt-exporter.js'
import { collectViewPackIds, filterWorldForAudience } from '../audience.js'
import { WorldStore } from '../commands.js'
import { resolveWorldRelations } from './index.js'
import type {
  EmbeddedAssetV2,
  PointMm,
  RoomV2,
  WallV2,
  WorldDocumentV2,
} from '../world.js'

const floorId = 'ground'

const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

function makeAsset(id: string, mimeType: EmbeddedAssetV2['mimeType'] = 'image/png'): EmbeddedAssetV2 {
  return { id, mimeType }
}

function makeRoomWalls(
  roomId: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  prefix = roomId,
): WallV2[] {
  const base = {
    floorId,
    style: 'tavern-masonry' as const,
    thicknessMm: 260,
    heightMm: 2800,
    elevationMm: 0,
    roomIds: [roomId],
    blocksSight: true,
    blocksMovement: true,
    openings: [],
  }
  return [
    { ...base, id: `${prefix}-n`, startMm: { x: x0, y: y0 }, endMm: { x: x1, y: y0 } },
    { ...base, id: `${prefix}-e`, startMm: { x: x1, y: y0 }, endMm: { x: x1, y: y1 } },
    { ...base, id: `${prefix}-s`, startMm: { x: x1, y: y1 }, endMm: { x: x0, y: y1 } },
    { ...base, id: `${prefix}-w`, startMm: { x: x0, y: y1 }, endMm: { x: x0, y: y0 } },
  ]
}

function makeBaseDoc(patch: Partial<WorldDocumentV2> = {}): WorldDocumentV2 {
  return {
    format: 'sceneweave-world',
    schemaVersion: 2,
    id: 'rel-world',
    name: 'Relations World',
    packId: 'base-pack',
    environment: {
      timeOfDay: 'noon',
      weather: 'clear',
      artStyle2D: 'original',
      sunAzimuthDeg: 135,
      sunElevationDeg: 45,
    },
    floors: [
      {
        id: floorId,
        name: 'Ground',
        index: 0,
        elevationMm: 0,
        boundsMm: { x: -5000, y: -5000, width: 40000, height: 30000 },
      },
    ],
    buildings: [],
    rooms: [],
    walls: [],
    terrainAreas: [],
    paths: [],
    props: [],
    lights: [],
    privacyMasks: [],
    notes: [],
    assets: {},
    ...patch,
  }
}

describe('Spatial Relations Integration (Stage 3A)', () => {
  it('preserves 100% legacy backward compatibility when relations are absent or disabled', () => {
    const doc = makeBaseDoc({
      rooms: [
        {
          id: 'r1',
          floorId,
          name: 'Room 1',
          purpose: 'hall',
          polygonMm: rect(0, 0, 4000, 4000),
          elevationMm: 0,
          floorMaterial: 'wood-floor',
          visibility: 'public',
        },
        {
          id: 'r2',
          floorId,
          name: 'Room 2',
          purpose: 'hall',
          polygonMm: rect(2000, 0, 6000, 4000),
          elevationMm: 0,
          floorMaterial: 'stone-floor',
          visibility: 'public',
        },
      ],
      walls: [
        ...makeRoomWalls('r1', 0, 0, 4000, 4000),
        ...makeRoomWalls('r2', 2000, 0, 6000, 4000),
      ],
      terrainAreas: [
        {
          id: 'river',
          floorId,
          kind: 'water',
          polygonMm: rect(10000, -2000, 14000, 8000),
          elevationMm: -400,
          priority: 1,
          material: 'water-stream',
          visibility: 'public',
        },
      ],
      paths: [
        {
          id: 'road',
          floorId,
          kind: 'road',
          centerlineMm: [{ x: 8000, y: 2000 }, { x: 16000, y: 2000 }],
          widthMm: 1800,
          elevationMm: 0,
          material: 'path-cobble',
          visibility: 'public',
        },
      ],
    })

    const gmNoRel = filterWorldForAudience(doc, 'gm')
    const playerNoRel = filterWorldForAudience(doc, 'player')

    expect(gmNoRel.derivedRelations).toBeUndefined()
    expect(playerNoRel.derivedRelations).toBeUndefined()
    expect(gmNoRel.rooms).toHaveLength(2)
    expect(gmNoRel.walls).toHaveLength(8)
    expect(gmNoRel.paths).toHaveLength(1)
    expect(playerNoRel.paths).toHaveLength(1)

    const disabledDoc: WorldDocumentV2 = { ...doc, relations: { enabled: false } }
    const gmDisabled = filterWorldForAudience(disabledDoc, 'gm')
    expect(gmDisabled.derivedRelations).toBeUndefined()
    expect(gmDisabled.walls).toHaveLength(8)
    expect(gmDisabled.paths).toHaveLength(1)
    expect(resolveWorldRelations(gmDisabled)).toBe(gmDisabled)
  })

  it('runs the full live scenario: bridge, archway, auto-door, open-merge, clipped wall intentOwner, pin/unpin', () => {
    const bridgeAsset = makeAsset('bridge-tex')
    const doorModel = makeAsset('door-model', 'model/gltf-binary')

    const doc = makeBaseDoc({
      relations: { enabled: true },
      assets: {
        'bridge-tex': bridgeAsset,
        'door-model': doorModel,
      },
      rooms: [
        {
          id: 'hall-a',
          floorId,
          name: 'Hall A',
          purpose: 'hall',
          polygonMm: rect(0, 0, 4000, 4000),
          elevationMm: 0,
          floorMaterial: 'wood-floor',
          visibility: 'public',
          fusionMode: 'open-merge',
        },
        {
          id: 'hall-b',
          floorId,
          name: 'Hall B',
          purpose: 'hall',
          polygonMm: rect(2000, 0, 6000, 4000),
          elevationMm: 0,
          floorMaterial: 'stone-floor',
          visibility: 'public',
          fusionMode: 'open-merge',
        },
        {
          id: 'inn',
          floorId,
          name: 'Inn',
          purpose: 'tavern',
          polygonMm: rect(18000, 0, 22000, 4000),
          elevationMm: 0,
          floorMaterial: 'wood-floor',
          visibility: 'public',
          autoDoor: true,
        },
      ],
      walls: [
        ...makeRoomWalls('hall-a', 0, 0, 4000, 4000),
        ...makeRoomWalls('hall-b', 2000, 0, 6000, 4000),
        ...makeRoomWalls('inn', 18000, 0, 22000, 4000),
        // Freestanding wall spanning from inside hall-b (x=5000) out across gate-road (x=15000)
        // Kept clear of river-road (which runs along y=3500)
        {
          id: 'outer-wall',
          floorId,
          style: 'ruins-stone',
          startMm: { x: 5000, y: 1000 },
          endMm: { x: 17000, y: 1000 },
          thicknessMm: 300,
          heightMm: 3000,
          elevationMm: 0,
          roomIds: [],
          blocksSight: true,
          blocksMovement: true,
          openings: [],
        },
      ],
      terrainAreas: [
        {
          id: 'river',
          floorId,
          kind: 'water',
          polygonMm: rect(9000, 1800, 12000, 6000),
          elevationMm: -500,
          priority: 1,
          material: 'water-stream',
          visibility: 'public',
        },
      ],
      paths: [
        // Road running south-to-north crossing outer-wall at x=15000, y=1000
        {
          id: 'gate-road',
          floorId,
          kind: 'road',
          centerlineMm: [{ x: 15000, y: -1500 }, { x: 15000, y: 3500 }],
          widthMm: 1600,
          elevationMm: 0,
          material: 'path-cobble',
          visibility: 'public',
        },
        // Road crossing river at y=3500 (clear of outer-wall at y=1000)
        {
          id: 'river-road',
          floorId,
          kind: 'road',
          centerlineMm: [{ x: 7500, y: 3500 }, { x: 13500, y: 3500 }],
          widthMm: 1600,
          elevationMm: 0,
          material: 'path-gravel',
          visibility: 'public',
          autoBridgeIntent: {
            material: 'stone-floor',
            railing: false,
            surfaceAssetRef: { source: 'embedded', assetId: 'bridge-tex' },
          },
        },
        // Road running past the inn's south wall (y=4800)
        {
          id: 'inn-road',
          floorId,
          kind: 'road',
          centerlineMm: [{ x: 17000, y: 4800 }, { x: 24000, y: 4800 }],
          widthMm: 1600,
          elevationMm: 0,
          material: 'path-cobble',
          visibility: 'public',
        },
      ],
    })

    const store = new WorldStore(doc)
    store.updateDerivedStyleIntent(
      { kind: 'room', id: 'inn' },
      'door',
      {
        style: 'arched',
        widthMm: 1100,
        packId: 'custom-door-pack',
        assetRef: { source: 'embedded', modelAssetId: 'door-model' },
      },
    )

    let gmView = filterWorldForAudience(store.getSnapshot(), 'gm')
    const derived = gmView.derivedRelations!
    expect(derived).toBeDefined()

    // 1. Overlapping rooms fused in open-merge mode
    const fusionRecord = derived.records.find(r => r.kind === 'room-room-fusion')
    expect(fusionRecord).toBeDefined()
    expect(fusionRecord!.mode).toBe('open-merge')
    expect(fusionRecord!.sourceIds).toEqual(['hall-a', 'hall-b'])
    // The interior east wall of hall-a (x=4000) and west wall of hall-b (x=2000) are suppressed
    expect(gmView.walls.some(w => w.id === 'hall-a-e')).toBe(false)
    expect(gmView.walls.some(w => w.id === 'hall-b-w')).toBe(false)

    // 2. Clipped freestanding wall + archway preserves real source wall ID in intentOwner
    const clipRecord = derived.records.find(
      r => r.kind === 'wall-room-clip' && r.intentOwner.id === 'outer-wall',
    )
    expect(clipRecord).toBeDefined()
    expect(store.getSnapshot().walls.some(w => w.id === clipRecord!.intentOwner.id)).toBe(true)

    const archRecord = derived.records.find(r => r.kind === 'path-wall-archway')
    expect(archRecord).toBeDefined()
    expect(archRecord!.intentOwner).toEqual({ kind: 'wall', id: 'outer-wall' })
    expect(archRecord!.wallId).not.toBe('outer-wall') // clipped wall ID
    expect(store.getSnapshot().walls.some(w => w.id === archRecord!.intentOwner.id)).toBe(true)
    expect(derived.byEntityId[archRecord!.entityId]).toEqual(archRecord)

    // 3. Road × Water → bridge with custom intent
    let bridgeRecord = derived.records.find(r => r.kind === 'path-water-bridge')
    expect(bridgeRecord).toBeDefined()
    let bridgePath = gmView.paths.find(p => p.id === bridgeRecord!.entityId)!
    expect(bridgePath.material).toBe('stone-floor')
    expect(bridgePath.railing).toBe(false)

    // Move river-road off river -> bridge disappears
    expect(store.movePath('river-road', { x: 0, y: 12000 })).toBe(true)
    gmView = filterWorldForAudience(store.getSnapshot(), 'gm')
    expect(gmView.derivedRelations!.records.find(r => r.kind === 'path-water-bridge')).toBeUndefined()

    // Move river-road back -> bridge reappears WITH custom autoBridgeIntent remembered
    expect(store.movePath('river-road', { x: 0, y: -12000 })).toBe(true)
    gmView = filterWorldForAudience(store.getSnapshot(), 'gm')
    bridgeRecord = gmView.derivedRelations!.records.find(r => r.kind === 'path-water-bridge')
    expect(bridgeRecord).toBeDefined()
    bridgePath = gmView.paths.find(p => p.id === bridgeRecord!.entityId)!
    expect(bridgePath.material).toBe('stone-floor')
    expect(bridgePath.railing).toBe(false)

    // 4. Auto-door on inn's south wall with custom autoDoorIntent
    let doorRecord = gmView.derivedRelations!.records.find(
      r => r.kind === 'room-road-door' && r.intentOwner.id === 'inn',
    )
    expect(doorRecord).toBeDefined()
    expect(doorRecord!.wallId).toBe('inn-s')
    let doorWall = gmView.walls.find(w => w.id === doorRecord!.wallId)!
    let autoDoor = doorWall.openings.find(o => o.id === doorRecord!.entityId)!
    expect(autoDoor.style).toBe('arched')
    expect(autoDoor.widthMm).toBe(1100)

    // Pack ID collection picks up derived opening's packId
    expect(collectViewPackIds([gmView])).toContain('custom-door-pack')

    // Player view collects embedded assets used by visible derived bridge and auto-door
    const playerWithAssets = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(playerWithAssets.assets['bridge-tex']).toBeDefined()
    expect(playerWithAssets.assets['door-model']).toBeDefined()

    // Move inn far away -> inn's auto-door disappears
    expect(store.moveRoom('inn', { x: 0, y: 12000 })).toBe(true)
    gmView = filterWorldForAudience(store.getSnapshot(), 'gm')
    expect(
      gmView.derivedRelations!.records.find(r => r.kind === 'room-road-door' && r.intentOwner.id === 'inn'),
    ).toBeUndefined()

    // Move inn to the opposite (south) side of inn-road (road is at y=4800, inn north wall now at y=5600)
    expect(store.moveRoom('inn', { x: 0, y: -6400 })).toBe(true)
    gmView = filterWorldForAudience(store.getSnapshot(), 'gm')
    doorRecord = gmView.derivedRelations!.records.find(
      r => r.kind === 'room-road-door' && r.intentOwner.id === 'inn',
    )
    expect(doorRecord).toBeDefined()
    expect(doorRecord!.wallId).toBe('inn-n')
    doorWall = gmView.walls.find(w => w.id === doorRecord!.wallId)!
    autoDoor = doorWall.openings.find(o => o.id === doorRecord!.entityId)!
    expect(autoDoor.style).toBe('arched')
    expect(autoDoor.widthMm).toBe(1100)

    // 5. Pin auto-door as locked + secret -> auto-door yields (no duplicate), player view hides it
    const pinnedId = store.pinDerivedRelation(doorRecord!, gmView, {
      locked: true,
      secret: true,
      revealed: false,
    })
    expect(pinnedId).toBeTruthy()
    const gmAfterPin = filterWorldForAudience(store.getSnapshot(), 'gm')
    expect(
      gmAfterPin.derivedRelations!.records.find(r => r.kind === 'room-road-door' && r.intentOwner.id === 'inn'),
    ).toBeUndefined()
    const gmPinnedWall = gmAfterPin.walls.find(w => w.id === 'inn-n')!
    expect(gmPinnedWall.openings.filter(o => o.kind === 'door')).toHaveLength(1)
    expect(gmPinnedWall.openings[0].id).toBe(pinnedId)
    expect(gmPinnedWall.openings[0].secret).toBe(true)

    const playerAfterPin = filterWorldForAudience(store.getSnapshot(), 'player')
    const playerPinnedWall = playerAfterPin.walls.find(w => w.id === 'inn-n')!
    expect(playerPinnedWall.openings).toHaveLength(0)

    // Unpin restores live auto-door WITH style: 'arched', widthMm: 1100 still remembered
    expect(
      store.unpinDerivedRelation(
        { kind: 'room', id: 'inn' },
        doorRecord!.key,
        { kind: 'opening', wallId: 'inn-n', id: pinnedId! },
      ),
    ).toBe(true)
    const gmAfterUnpin = filterWorldForAudience(store.getSnapshot(), 'gm')
    const restoredRecord = gmAfterUnpin.derivedRelations!.records.find(
      r => r.kind === 'room-road-door' && r.intentOwner.id === 'inn',
    )
    expect(restoredRecord).toBeDefined()
    const restoredDoor = gmAfterUnpin.walls
      .find(w => w.id === restoredRecord!.wallId)!
      .openings.find(o => o.id === restoredRecord!.entityId)!
    expect(restoredDoor.style).toBe('arched')
    expect(restoredDoor.widthMm).toBe(1100)
    expect(restoredDoor.secret).toBe(false)
  })

  it('enforces zero privacy leakage across room fusion, GM roads, privacy masks, and embedded assets', () => {
    const secretDoorAsset = makeAsset('secret-door-model', 'model/gltf-binary')
    const secretBridgeAsset = makeAsset('secret-bridge-tex', 'image/png')
    const maskedBridgeAsset = makeAsset('masked-bridge-tex', 'image/png')

    const doc = makeBaseDoc({
      relations: { enabled: true },
      assets: {
        'secret-door-model': secretDoorAsset,
        'secret-bridge-tex': secretBridgeAsset,
        'masked-bridge-tex': maskedBridgeAsset,
      },
      rooms: [
        {
          id: 'pub-room',
          floorId,
          name: 'Public Hall',
          purpose: 'hall',
          polygonMm: rect(0, 0, 4000, 4000),
          elevationMm: 0,
          floorMaterial: 'wood-floor',
          visibility: 'public',
          fusionMode: 'open-merge',
        },
        {
          id: 'secret-room',
          floorId,
          name: 'Hidden Sanctum',
          purpose: 'vault',
          polygonMm: rect(2000, 0, 6000, 4000),
          elevationMm: 0,
          floorMaterial: 'basalt-floor',
          visibility: 'gm',
          fusionMode: 'open-merge',
          autoDoor: true,
          autoDoorIntent: {
            style: 'gate',
            assetRef: { source: 'embedded', modelAssetId: 'secret-door-model' },
          },
        },
      ],
      walls: [
        ...makeRoomWalls('pub-room', 0, 0, 4000, 4000),
        ...makeRoomWalls('secret-room', 2000, 0, 6000, 4000),
        {
          id: 'public-fence-wall',
          floorId,
          style: 'ruins-stone',
          startMm: { x: 10000, y: 0 },
          endMm: { x: 10000, y: 6000 },
          thicknessMm: 300,
          heightMm: 2800,
          elevationMm: 0,
          roomIds: [],
          blocksSight: true,
          blocksMovement: true,
          openings: [],
        },
      ],
      terrainAreas: [
        {
          id: 'secret-canal',
          floorId,
          kind: 'water',
          polygonMm: rect(20000, 0, 22000, 4000),
          elevationMm: -400,
          priority: 1,
          material: 'water-stream',
          visibility: 'public',
        },
      ],
      paths: [
        // GM-only road crossing public freestanding wall & approaching secret room
        {
          id: 'gm-secret-road',
          floorId,
          kind: 'road',
          centerlineMm: [{ x: 6800, y: 3000 }, { x: 12000, y: 3000 }],
          widthMm: 1600,
          elevationMm: 0,
          material: 'path-gravel',
          visibility: 'gm',
          autoBridgeIntent: {
            surfaceAssetRef: { source: 'embedded', assetId: 'secret-bridge-tex' },
          },
        },
        // Public road crossing water, but completely enclosed inside a player privacy mask
        {
          id: 'masked-road',
          floorId,
          kind: 'road',
          centerlineMm: [{ x: 19000, y: 2000 }, { x: 23000, y: 2000 }],
          widthMm: 1600,
          elevationMm: 0,
          material: 'path-cobble',
          visibility: 'public',
          autoBridgeIntent: {
            surfaceAssetRef: { source: 'embedded', assetId: 'masked-bridge-tex' },
          },
        },
      ],
      privacyMasks: [
        {
          id: 'fog-mask',
          floorId,
          polygonMm: rect(17000, -1000, 25000, 6000),
          preservePublicRooms: false,
        },
      ],
    })

    const gmView = filterWorldForAudience(doc, 'gm')
    const playerView = filterWorldForAudience(doc, 'player')

    // GM view fuses public + secret rooms, opens archway on public-fence-wall, and creates auto-door on secret-room
    expect(gmView.derivedRelations!.records.some(r => r.kind === 'room-room-fusion')).toBe(true)
    expect(gmView.walls.some(w => w.id === 'pub-room-e')).toBe(false)
    expect(gmView.walls.find(w => w.id === 'public-fence-wall')!.openings.some(o => o.style === 'archway')).toBe(true)
    expect(gmView.derivedRelations!.records.some(r => r.kind === 'room-road-door' && r.intentOwner.id === 'secret-room')).toBe(true)
    expect(gmView.paths.some(p => p.id.startsWith('derived:bridge:masked-road'))).toBe(true)

    // Player view: secret room filtered BEFORE fusion -> pub-room-e stays 100% intact & sealed
    expect(playerView.rooms.map(r => r.id)).toEqual(['pub-room'])
    expect(playerView.walls.some(w => w.id === 'pub-room-e')).toBe(true)
    expect(playerView.walls.find(w => w.id === 'pub-room-e')!.openings).toHaveLength(0)
    expect(playerView.derivedRelations!.records.some(r => r.sourceIds.includes('secret-room'))).toBe(false)
    expect(playerView.derivedRelations!.records.some(r => r.kind === 'room-room-fusion')).toBe(false)

    // Player view: GM-only road creates NO archway on public freestanding wall & UVTT LOS stays solid
    const playerFenceWall = playerView.walls.find(w => w.id === 'public-fence-wall')!
    expect(playerFenceWall.openings).toHaveLength(0)
    const uvtt = buildUvttDocument(playerView)
    expect(uvtt.portals).toHaveLength(0)
    const fenceLos = uvtt.line_of_sight.filter(([a, b]) => Math.abs(a.x - b.x) < 1e-6)
    expect(fenceLos.some(([a, b]) => Math.abs(Math.abs(b.y - a.y) - 6) < 1e-6)).toBe(true)

    // Player view: derived bridge strictly inside privacy mask is stripped
    expect(playerView.paths.some(p => p.id.startsWith('derived:bridge:masked-road'))).toBe(false)
    expect(playerView.derivedRelations!.records.some(r => r.kind === 'path-water-bridge')).toBe(false)

    // Player view: ZERO embedded asset leakage from secret room, GM road, or masked derived bridge
    expect(playerView.assets['secret-door-model']).toBeUndefined()
    expect(playerView.assets['secret-bridge-tex']).toBeUndefined()
    expect(playerView.assets['masked-bridge-tex']).toBeUndefined()
  })

  it('exports derived public auto-doors and road archways as UVTT portals with cut LOS segments', () => {
    const doc = makeBaseDoc({
      relations: { enabled: true },
      rooms: [
        {
          id: 'pub-inn',
          floorId,
          name: 'Inn',
          purpose: 'tavern',
          polygonMm: rect(0, 0, 4000, 4000),
          elevationMm: 0,
          floorMaterial: 'wood-floor',
          visibility: 'public',
          autoDoor: true,
        },
      ],
      walls: [
        ...makeRoomWalls('pub-inn', 0, 0, 4000, 4000),
        {
          id: 'public-wall',
          floorId,
          style: 'tavern-masonry',
          startMm: { x: 8000, y: 0 },
          endMm: { x: 8000, y: 6000 },
          thicknessMm: 300,
          heightMm: 2800,
          elevationMm: 0,
          roomIds: [],
          blocksSight: true,
          blocksMovement: true,
          openings: [],
        },
        {
          id: 'gm-wall',
          floorId,
          style: 'tavern-masonry',
          startMm: { x: 14000, y: 0 },
          endMm: { x: 14000, y: 6000 },
          thicknessMm: 300,
          heightMm: 2800,
          elevationMm: 0,
          roomIds: [],
          blocksSight: true,
          blocksMovement: true,
          openings: [],
        },
      ],
      paths: [
        {
          id: 'public-road',
          floorId,
          kind: 'road',
          centerlineMm: [{ x: 4800, y: 2000 }, { x: 10000, y: 2000 }],
          widthMm: 1400,
          elevationMm: 0,
          material: 'path-cobble',
          visibility: 'public',
        },
        {
          id: 'gm-only-road',
          floorId,
          kind: 'road',
          centerlineMm: [{ x: 12000, y: 3000 }, { x: 16000, y: 3000 }],
          widthMm: 1400,
          elevationMm: 0,
          material: 'path-cobble',
          visibility: 'gm',
        },
      ],
    })

    const gmView = filterWorldForAudience(doc, 'gm')
    const playerView = filterWorldForAudience(doc, 'player')

    const gmUvtt = buildUvttDocument(gmView)
    const playerUvtt = buildUvttDocument(playerView)

    // GM UVTT has 3 portals: auto-door + public-wall archway + gm-wall archway
    expect(gmUvtt.portals).toHaveLength(3)
    // Player UVTT has 2 portals: auto-door + public-wall archway (excludes gm-only archway)
    expect(playerUvtt.portals).toHaveLength(2)

    // Road archway on public-wall (x=8000 -> grid x=13 given bounds origin x=-5000) cuts LOS into 2 segments
    const publicWallGridX = (8000 - playerView.boundsMm.x) / 1000
    const publicWallLos = playerUvtt.line_of_sight.filter(([a, b]) =>
      Math.abs(a.x - publicWallGridX) < 1e-6 && Math.abs(b.x - publicWallGridX) < 1e-6,
    )
    expect(publicWallLos.length).toBe(2)

    // GM-only road does NOT cut gm-wall's LOS line in player UVTT (remains 1 full 6m segment)
    const gmWallGridX = (14000 - playerView.boundsMm.x) / 1000
    const gmWallLos = playerUvtt.line_of_sight.filter(([a, b]) =>
      Math.abs(a.x - gmWallGridX) < 1e-6 && Math.abs(b.x - gmWallGridX) < 1e-6,
    )
    expect(gmWallLos.length).toBe(1)
    expect(Math.abs(gmWallLos[0][1].y - gmWallLos[0][0].y)).toBeCloseTo(6, 5)
  })

  it('supports collectViewPackIds on derived junctions and foundations', () => {
    const doc = makeBaseDoc({
      relations: { enabled: true },
      floors: [
        {
          id: floorId,
          name: 'Sloped',
          index: 0,
          elevationMm: 0,
          boundsMm: { x: -2000, y: -2000, width: 12000, height: 12000 },
          heightfield: {
            originMm: { x: 0, y: 0 },
            cellSizeMm: 2000,
            cols: 4,
            rows: 4,
            rleMm: [4, 0, 4, -300, 4, -600, 4, -900],
          },
        },
      ],
      rooms: [
        {
          id: 'hill-house',
          floorId,
          packId: 'foundation-pack',
          name: 'Hill House',
          purpose: 'home',
          polygonMm: rect(1000, 1000, 5000, 5000),
          elevationMm: 0,
          floorMaterial: 'wood-floor',
          visibility: 'public',
        } satisfies RoomV2,
      ],
      walls: makeRoomWalls('hill-house', 1000, 1000, 5000, 5000),
      paths: [
        {
          id: 'road-a',
          floorId,
          packId: 'junction-pack',
          kind: 'road',
          centerlineMm: [{ x: 0, y: 7000 }, { x: 8000, y: 7000 }],
          widthMm: 1400,
          elevationMm: 0,
          material: 'path-cobble',
          visibility: 'public',
        },
        {
          id: 'road-b',
          floorId,
          packId: 'junction-pack',
          kind: 'road',
          centerlineMm: [{ x: 4000, y: 5000 }, { x: 4000, y: 9000 }],
          widthMm: 1400,
          elevationMm: 0,
          material: 'path-cobble',
          visibility: 'public',
        },
      ],
    })

    const view = filterWorldForAudience(doc, 'player')
    expect(view.derivedRelations!.foundations.length).toBeGreaterThan(0)
    expect(view.derivedRelations!.junctions.length).toBeGreaterThan(0)
    const packs = collectViewPackIds([view])
    expect(packs).toContain('foundation-pack')
    expect(packs).toContain('junction-pack')
  })

  it('bakes overlapping open-merge rooms via WorldStore.bakeRoomFusion with full undo/redo round-trip', () => {
    const doc = makeBaseDoc({
      relations: { enabled: true },
      rooms: [
        {
          id: 'wing-a',
          floorId,
          name: 'Wing A',
          purpose: 'hall',
          polygonMm: rect(0, 0, 4000, 4000),
          elevationMm: 0,
          floorMaterial: 'wood-floor',
          visibility: 'public',
          fusionMode: 'open-merge',
        },
        {
          id: 'wing-b',
          floorId,
          name: 'Wing B',
          purpose: 'hall',
          polygonMm: rect(2000, 0, 6000, 4000),
          elevationMm: 0,
          floorMaterial: 'wood-floor',
          visibility: 'public',
          fusionMode: 'open-merge',
        },
      ],
      walls: [
        ...makeRoomWalls('wing-a', 0, 0, 4000, 4000),
        ...makeRoomWalls('wing-b', 2000, 0, 6000, 4000),
      ],
    })

    const store = new WorldStore(doc)
    const beforeBake = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(beforeBake.derivedRelations!.records.some(r => r.kind === 'room-room-fusion')).toBe(true)

    const bakedId = store.bakeRoomFusion(['wing-a', 'wing-b'])
    expect(bakedId).toBeTruthy()
    const afterBake = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(afterBake.rooms).toHaveLength(1)
    expect(afterBake.rooms[0].id).toBe(bakedId)
    expect(afterBake.derivedRelations!.records.some(r => r.kind === 'room-room-fusion')).toBe(false)

    // Undo restores both original rooms and live open-merge relation
    expect(store.undo()).toBe(true)
    const afterUndo = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(afterUndo.rooms.map(r => r.id).sort()).toEqual(['wing-a', 'wing-b'])
    expect(afterUndo.derivedRelations!.records.some(r => r.kind === 'room-room-fusion')).toBe(true)

    // Redo re-applies the single baked room
    expect(store.redo()).toBe(true)
    const afterRedo = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(afterRedo.rooms).toHaveLength(1)
    expect(afterRedo.rooms[0].id).toBe(bakedId)
  })
})
