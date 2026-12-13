import {
  clampOpeningOnWall, pointInPolygonMm, wallLengthMm, type PointMm, type RoomV2, type WallV2, type WorldViewV2,
} from '@sceneweave/core'

export const innPlan = new URL('../../../docs/reference/riverside-inn.svg', import.meta.url).href

function roomPlan(name: string, hint: string, x: number, y: number, width: number, height: number) {
  return {
    name, hint, center: { x: x + width / 2, y: y + height / 2 },
    corners: [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }],
  }
}

const rooms = [
  roomPlan('大厅', '从画布左上角向右拖 8 格、向下拖 8 格。', 0, 0, 8000, 8000),
  roomPlan('账房', '在大厅右上方紧贴东墙，拖出 4 × 4 格。', 8000, 0, 4000, 4000),
  roomPlan('库房', '从账房左下角拖到画布右下角，补齐最后 4 × 4 格。', 8000, 4000, 4000, 4000),
]

export function practiceRoomName(points: PointMm[]) {
  return rooms.find(plan => points.length === 4 && plan.corners.every(corner =>
    points.some(point => point.x === corner.x && point.y === corner.y)))?.name
}

export function publicSecretBoundaries(view: WorldViewV2) {
  const rooms = new Map(view.rooms.map(room => [room.id, room]))
  return view.walls.flatMap(wall => {
    const hidden = wall.roomIds.map(id => rooms.get(id)).find(room => room?.visibility === 'gm')
    if (!hidden || !wall.roomIds.some(id => rooms.get(id)?.visibility === 'public')) return []
    return wall.openings.filter(entry => !entry.secret || entry.revealed).map(opening => ({ wall, opening, hidden }))
  })
}

export type PracticeAction =
  | { kind: 'room'; polygonMm: PointMm[] }
  | { kind: 'visibility'; room: RoomV2; visibility: 'gm' | 'public' }
  | { kind: 'opening'; wall: WallV2; centerOffsetMm: number }
  | { kind: 'hide'; wall: WallV2; id: string }
  | { kind: 'tool'; tool: 'room' | 'door' | 'window' | 'prop' | 'select' }
  | { kind: 'preview' | 'privacy' }

function step(index: number, title: string, text: string, label: string, action: PracticeAction) {
  return { index, title, text, label, action }
}

function connection(index: number, walls: WallV2[], secret: boolean) {
  const name = secret ? '库房暗门' : '账房门'
  const hint = secret ? '大厅和库房的共墙' : '大厅和账房的共墙'
  if (!walls.length) return step(index, name, '两个房间还没共墙。用选择工具把两侧墙边拖到一起。', '调整房间', { kind: 'tool', tool: 'select' })
  const existing = walls.some(wall => wall.openings.some(o => o.kind === 'door' && (o.secret && !o.revealed) === secret))
  if (existing) return null
  for (const wall of walls) {
    const fit = clampOpeningOnWall(wall, wallLengthMm(wall) / 2, 900)
    if (fit?.widthMm === 900) return step(index, name, '用门工具点' + hint + '，也可以直接在墙上开门。',
      '开' + name, { kind: 'opening', wall, centerOffsetMm: fit.centerOffsetMm })
  }
  return step(index, name, '共墙没有足够空间。先选中已有的门窗，检查宽度和可见性。', '选择门窗', { kind: 'tool', tool: 'select' })
}

// Derive progress again after every edit, including undo, redo and changes made outside the guide.
export function innStep(view: WorldViewV2, player: WorldViewV2) {
  const placed: RoomV2[] = []
  for (const [i, plan] of rooms.entries()) {
    const room = view.rooms.find(r => pointInPolygonMm(plan.center, r.polygonMm))
    if (!room) return step(i, '画' + plan.name, plan.hint,
      '按图放置' + plan.name, { kind: 'room', polygonMm: plan.corners })
    if (placed.includes(room)) return step(i, '调整' + plan.name, '有房间占了两块位置。请拖动墙边缩小房间，或撤销重画。', '调整房间', { kind: 'tool', tool: 'select' })
    placed.push(room)
  }
  const [hall, office, stock] = placed
  const hiddenPublic = [hall, office].find(room => !player.rooms.some(r => r.id === room.id))
  if (hiddenPublic) return step(3, '公开通路', '大厅和账房需要对玩家可见。', '公开「' + hiddenPublic.name + '」',
    { kind: 'visibility', room: hiddenPublic, visibility: 'public' })
  if (stock.visibility !== 'gm') return step(3, '隐藏库房', '玩家不应看到右下角的库房和里面的货物。', '将库房设为秘密',
    { kind: 'visibility', room: stock, visibility: 'gm' })
  const risk = publicSecretBoundaries(view).find(item => item.hidden.id === stock.id)
  if (risk) return step(4, '检查库房通路', '共墙上还有对玩家可见的门窗。若有意公开，可以退出练习。', '隐藏这处门窗',
    { kind: 'hide', wall: risk.wall, id: risk.opening.id })
  const shared = (other: RoomV2) => view.walls.filter(wall => wall.roomIds.includes(hall.id) && wall.roomIds.includes(other.id))
  const door = connection(4, shared(office), false) ?? connection(5, shared(stock), true)
  if (door) return door
  const exterior = new Set(view.walls.filter(w => w.roomIds.length === 1 && w.roomIds.includes(hall.id)).map(w => w.id))
  const outside = player.walls.filter(w => exterior.has(w.id)).flatMap(w => w.openings)
  if (!outside.some(o => o.kind === 'door')) return step(6, '开正门', '选门工具，点大厅下方外墙的中段。', '使用门工具', { kind: 'tool', tool: 'door' })
  if (!outside.some(o => o.kind === 'window')) return step(7, '加一扇窗', '选窗工具，点大厅左侧的外墙。', '使用窗工具', { kind: 'tool', tool: 'window' })
  if (!player.props.some(p => !p.token && p.roomId === hall.id)) return step(8, '布置大厅', '选一套桌凳，点击大厅内部放置。按 R 可旋转。', '选用长桌双凳', { kind: 'tool', tool: 'prop' })
  if (player.floor.underlay) return step(9, '检查底图', '目前玩家也能看到底图。请核对底图上的标注。', '检查保密设置', { kind: 'privacy' })
  return step(9, '预览玩家图', '确认正门、账房门和桌凳清楚，库房和暗门看不见。可以直接下载 2D 图，也能切到 3D 查看。', '查看玩家图', { kind: 'preview' })
}
