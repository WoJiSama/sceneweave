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
  OpeningV2,
  PathV2,
  PointMm,
  WorldDocumentV2,
  WorldViewV2,
} from '../world.js'
import type { DerivedRelationRecordV2 } from './types.js'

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

function makeViewWith(
  doc: WorldDocumentV2,
  mutate: (view: WorldViewV2) => void,
): WorldViewV2 {
  const base = filterWorldForAudience(doc, 'gm', GROUND)
  const view: WorldViewV2 = {
    ...base,
    walls: base.walls.map(w => ({ ...w, openings: [...w.openings] })),
    paths: base.paths.map(p => ({ ...p, centerlineMm: [...p.centerlineMm] })),
  }
  mutate(view)
  return view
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

    const beforePin = store.getSnapshot()
    const derivedOpening: OpeningV2 = {
      id: 'derived-door-1',
      wallId: southWall.id,
      kind: 'door',
      centerOffsetMm: 2000,
      widthMm: 1200,
      sillMm: 0,
      heightMm: 2100,
      state: 'closed',
      locked: false,
      secret: false,
      revealed: false,
      style: 'double',
    }
    const record: DerivedRelationRecordV2 = {
      key: `room-door:${roomId}:road-1`,
      kind: 'room-road-door',
      entityId: derivedOpening.id,
      wallId: southWall.id,
      sourceIds: [roomId, 'road-1'],
      intentOwner: { kind: 'room', id: roomId },
    }
    const view = makeViewWith(beforePin, v => {
      const vw = v.walls.find(w => w.id === southWall.id)!
      vw.openings.push(derivedOpening)
    })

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

    const beforePin = store.getSnapshot()
    const record: DerivedRelationRecordV2 = {
      key: `arch:${wallId}:road-1`,
      kind: 'path-wall-archway',
      entityId: 'derived-arch-1',
      wallId: 'clipped-wall-fragment-99',
      sourceIds: [wallId, 'road-1'],
      intentOwner: { kind: 'wall', id: wallId },
    }
    const view = makeViewWith(beforePin, v => {
      const baseWall = v.walls.find(w => w.id === wallId)!
      v.walls = v.walls.filter(w => w.id !== wallId)
      v.walls.push({
        ...baseWall,
        id: 'clipped-wall-fragment-99',
        startMm: { x: 3000, y: 4000 },
        endMm: { x: 9000, y: 4000 },
        openings: [{
          id: 'derived-arch-1',
          wallId: 'clipped-wall-fragment-99',
          kind: 'door',
          centerOffsetMm: 2000, // world x = 5000 -> doc wall offset = 4000
          widthMm: 1800,
          sillMm: 0,
          heightMm: 2400,
          state: 'open',
          locked: false,
          secret: false,
          revealed: false,
          style: 'archway',
        }],
      })
    })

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

    const beforePin = store.getSnapshot()
    const derivedBridge: PathV2 = {
      id: 'derived-bridge-1',
      floorId: GROUND,
      kind: 'bridge',
      centerlineMm: [{ x: 6000, y: 5000 }, { x: 10000, y: 5000 }],
      widthMm: 1900,
      elevationMm: 200,
      railing: true,
      material: 'bridge-timber',
      visibility: 'public',
    }
    const record: DerivedRelationRecordV2 = {
      key: `bridge:${roadId}:water-1`,
      kind: 'path-water-bridge',
      entityId: derivedBridge.id,
      sourceIds: [roadId, 'water-1'],
      intentOwner: { kind: 'path', id: roadId },
    }
    const view = makeViewWith(beforePin, v => {
      v.paths.push(derivedBridge)
    })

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

    const beforePin = store.getSnapshot()
    const record: DerivedRelationRecordV2 = {
      key: `fusion-door:${r1}+${r2}`,
      kind: 'room-room-fusion',
      entityId: 'derived-party-door-1',
      wallId: partyWall.id,
      sourceIds: [r1, r2],
      intentOwner: { kind: 'room', id: r1 },
      mode: 'party-door',
    }
    const view = makeViewWith(beforePin, v => {
      v.walls.find(w => w.id === partyWall.id)!.openings.push({
        id: 'derived-party-door-1',
        wallId: partyWall.id,
        kind: 'door',
        centerOffsetMm: 2000,
        widthMm: 900,
        sillMm: 0,
        heightMm: 2100,
        state: 'closed',
        locked: false,
        secret: false,
        revealed: false,
        style: 'single',
      })
    })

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
