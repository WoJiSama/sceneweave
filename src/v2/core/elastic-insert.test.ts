import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from './audience.js'
import { WorldStore } from './commands.js'
import { polygonAreaTwiceBigInt } from './district-geometry.js'
import {
  extractPublicBoundaryPorts, planElasticInsert, validateMonotonicCutMm, validateStripScopeMm,
  type ElasticInsertRejectCode, type ElasticInsertRequest, type ElasticPushMode,
} from './elastic-insert.js'
import { cloneJsonDocument } from './safe-json.js'
import { createBlankWorld } from './starter-scenes.js'
import { addRoomWithSharedWalls } from './topology.js'
import { parseWorldBlueprint } from './validate.js'
import type { DistrictV2, PathV2, PointMm, TerrainAreaV2, WorldDocumentV2 } from './world.js'

const floorId = 'ground'
const p = (x: number, y: number): PointMm => ({ x, y })
const rect = (x: number, y: number, w: number, h: number) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)]
const dy = (delta: number) => ({ x, y }: PointMm) => p(x, y + delta)
const column = rect(12000, 0, 12000, 16000)
const straight = [p(12000, 8000), p(24000, 8000)]
const curves = {
  直线: straight,
  圆弧: Array.from({ length: 13 }, (_, i) => p(12000 + 1000 * i,
    Math.round(Math.sqrt(30300 ** 2 - ((i - 6) * 1000) ** 2) - 21700))),
  波浪: [0, 400, 600, 400, 0, -400, -600, -400, 0].map((v, i) => p(12000 + 1500 * i, 8000 + v)),
}
function request(overrides: Partial<ElasticInsertRequest> = {}): ElasticInsertRequest {
  return { floorId, axis: 'y', scopePolygonMm: column, cutCurveMm: straight, insertGapMm: 4000, ...overrides }
}

function blank(): WorldDocumentV2 {
  const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
  doc.terrainAreas = []
  return doc
}

function ground(id: string, polygonMm: PointMm[]): TerrainAreaV2 {
  return { id, floorId, polygonMm, kind: 'ground', elevationMm: 0, priority: 1, material: 'ground-moss', visibility: 'public' }
}

function road(id: string, centerlineMm: PointMm[]): PathV2 {
  return { id, floorId, centerlineMm, kind: 'road', widthMm: 1000, material: 'path-cobble', visibility: 'public', elevationMm: 0 }
}

function village(areaId: string, anchorMm: PointMm): DistrictV2 {
  return { areaId, floorId, anchorMm, seed: 1, density: 45, kind: 'village', side: 'both',
    roadId: 'main', roadAnchorMm: p(18000, anchorMm.y), members: [] }
}

function neighbourhood(line: PointMm[]) {
  let doc = blank()
  doc.relations = { enabled: true }
  doc.grid = { kind: 'square', sizeMm: 1500, originMm: p(125, -300), unit: 'm' }
  doc.assets.plan = { id: 'plan', mimeType: 'image/png' }
  doc.floors[0].underlay = { assetId: 'plan', boundsMm: { x: 0, y: 0, width: 24000, height: 16000 }, opacity: 0.5 }
  doc.floors[0].heightfield = { originMm: p(0, 0), cols: 25, rows: 17, cellSizeMm: 1000, rleMm: [425, 0] }
  doc.terrainAreas = [
    { ...ground('A', rect(0, 0, 12000, 8000)), material: 'ground-gravel' },
    { ...ground('C', rect(0, 8000, 12000, 8000)), material: 'ground-gravel' },
    ground('B', [p(12000, 0), p(24000, 0), ...line.slice().reverse()]),
    ground('D', [...line, p(24000, 16000), p(12000, 16000)]),
    { ...ground('private-ground', [...line, p(24000, 9800), p(12000, 9800)]), visibility: 'gm', material: 'ground-rock' },
  ]
  doc.paths = [
    { ...road('main', [p(18000, 500), p(18000, 15500)]), mapLabel: { name: '市集大街' } },
    road('west', [p(6000, 500), p(6000, 15500)]),
    { ...road('private-road', [p(21500, 6200), p(21500, 10000)]), visibility: 'gm' },
  ]
  for (const [name, x, y] of [['A', 1500, 1300], ['C', 1500, 10300], ['B', 13500, 1300], ['D', 13500, 10300]] as const) {
    const added = addRoomWithSharedWalls(doc, { floorId, polygonMm: rect(x, y, 3000, 3000), name })
    doc = added.doc
    const { roomId, buildingId } = added
    const room = doc.rooms.find(r => r.id === roomId)!
    room.address = { streetId: x < 12000 ? 'west' : 'main', number: name + '1' }
    const building = doc.buildings.find(b => b.id === buildingId)!
    building.roof.chimneyPositionMm = p(x + 700, y + 700)
    building.profile = { attachmentOverrides: [{ id: name + '-box', kind: 'flowerbox', positionMm: p(x + 1600, y + 100) }] }
    room.frontage = { storeys: 1, roofTone: 'clay', wallStyle: building.wallStyle, roof: { ...building.roof } }
    const wall = doc.walls.find(w => w.roomIds.includes(roomId) && w.startMm.x === x + 3000 && w.endMm.x === x + 3000)!
    for (const kind of ['door', 'window'] as const) {
      wall.openings.push({ id: name + '-' + kind, wallId: wall.id, kind, centerOffsetMm: kind === 'door' ? 800 : 2200,
        widthMm: 900, heightMm: kind === 'door' ? 2100 : 1000, sillMm: kind === 'door' ? 0 : 800,
        state: kind === 'door' ? 'open' : 'closed', hingeSide: 'right', swingDirection: 'outward',
        locked: kind === 'window', secret: false, revealed: true })
    }
    doc.props.push({ id: name + '-chair', floorId, roomId, category: 'stool', name, positionMm: p(x + 1000, y + 1300),
      elevationMm: 0, sizeMm: { width: 420, depth: 380, height: 500 }, rotationDeg: 35, layer: 'object', visibility: 'public' })
    doc.lights.push({ id: name + '-lamp', floorId, roomId, positionMm: p(x + 800, y + 1800), elevationMm: 1900,
      radiusMm: 1500, intensity: 0.8, color: '#ffccaa', visibility: 'public' })
    doc.notes.push({ id: name + '-note', floorId, positionMm: p(x + 1400, y + 1000), text: '主持人提示', kind: 'clue', visibility: 'gm' })
  }
  doc = addRoomWithSharedWalls(doc, { name: 'B2', floorId, polygonMm: rect(13500, 4300, 3000, 2100) }).doc
  doc = addRoomWithSharedWalls(doc, { name: '密室', floorId, polygonMm: rect(20000, 900, 2400, 2100), visibility: 'gm' }).doc
  doc.districts = [{ ...village('B', p(14500, 2800)),
    members: [{ kind: 'room', entityId: doc.rooms.find(r => r.name === 'B')!.id, pinned: true, slot: 'home:left:0' }] }]
  doc.layers = [{ id: 'layer', visible: true, locked: false, order: 1, name: '组', assemblyId: 'block' }]
  doc.assemblies = [{ id: 'block', floorId, name: '街坊', anchorMm: p(14500, 1800), editLayerId: 'layer', quarterTurns: 0 }]
  doc.rooms.find(r => r.name === 'B')!.layerId = 'layer'
  return parseWorldBlueprint(doc)
}

