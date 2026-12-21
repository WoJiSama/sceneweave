import {
  buildingFacePoint, computeSmartRotationSnapDeg, DEFAULT_LOW_FENCE_HEIGHT_MM,
  isBuildingLocked, isLayerLocked, layoutBuildingDetails, MAX_BRUSH_WIDTH_MM, MAX_ROUND_TOWER_RADIUS_MM,
  MAX_STOREY_HEIGHT_MM, MIN_BRUSH_WIDTH_MM, MIN_ROUND_TOWER_RADIUS_MM, MIN_STOREY_HEIGHT_MM, moveBuildingDetail,
  resolveFluidSettings, type BuildingDetailLayout, type BuildingDetailPlacement, type BuildingV2,
  type PlanSelection, type PlanSelectionTransform, type PointMm, type RoomV2, type WorldDocumentV2, type WorldStore, type WorldViewV2,
} from '@sceneweave/core'
import { getFluidSurfaceElevationMm } from '@sceneweave/terrain'
import type { HitResult2D } from '@sceneweave/render-canvas2d'
import { applyBuildingEdit, attachmentLabels, type BuildingEdit, type BuildingFocus } from './building-edit.js'
import type { HandleProjection } from './handle-projection.js'

export type HandleKind = 'height' | 'pitch' | 'rotate' | 'radius' | 'edge' | 'scale' | 'flip-x' | 'flip-y'
  | 'face' | 'attachment' | 'width' | 'point' | 'insert' | 'move'
export type HandleAction = (store: WorldStore) => boolean
export interface DragInput {
  from: PointMm
  to: PointMm
  dyMm: number
  shiftKey: boolean
  ctrlKey: boolean
  altKey: boolean
}
export interface HandleChange {
  text: string
  action?: HandleAction
  invalid?: boolean
  /** Exact snapped value, independent of the rounded display label. */
  previewKey?: string
}
export interface DirectHandle {
  key: string
  kind: HandleKind
  label: string
  point: PointMm
  elevation: number
  guide?: { center: PointMm; radiusMm: number }
  offset?: PointMm
  angle?: number
  focus?: BuildingFocus
  activate?: HandleAction
  remove?: HandleAction
  change?: (input: DragInput) => HandleChange
}

export interface HandleTarget {
  view: WorldViewV2
  doc: WorldDocumentV2
  selection: HitResult2D[]
  focus?: BuildingFocus
  layout?: BuildingDetailLayout
  buildingLocked: boolean
}

export interface DetailAnchor { grabPositionMm: PointMm; elevationMm: number }
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const quantize = (x: number, step: number) => Math.round(x / step) * step
const dist = (a: PointMm, b: PointMm) => Math.hypot(a.x - b.x, a.y - b.y)
const m = (mm: number) => (mm / 1000).toFixed(mm % 100 === 0 ? 1 : 2) + ' 米'
const shift = (p: PointMm, d: PointMm, scale = 1) => ({ x: Math.round(p.x + d.x * scale), y: Math.round(p.y + d.y * scale) })
const delta = (a: PointMm, b: PointMm) => ({ x: b.x - a.x, y: b.y - a.y })
const midpoint = (a: PointMm, b: PointMm) => shift(a, delta(a, b), .5)
const snapText = { 'angle-step': '15° 步进', 'building-align': '平行对齐', 'building-perpendicular': '直角相接', 'road-align': '沿路对齐' }
function limits(points: PointMm[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const p of points) {
    left = Math.min(left, p.x)
    top = Math.min(top, p.y)
    right = Math.max(right, p.x)
    bottom = Math.max(bottom, p.y)
  }
  return { left, top, right, bottom, center: midpoint({ x: left, y: top }, { x: right, y: bottom }) }
}

function describeFootprint(polygon: PointMm[], storeys: number) {
  const a = polygon[0], b = polygon[1]
  const dx = b.x - a.x, dy = b.y - a.y
  const length = Math.hypot(dx, dy) || 1
  const box = limits(polygon.map(({ x, y }) => ({
    x: (x * dx + y * dy) / length,
    y: (y * dx - x * dy) / length,
  })))
  return Number(((box.right - box.left) / 1000).toFixed(2)) + ' × ' + m(Math.round(box.bottom - box.top)) + ' · ' + storeys + ' 层'
}

