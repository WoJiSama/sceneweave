import { describe, expect, it } from 'vitest'
import {
  addRoomWithSharedWalls, createBlankWorld, distancePointToSegmentMm, filterSceneForAudience, pointInPolygonMm,
  propSchema, wallLengthMm, WorldStore,
  type OpeningV2, type PointMm, type PropV2, type WallV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { collectSupportDiagnostics, createSupportEditPolicy } from '@sceneweave/terrain'
import { propFootprint } from './prop-fill-clearance.js'
import {
  defaultFurnishPurposeForCarveKind, planRoomFurnishing, ROOM_FURNISH_PURPOSES,
  type RoomFurnishOptions, type RoomFurnishPurpose,
} from './room-furnish.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

function rectangle(width = 9000, depth = 6000) {
  return [{ x: 2000, y: 2000 }, { x: 2000 + width, y: 2000 },
    { x: 2000 + width, y: 2000 + depth }, { x: 2000, y: 2000 + depth }]
}

function roomDoc(polygonMm = rectangle()) {
  const blank = createBlankWorld({ theme: 'indoor' })
  return addRoomWithSharedWalls(blank, {
    floorId: blank.floors[0].id, name: '甲室', purpose: 'ordinary', polygonMm,
  }).doc
}

function opening(wall: WallV2, overrides: Partial<OpeningV2> = {}) {
  const item: OpeningV2 = {
    id: `${wall.id}-opening-${wall.openings.length}`, wallId: wall.id, kind: 'door',
    centerOffsetMm: Math.round(wallLengthMm(wall) / 2), widthMm: 1000, sillMm: 0, heightMm: 2100,
    state: 'closed', locked: false, secret: false, revealed: false, ...overrides,
  }
  wall.openings.push(item)
  return item
}

function plan(doc: WorldDocumentV2, purpose: RoomFurnishPurpose, options: Partial<RoomFurnishOptions> = {}) {
  const result = planRoomFurnishing(doc, doc.rooms[0].id, { purpose, seed: 83, ...options })
  if (!result.ok) throw new Error(result.reason)
  return result
}

type Prop = Omit<PropV2, 'id'>
function footprint(prop: Prop) {
  const { width, depth } = prop.sizeMm
  return propFootprint(prop.positionMm, width * (prop.scale ?? 1), depth * (prop.scale ?? 1), prop.rotationDeg)
}

function shapeClearOfPolygonEdges(shape: ReturnType<typeof propFootprint>, ring: readonly PointMm[]) {
  const turn = (a: PointMm, b: PointMm, c: PointMm) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  const cross = (a: PointMm, b: PointMm, c: PointMm, d: PointMm) =>
    Math.max(a.x, b.x) >= Math.min(c.x, d.x) && Math.max(c.x, d.x) >= Math.min(a.x, b.x)
    && Math.max(a.y, b.y) >= Math.min(c.y, d.y) && Math.max(c.y, d.y) >= Math.min(a.y, b.y)
    && turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0
  for (let i = 0; i < shape.points.length; i++) {
    const a = shape.points[i], b = shape.points[(i + 1) % shape.points.length]
    for (let j = 0; j < ring.length; j++) {
      expect(cross(a, b, ring[j], ring[(j + 1) % ring.length])).toBe(false)
    }
  }
}

function checkPlacement(doc: WorldDocumentV2, props: Prop[]) {
  expect(props.length).toBeGreaterThan(0)
  const room = doc.rooms[0]
  const holes = room.holesMm ?? []
  for (const [i, prop] of props.entries()) {
    expect(prop).not.toHaveProperty('id')
    expect(propSchema.safeParse({ ...prop, id: 'planned' }).success).toBe(true)
    const shape = footprint(prop)
    expect(shape.points.every(p => pointInPolygonMm(p, room.polygonMm))).toBe(true)
    expect(pointInPolygonMm(prop.positionMm, room.polygonMm)).toBe(true)
    shapeClearOfPolygonEdges(shape, room.polygonMm)
    for (const hole of holes) {
      expect(pointInPolygonMm(prop.positionMm, hole)).toBe(false)
      expect(streetFootprintsOverlap(shape, streetFootprint(hole))).toBe(false)
    }
    for (const wall of doc.walls.filter(w => w.roomIds.includes(room.id))) {
      expect(streetFootprintsOverlap(shape, streetFootprint([wall.startMm, wall.endMm]), wall.thicknessMm / 2)).toBe(false)
    }
    for (const other of props.slice(0, i)) {
      if (other.elevationMm + other.sizeMm.height <= prop.elevationMm) continue
      if (prop.elevationMm + prop.sizeMm.height <= other.elevationMm) continue
      expect(streetFootprintsOverlap(shape, footprint(other))).toBe(false)
    }
  }
}

const center = { x: 6500, y: 5000 }

function checkDoor(props: Prop[], wall: WallV2, door: OpeningV2, hub = center) {
  const { startMm: a, endMm: b } = wall
  const dx = b.x - a.x, dy = b.y - a.y
  const along = (d: number) => ({ x: a.x + dx * d / Math.hypot(dx, dy), y: a.y + dy * d / Math.hypot(dx, dy) })
  const point = along(door.centerOffsetMm)
  const jambs = streetFootprint([along(door.centerOffsetMm - door.widthMm / 2), along(door.centerOffsetMm + door.widthMm / 2)])
  const swing = propFootprint(point, door.widthMm, 2 * door.widthMm, Math.atan2(dy, dx) * 180 / Math.PI)
  const path = streetFootprint([point, hub])
  for (const prop of props) {
    const shape = footprint(prop)
    expect(streetFootprintsOverlap(shape, jambs, 700)).toBe(false)
    expect(streetFootprintsOverlap(shape, swing)).toBe(false)
    expect(streetFootprintsOverlap(shape, path, 450)).toBe(false)
  }
}

describe('普通房间一键陈设', () => {
  const categories: Record<RoomFurnishPurpose, string[]> = {
    tavern: ['counter-kitchen', 'tableware', 'barrel', 'trestle-table', 'stool', 'wooden-bench'],
    bedroom: ['bed', 'trestle-table', 'stool', 'crate'],
    warehouse: ['tool-rack', 'crate', 'grain-sack', 'barrel'],
    workshop: ['watch-table', 'tool-rack', 'crate', 'stool'],
    prison: ['iron-cage', 'chain-ring', 'wooden-bench', 'barrel', 'rubble-pile', 'brazier'],
    crypt: ['sarcophagus', 'grave-slab', 'burial-urn', 'broken-statue', 'candle-cluster', 'column-base'],
    'cavern-camp': ['campfire', 'bedroll', 'tent', 'rucksack', 'crate', 'barrel', 'boulder', 'fallen-log'],
    library: ['tool-rack', 'watch-table', 'stool', 'wooden-bench', 'map-roll', 'candle-cluster', 'lantern'],
    shrine: ['stone-altar', 'ceremony-basin', 'brazier', 'candle-cluster', 'column-base', 'stone-bench'],
    kitchen: ['stove-masonry', 'counter-kitchen', 'cauldron', 'trestle-table', 'wooden-bench', 'barrel', 'grain-sack', 'tableware'],
  }

  it.each(ROOM_FURNISH_PURPOSES)('按显式用途布置$label，忽略房名、门牌和旧用途', ({ value, label }) => {
    const doc = roomDoc()
    const before = structuredClone(doc)
    const result = plan(doc, value)
    expect(doc).toEqual(before)
    expect(result.summary).toContain(label)
    expect(result.props.map(p => p.category)).toEqual(expect.arrayContaining(categories[value]))
    expect(result.lights).toHaveLength(1)
    checkPlacement(doc, result.props)
    Object.assign(doc.rooms[0], { name: '酒馆卧室', mapLabel: { name: '工坊货仓' }, purpose: 'street-building' })
    expect(plan(doc, value)).toEqual(result)
    const unlit = plan(doc, value, { includeLights: false })
    expect(unlit.lights).toEqual([])
    expect(unlit.props).toEqual(result.props)
  })

  it('酒馆杯盘落在吧台顶面，仓库货架成排并留出 1.2 米装卸通道', () => {
    const doc = roomDoc()
    const tavern = plan(doc, 'tavern')
    const counter = tavern.props.find(p => p.category === 'counter-kitchen')!
    expect(tavern.props.find(p => p.category === 'tableware')).toMatchObject({
      positionMm: counter.positionMm, elevationMm: counter.elevationMm + counter.sizeMm.height,
    })
    const warehouse = plan(doc, 'warehouse')
    const shelves = warehouse.props.filter(p => p.category === 'tool-rack')
    expect(shelves.length).toBeGreaterThanOrEqual(2)
    expect(shelves.some((a, i) => shelves.slice(i + 1).some(b =>
      a.rotationDeg === b.rotationDeg && a.positionMm.y === b.positionMm.y
      && Math.abs(a.positionMm.x - b.positionMm.x) === a.sizeMm.width + 140))).toBe(true)
    const aisle = streetFootprint([{ x: 2000, y: 5000 }, { x: 11000, y: 5000 }])
    expect(warehouse.props.every(p => !streetFootprintsOverlap(footprint(p), aisle, 600))).toBe(true)
  })

  it.each(['public', 'gm'] as const)('继承 %s 房间的归属、图层、主题与标高', visibility => {
    const doc = roomDoc()
    const room = doc.rooms[0]
    const elevationMm = visibility === 'gm' ? -3410 : 870
    const fields = { layerId: 'interior', packId: 'fantasy-medieval', spaceId: 'loft', visibility }
    Object.assign(room, fields, { elevationMm })
    const result = plan(doc, 'workshop')
    for (const prop of result.props) {
      expect(prop).toMatchObject({ ...fields, floorId: room.floorId, roomId: room.id, nameOrigin: 'generated' })
      expect(prop).not.toHaveProperty('id')
      expect([prop.positionMm.x, prop.positionMm.y, prop.elevationMm].every(Number.isSafeInteger)).toBe(true)
    }
    for (const light of result.lights) {
      expect(light).toMatchObject({ floorId: room.floorId, roomId: room.id, layerId: room.layerId, spaceId: room.spaceId, visibility })
      expect(light).not.toHaveProperty('id')
      expect(light).not.toHaveProperty('packId')
      expect(light).not.toHaveProperty('nameOrigin')
      expect([light.positionMm.x, light.positionMm.y, light.elevationMm].every(Number.isSafeInteger)).toBe(true)
    }
    expect(result.props.every(p => p.elevationMm === elevationMm)).toBe(true)
    expect(result.lights[0].elevationMm).toBe(elevationMm + 2050)
    expect(result.lights[0].positionMm).toEqual(result.props.find(p => p.category === 'watch-table')?.positionMm)
  })

  it('单门在反向墙的偏心处，按实际起点和门宽预留开门区及通路', () => {
    const doc = roomDoc()
    const wall = doc.walls.find(w => w.startMm.y === 8000 && w.endMm.y === 8000)!
    const door = opening(wall, { centerOffsetMm: 1800, widthMm: 1500, state: 'open' })
    const result = plan(doc, 'tavern')
    checkDoor(result.props, wall, door)
    checkPlacement(doc, result.props)
  })

  it('双门贯通，增加同墙第三扇门和锁门后每个门口仍能通往中心', () => {
    const doc = roomDoc()
    const ends = doc.walls.filter(w => w.startMm.x === w.endMm.x)
    for (const wall of ends) opening(wall, { state: wall === ends[0] ? 'open' : 'closed' })
    const two = plan(doc, 'tavern')
    const through = streetFootprint([{ x: 2000, y: 5000 }, { x: 11000, y: 5000 }])
    expect(two.props.every(p => !streetFootprintsOverlap(footprint(p), through, 500))).toBe(true)
    const side = doc.walls.find(w => w.startMm.y === 2000 && w.endMm.y === 2000)!
    opening(side, { centerOffsetMm: 1600, locked: true })
    opening(side, { centerOffsetMm: 6700, widthMm: 1300 })
    const many = plan(doc, 'tavern')
    checkPlacement(doc, many.props)
    for (const wall of doc.walls) for (const door of wall.openings) checkDoor(many.props, wall, door)
  })

  it('逐窗核对窗台，等高家具后退，矮箱仍可放在窗下', () => {
    const doc = roomDoc()
    for (const wall of doc.walls) opening(wall, {
      kind: 'window', widthMm: wallLengthMm(wall) - 100, sillMm: 750, heightMm: 1100,
    })
    const { props } = plan(doc, 'bedroom')
    const belowWindow = (p: Prop) => doc.walls.some(w =>
      streetFootprintsOverlap(footprint(p), streetFootprint([w.startMm, w.endMm]), 590))
    expect(props.some(p => p.sizeMm.height === 750)).toBe(true)
    expect(props.filter(p => p.sizeMm.height >= 750).some(belowWindow)).toBe(false)
    expect(props.some(p => p.category === 'crate' && p.sizeMm.height < 750 && belowWindow(p))).toBe(true)
    // Only the window on the bed's preferred wall is now high enough.
    const clear = roomDoc()
    const preferred = plan(clear, 'bedroom').props[0]
    const side = doc.walls.find(w => streetFootprintsOverlap(footprint(preferred), streetFootprint([w.startMm, w.endMm]), 200))!
    side.openings[0].sillMm = 751
    expect(plan(doc, 'bedroom').props[0]).toEqual(preferred)
  })

  it('未揭示共墙暗门不影响公开布局，GM 默认避让，显式开关和揭示状态均生效', () => {
    const initial = roomDoc()
    const bed = plan(initial, 'bedroom').props[0]
    const side = initial.walls.find(w => distancePointToSegmentMm(bed.positionMm, w.startMm, w.endMm).distMm < 750)!
    const { startMm: a, endMm: b } = side
    const dy = a.y === 2000 ? -1800 : 1800
    const { doc } = addRoomWithSharedWalls(initial, {
      floorId: side.floorId, visibility: 'gm', polygonMm: [a, b, { ...b, y: b.y + dy }, { ...a, y: a.y + dy }],
    })
    const shared = doc.walls.find(w => w.roomIds.length === 2)!
    const baseline = plan(doc, 'bedroom')
    const offset = distancePointToSegmentMm(bed.positionMm, shared.startMm, shared.endMm).offsetMm
    const door = opening(shared, { centerOffsetMm: Math.round(offset), secret: true, locked: true })
    expect(plan(doc, 'bedroom')).toEqual(baseline)
    const reserved = plan(doc, 'bedroom', { includeSecretOpenings: true })
    expect(reserved.props[0].positionMm).not.toEqual(baseline.props[0].positionMm)
    checkDoor(reserved.props, shared, door)
    door.revealed = true
    expect(plan(doc, 'bedroom')).toEqual(reserved)
    door.revealed = false
    doc.rooms[0].visibility = 'gm'
    checkDoor(plan(doc, 'bedroom').props, shared, door)
    expect(plan(doc, 'bedroom', { includeSecretOpenings: false }).props[0].positionMm).toEqual(bed.positionMm)
  })

  it.each([
    { angle: 45, points: [[6000, 2000], [11000, 7000], [8000, 10000], [3000, 5000]] },
    { angle: 36.87, points: [[6000, 2000], [12400, 6800], [9400, 10800], [3000, 6000]] },
  ])('沿 $angle 度旋转矩形的墙摆放，含偏心门与低窗', ({ angle, points }) => {
    const doc = roomDoc(points.map(([x, y]) => ({ x, y })))
    const door = opening(doc.walls[0], { centerOffsetMm: 1500 })
    opening(doc.walls[2], { kind: 'window', sillMm: 660, widthMm: 2500 })
    const { props } = plan(doc, 'workshop')
    const [a, , c] = doc.rooms[0].polygonMm
    checkDoor(props, doc.walls[0], door, { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 })
    checkPlacement(doc, props)
    for (const p of props) expect(p.rotationDeg % 90).toBeCloseTo(angle, 2)
  })

  it.each([
    { shape: '凸五边形', points: [[3000, 2000], [9100, 2000], [11500, 5500], [7900, 9200], [2100, 6500]] },
    { shape: '反向凸六边形', points: [[2100, 5500], [3800, 8200], [8900, 8900], [11300, 5600], [9200, 2000], [4500, 2000]] },
    { shape: '凸三角形', points: [[1300, 2000], [11400, 3200], [3700, 9100]] },
  ])('$shape 的整件家具、灯光均在边界内', ({ points }) => {
    const doc = roomDoc(points.map(([x, y]) => ({ x, y })))
    opening(doc.walls[0])
    const { props, lights } = plan(doc, 'tavern')
    checkPlacement(doc, props)
    expect(lights.every(l => pointInPolygonMm(l.positionMm, doc.rooms[0].polygonMm))).toBe(true)
  })

  it('在窄室沿长边摆下紧凑床，保留入口至中心的走道', () => {
    const doc = roomDoc(rectangle(7300, 1250))
    const end = doc.walls.find(w => w.startMm.x === 2000 && w.endMm.x === 2000)!
    const door = opening(end, { widthMm: 900 })
    const { props } = plan(doc, 'bedroom')
    expect(props.find(p => p.category === 'bed')?.sizeMm.width).toBe(740)
    checkDoor(props, end, door, { x: 5650, y: 2625 })
    checkPlacement(doc, props)
  })

  it('狭长仓库靠一侧放浅货架，另一侧可通行', () => {
    const doc = roomDoc(rectangle(7200, 1800))
    const end = doc.walls.find(w => w.startMm.x === 9200 && w.endMm.x === 9200)!
    const door = opening(end, { widthMm: 900 })
    const { props } = plan(doc, 'warehouse')
    expect(props.some(p => p.category === 'tool-rack')).toBe(true)
    const lane = streetFootprint([{ x: 2000, y: 3100 }, { x: 9200, y: 3100 }])
    expect(props.every(p => !streetFootprintsOverlap(footprint(p), lane, 500))).toBe(true)
    checkDoor(props, end, door, { x: 5600, y: 2900 })
    checkPlacement(doc, props)
  })

  it('多边形仓库的装卸道贯穿全宽，即使最长单面墙比房间短得多', () => {
    const half = [[6500, 1700], [9500, 1700], [11900, 2400], [13700, 4000], [14100, 6000], [13700, 8000], [11900, 9600]]
    const opposite = half.map(([x, y]) => [16000 - x, 12000 - y])
    const doc = roomDoc([...half, ...opposite].map(([x, y]) => ({ x, y })))
    const aisle = streetFootprint([{ x: 1900, y: 6000 }, { x: 14100, y: 6000 }])
    for (let seed = 0; seed < 12; seed++) {
      const { props } = plan(doc, 'warehouse', { seed })
      expect(props.every(p => !streetFootprintsOverlap(footprint(p), aisle, 600))).toBe(true)
    }
  })

  it('长柜占住中心时保留唯一的绕行通路，彻底隔断双门时说明原因', () => {
    const doc = roomDoc()
    for (const wall of doc.walls.filter(w => w.startMm.x === w.endMm.x)) opening(wall)
    const cabinet = {
      ...plan(doc, 'bedroom').props[0], id: 'cabinet', positionMm: { x: 6500, y: 4450 },
      rotationDeg: 0, sizeMm: { width: 1500, depth: 4500, height: 1800 },
    }
    doc.props.push(cabinet)
    const passage = streetFootprint([{ x: 6000, y: 7200 }, { x: 7000, y: 7200 }])
    for (const { value } of ROOM_FURNISH_PURPOSES) {
      const { props } = plan(doc, value)
      expect(props.every(p => !streetFootprintsOverlap(footprint(p), passage, 400))).toBe(true)
      expect(props.every(p => !streetFootprintsOverlap(footprint(p), footprint(cabinet)))).toBe(true)
    }
    cabinet.positionMm = center
    cabinet.sizeMm.depth = 5600
    expect(planRoomFurnishing(doc, doc.rooms[0].id, { purpose: 'bedroom', seed: 1 }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('通道') })
  })

  it('避让缩放和旋转过的家具、无归属的物件和按格占地的棋子，忽略其他楼层', () => {
    const doc = roomDoc()
    doc.grid = { kind: 'square', sizeMm: 1250, originMm: { x: 0, y: 0 }, unit: 'm' }
    const original = plan(doc, 'tavern')
    const [bar, , barrel, table] = original.props
    doc.props.push({ ...bar, id: 'other', floorId: 'upstairs', roomId: undefined, scale: 100 })
    expect(plan(doc, 'tavern')).toEqual(original)
    const furniture = { ...bar, id: 'wardrobe', scale: 1.5, rotationDeg: 29 }
    const loose = { ...barrel, id: 'loose', roomId: undefined }
    const token: PropV2 = {
      ...table, id: 'token', roomId: undefined, category: 'generic', rotationDeg: 35,
      sizeMm: { width: 80, depth: 90, height: 1700 }, token: { footprint: { mode: 'cells', columns: 2, rows: 1 } },
    }
    doc.props.push(furniture, loose, token)
    const obstacles = [footprint(furniture), footprint(loose), propFootprint(token.positionMm, 2500, 1250, 35)]
    const before = structuredClone(doc)
    const { props } = plan(doc, 'tavern')
    expect(doc).toEqual(before)
    checkPlacement(doc, props)
    for (const obstacle of obstacles) {
      expect(original.props.some(p => streetFootprintsOverlap(footprint(p), obstacle))).toBe(true)
      expect(props.some(p => streetFootprintsOverlap(footprint(p), obstacle))).toBe(false)
    }
  })

  it('房间缺失、过小、自交或塞满时说明具体原因，凹多边形房间正常陈设', () => {
    const options = { purpose: 'bedroom', seed: 1 } as const
    const doc = roomDoc()
    const id = doc.rooms[0].id
    expect(planRoomFurnishing(doc, 'missing', options)).toMatchObject({ ok: false, reason: expect.stringContaining('找不到') })
    const tiny = roomDoc(rectangle(900, 1150))
    expect(planRoomFurnishing(tiny, tiny.rooms[0].id, options)).toMatchObject({ ok: false, reason: expect.stringContaining('面积过小') })
    const concave = roomDoc([...rectangle().slice(0, 3), center, rectangle()[3]])
    const concaveResult = plan(concave, 'bedroom', { seed: 1 })
    checkPlacement(concave, concaveResult.props)
    const crossed = roomDoc()
    const [a, b, c, d] = rectangle()
    crossed.rooms[0].polygonMm = [a, c, b, d]
    expect(planRoomFurnishing(crossed, crossed.rooms[0].id, options)).toMatchObject({ ok: false, reason: expect.stringContaining('自交') })
    doc.props.push({
      ...plan(doc, 'bedroom').props[0], id: 'full', positionMm: center, rotationDeg: 0,
      sizeMm: { width: 8750, depth: 5750, height: 1500 },
    })
    expect(planRoomFurnishing(doc, id, options)).toMatchObject({ ok: false, reason: expect.stringContaining('已有家具') })
  })

  it.each(ROOM_FURNISH_PURPOSES)('经支撑策略批量写入$label陈设后无悬空告警，且吧台与杯盘保持正确堆叠', ({ value }) => {
    const doc = roomDoc(rectangle(5000, 4000))
    const result = plan(doc, value)
    const store = new WorldStore(doc, { supportEditPolicy: createSupportEditPolicy(() => 'gm', () => false) })
    const preview = store.previewCommand(draft => {
      const ids = draft.addPropsBatch(result.props, { requireAll: true })
      return ids.length === result.props.length && result.lights.every(light => !!draft.addLight(light))
    })
    expect('error' in preview).toBe(false)
    if ('error' in preview) return
    expect(store.replaceDocument(preview.doc)).toBe(true)
    const next = store.getSnapshot()
    expect(collectSupportDiagnostics(filterSceneForAudience(next, 'gm'))).toEqual([])
    expect(collectSupportDiagnostics(filterSceneForAudience(next, 'player'))).toEqual([])
    if (value === 'tavern') {
      const counter = next.props.find(p => p.category === 'counter-kitchen')!
      const tableware = next.props.find(p => p.category === 'tableware')!
      expect(counter).toMatchObject({ elevationMm: 0, supportElevationMm: 0 })
      expect(tableware).toMatchObject({
        elevationMm: counter.sizeMm.height,
        supportElevationMm: counter.sizeMm.height,
      })
    }
  })

  it('每种用途重放 200 个种子，布局有变化且双门通道始终畅通', () => {
    expect(ROOM_FURNISH_PURPOSES.map(p => p.label)).toEqual([
      '酒馆', '卧室', '仓库', '工坊', '地牢牢房', '地下墓穴', '洞穴营地', '书房图书馆', '神殿祭坛', '厨房餐厅',
    ])
    const doc = roomDoc()
    for (const wall of doc.walls.filter(w => w.startMm.x === w.endMm.x)) opening(wall)
    const through = streetFootprint([{ x: 2000, y: 5000 }, { x: 11000, y: 5000 }])
    for (const { value } of ROOM_FURNISH_PURPOSES) {
      const layouts = new Set<string>()
      for (let seed = 0; seed < 200; seed++) {
        const result = plan(doc, value, { seed })
        expect(plan(doc, value, { seed })).toStrictEqual(result)
        expect(result.props.every(p => !streetFootprintsOverlap(footprint(p), through, 500))).toBe(true)
        layouts.add(JSON.stringify(result.props.map(p => p.positionMm)))
      }
      expect(layouts.size).toBeGreaterThan(100)
    }
  })

  it('按 carveKind 返回默认陈设主题', () => {
    expect(defaultFurnishPurposeForCarveKind('cavern')).toBe('cavern-camp')
    expect(defaultFurnishPurposeForCarveKind('dungeon')).toBe('crypt')
    expect(defaultFurnishPurposeForCarveKind('room')).toBe('tavern')
    expect(defaultFurnishPurposeForCarveKind(undefined)).toBe('tavern')
  })

  it('L 形凹多边形房间可为全部 10 种主题安全陈设，零物件越出边界或堵门', () => {
    const lShape: PointMm[] = [
      { x: 0, y: 0 },
      { x: 9000, y: 0 },
      { x: 9000, y: 4000 },
      { x: 4200, y: 4000 },
      { x: 4200, y: 9000 },
      { x: 0, y: 9000 },
    ]
    const doc = roomDoc(lShape)
    const doorWall = doc.walls.find(w => w.startMm.y === 0 && w.endMm.y === 0)!
    opening(doorWall, { centerOffsetMm: 2100, widthMm: 1000 })
    const northDoorWall = doc.walls.find(w => w.startMm.y === 9000 && w.endMm.y === 9000)!
    opening(northDoorWall, { centerOffsetMm: 2100, widthMm: 1000 })

    for (const { value } of ROOM_FURNISH_PURPOSES) {
      const result = plan(doc, value, { seed: 42 })
      expect(plan(doc, value, { seed: 42 })).toStrictEqual(result)
      checkPlacement(doc, result.props)
      expect(result.lights.every(l => pointInPolygonMm(l.positionMm, lShape))).toBe(true)
    }
  })

  it('含中央岩柱孔洞的有机洞穴房间支持全部 10 种主题，零物件落入孔洞或边界外', () => {
    const cavern: PointMm[] = []
    const cx = 6000, cy = 6000
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2
      const r = i % 2 === 0 ? 5200 : 4400
      cavern.push({ x: Math.round(cx + Math.cos(angle) * r), y: Math.round(cy + Math.sin(angle) * r) })
    }
    const pillar: PointMm[] = [
      { x: 5200, y: 5200 },
      { x: 6800, y: 5200 },
      { x: 6800, y: 6800 },
      { x: 5200, y: 6800 },
    ]
    const doc = roomDoc(cavern)
    doc.rooms[0].holesMm = [pillar]
    doc.rooms[0].carveKind = 'cavern'
    opening(doc.walls[0], { widthMm: 1100 })

    for (const { value } of ROOM_FURNISH_PURPOSES) {
      const result = plan(doc, value, { seed: 19 })
      expect(plan(doc, value, { seed: 19 })).toStrictEqual(result)
      checkPlacement(doc, result.props)
      for (const light of result.lights) {
        expect(pointInPolygonMm(light.positionMm, cavern)).toBe(true)
        expect(pointInPolygonMm(light.positionMm, pillar)).toBe(false)
      }
    }
  })
})
