import { describe, expect, it } from 'vitest'
import {
  buildCirclePolygonMm,
  buildingProfileSchema,
  computeSmartRotationSnapDeg,
  DEFAULT_ROUND_TOWER_SEGMENTS,
  filterWorldForAudience,
  isSimplePolygonMm,
  MAX_BUILDING_ATTACHMENT_OVERRIDES,
  MAX_BUILDING_FACE_OVERRIDES,
  MAX_ROUND_TOWER_RADIUS_MM,
  MIN_ROUND_TOWER_RADIUS_MM,
  parseWorldBlueprint,
  pointInPolygonMm,
  polygonAreaMm2,
  resolveBuildingProfile,
  ROOF_STYLES,
  roundTowerSpecSchema,
  transformPropSightlinesToWorldMm,
  WorldStore,
  type WorldDocumentV2,
} from './index.js'

function createEmptyWorld(): WorldDocumentV2 {
  return {
    format: 'sceneweave-world',
    schemaVersion: 2,
    id: 'world-test',
    name: 'Building Transforms Test',
    packId: 'fantasy-medieval',
    environment: {
      timeOfDay: 'noon',
      weather: 'clear',
      artStyle2D: 'original',
      sunAzimuthDeg: 135,
      sunElevationDeg: 45,
    },
    floors: [
      {
        id: 'floor-1',
        name: '1F',
        index: 0,
        elevationMm: 0,
        boundsMm: { x: -20000, y: -20000, width: 40000, height: 40000 },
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
  }
}

function signedArea(poly: { x: number; y: number }[]): number {
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

function rectangle(x: number, y: number, width: number, depth: number) {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + depth }, { x, y: y + depth }]
}

describe('isolated edit previews', () => {
  it('shares the verified snapshot but leaves subscriptions, lock callbacks and undo history alone', () => {
    const store = new WorldStore(createEmptyWorld())
    const id = store.addRoom({ floorId: 'floor-1', polygonMm: rectangle(0, 0, 5000, 4000) })!
    const original = store.getSnapshot()
    const rotate = (draft: WorldStore) => {
      expect(draft.getSnapshot()).toBe(original)
      expect(draft.canUndo()).toBe(false)
      return draft.rotateRooms([id.roomId], 30)
    }
    let events = 0
    store.subscribe(() => events++)
    const unlock = store.bindCollectionLocks(['rooms'], () => events++)
    expect(store.previewCommand(rotate)).toMatchObject({ error: expect.stringContaining('锁定') })
    unlock()
    const preview = store.previewCommand(rotate)
    expect('doc' in preview && preview.doc.rooms).not.toEqual(original.rooms)
    expect(store.getSnapshot()).toBe(original)
    expect(events).toBe(0)
    expect(store.rotateRooms([id.roomId], 30)).toBe(true)
    expect(preview).toEqual({ doc: store.getSnapshot() })
    expect(events).toBe(1)
    expect(store.undo() && store.getSnapshot()).toBe(original)
  })

  it('keeps redo IDs reserved and does not consume new IDs during a gesture', () => {
    const store = new WorldStore(createEmptyWorld(), { expandFloorBounds: true })
    const input = { floorId: 'floor-1', polygonMm: rectangle(19500, 0, 5000, 4000) }
    const reserved = store.addRoom(input)!
    expect(store.undo()).toBe(true)
    const add = (draft: WorldStore) => !!draft.addRoom(input)
    const preview = store.previewCommand(add)
    expect(store.previewCommand(add)).toEqual(preview)
    expect(store.canRedo()).toBe(true)
    expect(store.addRoom(input)?.roomId).not.toBe(reserved.roomId)
    expect(preview).toEqual({ doc: store.getSnapshot() })
  })
})

describe('building attributes & schemas', () => {
  it('builds a simple CCW integer-mm regular polygon for round towers', () => {
    const poly = buildCirclePolygonMm({ x: 1000, y: 2000 }, 2400)
    expect(poly).toHaveLength(DEFAULT_ROUND_TOWER_SEGMENTS)
    expect(poly[0]).toEqual({ x: 3400, y: 2000 })
    expect(signedArea(poly)).toBeGreaterThan(0)
    expect(isSimplePolygonMm(poly)).toBe(true)
    for (const pt of poly) {
      expect(Number.isInteger(pt.x)).toBe(true)
      expect(Number.isInteger(pt.y)).toBe(true)
      expect(Object.is(pt.x, -0)).toBe(false)
      expect(Object.is(pt.y, -0)).toBe(false)
    }
  })

  it('clamps round tower radius and segment bounds cleanly', () => {
    const small = buildCirclePolygonMm({ x: 0, y: 0 }, 100, 3)
    expect(small).toHaveLength(12)
    expect(small[0].x).toBe(MIN_ROUND_TOWER_RADIUS_MM)

    const large = buildCirclePolygonMm({ x: 0, y: 0 }, 999999, 100)
    expect(large).toHaveLength(36)
    expect(large[0].x).toBe(MAX_ROUND_TOWER_RADIUS_MM)
  })

  it('resolves default building profile for legacy documents without new fields', () => {
    const parsed = parseWorldBlueprint(createEmptyWorld())
    expect(parsed.buildings).toEqual([])
    const resolved = resolveBuildingProfile(undefined, undefined)
    expect(resolved).toEqual({
      storeys: 1,
      storeyHeightMm: 2700,
      facadeStyle: 'shuttered',
      windowSpacingMm: 1800,
      saltboxSide: 1,
    })
  })

  it('validates all roof styles, storeys 1..6, and strict override bounds', () => {
    expect(ROOF_STYLES).toEqual([
      'gable',
      'hip',
      'gambrel',
      'saltbox',
      'battlement',
      'spire',
      'flat',
      'terrace',
      'none',
    ])

    expect(
      roundTowerSpecSchema.safeParse({ centerMm: { x: 0, y: 0 }, radiusMm: 2000, segments: 16 }).success,
    ).toBe(true)
    expect(
      roundTowerSpecSchema.safeParse({ centerMm: { x: 0, y: 0 }, radiusMm: 500 }).success,
    ).toBe(false)

    const tooManyFaces = Object.fromEntries(
      Array.from({ length: MAX_BUILDING_FACE_OVERRIDES + 1 }, (_, i) => [String(i), { awning: true }]),
    )
    expect(buildingProfileSchema.safeParse({ faceOverrides: tooManyFaces }).success).toBe(false)

    expect(
      buildingProfileSchema.safeParse({ faceOverrides: { notNumber: { awning: true } } }).success,
    ).toBe(false)

    const tooManyAttachments = Array.from({ length: MAX_BUILDING_ATTACHMENT_OVERRIDES + 1 }, (_, i) => ({
      id: `att-${i}`,
      kind: 'chimney' as const,
    }))
    expect(
      buildingProfileSchema.safeParse({ attachmentOverrides: tooManyAttachments }).success,
    ).toBe(false)

    const validWorld = createEmptyWorld()
    const store = new WorldStore(validWorld)
    const added = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 4000 },
        { x: 0, y: 4000 },
      ],
    })!
    expect(store.updateBuildingRoof(added.buildingId, { style: 'gambrel' })).toBe(true)
    expect(store.updateBuildingRoof(added.buildingId, { style: 'saltbox' })).toBe(true)
    expect(store.updateBuildingRoof(added.buildingId, { style: 'battlement' })).toBe(true)
    expect(store.updateBuildingRoof(added.buildingId, { style: 'spire' })).toBe(true)
    expect(store.setBuildingStoreys(added.buildingId, 6)).toBe(true)
    expect(store.getSnapshot().buildings[0].profile?.storeys).toBe(6)
  })
})

