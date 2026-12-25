import { escarpmentTrace, type BoundaryPort, type ElasticInsertMetrics, type ElasticScopeBoundsMm, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { worldMmToScreen, type PreviewOverlay2D, type Viewport2D } from './renderer2d.js'

export interface DistrictEditOverlay {
  mode: 'split' | 'merge' | 'transfer' | 'insert' | 'erase' | 'restore' | 'graft'
  curveMm?: PointMm[]
  scopeMm?: PointMm[]
  axis?: 'x' | 'y'
  piecesMm?: PointMm[][]
  intersections?: PointMm[]
  seamMm?: PointMm[]
  targetMm?: PointMm[]
  transferredMm?: PointMm[][]
  cavityMm?: PointMm[]
  ports?: BoundaryPort[]
  metrics?: ElasticInsertMetrics
  expandedBoundsMm?: ElasticScopeBoundsMm
  conflictIds?: string[]
  reason?: string
  centerMm?: PointMm
  radiusMm?: number
  conflictBoundsMm?: ElasticScopeBoundsMm[]
}

const amber = '#e7ad56'
const sea = '#70d3c0'
const coral = '#ef837c'
const spring = '#82d79d'
const dark = '#222520'
const portStyles = {
  road: { color: amber, label: '道路' },
  water: { color: '#78d0ed', label: '水域' },
  ground: { color: '#b2d481', label: '地表' },
}

function boundsOfPointsMm(points: readonly PointMm[]): ElasticScopeBoundsMm {
  let x = Infinity, y = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const point of points) {
    x = Math.min(x, point.x)
    y = Math.min(y, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  return { x, y, width: maxX - x, height: maxY - y }
}

function corners({ x, y, width, height }: ElasticScopeBoundsMm): PointMm[] {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
}

function trace(ctx: CanvasRenderingContext2D, points: readonly PointMm[], closed = false): void {
  ctx.beginPath()
  points.forEach((p, i) => i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y))
  if (closed) ctx.closePath()
}

function stroke(ctx: CanvasRenderingContext2D, color: string, width: number, dash: number[] = []): void {
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.setLineDash(dash)
  ctx.stroke()
}

function contour(ctx: CanvasRenderingContext2D, points: PointMm[], color: string, fill?: string, dash?: number[]): void {
  if (points.length < 3) return
  trace(ctx, points, true)
  if (fill) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  stroke(ctx, color, 1.4, dash)
}

function hatch(ctx: CanvasRenderingContext2D, viewport: Viewport2D, points: PointMm[], color: string, fill: string): void {
  if (points.length < 3) return
  contour(ctx, points, color, fill)
  const { x, y, width, height } = boundsOfPointsMm(points)
  const left = Math.max(0, x), top = Math.max(0, y)
  const right = Math.min(viewport.widthPx, x + width), bottom = Math.min(viewport.heightPx, y + height)
  if (right <= left || bottom <= top) return
  ctx.save()
  try {
    ctx.clip()
    ctx.beginPath()
    for (let start = left - (bottom - top); start < right; start += 8) {
      ctx.moveTo(start, bottom)
      ctx.lineTo(start + bottom - top, top)
    }
    stroke(ctx, color, 0.65)
  } finally {
    ctx.restore()
  }
}

function badge(ctx: CanvasRenderingContext2D, viewport: Viewport2D, p: PointMm, label: string, color: string): void {
  ctx.font = '500 11px system-ui, sans-serif'
  const width = ctx.measureText(label).width + 16
  const x = Math.max(2, Math.min(viewport.widthPx - width - 2, p.x - width / 2))
  const y = Math.max(2, Math.min(viewport.heightPx - 21, p.y - 10))
  ctx.beginPath()
  ctx.roundRect(x, y, width, 20, 5)
  ctx.fillStyle = '#222520ed'
  ctx.fill()
  stroke(ctx, color, 1)
  ctx.fillStyle = color
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.fillText(label, x + width / 2, y + 10)
}

function drawPort(ctx: CanvasRenderingContext2D, viewport: Viewport2D, port: BoundaryPort, p: PointMm): void {
  if (p.x < -15 || p.x > viewport.widthPx + 15 || p.y < -15 || p.y > viewport.heightPx + 15) return
  const { color, label } = portStyles[port.kind]
  const angle = Math.atan2(port.directionMm.y, port.directionMm.x)
  ctx.save()
  try {
    ctx.translate(p.x, p.y)
    ctx.rotate(angle)
    trace(ctx, [{ x: -8, y: 0 }, { x: 9, y: 0 }, { x: 4, y: -4 }, { x: 9, y: 0 }, { x: 4, y: 4 }])
    stroke(ctx, dark, 5)
    stroke(ctx, color, 2)
  } finally {
    ctx.restore()
  }
  const back = 24 + 13 * Math.abs(Math.cos(angle))
  badge(ctx, viewport, { x: p.x - Math.cos(angle) * back, y: p.y - Math.sin(angle) * back }, label, color)
}

function drawPorts(ctx: CanvasRenderingContext2D, viewport: Viewport2D, ports: BoundaryPort[]): void {
  const markers = ports.map(port => ({ port, point: worldMmToScreen(port.pointMm, viewport) }))
  const reserved = markers.filter(({ port }) => port.kind !== 'ground').map(({ point }) => point)
  const clearance = 54
  const isClear = (point: PointMm) => reserved.every(p => Math.hypot(p.x - point.x, p.y - point.y) >= clearance)
  for (const marker of markers) {
    const { port, point } = marker
    if (port.kind !== 'ground') continue
    // The ground port marks a span of shared edge. Keep road and water at their measured contact points.
    if ((port.widthMm ?? 0) * viewport.zoomPxPerM / 1000 / 2 >= clearance + 8 && !isClear(point)) {
      const length = Math.hypot(port.directionMm.x, port.directionMm.y)
      if (length > 0) for (const sign of [1, -1]) {
        const x = point.x - sign * port.directionMm.y * clearance / length
        const y = point.y + sign * port.directionMm.x * clearance / length
        if (x < 12 || x > viewport.widthPx - 12 || y < 12 || y > viewport.heightPx - 12) continue
        if (!isClear({ x, y })) continue
        marker.point = { x, y }
        break
      }
    }
    reserved.push(marker.point)
    drawPort(ctx, viewport, port, marker.point)
  }
  for (const { port, point } of markers) if (port.kind !== 'ground') drawPort(ctx, viewport, port, point)
}

function worldConflictBounds(view: WorldViewV2, ids: Set<string>): ElasticScopeBoundsMm[] {
  const found: ElasticScopeBoundsMm[] = []
  const add = (id: string, points: PointMm[]) => { if (ids.has(id) && points.length) found.push(boundsOfPointsMm(points)) }
  if (ids.has(view.floor.id)) found.push(view.boundsMm)
  const buildingRoomIds = new Set(view.buildings.filter(b => ids.has(b.id)).flatMap(b => b.roomIds))
  for (const room of view.rooms) if (buildingRoomIds.has(room.id)) found.push(boundsOfPointsMm(room.polygonMm))
  for (const polygon of [...view.rooms, ...view.terrainAreas]) add(polygon.id, polygon.polygonMm)
  for (const mask of view.privacyMasks) add(mask.id, mask.outerMm)
  for (const cliff of view.escarpments ?? []) {
    const { foot, crest } = escarpmentTrace(cliff)
    add(cliff.id, [...foot, ...crest])
  }
  for (const cut of view.excavations ?? []) add(cut.id, cut.polygonMm)
  for (const enclosure of view.enclosures ?? []) add(enclosure.id, [enclosure.centerMm])
  for (const path of view.paths) add(path.id, path.centerlineMm)
  for (const wall of view.walls) {
    add(wall.id, [wall.startMm, wall.endMm])
    if (wall.openings.some(o => ids.has(o.id))) found.push(boundsOfPointsMm([wall.startMm, wall.endMm]))
  }
  for (const item of [...view.props, ...view.lights, ...view.notes]) add(item.id, [item.positionMm])
  return found
}

function drawConflicts(ctx: CanvasRenderingContext2D, viewport: Viewport2D, view: WorldViewV2, edit: DistrictEditOverlay): void {
  const ids = new Set(edit.conflictIds)
  for (const b of [...(edit.conflictBoundsMm ?? []), ...(ids.size ? worldConflictBounds(view, ids) : [])]) {
    const a = worldMmToScreen(b, viewport)
    const edge = worldMmToScreen({ x: b.x + b.width, y: b.y + b.height }, viewport)
    const width = Math.max(10, edge.x - a.x)
    const height = Math.max(10, edge.y - a.y)
    ctx.beginPath()
    ctx.roundRect((a.x + edge.x - width) / 2 - 4, (a.y + edge.y - height) / 2 - 4, width + 8, height + 8, 4)
    ctx.fillStyle = '#e76e681f'
    ctx.fill()
    stroke(ctx, dark, 4)
    stroke(ctx, coral, 1.8, [5, 3])
  }
}

function areaText(mm2: bigint): string {
  const hundredths = (mm2 + 5000n) / 10000n
  const fraction = String(hundredths % 100n).padStart(2, '0').replace(/0+$/, '')
  return `${hundredths / 100n}${fraction ? `.${fraction}` : ''} ㎡`
}

export function districtEditHud(edit: DistrictEditOverlay, cursorMm?: PointMm): PreviewOverlay2D | undefined {
  const pointMm = cursorMm ?? edit.centerMm ?? edit.curveMm?.at(-1) ?? edit.scopeMm?.at(-1) ?? edit.targetMm?.at(-1)
  if (!pointMm) return
  if (edit.reason) return { hud: { pointMm, text: edit.reason }, sketch: { pointsMm: [], invalid: true } }
  if ((edit.mode === 'erase' || edit.mode === 'restore') && edit.radiusMm) {
    return { hud: { pointMm, text: `半径 ${(edit.radiusMm / 1000).toFixed(2)} m` } }
  }
}

export function drawDistrictEdit2D(ctx: CanvasRenderingContext2D, viewport: Viewport2D, view: WorldViewV2,
  edit: DistrictEditOverlay, cursorMm?: PointMm): void {
  if (view.audience !== 'gm') return
  const screen = (points: PointMm[] = []) => points.map(point => worldMmToScreen(point, viewport))
  const lineColor = edit.reason ? coral : amber
  ctx.save()
  try {
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (edit.expandedBoundsMm && edit.metrics?.unassignedMarginAreaMm2) {
      contour(ctx, screen(corners(edit.expandedBoundsMm)), '#f4d3a595', undefined, [3, 6])
    }
    const scope = screen(edit.scopeMm)
    contour(ctx, scope, edit.reason ? coral : '#e7ad569f', edit.mode === 'insert' ? '#e7ad5614' : undefined, [5, 4])
    if (edit.mode === 'insert' && scope.length >= 3 && edit.axis) {
      const sideAxis = edit.axis === 'y' ? 'x' : 'y'
      const { x, y, width, height } = boundsOfPointsMm(scope)
      const limits = sideAxis === 'x' ? [x, x + width] : [y, y + height]
      scope.forEach((a, i) => {
        const b = scope[(i + 1) % scope.length]
        if (!limits.some(limit => a[sideAxis] === limit && b[sideAxis] === limit)) return
        trace(ctx, [a, b])
        stroke(ctx, dark, 4)
        stroke(ctx, lineColor, 1.8, [2, 4])
      })
    }
    edit.piecesMm?.forEach((piece, index) => {
      const color = index % 2 ? sea : amber
      contour(ctx, screen(piece), color, `${color}1a`)
    })
    contour(ctx, screen(edit.targetMm), sea, '#70d3c012', edit.mode === 'merge' ? [] : [4, 3])
    for (const region of edit.transferredMm ?? []) hatch(ctx, viewport, screen(region), '#70d3c083', '#70d3c01c')
    const cavity = screen(edit.cavityMm)
    hatch(ctx, viewport, cavity, '#e7ad569e', '#e7ad5620')
    if (edit.mode === 'merge' && (edit.seamMm?.length ?? 0) >= 2) {
      trace(ctx, screen(edit.seamMm))
      stroke(ctx, '#70d3c050', 8)
      stroke(ctx, dark, 4)
      stroke(ctx, sea, 2)
    }
    const curve = screen(edit.curveMm)
    if (curve.length >= 2) {
      trace(ctx, curve, (edit.mode === 'transfer' || edit.mode === 'graft') && curve.length > 2)
      stroke(ctx, dark, 4.5)
      stroke(ctx, lineColor, 2, [6, 4])
    }
    for (const p of screen(edit.intersections)) {
      ctx.beginPath()
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2)
      ctx.fillStyle = `${lineColor}45`
      ctx.fill()
      ctx.beginPath()
      ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2)
      ctx.fillStyle = lineColor
      ctx.fill()
      stroke(ctx, dark, 1)
    }
    if (cavity.length > 2 && edit.metrics) {
      const { x, y, width, height } = boundsOfPointsMm(cavity)
      badge(ctx, viewport, { x: x + width / 2, y: y + height / 2 }, `新空腔 ${areaText(edit.metrics.newCavityAreaMm2)}`, amber)
    }
    if (edit.ports?.length) drawPorts(ctx, viewport, edit.ports)
    const center = cursorMm ?? edit.centerMm
    if (center && edit.radiusMm && (edit.mode === 'erase' || edit.mode === 'restore')) {
      const p = worldMmToScreen(center, viewport)
      ctx.beginPath()
      ctx.arc(p.x, p.y, edit.radiusMm * viewport.zoomPxPerM / 1000, 0, Math.PI * 2)
      const color = edit.mode === 'erase' ? coral : spring
      ctx.fillStyle = `${color}1c`
      ctx.fill()
      stroke(ctx, dark, 3)
      stroke(ctx, color, 1.5, [5, 4])
    }
    drawConflicts(ctx, viewport, view, edit)
  } finally {
    ctx.restore()
  }
}