function success(doc: WorldDocumentV2, req: ElasticInsertRequest) {
  const result = planElasticInsert(doc, req)
  if (!result.ok) throw new Error(JSON.stringify(result))
  expect(parseWorldBlueprint(result.doc)).toEqual(result.doc)
  return result
}

function refuses(doc: WorldDocumentV2, req: ElasticInsertRequest, code: ElasticInsertRejectCode, ...ids: string[]) {
  const store = new WorldStore(doc)
  const snapshot = store.getSnapshot(), original = cloneJsonDocument(doc)
  const input = { ...cloneJsonDocument({ ...req, insertGapMm: 0 }), insertGapMm: req.insertGapMm }
  const result = planElasticInsert(doc, req)
  expect(result).toMatchObject({ ok: false, code, reason: expect.stringMatching(/[\u4e00-\u9fff]/) })
  if (ids.length) expect(result).toMatchObject({ conflictIds: expect.arrayContaining(ids) })
  expect(doc).toStrictEqual(original)
  expect(req).toStrictEqual(input)
  expect(planElasticInsert(snapshot, req)).toEqual(result)
  expect(store.getSnapshot()).toBe(snapshot)
  expect(store.canUndo()).toBe(false)
  expect(store.canRedo()).toBe(false)
}

describe('M4 · 24 × 16 米四街坊，沿右列推挤', () => {
  it.each(Object.keys(curves) as (keyof typeof curves)[])('同一张矩形底图直接沿%s插块', shape => {
    const doc = neighbourhood(straight)
    // 这里四片均为普通矩形地表。绑定成员的地区另用随切口贴边的完整占地测试。
    delete doc.districts
    const original = cloneJsonDocument(doc)
    const result = success(doc, request({ cutCurveMm: curves[shape] }))
    expect(doc).toStrictEqual(original)
    expect(result.metrics).toMatchObject({ newCavityAreaMm2: 48_000_000n,
      floorAreaDeltaMm2: 96_000_000n, unassignedMarginAreaMm2: 48_000_000n })
    const visible = result.doc.terrainAreas.filter(a => a.visibility === 'public')
    expect(visible.slice(0, 2)).toEqual(doc.terrainAreas.slice(0, 2))
    expect(visible.reduce((area, a) => area + polygonAreaTwiceBigInt(a.polygonMm), 0n)).toBe(864_000_000n)
    expect(visible.at(-1)!.material).toBe('ground-moss')
    expect(result.ports).toEqual(extractPublicBoundaryPorts(result.doc, floorId, result.cavityPolygonMm))
    expect(new Set(result.ports.map(port => port.side))).toEqual(new Set(['negative', 'positive', 'shear-min']))
  })

  const modes: [ElasticPushMode | undefined, number, number, number][] = [
    [undefined, 4000, -2000, 2000], ['push-positive', 4000, 0, 4000],
    ['push-negative', 4000, -4000, 0], ['symmetric', 4001, -2000, 2001],
  ]
  for (const [shape, line] of Object.entries(curves)) {
    it.each(modes)(shape + ' · %s · %i mm', (pushMode, gap, negative, positive) => {
      const store = new WorldStore(neighbourhood(line))
      const before = store.getSnapshot(), copy = cloneJsonDocument(before)
      store.bindLinkedDoors(['B-door', 'D-door'])
      const req = request({ cutCurveMm: line, pushMode, insertGapMm: gap,
        externalLinks: ['B-door', 'D-door'].map(openingId => ({ id: 'link-' + openingId, floorId, kind: 'door', openingId })) })
      const result = success(before, req)
      const { doc, ports, metrics, cavityPolygonMm, cavityGroundId } = result
      expect(before).toStrictEqual(copy)
      expect(metrics).toMatchObject({
        negativeShiftMm: negative, positiveShiftMm: positive, newCavityAreaMm2: BigInt(gap) * 12000n,
        floorAreaDeltaMm2: BigInt(gap) * 24000n, unassignedMarginAreaMm2: BigInt(gap) * 12000n,
      })
      expect(metrics.movedEntityCount).toBeGreaterThan(0)
      expect(polygonAreaTwiceBigInt(cavityPolygonMm)).toBe(2n * metrics.newCavityAreaMm2)
      expect(cavityPolygonMm).toEqual([...line.map(dy(positive)), ...line.map(dy(negative)).reverse()])
      expect(doc.floors[0]).toEqual({ ...before.floors[0], boundsMm: { x: 0, y: negative, width: 24000, height: 16000 + gap } })
      expect(doc.grid).toEqual(before.grid)
      expect(doc.paths.find(path => path.id === 'west')).toEqual(before.paths.find(path => path.id === 'west'))
      const shift = (a: PointMm) => a.x < 12000 ? 0 : a.y < 8000 ? negative : positive
      for (const [i, room] of before.rooms.entries()) {
        const delta = shift(room.polygonMm[0])
        if (!delta) expect(doc.rooms[i]).toEqual(room)
        expect(doc.rooms[i].polygonMm).toEqual(room.polygonMm.map(dy(delta)))
        expect(doc.rooms[i].address).toEqual(room.address)
        const chimney = room.frontage?.roof.chimneyPositionMm
        if (chimney) expect(doc.rooms[i].frontage!.roof.chimneyPositionMm).toEqual(dy(delta)(chimney))
      }
      expect(before.walls.some(w => w.roomIds.length === 2)).toBe(true)
      for (const [i, wall] of before.walls.entries()) {
        const translate = dy(shift(wall.startMm))
        expect(doc.walls[i]).toEqual({ ...wall, startMm: translate(wall.startMm), endMm: translate(wall.endMm) })
      }
      for (const [i, building] of before.buildings.entries()) {
        const pos = building.roof.chimneyPositionMm
        if (!pos || !shift(pos)) expect(doc.buildings[i]).toEqual(building)
        if (!pos) continue
        const translate = dy(shift(pos))
        expect(doc.buildings[i].roof.chimneyPositionMm).toEqual(translate(pos))
        const attachment = building.profile!.attachmentOverrides![0].positionMm!
        expect(doc.buildings[i].profile!.attachmentOverrides![0].positionMm).toEqual(translate(attachment))
      }
      for (const key of ['props', 'lights', 'notes'] as const) {
        for (const [i, item] of before[key].entries()) {
          expect(doc[key][i]).toEqual({ ...item, positionMm: dy(shift(item.positionMm))(item.positionMm) })
        }
      }
      expect(doc.assemblies![0].anchorMm).toEqual(p(14500, 1800 + negative))
      expect(doc.districts![0]).toEqual({ ...before.districts![0], anchorMm: p(14500, 2800 + negative), roadAnchorMm: p(18000, 2800 + negative) })
      const y = line.find(q => q.x === 18000)?.y ?? 8000
      expect(doc.paths[0]).toEqual({ ...before.paths[0], centerlineMm: [
        p(18000, 500 + negative), p(18000, y + negative), p(18000, y + positive), p(18000, 15500 + positive),
      ] })
      expect(doc.paths).toHaveLength(before.paths.length)
      expect(doc.terrainAreas.slice(0, 2)).toEqual(before.terrainAreas.slice(0, 2))
      for (const i of [2, 3]) expect(doc.terrainAreas[i].polygonMm).toEqual(before.terrainAreas[i].polygonMm.map(dy(i === 2 ? negative : positive)))
      expect(doc.terrainAreas).toHaveLength(before.terrainAreas.length + 1)
      expect(doc.terrainAreas.at(-1)).toMatchObject({ id: cavityGroundId, polygonMm: cavityPolygonMm, material: 'ground-moss', visibility: 'public' })
      expect(cavityPolygonMm.every(q => q.x >= 12000)).toBe(true)
      expect(ports).toEqual(extractPublicBoundaryPorts(doc, floorId, cavityPolygonMm))
      expect(new Set(ports.map(port => port.side))).toEqual(new Set(['negative', 'positive', 'shear-min']))
      expect(new Set(ports.map(port => port.sourceId))).toEqual(new Set(['B', 'D', 'main', ...negative ? ['A'] : [], ...positive ? ['C'] : []]))
      expect(ports.filter(port => port.kind === 'road')).toHaveLength(2)
      expect(ports).toContainEqual(expect.objectContaining({ side: 'negative', sourceId: 'main', pointMm: p(18000, y + negative), directionMm: p(0, 1000) }))
      expect(ports).toContainEqual(expect.objectContaining({ side: 'positive', sourceId: 'main', pointMm: p(18000, y + positive), directionMm: p(0, -1000) }))
      expect(filterWorldForAudience(doc, 'player', floorId).rooms.some(r => r.name === '密室')).toBe(false)
      expect(store.replaceDocument(doc)).toBe(true)
      expect(store.getSnapshot()).toEqual(doc)
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toStrictEqual(copy)
      expect(store.canUndo()).toBe(false)
      expect(store.redo()).toBe(true)
      expect(store.getSnapshot()).toEqual(doc)
      expect(store.canRedo()).toBe(false)
    })
  }
})

