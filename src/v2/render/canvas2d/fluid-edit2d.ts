import {
  buildFluidFootprintMm, isFluidGuideInsideMm, MAX_BRUSH_STROKE_POINTS, MAX_FLUID_CENTERLINE_POINTS, MAX_FLUID_WIDTH_POINTS,
  measureFluidCenterlineMm, pointInPolygonMm, polylineLengthMm, projectFluidCenterlineMm, sampleFluidWidthMm, simplifyAndSmoothPolylineMm,
  type FluidBankPatchV2, type FluidCenterlineSegmentMm, type FluidSettingsV2, type Id, type PointMm, type TerrainAreaV2,
} from '@sceneweave/core'
import { fluidBankOverrideSegments, paintFluidBankOverride, type FluidProfile } from '@sceneweave/terrain'
import { worldMmToScreen, type Viewport2D } from './renderer2d.js'
import { distance, integerPoint, samePoint } from './snap2d.js'

export type FluidEditMode2D = 'draw-guide' | 'edit-guide' | 'width' | 'bank'
export type FluidDiagnostic2D = 'surface' | 'depth' | 'flow' | 'speed' | 'obstacles'

export interface FluidEditorOptions2D {
  areaId: Id
  mode?: FluidEditMode2D
  bankPatch?: FluidBankPatchV2
  bankRadiusMm?: number
  diagnostic?: FluidDiagnostic2D
  draft?: Partial<FluidSettingsV2>
}

type LineMm = { startMm: PointMm; endMm: PointMm }
type GuideHandle = { pointMm: PointMm; index: number; insert: boolean }
type WidthHandle = {
  anchorMm: PointMm; pointMm: PointMm; normal: PointMm; distanceMm: number; widthMm: number
}
export type FluidCanvasGesture = { kind: 'fluid'; pointerId: number; area: TerrainAreaV2; settings: FluidSettingsV2 } & (
  | { mode: 'draw-guide'; pointsMm: PointMm[] }
  | { mode: 'edit-guide'; handle: GuideHandle; pointMm: PointMm; startMm: PointMm }
  | { mode: 'width'; handle?: WidthHandle; pointMm: PointMm; startMm: PointMm; distanceMm: number }
  | { mode: 'bank'; pointsMm: PointMm[]; profile: FluidProfile; patch: FluidBankPatchV2; radiusMm: number }
)

export interface FluidCanvasDraft {
  patch?: Partial<FluidSettingsV2>
  polygonMm?: PointMm[]
  guideMm?: PointMm[]
  bankSegments?: LineMm[]
  invalid?: string
}

