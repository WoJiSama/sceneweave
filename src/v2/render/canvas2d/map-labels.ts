import { collectMapLabels, type BoundsMm, type MapLabelEntry, type MapLabelMode, type WorldViewV2 } from '@sceneweave/core'

interface Rect { x: number; y: number; w: number; h: number }
const priority = (label: MapLabelEntry) => label.landmark ? 4 : label.kind === 'path' ? 3 : label.name ? 2 : 1
const intersects = (a: Rect, b: Rect) => Math.abs(a.x - b.x) * 2 < a.w + b.w + 6 && Math.abs(a.y - b.y) * 2 < a.h + b.h + 5

/** Work in screen pixels inside the existing board clip. The map is already audience-filtered. */
export function drawMapLabels(ctx: CanvasRenderingContext2D, view: WorldViewV2, bounds: BoundsMm, pixel: number,
  mode: MapLabelMode, scale: number) {
  if (mode === 'none') return
  const labels = collectMapLabels(view, bounds)
  if (!labels.length) return
  const unit = pixel * scale
  const placed: Rect[] = []
  const visibleStreets = new Set<string>()
  const full = mode === 'full'
  for (const prop of view.props) if (prop.token) {
    placed.push({ x: prop.positionMm.x / unit, y: prop.positionMm.y / unit,
      w: Math.max(14, prop.sizeMm.width * (prop.scale ?? 1) / unit), h: Math.max(14, prop.sizeMm.depth * (prop.scale ?? 1) / unit) })
  }
  for (const note of view.notes) placed.push({ x: note.positionMm.x / unit, y: note.positionMm.y / unit, w: 58, h: 22 })
  ctx.save()
  ctx.scale(unit, unit)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const font = (size: number) => { ctx.font = '600 ' + size + 'px system-ui, "Microsoft YaHei", sans-serif' }
  const fits = (rect: Rect) => (rect.x - rect.w / 2) * unit >= bounds.x && (rect.y - rect.h / 2) * unit >= bounds.y
    && (rect.x + rect.w / 2) * unit <= bounds.x + bounds.width && (rect.y + rect.h / 2) * unit <= bounds.y + bounds.height
    && !placed.some(box => intersects(rect, box))
  for (const label of labels.sort((a, b) => priority(b) - priority(a))) {
    const room = label.kind === 'room'
    const span = label.spanMm / unit
    if (room && !full && !label.landmark && span < (label.name ? 19 : 31)) continue
    const short = !!label.streetId && visibleStreets.has(label.streetId)
    const addressOnly = !label.name
    const lines = Boolean(label.address && label.name && (label.landmark || full || span > 106))
    const alternatives = [label.name || label.address]
    if (short && addressOnly) {
      if (span < 76) alternatives.unshift(label.number)
      else alternatives.push(label.number)
    }
    const cx = label.positionMm.x / unit, cy = label.positionMm.y / unit
    for (let text of alternatives) {
      const chip = addressOnly && text === label.number
      const size = label.landmark ? 14 : addressOnly ? 11 : room ? 12 : 13
      font(size)
      const width = ctx.measureText(text).width
      if (width > 202) {
        const chars = Array.from(text)
        while (chars.length > 1 && ctx.measureText(chars.join('') + '…').width > 202) chars.pop()
        text = chars.join('') + '…'
      }
      let w = Math.ceil(Math.min(202, width)) + (chip ? 10 : 16)
      if (lines) {
        font(10)
        w = Math.max(w, Math.min(210, Math.ceil(ctx.measureText(label.address).width) + 14))
      }
      const h = lines ? 37 : chip ? 17 : addressOnly ? 20 : label.landmark ? 26 : 23
      const offsets = room ? [[0, 0], [0, -h * 0.6], [0, h * 0.6]] : [[0, 0], [0, -h - 4], [0, h + 4]]
      const box = offsets.map(([dx, dy]) => ({ x: cx + dx, y: cy + dy, w, h })).find(fits)
      if (!box) continue
      if (label.kind === 'path') visibleStreets.add(label.id)
      placed.push(box)
      const { x, y } = box
      const paper = addressOnly || (room && !label.landmark)
      const ink = paper ? '#302517' : '#fffae9'
      const background = paper ? '#fff4d9' : label.kind === 'terrain' ? '#22596c' : room ? '#74341e' : '#193e3c'
      const edge = paper ? '#765032' : '#ffe5af'
      ctx.beginPath()
      ctx.roundRect(x - w / 2, y - h / 2, w, h, room ? (chip ? 7 : 4) : 12)
      ctx.fillStyle = background
      ctx.fill()
      ctx.lineWidth = label.landmark ? 1.5 : 1
      ctx.strokeStyle = edge
      ctx.stroke()
      font(size)
      ctx.fillStyle = ink
      ctx.fillText(text, x, y + (lines ? -6 : 0), w - 6)
      if (lines) {
        font(10)
        ctx.fillStyle = edge
        ctx.fillText(label.address, x, y + 8, w - 8)
      }
      break
    }
  }
  ctx.restore()
}
