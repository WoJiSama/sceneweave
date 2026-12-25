import { describe, expect, it, vi } from 'vitest'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint } from './validate.js'
import type { DistrictV2, PointMm, PropV2 } from './world.js'
import type { ElasticInsertRequest } from './elastic-insert.js'

const p = (x: number, y: number) => ({ x, y })
const rect = (x: number, y: number, w: number, h: number) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)]
const cut = [p(12000, -1000), p(12000, 4000), p(13000, 8000), p(12000, 12000), p(12000, 17000)]
const floorId = 'ground'
function forest() {
  const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
  const areaId = doc.terrainAreas[0].id
  const plant = (id: string, positionMm: PointMm): PropV2 => ({ id, floorId, positionMm, layer: 'canopy', name: '松树',
    category: 'pine-tree', rotationDeg: 12, elevationMm: 0, sizeMm: { width: 1600, depth: 1500, height: 4100 }, visibility: 'public' })
  doc.props = [plant('left', p(11000, 7500)), plant('seam', p(12000, 2300)), plant('right', p(19000, 9000))]
  const rules: DistrictV2 = { floorId, areaId, kind: 'forest', anchorMm: p(0, 0), side: 'both', density: 60, seed: 7,
    members: [
      { kind: 'prop', slot: 'tree:1:1', entityId: 'left' },
      { kind: 'prop', slot: 'tree:2:0', entityId: 'seam' },
      { kind: 'prop', slot: 'tree:3:1', entityId: 'right', pinned: true },
      { kind: 'prop', slot: 'plant:5:0', clearedId: 'old', clearedAnchorMm: p(17500, 1000) },
    ] }
  doc.districts = [rules]
  return { doc, areaId, rules }
}

