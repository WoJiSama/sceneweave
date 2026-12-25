import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from './audience.js'
import { polygonAreaTwiceBigInt } from './district-geometry.js'
import { cloneJsonDocument } from './safe-json.js'
import { createBlankWorld } from './starter-scenes.js'
import { planStructureGraft, type StructureGraftRequest } from './structure-graft.js'
import { addRoomWithSharedWalls } from './topology.js'
import { parseWorldBlueprint } from './validate.js'
import type { DistrictV2, PointMm, TerrainAreaV2, WorldDocumentV2 } from './world.js'

const p = (x: number, y: number): PointMm => ({ x, y })
const rect = (x: number, y: number, w: number, h: number) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)]
const floorId = 'ground'
const request: StructureGraftRequest = {
  sourceAreaId: 'source', targetAreaId: 'receiver', lassoMm: rect(6000, 1000, 5000, 8000), offsetMm: p(6000, 0),
}

function ground(id: string, polygonMm: PointMm[]): TerrainAreaV2 {
  return { id, floorId, polygonMm, kind: 'ground', elevationMm: 0, priority: 1, visibility: 'public', material: 'ground-grass' }
}

function fixture() {
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 14000 })
  doc.terrainAreas.push(ground('source', rect(0, 0, 10000, 10000)), ground('receiver', rect(16000, 0, 10000, 10000)))
  return doc
}

function roomFixture() {
  const doc = fixture()
  doc.floors.push({ ...doc.floors[0], id: 'upper', index: 1, elevationMm: 3000 })
  const lower = addRoomWithSharedWalls(doc, { floorId, polygonMm: rect(6500, 2500, 2500, 4000) })
  const upper = addRoomWithSharedWalls(lower.doc, { floorId: 'upper', polygonMm: rect(6500, 2500, 2500, 4000) })
  const world = upper.doc
  const stair = { id: 'stair', floorId, kind: 'stairs', centerlineMm: [p(7200, 3000), p(8300, 5750)],
    widthMm: 800, material: 'path-cobble', elevationMm: 0, fromElevationMm: 0, toElevationMm: 3000, visibility: 'public',
    stairConnection: { fromRoomId: lower.roomId, toRoomId: upper.roomId } } as const
  world.paths.push({ ...stair, centerlineMm: [...stair.centerlineMm] })
  const wall = world.walls.find(item => item.roomIds.includes(lower.roomId))!
  wall.openings.push({ id: 'door', wallId: wall.id, kind: 'door', centerOffsetMm: 1500, widthMm: 1000,
    heightMm: 2100, sillMm: 0, state: 'closed', locked: false, secret: true, revealed: false })
  const building = world.buildings.find(item => item.id === lower.buildingId)!
  building.roof.chimneyPositionMm = p(7500, 4000)
  building.profile = { attachmentOverrides: [{ id: 'box', kind: 'flowerbox', positionMm: p(6500, 4500) }] }
  world.props.push({ id: 'chair', floorId, roomId: lower.roomId, category: 'stool', name: '椅子', positionMm: p(7500, 4000),
    elevationMm: 0, sizeMm: { width: 400, depth: 380, height: 500 }, rotationDeg: 25, layer: 'object', visibility: 'public' })
  world.lights.push({ id: 'lamp', floorId: 'upper', roomId: upper.roomId, positionMm: p(7500, 4000), elevationMm: 4500,
    radiusMm: 1200, intensity: 0.8, color: '#ffccaa', visibility: 'public' })
  world.privacyMasks.push({ id: 'mask', floorId, polygonMm: rect(6400, 2400, 2700, 4200), preservePublicRooms: false })
  world.notes.push({ id: 'note', floorId, positionMm: p(7500, 3900), text: '主持人提示', kind: 'clue', visibility: 'gm' })
  return { world: parseWorldBlueprint(world), lower, upper, wall, building }
}

function success(doc: WorldDocumentV2, req: StructureGraftRequest = request) {
  const before = cloneJsonDocument(doc)
  const result = planStructureGraft(doc, req)
  expect(doc).toEqual(before)
  if (!result.ok) throw new Error(JSON.stringify(result))
  expect(parseWorldBlueprint(result.doc)).toEqual(result.doc)
  return result
}

