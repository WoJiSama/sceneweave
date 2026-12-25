import { describe, expect, it } from 'vitest'
import { createBlankWorld, WorldStore, type DistrictPlanner, type PointMm, type PropV2, type WorldDocumentV2 } from '@sceneweave/core'
import { planDistrict, planDistrictWithStats, planPlantsFullReference } from './district.js'
import { propFootprint } from './prop-fill-clearance.js'
import { streetFootprintsOverlap } from './street-obstacles.js'

const floorId = 'ground'
const treeId = 'seam-tree'
const slot = 'tree:3:3'
const p = (x: number, y: number): PointMm => ({ x, y })
const rect = (x: number, y: number, width: number, height: number) =>
  [p(x, y), p(x + width, y), p(x + width, y + height), p(x, y + height)]

function tree(positionMm: PointMm): PropV2 {
  return {
    id: treeId, floorId, category: 'pine-tree', volumeKind: 'tree', layer: 'canopy', visibility: 'public',
    isDecoration: true, publicBackdrop: true, name: '缝边松', positionMm, elevationMm: 0, rotationDeg: 34, scale: 1.08,
    sizeMm: { width: 2100, depth: 1300, height: 3700 },
  }
}

function split(width = 40000, height = 30000, districtPlanner: DistrictPlanner = planDistrict, density = 0) {
  const midpoint = width / 2
  const doc = createBlankWorld({ widthMm: width, heightMm: height })
  const areaId = doc.terrainAreas[0].id
  const prop = tree(p(midpoint - 250, height / 2))
  doc.props = [prop]
  doc.districts = [{ areaId, floorId, kind: 'forest', density, side: 'both', seed: 71,
    anchorMm: p(0, 0), members: [{ kind: 'prop', slot, entityId: prop.id }] }]
  const store = new WorldStore(doc, { districtPlanner })
  const cut = [p(midpoint, -1000), p(midpoint, height + 1000)]
  const before = store.getSnapshot()
  const proposal = store.previewSplitDistrict(areaId, cut)
  if (!proposal.ok) throw new Error(proposal.reason)
  expect(store.getSnapshot()).toBe(before)
  expect(store.splitDistrict(areaId, cut)).toBe(true)
  const after = store.getSnapshot()
  expect(after).toStrictEqual(proposal.doc)
  expect(after.props).toStrictEqual(before.props)
  const owner = after.districts!.find(d => d.members.some(m => m.entityId === prop.id))!
  const neighbor = after.districts!.find(d => d !== owner)!
  const held = owner.members[0]
  expect(held).toMatchObject({ slot, entityId: prop.id, seamHeld: true, seamEdgeMm: expect.any(Array) })
  expect(held.pinned).toBeUndefined()
  const area = after.terrainAreas.find(a => a.id === owner.areaId)!
  return { store, before, after, owner, neighbor, prop, held, area, midpoint }
}

function member(doc: WorldDocumentV2, areaId: string) {
  return doc.districts!.find(d => d.areaId === areaId)!.members.find(m => m.slot === slot)
}

function shape(prop: PropV2) {
  return propFootprint(prop.positionMm, prop.sizeMm.width * (prop.scale ?? 1), prop.sizeMm.depth * (prop.scale ?? 1), prop.rotationDeg)
}

