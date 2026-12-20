import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from '../audience.js'
import { WorldStore } from '../commands.js'
import { polygonAreaMm2 } from '../drawing.js'
import { createBlankWorld } from '../starter-scenes.js'
import { distancePointToSegmentMm } from '../topology.js'
import { parseWorldBlueprint } from '../validate.js'
import type {
  EmbeddedAssetV2,
  FrontageV2,
  PathV2,
  PointMm,
  WorldDocumentV2,
} from '../world.js'

const GROUND = 'ground'

const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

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

function makeRoom(
  store: WorldStore,
  polygonMm: PointMm[],
  extra: Partial<Parameters<WorldStore['addRoom']>[0]> = {},
) {
  return required(store.addRoom({ floorId: GROUND, polygonMm, ...extra }))
}

function makeRoad(store: WorldStore, centerlineMm: PointMm[], patch: Partial<PathV2> = {}) {
  return required(store.addPath({
    floorId: GROUND,
    kind: 'road',
    centerlineMm,
    widthMm: 1600,
    elevationMm: 0,
    material: 'path-cobble',
    visibility: 'public',
    ...patch,
  }))
}

function findWallOnSegment(doc: WorldDocumentV2, a: PointMm, b: PointMm) {
  return doc.walls.find(w => {
    const da = distancePointToSegmentMm(a, w.startMm, w.endMm).distMm
    const db = distancePointToSegmentMm(b, w.startMm, w.endMm).distMm
    return da < 1 && db < 1
  })
}

const sampleFrontage: FrontageV2 = {
  storeys: 2,
  roofTone: 'slate',
  wallStyle: 'tavern-masonry',
  roof: {
    style: 'gable',
    material: 'slate',
    overhangMm: 400,
    pitchDeg: 32,
    ridgeAxis: 'auto',
  },
}

const sampleImageAsset: EmbeddedAssetV2 = {
  id: 'tex-custom-door',
  mimeType: 'image/png',
  pixelWidth: 64,
  pixelHeight: 64,
}

describe('setWorldRelations', () => {
  it('enables, merges partially, clears with null, rejects invalid keys, and supports undo/redo', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const initial = store.getSnapshot()
    expect(initial.relations).toBeUndefined()

    expect(store.setWorldRelations({ enabled: true, autoBridge: false })).toBe(true)
    expect(store.getSnapshot().relations).toEqual({ enabled: true, autoBridge: false })
    roundTrip(store, initial)

    const afterEnable = store.getSnapshot()
    expect(store.setWorldRelations({ autoRoomFusion: false })).toBe(true)
    expect(store.getSnapshot().relations).toEqual({
      enabled: true,
      autoBridge: false,
      autoRoomFusion: false,
    })
    roundTrip(store, afterEnable)

    // Unknown property rejected by strictObject schema.
    const beforeBad = store.getSnapshot()
    expect(store.setWorldRelations({ unknownFlag: true } as never)).toBe(false)
    expect(store.getSnapshot()).toBe(beforeBad)
    expect(store.getLastError()).toBeTruthy()

    // Clear completely with null.
    expect(store.setWorldRelations(null)).toBe(true)
    expect(store.getSnapshot().relations).toBeUndefined()
    roundTrip(store, beforeBad)

    // Clearing again is a no-op.
    expect(store.setWorldRelations(null)).toBe(false)
  })
})

describe('setRoomFusionMode & setEntityAutoRelations', () => {
  it('sets and clears room/wall/path toggles with undo/redo and honors locked layers', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const lockedLayer = required(store.addLayer('Locked'))
    const { roomId } = makeRoom(store, rect(1000, 1000, 5000, 5000))
    const { roomId: lockedRoomId } = makeRoom(store, rect(7000, 1000, 11000, 5000), { layerId: lockedLayer })
    const wallId = required(store.addWall({ floorId: GROUND, startMm: { x: 1000, y: 7000 }, endMm: { x: 6000, y: 7000 } }))
    const pathId = makeRoad(store, [{ x: 1000, y: 9000 }, { x: 6000, y: 9000 }])
    const lockedWallId = required(store.addWall({
      floorId: GROUND,
      startMm: { x: 7000, y: 7000 },
      endMm: { x: 11000, y: 7000 },
      layerId: lockedLayer,
    }))
    const lockedPathId = makeRoad(store, [{ x: 7000, y: 9000 }, { x: 11000, y: 9000 }], { layerId: lockedLayer })
    expect(store.updateLayer(lockedLayer, { locked: true })).toBe(true)

    const before = store.getSnapshot()

    expect(store.setRoomFusionMode(roomId, 'party-door')).toBe(true)
    expect(store.getSnapshot().rooms.find(r => r.id === roomId)?.fusionMode).toBe('party-door')
    roundTrip(store, before)

    expect(store.setEntityAutoRelations({ kind: 'room', id: roomId }, { autoDoor: false, fusionMode: 'exterior-only' })).toBe(true)
    let room = store.getSnapshot().rooms.find(r => r.id === roomId)!
    expect(room.autoDoor).toBe(false)
    expect(room.fusionMode).toBe('exterior-only')

    expect(store.setRoomFusionMode(roomId, null)).toBe(true)
    room = store.getSnapshot().rooms.find(r => r.id === roomId)!
    expect(room.fusionMode).toBeUndefined()

    expect(store.setEntityAutoRelations({ kind: 'wall', id: wallId }, { autoArchway: false, autoWallClip: false })).toBe(true)
    const wall = store.getSnapshot().walls.find(w => w.id === wallId)!
    expect(wall.autoArchway).toBe(false)
    expect(wall.autoWallClip).toBe(false)

    expect(store.setEntityAutoRelations({ kind: 'path', id: pathId }, { autoBridge: false, autoStairs: true })).toBe(true)
    const path = store.getSnapshot().paths.find(p => p.id === pathId)!
    expect(path.autoBridge).toBe(false)
    expect(path.autoStairs).toBe(true)

    // Locked layers reject every mutation.
    const lockedSnap = store.getSnapshot()
    expect(store.setRoomFusionMode(lockedRoomId, 'open-merge')).toBe(false)
    expect(store.setEntityAutoRelations({ kind: 'room', id: lockedRoomId }, { autoDoor: false })).toBe(false)
    expect(store.setEntityAutoRelations({ kind: 'wall', id: lockedWallId }, { autoArchway: false })).toBe(false)
    expect(store.setEntityAutoRelations({ kind: 'path', id: lockedPathId }, { autoBridge: false })).toBe(false)
    expect(store.getSnapshot()).toBe(lockedSnap)
  })
})