describe('WorldStore 分区剪拼', () => {
  it('预览不写历史，切分零重算，合并移除内部切缝，保留原有清除与精修', () => {
    const { doc, areaId } = forest()
    const planner = vi.fn(() => { throw new Error('不应规划') })
    const store = new WorldStore(doc, { districtPlanner: planner })
    const before = store.getSnapshot()
    const result = store.previewSplitDistrict(areaId, cut)
    if (!result.ok) throw new Error(result.reason)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
    expect(store.splitDistrict(areaId, cut)).toBe(true)
    const split = store.getSnapshot()
    expect(split).toEqual(result.doc)
    expect(split.props).toBe(before.props)
    expect(split.districts).toHaveLength(2)
    expect(split.districts![0].members).toContainEqual(expect.objectContaining({ entityId: 'seam', seamHeld: true,
      seamEdgeMm: [p(12000, 0), p(12000, 4000)] }))
    expect(split.districts![1].members).toEqual(before.districts![0].members.slice(2))
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.mergeDistricts(areaId, result.newAreaId)).toBe(true)
    expect(store.getSnapshot().districts![0].members).toEqual(before.districts![0].members)
    expect(store.getSnapshot().props).toEqual(before.props)
    expect(planner).not.toHaveBeenCalled()
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(split)
  })

  it('套索只过户交集，反向转回不挪动物件', () => {
    const { doc, areaId } = forest()
    const store = new WorldStore(doc)
    expect(store.splitDistrict(areaId, [p(12000, -100), p(12000, 17000)])).toBe(true)
    const before = store.getSnapshot(), b = before.districts![1].areaId
    const lasso = rect(9400, 5000, 4000, 5000)
    const preview = store.previewTransferDistrictRegion(areaId, b, lasso)
    if (!preview.ok) throw new Error(preview.reason)
    expect(preview.addedIds).toEqual([])
    expect(preview.removedIds).toEqual([])
    expect(store.transferDistrictRegion(areaId, b, lasso)).toBe(true)
    expect(store.getSnapshot()).toEqual(preview.doc)
    expect(store.getSnapshot().districts![1].members.some(m => m.entityId === 'left')).toBe(true)
    expect(store.transferDistrictRegion(b, areaId, rect(9400, 5000, 2600, 5000))).toBe(true)
    expect(store.getSnapshot().props).toEqual(before.props)
    expect(store.getSnapshot().districts![0].members.some(m => m.entityId === 'left')).toBe(true)
  })

  it('区外精修不随无关套索误过户，接收方已进入内部的切缝标记自动清除', () => {
    const { doc, areaId, rules } = forest()
    rules.members[0].pinned = true
    doc.props[0].positionMm = p(6000, 1000)
    const store = new WorldStore(doc)
    expect(store.splitDistrict(areaId, [p(12000, -100), p(12000, 17000)])).toBe(true)
    const b = store.getSnapshot().districts![1].areaId
    const moved = structuredClone(store.getSnapshot())
    moved.props[0].positionMm = p(17000, 1000)
    const edit = new WorldStore(moved)
    expect(edit.transferDistrictRegion(areaId, b, rect(9600, 5000, 4000, 5000))).toBe(true)
    expect(edit.getSnapshot().districts![0].members.some(m => m.entityId === 'left')).toBe(true)
    expect(edit.transferDistrictRegion(b, areaId, rect(11000, 1000, 3000, 3000))).toBe(true)
    expect(edit.getSnapshot().districts![0].members.find(m => m.entityId === 'seam')).toEqual(rules.members[1])
  })

  it('同源区各自生成的同名槽在合并时独立保留，规则区身份可与地面 ID 不同', () => {
    const { doc, areaId, rules } = forest()
    rules.id = 'west-logic'
    const store = new WorldStore(doc)
    expect(store.splitDistrict('west-logic', cut)).toBe(true)
    const split = structuredClone(store.getSnapshot())
    split.districts![1].members[0].slot = rules.members[0].slot
    const edited = new WorldStore(split)
    expect(edited.mergeDistricts('west-logic', split.districts![1].areaId)).toBe(true)
    const merged = edited.getSnapshot().districts![0]
    expect(merged).toMatchObject({ id: 'west-logic', areaId })
    const same = merged.members.filter(m => m.slot === rules.members[0].slot)
    expect(same).toHaveLength(2)
    expect(same[1]).toMatchObject({ entityId: 'right', pinned: true, originKey: expect.any(String) })
    expect(edited.getSnapshot().props).toEqual(doc.props)
  })

  it('住宅即使暂时没有成员也不能绕过嫁接检查', () => {
    const { doc, areaId, rules } = forest()
    rules.kind = 'village'
    rules.members = []
    const store = new WorldStore(doc)
    expect(store.previewSplitDistrict(areaId, cut)).toMatchObject({ ok: false, reason: expect.stringContaining('嫁接') })
    expect(store.canUndo()).toBe(false)
  })

  it('逻辑区独立于真实地面，跨来源保留同名槽位，异源合并必须选规则', () => {
    const { doc, rules, areaId } = forest()
    const left = { ...rules, members: rules.members.slice(0, 2), domain: { kind: 'outline' as const, polygonMm: rect(0, 0, 12000, 16000) } }
    const right = { ...rules, areaId: 'other', seed: 9, domain: { kind: 'outline' as const, polygonMm: rect(12000, 0, 12000, 16000) },
      members: [{ ...rules.members[2], slot: 'tree:1:1' }, rules.members[3]] }
    const store = new WorldStore({ ...doc, districts: [left, right] }, { districtPlanner: proposed => proposed })
    const before = store.getSnapshot()
    expect(store.mergeDistricts(areaId, 'other')).toBe(false)
    expect(store.getLastError()).toMatch(/规则/)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
    expect(store.transferDistrictRegion(areaId, 'other', rect(9200, 5000, 6000, 5000))).toBe(true)
    const target = store.getSnapshot().districts![1]
    expect(target.members.filter(m => m.slot === 'tree:1:1')).toHaveLength(2)
    expect(store.getSnapshot().terrainAreas).toEqual(before.terrainAreas)
    const preview = store.previewMergeDistricts(areaId, 'other', { ruleSource: 'target' })
    if (!preview.ok) throw new Error(preview.reason)
    expect(preview.doc.districts![0].seed).toBe(9)
    expect(preview.removedIds).toContain('seam')
  })

  it('无法定位的旧清除记录、无效切口与锁定层全部失败且不污染历史', () => {
    const { doc, areaId, rules } = forest()
    delete rules.members[3].clearedAnchorMm
    const store = new WorldStore(doc)
    expect(store.splitDistrict(areaId, cut)).toBe(false)
    expect(store.getLastError()).toMatch(/清除槽位/)
    expect(store.splitDistrict(areaId, [p(10, 10), p(20, 30)])).toBe(false)
    expect(store.canUndo()).toBe(false)
    doc.layers = [{ id: 'locked', name: '锁定', order: 1, visible: true, locked: true }]
    doc.terrainAreas[0].layerId = 'locked'
    const locked = new WorldStore(doc)
    expect(locked.previewSplitDistrict(areaId, cut)).toMatchObject({ ok: false, reason: expect.stringMatching(/锁定/) })
    expect(locked.canUndo()).toBe(false)
  })

  it('同一画笔笔触只擦自动植被，单次撤销完整恢复', () => {
    const { doc, areaId } = forest()
    const store = new WorldStore(doc)
    const before = store.getSnapshot()
    const stroke = [p(11000, 7500), p(12000, 2300), p(19000, 9000)]
    const preview = store.previewDistrictBrush(areaId, stroke, 500, 'erase')
    if (!preview.ok) throw new Error(preview.reason)
    expect(preview.removedIds).toEqual(['left', 'seam'])
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
    expect(store.applyDistrictBrush(areaId, stroke, 500, 'erase')).toBe(true)
    expect(store.getSnapshot()).toEqual(preview.doc)
    expect(store.getSnapshot().props.map(prop => prop.id)).toEqual(['right'])
    expect(store.getSnapshot().districts![0].members[0]).toMatchObject({ clearedId: 'left', clearedAnchorMm: p(11000, 7500) })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })

  it('拒绝伪造的持有标记与自交轮廓', () => {
    const { doc, rules } = forest()
    rules.members[2].seamHeld = true
    rules.members[2].seamEdgeMm = [p(11000, 2000), p(12000, 10000)]
    expect(() => parseWorldBlueprint(doc)).toThrow()
    rules.members = []
    rules.domain = { kind: 'outline', polygonMm: [p(0, 0), p(4000, 4000), p(4000, 0), p(0, 4000)] }
    expect(() => parseWorldBlueprint(doc)).toThrow()
  })
})

