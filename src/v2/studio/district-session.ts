import {
  districtGround, pointInPolygonMm, simplifyAndSmoothPolygonMm, simplifyAndSmoothPolylineMm,
  sharedGraftSeams, simplifyPolylineMm, validateMonotonicCutMm, validateStripScopeMm,
  type ElasticCavityFillOptions, type ElasticInsertRequest, type ElasticPushMode, type FloorV2,
  type PointMm, type TerrainAreaV2, type WorldDocumentV2, type WorldStore,
} from '@sceneweave/core'
import type { DistrictEditOverlay } from '@sceneweave/render-canvas2d'

export type DistrictMode = DistrictEditOverlay['mode']

export interface DistrictDraft {
  mode: DistrictMode
  areaId?: string
  targetId?: string
  scope: 'floor' | 'strip'
  scopeMm: PointMm[]
  curveMm: PointMm[]
  axis: 'x' | 'y'
  shape: 'line' | 'smooth' | 'freehand'
  gapMm: number
  pushMode: ElasticPushMode
  fill: NonNullable<ElasticCavityFillOptions['kind']>
  seed: number
  density: number
  radiusMm: number
  ruleSource?: 'source' | 'target'
  transferMode: 'preserve' | 'replan'
  offsetMm: PointMm
  centerMm?: PointMm
  gesture?: 'scope' | 'curve' | 'target' | 'brush'
  pointsMm?: PointMm[]
}

type ExternalLinks = ElasticInsertRequest['externalLinks']
type Preview = { overlay: DistrictEditOverlay; doc?: WorldDocumentV2; added: number; removed: number }
const transverse = (axis: DistrictDraft['axis']) => axis === 'x' ? 'y' : 'x'
const extent = (b: FloorV2['boundsMm'], axis: DistrictDraft['axis']) => axis === 'x' ? b.width : b.height
const point = (x: number, y: number) => ({ x, y })
const equal = (a?: PointMm, b?: PointMm) => a && b && a.x === b.x && a.y === b.y
const isPaired = (mode: DistrictMode) => mode === 'merge' || mode === 'transfer' || mode === 'graft'
const isBrush = (mode: DistrictMode) => mode === 'erase' || mode === 'restore'

export function districtCanConfirm(draft: DistrictDraft | undefined, hasPreview: boolean): boolean {
  return !!draft && !isBrush(draft.mode) && !draft.gesture && hasPreview
}

export function districtFooterHints(draft: DistrictDraft, hasPreview: boolean) {
  const canConfirm = districtCanConfirm(draft, hasPreview)
  const step = {
    split: canConfirm ? '切分 · 检查两侧边界' : '切分 · 拖线穿过分区',
    merge: canConfirm ? '合并 · 检查共享接缝' : '合并 · 点选相邻分区',
    transfer: canConfirm ? '划转 · 检查转入范围' : draft.targetId ? '划转 · 圈出要划转的边缘' : '划转 · 点选相邻分区',
    erase: '擦除画笔 · 拖动擦除，松手生效',
    restore: '恢复画笔 · 拖动恢复，松手生效',
    graft: canConfirm ? '结构嫁接 · 检查落点与偏移' : draft.targetId ? '结构嫁接 · 圈出要搬迁的结构' : '结构嫁接 · 点选接收区',
    insert: canConfirm ? '弹性插块 · 调距预览并选择填充'
      : draft.curveMm.length && !draft.gesture ? '弹性插块 · 调整条带或重画切口'
      : draft.scopeMm.length ? '弹性插块 · 画单调切口至对边' : '弹性插块 · 拖动框选条带',
  }[draft.mode]
  const brush = isBrush(draft.mode)
  const confirmLabel = draft.mode === 'insert' ? '确认插入' : '确认'
  return {
    hint: step + (canConfirm ? ' · Enter 确认' : '') + (brush ? ' · Esc 结束' : ' · Esc 取消'),
    touchHint: step + (canConfirm ? ` · 点「${confirmLabel}」` : '') + (brush ? ' · 点「结束画笔」' : ' · 点「取消」'),
  }
}

