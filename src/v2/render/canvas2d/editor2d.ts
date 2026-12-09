import polygonClipping from 'polygon-clipping'
import type { Ring } from 'polygon-clipping'
import { pointInPolygonMm } from '../../core/audience.js'
import type { BatchEntityRef } from '../../core/commands.js'
import type { BoundsMm, Id, PointMm, PropV2, WallV2, WorldViewV2 } from '../../core/world.js'
import { createTextureCache2D, maskedForPlayer, pointInPrivacyMask2D, propLayerOrder2D, renderWorldView2D } from './renderer2d.js'
import type { PreviewOverlay2D, Render2DOptions, Viewport2D } from './renderer2d.js'

export type EditorTool2D = 'select' | 'room' | 'wall' | 'door' | 'window' | 'terrain' | 'water' | 'road' | 'bridge' | 'prop' | 'light' | 'mask' | 'note'

export type HitResult2D = BatchEntityRef | { kind: 'opening'; id: Id; wallId: Id } | {
  kind: 'wall' | 'path' | 'room' | 'terrainArea' | 'privacyMask'
  id: Id
}

interface ScreenPoint { x: number; y: number }

function unproject(pt: ScreenPoint, viewport: Viewport2D): PointMm {
  const mmPerPixel = 1000 / viewport.zoomPxPerM
  return {
    x: viewport.centerMm.x + (pt.x - viewport.widthPx / 2) * mmPerPixel,
    y: viewport.centerMm.y + (pt.y - viewport.heightPx / 2) * mmPerPixel,
  }
}

function integerPoint(pt: PointMm): PointMm {
  // Normalize the negative zero that Math.round can produce near the origin.
  return { x: Math.round(pt.x) + 0, y: Math.round(pt.y) + 0 }
}

export function screenToWorldMm(ptPx: ScreenPoint, viewport: Viewport2D): PointMm {
  return integerPoint(unproject(ptPx, viewport))
}

export function worldMmToScreen(ptMm: PointMm, viewport: Viewport2D): ScreenPoint {
  const pxPerMm = viewport.zoomPxPerM / 1000
  return {
    x: viewport.widthPx / 2 + (ptMm.x - viewport.centerMm.x) * pxPerMm,
    y: viewport.heightPx / 2 + (ptMm.y - viewport.centerMm.y) * pxPerMm,
  }
}

export function snapPointMm(pt: PointMm, stepMm: number): PointMm {
  if (!Number.isFinite(stepMm) || stepMm <= 0) return integerPoint(pt)
  return integerPoint({ x: Math.round(pt.x / stepMm) * stepMm, y: Math.round(pt.y / stepMm) * stepMm })
}

function distance(a: PointMm, b: PointMm): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function samePoint(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

function projectToSegment(pt: PointMm, a: PointMm, b: PointMm) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = Math.hypot(dx, dy)
  if (!length) return null
  const ux = dx / length
  const uy = dy / length
  const x = pt.x - a.x
  const y = pt.y - a.y
  const along = x * ux + y * uy
  const offset = Math.max(0, Math.min(length, along))
  const across = x * -uy + y * ux
  return { along, across, offset, length, point: { x: a.x + offset * ux, y: a.y + offset * uy } }
}

function propAxes(rotationDeg: number) {
  const radians = (rotationDeg % 360) * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  // Exact quarter turns keep millimetre-aligned edge contacts selectable.
  return rotationDeg % 90 === 0 ? { cos: Math.round(cos), sin: Math.round(sin) } : { cos, sin }
}

function propContains(prop: PropV2, point: PointMm, tolerance: number): boolean {
  const { cos, sin } = propAxes(prop.rotationDeg)
  const x = point.x - prop.positionMm.x
  const y = point.y - prop.positionMm.y
  const scale = prop.scale ?? 1
  return Math.abs(x * cos + y * sin) <= prop.sizeMm.width * scale / 2 + tolerance
    && Math.abs(y * cos - x * sin) <= prop.sizeMm.depth * scale / 2 + tolerance
}

