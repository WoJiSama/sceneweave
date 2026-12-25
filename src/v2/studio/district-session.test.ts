import { WorldStore, createBlankWorld, type DistrictV2, type PointMm, type WorldDocumentV2 } from '@sceneweave/core'
import { describe, expect, it } from 'vitest'
import {
  beginDistrictDraft, commitDistrictDraft, districtCanConfirm, districtFooterHints, districtPointer, patchDistrictDraft, previewDistrictDraft, type DistrictDraft,
} from './district-session.js'

const p = (x: number, y: number): PointMm => ({ x, y })
const rect = (x: number, y: number, w: number, h: number) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)]

function fixture() {
  const doc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
  doc.terrainAreas = []
  const district = (areaId: string, polygonMm: PointMm[]): DistrictV2 => ({
    areaId, floorId: 'ground', kind: 'meadow', side: 'both', seed: 1, density: 20,
    anchorMm: polygonMm[0], members: [], domain: { kind: 'outline', polygonMm },
  })
  doc.districts = [district('west', rect(0, 0, 12000, 16000)), district('east', rect(12000, 0, 12000, 16000))]
  return doc
}

function draw(doc: WorldDocumentV2, draft: DistrictDraft, path: PointMm[]) {
  const floor = doc.floors[0]
  let next = districtPointer(draft, 'start', path[0], doc, floor)
  for (const position of path.slice(1, -1)) next = districtPointer(next, 'move', position, doc, floor)
  return districtPointer(next, 'end', path.at(-1)!, doc, floor)
}

describe('分区模式页脚', () => {
  it.each([
    ['split', '切分'], ['merge', '合并'], ['transfer', '划转'], ['erase', '擦除'],
    ['restore', '恢复'], ['graft', '结构嫁接'], ['insert', '弹性插块'],
  ] as const)('%s 显示模式与可用操作', (mode, label) => {
    const draft = beginDistrictDraft(mode, fixture().floors[0])
    const initial = districtFooterHints(draft, false)
    const ready = districtFooterHints(draft, true)
    const brush = mode === 'erase' || mode === 'restore'
    expect(initial.hint).toContain(label)
    expect(initial.touchHint).toContain(label)
    expect(initial.hint).not.toContain('Enter')
    expect(ready.hint.includes('Enter 确认')).toBe(!brush)
    expect(ready.touchHint.includes('点「确认')).toBe(!brush)
    expect(ready.touchHint.includes('松手生效')).toBe(brush)
    expect(districtCanConfirm({ ...draft, gesture: 'curve' }, true)).toBe(false)
  })

  it('条带和划转显示当前步骤', () => {
    const floor = fixture().floors[0]
    const insert = patchDistrictDraft(beginDistrictDraft('insert', floor), { scope: 'strip' }, floor)
    expect(districtFooterHints(insert, false).hint).toContain('框选条带')
    const scoped = { ...insert, scopeMm: rect(12000, 0, 12000, 16000) }
    expect(districtFooterHints(scoped, false).hint).toContain('画单调切口')
    expect(districtFooterHints(scoped, true).hint).toMatch(/调距预览.*Enter 确认.*Esc 取消/)
    expect(districtFooterHints(scoped, true).touchHint).toContain('点「确认插入」')
    const conflict = districtFooterHints({ ...scoped, curveMm: [p(12000, 8000), p(24000, 8000)] }, false)
    expect(conflict.hint).toContain('重画切口')
    expect(conflict.hint).not.toContain('Enter')
    const transfer = beginDistrictDraft('transfer', floor, 'west')
    expect(districtFooterHints(transfer, false).hint).toContain('点选相邻分区')
    expect(districtFooterHints({ ...transfer, targetId: 'east' }, false).hint).toContain('圈出')
  })
})