function rectangle(x: number, y: number, width: number, height: number): PointMm[] {
  return [point(x, y), point(x + width, y), point(x + width, y + height), point(x, y + height)]
}

function floorRing(floor: FloorV2) {
  const { x, y, width, height } = floor.boundsMm
  return rectangle(x, y, width, height)
}

export function beginDistrictDraft(mode: DistrictMode, floor: FloorV2, areaId?: string): DistrictDraft {
  return {
    mode, areaId, scope: 'floor', scopeMm: mode === 'insert' ? floorRing(floor) : [], curveMm: [],
    axis: 'y', shape: 'line', gapMm: 4000, pushMode: 'symmetric', fill: 'auto',
    seed: 1, density: 45, radiusMm: 1000, transferMode: 'preserve', offsetMm: point(0, 0),
  }
}

export function patchDistrictDraft(draft: DistrictDraft, patch: Partial<DistrictDraft>, floor: FloorV2): DistrictDraft {
  if (patch.mode && patch.mode !== draft.mode) {
    const fresh = beginDistrictDraft(patch.mode, floor, draft.areaId)
    if (isBrush(draft.mode) && isBrush(patch.mode)) fresh.radiusMm = draft.radiusMm
    return patchDistrictDraft(fresh, patch, floor)
  }
  const sameScope = patch.scope === draft.scope
  const sameAxis = patch.axis === draft.axis
  const next = { ...draft, ...patch }
  if (sameScope && patch.scopeMm?.length === 0) next.scopeMm = draft.scopeMm
  if ((sameScope || sameAxis) && patch.curveMm?.length === 0) next.curveMm = draft.curveMm

  const scopeChanged = draft.mode === 'insert' && (draft.scope !== next.scope || draft.axis !== next.axis)
  if (scopeChanged || (next.mode === 'insert' && next.scope === 'floor' && !next.scopeMm.length)) {
    next.scopeMm = next.scope === 'floor' ? floorRing(floor) : []
  }
  if (draft.areaId !== next.areaId && !('targetId' in patch)) next.targetId = undefined
  if (scopeChanged || next.scopeMm !== draft.scopeMm || draft.targetId !== next.targetId
    || draft.areaId !== next.areaId || draft.shape !== next.shape) {
    next.curveMm = []
    next.pointsMm = undefined
    next.gesture = undefined
    next.centerMm = undefined
  }
  return next
}

function region(doc: WorldDocumentV2, id?: string): TerrainAreaV2 | undefined {
  if (id === undefined) return
  const rule = doc.districts?.find(district => district.areaId === id || district.id === id)
  return rule ? districtGround(doc, rule) : doc.terrainAreas.find(area => area.id === id && area.kind === 'ground')
}

function targetAt(doc: WorldDocumentV2, draft: DistrictDraft, floor: FloorV2, position: PointMm) {
  const sourceId = region(doc, draft.areaId)?.id
  const districts = (doc.districts ?? []).filter(district => district.floorId === floor.id)
    .flatMap(district => districtGround(doc, district) ?? [])
  const grounds = draft.mode === 'graft' ? doc.terrainAreas.filter(area => area.kind === 'ground' && area.floorId === floor.id
    && area.priority > 0 && !districts.some(district => district.id === area.id)) : []
  return [...districts, ...grounds].reverse().find(area => area.id !== sourceId && pointInPolygonMm(position, area.polygonMm))?.id
}