describe('条带与单调切口', () => {
  it('可反向输入曲线和外环，支持斜端条带并按实际边界校验', () => {
    const scopePolygonMm = [p(12000, 1000), p(12000, 15000), p(24000, 13000), p(24000, 3000)]
    const result = validateStripScopeMm(scopePolygonMm, 'y')
    if (!result.ok) throw new Error(result.reason)
    expect(validateMonotonicCutMm(result.bounds, 'y', straight.slice().reverse())).toEqual({ ok: true, cutCurveMm: straight })
    const doc = blank()
    expect(success(doc, request({ scopePolygonMm, cutCurveMm: straight.slice().reverse() })).metrics.newCavityAreaMm2).toBe(48_000_000n)
    refuses(doc, request({ scopePolygonMm, cutCurveMm: [p(12000, 8000), p(24000, 2000)] }), 'invalid-cut')
  })

  it('整层横轴、反向直路、切口落在原路顶点、奇数毫米和同 ID 重用', () => {
    const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    doc.paths = [road('horizontal', [p(23000, 5000), p(12000, 5000), p(1000, 5000)])]
    const result = success(doc, request({ axis: 'x', scopePolygonMm: rect(0, 0, 24000, 16000),
      cutCurveMm: [p(12000, 16000), p(12000, 0)], insertGapMm: 4001 }))
    expect(result.doc.paths[0].centerlineMm).toEqual([p(25001, 5000), p(14001, 5000), p(10000, 5000), p(-1000, 5000)])
    expect(result.metrics).toMatchObject({ newCavityAreaMm2: 64_016_000n, floorAreaDeltaMm2: 64_016_000n, unassignedMarginAreaMm2: 0n })
    expect(result.ports.filter(port => port.kind === 'road')).toHaveLength(2)
  })

  it('局部横排只推挤本排，斜穿直路在主切口衔接', () => {
    const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    doc.paths = [road('diagonal', [p(6000, 10000), p(18000, 14000)]), road('fixed', [p(3000, 2000), p(21000, 2000)])]
    const result = success(doc, request({ axis: 'x', scopePolygonMm: rect(0, 8000, 24000, 8000),
      cutCurveMm: [p(12000, 8000), p(12000, 16000)] }))
    expect(result.doc.paths[0].centerlineMm).toEqual([p(4000, 10000), p(10000, 12000), p(14000, 12000), p(20000, 14000)])
    expect(result.doc.paths[1]).toEqual(doc.paths[1])
    expect(result.metrics.newCavityAreaMm2).toBe(32_000_000n)
  })

  it('切口交点恰在半毫米时正反向一致，负世界坐标仍向正侧取整', () => {
    const doc = blank()
    doc.floors[0].boundsMm.y = -16000
    const req = request({ scopePolygonMm: column.map(dy(-16000)), cutCurveMm: [p(12000, -8000), p(24000, -7999)] })
    const expected = [p(18000, -17000), p(18000, -9999), p(18000, -5999), p(18000, 1000)]
    doc.paths = [road('reverse', [p(18000, -15000), p(18000, -1000)])]
    expect(success(doc, req).doc.paths[0].centerlineMm).toEqual(expected)
    doc.paths[0].centerlineMm.reverse()
    expect(success(doc, req).doc.paths[0].centerlineMm).toEqual(expected.reverse())
  })

  it('面积计算超过 Number 安全整数范围仍精确', () => {
    const w = 123456789, h = 100000002, gap = 98765433
    const doc = createBlankWorld({ widthMm: w, heightMm: h })
    const result = success(doc, request({ scopePolygonMm: rect(0, 0, w, h), cutCurveMm: [p(0, 1000), p(w, 1000)], insertGapMm: gap }))
    expect(result.metrics.newCavityAreaMm2).toBe(BigInt(w) * BigInt(gap))
    expect(result.metrics.floorAreaDeltaMm2).toBe(result.metrics.newCavityAreaMm2)
  })

  it('单一底层地表沿曲线分片守恒，左列上下不生成，允许手绘留空', () => {
    const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    const result = success(doc, request({ cutCurveMm: curves.波浪, fillCompatibleGround: false }))
    expect(result.cavityGroundId).toBeUndefined()
    expect(result.doc.terrainAreas).toHaveLength(3)
    expect(result.doc.terrainAreas.reduce((sum, area) => sum + polygonAreaTwiceBigInt(area.polygonMm), 0n)).toBe(768_000_000n)
    for (const area of result.doc.terrainAreas) {
      expect(area.polygonMm.every(q => q.x >= 12000 || (q.y >= 0 && q.y <= 16000))).toBe(true)
    }
    expect(result.metrics.unassignedMarginAreaMm2).toBe(48_000_000n)
  })

  const illegal: [string, PointMm[], ElasticInsertRejectCode][] = [
    ['L 形', [p(0, 0), p(24000, 0), p(24000, 16000), p(12000, 16000), p(12000, 6000), p(0, 6000)], 'non-strip-scope'],
    ['U 形', [p(0, 0), p(5000, 0), p(5000, 5000), p(9000, 5000), p(9000, 0), p(24000, 0), p(24000, 16000), p(0, 16000)], 'non-strip-scope'],
    ['凹口', [p(0, 0), p(6000, 400), p(24000, 0), p(24000, 16000), p(0, 16000)], 'non-strip-scope'],
    ['交叉环', [column[0], column[2], column[1], column[3]], 'invalid-scope'],
    ['带洞环', [...column, column[0], ...rect(13000, 2000, 3000, 3000), p(13000, 2000)], 'invalid-scope'],
    ['非整数', [p(12000.5, 0), ...column.slice(1)], 'invalid-scope'],
    ['越界', rect(12000, 0, 13000, 16000), 'invalid-scope'],
  ]
  it.each(illegal)('拒绝%s范围', (_, scopePolygonMm, code) => refuses(blank(), request({ scopePolygonMm }), code))

  const badLines: [string, PointMm[], ElasticInsertRejectCode][] = [
    ['自交', [p(12000, 2000), p(22000, 12000), p(14000, 12000), p(24000, 2000)], 'non-monotonic-cut'],
    ['回钩', [straight[0], p(17000, 7200), p(16000, 6600), straight[1]], 'non-monotonic-cut'],
    ['重复横坐标', [straight[0], p(15000, 8000), p(15000, 9000), straight[1]], 'non-monotonic-cut'],
    ['短一毫米', [straight[0], p(23999, 8000)], 'cut-not-spanning'],
    ['越界', [straight[0], p(18000, 16000), straight[1]], 'invalid-cut'],
    ['小数', [straight[0], p(24000, 8000.1)], 'invalid-cut'],
    ['溢出', [straight[0], p(24000, Number.MAX_SAFE_INTEGER + 1)], 'invalid-cut'],
    ['缺点', [straight[0]], 'invalid-cut'],
  ]
  it.each(badLines)('拒绝%s切口', (_, cutCurveMm, code) => refuses(blank(), request({ cutCurveMm }), code))
  it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER, Number.NaN])('拒绝非法间距 %i', insertGapMm =>
    refuses(blank(), request({ insertGapMm }), 'invalid-gap'))
  it('拒绝不存在的楼层', () => refuses(blank(), request({ floorId: 'missing' }), 'invalid-floor', 'missing'))
})