describe('round towers', () => {
  it('retains phase, doors and scoped detail when a rotated tower changes radius', () => {
    const store = new WorldStore(createEmptyWorld())
    const tower = store.addRoundTower({ floorId: 'floor-1', centerMm: { x: 700, y: 300 }, radiusMm: 2400 })!
    const wall = store.getSnapshot().walls[0]
    const door = store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 430, widthMm: 500, locked: true })!
    store.setBuildingFaceOverride(tower.buildingId, 0, { ivy: 'lush' }, tower.roomId)
    expect(store.rotateRooms([tower.roomId], 37)).toBe(true)
    expect(store.getSnapshot().rooms[0].tower?.phaseDeg).toBe(37)
    const rotated = store.getSnapshot()
    expect(store.resizeRoundTower(tower.roomId, { radiusMm: 3000 })).toBe(true)
    const doc = store.getSnapshot()
    expect(doc.rooms[0].polygonMm).toEqual(buildCirclePolygonMm({ x: 700, y: 300 }, 3000, 16, 37))
    expect(doc.walls.flatMap(item => item.openings).find(item => item.id === door)).toMatchObject({ widthMm: 500, locked: true })
    expect(resolveBuildingProfile(doc.buildings[0], doc.rooms[0]).faceOverrides).toEqual({ 0: { ivy: 'lush' } })
    expect(store.undo() && store.getSnapshot()).toBe(rotated)
    expect(store.redo() && store.getSnapshot()).toBe(doc)
    expect(() => parseWorldBlueprint({ ...doc, rooms: [{ ...doc.rooms[0], tower: {
      ...doc.rooms[0].tower!, centerMm: { x: 5000, y: 6000 },
    } }] })).toThrow('圆塔参数与房间轮廓不一致')
  })

  it('copies tower parameters, connector IDs and opening-bound overrides with a rotated assembly', () => {
    const source = new WorldStore(createEmptyWorld())
    const tower = source.addRoundTower({ floorId: 'floor-1', centerMm: { x: 500, y: 300 }, radiusMm: 2400 })!
    const wall = source.getSnapshot().walls[0]
    const door = source.addOpening(wall.id, { kind: 'door', centerOffsetMm: 420, widthMm: 500 })!
    source.upsertBuildingAttachmentOverride(tower.buildingId, { id: 'auto:door-lantern:0:' + door, kind: 'door-lantern', edgeIndex: 0 })
    const upper = source.promoteStoreyToInteriorFloor(tower.roomId, 2)!
    const target = new WorldStore({ ...createEmptyWorld(), id: 'target' })
    target.addRoom({ floorId: 'floor-1', polygonMm: rectangle(-5000, -5000, 2000, 2000) })
    const assembly = target.placeAssembly(source.getSnapshot(), { floorId: 'floor-1', sourceFloorId: 'floor-1',
      quarterTurns: 1, anchorMm: { x: 5500, y: 6000 } })
    const doc = target.getSnapshot()
    const copied = doc.rooms.find(room => room.name === '圆塔')!
    const top = doc.rooms.find(room => room.storeySection?.sourceRoomId === copied.id)!
    expect(copied.id).not.toBe(tower.roomId)
    expect(top.id).not.toBe(upper.roomId)
    expect(copied.tower).toMatchObject({ centerMm: { x: 5500, y: 6000 }, phaseDeg: 90, radiusMm: 2400 })
    const opening = doc.walls.find(item => item.roomIds.includes(copied.id) && item.openings.length)!.openings[0]
    const building = doc.buildings.find(item => item.id === copied.buildingId)!
    expect(building.profile?.attachmentOverrides?.[0].id).toBe('auto:door-lantern:0:' + opening.id)
    expect(doc.paths[0].stairConnection).toEqual({ fromRoomId: copied.id, toRoomId: top.id })
    expect(target.duplicateAssembly(assembly.id, { floorId: 'floor-1', quarterTurns: 2, anchorMm: { x: 13000, y: 6000 } })).toBeTruthy()
    expect(new Set(target.getSnapshot().paths.map(path => path.stairConnection!.fromRoomId)).size).toBe(2)
  })

  it('adds and resizes round towers with interior props shifting and undo/redo', () => {
    const store = new WorldStore(createEmptyWorld())
    const tower = store.addRoundTower({
      floorId: 'floor-1',
      centerMm: { x: 0, y: 0 },
      radiusMm: 2200,
      name: '哨塔',
    })
    expect(tower).not.toBeNull()

    const docAfterAdd = store.getSnapshot()
    const room = docAfterAdd.rooms.find(r => r.id === tower!.roomId)!
    const building = docAfterAdd.buildings.find(b => b.id === tower!.buildingId)!
    expect(room.footprintKind).toBe('circle')
    expect(room.tower).toEqual({ centerMm: { x: 0, y: 0 }, radiusMm: 2200, segments: 16 })
    expect(building.roof.style).toBe('spire')
    expect(building.profile?.storeys).toBe(2)
    expect(building.profile?.attachments?.towerPennant).toBe(true)

    const propId = store.addProp({
      floorId: 'floor-1',
      roomId: tower!.roomId,
      name: '望远镜',
      category: 'crate',
      positionMm: { x: 200, y: -100 },
      elevationMm: 0,
      rotationDeg: 0,
      sizeMm: { width: 500, depth: 500, height: 800 },
      layer: 'object',
      visibility: 'public',
    })!

    expect(
      store.resizeRoundTower(tower!.roomId, {
        centerMm: { x: 3000, y: 1000 },
        radiusMm: 2800,
        segments: 20,
      }),
    ).toBe(true)

    const resized = store.getSnapshot()
    const resizedRoom = resized.rooms.find(r => r.id === tower!.roomId)!
    expect(resizedRoom.polygonMm).toHaveLength(20)
    expect(resizedRoom.tower).toEqual({ centerMm: { x: 3000, y: 1000 }, radiusMm: 2800, segments: 20 })
    const movedProp = resized.props.find(p => p.id === propId)!
    expect(movedProp.positionMm).toEqual({ x: 3200, y: 900 })

    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().rooms.find(r => r.id === tower!.roomId)!.tower?.radiusMm).toBe(2200)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().rooms.find(r => r.id === tower!.roomId)!.tower?.radiusMm).toBe(2800)
  })
})