describe('切缝持有植被生命周期', () => {
  it('远端改界、切缝共线细分、邻区停止自动填充均保留原对象和槽位', () => {
    const { store, owner, neighbor, area, midpoint, prop, held } = split()
    const check = () => {
      expect(store.getSnapshot().props.find(row => row.id === prop.id)).toStrictEqual(prop)
      expect(member(store.getSnapshot(), owner.areaId)).toStrictEqual(held)
    }
    const remote = area.polygonMm.map(point => point.x === 0 ? p(-1100, point.y) : point)
    expect(store.updateTerrainArea(owner.areaId, { polygonMm: remote })).toBe(true)
    check()
    const subdivided = remote.flatMap((point, i) => point.x === midpoint && remote[(i + 1) % remote.length].x === midpoint
      ? [point, p(midpoint, 7000)] : [point])
    expect(subdivided).toHaveLength(remote.length + 1)
    expect(store.updateTerrainArea(owner.areaId, { polygonMm: subdivided })).toBe(true)
    check()
    expect(store.freezeDistrict(neighbor.areaId)).toBe(true)
    const reshaped = subdivided.map(point => point.x === -1100 ? p(-1400, point.y) : point)
    expect(store.updateTerrainArea(owner.areaId, { polygonMm: reshaped })).toBe(true)
    check()
  })

  it.each(['owner-bend', 'neighbor-move', 'public-obstacle', 'seed', 'density', 'recipe'] as const)(
    '%s 触发释放重判并可一步撤销', operation => {
      const { store, owner, neighbor, area, midpoint, prop, held, after } = split()
      if (operation === 'owner-bend') {
        const bent = area.polygonMm.flatMap((point, i, ring) => point.x === midpoint && ring[(i + 1) % ring.length].x === midpoint
          ? [point, p(midpoint - 2500, 15000)] : [point])
        expect(store.updateTerrainArea(owner.areaId, { polygonMm: bent })).toBe(true)
      } else if (operation === 'neighbor-move') {
        expect(store.moveTerrainArea(neighbor.areaId, p(1400, 0))).toBe(true)
      } else if (operation === 'public-obstacle') {
        expect(store.addProp({ ...prop, id: 'public-crate', category: 'crate', name: '木箱', layer: 'object',
          volumeKind: undefined, isDecoration: false, publicBackdrop: undefined })).toBeTruthy()
      } else {
        const patch = operation === 'seed' ? { seed: 801 }
          : operation === 'density' ? { density: 65 } : { kind: 'meadow' as const }
        expect(store.updateDistrict({ ...owner, ...patch })).toBe(true)
      }
      expect(member(store.getSnapshot(), owner.areaId)?.seamHeld).toBeUndefined()
      expect(store.getSnapshot().props.find(row => row.id === prop.id)).not.toStrictEqual(prop)
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toStrictEqual(after)
      expect(member(store.getSnapshot(), owner.areaId)).toStrictEqual(held)
    },
  )

  it('手工改动物件转为钉住，删除留下可撤销的清除槽位', () => {
    const { store, owner, prop, held, after } = split()
    expect(store.updateProp(prop.id, { rotationDeg: 85 })).toBe(true)
    expect(member(store.getSnapshot(), owner.areaId)).toStrictEqual({ slot, entityId: treeId, kind: 'prop', pinned: true })
    expect(store.undo()).toBe(true)
    expect(member(store.getSnapshot(), owner.areaId)).toEqual(held)
    expect(store.deleteProp(prop.id)).toBe(true)
    expect(member(store.getSnapshot(), owner.areaId)).toStrictEqual({
      slot, kind: 'prop', clearedId: treeId, clearedAnchorMm: prop.positionMm,
    })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toStrictEqual(after)
  })

  it('私密障碍不触发公开背景植被的切缝释放', () => {
    const { store, owner, prop, held } = split()
    expect(store.addProp({ ...prop, id: 'private-crate', category: 'crate', name: '私密木箱', layer: 'object',
      visibility: 'gm', volumeKind: undefined, isDecoration: false, publicBackdrop: undefined })).toBeTruthy()
    expect(member(store.getSnapshot(), owner.areaId)).toStrictEqual(held)
    expect(store.getSnapshot().props.find(row => row.id === prop.id)).toStrictEqual(prop)
  })

  it('橡皮擦清除切缝槽位，恢复时可重新竞争并能撤销', () => {
    const { store, owner, prop, after } = split()
    expect(store.applyDistrictBrush(owner.areaId, prop.positionMm, 300, 'erase')).toBe(true)
    const erased = store.getSnapshot()
    expect(member(erased, owner.areaId)).toStrictEqual({
      slot, kind: 'prop', clearedId: prop.id, clearedAnchorMm: prop.positionMm,
    })
    expect(erased.props.find(row => row.id === prop.id)).toBeUndefined()
    expect(store.applyDistrictBrush(owner.areaId, prop.positionMm, 300, 'restore')).toBe(true)
    expect(member(store.getSnapshot(), owner.areaId)).toBeUndefined()
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toStrictEqual(erased)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toStrictEqual(after)
  })

  it('同源合并去掉已落入内部的切缝标记，保留对象并可一步撤销', () => {
    const { store, owner, neighbor, prop, after } = split()
    const preview = store.previewMergeDistricts(owner.areaId, neighbor.areaId)
    expect(preview.ok).toBe(true)
    expect(store.mergeDistricts(owner.areaId, neighbor.areaId)).toBe(true)
    const merged = store.getSnapshot()
    expect(merged.districts).toHaveLength(1)
    expect(merged.props).toStrictEqual([prop])
    expect(member(merged, owner.areaId)).toStrictEqual({ slot, kind: 'prop', entityId: prop.id })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toStrictEqual(after)
  })
})