function normalPixels(projection: HandleProjection, p: PointMm, elevation: number, axis: PointMm, length: number) {
  const a = projection.project(p, elevation)
  const b = projection.project(shift(p, axis, 1000), elevation)
  if (!a || !b || dist(a, b) < .001) return { x: 0, y: -length }
  const k = length / dist(a, b)
  return { x: k * (b.x - a.x), y: k * (b.y - a.y) }
}

export function makeAttachmentHandle(room: RoomV2, building: BuildingV2, layout: BuildingDetailLayout,
  piece: BuildingDetailPlacement, anchor?: DetailAnchor): DirectHandle {
  const name = attachmentLabels[piece.kind]
  const focus: BuildingFocus = { roomId: room.id, mode: 'attachment', attachmentId: piece.id, edgeIndex: piece.edgeIndex }
  return {
    key: 'attachment-' + piece.id, label: '移动' + name + ' · 第 ' + (piece.edgeIndex + 1) + ' 面', kind: 'attachment',
    point: anchor?.grabPositionMm ?? piece.positionMm, elevation: anchor?.elevationMm ?? room.elevationMm,
    focus,
    change({ from, to }) {
      const item = moveBuildingDetail(room, layout, piece, shift(piece.positionMm, delta(from, to)))
      if (!item) return { invalid: true, text: '请移至可用的墙面或屋面' }
      return { text: name + ' · ' + (item.positionMm ? '屋面定位' : '距墙端 ' + m((item.alongRatio ?? 0) * layout.faces[piece.edgeIndex].lengthMm)),
        action: store => applyBuildingEdit(store, room, building, { kind: 'attachment', item }) }
    },
  }
}

