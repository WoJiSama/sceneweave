import { measurePathDeckMm } from '@sceneweave/core'
import type { BoundsMm, PathV2, PointMm, WorldViewV2 } from '@sceneweave/core'
import { queryPaths, queryRooms, queryWalls, visibleLayerView2D } from './renderer2d.js'
import type { Viewport2D } from './renderer2d.js'

export interface OnionSkinConfig2D {
  view: WorldViewV2
  label: string
  direction: 'below' | 'above'
}

interface Palette {
  stroke: string
  fill: string
  subtle: string
  badgeBg: string
  badgeText: string
  dash: number[]
}

function onionPalette(direction: OnionSkinConfig2D['direction'], pixel: number): Palette {
  if (direction === 'below') {
    return {
      stroke: 'rgba(42, 118, 134, 0.34)',
      fill: 'rgba(42, 118, 134, 0.06)',
      subtle: 'rgba(42, 118, 134, 0.22)',
      badgeBg: 'rgba(28, 76, 88, 0.72)',
      badgeText: '#d7f3f7',
      dash: [7 * pixel, 4 * pixel],
    }
  }
  return {
    stroke: 'rgba(176, 112, 42, 0.34)',
    fill: 'rgba(176, 112, 42, 0.06)',
    subtle: 'rgba(176, 112, 42, 0.22)',
    badgeBg: 'rgba(120, 74, 26, 0.72)',
    badgeText: '#fdebd0',
    dash: [6 * pixel, 4 * pixel],
  }
}

function tracePoly(ctx: CanvasRenderingContext2D, points: readonly PointMm[], close = false): void {
  if (!points.length) return
  ctx.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
  if (close) ctx.closePath()
}

function wallSolidIntervals(
  wall: WorldViewV2['walls'][number],
  length: number,
): { intervals: number[]; openings: { start: number; end: number; kind: string }[] } {
  const openings = wall.openings
    .map(opening => ({
      start: Math.max(0, opening.centerOffsetMm - opening.widthMm / 2),
      end: Math.min(length, opening.centerOffsetMm + opening.widthMm / 2),
      kind: opening.kind,
    }))
    .filter(opening => opening.end > opening.start)
    .sort((a, b) => a.start - b.start)

  const intervals: number[] = []
  let cursor = 0
  for (const opening of openings) {
    if (opening.start > cursor) {
      intervals.push(cursor, opening.start)
    }
    if (opening.end > cursor) cursor = opening.end
  }
  if (cursor < length) {
    intervals.push(cursor, length)
  }
  return { intervals, openings }
}