describe('跨区植被竞争和增量规划', () => {
  it('相邻区使用旋转、缩放后的真实足迹，并在 550mm 处分开竞争', () => {
    const { after, owner, neighbor, midpoint, prop } = split(100000, 90000)
    const rules = { ...neighbor, density: 100 }
    const reserved = new Set<string>()
    const without = { ...after, props: [], districts: after.districts!.map(d => d === owner ? { ...d, members: [] } : d) }
    const target = planPlantsFullReference(without, rules, reserved).props
      .filter(row => shape(row).bounds.minX > midpoint + 550)
      .sort((a, b) => shape(a).bounds.minX - shape(b).bounds.minX)[0]
    expect(target).toBeDefined()
    const footprints = shape(target)
    const competitor = tree(p(midpoint - 400, target.positionMm.y))
    const place = (x: number) => ({ ...competitor, positionMm: p(x, target.positionMm.y) })
    let west = midpoint - 9000, east = midpoint + 9000
    while (east - west > 1) {
      const middle = Math.floor((west + east) / 2)
      if (streetFootprintsOverlap(footprints, shape(place(middle)), 550)) east = middle
      else west = middle
    }
    const close = place(east), far = place(west)
    expect(close.positionMm.x).toBeLessThan(midpoint)
    expect(shape(close).bounds.maxX).toBeGreaterThan(midpoint)
    expect(streetFootprintsOverlap(footprints, shape(close), 120)).toBe(false)
    expect(streetFootprintsOverlap(footprints, shape(close), 550)).toBe(true)
    expect(streetFootprintsOverlap(footprints, shape(far), 550)).toBe(false)
    const hasTarget = (distance: PropV2) => {
      const doc = { ...after, props: [{ ...prop, ...distance }] }
      const result = planDistrict(doc, rules, reserved)
      expect(result).toStrictEqual(planPlantsFullReference(doc, rules, reserved))
      return result.props.some(row => row.category === target.category && row.positionMm.x === target.positionMm.x
        && row.positionMm.y === target.positionMm.y && row.modelSeed === target.modelSeed)
    }
    expect(hasTarget(far)).toBe(true)
    expect(hasTarget(close)).toBe(false)
  })

  it('200m × 200m 区块局部改界与增加障碍都低于 20% 候选预算并等价全量', () => {
    const calls: { result: ReturnType<typeof planDistrictWithStats>; reference: WorldDocumentV2 }[] = []
    const planner: DistrictPlanner = (before, edit, reserved) => {
      const result = planDistrictWithStats(before, edit, reserved)
      calls.push({ result, reference: planPlantsFullReference(before, edit, reserved) })
      return result.doc
    }
    const { store, owner, area, prop, held } = split(400000, 200000, planner, 60)
    expect(store.updateDistrict(owner)).toBe(true)
    expect(calls).toHaveLength(1)
    const initial = calls.shift()!
    expect(initial.result.doc).toStrictEqual(initial.reference)
    expect(member(store.getSnapshot(), owner.areaId)).toStrictEqual(held)
    const local = area.polygonMm.flatMap((point, i, ring) => {
      const next = ring[(i + 1) % ring.length]
      if (point.x || next.x) return [point]
      const notch = [p(0, 68000), p(1800, 70000), p(0, 72000)]
      return [point, ...(point.y > next.y ? notch.reverse() : notch)]
    })
    expect(store.updateTerrainArea(owner.areaId, { polygonMm: local })).toBe(true)
    expect(store.addRoom({ floorId, polygonMm: rect(80000, 110000, 4600, 6200) })).toBeTruthy()
    expect(calls).toHaveLength(2)
    for (const { result: { stats, doc }, reference } of calls) {
      expect(doc).toStrictEqual(reference)
      expect(stats.mode).toBe('incremental')
      expect(stats.evaluatedCells).toBeGreaterThan(0)
      expect(stats.evaluatedCells / stats.totalCells).toBeLessThan(.2)
    }
    expect(member(store.getSnapshot(), owner.areaId)).toStrictEqual(held)
    expect(store.getSnapshot().props.find(row => row.id === prop.id)).toStrictEqual(prop)
  })
})

