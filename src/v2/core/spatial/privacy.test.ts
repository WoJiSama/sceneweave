import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, createPublicSegmentClipper, ExtensionRegistry, filterSceneForAudience, filterWorldForAudience,
  visibleAudienceFloors, WorldStore, type CameraViewpointV2, type PointMm, type WorldDocumentV2,
} from '../index.js'

const rect = (x: number, y: number, w = 3000, h = 3000) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
]
const point = (elevationMm: number) => ({ x: 2200, y: 2200, elevationMm })
function viewpoint(id: string, floorId: string, elevationMm: number): CameraViewpointV2 {
  return {
    id, floorId, name: id, composition: 'world', visibility: 'public', verticalFovDeg: 60, roofMode: 'exterior',
    positionMm: point(elevationMm), targetMm: { ...point(elevationMm), x: 8100 },
  }
}

function world() {
  const doc = createBlankWorld({ theme: 'indoor', widthMm: 16000, heightMm: 10000 })
  const floorId = doc.floors[0].id
  doc.floors.push({ ...doc.floors[0], name: 'Above', id: 'upper', elevationMm: 12000, index: 1, terrainDomain: 'none' })
  return { doc, floorId }
}

describe('world projection by audience', () => {
  it('removes private floors, dependent hosts and opening references before resolving the visible scene', () => {
    const { doc, floorId } = world()
    doc.floors[0].visibility = 'gm'
    doc.floors[0].name = 'private-host'
    doc.floors.push({ ...doc.floors[1], id: 'private-crown', index: 2, surfaceHostFloorId: floorId })
    doc.environment.landscape = { baseFloorId: floorId }
    doc.opening3D = { kind: 'composition', floorId, composition: 'world' }
    doc.cameraViewpoints = [viewpoint('private-camera', floorId, 2000)]
    const player = filterSceneForAudience(doc, 'player')
    expect(player.floors.map(view => [view.floor.id, view.floor.index])).toEqual([['upper', 0]])
    expect(player.environment.landscape).toBeUndefined()
    expect(player.opening3D).toBeUndefined()
    expect(player.cameraViewpoints).toEqual([])
    expect(JSON.stringify(player)).not.toContain('private-')
    expect(visibleAudienceFloors(doc, 'gm')).toHaveLength(3)
    expect(filterWorldForAudience(doc, 'player').floor.id).toBe('upper')
    expect(filterWorldForAudience(doc, 'player', floorId).name).toBe('')
    doc.floors[1].visibility = 'gm'
    doc.name = doc.id = 'private-world'
    expect(filterSceneForAudience(doc, 'player').floors).toEqual([])
    expect(JSON.stringify(filterSceneForAudience(doc, 'player'))).not.toContain('private-')
    expect(JSON.stringify(filterWorldForAudience(doc, 'player'))).not.toContain('private-')
    expect(() => filterWorldForAudience(doc, 'player', 'unknown')).toThrow(/floor not found/)
  })

  it('hides a private tunnel floor without removing a public sculpted island at the same XY', () => {
    const { doc, floorId } = world()
    const field = { cols: 2, rows: 2, cellSizeMm: 1000, originMm: { x: 0, y: 0 }, rleMm: [4, 3820] }
    doc.floors[0] = { ...doc.floors[0], terrainDomain: 'patches', heightfield: field }
    doc.excavations = [{ id: 'private-cut', floorId, terrainFloorId: floorId, visibility: 'gm',
      polygonMm: rect(0, 0), bottomElevationMm: 0, clearHeightMm: 2500 }]
    doc.terrainAreas = [{ floorId, id: 'private-paving', spaceId: 'private-cut', kind: 'ground', material: 'ground-rock',
      elevationMm: 0, visibility: 'public', polygonMm: rect(100, 100, 700, 700), priority: 0 }]
    const scene = filterSceneForAudience(doc, 'player')
    expect(scene.floors[0].floor.heightfield).toEqual(field)
    expect(scene.floors[0].terrainAreas).toEqual([])
    expect(JSON.stringify(scene)).not.toContain('private-')
  })

  it('removes a private island, its public tunnel, nested enclosure, room and contents without leaving a mask', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor', widthMm: 16000, heightMm: 10000 }))
    const floorId = store.getSnapshot().floors[0].id
    const room = store.addRoom({ floorId, polygonMm: rect(1800, 1800) })!
    const doc: WorldDocumentV2 = structuredClone(store.getSnapshot())
    doc.floors[0].terrainDomain = 'patches'
    doc.floors[0].heightfield = { cols: 2, rows: 2, cellSizeMm: 1000, originMm: { x: 0, y: 0 }, rleMm: [4, 7890] }
    doc.terrainAreas = [{ floorId, id: 'private-island', kind: 'ground', material: 'ground-rock',
      elevationMm: 0, visibility: 'gm', groundSupport: { mode: 'auto' }, polygonMm: rect(0, 0, 9000, 9000), priority: 0 }]
    doc.excavations = [{ id: 'private-mine', spaceId: 'private-island', floorId, terrainFloorId: floorId,
      polygonMm: rect(1000, 1000, 6000, 6000), bottomElevationMm: -3000, clearHeightMm: 6000, visibility: 'public' }]
    doc.enclosures = [{ id: 'private-glass', floorId, spaceId: 'private-mine', centerMm: point(0), baseElevationMm: 0,
      frame: 'minimal', rotationDeg: 0, sealMedium: true, visibility: 'public', shape: { kind: 'dome', radiusMm: 1900, heightMm: 2800 } }]
    doc.rooms[0].spaceId = 'private-glass'
    doc.buildings[0].name = 'private-building'
    doc.privacyMasks.push({ floorId, id: 'private-cover', spaceId: 'private-glass', polygonMm: rect(1800, 1800), preservePublicRooms: false })
    doc.lights.push({ id: 'private-light', floorId, roomId: room.roomId, positionMm: point(0), elevationMm: 1000,
      intensity: 1, radiusMm: 1000, color: '#fff', visibility: 'public' })
    doc.notes.push({ id: 'private-label', floorId, spaceId: 'private-glass', positionMm: point(0),
      text: 'private-memo', visibility: 'public', kind: 'note' })
    doc.cameraViewpoints = [{ ...viewpoint('private-lens', floorId, 1000), spaceId: 'private-glass' }]
    doc.opening3D = { kind: 'viewpoint', viewpointId: 'private-lens' }
    const registry = new ExtensionRegistry()
    doc.extensions = { test: true }
    registry.register({ id: 'test', version: 1, filterForAudience: (_, ctx) => ({
      lights: ctx.doc.lights, rooms: ctx.doc.rooms, assets: ctx.doc.assets, buildings: ctx.doc.buildings,
      floors: ctx.doc.floors, enclosures: ctx.doc.enclosures,
    }) })
    const player = filterSceneForAudience(doc, 'player', registry)
    expect(registry.filterDocumentExtensions(doc, 'player', floorId)).toBeUndefined()
    expect(player.floors[0]).toMatchObject({ walls: [], rooms: [], lights: [], notes: [], buildings: [], privacyMasks: [] })
    expect(player.floors[0].extensions?.test).toMatchObject({ lights: [], rooms: [], buildings: [], enclosures: [] })
    expect(player.floors[0].floor.heightfield).toBeUndefined()
    expect(JSON.stringify(player)).not.toContain('private-')
    expect(filterSceneForAudience(doc, 'gm').excavations).toHaveLength(1)
    expect(doc.floors[0].heightfield.rleMm[1]).toBe(7890)
  })

  it('keeps a second elevation interval independent and drops masked arrival points and upper-floor lights', () => {
    const { doc, floorId } = world()
    for (const [i, bottomElevationMm] of [0, 11500].entries()) {
      doc.privacyMasks.push({ id: 'private-mask-' + i, floorId, polygonMm: rect(1000, 1000), preservePublicRooms: false,
        bottomElevationMm, topElevationMm: bottomElevationMm + 3000 })
    }
    doc.lights.push({ id: 'private-light', floorId: 'upper', positionMm: point(0), elevationMm: 13000,
      color: '#ffffff', radiusMm: 800, intensity: .5, visibility: 'public' })
    doc.cameraViewpoints = [viewpoint('middle', floorId, 7400), viewpoint('private-lens', 'upper', 13200),
      { ...viewpoint('private-arrival', 'upper', 17500), arrivalFeetMm: point(13000) }]
    doc.opening3D = { kind: 'viewpoint', viewpointId: 'private-arrival' }
    const scene = filterSceneForAudience(doc, 'player')
    expect(scene.privacyVolumes.map(m => [m.bottomElevationMm, m.topElevationMm])).toEqual([[0, 3000], [11500, 14500]])
    expect(scene.floors.map(v => v.privacyMasks.length)).toEqual([1, 1])
    expect(scene.floors[1].lights).toEqual([])
    expect(scene.cameraViewpoints.map(v => v.id)).toEqual(['middle'])
    expect(scene.opening3D).toBeUndefined()
    expect(JSON.stringify(scene)).not.toContain('private-')
  })

  it('subtracts public holes at their own elevation and only emits public line fragments', () => {
    const { doc, floorId } = world()
    doc.rooms.push({ id: 'atrium', name: 'atrium', floorId, polygonMm: rect(2000, 2000, 1000, 1000),
      purpose: '', elevationMm: 0, visibility: 'public', floorMaterial: 'wood-floor' })
    doc.privacyMasks.push({ id: 'screen', floorId, polygonMm: rect(1000, 1000), preservePublicRooms: true,
      bottomElevationMm: 0, topElevationMm: 6000 })
    const view = filterWorldForAudience(doc, 'player')
    expect(view.privacyVolumes?.map(v => [v.bottomElevationMm, v.topElevationMm, v.holesMm.length]))
      .toEqual([[0, 2650, 1], [2650, 6000, 0]])
    expect(filterWorldForAudience(doc, 'gm').privacyVolumes?.map(v => [v.bottomElevationMm, v.topElevationMm, v.holesMm.length]))
      .toEqual([[0, 2650, 1], [2650, 6000, 0]])
    const line = (x: number): PointMm => ({ x, y: 2500 })
    expect(createPublicSegmentClipper(view.privacyMasks)(line(0), line(5000)))
      .toEqual([[line(0), line(1000)], [line(2000), line(3000)], [line(4000), line(5000)]])
  })

  it('covers an elevated cave on its own editing floor without deleting the ground below or publishing hidden records', () => {
    const { doc, floorId } = world()
    doc.floors.push({ ...doc.floors[1], id: 'landing', elevationMm: 1000, index: 2 })
    doc.excavations = [{ id: 'tunnel', floorId, terrainFloorId: floorId, visibility: 'public',
      bottomElevationMm: 12000, clearHeightMm: 5000, polygonMm: rect(0, 0, 9000, 9000) }]
    doc.privacyMasks = [
      { id: 'private-high', floorId, bottomElevationMm: 12000, topElevationMm: 15400,
        preservePublicRooms: false, polygonMm: rect(1000, 1000) },
      { id: 'private-low', floorId, preservePublicRooms: false, polygonMm: rect(6000, 1000) },
    ]
    doc.rooms.push({ id: 'private-room', floorId, name: 'private-name', purpose: 'private-use', visibility: 'public',
      spaceId: 'tunnel', elevationMm: 12000, polygonMm: rect(1500, 1500, 2200, 1800), floorMaterial: 'stone-floor' })
    doc.buildings.push({ id: 'private-building', floorId, name: 'private-title', roomIds: ['private-room'], visibility: 'public',
      wallStyle: 'tavern-masonry', roof: { style: 'gable', material: 'slate', overhangMm: 300, pitchDeg: 35, ridgeAxis: 'auto' } })
    doc.terrainAreas.push({ floorId, id: 'below', kind: 'ground', polygonMm: rect(2000, 2000, 900, 800),
      elevationMm: 0, visibility: 'public', priority: 0, material: 'ground-rock' })
    doc.notes.push({ id: 'private-note', floorId, spaceId: 'tunnel', kind: 'label',
      text: 'private-text', positionMm: point(0), visibility: 'public' })
    doc.paths.push({ id: 'private-line', floorId, spaceId: 'tunnel', elevationMm: 12000, widthMm: 300,
      centerlineMm: [point(0), { x: 3100, y: 2200 }], kind: 'road', material: 'path-gravel', visibility: 'public' })
    doc.lights.push({ id: 'below-light', floorId, positionMm: point(0), elevationMm: 1000, visibility: 'public',
      color: '#ffffff', radiusMm: 1200, intensity: 1 })
    const scene = filterSceneForAudience(doc, 'player')
    expect(scene.floors.map(view => view.privacyMasks.length)).toEqual([2, 1, 0])
    expect(scene.floors[0].excavations).toHaveLength(1)
    expect(scene.floors[0].terrainAreas.map(area => area.id)).toContain('below')
    expect(scene.floors[0].lights.map(light => light.id)).toEqual(['below-light'])
    expect(JSON.stringify(scene)).not.toContain('private-')
  })

  it('closes a public lower section and removes a hidden storey without giving players editing projections', () => {
    const { doc, floorId } = world()
    doc.floors[1].visibility = 'gm'
    doc.rooms.push({ id: 'house', name: 'home', floorId, polygonMm: rect(2000, 2000),
      purpose: '', elevationMm: 0, visibility: 'public', floorMaterial: 'wood-floor',
      storeySection: { storeyNumber: 1, storeys: 1, heightMm: 2800, hasRoof: false } })
    doc.rooms.push({ ...doc.rooms[0], floorId: 'upper', id: 'private-room', elevationMm: 12000,
      storeySection: { sourceRoomId: 'house', storeyNumber: 2, storeys: 1, heightMm: 2800, hasRoof: true } })
    const player = filterSceneForAudience(doc, 'player')
    expect(player.floors[0].rooms[0].storeySection?.hasRoof).toBe(true)
    expect(doc.rooms[0].storeySection?.hasRoof).toBe(false)
    expect(JSON.stringify(player)).not.toContain('private-')
    doc.floors[1].visibility = 'public'
    doc.floors[1].terrainDomain = 'patches'
    doc.terrainAreas.push({ floorId: 'upper', id: 'patch', kind: 'ground', material: 'ground-rock',
      elevationMm: 12000, visibility: 'public', groundSupport: { mode: 'auto' }, polygonMm: rect(0, 0, 9000, 9000), priority: 0 })
    expect(filterWorldForAudience(doc, 'gm').spatialReferences).toHaveLength(1)
    expect(filterWorldForAudience(doc, 'player').spatialReferences).toBeUndefined()
  })

  it('accounts for the possible terrain lift before publishing dependent lights and rooms to an extension', () => {
    const { doc, floorId } = world()
    doc.floors[1].surfaceHostFloorId = floorId
    doc.floors[0].heightfield = { cols: 17, rows: 11, originMm: { x: 0, y: 0 }, cellSizeMm: 1000, rleMm: [187, 15600] }
    doc.privacyMasks.push({ id: 'private-cover', floorId, polygonMm: rect(1000, 1000, 6000, 6000),
      bottomElevationMm: 15600, topElevationMm: 19000, preservePublicRooms: false })
    doc.rooms.push({ id: 'private-cabin', name: 'private-title', floorId: 'upper', polygonMm: rect(2000, 2000),
      purpose: '', elevationMm: 12000, visibility: 'public', floorMaterial: 'wood-floor' })
    doc.lights.push({ id: 'private-lamp', floorId: 'upper', positionMm: point(0), elevationMm: 13100,
      color: '#ffffff', intensity: 1, radiusMm: 1000, visibility: 'public' })
    const registry = new ExtensionRegistry()
    doc.extensions = { test: true }
    registry.register({ id: 'test', version: 1, filterForAudience: (_, ctx) => ({ rooms: ctx.doc.rooms, lights: ctx.doc.lights }) })
    const player = filterSceneForAudience(doc, 'player', registry)
    expect(player.floors[1].privacyMasks).toHaveLength(1)
    expect(player.floors[0].extensions?.test).toMatchObject({ lights: [], rooms: [] })
    expect(JSON.stringify(player)).not.toContain('private-')
  })

  it('keeps the public wall solid when a room in a private space is removed near an automatic road entrance', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor', widthMm: 16000, heightMm: 10000 }))
    const floorId = store.getSnapshot().floors[0].id
    const room = store.addRoom({ floorId, polygonMm: rect(2000, 1000, 4000, 3000) })!
    const doc: WorldDocumentV2 = structuredClone(store.getSnapshot())
    doc.relations = { enabled: true, autoRoadDoor: true, spatialVersion: 1 }
    doc.rooms[0].autoDoor = true
    doc.paths.push({ id: 'street', floorId, kind: 'road', visibility: 'public', material: 'path-gravel',
      centerlineMm: [{ x: 0, y: 5000 }, { x: 12000, y: 5000 }], widthMm: 1200, elevationMm: 0 })
    const wall = doc.walls.find(w => w.startMm.y === 4000 && w.endMm.y === 4000)!
    expect(filterWorldForAudience(doc, 'player').walls.find(w => w.id === wall.id)?.openings.length).toBe(1)
    doc.excavations = [{ id: 'private-tunnel', floorId, terrainFloorId: floorId, visibility: 'gm',
      bottomElevationMm: 0, clearHeightMm: 5000, polygonMm: rect(1000, 4000, 7000, 4000) }]
    doc.rooms.push({ ...doc.rooms[0], id: 'private-room', spaceId: 'private-tunnel', polygonMm: rect(2000, 4000, 4000, 3000) })
    wall.roomIds.push('private-room')
    wall.openings.push({ id: 'private-portal', wallId: wall.id, kind: 'door', centerOffsetMm: 2000, widthMm: 1000,
      sillMm: 0, heightMm: 2200, state: 'closed', locked: false, secret: false, revealed: true })
    const player = filterWorldForAudience(doc, 'player')
    expect(player.walls.find(w => w.id === wall.id)).toMatchObject({ roomIds: [room.roomId], openings: [] })
    expect(JSON.stringify(player)).not.toContain('private-')
  })
})