function stripRing(start: PointMm, end: PointMm, floor: FloorV2, axis: DistrictDraft['axis']) {
  const b = floor.boundsMm, u = transverse(axis)
  const limit = b[u] + extent(b, u), middle = Math.round((b[u] + limit) / 2)
  const clip = (p: PointMm) => {
    const value = Math.max(b[u], Math.min(p[u], limit))
    const landmark = [b[u], middle, limit].find(at => Math.abs(at - value) <= 250)
    return landmark ?? Math.max(b[u], Math.min(limit, b[u] + Math.round((value - b[u]) / 500) * 500))
  }
  const lo = Math.min(clip(start), clip(end)), length = Math.abs(clip(start) - clip(end))
  if (length < 1) return []
  return axis === 'y' ? rectangle(lo, b.y, length, b.height) : rectangle(b.x, lo, b.width, length)
}

function cutPath(draft: DistrictDraft, points: PointMm[]) {
  if (points.length < 2 || points.every(item => equal(points[0], item))) return points
  let path = draft.shape === 'line' ? [points[0], points.at(-1)!]
    : draft.shape === 'smooth' ? simplifyAndSmoothPolylineMm(points, { toleranceMm: 70, smoothIterations: 2, maxPoints: 128 })
      : simplifyPolylineMm(points, 70)
  if (draft.mode !== 'insert' || path.length < 2) return path
  const scope = validateStripScopeMm(draft.scopeMm, draft.axis)
  if (!scope.ok) return path
  const a = draft.axis, u = transverse(a), { bounds } = scope
  const start = bounds[u], end = start + extent(bounds, u)
  const direction = points[0][u] <= points.at(-1)![u] ? 1 : -1
  if (points.some((item, index) => index > 0 && direction * (item[u] - points[index - 1][u]) < 0)) return points
  if (direction === -1) path = path.slice().reverse()
  const edgeTolerance = Math.min(1000, Math.max(1, Math.floor((end - start) / 8)))
  if (path[0][u] - start > edgeTolerance || end - path.at(-1)![u] > edgeTolerance
    || path[0][u] > end || path.at(-1)![u] < start) return path
  const middle = Math.round(bounds[a] + extent(bounds, a) / 2)
  const tolerance = Math.min(250, Math.floor(extent(bounds, a) / 16))
  return path.map((item, index) => ({
    ...item,
    [a]: Math.abs(item[a] - middle) <= tolerance ? middle : item[a],
    [u]: index === 0 ? start : index === path.length - 1 ? end : item[u],
  }))
}

function append(points: PointMm[], position: PointMm) {
  return equal(points.at(-1), position) ? points : [...points, position]
}

export function districtPointer(draft: DistrictDraft, phase: 'start' | 'move' | 'end' | 'cancel', position: PointMm,
  doc: WorldDocumentV2, floor: FloorV2): DistrictDraft {
  if (phase === 'cancel') {
    return { ...draft, gesture: undefined, pointsMm: undefined, centerMm: undefined,
      curveMm: isBrush(draft.mode) ? [] : draft.curveMm }
  }
  if (!Number.isSafeInteger(position.x) || !Number.isSafeInteger(position.y)) return draft
  if (phase === 'start') {
    const gesture = isPaired(draft.mode) && (!draft.targetId || draft.mode === 'merge') ? 'target'
      : isBrush(draft.mode) ? 'brush'
        : draft.mode === 'insert' && draft.scope === 'strip' && !draft.scopeMm.length ? 'scope' : 'curve'
    return { ...draft, gesture, pointsMm: [position], centerMm: position }
  }
  if (!draft.gesture) return isBrush(draft.mode)
    ? { ...draft, centerMm: position, curveMm: phase === 'end' ? [] : draft.curveMm }
    : draft
  const pointsMm = append(draft.pointsMm ?? [], position)
  if (phase === 'move') return { ...draft, pointsMm, centerMm: position }
  const next = { ...draft, gesture: undefined, pointsMm: undefined, centerMm: position }
  if (draft.gesture === 'target') {
    return { ...next, targetId: targetAt(doc, draft, floor, position), curveMm: [] }
  }
  if (draft.gesture === 'scope') {
    return { ...next, scopeMm: stripRing(pointsMm[0], position, floor, draft.axis), curveMm: [] }
  }
  if (draft.gesture === 'brush') return { ...next, curveMm: pointsMm }
  if (draft.mode === 'transfer' || draft.mode === 'graft') {
    const ring = simplifyAndSmoothPolygonMm(pointsMm, { toleranceMm: 50, smoothIterations: 0, maxPoints: 256 })
    return { ...next, curveMm: ring.length ? ring : pointsMm }
  }
  return { ...next, curveMm: cutPath(draft, pointsMm) }
}