export function buildDirectHandles(target: HandleTarget, projection: HandleProjection, space: boolean,
  anchors?: Map<string, DetailAnchor>): DirectHandle[] {
  const { selection, doc, view, focus, buildingLocked } = target
  const handles: DirectHandle[] = []
  if (!selection.length || view.audience !== 'gm') return handles
  const hit = selection.length === 1 ? selection[0] : undefined
  const ids = (kind: HitResult2D['kind']) => selection.filter(item => item.kind === kind).map(item => item.id)
  const roomIds = ids('room'), propIds = ids('prop'), lightIds = ids('light'), noteIds = ids('note')
  const plan: PlanSelection = { roomIds, propIds, lightIds, noteIds }
  const rooms = view.rooms.filter(room => roomIds.includes(room.id))
  const props = view.props.filter(prop => propIds.includes(prop.id))
  const others = [...view.lights.filter(item => lightIds.includes(item.id)), ...view.notes.filter(item => noteIds.includes(item.id))]
  const entities = [...rooms, ...props, ...others]
  if (entities.some(item => isLayerLocked(doc, item.layerId))) return []
  if (rooms.length && (buildingLocked || rooms.some(room => {
    const building = doc.buildings.find(entry => entry.id === room.buildingId)
    return building && isBuildingLocked(doc, building)
  }))) return []
  const room = hit?.kind === 'room' ? rooms[0] : undefined
  const building = room && view.buildings.find(b => b.id === room.buildingId)
  const prop = hit?.kind === 'prop' ? props[0] : undefined
  const layout = room && building ? target.layout ?? layoutBuildingDetails(view, room, building) : undefined
  if (room && layout && building) {
    const profile = layout.profile
    const elevation = room.elevationMm
    const top = elevation + profile.storeys * profile.storeyHeightMm
    const center = room.tower?.centerMm ?? limits(room.polygonMm).center
    const action = (edit: BuildingEdit): HandleAction => store => applyBuildingEdit(store, room, building, edit)
    if (focus?.mode === 'face') {
      for (const face of layout.faces) {
        if (!face.spans.length) continue
        const span = face.spans.reduce((a, b) => a.toMm - a.fromMm > b.toMm - b.fromMm ? a : b)
        const point = buildingFacePoint(face, (span.fromMm + span.toMm) / (2 * face.lengthMm))
        handles.push({ kind: 'face', key: 'face-' + face.edgeIndex, label: '点选第 ' + (face.edgeIndex + 1) + ' 面',
          point, elevation: (top + elevation) / 2, focus: { mode: 'face', edgeIndex: face.edgeIndex, roomId: room.id } })
      }
      return handles
    }
    if (focus?.mode === 'attachment') {
      for (const piece of layout.attachments) {
        const anchor = anchors?.get(piece.id)
        if (!space || anchor) handles.push(makeAttachmentHandle(room, building, layout, piece, anchor))
      }
      return handles
    }
    const pitched = room.storeySection?.hasRoof !== false && ['gable', 'saltbox', 'gambrel', 'hip', 'spire'].includes(layout.roof.style)
    // Leave the two-line sign and address readable under the 28 px touch targets.
    const labelY = !space && (room.mapLabel || room.address) ? projection.project(center, top)?.y : undefined
    const roofOffsetY = labelY == null ? -20 : labelY < 56 ? 42 : -42
    function pitchChange({ dyMm }: DragInput) {
      const pitchDeg = clamp(layout!.roof.pitchDeg + Math.round(dyMm / 100), 0, 75)
      return { text: '屋顶坡度 ' + pitchDeg + '°', previewKey: 'pitch-' + pitchDeg,
        action: pitchDeg === layout!.roof.pitchDeg ? undefined : action({ kind: 'pitch', pitchDeg }) }
    }
    if (!room.storeySection?.sourceRoomId) {
      const storeys = room.frontage?.storeys ?? building.profile?.storeys ?? 1
      handles.push({ key: 'height', kind: 'height', label: '拖动增减层数 · Shift 调墙高' + (pitched ? ' · Ctrl 调坡度' : ''),
        point: center, elevation: top, offset: { x: 0, y: roofOffsetY },
        change(input) {
          if (input.ctrlKey && pitched) return pitchChange(input)
          if (input.shiftKey) {
            const heightMm = clamp(quantize(profile.storeyHeightMm + input.dyMm, 100), MIN_STOREY_HEIGHT_MM, MAX_STOREY_HEIGHT_MM)
            return { text: '单层墙高 ' + m(heightMm), previewKey: 'height-' + heightMm,
              action: heightMm === profile.storeyHeightMm ? undefined : action({ kind: 'height', heightMm }) }
          }
          const n = clamp(storeys + Math.round(input.dyMm / profile.storeyHeightMm), 1, 6)
          return { text: n + ' 层 · ' + m(n * profile.storeyHeightMm), previewKey: 'storeys-' + n,
            action: n === storeys ? undefined : action({ kind: 'storeys', storeys: n }) }
        } })
    }
    if (pitched) handles.push({ key: 'pitch', kind: 'pitch', label: '拖动调整屋顶坡度', point: center, elevation: top,
      offset: { x: 32, y: roofOffsetY }, change: pitchChange })
    if (room.tower) {
      const tower = room.tower
      handles.push({ key: 'radius', kind: 'radius', label: '拖动调整圆塔半径', elevation, point: shift(center, { x: tower.radiusMm, y: 0 }),
        guide: { center, radiusMm: tower.radiusMm },
        change({ from, to, altKey }) {
          const radiusMm = clamp(quantize(tower.radiusMm + dist(to, center) - dist(from, center), altKey ? 10 : 100),
            MIN_ROUND_TOWER_RADIUS_MM, MAX_ROUND_TOWER_RADIUS_MM)
          return { text: '半径 ' + m(radiusMm), previewKey: 'radius-' + radiusMm,
            action: radiusMm === tower.radiusMm ? undefined : action({ kind: 'radius', radiusMm }) }
        } })
    } else {
      for (const face of layout.faces) {
        const { edgeIndex, normal } = face
        const point = buildingFacePoint(face, .5)
        const offset = normalPixels(projection, point, elevation, normal, space ? 12 : 23)
        handles.push({ kind: 'edge', key: 'edge-' + edgeIndex, label: '拉伸第 ' + (edgeIndex + 1) + ' 面', point,
          elevation, offset, angle: Math.atan2(offset.y, offset.x) * 180 / Math.PI,
          change({ from, to, altKey }) {
            const d = delta(from, to)
            const deltaMm = quantize(d.x * normal.x + d.y * normal.y, altKey ? 10 : 100)
            const polygon = room.polygonMm.map((point, i, ring) => i === edgeIndex || i === (edgeIndex + 1) % ring.length
              ? shift(point, normal, deltaMm) : point)
            const dimensions = describeFootprint(polygon, profile.storeys)
            return { text: dimensions + ' · ' + (deltaMm < 0 ? '内缩 ' : '外扩 ') + m(Math.abs(deltaMm)),
              previewKey: 'edge-' + deltaMm, action: deltaMm ? action({ kind: 'edge', edgeIndex, deltaMm }) : undefined }
          } })
      }
    }
  }
  if (entities.length === selection.length && (room || prop || entities.length > 1)) {
    const points = [...rooms.flatMap(item => item.polygonMm), ...others.map(item => item.positionMm)]
    for (const p of props) {
      const angle = p.rotationDeg * Math.PI / 180
      const dx = (Math.abs(Math.cos(angle)) * p.sizeMm.width + Math.abs(Math.sin(angle)) * p.sizeMm.depth) * (p.scale ?? 1) / 2
      const dy = (Math.abs(Math.sin(angle)) * p.sizeMm.width + Math.abs(Math.cos(angle)) * p.sizeMm.depth) * (p.scale ?? 1) / 2
      points.push(shift(p.positionMm, { x: dx, y: dy }), shift(p.positionMm, { x: -dx, y: -dy }))
    }
    const { right, left, top, bottom, center } = limits(points)
    const elevation = room?.elevationMm ?? prop?.elevationMm ?? view.floor.elevationMm
    const transform = (edit: PlanSelectionTransform): HandleAction => store =>
      store.transformPlanSelection(view.floor.id, plan, { ...edit, pivotMm: center })
    const group = entities.length > 1
    if (!prop || space) handles.push({ kind: 'rotate', key: 'rotate', label: '拖动旋转 · Alt 自由旋转',
      point: { x: right, y: top }, elevation, offset: { x: 22, y: -22 },
      guide: { center, radiusMm: Math.hypot(right - center.x, top - center.y) },
      change({ from, to, altKey }) {
        const angle = (p: PointMm) => Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI
        const raw = ((angle(to) - angle(from) + 540) % 360) - 180
        const result = computeSmartRotationSnapDeg(doc, roomIds, raw, { bypassSnap: altKey })
        const deltaDeg = result.snapped ? result.deltaDeg : Math.round(raw * 10) / 10
        return { text: '旋转 ' + Number(deltaDeg.toFixed(1)) + '°' + (result.reason ? ' · ' + snapText[result.reason] : ''),
          previewKey: 'rotate-' + deltaDeg, action: deltaDeg ? transform({ kind: 'rotate', deltaDeg }) : undefined }
      } })
    if (space && room) handles.push({ kind: 'move', key: 'room-move', label: '拖动移动本房间',
      point: center, elevation,
      change({ from, to }) {
        const offset = delta(from, to)
        return { text: '平移 ' + m(dist(from, to)), previewKey: offset.x + ',' + offset.y,
          action: offset.x || offset.y ? store => store.moveRoom(room.id, offset) : undefined }
      } })
    if (group || (space && prop)) handles.push({ kind: 'scale', key: 'scale', label: '拖动等比缩放选区',
      point: { x: right, y: bottom }, elevation, offset: { x: 20, y: 20 },
      change({ from, to }) {
        const factor = clamp(Math.round(100 * dist(to, center) / Math.max(1, dist(from, center))) / 100, .1, 10)
        return { text: '缩放 ' + Math.round(factor * 100) + '%', previewKey: 'scale-' + factor,
          action: factor === 1 ? undefined : transform({ kind: 'scale', factor }) }
      } })
    for (const axis of ['x', 'y'] as const) {
      handles.push({ kind: axis === 'x' ? 'flip-x' : 'flip-y', key: 'flip-' + axis,
        label: axis === 'x' ? '图内水平翻转' : '图内垂直翻转', point: { x: left, y: top }, elevation,
        offset: { x: axis === 'x' ? -19 : 11, y: -28 }, activate: transform({ kind: 'flip', axis }) })
    }
    if (prop) handles.push({ kind: 'height', key: 'prop-height', label: '拖动调整物件高度', point: prop.positionMm,
      elevation: Math.round(elevation + prop.sizeMm.height * (prop.scale ?? 1)), offset: { x: 32, y: -24 },
      change({ dyMm, altKey }) {
        const elevationMm = quantize(elevation + dyMm, altKey ? 10 : 50)
        return { text: '标高 ' + m(elevationMm), action: store => store.updateProp(prop.id, { elevationMm }) }
      } })
  }
  if (space && room) spaceRoomControls(handles, projection)
  return [...handles, ...lineHandles(target, projection, space)]
}