describe('computeSmartRotationSnapDeg', () => {
  it('snaps to nearby buildings, perpendicular angles, roads, and step increments', () => {
    const store = new WorldStore(createEmptyWorld())
    const refRoom = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 3000 },
        { x: 0, y: 3000 },
      ],
    })!
    const targetRoom = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 7000, y: 0 },
        { x: 11000, y: 0 },
        { x: 11000, y: 3000 },
        { x: 7000, y: 3000 },
      ],
    })!

    // Bypass snap.
    expect(
      computeSmartRotationSnapDeg(store.getSnapshot(), [targetRoom.roomId], 2.7, { bypassSnap: true }),
    ).toEqual({ deltaDeg: 2.7, snapped: false })

    // Align parallel to nearby building.
    const par = computeSmartRotationSnapDeg(store.getSnapshot(), [targetRoom.roomId], 3.2)
    expect(par.snapped).toBe(true)
    expect(par.reason).toBe('building-align')
    expect(par.deltaDeg).toBeCloseTo(0, 3)

    // Align perpendicular to nearby building.
    const perp = computeSmartRotationSnapDeg(store.getSnapshot(), [targetRoom.roomId], 87.5)
    expect(perp.snapped).toBe(true)
    expect(perp.reason).toBe('building-perpendicular')
    expect(perp.deltaDeg).toBeCloseTo(90, 3)

    // Road alignment when no other building matches angle.
    store.deleteRoom(refRoom.roomId)
    store.addPath({
      floorId: 'floor-1',
      kind: 'road',
      centerlineMm: [
        { x: 0, y: -4000 },
        { x: 10000, y: 6000 }, // 45 deg
      ],
      widthMm: 2000,
      elevationMm: 0,
      material: 'path-cobble',
      visibility: 'public',
    })
    const roadSnap = computeSmartRotationSnapDeg(store.getSnapshot(), [targetRoom.roomId], 42.2)
    expect(roadSnap.snapped).toBe(true)
    expect(roadSnap.reason).toBe('road-align')
    expect(roadSnap.deltaDeg).toBeCloseTo(45, 3)

    // Step snap away from road/building angles.
    const stepSnap = computeSmartRotationSnapDeg(store.getSnapshot(), [targetRoom.roomId], 17.5)
    expect(stepSnap.snapped).toBe(true)
    expect(stepSnap.reason).toBe('angle-step')
    expect(stepSnap.deltaDeg).toBe(15)
  })
})