describe('画笔与局部重填', () => {
  it('恢复只重访清除槽位及其竞争邻域，跨重开也不改变其他实体', () => {
    const doc = createBlankWorld({ widthMm: 200000, heightMm: 200000 })
    const ground = doc.terrainAreas[0]
    const base = planDistrict(doc, { areaId: ground.id, kind: 'forest', side: 'both', density: 70, seed: 177 })
    const first = new WorldStore(base, { districtPlanner: planDistrict })
    const plant = base.props.find(row => row.positionMm.x > 80000 && row.positionMm.y > 80000)!
    const center = plant.positionMm
    expect(first.applyDistrictBrush(ground.id, center, 50, 'erase')).toBe(true)
    const result: ReturnType<typeof planDistrictWithStats>[] = []
    const store = new WorldStore(first.getSnapshot(), {
      districtPlanner(before, edit, reserved) {
        const planned = planDistrictWithStats(before, edit, reserved)
        expect(planned.doc).toStrictEqual(planPlantsFullReference(before, edit, reserved))
        result.push(planned)
        return planned.doc
      },
    })
    const erased = store.getSnapshot()
    expect(store.applyDistrictBrush(ground.id, center, 50, 'restore')).toBe(true)
    expect(result).toHaveLength(1)
    const stats = result[0].stats
    expect(stats.mode).toBe('incremental')
    expect(stats.evaluatedCells).toBeLessThan(stats.totalCells * .2)
    const restored = store.getSnapshot()
    expect(restored.props.slice(0, -1)).toEqual(erased.props)
    expect(restored.props.at(-1)).toEqual({ ...plant, id: expect.any(String) })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(erased)
  })

  it('实体林即使全部擦除、重开并分割，恢复也保持实体阻挡规则', () => {
    const doc = createBlankWorld({ widthMm: 80000, heightMm: 50000 })
    const areaId = doc.terrainAreas[0].id
    const forest = planDistrict(doc, { areaId, kind: 'forest', side: 'both', density: 95, seed: 1, forestRole: 'solid' })
    delete forest.districts![0].forestRole // A legacy save only has the original solid trees.
    const store = new WorldStore(forest, { districtPlanner: planDistrict })
    expect(store.applyDistrictBrush(areaId, p(40000, 25000), 100000, 'erase')).toBe(true)
    expect(store.getSnapshot().props).toHaveLength(0)
    const reopened = new WorldStore(store.getSnapshot(), { districtPlanner: planDistrict })
    expect(reopened.splitDistrict(areaId, [p(40000, -1000), p(40000, 52000)])).toBe(true)
    for (const d of reopened.getSnapshot().districts!) {
      expect(d.forestRole).toBe('solid')
      expect(reopened.applyDistrictBrush(d.areaId, p(40000, 25000), 100000, 'restore')).toBe(true)
    }
    const trees = reopened.getSnapshot().props.filter(p => p.layer === 'canopy')
    expect(trees.length).toBeGreaterThan(1)
    expect(trees.every(p => !p.publicBackdrop && !p.isDecoration)).toBe(true)
  })

  it('异源划转的重填只更改转入区域，并保护手动摆件', () => {
    const doc = createBlankWorld({ widthMm: 80000, heightMm: 50000 })
    const [ground] = doc.terrainAreas
    doc.terrainAreas = [{ ...ground, polygonMm: rect(0, 0, 40000, 50000) },
      { ...ground, id: 'east', polygonMm: rect(40000, 0, 40000, 50000) }]
    const fields = planDistrict(doc, { areaId: ground.id, kind: 'forest', side: 'both', density: 95, seed: 1 })
    const village = planDistrict(fields, { areaId: 'east', kind: 'meadow', side: 'both', density: 75, seed: 2 })
    const store = new WorldStore(village, { districtPlanner: planDistrict })
    const lasso = rect(18000, -1000, 24000, 53000)
    const manual = fields.props.find(p => p.positionMm.x > 22000 && p.positionMm.x < 37000)!
    expect(store.updateProp(manual.id, { rotationDeg: (manual.rotationDeg + 90) % 360 })).toBe(true)
    const original = store.getSnapshot()
    const preview = store.previewTransferDistrictRegion(ground.id, 'east', lasso, { mode: 'replan' })
    if (!preview.ok) throw new Error(preview.reason)
    expect(preview.removedIds.length).toBeGreaterThan(0)
    expect(preview.addedIds.length).toBeGreaterThan(0)
    const after = new Map(preview.doc.props.map(p => [p.id, p]))
    expect(preview.doc.districts![1].members.find(m => m.entityId === manual.id)?.pinned).toBe(true)
    expect(after.get(manual.id)).toEqual(original.props.find(p => p.id === manual.id))
    for (const prop of original.props) if (prop.positionMm.x < 18000 || prop.positionMm.x > 40000) {
      expect(after.get(prop.id)).toEqual(prop)
    }
    for (const id of preview.addedIds) {
      expect(after.get(id)!.positionMm.x).toBeGreaterThanOrEqual(18000)
      expect(after.get(id)!.positionMm.x).toBeLessThanOrEqual(40000)
    }
    expect(store.transferDistrictRegion(ground.id, 'east', lasso, { mode: 'replan' })).toBe(true)
    expect(store.getSnapshot()).toEqual(preview.doc)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(original)
  })
})