function insertion(draft: DistrictDraft, floor: FloorV2, externalLinks: ExternalLinks): ElasticInsertRequest {
  return { floorId: floor.id, scopePolygonMm: draft.scopeMm, cutCurveMm: draft.curveMm,
    axis: draft.axis, insertGapMm: draft.gapMm, pushMode: draft.pushMode, externalLinks }
}

function fill(draft: DistrictDraft): ElasticCavityFillOptions {
  return { kind: draft.fill, seed: draft.seed, density: draft.density }
}

function graft(draft: DistrictDraft, sourceAreaId: string, targetAreaId: string, externalLinks: ExternalLinks) {
  return { sourceAreaId, targetAreaId, lassoMm: draft.curveMm, offsetMm: draft.offsetMm, externalLinks }
}

function idsChanged(before: WorldDocumentV2, after: WorldDocumentV2) {
  const ids = (doc: WorldDocumentV2) => new Set([
    ...doc.buildings, ...doc.rooms, ...doc.terrainAreas, ...doc.paths, ...doc.props, ...doc.lights, ...doc.privacyMasks, ...doc.notes,
  ].map(item => item.id))
  const a = ids(before), b = ids(after)
  return { added: [...b].filter(id => !a.has(id)).length, removed: [...a].filter(id => !b.has(id)).length }
}