describe('flipRooms and rotateRooms', () => {
  it('flips rooms preserving winding, mirroring openings, chimney, profile overrides, props, and stairs', () => {
    const store = new WorldStore(createEmptyWorld())
    const added = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 3000 },
        { x: 0, y: 3000 },
      ],
    })!
    const wall0 = store.getSnapshot().walls[0]
    store.addOpening(wall0.id, {
      kind: 'door',
      centerOffsetMm: 1000,
      widthMm: 900,
      hingeSide: 'left',
    })
    store.updateBuildingRoof(added.buildingId, {
      hasChimney: true,
      chimneyPositionMm: { x: 500, y: 500 },
    })
    store.updateBuildingProfile(added.buildingId, { saltboxSide: 1 })
    store.setBuildingFaceOverride(added.buildingId, 0, { awning: true })
    store.upsertBuildingAttachmentOverride(added.buildingId, {
      id: 'att-1',
      kind: 'flowerbox',
      edgeIndex: 0,
      alongRatio: 0.25,
      positionMm: { x: 1000, y: 0 },
    })
    const propId = store.addProp({
      floorId: 'floor-1',
      roomId: added.roomId,
      name: '柜子',
      category: 'crate',
      positionMm: { x: 800, y: 600 },
      elevationMm: 0,
      rotationDeg: 30,
      sizeMm: { width: 600, depth: 400, height: 800 },
      layer: 'object',
      visibility: 'public',
    })!
    const stairId = store.addPath({
      floorId: 'floor-1',
      kind: 'stairs',
      centerlineMm: [
        { x: 1000, y: 1500 },
        { x: 2000, y: 1500 },
      ],
      widthMm: 800,
      elevationMm: 0,
      fromElevationMm: 0,
      toElevationMm: 2700,
      material: 'wood-floor',
      visibility: 'public',
    })!

    expect(store.flipRooms([added.roomId], 'x')).toBe(true)
    const flipped = store.getSnapshot()
    const room = flipped.rooms[0]
    expect(signedArea(room.polygonMm)).toBeGreaterThan(0)
    const building = flipped.buildings[0]
    expect(building.roof.chimneyPositionMm).toEqual({ x: 3500, y: 500 })
    expect(building.profile?.mirroredX).toBe(true)
    expect(building.profile?.saltboxSide).toBe(-1)
    // For a 4-vertex ring, flipping & reversing maps edge 0 -> edge 2.
    expect(building.profile?.faceOverrides?.['2']).toEqual({ awning: true })
    expect(building.profile?.attachmentOverrides?.[0]).toMatchObject({
      id: 'att-1',
      edgeIndex: 2,
      alongRatio: 0.75,
      positionMm: { x: 3000, y: 0 },
    })
    expect(flipped.walls.find(w => w.id === wall0.id)!.openings[0].hingeSide).toBe('right')
    const prop = flipped.props.find(p => p.id === propId)!
    expect(prop.positionMm).toEqual({ x: 3200, y: 600 })
    expect(prop.rotationDeg).toBe(150)
    const stair = flipped.paths.find(p => p.id === stairId)!
    expect(stair.centerlineMm).toEqual([
      { x: 3000, y: 1500 },
      { x: 2000, y: 1500 },
    ])

    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().buildings[0].profile?.mirroredX).toBeUndefined()
  })

  it('rotates rooms by 90 degrees cleanly in integer mm with openings and props', () => {
    const store = new WorldStore(createEmptyWorld())
    const added = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 2000 },
        { x: 0, y: 2000 },
      ],
    })!
    const wall0 = store.getSnapshot().walls[0]
    store.addOpening(wall0.id, { kind: 'window', centerOffsetMm: 1000, widthMm: 800 })
    const propId = store.addProp({
      floorId: 'floor-1',
      roomId: added.roomId,
      name: '桌子',
      category: 'trestle-table',
      positionMm: { x: 1000, y: 1000 },
      elevationMm: 0,
      rotationDeg: 10,
      sizeMm: { width: 1200, depth: 700, height: 750 },
      layer: 'object',
      visibility: 'public',
    })!

    // Centroid is (2000, 1000).
    expect(store.rotateRooms([added.roomId], 90)).toBe(true)
    const rotated = store.getSnapshot()
    const room = rotated.rooms[0]
    expect(polygonAreaMm2(room.polygonMm)).toBeCloseTo(8_000_000, 0)
    expect(rotated.walls.find(w => w.id === wall0.id)!.openings[0].centerOffsetMm).toBe(1000)
    const prop = rotated.props.find(p => p.id === propId)!
    expect(prop.positionMm).toEqual({ x: 2000, y: 0 })
    expect(prop.rotationDeg).toBe(100)
  })
})

