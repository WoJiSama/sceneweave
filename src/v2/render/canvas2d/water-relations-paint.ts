import type {
  ArtStyle2D, BoundsMm, DerivedFallV2, DerivedWaterRegionV2, DerivedWaterfrontV2, PointMm, TerrainAreaV2, WaterPolygonV2, WorldViewV2,
} from '@sceneweave/core'
import { boundsOfPlanPoints, spatialQuery } from './spatial-index2d.js'

const fragments = new WeakMap<DerivedWaterRegionV2[], Map<string, WaterPolygonV2[]>>()
const queryFalls = spatialQuery<DerivedFallV2>(fall => boundsOfPlanPoints(fall.pointsMm, fall.foamWidthMm))
const queryPiers = spatialQuery<DerivedWaterfrontV2>(pier => boundsOfPlanPoints([
  ...pier.platforms.flatMap(polygon => polygon.outerMm), ...pier.supports.map(support => support.positionMm),
], 180))

function traceRing(ctx: CanvasRenderingContext2D, ring: readonly PointMm[], close = true) {
  const first = ring[0]
  if (!first) return
  ctx.moveTo(first.x, first.y)
  for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i].x, ring[i].y)
  if (close) ctx.closePath()
}

function tracePolygons(ctx: CanvasRenderingContext2D, polygons: readonly WaterPolygonV2[]) {
  for (const { outerMm, holesMm } of polygons) {
    traceRing(ctx, outerMm)
    for (const hole of holesMm) traceRing(ctx, hole)
  }
}

/** Append only the visible source-owned polygons to the current fill/clip path. */
export function traceWaterFragment(ctx: CanvasRenderingContext2D, view: WorldViewV2, area: TerrainAreaV2): boolean | undefined {
  const water = view.derivedRelations?.waterRegions
  if (!water || area.kind !== 'water') return
  let index = fragments.get(water)
  if (!index) {
    index = new Map()
    for (const region of water) for (const fragment of region.fragments) {
      const entry = index.get(fragment.sourceId)
      if (entry) entry.push(...fragment.polygons)
      else index.set(fragment.sourceId, [...fragment.polygons])
    }
    fragments.set(water, index)
  }
  const polygons = index.get(area.id)
  if (!polygons?.length) return false
  tracePolygons(ctx, polygons)
  return true
}

const fallColors = {
  water: ['#23647a', '#edfaff'], coolant: ['#138796', '#b3fffa'], lava: ['#af311b', '#ffd08b'],
}

function paintFall(ctx: CanvasRenderingContext2D, fall: DerivedFallV2, style: ArtStyle2D, pixel: number) {
  const [dark, foam] = fallColors[fall.liquid]
  const ink = style === 'lineArt'
  ctx.beginPath()
  tracePolygons(ctx, fall.foamPolygons)
  ctx.fillStyle = ink ? 'rgba(65,86,90,0.16)' : foam
  ctx.globalAlpha = ink ? 1 : .31
  ctx.fill()
  ctx.globalAlpha = 1
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  traceRing(ctx, fall.pointsMm, false)
  ctx.strokeStyle = ink ? '#4a5050' : dark
  ctx.lineWidth = Math.max(4 * pixel, 59)
  ctx.stroke()
  ctx.strokeStyle = ink ? '#fcfcf5' : foam
  ctx.lineWidth = Math.max(1.5 * pixel, 25)
  ctx.stroke()
  if (pixel >= 120) return
  ctx.save()
  ctx.beginPath()
  tracePolygons(ctx, fall.foamPolygons)
  ctx.clip()
  ctx.beginPath()
  for (let i = 1; i < fall.pointsMm.length; i++) {
    const a = fall.pointsMm[i - 1], b = fall.pointsMm[i]
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
    if (length < 180) continue
    const nx = dy / length, ny = -dx / length
    const step = Math.max(430, 12 * pixel)
    const count = Math.min(96, Math.max(1, Math.floor(length / step)))
    const reach = Math.min(fall.foamWidthMm * .82, Math.max(100, 4.4 * pixel))
    for (let n = 0; n < count; n++) {
      const t = (n + .5) / count, x = a.x + dx * t + nx * reach, y = a.y + dy * t + ny * reach
      const half = Math.min(57, reach * .46)
      ctx.moveTo(x - nx * reach * .66 - ny * half, y - ny * reach * .66 + nx * half)
      ctx.lineTo(x, y)
      ctx.lineTo(x - nx * reach * .66 + ny * half, y - ny * reach * .66 - nx * half)
    }
  }
  ctx.stroke()
  ctx.restore()
}

function paintWaterfront(ctx: CanvasRenderingContext2D, pier: DerivedWaterfrontV2, style: ArtStyle2D, pixel: number) {
  const ink = style === 'lineArt'
  ctx.beginPath()
  tracePolygons(ctx, pier.platforms)
  ctx.fillStyle = ink ? '#f1ede0' : style === 'tea' ? '#bca17a' : '#b3936f'
  ctx.fill()
  ctx.strokeStyle = ink ? '#4a433d' : '#66533e'
  ctx.lineWidth = Math.max(1.2 * pixel, 27)
  ctx.stroke()
  if (pier.steps?.length) {
    ctx.beginPath()
    tracePolygons(ctx, pier.steps.map(step => step.polygon))
    ctx.fillStyle = ink ? '#e0d7c6' : '#c7a579'
    ctx.fill()
    ctx.stroke()
  }
  ctx.beginPath()
  for (const rail of pier.rails) traceRing(ctx, [rail.startMm, rail.endMm], false)
  ctx.lineWidth = Math.max(2.6 * pixel, 56)
  ctx.stroke()
  ctx.beginPath()
  for (const opening of pier.entrances) traceRing(ctx, [opening.startMm, opening.endMm], false)
  ctx.strokeStyle = ink ? '#8b7f6b' : '#e4be8b'
  ctx.lineWidth = Math.max(1.4 * pixel, 45)
  ctx.stroke()
  if (pixel > 125) return
  ctx.beginPath()
  for (const { positionMm: { x, y }, sizeMm } of pier.supports) {
    const r = Math.max(sizeMm / 2, pixel * 1.2)
    ctx.moveTo(x + r, y)
    ctx.arc(x, y, r, 0, Math.PI * 2)
  }
  ctx.fillStyle = ink ? '#625b51' : '#6e523b'
  ctx.fill()
}

export function drawWaterRelations2D(ctx: CanvasRenderingContext2D, view: WorldViewV2, style: ArtStyle2D, pixel: number, visible: BoundsMm) {
  const { falls, waterfronts } = view.derivedRelations ?? {}
  if (!falls?.length && !waterfronts?.length) return
  ctx.save()
  for (const fall of falls ? queryFalls(falls, visible, 6 * pixel) : []) paintFall(ctx, fall, style, pixel)
  for (const pier of waterfronts ? queryPiers(waterfronts, visible, 6 * pixel) : []) paintWaterfront(ctx, pier, style, pixel)
  ctx.restore()
}