export function hitTestWorldView2D(view: WorldViewV2, ptMm: PointMm, toleranceMm = 120): HitResult2D | null {
  const tolerance = Number.isFinite(toleranceMm) ? Math.max(0, toleranceMm) : 120
  const mask = view.privacyMasks.findLast(candidate => pointInPrivacyMask2D(candidate, ptMm))
  if (mask && view.audience === 'player') return { kind: 'privacyMask', id: mask.id }
  const hidden = (point: PointMm) => maskedForPlayer(view, point)

  let openingHit: HitResult2D | null = null
  let openingDistance = Infinity
  let wallHit: HitResult2D | null = null
  let wallDistance = Infinity
  for (const wall of view.walls) {
    const projection = projectToSegment(ptMm, wall.startMm, wall.endMm)
    if (!projection || Math.abs(projection.across) > wall.thicknessMm / 2 + tolerance) continue
    for (const opening of wall.openings) {
      const fromCenter = Math.abs(projection.along - opening.centerOffsetMm)
      if (fromCenter > opening.widthMm / 2 + tolerance) continue
      const score = Math.hypot(projection.across, Math.max(0, fromCenter - opening.widthMm / 2))
      if (score < openingDistance) {
        openingDistance = score
        openingHit = { kind: 'opening', id: opening.id, wallId: wall.id }
      }
    }
    if (projection.along >= -tolerance && projection.along <= projection.length + tolerance) {
      const score = distance(ptMm, projection.point)
      if (score < wallDistance) {
        wallDistance = score
        wallHit = { kind: 'wall', id: wall.id }
      }
    }
  }
  if (openingHit) return openingHit

  let topProp: PropV2 | undefined
  for (const prop of view.props) {
    if (!propContains(prop, ptMm, tolerance) || hidden(prop.positionMm)) continue
    if (!topProp || propLayerOrder2D[prop.layer] > propLayerOrder2D[topProp.layer]
      || (prop.layer === topProp.layer && prop.elevationMm >= topProp.elevationMm)) topProp = prop
  }
  if (topProp) return { kind: 'prop', id: topProp.id }
  const note = view.notes.findLast(note => distance(ptMm, note.positionMm) <= tolerance + 105 && !hidden(note.positionMm))
  if (note) return { kind: 'note', id: note.id }
  const light = view.lights.findLast(light => distance(ptMm, light.positionMm) <= tolerance + 100 && !hidden(light.positionMm))
  if (light) return { kind: 'light', id: light.id }
  if (wallHit) return wallHit

  let topPath: WorldViewV2['paths'][number] | undefined
  for (const path of view.paths) {
    for (let i = 1; i < path.centerlineMm.length; i++) {
      const a = path.centerlineMm[i - 1]
      const b = path.centerlineMm[i]
      const projection = projectToSegment(ptMm, a, b)
      if (projection && path.kind === 'bridge' && ((i === 1 && projection.along < -tolerance)
        || (i === path.centerlineMm.length - 1 && projection.along > projection.length + tolerance))) continue
      if (distance(ptMm, projection?.point ?? a) > path.widthMm / 2 + tolerance) continue
      if (!topPath || (path.kind === 'bridge' && topPath.kind === 'road')
        || (path.kind === topPath.kind && path.elevationMm >= topPath.elevationMm)) topPath = path
      break
    }
  }
  if (topPath) return { kind: 'path', id: topPath.id }
  const room = view.rooms.reduce<WorldViewV2['rooms'][number] | undefined>((top, candidate) =>
    (!top || candidate.elevationMm >= top.elevationMm) && pointInPolygonMm(ptMm, candidate.polygonMm) ? candidate : top, undefined)
  if (room) return { kind: 'room', id: room.id }
  const area = view.terrainAreas.reduce<WorldViewV2['terrainAreas'][number] | undefined>((top, candidate) =>
    (!top || candidate.priority >= top.priority) && pointInPolygonMm(ptMm, candidate.polygonMm) ? candidate : top, undefined)
  if (area) return { kind: 'terrainArea', id: area.id }
  return mask ? { kind: 'privacyMask', id: mask.id } : null
}

function boundsBetween(a: PointMm, b: PointMm): BoundsMm {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

/** Clip the rotated footprint to the four marquee edges, retaining edge and point contacts. */
function clippedFootprint(prop: PropV2, box: BoundsMm): PointMm[] {
  const scale = (prop.scale ?? 1) / 2
  const w = prop.sizeMm.width * scale
  const h = prop.sizeMm.depth * scale
  const { cos, sin } = propAxes(prop.rotationDeg)
  let points = rectangle({ x: -w, y: -h }, { x: w, y: h }).map(({ x, y }) => ({
    x: prop.positionMm.x + x * cos - y * sin, y: prop.positionMm.y + x * sin + y * cos,
  }))
  for (const [axis, edge, sign] of [['x', box.x, 1], ['x', box.x + box.width, -1],
    ['y', box.y, 1], ['y', box.y + box.height, -1]] as const) {
    let a = points.at(-1)
    if (!a) break
    const clipped: PointMm[] = []
    for (const b of points) {
      const from = (a[axis] - edge) * sign
      const to = (b[axis] - edge) * sign
      if ((from < 0) !== (to < 0)) {
        const t = from / (from - to)
        clipped.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), [axis]: edge })
      }
      if (to >= 0) clipped.push(b)
      a = b
    }
    points = clipped
  }
  return points
}

function toRing(points: PointMm[]): Ring {
  return points.map(({ x, y }) => [x, y])
}

function exposedFootprint(view: WorldViewV2, points: PointMm[], masks: Ring[][]): boolean {
  if (!points.length) return false
  if (!masks.length || points.some(point => !maskedForPlayer(view, point))) return true
  const first = points[0]
  const axis = points.every(p => p.y === first.y) ? 'x' : points.every(p => p.x === first.x) ? 'y' : null
  if (!axis) return polygonClipping.difference([toRing(points)], ...masks).length > 0

  // A zero-area contact can cross a gap between masks. Test each interval between mask edges.
  const across = axis === 'x' ? 'y' : 'x'
  const min = Math.min(...points.map(p => p[axis]))
  const max = Math.max(...points.map(p => p[axis]))
  if (min === max) return false
  const cuts = [min, max]
  for (const mask of view.privacyMasks) for (const ring of [mask.outerMm, ...mask.holesMm]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      if (a[across] === first[across] && a[axis] > min && a[axis] < max) cuts.push(a[axis])
      if ((a[across] > first[across]) === (b[across] > first[across])) continue
      const t = (first[across] - a[across]) / (b[across] - a[across])
      const cut = a[axis] + t * (b[axis] - a[axis])
      if (cut > min && cut < max) cuts.push(cut)
    }
  }
  cuts.sort((a, b) => a - b)
  return cuts.some((cut, i) => i > 0 && cut > cuts[i - 1] && !maskedForPlayer(view, { ...first, [axis]: (cuts[i - 1] + cut) / 2 }))
}