describe('plan selection transforms', () => {
  it('scales both wings, carried furniture and stairs around a common point while preserving shared openings', () => {
    const store = new WorldStore(createEmptyWorld())
    const west = store.addRoom({ floorId: 'floor-1', polygonMm: rectangle(0, 0, 5000, 4000) })!
    const east = store.addRoom({ floorId: 'floor-1', polygonMm: rectangle(5000, 0, 5000, 4000) })!
    const wall = store.getSnapshot().walls.find(item => item.roomIds.length === 2)!
    const opening = store.addOpening(wall.id, { kind: 'door', widthMm: 1000, centerOffsetMm: 1500, hingeSide: 'left', locked: true })!
    const propId = store.addProp({ floorId: 'floor-1', name: 'desk', category: 'crate', layer: 'object',
      roomId: west.roomId, sizeMm: { width: 500, depth: 420, height: 800 }, positionMm: { x: 1200, y: 900 },
      rotationDeg: 15, visibility: 'public', elevationMm: 0 })!
    const stairId = store.addPath({ floorId: 'floor-1', kind: 'stairs', centerlineMm: [{ x: 6100, y: 1500 }, { x: 8400, y: 1500 }],
      widthMm: 800, elevationMm: 0, toElevationMm: 2600, material: 'wood-floor', visibility: 'public' })!
    const before = store.getSnapshot()
    expect(store.scaleRooms([west.roomId, east.roomId], 1.25, { x: 0, y: 0 })).toBe(true)
    const scaled = store.getSnapshot()
    const shared = scaled.walls.find(item => item.roomIds.length === 2)!
    expect(shared.id).toBe(wall.id)
    expect(shared.startMm.x).toBe(6250)
    expect(shared.openings).toEqual([expect.objectContaining({ id: opening, widthMm: 1250, centerOffsetMm: 1875, locked: true, hingeSide: 'left' })])
    expect(scaled.props.find(prop => prop.id === propId)).toMatchObject({ scale: 1.25, positionMm: { x: 1500, y: 1125 }, rotationDeg: 15 })
    expect(scaled.paths.find(path => path.id === stairId)).toMatchObject({ widthMm: 1000, toElevationMm: 2600,
      centerlineMm: [{ x: 7625, y: 1875 }, { x: 10500, y: 1875 }] })
    expect(store.undo() && store.getSnapshot()).toBe(before)
    expect(store.redo() && store.getSnapshot()).toBe(scaled)
  })

  it('mirrors independent props along both world axes without changing their authored local sightlines', () => {
    const store = new WorldStore(createEmptyWorld())
    const propId = store.addProp({ floorId: 'floor-1', name: 'asymmetric crate', category: 'crate', layer: 'object', visibility: 'public',
      positionMm: { x: 1200, y: 2600 }, elevationMm: 200, rotationDeg: 90, sizeMm: { width: 500, depth: 420, height: 800 },
      sightlineSegmentsMm: [[{ x: 50, y: 100 }, { x: 250, y: -60 }]] })!
    const pivotMm = { x: 1000, y: 2000 }
    const original = store.getSnapshot().props[0]
    const originalLines = transformPropSightlinesToWorldMm(original)
    expect(store.transformPlanSelection('floor-1', { propIds: [propId] }, { kind: 'flip', axis: 'x', pivotMm })).toBe(true)
    const once = store.getSnapshot()
    expect(once.props[0]).toMatchObject({ mirrored: true, positionMm: { x: 800, y: 2600 }, rotationDeg: 90 })
    expect(once.props[0].sightlineSegmentsMm).toEqual(original.sightlineSegmentsMm)
    expect(transformPropSightlinesToWorldMm(once.props[0])).toEqual(originalLines.map(line => line.map(p => ({ x: 2000 - p.x, y: p.y }))))
    expect(parseWorldBlueprint(JSON.stringify(once)).props[0].mirrored).toBe(true)
    expect(filterWorldForAudience(once, 'player').props[0].mirrored).toBe(true)
    expect(store.transformPlanSelection('floor-1', { propIds: [propId] }, { kind: 'flip', axis: 'y', pivotMm })).toBe(true)
    const twice = store.getSnapshot().props[0]
    expect(twice.mirrored).toBeUndefined()
    expect(transformPropSightlinesToWorldMm(twice)).toEqual(originalLines.map(line => line.map(p => ({ x: 2000 - p.x, y: 4000 - p.y }))))
  })

  it('moves a mixed selection around a single pivot and rejects a whole transform when any selected layer is locked', () => {
    const store = new WorldStore(createEmptyWorld())
    const room = store.addRoom({ floorId: 'floor-1', polygonMm: rectangle(1000, 1000, 4000, 3500) })!
    const propId = store.addProp({ floorId: 'floor-1', name: 'crate', category: 'crate', layer: 'object', visibility: 'public',
      positionMm: { x: 9000, y: 1000 }, elevationMm: 0, rotationDeg: 15, sizeMm: { width: 800, depth: 700, height: 900 } })!
    const layerId = store.addLayer('locked fixtures')!
    expect(store.setEntityLayer({ kind: 'prop', id: propId }, layerId)).toBe(true)
    expect(store.updateLayer(layerId, { locked: true })).toBe(true)
    const selected = { roomIds: [room.roomId], propIds: [propId] }
    const rotate = { kind: 'rotate', deltaDeg: 90, pivotMm: { x: 0, y: 0 } } as const
    const locked = store.getSnapshot()
    expect(store.transformPlanSelection('floor-1', selected, rotate)).toBe(false)
    expect(store.getSnapshot()).toBe(locked)
    expect(store.updateLayer(layerId, { locked: false })).toBe(true)
    const before = store.getSnapshot()
    expect(store.transformPlanSelection('floor-1', selected, rotate)).toBe(true)
    expect(store.getSnapshot().rooms[0].polygonMm[0]).toEqual({ x: -1000, y: 1000 })
    expect(store.getSnapshot().props[0]).toMatchObject({ rotationDeg: 105, positionMm: { x: -1000, y: 9000 } })
    expect(store.undo() && store.getSnapshot()).toBe(before)
  })

  it('scales a rotated circular tower and its converted floor without making the flight misalign', () => {
    const store = new WorldStore(createEmptyWorld())
    const tower = store.addRoundTower({ floorId: 'floor-1', centerMm: { x: 1200, y: -300 }, radiusMm: 3400 })!
    const wall = store.getSnapshot().walls[0]
    const id = store.addOpening(wall.id, { kind: 'window', widthMm: 700, centerOffsetMm: 650 })!
    const top = store.promoteStoreyToInteriorFloor(tower.roomId, 2)!
    expect(store.rotateRooms([tower.roomId], 21)).toBe(true)
    expect(store.scaleRooms([tower.roomId], 1.123)).toBe(true)
    const result = store.getSnapshot()
    expect(result.rooms.every(room => room.tower?.radiusMm === 3818 && room.tower.phaseDeg === 21)).toBe(true)
    expect(result.walls.flatMap(item => item.openings).find(item => item.id === id)?.widthMm).toBe(786)
    expect(result.paths[0].stairConnection).toEqual({ fromRoomId: tower.roomId, toRoomId: top.roomId })
    expect(parseWorldBlueprint(JSON.stringify(result)).paths[0].centerlineMm).toEqual(result.paths[0].centerlineMm)
  })

  it('lazily attaches historical rooms with no building ID and promotes a configured exterior floor', () => {
    const first = new WorldStore(createEmptyWorld())
    const created = first.addRoom({ floorId: 'floor-1', polygonMm: rectangle(1000, 1000, 4000, 3500) })!
    const wall = first.getSnapshot().walls[0]
    const door = first.addOpening(wall.id, { kind: 'door', centerOffsetMm: 1200, locked: true })!
    const legacy = first.getSnapshot()
    const store = new WorldStore({ ...legacy, buildings: [], rooms: legacy.rooms.map(room => ({ ...room, buildingId: undefined })),
      walls: legacy.walls.map(item => ({ ...item, buildingId: undefined })) })
    const before = store.getSnapshot()
    const buildingId = store.updateRoomBuildingProfile(created.roomId, { storeys: 2 })!
    expect(store.ensureRoomBuilding(created.roomId)).toBe(buildingId)
    expect(store.getSnapshot().buildings[0]).toMatchObject({ id: buildingId, roof: { style: 'none' }, profile: { storeys: 2 } })
    const unchangedDoor = store.getSnapshot().walls.flatMap(item => item.openings).find(item => item.id === door)
    expect(unchangedDoor).toEqual(before.walls[0].openings[0])
    expect(store.undo() && store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.promoteStoreyToInteriorFloor(created.roomId, 2)?.stairPathId).toBeDefined()
  })
})