function drawBadge(ctx: CanvasRenderingContext2D, x: number, y: number, label: string, palette: Palette, pixel: number): void {
  const text = label.trim()
  if (!text) return
  const fontSize = 10 * pixel
  ctx.save()
  ctx.setLineDash([])
  ctx.font = `600 ${fontSize}px system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const textWidth = ctx.measureText(text).width
  const padX = 5 * pixel
  const pillW = textWidth + padX * 2
  const pillH = 15 * pixel
  const r = pillH / 2
  ctx.fillStyle = palette.badgeBg
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x - pillW / 2, y - pillH / 2, pillW, pillH, r)
  } else {
    ctx.rect(x - pillW / 2, y - pillH / 2, pillW, pillH)
  }
  ctx.fill()
  ctx.strokeStyle = palette.stroke
  ctx.lineWidth = Math.max(pixel, 0.75 * pixel)
  ctx.stroke()
  ctx.fillStyle = palette.badgeText
  ctx.fillText(text, x, y + 0.3 * pixel)
  ctx.restore()
}

function drawInclinedGuide(
  ctx: CanvasRenderingContext2D,
  path: PathV2,
  palette: Palette,
  label: string,
  pixel: number,
  isAbove: boolean,
): void {
  const deck = measurePathDeckMm(path)
  if (!deck || deck.corners.length < 2) {
    if (path.centerlineMm.length >= 2) {
      ctx.beginPath()
      tracePoly(ctx, path.centerlineMm)
      ctx.strokeStyle = palette.stroke
      ctx.lineWidth = Math.max(1.5 * pixel, path.widthMm * 0.15)
      ctx.setLineDash(palette.dash)
      ctx.stroke()
      ctx.setLineDash([])
    }
    return
  }

  let badgeX = 0
  let badgeY = 0
  let totalLen = 0

  for (let i = 1; i < deck.corners.length; i++) {
    const start = deck.corners[i - 1]
    const end = deck.corners[i]
    const quad = [start.left, end.left, end.right, start.right]

    ctx.beginPath()
    tracePoly(ctx, quad, true)
    ctx.fillStyle = palette.fill
    ctx.fill()
    ctx.strokeStyle = palette.stroke
    ctx.lineWidth = Math.max(1.25 * pixel, 18)
    ctx.setLineDash(isAbove ? palette.dash : [])
    ctx.stroke()

    const sx = (start.left.x + start.right.x) / 2
    const sy = (start.left.y + start.right.y) / 2
    const ex = (end.left.x + end.right.x) / 2
    const ey = (end.left.y + end.right.y) / 2
    const segLen = Math.hypot(ex - sx, ey - sy)
    if (segLen > 1) {
      if (path.kind === 'stairs') {
        const steps = Math.max(2, Math.min(48, Math.round(segLen / 300)))
        ctx.beginPath()
        for (let s = 1; s < steps; s++) {
          const t = s / steps
          const lx = start.left.x + (end.left.x - start.left.x) * t
          const ly = start.left.y + (end.left.y - start.left.y) * t
          const rx = start.right.x + (end.right.x - start.right.x) * t
          const ry = start.right.y + (end.right.y - start.right.y) * t
          ctx.moveTo(lx, ly)
          ctx.lineTo(rx, ry)
        }
        ctx.strokeStyle = palette.subtle
        ctx.lineWidth = Math.max(pixel, 10)
        ctx.setLineDash([])
        ctx.stroke()
      } else {
        // Ramp directional centerline + chevron arrow
        const ux = (ex - sx) / segLen
        const uy = (ey - sy) / segLen
        const nx = -uy
        const ny = ux
        const halfWidth = Math.hypot(start.right.x - start.left.x, start.right.y - start.left.y) / 2
        const arrowSize = Math.min(halfWidth * 0.45, Math.max(140, 6 * pixel))
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.lineTo(ex, ey)
        const mx = (sx + ex) / 2
        const my = (sy + ey) / 2
        ctx.moveTo(mx - ux * arrowSize + nx * arrowSize * 0.7, my - uy * arrowSize + ny * arrowSize * 0.7)
        ctx.lineTo(mx + ux * arrowSize * 0.4, my + uy * arrowSize * 0.4)
        ctx.lineTo(mx - ux * arrowSize - nx * arrowSize * 0.7, my - uy * arrowSize - ny * arrowSize * 0.7)
        ctx.strokeStyle = palette.subtle
        ctx.lineWidth = Math.max(1.2 * pixel, 12)
        ctx.setLineDash([])
        ctx.stroke()
      }
      badgeX += ((sx + ex) / 2) * segLen
      badgeY += ((sy + ey) / 2) * segLen
      totalLen += segLen
    }
  }

  ctx.setLineDash([])
  if (totalLen > 0 && label.trim()) {
    drawBadge(ctx, badgeX / totalLen, badgeY / totalLen, label, palette, pixel)
  }
}

/**
 * Draws a translucent cross-floor blueprint guide (walls with opening gaps, room outlines,
 * stairs/ramps with hatching, and floor badge pill) in world-mm coordinates.
 * Callers must pass an already audience-filtered reference WorldViewV2.
 */
export function drawOnionSkin2D(
  ctx: CanvasRenderingContext2D,
  config: OnionSkinConfig2D,
  viewport: Viewport2D,
): void {
  const { centerMm, zoomPxPerM, widthPx, heightPx } = viewport
  if (![zoomPxPerM, widthPx, heightPx].every(value => Number.isFinite(value) && value > 0)) return
  const pixel = 1000 / zoomPxPerM
  const margin = Math.max(250, 20 * pixel)
  const visible: BoundsMm = {
    x: centerMm.x - (widthPx * pixel) / 2,
    y: centerMm.y - (heightPx * pixel) / 2,
    width: widthPx * pixel,
    height: heightPx * pixel,
  }
  const refView = visibleLayerView2D(config.view)
  const isAbove = config.direction === 'above'
  const palette = onionPalette(config.direction, pixel)

  ctx.save()
  try {
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.lineCap = 'butt'
    ctx.lineJoin = 'round'

    // 1. Room polygon outlines
    const rooms = queryRooms(refView.rooms, visible, margin)
    if (rooms.length) {
      ctx.strokeStyle = palette.stroke
      ctx.fillStyle = palette.fill
      ctx.lineWidth = Math.max(1.25 * pixel, 18)
      ctx.setLineDash(palette.dash)
      for (const room of rooms) {
        if (room.polygonMm.length < 3) continue
        ctx.beginPath()
        tracePoly(ctx, room.polygonMm, true)
        ctx.fill()
        ctx.stroke()
      }
      ctx.setLineDash([])
    }

    // 2. Stairs and ramps with hatching and floor badge pill
    const paths = queryPaths(refView.paths, visible, margin)
    for (const path of paths) {
      if (path.kind !== 'stairs' && path.kind !== 'ramp') continue
      drawInclinedGuide(ctx, path, palette, config.label, pixel, isAbove)
    }

    // 3. Walls with door/window gaps
    const walls = queryWalls(refView.walls, visible, margin)
    if (walls.length) {
      for (const wall of walls) {
        const dx = wall.endMm.x - wall.startMm.x
        const dy = wall.endMm.y - wall.startMm.y
        const len = Math.hypot(dx, dy)
        if (len <= 0) continue
        const ux = dx / len
        const uy = dy / len
        const nx = -uy
        const ny = ux
        const halfT = Math.max(wall.thicknessMm / 2, 1.1 * pixel)
        const { intervals, openings } = wallSolidIntervals(wall, len)

        // Solid wall intervals (cool teal for below, dashed amber for above)
        for (let i = 0; i < intervals.length; i += 2) {
          const s = intervals[i]
          const e = intervals[i + 1]
          const sx = wall.startMm.x + ux * s
          const sy = wall.startMm.y + uy * s
          const ex = wall.startMm.x + ux * e
          const ey = wall.startMm.y + uy * e

          ctx.fillStyle = palette.fill
          ctx.beginPath()
          ctx.moveTo(sx + nx * halfT, sy + ny * halfT)
          ctx.lineTo(ex + nx * halfT, ey + ny * halfT)
          ctx.lineTo(ex - nx * halfT, ey - ny * halfT)
          ctx.lineTo(sx - nx * halfT, sy - ny * halfT)
          ctx.closePath()
          ctx.fill()

          ctx.strokeStyle = palette.stroke
          ctx.lineWidth = Math.max(1.75 * pixel, Math.min(wall.thicknessMm * 0.22, 48))
          ctx.setLineDash(isAbove ? palette.dash : [])
          ctx.beginPath()
          ctx.moveTo(sx, sy)
          ctx.lineTo(ex, ey)
          ctx.stroke()
        }

        // Subtle opening gap ticks & window centerline
        if (openings.length) {
          ctx.strokeStyle = palette.subtle
          ctx.lineWidth = Math.max(pixel, 10)
          ctx.setLineDash([3 * pixel, 3 * pixel])
          for (const opening of openings) {
            const sx = wall.startMm.x + ux * opening.start
            const sy = wall.startMm.y + uy * opening.start
            const ex = wall.startMm.x + ux * opening.end
            const ey = wall.startMm.y + uy * opening.end
            ctx.beginPath()
            // Jamb ticks
            ctx.moveTo(sx + nx * halfT, sy + ny * halfT)
            ctx.lineTo(sx - nx * halfT, sy - ny * halfT)
            ctx.moveTo(ex + nx * halfT, ey + ny * halfT)
            ctx.lineTo(ex - nx * halfT, ey - ny * halfT)
            if (opening.kind === 'window') {
              ctx.moveTo(sx, sy)
              ctx.lineTo(ex, ey)
            }
            ctx.stroke()
          }
          ctx.setLineDash([])
        }
      }
    }
  } finally {
    ctx.restore()
  }
}