describe('玩家可见端口与兼容地表', () => {
  it('仅统计真实公开接触长度，屏蔽部分遮罩、点触、隔空、私有道路和私有水体', () => {
    const doc = blank()
    const cavity = [p(12000, 10000), p(24000, 10000), p(24000, 6000), p(12000, 6000)]
    doc.terrainAreas = [
      ground('top', rect(12000, 0, 12000, 6000)),
      { ...ground('water', rect(16000, 10000, 3000, 3000)), kind: 'water', material: 'water-stream',
        fluid: { liquid: 'water', bank: 'auto', mode: 'still', surfaceElevationMm: 50 } },
      { ...ground('private', rect(20000, 10000, 2000, 2000)), visibility: 'gm', kind: 'water', material: 'water-stream' },
      ground('near', rect(12000, 10001, 2000, 2000)), ground('corner', rect(9000, 10000, 3000, 2000)),
      ground('self', cavity),
    ]
    doc.privacyMasks = [{ id: 'cover', floorId, polygonMm: rect(14000, 4000, 4000, 3000), preservePublicRooms: false }]
    doc.paths = [road('masked', [p(15000, 2000), p(15000, 8000)]), road('left', [p(9000, 8000), p(12000, 8000)]),
      { ...road('classified', [p(21000, 4000), p(21000, 13000)]), visibility: 'gm' }]
    const ports = extractPublicBoundaryPorts(doc, floorId, cavity)
    expect(ports).toHaveLength(4)
    expect(ports.filter(port => port.sourceId === 'top').map(port => port.widthMm).sort()).toEqual([2000, 6000])
    expect(ports).toContainEqual(expect.objectContaining({ kind: 'water', sourceId: 'water', side: 'positive',
      elevationMm: 50, widthMm: 3000, pointMm: p(17500, 10000) }))
    expect(ports).toContainEqual(expect.objectContaining({ kind: 'road', sourceId: 'left', side: 'shear-min', directionMm: p(1000, 0) }))
  })

  it('接触长度胜过边数，显式覆写优先且不复用已占用 ID', () => {
    const doc = blank()
    doc.terrainAreas = [{ ...ground('elastic-ground-1', rect(12000, 0, 12000, 8000)), material: 'ground-loam' },
      ...[0, 1, 2, 3].map(i => ground('short' + i, rect(12000 + i * 1000, 8000, 1000, 8000)))]
    expect(success(doc, request()).doc.terrainAreas.at(-1)!.material).toBe('ground-loam')
    const result = success(doc, request({ groundMaterial: 'ground-rock' }))
    expect(result.doc.terrainAreas.at(-1)!.material).toBe('ground-rock')
    expect(result.cavityGroundId).not.toBe('elastic-ground-1')
  })

  it('低优先级底层地表不覆盖街坊材质，静止右邻边也提供端口', () => {
    const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    doc.terrainAreas.push(ground('north', rect(6000, 0, 12000, 8000)), ground('south', rect(6000, 8000, 12000, 8000)))
    const result = success(doc, request({ scopePolygonMm: rect(6000, 0, 12000, 16000), cutCurveMm: [p(6000, 8000), p(18000, 8000)] }))
    expect(result.doc.terrainAreas.at(-1)!.material).toBe('ground-moss')
    expect(result.ports).toHaveLength(4)
    expect(result.ports).toContainEqual(expect.objectContaining({ side: 'shear-max', directionMm: p(-1000, 0), widthMm: 4000 }))
  })

  it('秘密房间不能改变公开道路端口，公开底图上由玩家遮罩遮住的路段不发出端口', () => {
    const { doc } = addRoomWithSharedWalls(blank(), { floorId, visibility: 'gm', polygonMm: rect(14000, 4000, 3000, 4000) })
    doc.paths.push(road('obscured', [p(15000, 4200), p(15000, 7500)]))
    const ring = [p(12000, 10000), p(24000, 10000), p(24000, 6000), p(12000, 6000)]
    const original = extractPublicBoundaryPorts({ ...blank(), paths: doc.paths }, floorId, ring)
    expect(original).toHaveLength(1)
    expect(extractPublicBoundaryPorts(doc, floorId, ring)).toEqual(original)
    doc.assets.plan = { id: 'plan', mimeType: 'image/png' }
    doc.floors[0].underlay = { assetId: 'plan', visibility: 'public', boundsMm: doc.floors[0].boundsMm, opacity: 1 }
    expect(filterWorldForAudience(doc, 'player', floorId).privacyMasks).toHaveLength(1)
    expect(extractPublicBoundaryPorts(doc, floorId, ring)).toEqual([])
  })

  it('隐藏实体即使移出矩形也不能扩大玩家边界或参与选材', () => {
    const doc = blank()
    doc.notes.push({ id: 'private', floorId, kind: 'clue', visibility: 'gm', text: '暗记', positionMm: p(15000, 15999) })
    doc.terrainAreas.push({ ...ground('hidden', rect(12000, 0, 12000, 8000)), visibility: 'gm' })
    const result = success(doc, request())
    expect(result.doc.notes[0].positionMm).toEqual(p(15000, 17999))
    expect(result.doc.floors[0].boundsMm).toEqual(doc.floors[0].boundsMm)
    expect(result.metrics.floorAreaDeltaMm2).toBe(0n)
    expect(result.metrics.unassignedMarginAreaMm2).toBe(0n)
    expect(result.ports).toEqual([])
    expect(result.doc.terrainAreas.at(-1)!.material).toBe('ground-grass')
    const empty = success(blank(), request({ cutCurveMm: [p(12000, 1000), p(24000, 1000)], fillCompatibleGround: false }))
    expect(empty.doc.floors[0].boundsMm).toEqual(doc.floors[0].boundsMm)
  })

  it('移动单侧水域的引导线和岸线锚点，保留方向和宽度', () => {
    const doc = blank()
    doc.terrainAreas.push({ ...ground('bay', rect(14000, 8000, 3000, 5000)), kind: 'water', material: 'water-stream',
      fluid: { liquid: 'water', bank: 'auto', mode: 'river', widthMm: 2000, centerlineMm: [p(15000, 8500), p(15500, 12000)],
        bankOverrides: [{ start: { pointMm: p(14000, 8000), outwardMm: p(0, -1000) },
          end: { pointMm: p(17000, 8000), outwardMm: p(0, -1000) }, lengthMm: 3000, patch: { bank: 'rock' } }] } })
    const result = success(doc, request())
    const fluid = result.doc.terrainAreas[0].fluid!
    expect(fluid.centerlineMm).toEqual([p(15000, 10500), p(15500, 14000)])
    expect(fluid.bankOverrides![0].start).toEqual({ pointMm: p(14000, 10000), outwardMm: p(0, -1000) })
    expect(fluid.widthMm).toBe(2000)
    expect(result.ports[0]).toMatchObject({ sourceId: 'bay', kind: 'water', side: 'positive' })
  })
})