function guideHandles(pointsMm: readonly PointMm[], zoomPxPerM: number): GuideHandle[] {
  const handles = pointsMm.map((pointMm, index) => ({ pointMm, index, insert: false }))
  for (let index = 1; index < pointsMm.length; index++) {
    const a = pointsMm[index - 1], b = pointsMm[index]
    if (distance(a, b) * zoomPxPerM / 1000 >= 32 && pointsMm.length < MAX_FLUID_CENTERLINE_POINTS) {
      handles.push({ pointMm: integerPoint({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), index, insert: true })
    }
  }
  return handles
}

function pointOnGuide(spans: FluidCenterlineSegmentMm[], alongMm: number): { pointMm: PointMm; flow: PointMm } | undefined {
  const span = spans.find(segment => segment.distanceMm + segment.lengthMm >= alongMm) ?? spans.at(-1)
  if (!span) return
  const { startMm, flow } = span
  const travelled = Math.max(0, Math.min(span.lengthMm, alongMm - span.distanceMm))
  return { pointMm: { x: startMm.x + flow.x * travelled, y: startMm.y + flow.y * travelled }, flow }
}

function widthHandles(settings: FluidSettingsV2): WidthHandle[] {
  const spans = measureFluidCenterlineMm(settings.centerlineMm ?? [])
  return (settings.widthPoints ?? []).flatMap(({ distanceMm, widthMm }) => {
    const position = pointOnGuide(spans, distanceMm)
    if (!position) return []
    const { pointMm: anchorMm, flow } = position
    const normal = { x: -flow.y, y: flow.x }
    return [1, -1].map(sign => ({ anchorMm, normal, widthMm, distanceMm,
      pointMm: { x: anchorMm.x + sign * normal.x * widthMm / 2, y: anchorMm.y + sign * normal.y * widthMm / 2 },
    }))
  })
}

function closestHandle<T extends { pointMm: PointMm }>(handles: T[], atMm: PointMm, limitMm: number): T | undefined {
  let nearest: T | undefined
  for (const handle of handles) {
    const separation = distance(atMm, handle.pointMm)
    if (separation < limitMm) {
      limitMm = separation
      nearest = handle
    }
  }
  return nearest
}

export function beginFluidCanvasGesture(area: TerrainAreaV2, settings: FluidSettingsV2, options: FluidEditorOptions2D, pointMm: PointMm,
  pointerId: number, zoomPxPerM: number, profile?: FluidProfile, onError?: (message: string) => void): FluidCanvasGesture | null {
  const base = { kind: 'fluid' as const, area, settings, pointerId }
  const line = settings.centerlineMm ?? []
  const toleranceMm = 11_000 / zoomPxPerM
  switch (options.mode) {
    case 'draw-guide': {
      const inside = pointInPolygonMm(pointMm, area.polygonMm)
      const onBoundary = !inside && projectFluidCenterlineMm([...area.polygonMm, area.polygonMm[0]], pointMm)?.separationMm === 0
      if (inside || onBoundary) return { ...base, mode: options.mode, pointsMm: [pointMm] }
      onError?.('请在水域内部起笔绘制水流引导线。')
      return null
    }
    case 'edit-guide': {
      const handle = closestHandle(guideHandles(line, zoomPxPerM), pointMm, toleranceMm)
      if (handle) return { ...base, mode: options.mode, handle, startMm: pointMm, pointMm }
      const nearMidpoint = line.length >= MAX_FLUID_CENTERLINE_POINTS && line.slice(1).some((b, index) => {
        const a = line[index]
        const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        return distance(pointMm, midpoint) <= toleranceMm
      })
      onError?.(nearMidpoint ? `引导线节点已达上限（${MAX_FLUID_CENTERLINE_POINTS} 个）。` : '请点击引导线控制点或中心线进行调整。')
      return null
    }
    case 'width': {
      if (settings.footprint !== 'stroke') {
        onError?.('只有笔刷生成的水域支持沿线调整宽度。')
        return null
      }
      const handle = closestHandle(widthHandles(settings), pointMm, toleranceMm)
      const projection = handle ? undefined : projectFluidCenterlineMm(line, pointMm)
      if (!handle && (!projection || distance(projection.pointMm, pointMm) > toleranceMm)) {
        onError?.('请点击引导线控制点或中心线进行调整。')
        return null
      }
      const distanceMm = handle?.distanceMm ?? Math.round(projection!.distanceMm)
      return { ...base, mode: options.mode, handle, startMm: pointMm, pointMm, distanceMm }
    }
    case 'bank': {
      const { bankPatch: patch, bankRadiusMm: radiusMm = 300 } = options
      if (!profile || !patch) return null
      if (!paintFluidBankOverride(profile, [pointMm], patch, radiusMm)) {
        onError?.('请贴近水岸边缘起笔刷岸。')
        return null
      }
      return { ...base, mode: options.mode, pointsMm: [pointMm], profile, patch, radiusMm }
    }
    default: return null
  }
}

export function advanceFluidCanvasGesture(gesture: FluidCanvasGesture, pointMm: PointMm, final = false): void {
  if (gesture.mode === 'width' || gesture.mode === 'edit-guide') {
    gesture.pointMm = pointMm
    return
  }
  const points = gesture.pointsMm
  const separation = distance(points.at(-1)!, pointMm)
  const stepMm = gesture.mode === 'bank' ? Math.min(100, gesture.radiusMm / 3) : 45
  if (separation > 0 && (separation >= stepMm || final) && points.length <= MAX_BRUSH_STROKE_POINTS) points.push(pointMm)
}

function widthPointsAlongGuide(settings: FluidSettingsV2, pointsMm: PointMm[]): FluidSettingsV2['widthPoints'] {
  if (!settings.widthPoints?.length || !settings.centerlineMm?.length) return settings.widthPoints
  const scale = polylineLengthMm(pointsMm) / polylineLengthMm(settings.centerlineMm)
  const length = Math.round(polylineLengthMm(pointsMm))
  const stations = settings.widthPoints.map(point => ({ ...point, distanceMm: Math.min(length, Math.round(point.distanceMm * scale)) }))
  return [...new Map(stations.map(point => [point.distanceMm, point])).values()]
}

function applyFootprint(draft: FluidCanvasDraft, settings: FluidSettingsV2): FluidCanvasDraft {
  if (!draft.patch || settings.footprint !== 'stroke') return draft
  const result = buildFluidFootprintMm({ ...settings, ...draft.patch })
  if ('polygonMm' in result) return { ...draft, polygonMm: result.polygonMm }
  return { guideMm: draft.guideMm, invalid: result.reason === 'hole' ? '新轮廓形成孔洞，请缩窄或调整引导线' : '新轮廓无法生成，请调整线形或宽度' }
}

export function fluidCanvasDraft(gesture: FluidCanvasGesture, final = false): FluidCanvasDraft {
  const { settings, area } = gesture
  if (gesture.mode === 'bank') {
    if (gesture.pointsMm.length > MAX_BRUSH_STROKE_POINTS) return { invalid: '岸线笔划过长，请分段绘制' }
    const override = paintFluidBankOverride(gesture.profile, gesture.pointsMm, gesture.patch, gesture.radiusMm)
    const bankSegments = override && fluidBankOverrideSegments(gesture.profile, override)
    if (!override || !bankSegments?.length) return { invalid: '此处没有可定位的岸段，请调整起笔位置' }
    return { patch: { bankOverrides: [...(settings.bankOverrides ?? []), override] }, bankSegments }
  }
  if (gesture.mode === 'width') {
    const { pointMm, handle, distanceMm, startMm } = gesture
    const widthPoints = settings.widthPoints ?? []
    const station = widthPoints.find(point => point.distanceMm === distanceMm)
    const separation = distance(startMm, pointMm)
    if ((!handle && station) || (handle && separation < 10)) return {}
    if (!station && widthPoints.length >= MAX_FLUID_WIDTH_POINTS) return { invalid: '河道宽度控制点已满' }
    const widthMm = handle
      ? Math.max(250, Math.min(6000, Math.round(2 * Math.abs((pointMm.x - handle.anchorMm.x) * handle.normal.x
        + (pointMm.y - handle.anchorMm.y) * handle.normal.y))))
      : Math.round(sampleFluidWidthMm(settings, distanceMm))
    if (station?.widthMm === widthMm) return {}
    const next = [...widthPoints.filter(point => point.distanceMm !== distanceMm), { distanceMm, widthMm }]
      .sort((a, b) => a.distanceMm - b.distanceMm)
    return applyFootprint({ patch: { widthPoints: next } }, settings)
  }
  const previous = settings.centerlineMm ?? []
  let guideMm: PointMm[]
  if (gesture.mode === 'edit-guide') {
    const { handle, pointMm, startMm } = gesture
    const targetMm = { x: handle.pointMm.x + pointMm.x - startMm.x, y: handle.pointMm.y + pointMm.y - startMm.y }
    if (!handle.insert && samePoint(targetMm, handle.pointMm)) return {}
    if (handle.insert && previous.length >= MAX_FLUID_CENTERLINE_POINTS) {
      return { guideMm: previous, invalid: `引导线节点已达上限（${MAX_FLUID_CENTERLINE_POINTS} 个）。` }
    }
    guideMm = previous.toSpliced(handle.index, handle.insert ? 0 : 1, targetMm)
  } else {
    if (gesture.pointsMm.length < 2 || polylineLengthMm(gesture.pointsMm) < 100) {
      return final ? { guideMm: gesture.pointsMm, invalid: '水流引导线过短（至少 0.1 米），请拖长一点。' } : {}
    }
    if (gesture.pointsMm.length > MAX_BRUSH_STROKE_POINTS) return { guideMm: gesture.pointsMm, invalid: '引导线笔划过长，请重新绘制' }
    const options = { maxPoints: MAX_FLUID_CENTERLINE_POINTS, smoothIterations: 0 }
    guideMm = simplifyAndSmoothPolylineMm(gesture.pointsMm, { ...options, toleranceMm: 80 })
    if (!isFluidGuideInsideMm(guideMm, area.polygonMm)) {
      guideMm = simplifyAndSmoothPolylineMm(gesture.pointsMm, { ...options, toleranceMm: 1 })
    }
  }
  if (guideMm.some((point, index) => index > 0 && samePoint(point, guideMm[index - 1]))) return { guideMm, invalid: '相邻引导点须分开' }
  if (guideMm.length < 2 || !isFluidGuideInsideMm(guideMm, area.polygonMm)) return { guideMm, invalid: '引导线须完整落在水域内' }
  return applyFootprint({ guideMm, patch: {
    centerlineMm: guideMm,
    ...(gesture.mode === 'draw-guide' ? { reversed: undefined, mode: settings.mode === 'still' ? 'river' : settings.mode } : {}),
    widthPoints: widthPointsAlongGuide(settings, guideMm),
  } }, settings)
}

const COLORS = { ink: '#10262c', guide: '#e1f8fd', edit: '#77ecff', bank: '#ffd98d', invalid: '#ff9a86' }

function linePath(ctx: CanvasRenderingContext2D, points: readonly PointMm[], closed = false): void {
  if (!points.length) return
  ctx.moveTo(points[0].x, points[0].y)
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y)
  if (closed) ctx.closePath()
}

