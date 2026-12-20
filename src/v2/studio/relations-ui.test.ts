import { describe, expect, it } from 'vitest'
import {
  createBlankWorld,
  filterWorldForAudience,
  WorldStore,
  type DerivedRelationRecordV2,
} from '@sceneweave/core'
import { classifyOpeningRelationEdit, isDerivedOpeningRecord } from './inspector/OpeningInspector.js'
import { classifyPathRelationEdit, isDerivedPathRecord } from './inspector/PathInspector.js'

const roadDoorRecord: DerivedRelationRecordV2 = {
  key: 'room-door:room-1',
  kind: 'room-road-door',
  entityId: 'derived-door-1',
  wallId: 'wall-1',
  sourceIds: ['room-1', 'road-1'],
  intentOwner: { kind: 'room', id: 'room-1' },
}

const archwayRecord: DerivedRelationRecordV2 = {
  key: 'arch:wall-1:road-1',
  kind: 'path-wall-archway',
  entityId: 'derived-arch-1',
  wallId: 'wall-1',
  sourceIds: ['wall-1', 'road-1'],
  intentOwner: { kind: 'wall', id: 'wall-1' },
}

const partyDoorRecord: DerivedRelationRecordV2 = {
  key: 'party-door:room-1+room-2',
  kind: 'room-room-fusion',
  entityId: 'derived-party-1',
  wallId: 'wall-shared',
  sourceIds: ['room-1', 'room-2'],
  intentOwner: { kind: 'room', id: 'room-1' },
  mode: 'party-door',
}

const bridgeRecord: DerivedRelationRecordV2 = {
  key: 'bridge:road-1:water-1',
  kind: 'path-water-bridge',
  entityId: 'derived-bridge-1',
  sourceIds: ['road-1', 'water-1'],
  intentOwner: { kind: 'path', id: 'road-1' },
  mode: 'arch-bridge',
}

const jettyRecord: DerivedRelationRecordV2 = {
  key: 'jetty:road-1:water-1',
  kind: 'path-water-jetty',
  entityId: 'derived-jetty-1',
  sourceIds: ['road-1', 'water-1'],
  intentOwner: { kind: 'path', id: 'road-1' },
  mode: 'jetty',
}

const stairsRecord: DerivedRelationRecordV2 = {
  key: 'stairs:road-1:0',
  kind: 'path-slope-stairs',
  entityId: 'derived-stairs-1',
  sourceIds: ['road-1'],
  intentOwner: { kind: 'path', id: 'road-1' },
  mode: 'dp-stairs',
}

describe('isDerivedOpeningRecord & classifyOpeningRelationEdit', () => {
  it('recognizes only opening-bearing derived relation records', () => {
    expect(isDerivedOpeningRecord(roadDoorRecord)).toBe(true)
    expect(isDerivedOpeningRecord(archwayRecord)).toBe(true)
    expect(isDerivedOpeningRecord(partyDoorRecord)).toBe(true)
    expect(isDerivedOpeningRecord({
      ...partyDoorRecord,
      wallId: undefined,
      mode: 'open-merge',
    })).toBe(false)
    expect(isDerivedOpeningRecord(bridgeRecord)).toBe(false)
    expect(isDerivedOpeningRecord(undefined)).toBe(false)
  })

  it('keeps style-only edits on derived doors live via intent', () => {
    expect(classifyOpeningRelationEdit(roadDoorRecord, {
      style: 'double',
      packId: 'fantasy-medieval',
      widthMm: 1400,
      heightMm: 2200,
      sillMm: 0,
      hingeSide: 'right',
      swingDirection: 'inward',
      assetRef: null,
    })).toEqual({
      kind: 'intent',
      slot: 'door',
      patch: {
        style: 'double',
        packId: 'fantasy-medieval',
        widthMm: 1400,
        heightMm: 2200,
        sillMm: 0,
        hingeSide: 'right',
        swingDirection: 'inward',
        assetRef: null,
      },
    })

    expect(classifyOpeningRelationEdit(partyDoorRecord, { style: 'gate' })).toEqual({
      kind: 'intent',
      slot: 'door',
      patch: { style: 'gate' },
    })
  })

  it('routes archway style edits to the arch slot and non-arch fields to pin', () => {
    expect(classifyOpeningRelationEdit(archwayRecord, {
      style: 'archway',
      widthMm: 1800,
      heightMm: 2500,
      assetRef: null,
    })).toEqual({
      kind: 'intent',
      slot: 'arch',
      patch: {
        style: 'archway',
        widthMm: 1800,
        heightMm: 2500,
        assetRef: null,
      },
    })

    expect(classifyOpeningRelationEdit(archwayRecord, { hingeSide: 'left' })).toEqual({
      kind: 'pin',
      patch: { hingeSide: 'left' },
    })
  })

  it('pins on position, lock, secret, gameplay, or mixed patches', () => {
    const pinPatches = [
      { centerOffsetMm: 2500 },
      { locked: true },
      { secret: true, revealed: false },
      { state: 'open' as const },
      { name: '正门' },
      { gmNote: 'DC 15' },
      { blocksSight: false },
      { blocksMovement: false },
      { style: 'double' as const, locked: true },
    ]
    for (const patch of pinPatches) {
      expect(classifyOpeningRelationEdit(roadDoorRecord, patch)).toEqual({
        kind: 'pin',
        patch,
      })
    }
  })
})