describe('结构依赖与最终态护栏', () => {
  it('跨剪切边的共墙排屋即使两间房单独都能归侧也不可拆开', () => {
    const a = addRoomWithSharedWalls(blank(), { floorId, polygonMm: rect(9000, 1000, 3000, 3000) })
    const b = addRoomWithSharedWalls(a.doc, { floorId, polygonMm: rect(12000, 1000, 3000, 3000) })
    const shared = b.doc.walls.find(w => w.roomIds.length === 2)!
    refuses(b.doc, request(), 'inseparable-structure', shared.id, a.roomId, b.roomId)
  })

  it('切线绕入建筑内部，即使所有顶点均在切线一侧也拒绝', () => {
    const { doc, roomId } = addRoomWithSharedWalls(blank(), { floorId, polygonMm: rect(14000, 4000, 8000, 3000) })
    refuses(doc, request({ cutCurveMm: [straight[0], p(14000, 8000), p(18000, 5000), p(22000, 8000), straight[1]] }),
      'inseparable-structure', roomId)
  })

  it('关联家具与地区成员必须和宿主一起移动', () => {
    const doc = neighbourhood(straight)
    const chair = doc.props.find(prop => prop.id === 'B-chair')!
    chair.positionMm = p(5000, 2500)
    refuses(doc, request(), 'inseparable-structure', chair.id, chair.roomId!)
    chair.positionMm = p(14500, 2600)
    const room = doc.rooms.find(r => r.name === 'D')!
    doc.districts![0].members[0].entityId = room.id
    refuses(doc, request(), 'inseparable-structure', 'B', room.id)
  })

  it('子建筑不能脱离静止的父组', () => {
    const doc = neighbourhood(straight)
    doc.layers!.push({ id: 'outer', name: '整组', locked: false, visible: true, order: 0, assemblyId: 'parent' })
    doc.assemblies![0].parentId = 'parent'
    doc.assemblies!.push({ id: 'parent', floorId, anchorMm: p(4000, 3000), editLayerId: 'outer', name: '外层', quarterTurns: 0 })
    refuses(doc, request(), 'inseparable-structure', 'parent', 'block')
  })

  it('建筑附件或烟囱跨剪切边不得被强行带走', () => {
    const doc = neighbourhood(straight)
    const building = doc.buildings.find(b => b.roomIds.includes(doc.rooms.find(r => r.name === 'B')!.id))!
    const item = building.profile!.attachmentOverrides![0]
    item.positionMm = p(10000, 1000)
    refuses(doc, request(), 'inseparable-structure', building.id, item.id)
    item.positionMm = p(15000, 2400)
    building.roof.chimneyPositionMm = p(11000, 1800)
    refuses(doc, request(), 'inseparable-structure', building.id)
  })

  it('多地区共享主干道拒绝延长', () => {
    const doc = neighbourhood(straight)
    doc.districts!.push(village('D', p(14500, 11000)))
    refuses(doc, request(), 'shared-road-conflict', 'main', 'B', 'D')
  })

  it('拒绝续接新增路面碰到剪切边旁物件，保留既有重叠', () => {
    const doc = blank()
    doc.paths = [road('diagonal', [p(16000, 4000), p(20000, 12000)])]
    doc.props = [{ id: 'post', floorId, category: 'stool', name: '标志', positionMm: p(17530, 8300),
      elevationMm: 0, sizeMm: { width: 32, depth: 32, height: 500 }, rotationDeg: 0, layer: 'object', visibility: 'public' }]
    const req = request({ cutCurveMm: [p(12000, 14000), p(24000, 2000)] })
    refuses(doc, req, 'post-move-collision', 'diagonal', 'post')
    doc.props[0].positionMm = p(17700, 8200)
    const result = success(doc, req)
    expect(result.doc.props[0].positionMm).toEqual(p(17700, 6200))
    expect(result.doc.paths[0].id).toBe('diagonal')
  })

  it('细分遮罩覆盖外侧道路接入时，即使端口的取整点公开也不显示', () => {
    const doc = blank()
    const cavity = rect(12000, 8000, 12000, 2000)
    doc.paths = [road('approach', [p(14000, 5499), p(16000, 10499)])]
    const visible = () => extractPublicBoundaryPorts(doc, floorId, cavity).filter(port => port.pointMm.y === 8000)
    expect(visible()).toContainEqual(expect.objectContaining({ sourceId: 'approach', pointMm: p(15000, 8000) }))
    doc.privacyMasks = [{ id: 'thin-mask', floorId, polygonMm: [p(15000, 7999), p(15500, 7999), p(15500, 8004), p(15001, 8004)],
      preservePublicRooms: false }]
    expect(visible()).toEqual([])
  })

  it('剪缝分离时保留植被和身份，清理已失效的 seamHeld 标记', () => {
    const doc = blank()
    doc.terrainAreas = [ground('west', rect(0, 0, 12000, 8000)), ground('east', rect(12000, 0, 12000, 8000))]
    doc.props = [{ id: 'tree', floorId, category: 'pine-tree', name: '松树', positionMm: p(12200, 3500),
      elevationMm: 0, sizeMm: { width: 100, depth: 100, height: 500 }, rotationDeg: 0, layer: 'object', visibility: 'public' }]
    doc.districts = [{ areaId: 'east', floorId, anchorMm: p(15000, 4000), seed: 1, density: 45, kind: 'forest', side: 'both',
      members: [{ slot: 'tree:0:0', kind: 'prop', entityId: 'tree', seamHeld: true, seamEdgeMm: [p(12000, 0), p(12000, 8000)] }] }]
    const result = success(doc, request())
    expect(result.doc.props[0]).toEqual({ ...doc.props[0], positionMm: p(12200, 1500) })
    expect(result.doc.districts?.[0].members).toEqual([{ slot: 'tree:0:0', kind: 'prop', entityId: 'tree' }])
    expect(doc.districts[0].members[0].seamHeld).toBe(true)
    expect(success(doc, request({ pushMode: 'push-positive' })).doc.districts?.[0].members).toEqual(doc.districts[0].members)
  })

  it('道路续接关闭、非直路、路幅侵入剪切边或多次横切时整单拒绝', () => {
    const doc = blank()
    doc.paths = [road('main', [p(18000, 500), p(18000, 15500)])]
    refuses(doc, request({ extendCrossingRoads: false }), 'inseparable-structure', 'main')
    doc.paths[0].centerlineMm.splice(1, 0, p(20000, 12000))
    refuses(doc, request(), 'inseparable-structure', 'main')
    doc.paths[0].centerlineMm = [p(12200, 1000), p(12200, 14000)]
    refuses(doc, request(), 'inseparable-structure', 'main')
    // 从第一波峰之前起笔，使道路在上升、下降段各穿过一次。
    doc.paths[0].centerlineMm = [p(12100, 8100), p(23000, 8100)]
    refuses(doc, request({ cutCurveMm: curves.波浪 }), 'inseparable-structure', 'main')
  })

  it.each([rect(11000, 2000, 2000, 2000), rect(16000, 7000, 2000, 2000)])('连续水面跨剪切边或主切口', (...polygonMm) => {
    const doc = blank()
    doc.terrainAreas = [{ ...ground('stream', polygonMm), kind: 'water', material: 'water-stream' }]
    refuses(doc, request(), 'shear-water-conflict', 'stream')
  })

  it('共用剪切边的两片连续水面也不可拉开，单点相切可以分离', () => {
    const doc = blank()
    doc.terrainAreas = [ground('river-west', rect(9000, 2000, 3000, 2000)), ground('river-east', rect(12000, 3000, 3000, 2000))]
      .map(a => ({ ...a, kind: 'water', material: 'water-stream' }))
    refuses(doc, request(), 'shear-water-conflict', 'river-west', 'river-east')
    doc.terrainAreas[0].polygonMm = rect(9000, 1000, 3000, 2000)
    expect(success(doc, request()).doc.terrainAreas[0]).toEqual(doc.terrainAreas[0])
  })

  it('固定落点、窗户冒充门、无效门 ID 均拒绝，其他楼层和静止落点不受影响', () => {
    const doc = neighbourhood(straight)
    const link = { id: 'entrance', floorId, kind: 'point' as const, pointMm: p(14000, 2000) }
    refuses(doc, request({ externalLinks: [link] }), 'external-link-conflict', link.id)
    for (const openingId of ['B-window', 'missing']) {
      refuses(doc, request({ externalLinks: [{ ...link, kind: 'door', openingId }] }), 'external-link-conflict', link.id, openingId)
    }
    success(doc, request({ pushMode: 'push-positive', externalLinks: [link, { ...link, floorId: 'elsewhere' }] }))
  })

  it('遮罩只能整块平移，跨任一边界拒绝', () => {
    const doc = blank()
    doc.privacyMasks = [{ id: 'cover', floorId, preservePublicRooms: true, polygonMm: rect(11000, 3000, 2000, 3000) }]
    refuses(doc, request(), 'mask-conflict', 'cover')
    doc.privacyMasks[0].polygonMm = rect(16000, 7000, 2000, 2000)
    refuses(doc, request(), 'mask-conflict', 'cover')
    doc.privacyMasks[0].polygonMm = rect(16000, 2000, 2000, 2000)
    expect(success(doc, request()).doc.privacyMasks[0].polygonMm).toEqual(rect(16000, 0, 2000, 2000))
  })

  it('锁定房间、锁定续接道路均拒绝，锁定静止实体可以保留', () => {
    const doc = neighbourhood(straight)
    doc.layers![0].locked = true
    refuses(doc, request(), 'locked-layer', 'layer', doc.rooms.find(r => r.name === 'B')!.id)
    doc.layers!.push({ id: 'frozen', name: '冻结', order: 0, visible: true, locked: true })
    doc.layers![0].locked = false
    doc.paths[0].layerId = 'frozen'
    refuses(doc, request(), 'locked-layer', 'frozen', 'main')
    delete doc.paths[0].layerId
    doc.paths[1].layerId = 'frozen'
    success(doc, request())
  })

  it('条带末端移动后与范围外的秘密建筑碰撞', () => {
    const a = addRoomWithSharedWalls(blank(), { floorId, polygonMm: rect(14000, 500, 3000, 2800), visibility: 'gm' })
    const b = addRoomWithSharedWalls(a.doc, { floorId, polygonMm: rect(14500, 4100, 3000, 2500) })
    refuses(b.doc, request({ scopePolygonMm: rect(12000, 4000, 12000, 12000) }), 'post-move-collision')
  })

  it('内部条带的大间距不能覆盖作用范围之外的静止遮罩', () => {
    const doc = blank()
    doc.privacyMasks = [{ id: 'outside', floorId, preservePublicRooms: false, polygonMm: rect(13000, 1000, 2500, 2000) }]
    refuses(doc, request({ scopePolygonMm: rect(12000, 4000, 12000, 12000), pushMode: 'push-negative', insertGapMm: 7200 }),
      'post-move-collision', 'outside')
  })

  it('右侧道路靠近静止邻屋产生真实自动门，整单拒绝', () => {
    const { doc, roomId } = addRoomWithSharedWalls(blank(), { floorId, polygonMm: rect(8600, 1100, 3200, 2800) })
    doc.relations = { enabled: true }
    doc.paths.push(road('approach', [p(12600, 6100), p(20000, 6100)]))
    const doors = (world: WorldDocumentV2) => filterWorldForAudience(world, 'player', floorId)
      .derivedRelations!.records.filter(r => r.kind === 'room-road-door')
    expect(doors(doc)).toHaveLength(0)
    const moved = cloneJsonDocument(doc)
    moved.paths[0].centerlineMm = moved.paths[0].centerlineMm.map(dy(-4000))
    expect(doors(moved)).toHaveLength(1)
    refuses(doc, request({ pushMode: 'push-negative' }), 'stationary-relation-changed', roomId, 'approach')
  })

  it('道路移入静止水面产生真实派生桥梁，整单拒绝', () => {
    const doc = blank()
    doc.relations = { enabled: true }
    doc.terrainAreas = [{ ...ground('stream', rect(16000, 200, 3000, 3300)), kind: 'water', material: 'water-stream' }]
    doc.paths = [road('ford', [p(13000, 6000), p(23000, 6000)])]
    const bridges = (world: WorldDocumentV2) => filterWorldForAudience(world, 'player', floorId)
      .derivedRelations!.records.filter(r => r.kind === 'path-water-bridge')
    expect(bridges(doc)).toHaveLength(0)
    const moved = cloneJsonDocument(doc)
    moved.paths[0].centerlineMm = moved.paths[0].centerlineMm.map(dy(-4000))
    expect(bridges(moved)).toHaveLength(1)
    refuses(doc, request({ scopePolygonMm: rect(12000, 4000, 12000, 12000), pushMode: 'push-negative' }),
      'stationary-relation-changed', 'ford', 'stream')
  })
})