describe('updateDerivedStyleIntent', () => {
  it('persists custom door/arch/bridge/stairs intents without pinning, merges cleanly, validates inputs, and supports undo/redo', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    expect(store.upsertAsset(sampleImageAsset)).toBe(true)
    const { roomId } = makeRoom(store, rect(1000, 1000, 5000, 5000))
    const wallId = required(store.addWall({ floorId: GROUND, startMm: { x: 1000, y: 7000 }, endMm: { x: 6000, y: 7000 } }))
    const pathId = makeRoad(store, [{ x: 1000, y: 9000 }, { x: 8000, y: 9000 }])

    const beforeDoor = store.getSnapshot()
    expect(store.updateDerivedStyleIntent(
      { kind: 'room', id: roomId },
      'door',
      {
        style: 'double',
        widthMm: 1400,
        heightMm: 2200,
        assetRef: { source: 'embedded', textureAssetId: sampleImageAsset.id },
      },
    )).toBe(true)
    let room = store.getSnapshot().rooms.find(r => r.id === roomId)!
    expect(room.autoDoorIntent).toEqual({
      style: 'double',
      widthMm: 1400,
      heightMm: 2200,
      assetRef: { source: 'embedded', textureAssetId: sampleImageAsset.id },
    })
    expect(room.pinnedAutoDoor).toBeUndefined()
    roundTrip(store, beforeDoor)

    // Undefined clears individual field while preserving others.
    expect(store.updateDerivedStyleIntent(
      { kind: 'room', id: roomId },
      'door',
      { heightMm: undefined, hingeSide: 'right' },
    )).toBe(true)
    room = store.getSnapshot().rooms.find(r => r.id === roomId)!
    expect(room.autoDoorIntent).toEqual({
      style: 'double',
      widthMm: 1400,
      hingeSide: 'right',
      assetRef: { source: 'embedded', textureAssetId: sampleImageAsset.id },
    })
    expect(room.pinnedAutoDoor).toBeUndefined()

    // Arch intent on wall without pinning.
    expect(store.updateDerivedStyleIntent(
      { kind: 'wall', id: wallId },
      'arch',
      { style: 'gate', widthMm: 2000, lowFenceHeightMm: 1100 },
    )).toBe(true)
    const wall = store.getSnapshot().walls.find(w => w.id === wallId)!
    expect(wall.autoArchIntent).toEqual({ style: 'gate', widthMm: 2000, lowFenceHeightMm: 1100 })
    expect(wall.pinnedRelationKeys).toBeUndefined()

    // Bridge & stairs intents on path without pinning.
    expect(store.updateDerivedStyleIntent(
      { kind: 'path', id: pathId },
      'bridge',
      { material: 'bridge-timber', railing: true, widthDeltaMm: 400 },
    )).toBe(true)
    expect(store.updateDerivedStyleIntent(
      { kind: 'path', id: pathId },
      'stairs',
      { material: 'stone-floor', railing: false, slopeThreshold: 0.25 },
    )).toBe(true)
    let path = store.getSnapshot().paths.find(p => p.id === pathId)!
    expect(path.autoBridgeIntent).toEqual({ material: 'bridge-timber', railing: true, widthDeltaMm: 400 })
    expect(path.autoStairIntent).toEqual({ material: 'stone-floor', railing: false, slopeThreshold: 0.25 })
    expect(path.pinnedRelationKeys).toBeUndefined()

    // Validation rejections.
    const validSnap = store.getSnapshot()
    expect(store.updateDerivedStyleIntent({ kind: 'room', id: roomId }, 'door', { widthMm: -100 })).toBe(false)
    expect(store.updateDerivedStyleIntent({ kind: 'room', id: roomId }, 'door', {
      assetRef: { source: 'embedded', textureAssetId: 'missing-asset' },
    })).toBe(false)
    expect(store.updateDerivedStyleIntent({ kind: 'room', id: roomId }, 'door', { bogus: 1 } as never)).toBe(false)
    expect(store.updateDerivedStyleIntent({ kind: 'room', id: roomId }, 'bridge', { railing: true })).toBe(false)
    expect(store.getSnapshot()).toBe(validSnap)

    // Null clears the intent cleanly.
    expect(store.updateDerivedStyleIntent({ kind: 'path', id: pathId }, 'bridge', null)).toBe(true)
    path = store.getSnapshot().paths.find(p => p.id === pathId)!
    expect(path.autoBridgeIntent).toBeUndefined()
    expect(path.autoStairIntent).toEqual({ material: 'stone-floor', railing: false, slopeThreshold: 0.25 })
    roundTrip(store, validSnap)
  })

  it('rejects style intent updates on locked layers', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const lockedLayer = required(store.addLayer('Locked'))
    const { roomId } = makeRoom(store, rect(1000, 1000, 5000, 5000), { layerId: lockedLayer })
    const wallId = required(store.addWall({
      floorId: GROUND,
      startMm: { x: 1000, y: 7000 },
      endMm: { x: 6000, y: 7000 },
      layerId: lockedLayer,
    }))
    const pathId = makeRoad(store, [{ x: 1000, y: 9000 }, { x: 6000, y: 9000 }], { layerId: lockedLayer })
    expect(store.updateLayer(lockedLayer, { locked: true })).toBe(true)
    const before = store.getSnapshot()

    expect(store.updateDerivedStyleIntent({ kind: 'room', id: roomId }, 'door', { style: 'gate' })).toBe(false)
    expect(store.updateDerivedStyleIntent({ kind: 'wall', id: wallId }, 'arch', { style: 'archway' })).toBe(false)
    expect(store.updateDerivedStyleIntent({ kind: 'path', id: pathId }, 'bridge', { railing: true })).toBe(false)
    expect(store.updateDerivedStyleIntent({ kind: 'path', id: pathId }, 'stairs', { railing: true })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
  })
})