describe('结构嫁接', () => {
  it('刚体平移上下层、楼梯、门窗、屋顶、附着物与遮罩，保留私密性', () => {
    const { world, lower, upper, wall, building } = roomFixture()
    const result = success(world, { ...request, externalLinks: [{ id: 'link', floorId, kind: 'door', openingId: 'door' }] })
    expect(result.movedIds).toEqual(expect.arrayContaining([lower.roomId, upper.roomId, 'stair', wall.id, 'mask', 'chair', 'lamp', 'note']))
    const movedWall = result.doc.walls.find(item => item.id === wall.id)!
    expect(movedWall.startMm).toEqual(p(wall.startMm.x + 6000, wall.startMm.y))
    expect(movedWall.openings).toEqual(wall.openings)
    expect(result.doc.paths.find(path => path.id === 'stair')).toMatchObject({
      centerlineMm: [p(13200, 3000), p(14300, 5750)], stairConnection: { fromRoomId: lower.roomId, toRoomId: upper.roomId },
    })
    expect(result.doc.buildings.find(item => item.id === building.id)).toMatchObject({
      roof: { chimneyPositionMm: p(13500, 4000) }, profile: { attachmentOverrides: [{ positionMm: p(12500, 4500) }] },
    })
    expect(result.doc.lights[0].positionMm).toEqual(p(13500, 4000))
    const player = filterWorldForAudience(result.doc, 'player', floorId)
    expect(player.notes).toEqual([])
    expect(player.walls.flatMap(item => item.openings).find(item => item.id === 'door')).toBeUndefined()
  })

  it('原地嫁接保持整数面积与实体坐标', () => {
    const { world } = roomFixture()
    world.terrainAreas.find(area => area.id === 'receiver')!.polygonMm = rect(10000, 0, 10000, 10000)
    const area = (doc: WorldDocumentV2) => doc.terrainAreas.reduce((sum, item) => sum + polygonAreaTwiceBigInt(item.polygonMm), 0n)
    const result = success(world, { ...request, offsetMm: p(0, 0) })
    expect(area(result.doc)).toBe(area(world))
    expect(result.doc.rooms).toEqual(world.rooms)
  })

  it('保留逻辑轮廓的独立地表和跨区槽位记录', () => {
    const { world, lower } = roomFixture()
    const rule = (areaId: string): DistrictV2 => ({ areaId, id: areaId + '-district', floorId, seed: 1, side: 'both',
      density: 20, kind: 'meadow', anchorMm: p(0, 0), members: [],
      domain: { kind: 'outline', polygonMm: world.terrainAreas.find(area => area.id === areaId)!.polygonMm },
    })
    world.districts = [rule('source'), rule('receiver')]
    world.districts[0].members.push({ slot: 'street:sample:house:0:0', kind: 'room', entityId: lower.roomId },
      { slot: 'tree:0:0', kind: 'prop', clearedId: 'retired', clearedAnchorMm: p(9000, 3500) })
    const result = success(world, { ...request, sourceAreaId: 'source-district', targetAreaId: 'receiver-district' })
    expect(result.doc.terrainAreas).toEqual(world.terrainAreas)
    expect(result.doc.districts?.[0].members).toEqual([])
    expect(result.doc.districts?.[1].members).toEqual([
      expect.objectContaining({ slot: 'street:sample:house:0:0', originKey: 'source', pinned: true }),
      expect.objectContaining({ slot: 'tree:0:0', clearedId: 'retired', clearedAnchorMm: p(15000, 3500), originKey: 'source' }),
    ])
  })

  it('拒绝撕开组外共墙', () => {
    const doc = addRoomWithSharedWalls(fixture(), { floorId, polygonMm: rect(6000, 3000, 3000, 3000) }).doc
    const adjacent = addRoomWithSharedWalls(doc, { floorId, polygonMm: rect(3000, 3000, 3000, 3000) })
    const before = cloneJsonDocument(adjacent.doc)
    expect(planStructureGraft(adjacent.doc, request)).toMatchObject({ ok: false, conflictIds: expect.arrayContaining([adjacent.roomId]) })
    expect(adjacent.doc).toEqual(before)
  })

  it('仅预览落地边沿上的公开道路端口', () => {
    const doc = fixture()
    for (const [id, y, visibility] of [['public-road', 7000, 'public'], ['hidden-road', 7600, 'gm']] as const) {
      doc.paths.push({ id, floorId, kind: 'road', centerlineMm: [p(15000, y), p(19000, y)],
        widthMm: 500, material: 'path-cobble', elevationMm: 0, visibility })
    }
    const { ports } = success(doc)
    expect(ports).toContainEqual(expect.objectContaining({ kind: 'road', sourceId: 'public-road', pointMm: p(16000, 7000) }))
    expect(ports.some(port => port.sourceId === 'hidden-road')).toBe(false)
  })

  it('拒绝撕开临界水域和跨层隐形空间', () => {
    const { world } = roomFixture()
    world.terrainAreas.push({ ...ground('water', rect(4000, 7000, 2000, 1500)), kind: 'water' })
    expect(planStructureGraft(world, request)).toMatchObject({ ok: false, conflictIds: ['water'] })
    world.terrainAreas.pop()
    world.enclosures = [{ id: 'hidden-upper', floorId: 'upper', visibility: 'gm', centerMm: p(14000, 4000),
      baseElevationMm: 3000, shape: { kind: 'dome', radiusMm: 1800, heightMm: 3000 },
      frame: 'minimal', rotationDeg: 0, sealMedium: true }]
    expect(planStructureGraft(world, request)).toMatchObject({ ok: false, conflictIds: ['hidden-upper'] })
    world.enclosures = []
    world.terrainAreas.find(area => area.id === 'receiver')!.groundSupport = { mode: 'floating' }
    expect(planStructureGraft(world, request)).toMatchObject({ ok: false, conflictIds: ['receiver'] })
  })

  it('拒绝固定落点、锁定图层、占地碰撞和源区内部孔洞', () => {
    const { world, lower } = roomFixture()
    expect(planStructureGraft(world, { ...request, externalLinks: [{ id: 'fixed', floorId, kind: 'point', pointMm: p(8000, 5000) }] }))
      .toMatchObject({ ok: false, conflictIds: ['fixed'] })
    expect(planStructureGraft(world, { ...request, lassoMm: rect(7000, 3000, 2000, 2000) })).toMatchObject({ ok: false })
    const blocker = addRoomWithSharedWalls(world, { floorId: 'upper', polygonMm: rect(13000, 3000, 2000, 2000) })
    expect(planStructureGraft(blocker.doc, request)).toMatchObject({ ok: false, conflictIds: expect.arrayContaining([blocker.roomId]) })
    world.layers = [{ id: 'locked', name: '锁定', visible: true, locked: true, order: 0 }]
    world.rooms.find(item => item.id === lower.roomId)!.layerId = 'locked'
    expect(planStructureGraft(world, request)).toMatchObject({ ok: false, conflictIds: expect.arrayContaining(['locked']) })
  })
})