describe('isDerivedPathRecord & classifyPathRelationEdit', () => {
  it('recognizes bridge, jetty, and stairs derived records', () => {
    expect(isDerivedPathRecord(bridgeRecord)).toBe(true)
    expect(isDerivedPathRecord(jettyRecord)).toBe(true)
    expect(isDerivedPathRecord(stairsRecord)).toBe(true)
    expect(isDerivedPathRecord(roadDoorRecord)).toBe(false)
    expect(isDerivedPathRecord(undefined)).toBe(false)
  })

  it('keeps bridge/jetty style edits live and converts widthMm into widthDeltaMm', () => {
    expect(classifyPathRelationEdit(bridgeRecord, {
      material: 'stone-floor',
      surfaceAssetRef: null,
      packId: 'fantasy-medieval',
      railing: true,
      widthMm: 2500,
    }, 2000)).toEqual({
      kind: 'intent',
      slot: 'bridge',
      patch: {
        material: 'stone-floor',
        surfaceAssetRef: null,
        packId: 'fantasy-medieval',
        railing: true,
        widthDeltaMm: 500,
      },
    })

    expect(classifyPathRelationEdit(jettyRecord, { railing: false }, 1800)).toEqual({
      kind: 'intent',
      slot: 'bridge',
      patch: { railing: false },
    })
  })

  it('pins bridge when width delta exceeds schema bounds or source width is unknown', () => {
    expect(classifyPathRelationEdit(bridgeRecord, { widthMm: 5000 }, 2000)).toEqual({
      kind: 'pin',
      patch: { widthMm: 5000 },
    })
    expect(classifyPathRelationEdit(bridgeRecord, { widthMm: 1000 }, 2000)).toEqual({
      kind: 'pin',
      patch: { widthMm: 1000 },
    })
    expect(classifyPathRelationEdit(bridgeRecord, { widthMm: 2400 })).toEqual({
      kind: 'pin',
      patch: { widthMm: 2400 },
    })
  })

  it('keeps stair style edits live and pins stair width or geometry edits', () => {
    expect(classifyPathRelationEdit(stairsRecord, {
      material: 'basalt-floor',
      railing: true,
    })).toEqual({
      kind: 'intent',
      slot: 'stairs',
      patch: {
        material: 'basalt-floor',
        railing: true,
      },
    })

    const pinPatches = [
      { widthMm: 2200 },
      { centerlineMm: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] },
      { elevationMm: 800 },
      { fromElevationMm: 0, toElevationMm: 1500 },
      { stepCount: 10 },
      { visibility: 'gm' as const },
    ]
    for (const patch of pinPatches) {
      expect(classifyPathRelationEdit(stairsRecord, patch, 1800)).toEqual({
        kind: 'pin',
        patch,
      })
    }
  })
})

