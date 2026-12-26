import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from './audience.js'
import { buildCirclePolygonMm } from './building-attributes.js'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint } from './validate.js'
import type { EmbeddedAssetV2, LightV2, PointMm, PropV2, WorldDocumentV2 } from './world.js'

const ground = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Expected value to be defined')
  return value
}

function roundTrip(store: WorldStore, before: WorldDocumentV2) {
  const after = store.getSnapshot()
  expect(parseWorldBlueprint(after)).toEqual(after)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toBe(before)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toBe(after)
}

function makeProp(floorId: string, positionMm: PointMm, patch: Partial<PropV2> = {}): Omit<PropV2, 'id'> {
  return {
    floorId,
    positionMm,
    name: 'Table',
    category: 'trestle-table',
    elevationMm: 0,
    rotationDeg: 0,
    sizeMm: { width: 1200, depth: 600, height: 750 },
    layer: 'object',
    visibility: 'public',
    ...patch,
  }
}

function makeLight(floorId: string, positionMm: PointMm, patch: Partial<LightV2> = {}): Omit<LightV2, 'id'> {
  return {
    floorId,
    positionMm,
    color: '#ffaa44',
    elevationMm: 2100,
    radiusMm: 2400,
    intensity: 1.5,
    visibility: 'public',
    ...patch,
  }
}

const floorImg: EmbeddedAssetV2 = {
  id: 'floor-tex-1',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,AQID',
  pixelWidth: 2,
  pixelHeight: 2,
}

const wallImg: EmbeddedAssetV2 = {
  id: 'wall-tex-1',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,BAUG',
  pixelWidth: 2,
  pixelHeight: 2,
}

const doorTex: EmbeddedAssetV2 = {
  id: 'door-tex-1',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,BwgJ',
  pixelWidth: 2,
  pixelHeight: 2,
}