function drawGuide(ctx: CanvasRenderingContext2D, points: readonly PointMm[], view: Viewport2D, reversed = false, color = COLORS.guide): void {
  const line = points.map(point => worldMmToScreen(point, view))
  if (line.length < 2) return
  ctx.save()
  ctx.beginPath()
  linePath(ctx, line)
  ctx.strokeStyle = COLORS.ink
  ctx.lineWidth = 4
  ctx.stroke()
  ctx.setLineDash([7, 5])
  ctx.strokeStyle = color
  ctx.lineWidth = 1.6
  ctx.stroke()
  ctx.setLineDash([])
  const guideSpans = measureFluidCenterlineMm(line)
  const lastSpan = guideSpans.at(-1)
  const length = lastSpan ? lastSpan.distanceMm + lastSpan.lengthMm : 0
  const count = Math.min(100, Math.max(1, Math.floor(length / 65)))
  for (let i = 0; i < count; i++) {
    const arrow = pointOnGuide(guideSpans, length * (i + 0.5) / count)
    if (!arrow) continue
    drawArrow(ctx, arrow.pointMm, { x: arrow.flow.x * (reversed ? -1 : 1), y: arrow.flow.y * (reversed ? -1 : 1) }, 7, color)
  }
  ctx.restore()
}

function drawArrow(ctx: CanvasRenderingContext2D, point: PointMm, flow: PointMm, size: number, color: string): void {
  const { x, y } = point
  ctx.beginPath()
  ctx.moveTo(x + flow.x * size, y + flow.y * size)
  ctx.lineTo(x - flow.x * size * 0.7 - flow.y * size * 0.55, y - flow.y * size * 0.7 + flow.x * size * 0.55)
  ctx.lineTo(x - flow.x * size * 0.35, y - flow.y * size * 0.35)
  ctx.lineTo(x - flow.x * size * 0.7 + flow.y * size * 0.55, y - flow.y * size * 0.7 - flow.x * size * 0.55)
  ctx.closePath()
  ctx.lineWidth = 1.4
  ctx.strokeStyle = COLORS.ink
  ctx.fillStyle = color
  ctx.stroke()
  ctx.fill()
}