describe('privacy during plan transforms', () => {
  const floorId = 'floor-1'
  const crate = (store: WorldStore, x: number, y: number, roomId?: string) => store.addProp({ floorId, roomId,
    name: 'crate', category: 'crate', positionMm: { x, y }, sizeMm: { width: 600, depth: 400, height: 800 },
    rotationDeg: 0, elevationMm: 0, layer: 'object', visibility: 'public' })!
  const player = (store: WorldStore) => filterWorldForAudience(store.getSnapshot(), 'player', floorId)

  it('keeps a wall-hugging public-room prop private when stretching pulls it out of a secret overlap', () => {
    const store = new WorldStore(createEmptyWorld())
    const base = store.addRoom({ floorId, polygonMm: rectangle(0, 0, 5000, 4000) })!
    const concealed = crate(store, 4400, 3200, base.roomId)
    const visible = crate(store, 4400, 900, base.roomId)
    store.addRoom({ floorId, polygonMm: rectangle(4000, 2200, 5000, 4300), visibility: 'gm' })
    expect(player(store).props.map(item => item.id)).toEqual([visible])
    const before = store.getSnapshot()
    expect(store.stretchRoomEdge(base.roomId, 1, -1600)?.movedPropIds).toEqual([concealed, visible])
    const after = store.getSnapshot()
    expect(after.props[0]).toMatchObject({ positionMm: { x: 2800, y: 3200 }, visibility: 'gm', roomId: base.roomId })
    expect(after.props[1]).toMatchObject({ positionMm: { x: 2800, y: 900 }, visibility: 'public' })
    expect(player(store).props.map(item => item.id)).toEqual([visible])
    expect(store.undo() && store.getSnapshot()).toBe(before)
    expect(store.redo() && store.getSnapshot()).toBe(after)
    expect(player(store).props.map(item => item.id)).toEqual([visible])
  })

  it('uses the player mask union and public room cutouts for mixed mirrors', () => {
    const store = new WorldStore(createEmptyWorld())
    const base = store.addRoom({ floorId, polygonMm: rectangle(0, 0, 5000, 4000) })!
    const publicRoomProp = crate(store, 4000, 2000, base.roomId)
    const concealedProp = crate(store, 6000, 2000)
    const light = store.addLight({ floorId, positionMm: { x: 6600, y: 2200 }, elevationMm: 1800,
      intensity: 1, radiusMm: 1000, color: '#ffffee', visibility: 'public' })!
    const note = store.addNote({ floorId, positionMm: { x: 6800, y: 2200 }, kind: 'note', text: 'hidden', visibility: 'public' })!
    store.addPrivacyMask({ floorId, polygonMm: rectangle(3500, 1000, 3500, 2500), preservePublicRooms: true })
    expect(player(store).props.map(item => item.id)).toEqual([publicRoomProp])
    expect(player(store).lights).toEqual([])
    expect(player(store).notes).toEqual([])
    expect(store.transformPlanSelection(floorId, { propIds: [publicRoomProp, concealedProp], lightIds: [light], noteIds: [note] },
      { kind: 'flip', axis: 'x', pivotMm: { x: 0, y: 0 } })).toBe(true)
    const doc = store.getSnapshot()
    expect(doc.props.map(item => [item.positionMm.x, item.visibility])).toEqual([[-4000, 'public'], [-6000, 'gm']])
    expect(doc.lights[0]).toMatchObject({ positionMm: { x: -6600, y: 2200 }, visibility: 'gm' })
    expect(doc.notes[0]).toMatchObject({ positionMm: { x: -6800, y: 2200 }, visibility: 'gm' })
    expect(player(store).props.map(item => item.id)).toEqual([publicRoomProp])
    expect(player(store).lights).toEqual([])
    expect(player(store).notes).toEqual([])
  })

  it.each(['move', 'resize'])('retains privacy for a round tower %s and leaves an unassigned stationary prop available when revealed', action => {
    const store = new WorldStore(createEmptyWorld())
    const tower = store.addRoundTower({ floorId, centerMm: { x: 0, y: 0 }, radiusMm: 2800 })!
    const carried = crate(store, 1200, 800, tower.roomId)
    const stationary = crate(store, 1200, 1100)
    const secret = store.addRoom({ floorId, polygonMm: rectangle(900, 500, 4200, 5000), visibility: 'gm' })!
    expect(player(store).props).toEqual([])
    const moved = action === 'move' ? store.moveRoom(tower.roomId, { x: -4500, y: 0 })
      : store.resizeRoundTower(tower.roomId, { centerMm: { x: -4500, y: 0 }, radiusMm: 3100 })
    expect(moved, store.getLastError() ?? '').toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ id: carried, positionMm: { x: -3300, y: 800 }, visibility: 'gm' })
    expect(store.getSnapshot().props[1]).toMatchObject({ id: stationary, positionMm: { x: 1200, y: 1100 }, visibility: 'public' })
    expect(store.updateRoom(secret.roomId, { visibility: 'public' })).toBe(true)
    expect(player(store).props.map(item => item.id)).toEqual([stationary])
  })

  it('lets a stationary prop become available when a public room opens its masked area', () => {
    const store = new WorldStore(createEmptyWorld())
    const base = store.addRoom({ floorId, polygonMm: rectangle(0, 0, 3000, 3000) })!
    const prop = crate(store, 4900, 1400)
    store.addPrivacyMask({ floorId, polygonMm: rectangle(4000, 0, 3000, 3000), preservePublicRooms: true })
    expect(player(store).props).toEqual([])
    expect(store.stretchRoomEdge(base.roomId, 1, 2400)).not.toBeNull()
    expect(player(store).props[0]).toMatchObject({ id: prop, positionMm: { x: 4900, y: 1400 }, visibility: 'public' })
  })
})

