import {
  collectMapLabels,
  resolveCartographyStyleId,
  type BoundsMm,
  type CartographyStyleId,
  type MapLabelEntry,
  type MapLabelMode,
  type WorldViewV2,
} from '@sceneweave/core'
import { drawCurvedMapText2D } from './curved-lettering.js'

interface Rect { x: number; y: number; w: number; h: number }
const priority = (label: MapLabelEntry) => label.landmark ? 4 : label.kind === 'path' ? 3 : label.name ? 2 : 1
const intersects = (a: Rect, b: Rect) => Math.abs(a.x - b.x) * 2 < a.w + b.w + 6 && Math.abs(a.y - b.y) * 2 < a.h + b.h + 5

function pillPalette(
  styleId: CartographyStyleId,
  kind: MapLabelEntry['kind'],
  paper: boolean,
): { ink: string; background: string; edge: string } {
  if (styleId === 'line-art') {
    return paper
      ? { ink: '#22201d', background: '#ffffff', edge: '#46423c' }
      : { ink: '#ffffff', background: '#262421', edge: '#1e1c1a' }
  }
  if (styleId === 'cartoon-storybook') {
    if (paper) return { ink: '#352534', background: '#fff6de', edge: '#7a5262' }
    if (kind === 'terrain') return { ink: '#fffaf0', background: '#2d708a', edge: '#f5dc9f' }
    if (kind === 'room') return { ink: '#fffaf0', background: '#8a3a48', edge: '#fde3aa' }
    return { ink: '#fffaf0', background: '#285c56', edge: '#f7e0a6' }
  }
  if (styleId === 'pen-parchment') {
    if (paper) return { ink: '#2f2317', background: '#f5ead0', edge: '#6d4e31' }
    if (kind === 'terrain') return { ink: '#fcf5e3', background: '#2c5b68', edge: '#e8d09f' }
    if (kind === 'room') return { ink: '#fcf5e3', background: '#683622', edge: '#edd4a2' }
    return { ink: '#fcf5e3', background: '#26433e', edge: '#e8cfa0' }
  }
  // medieval-illustrated
  if (paper) return { ink: '#302517', background: '#f9efd4', edge: '#765032' }
  if (kind === 'terrain') return { ink: '#fffae9', background: '#22596c', edge: '#ffe5af' }
  if (kind === 'room') return { ink: '#fffae9', background: '#74341e', edge: '#ffe5af' }
  return { ink: '#fffae9', background: '#193e3c', edge: '#ffe5af' }
}

/** Work in screen pixels inside the existing board clip. The map is already audience-filtered. */
export function drawMapLabels(ctx: CanvasRenderingContext2D, view: WorldViewV2, bounds: BoundsMm, pixel: number,
  mode: MapLabelMode, scale: number) {
  if (mode === 'none') return
  const labels = collectMapLabels(view, bounds)
  if (!labels.length) return
  const styleId = resolveCartographyStyleId(view.packId, view.environment.artStyle2D)
  const unit = pixel * scale
  const placed: Rect[] = []
  const visibleStreets = new Set<string>()
  const full = mode === 'full'
  for (const prop of view.props) if (prop.token) {
    placed.push({ x: prop.positionMm.x / unit, y: prop.positionMm.y / unit,
      w: Math.max(14, prop.sizeMm.width * (prop.scale ?? 1) / unit), h: Math.max(14, prop.sizeMm.depth * (prop.scale ?? 1) / unit) })
  }
  for (const note of view.notes) placed.push({ x: note.positionMm.x / unit, y: note.positionMm.y / unit, w: 58, h: 22 })

  const sorted = [...labels].sort((a, b) => priority(b) - priority(a))
  const remaining: MapLabelEntry[] = []

  // First pass: render named roads and rivers as smooth curved cartographic lettering in world-mm space.
  for (const label of sorted) {
    if (label.name && label.curveMm && label.curveMm.length >= 2) {
      const ok = drawCurvedMapText2D(ctx, label.name, label.curveMm, {
        styleId,
        labelStyle: label.isWater ? 'river' : 'road',
        isWater: label.isWater,
        pixel: unit,
      })
      if (ok) {
        visibleStreets.add(label.id)
        const approxW = Math.min(200, Math.max(36, Array.from(label.name).length * 11))
        placed.push({ x: label.positionMm.x / unit, y: label.positionMm.y / unit, w: approxW, h: 18 })
        continue
      }
    }
    remaining.push(label)
  }

  if (!remaining.length) return

  ctx.save()
  ctx.scale(unit, unit)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const font = (size: number) => {
    ctx.font = '600 ' + size + 'px ' + (styleId === 'line-art' ? 'system-ui, "Microsoft YaHei", sans-serif' : 'Georgia, "Songti SC", "Microsoft YaHei", serif')
  }
  const fits = (rect: Rect) => (rect.x - rect.w / 2) * unit >= bounds.x && (rect.y - rect.h / 2) * unit >= bounds.y
    && (rect.x + rect.w / 2) * unit <= bounds.x + bounds.width && (rect.y + rect.h / 2) * unit <= bounds.y + bounds.height
    && !placed.some(box => intersects(rect, box))
  for (const label of remaining) {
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
      const { ink, background, edge } = pillPalette(styleId, label.kind, paper)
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
