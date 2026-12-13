import type { BoundsMm, FrontageV2, PointMm, PropV2, RoofMaterialKind, TownRoofTone } from '@sceneweave/core'
import type { StreetLot } from '@sceneweave/generators'
import type { CanvasOverlayDrawContextV2 } from '@sceneweave/render-canvas2d'

const roofColors: Record<RoofMaterialKind, string> = {
  terracotta: '#b95638', slate: '#496379', 'wood-shingle': '#89664c', thatch: '#b68341', stone: '#727570',
}

export const terraceNames = {
  open: '石板平台', garden: '屋顶花园', stairs: '楼梯间', planters: '沿栏花槽',
} as const satisfies Record<NonNullable<FrontageV2['terrace']>, string>

export const townTones = {
  clay: ['陶红', '#bf5a47'], ochre: ['杏橙', '#d79556'], slate: ['蓝灰', '#627f9e'],
  teal: ['青碧', '#4e9b99'], sage: ['苔绿', '#739368'], plum: ['藤紫', '#a28ab7'],
} as const satisfies Record<TownRoofTone, readonly [string, string]>

export function sceneryFrame(points: readonly PointMm[], margin: number): BoundsMm {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const p of points) {
    left = Math.min(left, p.x)
    top = Math.min(top, p.y)
    right = Math.max(right, p.x)
    bottom = Math.max(bottom, p.y)
  }
  return { x: left - margin, y: top - margin, width: right - left + margin * 2, height: bottom - top + margin * 2 }
}

function line(ctx: CanvasRenderingContext2D, a: PointMm, b: PointMm, color: string, width: number) {
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(b.x, b.y)
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.stroke()
}

function outline(ctx: CanvasRenderingContext2D, points: PointMm[]) {
  ctx.beginPath()
  ctx.moveTo(points[0].x, points[0].y)
  for (const p of points.slice(1)) ctx.lineTo(p.x, p.y)
  ctx.closePath()
}

/** Preview the planner's exact footprints. The eaves and walls remain editable world geometry after placement. */
export function drawStreetPreview({ ctx, worldToScreen, zoomPxPerM, view }: CanvasOverlayDrawContextV2,
  lots: readonly StreetLot[], selected: StreetLot | undefined, pinned: readonly StreetLot[], hideNumbers = false) {
  if (view.audience !== 'gm') return
  const fixed = new Set(pinned.map(item => item.key))
  ctx.lineJoin = 'round'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = 'bold 12px system-ui'
  lots.forEach((house, index) => {
    const points = house.room.polygonMm.map(worldToScreen)
    const active = house === selected
    const locked = fixed.has(house.key)
    const bounds = sceneryFrame(points, 0)
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2
    outline(ctx, points)
    const terraceColor = house.frontage?.terrace === 'garden' ? '#869a63' : '#cabb9d'
    ctx.fillStyle = house.frontage && view.packId === 'fantasy-medieval'
      ? house.roof.style === 'flat' ? terraceColor : townTones[house.frontage.roofTone][1]
      : roofColors[house.roof.material]
    ctx.fill()
    ctx.strokeStyle = active ? '#ffda78' : locked ? '#99e9c2' : '#3c2c23'
    ctx.lineWidth = active ? 4 : 2
    ctx.stroke()
    if (house.frontage && house.roof.style === 'flat') {
      ctx.save()
      outline(ctx, points.map(p => ({ x: x + (p.x - x) * .84, y: y + (p.y - y) * .84 })))
      ctx.setLineDash([3, 2])
      ctx.lineWidth = 1.5
      ctx.strokeStyle = '#463a31'
      ctx.stroke()
      ctx.restore()
    }
    if (house.roof.style !== 'flat' && house.roof.style !== 'none') {
      ctx.save()
      const [a, b, c] = house.room.polygonMm
      const dx = b.x - a.x, dy = b.y - a.y
      const width = Math.hypot(dx, dy), depth = Math.hypot(c.x - b.x, c.y - b.y)
      const axis = (Math.abs(dx) === Math.abs(dy) ? dx * dy > 0 : Math.abs(dx) > Math.abs(dy)) ? 'x' : 'y'
      const along = house.roof.ridgeAxis === 'auto' ? width >= depth : house.roof.ridgeAxis === axis
      const [p, q, r, s] = along ? points : [...points.slice(1), points[0]]
      const start = { x: (s.x + p.x) / 2, y: (s.y + p.y) / 2 }
      const end = { x: (q.x + r.x) / 2, y: (q.y + r.y) / 2 }
      const inset = house.roof.style === 'hip' ? house.frontage ? .5 : .5 * Math.min(width, depth) / Math.max(width, depth) : 0
      const left = { x: start.x + inset * (end.x - start.x), y: start.y + inset * (end.y - start.y) }
      const right = { x: end.x + inset * (start.x - end.x), y: end.y + inset * (start.y - end.y) }
      outline(ctx, [left, right, r, s])
      ctx.fillStyle = '#20191542'
      ctx.fill()
      line(ctx, left, right, '#ffeec78c', 1.5)
      if (inset) {
        for (const corner of [p, s]) line(ctx, corner, left, '#ffeec78c', 1)
        for (const corner of [q, r]) line(ctx, corner, right, '#ffeec78c', 1)
      }
      ctx.restore()
    }
    for (const opening of house.openings) {
      const p = points[opening.edgeIndex], q = points[(opening.edgeIndex + 1) % points.length]
      const length = Math.hypot(p.x - q.x, p.y - q.y)
      const at = (offsetMm: number) => {
        const t = offsetMm * zoomPxPerM / 1000 / length
        return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }
      }
      const door = opening.kind === 'door'
      line(ctx, at(opening.centerOffsetMm - opening.widthMm / 2), at(opening.centerOffsetMm + opening.widthMm / 2),
        door ? '#ffdc83' : '#c0e5ed', door ? 6 : 2.5)
    }
    if (!hideNumbers && (Math.min(bounds.width, bounds.height) > 24 || active)) {
      const label = (locked ? '◆ ' : '') + (index + 1)
      ctx.fillStyle = active ? '#ffda78' : '#211912ce'
      const w = Math.max(20, ctx.measureText(label).width + 10)
      ctx.beginPath()
      ctx.roundRect(x - w / 2, y - 10, w, 20, 6)
      ctx.fill()
      ctx.fillStyle = active ? '#352719' : '#fff6da'
      ctx.fillText(label, x, y + .5)
    }
  })
}

export function drawWoodlandPreview({ ctx, worldToScreen, zoomPxPerM, view }: CanvasOverlayDrawContextV2,
  boundary: PointMm[], trees: readonly Omit<PropV2, 'id'>[]) {
  if (view.audience !== 'gm') return
  outline(ctx, boundary.map(worldToScreen))
  ctx.fillStyle = '#84bd7930'
  ctx.fill()
  ctx.strokeStyle = '#ffdf95'
  ctx.lineWidth = 2
  ctx.stroke()
  for (const tree of trees) {
    const p = worldToScreen(tree.positionMm)
    const r = Math.max(.7, tree.sizeMm.width * (tree.scale ?? 1) * zoomPxPerM / 2000)
    const conifer = tree.category === 'pine-tree'
    ctx.beginPath()
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
    ctx.fillStyle = conifer ? '#194740' : '#47632d'
    ctx.fill()
    if (r < 2) continue
    ctx.beginPath()
    ctx.arc(p.x - r * .13, p.y - r * .14, r * .73, 0, Math.PI * 2)
    ctx.fillStyle = conifer ? '#49916c' : '#91b856'
    ctx.fill()
  }
}