describe('WorldStore end-to-end relations UI routing round-trip', () => {
  it('persists derived door style intent while live, pins on lock, and restores remembered style on unpin', () => {
    const store = new WorldStore(createBlankWorld())
    const floorId = store.getSnapshot().floors[0].id
    expect(store.setWorldRelations({ enabled: true })).toBe(true)

    const roomResult = store.addRoom({
      floorId,
      name: '酒馆',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 6000, y: 0 },
        { x: 6000, y: 4000 },
        { x: 0, y: 4000 },
      ],
    })
    expect(roomResult).toBeTruthy()
    const roomId = roomResult!.roomId
    const roadId = store.addPath({
      floorId,
      kind: 'road',
      material: 'path-cobble',
      widthMm: 1800,
      elevationMm: 0,
      visibility: 'public',
      centerlineMm: [
        { x: -1000, y: 4900 },
        { x: 7000, y: 4900 },
      ],
    })
    expect(roadId).toBeTruthy()

    const initialView = filterWorldForAudience(store.getSnapshot(), 'gm', floorId)
    const initialDoor = initialView.derivedRelations?.records.find(r => r.kind === 'room-road-door')
    expect(initialDoor).toBeDefined()

    // 1. Style edit stays live and stores intent on owner room
    const styleDecision = classifyOpeningRelationEdit(initialDoor!, {
      style: 'double',
      widthMm: 1400,
      hingeSide: 'right',
    })
    expect(styleDecision.kind).toBe('intent')
    if (styleDecision.kind === 'intent') {
      expect(store.updateDerivedStyleIntent(initialDoor!.intentOwner, styleDecision.slot, styleDecision.patch)).toBe(true)
    }
    expect(store.getSnapshot().rooms.find(r => r.id === roomId)?.pinnedAutoDoor).toBeUndefined()
    expect(store.getSnapshot().rooms.find(r => r.id === roomId)?.autoDoorIntent).toMatchObject({
      style: 'double',
      widthMm: 1400,
      hingeSide: 'right',
    })

    // Re-read view and verify the live derived door reflects remembered style
    const styledView = filterWorldForAudience(store.getSnapshot(), 'gm', floorId)
    const styledRec = styledView.derivedRelations?.records.find(r => r.kind === 'room-road-door')
    const styledOpening = styledView.walls.find(w => w.id === styledRec?.wallId)?.openings.find(o => o.id === styledRec?.entityId)
    expect(styledOpening?.style).toBe('double')
    expect(styledOpening?.widthMm).toBe(1400)
    expect(styledOpening?.hingeSide).toBe('right')

    // 2. Lock edit pins into an explicit opening on the doc wall
    const lockDecision = classifyOpeningRelationEdit(styledRec!, { locked: true })
    expect(lockDecision.kind).toBe('pin')
    const pinnedId = lockDecision.kind === 'pin'
      ? store.pinDerivedRelation(styledRec!, styledView, lockDecision.patch)
      : null
    expect(pinnedId).toBeTruthy()
    expect(store.getSnapshot().rooms.find(r => r.id === roomId)?.pinnedAutoDoor).toBe(true)
    const pinnedWall = store.getSnapshot().walls.find(w => w.openings.some(o => o.id === pinnedId))
    expect(pinnedWall?.openings.find(o => o.id === pinnedId)?.locked).toBe(true)

    // 3. Unpin (removing the pinned opening) restores live auto-door with remembered style intact
    expect(store.unpinDerivedRelation(
      { kind: 'room', id: roomId },
      `room-door:${roomId}`,
      { kind: 'opening', wallId: pinnedWall!.id, id: pinnedId! },
    )).toBe(true)
    expect(store.getSnapshot().rooms.find(r => r.id === roomId)?.pinnedAutoDoor).toBeUndefined()
    const restoredView = filterWorldForAudience(store.getSnapshot(), 'gm', floorId)
    const restoredRec = restoredView.derivedRelations?.records.find(r => r.kind === 'room-road-door')
    expect(restoredRec).toBeDefined()
    const restoredOpening = restoredView.walls.find(w => w.id === restoredRec?.wallId)?.openings.find(o => o.id === restoredRec?.entityId)
    expect(restoredOpening?.style).toBe('double')
    expect(restoredOpening?.widthMm).toBe(1400)
  })

  it('persists derived bridge style intent while live and pins on geometry edit', () => {
    const store = new WorldStore(createBlankWorld())
    const floorId = store.getSnapshot().floors[0].id
    expect(store.setWorldRelations({ enabled: true })).toBe(true)

    expect(store.addTerrainArea({
      floorId,
      kind: 'water',
      material: 'water-stream',
      elevationMm: 0,
      priority: 1,
      visibility: 'public',
      polygonMm: [
        { x: 2000, y: -2000 },
        { x: 6000, y: -2000 },
        { x: 6000, y: 2000 },
        { x: 2000, y: 2000 },
      ],
    })).toBeTruthy()
    const roadId = store.addPath({
      floorId,
      kind: 'road',
      material: 'path-cobble',
      widthMm: 1800,
      elevationMm: 0,
      visibility: 'public',
      centerlineMm: [
        { x: 0, y: 0 },
        { x: 8000, y: 0 },
      ],
    })
    expect(roadId).toBeTruthy()

    const initialView = filterWorldForAudience(store.getSnapshot(), 'gm', floorId)
    const rec = initialView.derivedRelations?.records.find(r => r.kind === 'path-water-bridge')
    expect(rec).toBeDefined()

    // Style edit stays live
    const styleDecision = classifyPathRelationEdit(rec!, {
      material: 'stone-floor',
      railing: true,
      widthMm: 2200,
    }, 1800)
    expect(styleDecision.kind).toBe('intent')
    if (styleDecision.kind === 'intent') {
      expect(store.updateDerivedStyleIntent(rec!.intentOwner, styleDecision.slot, styleDecision.patch)).toBe(true)
    }
    expect(store.getSnapshot().paths.find(p => p.id === roadId)?.autoBridgeIntent).toMatchObject({
      material: 'stone-floor',
      railing: true,
      widthDeltaMm: 400,
    })

    // Geometry edit pins into an explicit path
    const styledView = filterWorldForAudience(store.getSnapshot(), 'gm', floorId)
    const styledRec = styledView.derivedRelations?.records.find(r => r.kind === 'path-water-bridge')
    expect(styledRec).toBeDefined()
    const movePatch = { centerlineMm: [{ x: 2000, y: 200 }, { x: 6000, y: 200 }] }
    const moveDecision = classifyPathRelationEdit(styledRec!, movePatch, 1800)
    expect(moveDecision.kind).toBe('pin')
    const pinnedPathId = moveDecision.kind === 'pin'
      ? store.pinDerivedRelation(styledRec!, styledView, moveDecision.patch)
      : null
    expect(pinnedPathId).toBeTruthy()
    expect(store.getSnapshot().paths.find(p => p.id === roadId)?.pinnedRelationKeys).toContain(styledRec!.key)
    expect(store.getSnapshot().paths.find(p => p.id === pinnedPathId)?.material).toBe('stone-floor')
  })

  it('bakes overlapping fusion rooms into a single room with undo/redo', () => {
    const store = new WorldStore(createBlankWorld())
    const floorId = store.getSnapshot().floors[0].id
    expect(store.setWorldRelations({ enabled: true })).toBe(true)

    const roomA = store.addRoom({
      floorId,
      name: '前厅',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 4000 },
        { x: 0, y: 4000 },
      ],
    })
    const roomB = store.addRoom({
      floorId,
      name: '侧厅',
      polygonMm: [
        { x: 3000, y: 0 },
        { x: 7000, y: 0 },
        { x: 7000, y: 4000 },
        { x: 3000, y: 4000 },
      ],
    })
    expect(roomA).toBeTruthy()
    expect(roomB).toBeTruthy()

    const bakedId = store.bakeRoomFusion([roomA!.roomId, roomB!.roomId])
    expect(bakedId).toBeTruthy()
    expect(store.getSnapshot().rooms).toHaveLength(1)
    expect(store.getSnapshot().rooms[0].id).toBe(bakedId)
    expect(store.getSnapshot().rooms[0].name).toBe('前厅')

    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().rooms).toHaveLength(2)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().rooms).toHaveLength(1)
  })
})