describe('pinDerivedRelation & unpinDerivedRelation', () => {
  it('pins a derived auto-door with overrides, undoes atomically, and unpins while preserving autoDoorIntent', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const { roomId } = makeRoom(store, rect(1000, 1000, 5000, 5000))
    const southWall = required(findWallOnSegment(store.getSnapshot(), { x: 1000, y: 5000 }, { x: 5000, y: 5000 }))
    expect(store.updateDerivedStyleIntent({ kind: 'room', id: roomId }, 'door', { style: 'double', widthMm: 1200 })).toBe(true)

    makeRoad(store, [{ x: 500, y: 6000 }, { x: 10000, y: 6000 }])
    store.setWorldRelations({ enabled: true })
    const beforePin = store.getSnapshot()
    const view = filterWorldForAudience(beforePin, 'gm')
    const record = required(view.derivedRelations?.records.find(item => item.kind === 'room-road-door'))

    const pinnedId = required(store.pinDerivedRelation(record, view, { secret: true, revealed: false, locked: true }))
    const afterPin = store.getSnapshot()
    const pinnedRoom = afterPin.rooms.find(r => r.id === roomId)!
    const pinnedOpening = afterPin.walls.find(w => w.id === southWall.id)!.openings.find(o => o.id === pinnedId)!
    expect(pinnedRoom.pinnedAutoDoor).toBe(true)
    expect(pinnedRoom.autoDoorIntent).toEqual({ style: 'double', widthMm: 1200 })
    expect(pinnedOpening.secret).toBe(true)
    expect(pinnedOpening.revealed).toBe(false)
    expect(pinnedOpening.locked).toBe(true)
    expect(pinnedOpening.style).toBe('double')
    expect(pinnedOpening.centerOffsetMm).toBe(2000)

    // Pinning undoes atomically in ONE step.
    roundTrip(store, beforePin)

    // Unpinning clears pinnedAutoDoor and removes the explicit opening in ONE step,
    // while PRESERVING autoDoorIntent!
    expect(store.unpinDerivedRelation(
      { kind: 'room', id: roomId },
      record.key,
      { kind: 'opening', wallId: southWall.id, id: pinnedId },
    )).toBe(true)
    const afterUnpin = store.getSnapshot()
    const unpinnedRoom = afterUnpin.rooms.find(r => r.id === roomId)!
    expect(unpinnedRoom.pinnedAutoDoor).toBeUndefined()
    expect(unpinnedRoom.autoDoorIntent).toEqual({ style: 'double', widthMm: 1200 })
    expect(afterUnpin.walls.find(w => w.id === southWall.id)!.openings).toHaveLength(0)
    roundTrip(store, afterPin)
  })

  it('pins a derived archway from a split/clipped view wall onto its collinear doc wall and deduplicates keys', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const wallId = required(store.addWall({ floorId: GROUND, startMm: { x: 1000, y: 4000 }, endMm: { x: 9000, y: 4000 } }))
    expect(store.updateDerivedStyleIntent({ kind: 'wall', id: wallId }, 'arch', { style: 'archway', widthMm: 1800 })).toBe(true)

    makeRoom(store, rect(200, 2400, 3000, 5200))
    makeRoad(store, [{ x: 5000, y: 1000 }, { x: 5000, y: 8000 }])
    expect(store.setWorldRelations({ enabled: true, autoRoadDoor: false })).toBe(true)
    const beforePin = store.getSnapshot()
    const view = filterWorldForAudience(beforePin, 'gm')
    const record = required(view.derivedRelations?.records.find(item => item.kind === 'path-wall-archway'))
    expect(record.wallId).not.toBe(wallId)

    const pinnedId = required(store.pinDerivedRelation(record, view))
    const wall = store.getSnapshot().walls.find(w => w.id === wallId)!
    expect(wall.pinnedRelationKeys).toEqual([record.key])
    expect(wall.openings).toHaveLength(1)
    expect(wall.openings[0].id).toBe(pinnedId)
    expect(wall.openings[0].wallId).toBe(wallId)
    expect(wall.openings[0].centerOffsetMm).toBe(4000)
    roundTrip(store, beforePin)

    // Unpin removes key and opening while preserving autoArchIntent.
    expect(store.unpinDerivedRelation(
      { kind: 'wall', id: wallId },
      record.key,
      { kind: 'opening', wallId, id: pinnedId },
    )).toBe(true)
    const afterUnpin = store.getSnapshot().walls.find(w => w.id === wallId)!
    expect(afterUnpin.pinnedRelationKeys).toBeUndefined()
    expect(afterUnpin.autoArchIntent).toEqual({ style: 'archway', widthMm: 1800 })
    expect(afterUnpin.openings).toHaveLength(0)
  })

  it('pins a derived auto-bridge onto doc.paths, records pinnedRelationKeys, undoes atomically, and unpins while preserving autoBridgeIntent', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const roadId = makeRoad(store, [{ x: 1000, y: 5000 }, { x: 15000, y: 5000 }])
    expect(store.updateDerivedStyleIntent(
      { kind: 'path', id: roadId },
      'bridge',
      { material: 'bridge-timber', railing: true, widthDeltaMm: 300 },
    )).toBe(true)

    store.addTerrainArea({ floorId: GROUND, kind: 'water', polygonMm: rect(6400, 3000, 9600, 7000),
      visibility: 'public', priority: 1, elevationMm: -600, material: 'water-stream' })
    store.setWorldRelations({ enabled: true })
    const beforePin = store.getSnapshot()
    const view = filterWorldForAudience(beforePin, 'gm')
    const record = required(view.derivedRelations?.records.find(item => item.kind === 'path-water-bridge'))

    const bridgeId = required(store.pinDerivedRelation(record, view, { widthMm: 2200 }))
    const afterPin = store.getSnapshot()
    const ownerRoad = afterPin.paths.find(p => p.id === roadId)!
    const explicitBridge = afterPin.paths.find(p => p.id === bridgeId)!
    expect(ownerRoad.pinnedRelationKeys).toEqual([record.key])
    expect(ownerRoad.autoBridgeIntent).toEqual({ material: 'bridge-timber', railing: true, widthDeltaMm: 300 })
    expect(explicitBridge.kind).toBe('bridge')
    expect(explicitBridge.widthMm).toBe(2200)
    expect(explicitBridge.railing).toBe(true)
    expect(explicitBridge.pinnedRelationKeys).toBeUndefined()
    roundTrip(store, beforePin)

    // Unpin restores live reactivity while preserving autoBridgeIntent.
    expect(store.unpinDerivedRelation(
      { kind: 'path', id: roadId },
      record.key,
      { kind: 'path', id: bridgeId },
    )).toBe(true)
    const afterUnpin = store.getSnapshot()
    expect(afterUnpin.paths.find(p => p.id === roadId)!.pinnedRelationKeys).toBeUndefined()
    expect(afterUnpin.paths.find(p => p.id === roadId)!.autoBridgeIntent).toEqual({
      material: 'bridge-timber',
      railing: true,
      widthDeltaMm: 300,
    })
    expect(afterUnpin.paths.some(p => p.id === bridgeId)).toBe(false)
    roundTrip(store, afterPin)
  })

  it('pins and unpins a party-door (fusion-door:*) record via intentOwner room and clears wall pinnedRelationKeys', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const { roomId: r1 } = makeRoom(store, rect(1000, 1000, 5000, 5000))
    const { roomId: r2 } = makeRoom(store, rect(5000, 1000, 9000, 5000))
    const partyWall = required(store.getSnapshot().walls.find(w => w.roomIds.length === 2))
    expect(store.setRoomFusionMode(r1, 'party-door')).toBe(true)

    store.setWorldRelations({ enabled: true })
    const beforePin = store.getSnapshot()
    const view = filterWorldForAudience(beforePin, 'gm')
    const record = required(view.derivedRelations?.records.find(item => item.kind === 'room-room-fusion' && item.wallId))
    expect(record.sourceIds).toEqual(expect.arrayContaining([r1, r2]))

    const openingId = required(store.pinDerivedRelation(record, view))
    const afterPin = store.getSnapshot()
    expect(afterPin.walls.find(w => w.id === partyWall.id)!.pinnedRelationKeys).toEqual([record.key])
    expect(afterPin.walls.find(w => w.id === partyWall.id)!.openings.some(o => o.id === openingId)).toBe(true)
    roundTrip(store, beforePin)

    // Unpin using record.intentOwner (room) + removeEntity clears both opening and wall pinnedRelationKeys.
    expect(store.unpinDerivedRelation(
      record.intentOwner,
      record.key,
      { kind: 'opening', wallId: partyWall.id, id: openingId },
    )).toBe(true)
    const afterUnpin = store.getSnapshot()
    expect(afterUnpin.walls.find(w => w.id === partyWall.id)!.pinnedRelationKeys).toBeUndefined()
    expect(afterUnpin.walls.find(w => w.id === partyWall.id)!.openings).toHaveLength(0)
    expect(afterUnpin.rooms.find(r => r.id === r1)!.fusionMode).toBe('party-door')
    roundTrip(store, afterPin)

    // Also works without removeEntity (scans walls for relationKey).
    expect(store.undo()).toBe(true)
    expect(store.unpinDerivedRelation(record.intentOwner, record.key)).toBe(true)
    expect(store.getSnapshot().walls.find(w => w.id === partyWall.id)!.pinnedRelationKeys).toBeUndefined()
    expect(store.getSnapshot().walls.find(w => w.id === partyWall.id)!.openings).toHaveLength(1)
  })

  it.each([true, false])('restores current and legacy party doors from the wall with relations enabled=%s', enabled => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const { roomId } = makeRoom(store, rect(1000, 1000, 5000, 5000))
    makeRoom(store, rect(5000, 1000, 9000, 5000))
    store.setRoomFusionMode(roomId, 'party-door')
    store.setWorldRelations({ enabled: true })
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const record = required(view.derivedRelations?.records.find(r => r.kind === 'room-room-fusion' && r.wallId))
    const id = required(store.pinDerivedRelation(record, view))
    if (!enabled) store.setWorldRelations({ enabled: false })
    const pinned = store.getSnapshot()
    const wall = required(pinned.walls.find(w => w.id === record.wallId))
    const owner = { kind: 'wall' as const, id: wall.id }
    expect(wall.openings[0].pinnedSource).toEqual({ ...owner, key: record.key })
    for (const legacy of [false, true]) {
      const doc = structuredClone(pinned)
      const opening = required(doc.walls.flatMap(w => w.openings).find(o => o.id === id))
      if (legacy) opening.pinnedSource = { kind: 'room', id: roomId, key: record.key }
      const copy = new WorldStore(parseWorldBlueprint(doc))
      const before = copy.getSnapshot()
      expect(copy.restoreAutoOpening(owner, record.key)).toBe(true)
      const restored = copy.getSnapshot()
      const shared = required(restored.walls.find(w => w.id === wall.id))
      expect(shared.pinnedRelationKeys).toBeUndefined()
      expect(shared.openings).toHaveLength(0)
      expect(!!filterWorldForAudience(restored, 'gm').derivedRelations?.records.some(r => r.key === record.key)).toBe(enabled)
      roundTrip(copy, before)
    }
  })

  it('rejects public pins whose derived geometry uses GM-only inputs', () => {
    const cases = [
      'bridge', 'archway', 'room-door',
    ] as const
    for (const kind of cases) {
      const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
      if (kind === 'bridge') {
        makeRoad(store, [{ x: 1000, y: 4000 }, { x: 14000, y: 4000 }])
        store.addTerrainArea({ floorId: GROUND, kind: 'water', polygonMm: rect(4500, 2600, 9500, 7200),
          visibility: 'gm', priority: 1, elevationMm: -300, material: 'water-stream' })
      } else {
        const roadId = makeRoad(store, [{ x: 1000, y: 4000 }, { x: 14000, y: 4000 }], { visibility: 'gm' })
        if (kind === 'archway') {
          const wallId = required(store.addWall({ floorId: GROUND, startMm: { x: 6500, y: 500 }, endMm: { x: 6500, y: 9000 }, heightMm: 3000 }))
          expect(store.updateDerivedStyleIntent({ kind: 'wall', id: wallId }, 'arch', { style: 'archway', widthMm: 1800 })).toBe(true)
        } else {
          expect(store.addRoom({ floorId: GROUND, polygonMm: rect(3600, 5100, 8900, 9600) })).toBeTruthy()
        }
        void roadId
      }
      expect(store.setWorldRelations({ enabled: true })).toBe(true)
      const before = store.getSnapshot()
      const gm = filterWorldForAudience(before, 'gm')
      const player = filterWorldForAudience(before, 'player')
      const expectedKind = kind === 'bridge' ? 'path-water-bridge' : kind === 'archway' ? 'path-wall-archway' : 'room-road-door'
      const record = required(gm.derivedRelations?.records.find(item => item.kind === expectedKind))
      expect(player.derivedRelations?.records.some(item => item.key === record.key)).toBe(false)
      expect(store.pinDerivedRelation(record, gm)).toBeNull()
      expect(store.getSnapshot()).toEqual(before)
    }
  })

  it('permits a legitimate GM-only room door and preserves its audience boundary', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    makeRoad(store, [{ x: 1000, y: 4000 }, { x: 14000, y: 4000 }])
    const { roomId } = makeRoom(store, rect(3600, 5100, 8900, 9600), { visibility: 'gm' })
    expect(store.setWorldRelations({ enabled: true })).toBe(true)
    const gm = filterWorldForAudience(store.getSnapshot(), 'gm')
    const record = required(gm.derivedRelations?.records.find(item => item.kind === 'room-road-door'))
    const openingId = required(store.pinDerivedRelation(record, gm))
    const pinned = store.getSnapshot()
    expect(pinned.walls.some(wall => wall.openings.some(opening => opening.id === openingId))).toBe(true)
    expect(filterWorldForAudience(pinned, 'player').walls.flatMap(wall => wall.openings)
      .some(opening => opening.pinnedSource?.key === record.key)).toBe(false)
    expect(pinned.rooms.find(room => room.id === roomId)?.pinnedAutoDoor).toBe(true)
  })

  it('rejects stale same-key geometry and restores a pinned auto opening atomically', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const roadId = makeRoad(store, [{ x: 1000, y: 4000 }, { x: 14000, y: 4000 }])
    store.addTerrainArea({ floorId: GROUND, kind: 'water', polygonMm: rect(4500, 2600, 9500, 7200),
      visibility: 'public', priority: 1, elevationMm: -300, material: 'water-stream' })
    expect(store.setWorldRelations({ enabled: true })).toBe(true)
    const before = store.getSnapshot()
    const oldView = filterWorldForAudience(before, 'gm')
    const oldRecord = required(oldView.derivedRelations?.records.find(item => item.kind === 'path-water-bridge'))
    const shifted = rect(5000, 2600, 10000, 7200)
    expect(store.updateTerrainArea('terrain-1', { polygonMm: shifted })).toBe(true)
    const current = filterWorldForAudience(store.getSnapshot(), 'gm')
    const currentRecord = required(current.derivedRelations?.records.find(item => item.kind === oldRecord.kind))
    expect(currentRecord.key).toBe(oldRecord.key)
    expect(current.paths.find(path => path.id === currentRecord.entityId)?.centerlineMm)
      .not.toEqual(oldView.paths.find(path => path.id === oldRecord.entityId)?.centerlineMm)
    expect(store.pinDerivedRelation(oldRecord, oldView)).toBeNull()
    expect(store.getSnapshot().paths.find(path => path.id === roadId)?.pinnedRelationKeys).toBeUndefined()

    const room = makeRoom(store, rect(3600, 5100, 8900, 9600))
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const record = required(view.derivedRelations?.records.find(item => item.kind === 'room-road-door' && item.intentOwner.id === room.roomId))
    const pinnedId = required(store.pinDerivedRelation(record, view))
    const pinned = store.getSnapshot()
    expect(pinned.walls.flatMap(wall => wall.openings).some(opening => opening.id === pinnedId)).toBe(true)
    expect(store.restoreAutoOpening({ kind: 'room', id: room.roomId }, record.key)).toBe(true)
    const restored = store.getSnapshot()
    expect(restored.walls.flatMap(wall => wall.openings).some(opening => opening.id === pinnedId)).toBe(false)
    expect(filterWorldForAudience(restored, 'gm').derivedRelations?.records.some(item => item.key === record.key)).toBe(true)
    roundTrip(store, pinned)
  })

  it('retains the pinned door and history while another map uses it as an entrance', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const { roomId } = makeRoom(store, rect(3600, 5100, 8900, 9600))
    makeRoad(store, [{ x: 1000, y: 4000 }, { x: 14000, y: 4000 }])
    store.setWorldRelations({ enabled: true })
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const record = required(view.derivedRelations?.records.find(item => item.kind === 'room-road-door'))
    const owner = { kind: 'room' as const, id: roomId }
    const id = required(store.pinDerivedRelation(record, view))
    const pinned = store.getSnapshot()
    const wall = required(pinned.walls.find(w => w.openings.some(o => o.id === id)))
    const unlink = store.bindLinkedDoors([id])
    expect(store.restoreAutoOpening(owner, record.key)).toBe(false)
    expect(store.getLastError()).toContain('地图关联')
    expect(store.previewCommand(draft => draft.restoreAutoOpening(owner, record.key))).toMatchObject({ error: expect.stringContaining('地图关联') })
    expect(store.deleteOpening(wall.id, id)).toBe(false)
    expect(store.updateOpening(wall.id, id, { kind: 'window' })).toBe(false)
    expect(store.undo()).toBe(false)
    expect(store.getSnapshot()).toBe(pinned)
    expect(store.updateOpening(wall.id, id, { state: 'open' })).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(pinned)
    unlink()
    expect(store.restoreAutoOpening(owner, record.key)).toBe(true)
    expect(store.undo()).toBe(true)
    const relinked = store.bindLinkedDoors([id])
    expect(store.redo()).toBe(false)
    expect(store.getSnapshot()).toBe(pinned)
    relinked()
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().walls.flatMap(w => w.openings)).toHaveLength(0)
  })

  it('honors locks while pinning and restoring derived openings', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const layerId = required(store.addLayer('Locked'))
    const room = makeRoom(store, rect(3600, 5100, 8900, 9600), { layerId })
    const wall = required(store.getSnapshot().walls.find(item => item.roomIds.includes(room.roomId)))
    expect(wall.layerId).toBe(layerId)
    makeRoad(store, [{ x: 1000, y: 4000 }, { x: 14000, y: 4000 }])
    expect(store.setWorldRelations({ enabled: true })).toBe(true)
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const record = required(view.derivedRelations?.records.find(item => item.kind === 'room-road-door'))
    expect(store.pinDerivedRelation(record, view)).toBeTruthy()
    const pinned = store.getSnapshot()
    expect(store.updateLayer(layerId, { locked: true })).toBe(true)
    expect(store.restoreAutoOpening({ kind: 'room', id: room.roomId }, record.key)).toBe(false)
    expect(store.getSnapshot().walls.flatMap(item => item.openings).length)
      .toBe(pinned.walls.flatMap(item => item.openings).length)
    expect(store.updateLayer(layerId, { locked: false })).toBe(true)
    const before = store.getSnapshot()
    expect(store.unpinDerivedRelation(record.intentOwner, record.key)).toBe(true)
    expect(store.getSnapshot()).not.toEqual(before)
  })
})