describe('stretchRoomEdge', () => {
  it('stretches an edge, moves wall-hugging props, and rejects shrinks that trap interior props', () => {
    const store = new WorldStore(createEmptyWorld())
    const added = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 4000 },
        { x: 0, y: 4000 },
      ],
    })!
    const wallPropId = store.addProp({
      floorId: 'floor-1',
      roomId: added.roomId,
      name: '书柜',
      category: 'crate',
      positionMm: { x: 2000, y: 300 },
      elevationMm: 0,
      rotationDeg: 0,
      sizeMm: { width: 800, depth: 400, height: 1800 },
      layer: 'object',
      visibility: 'public',
    })!
    const centerPropId = store.addProp({
      floorId: 'floor-1',
      roomId: added.roomId,
      name: '圆桌',
      category: 'trestle-table',
      positionMm: { x: 2000, y: 2000 },
      elevationMm: 0,
      rotationDeg: 0,
      sizeMm: { width: 1000, depth: 1000, height: 750 },
      layer: 'object',
      visibility: 'public',
    })!

    // Edge 0 is bottom (y=0), outward normal is (0, -1). Expand outward by 1000mm -> y=-1000.
    const expanded = store.stretchRoomEdge(added.roomId, 0, 1000)
    expect(expanded).not.toBeNull()
    expect(expanded!.movedPropIds).toContain(wallPropId)
    expect(expanded!.movedPropIds).not.toContain(centerPropId)
    expect(store.getSnapshot().props.find(p => p.id === wallPropId)!.positionMm).toEqual({
      x: 2000,
      y: -700,
    })

    // Try shrinking edge 0 inward by 4000mm so centerProp at y=2000 would be outside.
    const rejected = store.stretchRoomEdge(added.roomId, 0, -4000)
    expect(rejected).toBeNull()
    expect(store.getLastError()).toBe('房间缩小后空间不足，请先挪开室内物件')
  })

  it('converts circle tower footprintKind to polygon when a single edge is stretched', () => {
    const store = new WorldStore(createEmptyWorld())
    const tower = store.addRoundTower({
      floorId: 'floor-1',
      centerMm: { x: 0, y: 0 },
      radiusMm: 2000,
    })!
    expect(store.stretchRoomEdge(tower.roomId, 0, 500)).not.toBeNull()
    const room = store.getSnapshot().rooms.find(r => r.id === tower.roomId)!
    expect(room.footprintKind).toBe('polygon')
    expect(room.tower).toBeUndefined()
  })
})