function drawHandle(ctx: CanvasRenderingContext2D, at: PointMm, size: number, kind: 'round' | 'diamond', fill: string): void {
  ctx.beginPath()
  if (kind === 'round') ctx.arc(at.x, at.y, size, 0, Math.PI * 2)
  else linePath(ctx, [{ x: at.x, y: at.y - size }, { x: at.x + size, y: at.y }, { x: at.x, y: at.y + size }, { x: at.x - size, y: at.y }], true)
  ctx.fillStyle = fill
  ctx.strokeStyle = COLORS.ink
  ctx.lineWidth = 1.6
  ctx.fill()
  ctx.stroke()
}

function drawLines(ctx: CanvasRenderingContext2D, lines: readonly LineMm[], view: Viewport2D, color: string, width: number): void {
  if (!lines.length) return
  ctx.beginPath()
  for (const line of lines) linePath(ctx, [worldMmToScreen(line.startMm, view), worldMmToScreen(line.endMm, view)])
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.stroke()
}

interface DiagnosticCell {
  pointMm: PointMm
  widthMm: number
  heightMm: number
  sample: ReturnType<FluidProfile['sample']>
}

const diagnostics = new WeakMap<FluidProfile, DiagnosticCell[]>()

function diagnosticCells(profile: FluidProfile): DiagnosticCell[] {
  const cached = diagnostics.get(profile)
  if (cached) return cached
  const { x, y, width, height } = profile.boundsMm
  const stepMm = Math.max(70, Math.max(width, height) / 26)
  const columns = Math.max(1, Math.ceil(width / stepMm))
  const rows = Math.max(1, Math.ceil(height / stepMm))
  const widthMm = width / columns, heightMm = height / rows
  const cells: DiagnosticCell[] = []
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const pointMm = { x: x + widthMm * (column + 0.5), y: y + heightMm * (row + 0.5) }
    const sample = profile.sample(pointMm.x, pointMm.y)
    if (sample.inside && sample.visible) cells.push({ pointMm, widthMm, heightMm, sample })
  }
  diagnostics.set(profile, cells)
  return cells
}