describe('弹性插块与结构原子性', () => {
  const request: ElasticInsertRequest = { floorId, axis: 'y', scopePolygonMm: rect(12000, 0, 12000, 16000),
    cutCurveMm: [p(12000, 8000), p(24000, 8000)], insertGapMm: 4000 }
  it('插块一次提交和完整撤销，端口与面积只在预览返回', () => {
    const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    const store = new WorldStore(doc)
    const before = store.getSnapshot()
    const result = store.previewElasticInsertStrip(request)
    if (!result.ok) throw new Error(result.reason)
    expect(result.metrics).toMatchObject({ newCavityAreaMm2: 48000000n, floorAreaDeltaMm2: 96000000n })
    expect(store.elasticInsertStrip(request)).toBe(true)
    expect(store.getSnapshot()).toEqual(result.doc)
    expect(JSON.stringify(result.doc)).not.toContain('ports')
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
    expect(store.redo()).toBe(true)
  })
  it('跨边遮罩和固定落点返回冲突 ID，失败后历史为空', () => {
    const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    doc.privacyMasks = [{ id: 'redact', floorId, polygonMm: rect(11000, 5000, 2000, 2000), preservePublicRooms: false }]
    const store = new WorldStore(doc)
    const before = store.getSnapshot()
    expect(store.previewElasticInsertStrip(request)).toMatchObject({ ok: false, conflictIds: ['redact'] })
    expect(store.elasticInsertStrip(request)).toBe(false)
    expect(store.previewElasticInsertStrip({ ...request, externalLinks: [
      { id: 'gate', kind: 'point', floorId, pointMm: p(19000, 3000) },
    ] })).toMatchObject({ ok: false, conflictIds: ['gate'] })
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })
  it('空腔规划失败时保留精确的冲突实体，撤销栈和快照均不变', () => {
    const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
    const store = new WorldStore(doc, { elasticCavityFiller: () => {
      throw Object.assign(new Error('接续冲突'), { conflictIds: ['road-12', 'room-9'] })
    } })
    const before = store.getSnapshot()
    expect(store.previewElasticInsertStrip(request)).toMatchObject({
      ok: false, reason: '接续冲突', conflictIds: ['road-12', 'room-9'],
    })
    expect(store.elasticInsertStrip(request)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })

  it('带门房间作为完整依赖组移动，失败后仍可撤销上一次成功操作', () => {
    const doc = createBlankWorld({ widthMm: 32000, heightMm: 14000 })
    const ground = doc.terrainAreas[0]
    doc.terrainAreas.push({ ...ground, id: 'a', polygonMm: rect(0, 0, 10000, 10000) },
      { ...ground, id: 'b', polygonMm: rect(16000, 0, 10000, 10000) })
    const store = new WorldStore(doc)
    const room = store.addRoom({ floorId, polygonMm: rect(6500, 2000, 2500, 5000) })!
    const wall = store.getSnapshot().walls.find(w => w.roomIds.includes(room.roomId))!
    const openingId = store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 1200, widthMm: 900 })!
    const before = store.getSnapshot()
    const req = { sourceAreaId: 'a', targetAreaId: 'b', lassoMm: rect(6000, 1000, 5000, 8000), offsetMm: p(6000, 0),
      externalLinks: [{ id: 'entry', floorId, kind: 'door' as const, openingId }] }
    const preview = store.previewStructureGraft(req)
    if (!preview.ok) throw new Error(preview.reason)
    expect(store.graftStructure(req)).toBe(true)
    expect(store.getSnapshot()).toEqual(preview.doc)
    expect(store.graftStructure(req)).toBe(false)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })
})