export function hitTestRectWorldView2D(view: WorldViewV2, rectMm: BoundsMm): HitResult2D[] {
  const box = boundsBetween(rectMm, { x: rectMm.x + rectMm.width, y: rectMm.y + rectMm.height })
  const contains = (p: PointMm) => p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height
  const maskRings = view.audience === 'player' ? view.privacyMasks.map(mask =>
    [mask.outerMm, ...mask.holesMm].map(toRing)) : []
  const hits: HitResult2D[] = []
  for (const prop of view.props) {
    if (maskedForPlayer(view, prop.positionMm)) continue
    if (contains(prop.positionMm) || exposedFootprint(view, clippedFootprint(prop, box), maskRings)) hits.push({ kind: 'prop', id: prop.id })
  }
  for (const [kind, entities] of [['light', view.lights], ['note', view.notes]] as const) {
    for (const entity of entities) {
      if (contains(entity.positionMm) && !maskedForPlayer(view, entity.positionMm)) hits.push({ kind, id: entity.id })
    }
  }
  return hits
}

export interface WallSnap2D {
  wallId: Id
  centerOffsetMm: number
  pointMm: PointMm
  angleRad: number
}

export function findClosestWallSnap(view: WorldViewV2, ptMm: PointMm, maxDistMm = 450): WallSnap2D | null {
  if (!(maxDistMm >= 0)) return null
  const masks = view.audience === 'player' ? view.privacyMasks : []
  if (masks.some(mask => pointInPrivacyMask2D(mask, ptMm))) return null
  let closest: WallSnap2D | null = null
  let minDistance = maxDistMm
  for (const wall of view.walls) {
    const projection = projectToSegment(ptMm, wall.startMm, wall.endMm)
    if (!projection) continue
    const separation = distance(ptMm, projection.point)
    if (separation > minDistance || (closest && separation === minDistance)) continue
    if (masks.some(mask => pointInPrivacyMask2D(mask, projection.point))) continue
    minDistance = separation
    closest = {
      wallId: wall.id,
      centerOffsetMm: projection.offset,
      pointMm: integerPoint(projection.point),
      angleRad: Math.atan2(wall.endMm.y - wall.startMm.y, wall.endMm.x - wall.startMm.x),
    }
  }
  return closest
}

export type PropStamp2D = Pick<PropV2, 'category' | 'sizeMm'> & Partial<Omit<PropV2, 'id' | 'floorId' | 'positionMm' | 'category' | 'sizeMm'>>

export interface EditorToolConfig2D {
  /** Grid step for drawing. Zero uses whole millimetres. Prop movement is free by default. */
  snapMm?: number
  snapToRoomEdges?: boolean
  wallThicknessMm?: number
  openingWidthMm?: number
  pathWidthMm?: number
  prop?: PropStamp2D
  lightRadiusMm?: number
}

export type EditorDraft2D =
  | { tool: 'room' | 'terrain' | 'water' | 'mask'; polygonMm: PointMm[] }
  | { tool: 'wall'; startMm: PointMm; endMm: PointMm; thicknessMm: number }
  | { tool: 'door' | 'window'; wallId: Id; centerOffsetMm: number; widthMm: number }
  | { tool: 'road' | 'bridge'; centerlineMm: PointMm[]; widthMm: number }
  | ({ tool: 'prop'; positionMm: PointMm; rotationDeg: number } & PropStamp2D)
  | { tool: 'light'; positionMm: PointMm; radiusMm: number }
  | { tool: 'note'; positionMm: PointMm }

export interface Editor2DCallbacks {
  onSelect?(hit: HitResult2D | null): void
  onSelectionChange?(items: HitResult2D[]): void
  onBatchMove?(items: HitResult2D[], deltaMm: PointMm): void
  onContextMenu?(info: { clientX: number; clientY: number; worldMm: PointMm; hit: HitResult2D | null }): void
  onCreate?(draft: EditorDraft2D): void
  onMoveProp?(id: Id, newPosMm: PointMm): void
}

export interface Canvas2DEditorOptions extends Editor2DCallbacks {
  view?: WorldViewV2
  renderOptions?: Render2DOptions
}

type RectTool = 'room' | 'terrain' | 'water' | 'mask'
type PathTool = 'road' | 'bridge'
type Gesture =
  | { kind: 'pan'; pointerId: number; startPx: ScreenPoint; centerMm: PointMm }
  | { kind: 'draw'; pointerId: number; startPx: ScreenPoint; startMm: PointMm }
  | { kind: 'marquee'; pointerId: number; startPx: ScreenPoint; startMm: PointMm; hit: HitResult2D | null; additive: boolean; bounds?: BoundsMm }
  | { kind: 'move'; pointerId: number; startPx: ScreenPoint; startMm: PointMm; anchorMm: PointMm; deltaMm: PointMm;
      items: BatchEntityRef[]; origins: Map<Id, PointMm>; clickSelection?: HitResult2D[]; moved: boolean }

function isMovable(hit: HitResult2D | null): hit is BatchEntityRef {
  return hit?.kind === 'prop' || hit?.kind === 'light' || hit?.kind === 'note'
}

function uniqueHits(items: readonly HitResult2D[]): HitResult2D[] {
  return [...new Map(items.map(item => [`${item.kind}:${item.id}`, item])).values()]
}

function indexMovables(view: WorldViewV2) {
  const index = new Map<Id, { kind: BatchEntityRef['kind']; positionMm: PointMm }>()
  for (const [kind, entities] of [['prop', view.props], ['light', view.lights], ['note', view.notes]] as const) {
    for (const { id, positionMm } of entities) if (!maskedForPlayer(view, positionMm)) index.set(id, { kind, positionMm })
  }
  return index
}