function drawDiagnostic(ctx: CanvasRenderingContext2D, view: Viewport2D, area: TerrainAreaV2, profile: FluidProfile,
  settings: FluidSettingsV2, channel: Exclude<FluidDiagnostic2D, 'surface'>): void {
  ctx.save()
  ctx.beginPath()
  linePath(ctx, area.polygonMm.map(point => worldMmToScreen(point, view)), true)
  ctx.clip()
  const scale = view.zoomPxPerM / 1000
  for (const { pointMm, widthMm, heightMm, sample } of diagnosticCells(profile)) {
    const at = worldMmToScreen(pointMm, view)
    const width = widthMm * scale, height = heightMm * scale
    if (channel === 'flow') {
      if (sample.speedMmPerSec > 0) drawArrow(ctx, at, sample.flow, Math.max(3, Math.min(7, width * 0.32, height * 0.32)), COLORS.edit)
      continue
    }
    const value = channel === 'depth' ? sample.depth01 : channel === 'speed' ? sample.speedMmPerSec / Math.max(1, settings.speedMmPerSec ?? 1)
      : Math.max(sample.obstacle01, sample.wake01 * 0.6)
    const ratio = Math.min(1, Math.max(0, value))
    const hue = channel === 'depth' ? 185 + 55 * ratio : channel === 'speed' ? 204 - 167 * ratio : 55 - 55 * ratio
    ctx.fillStyle = `hsl(${hue} 92% ${68 - 23 * ratio}% / ${channel === 'obstacles' ? 0.13 + 0.69 * ratio : 0.72})`
    ctx.fillRect(at.x - width / 2, at.y - height / 2, width + 0.4, height + 0.4)
  }
  ctx.restore()
}