describe('分区编辑草稿', () => {
  it('原样保留活动草稿，切换方向或范围时清除旧切口', () => {
    const doc = fixture(), floor = doc.floors[0]
    const started = beginDistrictDraft('insert', floor)
    const drawn = draw(doc, started, [p(100, 7950), p(23000, 8010)])
    expect(drawn.curveMm).toEqual([p(0, 8000), p(24000, 8000)])
    expect(patchDistrictDraft(drawn, { gapMm: 5000, fill: 'forest' }, floor).curveMm).toEqual(drawn.curveMm)
    expect(patchDistrictDraft(drawn, { axis: 'x' }, floor).curveMm).toEqual([])
    expect(patchDistrictDraft(drawn, { scope: 'strip' }, floor).scopeMm).toEqual([])
  })

  it('重复点击整层或当前方向保留有效范围和切口', () => {
    const doc = fixture(), floor = doc.floors[0]
    const started = beginDistrictDraft('insert', floor)
    const drawn = draw(doc, started, [p(0, 8000), p(24000, 8000)])
    expect(patchDistrictDraft(drawn, { scope: 'floor', scopeMm: [], curveMm: [] }, floor)).toEqual(drawn)
    expect(patchDistrictDraft(drawn, { axis: 'y', curveMm: [] }, floor)).toEqual(drawn)
    const strip = draw(doc, patchDistrictDraft(drawn, { scope: 'strip', scopeMm: [] }, floor), [p(12000, 0), p(24000, 0)])
    expect(patchDistrictDraft(strip, { scope: 'strip', scopeMm: [], curveMm: [] }, floor)).toEqual(strip)
    expect(patchDistrictDraft(strip, { scopeMm: [], curveMm: [] }, floor).scopeMm).toEqual([])
  })

  it('切换画笔保留半径，取消和重复释放不提交旧笔迹', () => {
    const doc = fixture(), floor = doc.floors[0]
    const erase = patchDistrictDraft(beginDistrictDraft('erase', floor, 'west'), { radiusMm: 2180 }, floor)
    const painted = draw(doc, erase, [p(1000, 1000), p(2500, 1000)])
    const restore = patchDistrictDraft(painted, { mode: 'restore' }, floor)
    expect(restore).toMatchObject({ mode: 'restore', areaId: 'west', radiusMm: 2180, curveMm: [] })
    expect(districtPointer(painted, 'cancel', p(2500, 1000), doc, floor).curveMm).toEqual([])
    expect(districtPointer(painted, 'end', p(2500, 1000), doc, floor).curveMm).toEqual([])
  })

  it('空源区或目标区不会匹配未设稳定 ID 的旧分区', () => {
    const doc = fixture(), floor = doc.floors[0], store = new WorldStore(doc)
    expect(previewDistrictDraft(beginDistrictDraft('split', floor), store, floor).overlay.reason).toMatch(/选中本层分区/)
    const merge = beginDistrictDraft('merge', floor, 'east')
    const preview = previewDistrictDraft(merge, store, floor)
    expect(preview.overlay.targetMm).toBeUndefined()
    expect(preview.overlay.reason).toBeUndefined()
    expect(commitDistrictDraft(merge, store, floor)).toBe(false)
  })

  it('框选条带自动贴满推挤轴并沿横截边吸附切口', () => {
    const doc = fixture(), floor = doc.floors[0]
    const store = new WorldStore({ ...doc, districts: [] })
    const initial = patchDistrictDraft(beginDistrictDraft('insert', floor), { scope: 'strip' }, floor)
    const strip = draw(doc, initial, [p(12100, 1000), p(23925, 14000)])
    expect(strip.scopeMm).toEqual(rect(12000, 0, 12000, 16000))
    const cut = draw(doc, strip, [p(12100, 7800), p(23800, 8050)])
    expect(cut.curveMm).toEqual([p(12000, 8000), p(24000, 8000)])
    const preview = previewDistrictDraft(cut, store, floor)
    expect(preview.overlay.cavityMm).toHaveLength(4)
    expect(preview.overlay.metrics?.newCavityAreaMm2).toBe(48_000_000n)
    expect(preview.doc).toBeDefined()
    const snapshot = store.getSnapshot()
    expect(store.canUndo()).toBe(false)
    expect(commitDistrictDraft(cut, store, floor)).toBe(true)
    expect(store.getSnapshot()).toEqual(preview.doc)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(snapshot)
  })

  it('单点保持无效，端点吸附不吞掉回钩', () => {
    const doc = fixture(), floor = doc.floors[0], store = new WorldStore({ ...doc, districts: [] })
    const initial = beginDistrictDraft('insert', floor)
    const click = draw(doc, initial, [p(12000, 8000)])
    expect(previewDistrictDraft(click, store, floor).doc).toBeUndefined()
    expect(commitDistrictDraft(click, store, floor)).toBe(false)
    const cut = draw(doc, initial, [p(100, 7900), p(50, 8000), p(23000, 8000)])
    expect(previewDistrictDraft(cut, store, floor).overlay.reason).toMatch(/单调/)
  })

  it('合并预览显示实际共享边', () => {
    const doc = fixture(), floor = doc.floors[0]
    const seam = [p(12000, 0), p(12600, 5000), p(11400, 10000), p(12000, 16000)]
    for (const district of doc.districts!) {
      district.originKey = 'same-origin'
      district.anchorMm = p(0, 0)
      district.domain = {
        kind: 'outline',
        polygonMm: district.areaId === 'west' ? [p(0, 0), ...seam, p(0, 16000)]
          : [...seam.slice().reverse(), p(24000, 0), p(24000, 16000)],
      }
    }
    const store = new WorldStore(doc)
    const selected = draw(doc, beginDistrictDraft('merge', floor, 'west'), [p(17000, 4000)])
    const preview = previewDistrictDraft(selected, store, floor)
    expect(preview.overlay.seamMm).toEqual(seam)
    expect(preview.doc).toBeDefined()
  })

  it('反向折线及固定跨图落点显示拒绝', () => {
    const doc = fixture(), floor = doc.floors[0], store = new WorldStore({ ...doc, districts: [] })
    const initial = beginDistrictDraft('insert', floor)
    const bad = patchDistrictDraft(initial, {
      shape: 'freehand',
    }, floor)
    const cut = draw(doc, bad, [p(100, 7900), p(15000, 5400), p(10500, 10000), p(23000, 8000)])
    expect(previewDistrictDraft(cut, store, floor).overlay.reason).toMatch(/单调/)
    const straight = draw(doc, initial, [p(100, 7900), p(23000, 8000)])
    const preview = previewDistrictDraft(straight, store, floor, [{ id: 'point', floorId: floor.id, kind: 'point', pointMm: p(12000, 5000) }])
    expect(preview.doc).toBeUndefined()
    expect(preview.overlay.conflictIds).toContain('point')
    expect(preview.overlay.conflictBoundsMm).toContainEqual({ x: 11750, y: 4750, width: 500, height: 500 })
  })

  it('先点击目标再圈套索，取消手势保留已有选择', () => {
    const doc = fixture(), floor = doc.floors[0], store = new WorldStore(doc)
    const initial = beginDistrictDraft('transfer', floor, 'west')
    const selected = draw(doc, initial, [p(17000, 4000)])
    expect(selected.targetId).toBe('east')
    const started = districtPointer(selected, 'start', p(9000, 4000), doc, floor)
    const canceled = districtPointer(started, 'cancel', p(9000, 4000), doc, floor)
    expect(canceled).toMatchObject({ targetId: 'east', curveMm: [] })
    const lasso = draw(doc, canceled, rect(9000, 4000, 5000, 6000))
    const preview = previewDistrictDraft(lasso, store, floor)
    expect(preview.overlay.transferredMm).toHaveLength(1)
    expect(preview.doc).toBeDefined()
  })
})