/** Leave edge grips on their own face. A low camera can project the flip
 * buttons directly over the storey control, even on a full-size house. */
function spaceRoomControls(handles: DirectHandle[], projection: HandleProjection) {
  const occupied: PointMm[] = []
  const buttons: { handle: DirectHandle; anchor: PointMm; point: PointMm }[] = []
  for (const handle of handles) {
    const anchor = projection.project(handle.point, handle.elevation)
    if (!anchor) continue
    const origin = handle.offset ?? { x: 0, y: 0 }
    const point = shift(anchor, origin)
    if (handle.kind === 'edge' || handle.guide) occupied.push(point)
    else buttons.push({ handle, anchor, point })
  }
  const free = (p: PointMm) => p.x >= 14 && p.y >= 14 && p.x <= projection.width - 14
    && p.y <= projection.height - 14 && occupied.every(other => dist(other, p) >= 29)
  for (const { handle, anchor, point } of buttons) {
    let next = point
    if (!free(point)) {
      for (const step of [31, 62, 93]) {
        const available = [{ x: point.x - step, y: point.y }, { x: point.x, y: point.y - step },
          { x: point.x + step, y: point.y }, { x: point.x, y: point.y + step }].find(free)
        if (!available) continue
        next = available
        handle.offset = delta(anchor, next)
        break
      }
    }
    occupied.push(next)
  }
}