function drawSampleLabel(ctx: CanvasRenderingContext2D, view: Viewport2D, pointMm: PointMm, profile: FluidProfile, diagnostic?: FluidDiagnostic2D): void {
  if (!diagnostic || diagnostic === 'surface' || diagnostic === 'flow') return
  const sample = profile.sample(pointMm.x, pointMm.y)
  if (!sample.inside || !sample.visible) return
  const text = diagnostic === 'depth' ? `水深 ${(sample.depthMm / 1000).toFixed(2)} 米`
    : diagnostic === 'speed' ? `流速 ${(sample.speedMmPerSec / 1000).toFixed(2)} 米/秒`
      : `阻挡 ${Math.round(sample.obstacle01 * 100)}% · 尾流 ${Math.round(sample.wake01 * 100)}%`
  const point = worldMmToScreen(pointMm, view)
  ctx.font = '12px system-ui, sans-serif'
  const width = ctx.measureText(text).width + 14
  const x = Math.max(4, Math.min(point.x + 12, view.widthPx - width - 4))
  const y = Math.max(4, point.y - 29)
  ctx.fillStyle = COLORS.ink
  ctx.fillRect(x, y, width, 22)
  ctx.fillStyle = COLORS.guide
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + 7, y + 11)
}

export function drawFluidEditorOverlay2D(ctx: CanvasRenderingContext2D, view: Viewport2D, area: TerrainAreaV2, settings: FluidSettingsV2,
  options: FluidEditorOptions2D, profile: FluidProfile | undefined, draft: FluidCanvasDraft | undefined, cursorMm?: PointMm): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const { mode, diagnostic } = options
  if (diagnostic && diagnostic !== 'surface' && profile) drawDiagnostic(ctx, view, area, profile, settings, diagnostic)
  if (draft?.polygonMm) {
    ctx.beginPath()
    linePath(ctx, draft.polygonMm.map(point => worldMmToScreen(point, view)), true)
    ctx.fillStyle = 'rgb(117 230 251 / 15%)'
    ctx.fill()
    ctx.strokeStyle = COLORS.edit
    ctx.lineWidth = 1.5
    ctx.setLineDash([4, 4])
    ctx.stroke()
    ctx.setLineDash([])
  }
  const guideMm = draft?.guideMm ?? settings.centerlineMm ?? []
  if (draft?.guideMm || settings.mode !== 'still' || mode === 'width' || mode === 'edit-guide') {
    drawGuide(ctx, guideMm, view, draft?.patch && Object.hasOwn(draft.patch, 'reversed') ? draft.patch.reversed : settings.reversed,
      draft?.invalid ? COLORS.invalid : COLORS.guide)
  }
  if (mode === 'edit-guide') {
    for (const handle of guideHandles(guideMm, view.zoomPxPerM)) {
      drawHandle(ctx, worldMmToScreen(handle.pointMm, view), handle.insert ? 3.5 : 5, 'round', handle.insert ? COLORS.ink : COLORS.edit)
    }
  }
  if (mode === 'width') {
    const handles = widthHandles(draft?.patch ? { ...settings, ...draft.patch } : settings)
    drawLines(ctx, handles.map(handle => ({ startMm: handle.anchorMm, endMm: handle.pointMm })), view, COLORS.edit, 1)
    for (const handle of handles) drawHandle(ctx, worldMmToScreen(handle.pointMm, view), 5, 'diamond', COLORS.edit)
  }
  if (mode === 'bank' && profile) {
    drawLines(ctx, profile.boundaries, view, 'rgb(190 237 244 / 75%)', 2)
    drawLines(ctx, profile.boundaries.filter(boundary => boundary.overrideIndices?.length), view, COLORS.bank, 3)
    const hover = cursorMm && options.bankPatch && !draft
      ? paintFluidBankOverride(profile, [cursorMm], options.bankPatch, options.bankRadiusMm) : undefined
    const segments = draft?.bankSegments ?? (hover && fluidBankOverrideSegments(profile, hover)) ?? []
    drawLines(ctx, segments, view, COLORS.ink, 8)
    drawLines(ctx, segments, view, COLORS.edit, 5)
  }
  if (cursorMm && profile) drawSampleLabel(ctx, view, cursorMm, profile, diagnostic)
  ctx.restore()
}

export function drawFluidStrokeGuide2D(ctx: CanvasRenderingContext2D, view: Viewport2D, pointsMm: readonly PointMm[]): void {
  drawGuide(ctx, pointsMm, view)
}