describe('bakeRoomFusion', () => {
  it('merges 2 overlapping rectangular rooms into an L/step union, preserves exterior openings, reassigns props/lights, preserves primary metadata, and undoes in ONE step', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const { roomId: roomA } = makeRoom(store, rect(1000, 1000, 5000, 5000), {
      name: 'Great Hall',
      purpose: 'tavern',
      floorMaterial: 'stone-floor',
      packId: 'fantasy-medieval',
    })
    const { roomId: roomB } = makeRoom(store, rect(3000, 3000, 7000, 7000), {
      name: 'Side Wing',
      purpose: 'storage',
      floorMaterial: 'wood-floor',
    })
    expect(store.updateRoomFrontage(roomA, sampleFrontage)).toBe(true)
    expect(store.setEntityAutoRelations({ kind: 'room', id: roomA }, { autoDoor: true })).toBe(true)
    expect(store.updateDerivedStyleIntent({ kind: 'room', id: roomA }, 'door', { style: 'gate', widthMm: 1500 })).toBe(true)

    // Exterior door on Room A's north wall (survives).
    const northWallA = required(findWallOnSegment(store.getSnapshot(), { x: 1000, y: 1000 }, { x: 5000, y: 1000 }))
    const northDoorId = required(store.addOpening(northWallA.id, { kind: 'door', centerOffsetMm: 2000, widthMm: 1000 }))

    // Exterior window on Room B's east wall (survives).
    const eastWallB = required(findWallOnSegment(store.getSnapshot(), { x: 7000, y: 3000 }, { x: 7000, y: 7000 }))
    const eastWindowId = required(store.addOpening(eastWallB.id, { kind: 'window', centerOffsetMm: 2000, widthMm: 1000 }))

    // Opening on the buried interior half of Room A's east wall (y = 4000, inside Room B -> dropped).
    const eastWallA = required(findWallOnSegment(store.getSnapshot(), { x: 5000, y: 1000 }, { x: 5000, y: 5000 }))
    const buriedOffset = distancePointToSegmentMm({ x: 5000, y: 4000 }, eastWallA.startMm, eastWallA.endMm).offsetMm
    const buriedDoorId = required(store.addOpening(eastWallA.id, { kind: 'door', centerOffsetMm: buriedOffset, widthMm: 900 }))

    // Props & lights inside both dissolved rooms.
    const propA = required(store.addProp({
      floorId: GROUND,
      roomId: roomA,
      name: 'Table',
      category: 'trestle-table',
      positionMm: { x: 2000, y: 2000 },
      elevationMm: 0,
      rotationDeg: 0,
      sizeMm: { width: 1200, depth: 700, height: 750 },
      layer: 'object',
      visibility: 'public',
    }))
    const propB = required(store.addProp({
      floorId: GROUND,
      roomId: roomB,
      name: 'Barrel',
      category: 'barrel',
      positionMm: { x: 6000, y: 6000 },
      elevationMm: 0,
      rotationDeg: 0,
      sizeMm: { width: 550, depth: 550, height: 850 },
      layer: 'object',
      visibility: 'public',
    }))
    const lightB = required(store.addLight({
      floorId: GROUND,
      roomId: roomB,
      positionMm: { x: 5500, y: 5500 },
      elevationMm: 2200,
      color: '#ffcc88',
      radiusMm: 3000,
      intensity: 2,
      visibility: 'public',
    }))

    const beforeBake = store.getSnapshot()
    const bakedId = required(store.bakeRoomFusion([roomA, roomB]))
    const afterBake = store.getSnapshot()

    // Old rooms dissolved, single merged room created.
    expect(afterBake.rooms).toHaveLength(1)
    const baked = afterBake.rooms[0]
    expect(baked.id).toBe(bakedId)
    expect(bakedId).not.toBe(roomA)
    expect(bakedId).not.toBe(roomB)

    // Primary metadata preserved.
    expect(baked.name).toBe('Great Hall')
    expect(baked.purpose).toBe('tavern')
    expect(baked.floorMaterial).toBe('stone-floor')
    expect(baked.packId).toBe('fantasy-medieval')
    expect(baked.frontage).toEqual(sampleFrontage)
    expect(baked.autoDoor).toBe(true)
    expect(baked.autoDoorIntent).toEqual({ style: 'gate', widthMm: 1500 })

    // Area equals union of two 4x4m squares overlapping in a 2x2m corner = 28 m^2.
    expect(polygonAreaMm2(baked.polygonMm)).toBe(28_000_000)

    // Exterior openings survived on outer walls; buried opening was dropped.
    const allOpenings = afterBake.walls.flatMap(w => w.openings)
    expect(allOpenings.some(o => o.id === northDoorId)).toBe(true)
    expect(allOpenings.some(o => o.id === eastWindowId)).toBe(true)
    expect(allOpenings.some(o => o.id === buriedDoorId)).toBe(false)

    // Props and lights reassigned to the baked room.
    expect(afterBake.props.find(p => p.id === propA)?.roomId).toBe(bakedId)
    expect(afterBake.props.find(p => p.id === propB)?.roomId).toBe(bakedId)
    expect(afterBake.lights.find(l => l.id === lightB)?.roomId).toBe(bakedId)

    // Single undo step restores both original rooms, walls, openings, and occupant roomIds.
    roundTrip(store, beforeBake)
  })

  it('preserves primary building custom roof and facade across bakeRoomFusion and restores on undo', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const { roomId: roomA, buildingId: bA } = makeRoom(store, rect(1000, 1000, 5000, 5000), { name: 'Main' })
    const { roomId: roomB } = makeRoom(store, rect(5000, 1000, 9000, 5000), { name: 'Annex' })
    const customRoof = {
      style: 'hip' as const,
      material: 'slate' as const,
      overhangMm: 650,
      pitchDeg: 40,
      ridgeAxis: 'x' as const,
      hasChimney: true,
      chimneyPositionMm: { x: 2500, y: 2000 },
    }
    const customFacade = { seed: 4242, weathering: 0.7 }
    const withBuildingMeta: WorldDocumentV2 = {
      ...store.getSnapshot(),
      buildings: store.getSnapshot().buildings.map(b =>
        b.id === bA ? { ...b, roof: customRoof, facade: customFacade } : b,
      ),
    }
    expect(store.replaceDocument(withBuildingMeta)).toBe(true)

    const beforeBake = store.getSnapshot()
    const bakedId = required(store.bakeRoomFusion([roomA, roomB]))
    const afterBake = store.getSnapshot()
    const bakedRoom = required(afterBake.rooms.find(r => r.id === bakedId))
    const bakedBuilding = required(afterBake.buildings.find(b => b.id === bakedRoom.buildingId))
    expect(bakedBuilding.roof).toEqual(customRoof)
    expect(bakedBuilding.facade).toEqual(customFacade)

    roundTrip(store, beforeBake)
  })

  it('merges 2 adjacent rooms sharing a party wall and dissolves the interior partition', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }))
    const { roomId: left } = makeRoom(store, rect(1000, 1000, 5000, 5000), { name: 'West' })
    const { roomId: right } = makeRoom(store, rect(5000, 1000, 9000, 5000), { name: 'East' })
    const partyWall = store.getSnapshot().walls.find(w => w.roomIds.length === 2)!
    required(store.addOpening(partyWall.id, { kind: 'door', centerOffsetMm: 2000, widthMm: 900 }))
    const northLeft = required(findWallOnSegment(store.getSnapshot(), { x: 1000, y: 1000 }, { x: 5000, y: 1000 }))
    const northDoor = required(store.addOpening(northLeft.id, { kind: 'door', centerOffsetMm: 2000, widthMm: 900 }))

    const before = store.getSnapshot()
    const bakedId = required(store.bakeRoomFusion([left, right]))
    const after = store.getSnapshot()

    expect(after.rooms).toHaveLength(1)
    expect(after.rooms[0].id).toBe(bakedId)
    expect(after.rooms[0].polygonMm).toHaveLength(4) // collinear midpoint vertices simplified
    expect(polygonAreaMm2(after.rooms[0].polygonMm)).toBe(32_000_000)
    expect(after.walls.some(w => w.roomIds.length === 2)).toBe(false)
    expect(after.walls.flatMap(w => w.openings).map(o => o.id)).toEqual([northDoor])
    roundTrip(store, before)
  })

  it('rejects disconnected rooms, different floors, different visibilities, locked layers, and donut holes', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 30000, heightMm: 30000 }))
    const upper = required(store.addFloor({ name: 'Upper' }))
    const lockedLayer = required(store.addLayer('Locked'))

    const { roomId: r1 } = makeRoom(store, rect(1000, 1000, 4000, 4000))
    const { roomId: rFar } = makeRoom(store, rect(10000, 1000, 13000, 4000))
    const { roomId: rUpper } = makeRoom(store, rect(1000, 1000, 4000, 4000), { floorId: upper })
    const { roomId: rSecret } = makeRoom(store, rect(2000, 2000, 5000, 5000), { visibility: 'gm' })
    const { roomId: rLocked } = makeRoom(store, rect(2000, 2000, 5000, 5000), { layerId: lockedLayer })

    // Donut hole: 4 rooms forming a hollow square ring around (22000..25000, 2000..5000).
    const { roomId: top } = makeRoom(store, rect(20000, 1000, 27000, 3000))
    const { roomId: bottom } = makeRoom(store, rect(20000, 6000, 27000, 8000))
    const { roomId: left } = makeRoom(store, rect(20000, 3000, 22000, 6000))
    const { roomId: right } = makeRoom(store, rect(25000, 3000, 27000, 6000))

    expect(store.updateLayer(lockedLayer, { locked: true })).toBe(true)
    const before = store.getSnapshot()

    expect(store.bakeRoomFusion([r1])).toBeNull()
    expect(store.bakeRoomFusion([r1, r1])).toBeNull()
    expect(store.bakeRoomFusion([r1, rFar])).toBeNull()
    expect(store.bakeRoomFusion([r1, rUpper])).toBeNull()
    expect(store.bakeRoomFusion([r1, rSecret])).toBeNull()
    expect(store.bakeRoomFusion([r1, rLocked])).toBeNull()
    expect(store.bakeRoomFusion([top, bottom, left, right])).toBeNull()
    expect(store.getSnapshot()).toBe(before)
  })
})