export function previewDistrictDraft(draft: DistrictDraft, store: WorldStore, floor: FloorV2, externalLinks?: ExternalLinks): Preview {
  const before = store.getSnapshot()
  const source = region(before, draft.areaId)
  const target = region(before, draft.targetId)
  const active = draft.pointsMm ?? []
  const overlay: DistrictEditOverlay = { mode: draft.mode, axis: draft.axis,
    curveMm: draft.gesture === 'curve' ? active : draft.curveMm,
    scopeMm: draft.gesture === 'scope' && active.length ? stripRing(active[0], active.at(-1)!, floor, draft.axis) : draft.scopeMm,
    targetMm: target?.polygonMm, centerMm: draft.centerMm, radiusMm: draft.radiusMm,
  }
  const preview = { overlay, added: 0, removed: 0 }
  const accept = (doc: WorldDocumentV2): Preview => ({ overlay, doc, ...idsChanged(before, doc) })
  const invalid = ({ reason, conflictIds }: { reason: string; conflictIds?: string[] }): Preview => {
    overlay.reason = reason
    overlay.conflictIds = conflictIds
    const linkPoints = externalLinks?.filter(link => link.floorId === floor.id && conflictIds?.includes(link.id) && link.pointMm) ?? []
    if (linkPoints.length) overlay.conflictBoundsMm = linkPoints.map(({ pointMm: p }) => ({ x: p!.x - 250, y: p!.y - 250, width: 500, height: 500 }))
    return preview
  }
  if (draft.gesture) return preview
  if (draft.mode === 'insert') {
    if (!draft.curveMm.length) return preview
    const scope = validateStripScopeMm(draft.scopeMm, draft.axis)
    if (!scope.ok) return invalid(scope)
    const cut = validateMonotonicCutMm(scope.bounds, draft.axis, draft.curveMm)
    if (!cut.ok) return invalid(cut)
    const attempt = store.previewElasticInsertStrip(insertion(draft, floor, externalLinks), fill(draft))
    if (!attempt.ok) return invalid(attempt)
    overlay.cavityMm = attempt.cavityPolygonMm
    overlay.ports = attempt.ports
    overlay.metrics = attempt.metrics
    overlay.expandedBoundsMm = attempt.doc.floors.find(item => item.id === floor.id)?.boundsMm
    return accept(attempt.doc)
  }
  if (!source || source.floorId !== floor.id) return invalid({ reason: '请先选中本层分区。' })
  if (draft.mode === 'split' && draft.curveMm.length) {
    const attempt = store.previewSplitDistrict(source.id, draft.curveMm)
    if (!attempt.ok) return invalid(attempt)
    overlay.piecesMm = [attempt.pieceA, attempt.pieceB]
    overlay.intersections = attempt.intersections
    overlay.seamMm = attempt.sharedSeamMm
    return accept(attempt.doc)
  }
  if ((draft.mode === 'erase' || draft.mode === 'restore') && draft.curveMm.length) {
    const attempt = store.previewDistrictBrush(source.id, draft.curveMm, draft.radiusMm, draft.mode)
    return attempt.ok ? accept(attempt.doc) : invalid(attempt)
  }
  if (!target || target.floorId !== floor.id) return preview
  if (draft.mode === 'merge') {
    overlay.seamMm = sharedGraftSeams(source.polygonMm, target.polygonMm)[0]
    const attempt = store.previewMergeDistricts(source.id, target.id, { ruleSource: draft.ruleSource })
    if (!attempt.ok) return invalid(attempt)
    overlay.piecesMm = [attempt.polygonMm]
    return accept(attempt.doc)
  }
  if (!draft.curveMm.length) return preview
  if (draft.mode === 'transfer') {
    const attempt = store.previewTransferDistrictRegion(source.id, target.id, draft.curveMm, { mode: draft.transferMode })
    if (!attempt.ok) return invalid(attempt)
    overlay.piecesMm = [attempt.sourceMm, attempt.targetMm]
    overlay.transferredMm = attempt.transferredMm
    return accept(attempt.doc)
  }
  if (draft.mode === 'graft') {
    const attempt = store.previewStructureGraft(graft(draft, source.id, target.id, externalLinks))
    if (!attempt.ok) return invalid(attempt)
    overlay.transferredMm = attempt.transferredMm
    overlay.ports = attempt.ports
    overlay.piecesMm = [source.id, target.id].flatMap(id => {
      const area = region(attempt.doc, id)
      return area ? [area.polygonMm] : []
    })
    return accept(attempt.doc)
  }
  return preview
}

export function commitDistrictDraft(draft: DistrictDraft, store: WorldStore, floor: FloorV2, externalLinks?: ExternalLinks): boolean {
  if (draft.gesture) return false
  if (draft.mode === 'insert') return draft.curveMm.length > 1
    && store.elasticInsertStrip(insertion(draft, floor, externalLinks), fill(draft))
  const before = store.getSnapshot()
  const source = region(before, draft.areaId), target = region(before, draft.targetId)
  if (!source || source.floorId !== floor.id) return false
  if (draft.mode === 'split') return draft.curveMm.length > 1 && store.splitDistrict(source.id, draft.curveMm)
  if (draft.mode === 'erase' || draft.mode === 'restore')
    return !!draft.curveMm.length && store.applyDistrictBrush(source.id, draft.curveMm, draft.radiusMm, draft.mode)
  if (!target || target.floorId !== floor.id) return false
  if (draft.mode === 'merge') return store.mergeDistricts(source.id, target.id, { ruleSource: draft.ruleSource })
  if (draft.curveMm.length < 3) return false
  if (draft.mode === 'transfer') return store.transferDistrictRegion(source.id, target.id, draft.curveMm, { mode: draft.transferMode })
  return draft.mode === 'graft' && store.graftStructure(graft(draft, source.id, target.id, externalLinks))
}