describe('building profile overrides & storey promotion', () => {
  it('lays out independent middle and upper levels, reconnects stairs, and cleans up a deleted layer', () => {
    const store = new WorldStore(createEmptyWorld())
    const base = store.addRoom({ floorId: 'floor-1', polygonMm: rectangle(0, 0, 6800, 6000), name: '旅店' })!
    expect(store.updateBuildingProfile(base.buildingId, { storeys: 5, storeyHeightMm: 3200 })).toBe(true)
    expect(store.getSnapshot().walls.every(wall => wall.heightMm === 3200)).toBe(true)
    const upper = store.promoteStoreyToInteriorFloor(base.roomId, 4)!
    const before = store.getSnapshot()
    expect(before.rooms.find(room => room.id === upper.roomId)?.elevationMm).toBe(9600)
    const middle = store.promoteStoreyToInteriorFloor(base.roomId, 2)!
    const doc = store.getSnapshot()
    expect(doc.rooms.map(room => [room.storeySection?.storeyNumber, room.storeySection?.storeys, room.storeySection?.hasRoof])).toEqual([
      [1, 1, false], [4, 2, true], [2, 2, false],
    ])
    expect(doc.paths.map(p => p.stairConnection)).toEqual([
      { fromRoomId: base.roomId, toRoomId: middle.roomId }, { fromRoomId: middle.roomId, toRoomId: upper.roomId },
    ])
    expect(doc.paths.every(path => {
      const to = doc.rooms.find(room => room.id === path.stairConnection!.toRoomId)!
      return pointInPolygonMm(path.centerlineMm.at(-1)!, to.polygonMm) && path.toElevationMm === to.elevationMm
    })).toBe(true)
    expect(store.promoteStoreyToInteriorFloor(base.roomId, 4)).toBeNull()
    expect(store.setBuildingStoreys(base.buildingId, 3)).toBe(false)
    expect(store.undo() && store.getSnapshot()).toBe(before)
    expect(store.redo() && store.getSnapshot()).toBe(doc)
    expect(parseWorldBlueprint(JSON.stringify(doc)).paths).toEqual(doc.paths)
    expect(store.deleteFloor(upper.floorId)).toBe(true)
    expect(store.getSnapshot().rooms.find(room => room.id === middle.roomId)?.storeySection).toMatchObject({ storeys: 4, hasRoof: true })
    expect(store.getSnapshot().paths).toHaveLength(1)
  })

  it('filters each room override and hides a private stair without leaking an uncapped roof', () => {
    const store = new WorldStore(createEmptyWorld())
    const secret = store.addRoom({ floorId: 'floor-1', polygonMm: rectangle(0, 0, 5000, 5000), visibility: 'gm' })!
    store.setBuildingFaceOverride(secret.buildingId, 0, { tint: 'secret-tint' }, secret.roomId)
    const visible = store.addRoom({ floorId: 'floor-1', polygonMm: rectangle(5000, 0, 5000, 5000) })!
    const building = store.getSnapshot().buildings.find(item => item.roomIds.includes(visible.roomId))!
    expect(store.setBuildingFaceOverride(building.id, 0, { tint: 'public-tint' }, visible.roomId)).toBe(true)
    expect(store.setBuildingStoreys(building.id, 3)).toBe(true)
    const upper = store.promoteStoreyToInteriorFloor(visible.roomId, 2)!
    expect(store.updateRoom(upper.roomId, { visibility: 'gm' })).toBe(true)
    const view = filterWorldForAudience(store.getSnapshot(), 'player', 'floor-1')
    expect(view.rooms).toHaveLength(1)
    expect(view.rooms[0].storeySection).toMatchObject({ hasRoof: true, storeys: 1 })
    expect(view.paths).toHaveLength(0)
    expect(resolveBuildingProfile(view.buildings[0], view.rooms[0]).faceOverrides).toEqual({ 0: { tint: 'public-tint' } })
    expect(JSON.stringify(view)).not.toContain('secret-tint')
  })

  it('merges attachments, syncs chimney/storeys, and deletes overrides cleanly', () => {
    const store = new WorldStore(createEmptyWorld())
    const added = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 4000 },
        { x: 0, y: 4000 },
      ],
    })!

    expect(
      store.updateBuildingProfile(added.buildingId, {
        facadeStyle: 'half-timber',
        attachments: { chimney: true, flowerboxes: true },
      }),
    ).toBe(true)
    expect(
      store.updateBuildingProfile(added.buildingId, {
        attachments: { awning: true },
      }),
    ).toBe(true)

    let b = store.getSnapshot().buildings[0]
    expect(b.roof.hasChimney).toBe(true)
    expect(b.profile?.attachments).toEqual({
      chimney: true,
      flowerboxes: true,
      awning: true,
    })

    expect(store.setBuildingFaceOverride(added.buildingId, 1, { facadeStyle: 'shopfront' })).toBe(true)
    expect(store.setBuildingFaceOverride(added.buildingId, 1, null)).toBe(true)
    b = store.getSnapshot().buildings[0]
    expect(b.profile?.faceOverrides).toBeUndefined()

    expect(
      store.upsertBuildingAttachmentOverride(added.buildingId, {
        id: 'att-a',
        kind: 'dormer',
        edgeIndex: 0,
        alongRatio: 0.5,
      }),
    ).toBe(true)
    expect(store.deleteBuildingAttachmentOverride(added.buildingId, 'att-a')).toBe(true)
    expect(store.getSnapshot().buildings[0].profile?.attachmentOverrides).toBeUndefined()
  })

  it('promotes upper storey to an editable interior floor with connecting stairs', () => {
    const store = new WorldStore(createEmptyWorld())
    const added = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 0, y: 0 },
        { x: 5000, y: 0 },
        { x: 5000, y: 4000 },
        { x: 0, y: 4000 },
      ],
      name: '酒馆',
    })!
    store.updateBuildingProfile(added.buildingId, { storeys: 3, storeyHeightMm: 3000 })

    const promoted = store.promoteStoreyToInteriorFloor(added.roomId, 2)
    expect(promoted).not.toBeNull()
    expect(promoted!.stairPathId).toBeDefined()

    const doc = store.getSnapshot()
    const floor2 = doc.floors.find(f => f.id === promoted!.floorId)!
    expect(floor2.name).toBe('2F')
    expect(floor2.elevationMm).toBe(3000)

    const room2 = doc.rooms.find(r => r.id === promoted!.roomId)!
    expect(room2.name).toBe('酒馆 (2F)')
    expect(room2.floorId).toBe(floor2.id)

    const stairs = doc.paths.find(p => p.id === promoted!.stairPathId)!
    expect(stairs.kind).toBe('stairs')
    expect(stairs.fromElevationMm).toBe(0)
    expect(stairs.toElevationMm).toBe(3000)

    // Invalid storey number rejected.
    expect(store.promoteStoreyToInteriorFloor(added.roomId, 1)).toBeNull()
    expect(store.promoteStoreyToInteriorFloor(added.roomId, 7)).toBeNull()
  })
})

describe('round towers in room-fusion & auto-doors', () => {
  it('assigns road-facing auto-door to compact round tower and fuses overlapping rect+tower', () => {
    const store = new WorldStore(createEmptyWorld())
    store.setWorldRelations({ enabled: true })

    // Compact round tower (radius 2000mm, 16 segments -> chord ~780mm < 1200mm).
    const tower = store.addRoundTower({
      floorId: 'floor-1',
      centerMm: { x: 0, y: 0 },
      radiusMm: 2000,
    })!
    store.setEntityAutoRelations({ kind: 'room', id: tower.roomId }, { autoDoor: true })
    store.addPath({
      floorId: 'floor-1',
      kind: 'road',
      centerlineMm: [
        { x: -4000, y: -3000 },
        { x: 4000, y: -3000 },
      ],
      widthMm: 1600,
      elevationMm: 0,
      material: 'path-cobble',
      visibility: 'public',
    })

    // Overlapping rectangular keep wing.
    const wing = store.addRoom({
      floorId: 'floor-1',
      polygonMm: [
        { x: 1000, y: -1500 },
        { x: 5000, y: -1500 },
        { x: 5000, y: 1500 },
        { x: 1000, y: 1500 },
      ],
    })!

    const view = filterWorldForAudience(store.getSnapshot(), 'player')
    const hasAutoDoor = view.walls.some(w =>
      w.openings.some(o => o.id === `derived:room-door:${tower.roomId}`),
    )
    expect(hasAutoDoor).toBe(true)

    const hasFusionRecord = view.derivedRelations?.records.some(
      r => r.kind === 'room-room-fusion' && r.sourceIds.includes(tower.roomId) && r.sourceIds.includes(wing.roomId),
    )
    expect(hasFusionRecord).toBe(true)
  })
})