function lineHandles({ doc, selection, view }: HandleTarget, projection: HandleProjection, space: boolean) {
  const handles: DirectHandle[] = []
  const hit = selection.length === 1 ? selection[0] : null
  if (!hit) return handles
  const wall = hit.kind === 'wall' && doc.walls.find(item => item.id === hit.id)
  if (wall && !isLayerLocked(doc, wall.layerId)) {
    const center = midpoint(wall.startMm, wall.endMm)
    const elevation = wall.elevationMm
    handles.push({ kind: 'height', key: 'wall-height', label: '拖动调整墙高', point: center, elevation: elevation + wall.heightMm,
      offset: { x: 0, y: -34 },
      change({ dyMm, altKey }) {
        const heightMm = clamp(quantize(wall.heightMm + dyMm, altKey ? 10 : 100), 400, Math.max(8000, wall.heightMm))
        const fence = doc.relations?.enabled && !wall.openings.length && !wall.roomIds.length &&
          heightMm < (wall.autoArchIntent?.lowFenceHeightMm ?? DEFAULT_LOW_FENCE_HEIGHT_MM)
        return { text: '墙高 ' + m(heightMm) + (fence ? ' · 木篱' : ''), action: store => store.updateWall(wall.id, { heightMm }) }
      } })
    if (!wall.roomIds.length) {
      handles.push({ kind: 'insert', key: 'wall-insert', label: '插入墙体拐点', point: center, elevation,
        activate: store => store.insertWallJoint(wall.id, center),
        change({ from, to }) {
          const point = shift(center, delta(from, to))
          return { text: '插入拐点', action: store => store.insertWallJoint(wall.id, point) }
        } })
      for (const end of ['start', 'end'] as const) {
        const point = end === 'start' ? wall.startMm : wall.endMm
        handles.push({ kind: 'point', key: 'wall-' + end, label: '移动墙体端点 · 双击合并', point, elevation,
          remove: store => store.removeWallJoint(wall.id, end),
          change({ from, to }) {
            const dest = shift(point, delta(from, to))
            return { text: '墙长 ' + m(dist(dest, end === 'start' ? wall.endMm : wall.startMm)),
              action: store => store.moveWallJoint(wall.id, end, dest) }
          } })
      }
    }
    return handles
  }
  const path = hit.kind === 'path' ? doc.paths.find(item => item.id === hit.id) : undefined
  const water = hit.kind === 'terrainArea' ? doc.terrainAreas.find(item => item.id === hit.id && item.kind === 'water') : undefined
  const fluid = water && resolveFluidSettings(water)
  const stroke = fluid?.footprint === 'stroke'
  const line = path?.centerlineMm ?? (stroke ? fluid?.centerlineMm : water?.polygonMm)
  const closed = water && !stroke
  if (!line || line.length < 2 || isLayerLocked(doc, path?.layerId ?? water?.layerId)) return handles
  const elevation = water ? getFluidSurfaceElevationMm(view, water) : path!.elevationMm
  const width = path?.widthMm ?? fluid!.widthMm
  const mid = Math.floor((line.length - 2) / 2)
  const a = line[mid], b = line[mid + 1]
  const center = midpoint(a, b)
  const normal = { x: (a.y - b.y) / (dist(a, b) || 1), y: (b.x - a.x) / (dist(a, b) || 1) }
  const editPoints = (points: PointMm[]): HandleAction => store => {
    if (path) return store.updatePath(path.id, { centerlineMm: points })
    if (stroke) return store.setTerrainFluid(water!.id, { ...water!.fluid!, centerlineMm: points })
    return store.updateTerrainArea(water!.id, { polygonMm: points })
  }
  if (space || stroke) {
    for (const [index, point] of line.entries()) {
      handles.push({ kind: 'point', key: 'point-' + index, label: '移动控制点 ' + (index + 1) + ' · 双击删除',
        point, elevation, remove: line.length > (closed ? 3 : 2) ? editPoints(line.toSpliced(index, 1)) : undefined,
        change({ from, to }) {
          const dest = shift(point, delta(from, to))
          return { text: '移动 ' + m(dist(point, dest)), action: editPoints(line.with(index, dest)) }
        } })
      if (index + 1 === line.length && !closed) continue
      const middle = midpoint(point, line[(index + 1) % line.length])
      handles.push({ kind: 'insert', key: 'insert-' + index, label: '插入控制点 ' + (index + 1), point: middle, elevation,
        activate: editPoints(line.toSpliced(index + 1, 0, middle)),
        change({ from, to }) {
          return { text: '新增控制点', action: editPoints(line.toSpliced(index + 1, 0, shift(middle, delta(from, to)))) }
        } })
    }
  }
  if (space || stroke) handles.push({ kind: 'move', key: 'line-move', label: water ? '整体移动水域' : '整体移动道路',
    point: center, elevation, offset: { x: 0, y: -32 },
    change({ from, to }) {
      const move = delta(from, to)
      return { text: '平移 ' + m(dist(from, to)),
        action: store => path ? store.movePath(path.id, move) : store.moveTerrainArea(water!.id, move) }
    } })
  if (!closed) {
    const point = shift(center, normal, width / 2)
    const offset = normalPixels(projection, point, elevation, normal, 21)
    handles.push({ kind: 'width', key: 'width', label: water ? '拖动调整河道宽度' : '拖动调整道路宽度',
      point, elevation, offset, angle: Math.atan2(offset.y, offset.x) * 180 / Math.PI,
      change({ from, to, altKey }) {
        const d = delta(from, to)
        const widthMm = clamp(quantize(width + 2 * (d.x * normal.x + d.y * normal.y), altKey ? 10 : 100),
          path ? 100 : MIN_BRUSH_WIDTH_MM, path ? Math.max(width, 20000) : MAX_BRUSH_WIDTH_MM)
        const widthPoints = water?.fluid?.widthPoints?.map(item => ({ ...item,
          widthMm: clamp(Math.round(item.widthMm * widthMm / width), MIN_BRUSH_WIDTH_MM, MAX_BRUSH_WIDTH_MM) }))
        return { text: '宽度 ' + m(widthMm), action: store => path
          ? store.updatePath(path.id, { widthMm })
          : store.setTerrainFluid(water!.id, { ...water!.fluid!, widthMm, widthPoints }) }
      } })
  }
  return handles
}