const defaultStamp: PropStamp2D = { category: 'crate', sizeMm: { width: 750, depth: 650, height: 620 } }
const defaultPanZoom = 50
const MIN_ZOOM = 8
const MAX_ZOOM = 260
const TAP_PX = 5

function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom))
}

function isRectTool(tool: EditorTool2D): tool is RectTool {
  return tool === 'room' || tool === 'terrain' || tool === 'water' || tool === 'mask'
}

function isPathTool(tool: EditorTool2D): tool is PathTool {
  return tool === 'road' || tool === 'bridge'
}

function positiveMm(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.round(value) : fallback
}

function rectangle(a: PointMm, b: PointMm): PointMm[] {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const right = Math.max(a.x, b.x)
  const bottom = Math.max(a.y, b.y)
  return [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }]
}

function snapToRoomEdges(view: WorldViewV2, raw: PointMm, snapped: PointMm, tolerance: number): PointMm {
  let edgeX: { value: number; distance: number } | undefined
  let edgeY: typeof edgeX
  let diagonal: { point: PointMm; distance: number } | undefined
  for (const room of view.rooms) {
    const ring = room.polygonMm
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]
      const b = ring[(i + 1) % ring.length]
      const projection = projectToSegment(raw, a, b)
      if (!projection) continue
      const dist = distance(raw, projection.point)
      if (dist > tolerance) continue
      if (a.x === b.x) {
        if (!edgeX || dist < edgeX.distance) edgeX = { value: a.x, distance: dist }
      } else if (a.y === b.y) {
        if (!edgeY || dist < edgeY.distance) edgeY = { value: a.y, distance: dist }
      } else if (!diagonal || dist < diagonal.distance) diagonal = { point: projection.point, distance: dist }
    }
  }
  if (diagonal && diagonal.distance < Math.min(edgeX?.distance ?? Infinity, edgeY?.distance ?? Infinity)) {
    return integerPoint(diagonal.point)
  }
  return { x: edgeX?.value ?? snapped.x, y: edgeY?.value ?? snapped.y }
}

function fitOpening(wall: WallV2, snap: WallSnap2D, width: number): WallSnap2D | null {
  const length = distance(wall.startMm, wall.endMm)
  const half = width / 2
  if (width > length) return null
  const offset = Math.max(half, Math.min(length - half, snap.centerOffsetMm))
  if (wall.openings.some(opening => Math.abs(opening.centerOffsetMm - offset) < (opening.widthMm + width) / 2)) return null
  return {
    ...snap,
    centerOffsetMm: offset,
    pointMm: integerPoint({ x: wall.startMm.x + Math.cos(snap.angleRad) * offset, y: wall.startMm.y + Math.sin(snap.angleRad) * offset }),
  }
}

export class SceneweaveCanvas2DEditor {
  private readonly ctx: CanvasRenderingContext2D
  private readonly host: Window | null
  private readonly observer: ResizeObserver | undefined
  private readonly textures = createTextureCache2D(() => this.invalidate())
  private readonly controller = new AbortController()
  private readonly originalTouchAction: string
  private readonly originalWidth: string
  private readonly originalHeight: string
  private readonly addedTabIndex: boolean
  private managedWidth?: string
  private managedHeight?: string
  private view?: WorldViewV2
  private movables: ReturnType<typeof indexMovables> = new Map()
  private viewport: Viewport2D = { centerMm: { x: 0, y: 0 }, zoomPxPerM: defaultPanZoom, widthPx: 1, heightPx: 1 }
  private options: Render2DOptions
  private tool: EditorTool2D = 'select'
  private toolConfig: EditorToolConfig2D = {}
  private cursor: ScreenPoint | null = null
  private hoveredId: Id | null = null
  private gesture: Gesture | null = null
  private pathPoints: PointMm[] = []
  private pathClickReady = false
  private rotationDeg = 0
  private space = false
  private frame: number | undefined
  private fitOnResize = false
  private disposed = false