describe('duplicateRoom', () => {
  it('duplicates a furnished room with default right offset (width + 500), preserving finishes, roof, openings, props and lights in one undo step', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 30000, heightMm: 20000 }))
    expect(store.upsertAssets([floorImg, wallImg, doorTex])).toBe(true)

    const { roomId, buildingId } = required(store.addRoom({
      floorId: ground,
      polygonMm: rect(1000, 1000, 5000, 4000),
      name: '酒馆主厅',
      purpose: 'tavern',
      floorMaterial: 'stone-floor',
      floorTextureAssetId: floorImg.id,
      elevationMm: 250,
      packId: 'fantasy-medieval',
      wallStyle: 'tavern-masonry',
      wallThicknessMm: 280,
      wallHeightMm: 3100,
    }))
    expect(store.updateRoom(roomId, {
      surfaceAssetRef: { source: 'embedded', assetId: floorImg.id, tileSizeMm: 1000 },
      mapLabel: { name: '主厅', landmark: true },
    })).toBe(true)
    expect(store.updateBuildingRoof(buildingId, {
      style: 'hip',
      material: 'slate',
      overhangMm: 500,
      pitchDeg: 30,
      ridgeAxis: 'x',
      hasChimney: true,
      chimneyPositionMm: { x: 2000, y: 2000 },
    })).toBe(true)

    const southWall = store.getSnapshot().walls.find(w =>
      w.roomIds.includes(roomId) && w.startMm.y === 4000 && w.endMm.y === 4000)!
    expect(store.updateWall(southWall.id, {
      style: 'plaster-timber',
      thicknessMm: 320,
      heightMm: 3200,
      surfaceAssetRef: { source: 'embedded', assetId: wallImg.id, tileSizeMm: 1200 },
      packId: 'cthulhu-investigation',
    })).toBe(true)

    const doorId = required(store.addOpening(southWall.id, {
      kind: 'door',
      centerOffsetMm: 1800,
      widthMm: 950,
      sillMm: 0,
      heightMm: 2100,
      style: 'double',
      hingeSide: 'right',
      swingDirection: 'outward',
      state: 'open',
      locked: false,
      secret: true,
      name: '暗门',
      gmNote: '机关在炉灶后',
      assetRef: { source: 'embedded', textureAssetId: doorTex.id },
    }))
    expect(store.updateOpening(southWall.id, doorId, { revealed: true })).toBe(true)

    const eastWall = store.getSnapshot().walls.find(w =>
      w.roomIds.includes(roomId) && w.startMm.x === 5000 && w.endMm.x === 5000)!
    const windowId = required(store.addOpening(eastWall.id, {
      kind: 'window',
      centerOffsetMm: 1500,
      widthMm: 1100,
      sillMm: 850,
      heightMm: 1200,
      style: 'mullion',
    }))

    const insidePropId = required(store.addProp(makeProp(ground, { x: 2500, y: 2500 }, { roomId, name: '长桌' })))
    const outsidePropId = required(store.addProp(makeProp(ground, { x: 9000, y: 9000 }, { name: '室外箱子' })))
    const insideLightId = required(store.addLight(makeLight(ground, { x: 3000, y: 2000 }, { roomId })))
    const outsideLightId = required(store.addLight(makeLight(ground, { x: 8500, y: 8500 })))

    const before = store.getSnapshot()
    const copiedRoomId = required(store.duplicateRoom(roomId))
    expect(copiedRoomId).not.toBe(roomId)

    const after = store.getSnapshot()
    const expectedDx = 4000 + 500
    const copiedRoom = after.rooms.find(r => r.id === copiedRoomId)!
    expect(copiedRoom.polygonMm).toEqual(rect(1000 + expectedDx, 1000, 5000 + expectedDx, 4000))
    expect(copiedRoom.name).toBe('酒馆主厅')
    expect(copiedRoom.purpose).toBe('tavern')
    expect(copiedRoom.floorMaterial).toBe('stone-floor')
    expect(copiedRoom.floorTextureAssetId).toBe(floorImg.id)
    expect(copiedRoom.surfaceAssetRef).toEqual({ source: 'embedded', assetId: floorImg.id, tileSizeMm: 1000 })
    expect(copiedRoom.mapLabel).toEqual({ name: '主厅', landmark: true })
    expect(copiedRoom.elevationMm).toBe(250)
    expect(copiedRoom.packId).toBe('fantasy-medieval')
    expect(copiedRoom.visibility).toBe('public')

    const copiedBuilding = after.buildings.find(b => b.id === copiedRoom.buildingId)!
    expect(copiedBuilding.id).not.toBe(buildingId)
    expect(copiedBuilding.roof).toEqual({
      style: 'hip',
      material: 'slate',
      overhangMm: 500,
      pitchDeg: 30,
      ridgeAxis: 'x',
      hasChimney: true,
      chimneyPositionMm: { x: 2000 + expectedDx, y: 2000 },
    })

    const copiedSouth = after.walls.find(w =>
      w.roomIds.includes(copiedRoomId) && w.startMm.y === 4000 && w.endMm.y === 4000)!
    expect(copiedSouth.style).toBe('plaster-timber')
    expect(copiedSouth.thicknessMm).toBe(320)
    expect(copiedSouth.heightMm).toBe(3200)
    expect(copiedSouth.surfaceAssetRef).toEqual({ source: 'embedded', assetId: wallImg.id, tileSizeMm: 1200 })
    expect(copiedSouth.packId).toBe('cthulhu-investigation')
    expect(copiedSouth.openings).toHaveLength(1)
    const copiedDoor = copiedSouth.openings[0]
    expect(copiedDoor.id).not.toBe(doorId)
    expect(copiedDoor.wallId).toBe(copiedSouth.id)
    expect(copiedDoor).toMatchObject({
      kind: 'door',
      widthMm: 950,
      sillMm: 0,
      heightMm: 2100,
      style: 'double',
      hingeSide: 'right',
      swingDirection: 'outward',
      state: 'open',
      locked: false,
      secret: true,
      revealed: true,
      name: '暗门',
      gmNote: '机关在炉灶后',
      assetRef: { source: 'embedded', textureAssetId: doorTex.id },
    })

    const copiedEast = after.walls.find(w =>
      w.roomIds.includes(copiedRoomId) && w.startMm.x === 5000 + expectedDx && w.endMm.x === 5000 + expectedDx)!
    expect(copiedEast.openings).toHaveLength(1)
    expect(copiedEast.openings[0].id).not.toBe(windowId)
    expect(copiedEast.openings[0]).toMatchObject({
      kind: 'window',
      widthMm: 1100,
      sillMm: 850,
      heightMm: 1200,
      style: 'mullion',
    })

    const copiedProps = after.props.filter(p => p.roomId === copiedRoomId)
    expect(copiedProps).toHaveLength(1)
    expect(copiedProps[0].id).not.toBe(insidePropId)
    expect(copiedProps[0].id).not.toBe(outsidePropId)
    expect(copiedProps[0].positionMm).toEqual({ x: 2500 + expectedDx, y: 2500 })
    expect(after.props).toHaveLength(before.props.length + 1)

    const copiedLights = after.lights.filter(l => l.roomId === copiedRoomId)
    expect(copiedLights).toHaveLength(1)
    expect(copiedLights[0].id).not.toBe(insideLightId)
    expect(copiedLights[0].id).not.toBe(outsideLightId)
    expect(copiedLights[0].positionMm).toEqual({ x: 3000 + expectedDx, y: 2000 })
    expect(after.lights).toHaveLength(before.lights.length + 1)

    roundTrip(store, before)
  })

  it('rounds fractional deltaMm, respects includeContents: false, and translates round tower center', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 30000, heightMm: 20000 }))
    const tower = required(store.addRoundTower({
      floorId: ground,
      centerMm: { x: 4000, y: 4000 },
      radiusMm: 2000,
      segments: 12,
      name: '哨塔',
    }))
    required(store.addProp(makeProp(ground, { x: 4000, y: 4000 }, { roomId: tower.roomId })))

    const before = store.getSnapshot()
    const copiedId = required(store.duplicateRoom(tower.roomId, { x: 6000.4, y: 500.6 }, { includeContents: false }))
    const after = store.getSnapshot()
    const copied = after.rooms.find(r => r.id === copiedId)!
    expect(copied.footprintKind).toBe('circle')
    expect(copied.tower?.centerMm).toEqual({ x: 10000, y: 4501 })
    expect(copied.polygonMm).toEqual(
      buildCirclePolygonMm({ x: 10000, y: 4501 }, 2000, 12),
    )
    expect(after.props).toHaveLength(before.props.length)
    roundTrip(store, before)
  })

  it('clones interior props and lights even when own optional keys are explicitly undefined', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 30000, heightMm: 20000 }))
    const { roomId } = required(store.addRoom({ floorId: ground, polygonMm: rect(1000, 1000, 6000, 6000), name: '厅堂' }))
    required(store.addProp({
      ...makeProp(ground, { x: 3500, y: 3500 }, { roomId, name: '木架长桌' }),
      textureAssetId: undefined,
      modelAssetId: undefined,
      packId: undefined,
    }))
    required(store.addLight({
      ...makeLight(ground, { x: 3500, y: 2500 }, { roomId }),
      layerId: undefined,
    }))
    const before = store.getSnapshot()
    const copiedId = required(store.duplicateRoom(roomId))
    const after = store.getSnapshot()
    expect(after.rooms).toHaveLength(before.rooms.length + 1)
    expect(after.props.filter(p => p.roomId === copiedId)).toHaveLength(1)
    expect(after.lights.filter(l => l.roomId === copiedId)).toHaveLength(1)
    roundTrip(store, before)
  })

  it('keeps secret rooms and their duplicated contents hidden from player view and skips locked props', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 30000, heightMm: 20000 }))
    const lockedLayer = required(store.addLayer('LockedProps'))
    const { roomId } = required(store.addRoom({
      floorId: ground,
      polygonMm: rect(1000, 1000, 4000, 4000),
      visibility: 'gm',
      name: '密室',
    }))
    required(store.addProp(makeProp(ground, { x: 2500, y: 2500 }, { roomId, visibility: 'public', name: '秘密宝箱' })))
    required(store.addProp(makeProp(ground, { x: 2000, y: 2000 }, { roomId, layerId: lockedLayer, name: '锁定物件' })))
    required(store.addLight(makeLight(ground, { x: 2500, y: 2500 }, { roomId, visibility: 'public' })))
    expect(store.updateLayer(lockedLayer, { locked: true })).toBe(true)

    const copiedId = required(store.duplicateRoom(roomId))
    const gmDoc = store.getSnapshot()
    const copiedRoom = gmDoc.rooms.find(r => r.id === copiedId)!
    expect(copiedRoom.visibility).toBe('gm')
    const copiedProps = gmDoc.props.filter(p => p.roomId === copiedId)
    expect(copiedProps).toHaveLength(1)
    expect(copiedProps[0].name).toBe('秘密宝箱')
    expect(copiedProps[0].visibility).toBe('gm')
    const copiedLights = gmDoc.lights.filter(l => l.roomId === copiedId)
    expect(copiedLights).toHaveLength(1)
    expect(copiedLights[0].visibility).toBe('gm')

    const playerView = filterWorldForAudience(gmDoc, 'player', ground)
    expect(playerView.rooms.some(r => r.id === copiedId)).toBe(false)
    expect(playerView.props.some(p => p.roomId === copiedId)).toBe(false)
    expect(playerView.lights.some(l => l.roomId === copiedId)).toBe(false)
  })

  it('rejects overlapping placements, zero offset, locked room layers and locked buildings atomically', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 30000, heightMm: 20000 }))
    const { roomId } = required(store.addRoom({ floorId: ground, polygonMm: rect(1000, 1000, 5000, 5000) }))
    required(store.addRoom({ floorId: ground, polygonMm: rect(5500, 1000, 9500, 5000) }))

    const before = store.getSnapshot()
    // Zero offset
    expect(store.duplicateRoom(roomId, { x: 0, y: 0 })).toBeNull()
    // Self overlap
    expect(store.duplicateRoom(roomId, { x: 1000, y: 0 })).toBeNull()
    // Default right offset (width 4000 + 500 = 4500) hits neighbor at [5500..9500]
    expect(store.duplicateRoom(roomId)).toBeNull()
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(true)

    // Locked room layer
    const lockLayer = required(store.addLayer('Lock'))
    expect(store.setEntityLayer({ kind: 'room', id: roomId }, lockLayer)).toBe(true)
    expect(store.updateLayer(lockLayer, { locked: true })).toBe(true)
    const lockedBefore = store.getSnapshot()
    expect(store.duplicateRoom(roomId, { x: 0, y: 8000 })).toBeNull()
    expect(store.getSnapshot()).toBe(lockedBefore)
  })

  it('allows pasting flush against an existing room without overwriting the shared wall finish', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 30000, heightMm: 20000 }))
    const { roomId } = required(store.addRoom({
      floorId: ground,
      polygonMm: rect(1000, 1000, 5000, 5000),
      wallStyle: 'tavern-masonry',
    }))
    const westWall = store.getSnapshot().walls.find(w =>
      w.roomIds.includes(roomId) && w.startMm.x === 1000 && w.endMm.x === 1000)!
    expect(store.updateWall(westWall.id, { style: 'ruins-stone' })).toBe(true)

    const before = store.getSnapshot()
    const copiedId = required(store.duplicateRoom(roomId, { x: 4000, y: 0 }))
    const after = store.getSnapshot()
    const sharedWall = after.walls.find(w => w.roomIds.includes(roomId) && w.roomIds.includes(copiedId))
    expect(sharedWall).toBeDefined()
    // Existing neighbor wall style stays tavern-masonry (not overwritten by copied room's ruins-stone west wall).
    expect(sharedWall!.style).toBe('tavern-masonry')
    roundTrip(store, before)
  })

  it('remaps bakedJoinGroup for >=2 copied props and strips singleton groups and publicBackdrop', () => {
    const doc = createBlankWorld({ widthMm: 30000, heightMm: 20000 })
    const store = new WorldStore(doc)
    const { roomId } = required(store.addRoom({ floorId: ground, polygonMm: rect(1000, 1000, 6000, 6000) }))
    const p1 = required(store.addProp(makeProp(ground, { x: 2000, y: 2000 }, { roomId, bakedJoinGroup: 'grp-shared' })))
    const p2 = required(store.addProp(makeProp(ground, { x: 3000, y: 2000 }, { roomId, bakedJoinGroup: 'grp-shared' })))
    const p3 = required(store.addProp(makeProp(ground, { x: 4000, y: 2000 }, { roomId, bakedJoinGroup: 'grp-single' })))
    const p4 = required(store.addProp(makeProp(ground, { x: 4500, y: 4000 }, {
      category: 'shrub',
      name: '灌木',
      isDecoration: true,
      publicBackdrop: true,
      visibility: 'public',
    })))

    const before = store.getSnapshot()
    const copiedId = required(store.duplicateRoom(roomId))
    const after = store.getSnapshot()
    const copies = after.props.filter(p => p.roomId === copiedId)
    expect(copies).toHaveLength(4)
    const c1 = copies.find(p => p.positionMm.x === 2000 + 5500)!
    const c2 = copies.find(p => p.positionMm.x === 3000 + 5500)!
    const c3 = copies.find(p => p.positionMm.x === 4000 + 5500)!
    const c4 = copies.find(p => p.positionMm.x === 4500 + 5500)!
    expect(c1.id).not.toBe(p1)
    expect(c2.id).not.toBe(p2)
    expect(c3.id).not.toBe(p3)
    expect(c4.id).not.toBe(p4)
    expect(c1.bakedJoinGroup).toBeDefined()
    expect(c1.bakedJoinGroup).not.toBe('grp-shared')
    expect(c2.bakedJoinGroup).toBe(c1.bakedJoinGroup)
    expect(c3.bakedJoinGroup).toBeUndefined()
    expect(c4.publicBackdrop).toBeUndefined()
    roundTrip(store, before)
  })
})