describe('复杂地形和跨层依赖', () => {
  it('仅检查 RLE 高程项，任一非零高程和浮岛均拒绝', () => {
    const doc = blank()
    doc.floors[0].heightfield = { originMm: p(0, 0), cellSizeMm: 1000, rows: 2, cols: 2, rleMm: [3, 0, 1, -1] }
    refuses(doc, request(), 'unsupported-terrain', floorId)
    delete doc.floors[0].heightfield
    doc.floors[0].terrainDomain = 'patches'
    refuses(doc, request(), 'unsupported-terrain', floorId)
  })

  it('识别端点均在范围外的崖线，允许无关崖壁', () => {
    const doc = blank()
    doc.escarpments = [{ id: 'cliff', floorId, visibility: 'public', guideMm: [p(1000, 3000), p(23000, 3000)],
      highSide: 'left', stations: [{ distanceMm: 0, topElevationMm: 2000, bottomElevationMm: 0 }] }]
    refuses(doc, request({ scopePolygonMm: rect(12000, 0, 9000, 16000), cutCurveMm: [straight[0], p(21000, 8000)] }),
      'unsupported-terrain', 'cliff')
    doc.escarpments[0].guideMm[1] = p(6000, 3000)
    expect(success(doc, request()).doc.escarpments).toEqual(doc.escarpments)
  })

  it('拒绝洞腔和中心在作用域外但与条带相交的穹顶', () => {
    const doc = blank()
    doc.excavations = [{ id: 'cave', floorId, terrainFloorId: floorId, visibility: 'gm', polygonMm: rect(14000, 2000, 4000, 4000),
      bottomElevationMm: -5000, clearHeightMm: 3000 }]
    refuses(doc, request(), 'unsupported-spatial', 'cave')
    delete doc.excavations
    doc.enclosures = [{ id: 'dome', floorId, visibility: 'public', centerMm: p(10000, 4000), baseElevationMm: 0,
      shape: { kind: 'dome', radiusMm: 3000, heightMm: 4000 }, frame: 'minimal', rotationDeg: 0, sealMedium: true }]
    refuses(doc, request(), 'unsupported-spatial', 'dome')
  })

  it('上下楼层均检查楼梯连接', () => {
    const doc = blank()
    doc.floors.push({ ...doc.floors[0], id: 'first', index: 1, elevationMm: 3000 })
    const lower = addRoomWithSharedWalls(doc, { floorId, polygonMm: rect(13000, 2000, 5000, 5000) })
    const upper = addRoomWithSharedWalls(lower.doc, { floorId: 'first', polygonMm: rect(13000, 2000, 5000, 5000) })
    upper.doc.paths.push({ ...road('flight', [p(14000, 3000), p(17000, 6000)]), kind: 'stairs',
      fromElevationMm: 0, toElevationMm: 3000, stairConnection: { fromRoomId: lower.roomId, toRoomId: upper.roomId } })
    for (const level of [floorId, 'first']) refuses(upper.doc, request({ floorId: level }), 'unsupported-spatial', 'flight')
  })
})