  constructor(private readonly canvas: HTMLCanvasElement, private readonly callbacks: Canvas2DEditorOptions = {}) {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas2D is unavailable')
    this.ctx = ctx
    this.host = canvas.ownerDocument.defaultView
    this.options = callbacks.renderOptions ?? {}
    this.originalTouchAction = canvas.style.touchAction
    this.originalWidth = canvas.style.width
    this.originalHeight = canvas.style.height
    this.addedTabIndex = !canvas.hasAttribute('tabindex')
    canvas.style.touchAction = 'none'
    if (this.addedTabIndex) canvas.tabIndex = 0

    const { signal } = this.controller
    canvas.addEventListener('pointerdown', this.onPointerDown, { signal })
    canvas.addEventListener('pointermove', this.onPointerMove, { signal })
    canvas.addEventListener('pointerup', this.onPointerUp, { signal })
    canvas.addEventListener('pointercancel', this.onPointerCancel, { signal })
    canvas.addEventListener('lostpointercapture', this.onPointerCancel, { signal })
    canvas.addEventListener('pointerleave', this.onPointerLeave, { signal })
    canvas.addEventListener('click', this.onClick, { signal })
    canvas.addEventListener('wheel', this.onWheel, { passive: false, signal })
    canvas.addEventListener('contextmenu', this.onContextMenu, { signal })
    this.host?.addEventListener('keydown', this.onKeyDown, { signal })
    this.host?.addEventListener('keyup', this.onKeyUp, { signal })
    this.host?.addEventListener('blur', this.onBlur, { signal })
    this.host?.addEventListener('resize', this.resize, { signal })
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(this.resize)
      this.observer.observe(canvas)
    }
    this.resize()
    if (callbacks.view) this.setView(callbacks.view)
  }

  setView(view: WorldViewV2): void {
    const fit = !this.view || view.sourceId !== this.view.sourceId || view.floor.id !== this.view.floor.id
    const scopeChanged = this.view && (fit || this.view.audience !== view.audience)
    const selection = this.selectedItems
    this.movables = indexMovables(view)
    const gesture = this.gesture
    if (scopeChanged || (gesture?.kind === 'move' && gesture.items.some(item => {
      const current = this.movables.get(item.id)
      return current?.kind !== item.kind || !samePoint(current.positionMm, gesture.origins.get(item.id)!)
    }))) this.cancelDraft()
    this.view = view
    const remaining = scopeChanged ? [] : selection.filter(item => !isMovable(item) || this.movables.get(item.id)?.kind === item.kind)
    if (remaining.length !== selection.length || (scopeChanged && this.options.selectedId)) {
      this.setSelectedItems(remaining)
      this.callbacks.onSelectionChange?.([...remaining])
    }
    if (fit) this.fitToView()
    this.refreshHover()
    this.invalidate()
  }

  setTool(tool: EditorTool2D, toolConfig: EditorToolConfig2D = {}): void {
    this.cancelDraft()
    this.tool = tool
    this.toolConfig = toolConfig
    this.rotationDeg = toolConfig.prop?.rotationDeg ?? 0
    this.refreshHover()
    this.invalidate()
  }

  setSelectedId(id: Id | null): void {
    this.options = { ...this.options, selectedId: id, selectedItem: null, selectedItems: undefined }
    this.invalidate()
  }

  private get selectedItems(): readonly HitResult2D[] {
    const items = this.options.selectedItems ?? []
    const id = this.options.selectedId
    const movable = id ? this.movables.get(id) : undefined
    const primary = this.options.selectedItem ?? (id && movable ? { kind: movable.kind, id } : null)
    return primary && !items.some(item => item.id === primary.id && item.kind === primary.kind) ? [...items, primary] : items
  }

  setSelectedItems(items: HitResult2D[]): void {
    const selectedItems = uniqueHits(items)
    const selectedItem = selectedItems.at(-1) ?? null
    this.options = { ...this.options, selectedItems, selectedItem, selectedId: selectedItem?.id ?? null }
    this.invalidate()
  }

  setSelected(item: HitResult2D | null): void {
    this.setSelectedItems(item ? [item] : [])
  }

  private selectItems(items: HitResult2D[]): void {
    const previous = this.selectedItems
    this.setSelectedItems(items)
    const next = [...this.selectedItems]
    this.callbacks.onSelect?.(next.at(-1) ?? null)
    if (previous.length !== next.length || previous.some((item, i) => item.kind !== next[i].kind || item.id !== next[i].id)) {
      this.callbacks.onSelectionChange?.(next)
    }
  }

  setOptions(opts: Render2DOptions): void {
    if (opts.selectedId !== undefined && opts.selectedId !== this.options.selectedId
      && opts.selectedItem === undefined && opts.selectedItems === undefined) {
      this.options = { ...this.options, selectedItem: undefined, selectedItems: undefined }
    }
    this.options = { ...this.options, ...opts }
    this.invalidate()
  }

  getViewport(): Viewport2D {
    return { ...this.viewport, centerMm: { ...this.viewport.centerMm } }
  }

  fitToView(): void {
    if (!this.view) return
    const { x, y, width, height } = this.view.boundsMm
    const { widthPx, heightPx } = this.viewport
    const padding = Math.min(28, widthPx * 0.12, heightPx * 0.12)
    this.viewport = {
      ...this.viewport,
      centerMm: { x: x + width / 2, y: y + height / 2 },
      zoomPxPerM: clampZoom(Math.min((widthPx - 2 * padding) * 1000 / width, (heightPx - 2 * padding) * 1000 / height)),
    }
    const rect = this.canvas.getBoundingClientRect()
    this.fitOnResize = rect.width === 0 || rect.height === 0
    this.refreshHover()
    this.invalidate()
  }

  zoomBy(factor: number): void {
    this.applyZoom(factor, { x: this.viewport.widthPx / 2, y: this.viewport.heightPx / 2 })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.controller.abort()
    this.observer?.disconnect()
    if (this.frame !== undefined) this.host?.cancelAnimationFrame(this.frame)
    this.cancelDraft()
    if (this.canvas.style.touchAction === 'none') this.canvas.style.touchAction = this.originalTouchAction
    if (this.managedWidth && this.canvas.style.width === this.managedWidth) this.canvas.style.width = this.originalWidth
    if (this.managedHeight && this.canvas.style.height === this.managedHeight) this.canvas.style.height = this.originalHeight
    if (this.addedTabIndex && this.canvas.tabIndex === 0) this.canvas.removeAttribute('tabindex')
  }

  private resize = (): void => {
    if (this.disposed) return
    const rect = this.canvas.getBoundingClientRect()
    const width = rect.width || this.viewport.widthPx
    const height = rect.height || this.viewport.heightPx
    const ratio = this.host?.devicePixelRatio || 1
    this.viewport = { ...this.viewport, widthPx: width, heightPx: height }
    const bitmapWidth = Math.max(1, Math.round(width * ratio))
    const bitmapHeight = Math.max(1, Math.round(height * ratio))
    if (rect.width && rect.height && (this.canvas.width !== bitmapWidth || this.canvas.height !== bitmapHeight)) {
      this.canvas.width = bitmapWidth
      this.canvas.height = bitmapHeight
      // Keep an intrinsically sized canvas from growing with each DPR update.
      const resized = this.canvas.getBoundingClientRect()
      if (Math.abs(resized.width - width) > 0.5) this.canvas.style.width = this.managedWidth = `${width}px`
      if (Math.abs(resized.height - height) > 0.5) this.canvas.style.height = this.managedHeight = `${height}px`
    }
    if (this.fitOnResize && rect.width && rect.height) this.fitToView()
    this.invalidate()
  }

  private invalidate(): void {
    if (this.disposed || this.frame !== undefined) return
    if (this.host?.requestAnimationFrame) this.frame = this.host.requestAnimationFrame(this.render)
    else this.render()
  }

  private render = (): void => {
    this.frame = undefined
    if (!this.view || this.disposed) return
    const gesture = this.gesture
    let view = this.view
    if (gesture?.kind === 'move' && gesture.moved) {
      const preview = <T extends { id: Id; positionMm: PointMm }>(entities: T[]) => entities.map(entity => {
        const origin = gesture.origins.get(entity.id)
        return origin ? { ...entity, positionMm: { x: origin.x + gesture.deltaMm.x, y: origin.y + gesture.deltaMm.y } } : entity
      })
      view = { ...view, props: preview(view.props), lights: preview(view.lights), notes: preview(view.notes) }
    }
    this.ctx.setTransform(this.canvas.width / this.viewport.widthPx, 0, 0, this.canvas.height / this.viewport.heightPx, 0, 0)
    renderWorldView2D(this.ctx, view, this.viewport, {
      ...this.options,
      hoveredId: this.cursor ? this.hoveredId : this.options.hoveredId,
      marqueeMm: gesture?.kind === 'marquee' ? gesture.bounds : this.options.marqueeMm,
      previewOverlay: this.preview() ?? this.options.previewOverlay,
    }, this.textures)
  }

  private screenPoint(event: MouseEvent): ScreenPoint {
    const rect = this.canvas.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  private pick(point: ScreenPoint): HitResult2D | null {
    return this.view ? hitTestWorldView2D(this.view, screenToWorldMm(point, this.viewport),
      Math.min(420, 6500 / this.viewport.zoomPxPerM)) : null
  }

  private refreshHover(): void {
    this.hoveredId = this.tool === 'select' && !this.gesture && this.cursor ? this.pick(this.cursor)?.id ?? null : null
  }

  private applyZoom(factor: number, anchor: ScreenPoint): void {
    if (!Number.isFinite(factor) || factor <= 0) return
    const zoomPxPerM = clampZoom(this.viewport.zoomPxPerM * factor)
    if (zoomPxPerM === this.viewport.zoomPxPerM) return
    const world = unproject(anchor, this.viewport)
    this.viewport = { ...this.viewport, zoomPxPerM }
    const after = unproject(anchor, this.viewport)
    this.viewport.centerMm.x += world.x - after.x
    this.viewport.centerMm.y += world.y - after.y
    this.refreshHover()
    this.invalidate()
  }

  private drawPoint(screen: ScreenPoint): PointMm {
    const raw = screenToWorldMm(screen, this.viewport)
    const snapped = snapPointMm(raw, this.toolConfig.snapMm ?? 250)
    return this.tool === 'room' && this.view && this.toolConfig.snapToRoomEdges !== false
      ? snapToRoomEdges(this.view, raw, snapped, Math.min(460, 8000 / this.viewport.zoomPxPerM)) : snapped
  }

  private openingAt(screen: ScreenPoint, kind: 'door' | 'window'): (WallSnap2D & { widthMm: number }) | null {
    if (!this.view) return null
    const widthMm = positiveMm(this.toolConfig.openingWidthMm, kind === 'door' ? 900 : 1000)
    const point = screenToWorldMm(screen, this.viewport)
    const max = Math.min(900, Math.max(170, 13000 / this.viewport.zoomPxPerM))
    const snap = findClosestWallSnap(this.view, point, max)
    if (!snap) return null
    const wall = this.view.walls.find(wall => wall.id === snap.wallId)
    const fit = wall && fitOpening(wall, snap, widthMm)
    return fit ? { ...fit, widthMm } : null
  }

  private pathWidth(): number {
    return positiveMm(this.toolConfig.pathWidthMm, this.tool === 'bridge' ? 2100 : 1550)
  }

  private preview(): PreviewOverlay2D | null {
    if (this.view?.audience !== 'gm' || this.gesture?.kind === 'pan') return null
    const screen = this.cursor
    const tool = this.tool
    if (isPathTool(tool)) {
      const point = screen && this.drawPoint(screen)
      const last = this.pathPoints[this.pathPoints.length - 1]
      const pointsMm = point && (!last || !samePoint(last, point)) ? [...this.pathPoints, point] : this.pathPoints
      return pointsMm.length ? { kind: 'polyline', pointsMm, widthMm: this.pathWidth() } : null
    }
    if (!screen) return null
    if (tool === 'door' || tool === 'window') {
      const snap = this.openingAt(screen, tool)
      return snap && { kind: 'wallSnap', opening: tool, ...snap }
    }
    if (tool === 'select') return null
    const endMm = this.drawPoint(screen)
    if (this.gesture?.kind === 'draw') {
      const { startMm } = this.gesture
      if (isRectTool(tool)) return { kind: 'rect', startMm, endMm }
      if (tool === 'wall') return { kind: 'line', startMm, endMm, widthMm: positiveMm(this.toolConfig.wallThicknessMm, 240) }
    }
    if (tool === 'prop') return { kind: 'prop', prop: { ...(this.toolConfig.prop ?? defaultStamp), positionMm: endMm, rotationDeg: this.rotationDeg } }
    if (tool === 'light') return { kind: 'light', pointMm: endMm, radiusMm: positiveMm(this.toolConfig.lightRadiusMm, 2700) }
    if (tool === 'note') return { kind: 'note', pointMm: endMm }
    return null
  }

  private commitDrawing(gesture: Extract<Gesture, { kind: 'draw' }>, point: ScreenPoint): void {
    if (this.view?.audience !== 'gm') return
    const tool = this.tool
    const endMm = this.drawPoint(point)
    if (isRectTool(tool)) {
      if (gesture.startMm.x !== endMm.x && gesture.startMm.y !== endMm.y) {
        this.callbacks.onCreate?.({ tool, polygonMm: rectangle(gesture.startMm, endMm) })
      }
      return
    }
    if (tool === 'wall') {
      if (!samePoint(gesture.startMm, endMm)) this.callbacks.onCreate?.({
        tool, startMm: gesture.startMm, endMm, thicknessMm: positiveMm(this.toolConfig.wallThicknessMm, 240),
      })
      return
    }
    if (distance(gesture.startPx, point) > TAP_PX) return
    if (isPathTool(tool)) this.pathClickReady = true
    else if (tool === 'door' || tool === 'window') {
      const snap = this.openingAt(point, tool)
      if (snap) this.callbacks.onCreate?.({ tool, wallId: snap.wallId, centerOffsetMm: snap.centerOffsetMm, widthMm: snap.widthMm })
    } else if (tool === 'prop') {
      this.callbacks.onCreate?.({ ...(this.toolConfig.prop ?? defaultStamp), tool, positionMm: endMm, rotationDeg: this.rotationDeg })
    } else if (tool === 'light') {
      this.callbacks.onCreate?.({ tool, positionMm: endMm, radiusMm: positiveMm(this.toolConfig.lightRadiusMm, 2700) })
    } else if (tool === 'note') this.callbacks.onCreate?.({ tool, positionMm: endMm })
  }

  private finishPath(): void {
    if (!isPathTool(this.tool) || this.pathPoints.length < 2 || this.view?.audience !== 'gm') return
    const draft = { tool: this.tool, centerlineMm: this.pathPoints, widthMm: this.pathWidth() }
    this.pathPoints = []
    this.pathClickReady = false
    this.callbacks.onCreate?.(draft)
  }

  private movePreview(gesture: Extract<Gesture, { kind: 'move' }>, point: ScreenPoint): void {
    if (!gesture.moved && distance(gesture.startPx, point) <= 3) return
    const raw = unproject(point, this.viewport)
    const target = snapPointMm({
      x: gesture.anchorMm.x + raw.x - gesture.startMm.x,
      y: gesture.anchorMm.y + raw.y - gesture.startMm.y,
    }, this.toolConfig.snapMm ?? 0)
    gesture.deltaMm = { x: target.x - gesture.anchorMm.x, y: target.y - gesture.anchorMm.y }
    gesture.moved = true
  }

  private marqueePreview(gesture: Extract<Gesture, { kind: 'marquee' }>, point: ScreenPoint): void {
    if (gesture.bounds || distance(gesture.startPx, point) > TAP_PX) {
      gesture.bounds = boundsBetween(gesture.startMm, screenToWorldMm(point, this.viewport))
    }
  }

  private beginSelection(point: ScreenPoint, event: PointerEvent): Gesture | null {
    const hit = this.pick(point)
    const { pointerId, shiftKey } = event
    if (!isMovable(hit)) return { kind: 'marquee', pointerId, startPx: point, startMm: screenToWorldMm(point, this.viewport), hit, additive: shiftKey }

    const selected = this.selectedItems.filter(isMovable)
    const member = selected.some(item => item.kind === hit.kind && item.id === hit.id)
    let clickSelection: HitResult2D[] | undefined
    if (member && shiftKey) clickSelection = selected.filter(item => item.kind !== hit.kind || item.id !== hit.id)
    else if (member && selected.length > 1) clickSelection = [hit]
    else this.selectItems(shiftKey ? [...selected, hit] : [hit])

    const anchorMm = this.movables.get(hit.id)?.positionMm
    if (!anchorMm || this.view?.audience !== 'gm') {
      if (clickSelection) this.selectItems(clickSelection)
      return null
    }
    const items = this.selectedItems.filter(isMovable).filter(item => this.movables.get(item.id)?.kind === item.kind)
    const origins = new Map(items.map(item => [item.id, this.movables.get(item.id)!.positionMm]))
    return { kind: 'move', pointerId, startPx: point, startMm: unproject(point, this.viewport), anchorMm,
      items, origins, deltaMm: { x: 0, y: 0 }, moved: false, clickSelection }
  }

  private finishMove(gesture: Extract<Gesture, { kind: 'move' }>, point: ScreenPoint): void {
    if (this.view?.audience !== 'gm') return
    this.movePreview(gesture, point)
    if (!gesture.moved) {
      if (gesture.clickSelection) this.selectItems(gesture.clickSelection)
      return
    }
    const { deltaMm, items } = gesture
    if (!items.length || (!deltaMm.x && !deltaMm.y)) return
    if (items.length === 1 && items[0].kind === 'prop' && this.callbacks.onMoveProp) {
      this.callbacks.onMoveProp(items[0].id, { x: gesture.anchorMm.x + deltaMm.x, y: gesture.anchorMm.y + deltaMm.y })
    } else this.callbacks.onBatchMove?.(items, deltaMm)
  }

  private panPreview(gesture: Extract<Gesture, { kind: 'pan' }>, point: ScreenPoint): void {
    const delta = 1000 / this.viewport.zoomPxPerM
    this.viewport.centerMm = {
      x: gesture.centerMm.x - (point.x - gesture.startPx.x) * delta,
      y: gesture.centerMm.y - (point.y - gesture.startPx.y) * delta,
    }
  }

  private endGesture(): void {
    const gesture = this.gesture
    this.gesture = null
    if (gesture && this.canvas.hasPointerCapture(gesture.pointerId)) this.canvas.releasePointerCapture(gesture.pointerId)
  }

  private cancelDraft(): void {
    this.endGesture()
    this.pathPoints = []
    this.pathClickReady = false
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (!this.view || this.gesture) return
    const pan = event.button === 1 || event.button === 2 || (event.button === 0 && this.space)
    if (!pan && event.button !== 0) return
    event.preventDefault()
    this.canvas.focus({ preventScroll: true })
    const point = this.screenPoint(event)
    this.cursor = point
    this.pathClickReady = false
    const pointerId = event.pointerId
    if (pan) this.gesture = { kind: 'pan', pointerId, startPx: point, centerMm: { ...this.viewport.centerMm } }
    else if (this.tool === 'select') this.gesture = this.beginSelection(point, event)
    else if (this.view.audience === 'gm') this.gesture = { kind: 'draw', pointerId, startPx: point, startMm: this.drawPoint(point) }
    if (this.gesture) this.canvas.setPointerCapture(pointerId)
    this.refreshHover()
    this.invalidate()
  }

  private onPointerMove = (event: PointerEvent): void => {
    const gesture = this.gesture
    if (gesture && gesture.pointerId !== event.pointerId) return
    const point = this.screenPoint(event)
    this.cursor = point
    if (gesture?.kind === 'pan') this.panPreview(gesture, point)
    if (gesture?.kind === 'move') this.movePreview(gesture, point)
    if (gesture?.kind === 'marquee') this.marqueePreview(gesture, point)
    this.refreshHover()
    this.invalidate()
  }

  private onPointerUp = (event: PointerEvent): void => {
    const gesture = this.gesture
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const point = this.screenPoint(event)
    this.cursor = point.x >= 0 && point.x <= this.viewport.widthPx && point.y >= 0 && point.y <= this.viewport.heightPx ? point : null
    this.endGesture()
    if (gesture.kind === 'pan') this.panPreview(gesture, point)
    if (gesture.kind === 'draw') this.commitDrawing(gesture, point)
    if (gesture.kind === 'move') this.finishMove(gesture, point)
    if (gesture.kind === 'marquee' && this.view) {
      this.marqueePreview(gesture, point)
      if (gesture.bounds) {
        const hits = hitTestRectWorldView2D(this.view, gesture.bounds)
        this.selectItems(gesture.additive || event.shiftKey ? [...this.selectedItems.filter(isMovable), ...hits] : hits)
      } else if (!gesture.additive && !event.shiftKey) this.selectItems(gesture.hit ? [gesture.hit] : [])
    }
    this.refreshHover()
    this.invalidate()
  }

  private onPointerCancel = (event: PointerEvent): void => {
    if (this.gesture?.pointerId !== event.pointerId) return
    this.endGesture()
    this.refreshHover()
    this.invalidate()
  }

  private onPointerLeave = (): void => {
    if (this.gesture) return
    this.cursor = null
    this.refreshHover()
    this.invalidate()
  }

  private onClick = (event: MouseEvent): void => {
    if (!this.pathClickReady || !isPathTool(this.tool)) return
    this.pathClickReady = false
    if (event.detail > 1) this.finishPath()
    else {
      const point = this.drawPoint(this.screenPoint(event))
      const last = this.pathPoints[this.pathPoints.length - 1]
      if (!last || !samePoint(last, point)) this.pathPoints.push(point)
    }
    this.invalidate()
  }

  private onWheel = (event: WheelEvent): void => {
    if (!this.view || this.gesture) return
    event.preventDefault()
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.viewport.heightPx : 1
    this.cursor = this.screenPoint(event)
    const delta = Math.max(-1500, Math.min(1500, event.deltaY * units))
    this.applyZoom(Math.exp(-0.0018 * delta), this.cursor)
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (this.canvas.ownerDocument.activeElement !== this.canvas) {
      const target = event.target as Element | null
      if (!this.cursor || target?.closest?.('input, textarea, select, button, [contenteditable]')) return
    }
    if (event.code === 'Space') {
      event.preventDefault()
      this.space = true
    } else if (event.key === 'Escape') {
      this.cancelDraft()
      this.invalidate()
    } else if (event.key === 'Enter' && isPathTool(this.tool)) {
      event.preventDefault()
      this.finishPath()
      this.invalidate()
    } else if (event.key.toLowerCase() === 'r' && this.tool === 'prop' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      this.rotationDeg = (this.rotationDeg + 45) % 360
      this.invalidate()
    }
  }

  private onKeyUp = (event: KeyboardEvent): void => {
    if (event.code === 'Space') this.space = false
  }

  private onBlur = (): void => {
    this.space = false
    this.cursor = null
    this.pathClickReady = false
    this.endGesture()
    this.refreshHover()
    this.invalidate()
  }

  private onContextMenu = (event: MouseEvent): void => {
    event.preventDefault()
    if (!this.view) return
    const point = this.screenPoint(event)
    this.callbacks.onContextMenu?.({ clientX: event.clientX, clientY: event.clientY,
      worldMm: screenToWorldMm(point, this.viewport), hit: this.pick(point) })
  }
}
