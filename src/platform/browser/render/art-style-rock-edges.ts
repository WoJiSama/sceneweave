import polygonClipping, { type MultiPolygon } from 'polygon-clipping'
import { pointInPolygon } from '../../../shared/geometry/geometry.js'
import type { BoundsMm, PointMm } from '../../../shared/model/scene.js'
import { checkCancelled } from '../../../shared/ports/resources.js'
import type { excavationFloor } from '../../../shared/projection/excavation.js'
import { playerMaskContains, playerMaskPolygons } from '../../../shared/projection/player-mask.js'
import type { ProjectedSurface, Projection } from '../../../shared/projection/types.js'
import type { ActiveArtStyle } from '../../../shared/visual/art-style.js'
import { explorationMaterialId, explorationPalette } from '../../../shared/visual/exploration-art.js'
import { pointsBounds } from './geometry.js'

const coordinates = (points: PointMm[]): [number, number][] => points.map(({ x, y }) => [x, y])
const toPolygons = (surface: ProjectedSurface): MultiPolygon => surface.regionsMm
  ? surface.regionsMm.map(({ outerMm, holesMm }) => [coordinates(outerMm), ...holesMm.map(coordinates)])
  : [[coordinates(surface.points)]]

function variation(x: number, y: number, salt: number): number {
  const seed = Math.imul(Math.round(x), 374761393) ^ Math.imul(Math.round(y), 668265263) ^ Math.imul(salt, 1442695041)
  return (Math.imul(seed ^ (seed >>> 13), 1274126177) >>> 8) / 0x1000000
}

function outsideBounds(a: PointMm, b: PointMm, bounds: BoundsMm, padding: number): boolean {
  return Math.max(a.x, b.x) < bounds.x - padding || Math.min(a.x, b.x) > bounds.x + bounds.width + padding
    || Math.max(a.y, b.y) < bounds.y - padding || Math.min(a.y, b.y) > bounds.y + bounds.height + padding
}

/** Hand-drawn strokes follow the actual exterior of joined, audience-visible floors. */
export function paintHandDrawnRockEdges(ctx: CanvasRenderingContext2D, projection: Projection,
  excavation: NonNullable<ReturnType<typeof excavationFloor>>, look: ActiveArtStyle, signal?: AbortSignal): void {
  const strength = look.parameters.strength * look.parameters.ink / 10000
  if (!strength) return
  const { finish, surfaces } = excavation
  const cuts = [...surfaces, ...projection.rooms].flatMap(toPolygons)
  if (!cuts.length) return
  const openings = polygonClipping.union(cuts)
  const masks = projection.audience === 'player' ? projection.masks : []
  const maskPolygons = playerMaskPolygons(masks, projection.maskPublicRooms)
  const visible = maskPolygons.length ? polygonClipping.difference(openings, maskPolygons) : openings
  const { bounds } = projection
  const outside = new Path2D()
  outside.rect(bounds.x - 1, bounds.y - 1, bounds.width + 2, bounds.height + 2)
  for (const polygon of visible) for (const ring of polygon) {
    outside.moveTo(...ring[0])
    for (const vertex of ring.slice(1)) outside.lineTo(...vertex)
    outside.closePath()
  }
  // Derive strokes from floor edges before masking. Cuts made by the secret
  // cover cannot supply a new contour or move the phase of visible strokes.
  const edges = openings.flatMap(polygon => polygon.flatMap(ring => ring.slice(1).map(([x, y], index) => {
    const [ax, ay] = ring[index]
    return { a: { x: ax, y: ay }, b: { x, y }, length: Math.hypot(x - ax, y - ay) }
  })))
  const looseRockIds = new Set([explorationMaterialId(finish, 'cave'), explorationMaterialId(finish, 'mud')])
  const looseRock = surfaces.filter(area => area.style && looseRockIds.has(area.style.base.materialRef.id))
    .map(area => ({ points: area.points, bounds: pointsBounds(area.points) }))
  const hatch = new Path2D(), cross = new Path2D(), flecks = new Path2D(), dust = new Path2D()
  // Keep the amount of brushwork bounded as the total excavation grows.
  const spacing = Math.max(112, edges.reduce((sum, edge) => sum + edge.length, 0) / 4800)
  for (const { a, b, length } of edges) {
    checkCancelled(signal)
    if (!length || outsideBounds(a, b, bounds, 1200)) continue
    const tx = (b.x - a.x) / length, ty = (b.y - a.y) / length
    // The unexcavated side is on the right of each directed ring segment.
    const at = (station: number, offset: number): PointMm => ({ x: a.x + tx * station + ty * offset, y: a.y + ty * station - tx * offset })
    const count = Math.round(length / spacing)
    for (let i = 0; i < count; i++) {
      const station = (i + .5) * length / count, p = at(station, 0)
      if (outsideBounds(p, p, bounds, 1200) || playerMaskContains(at(station, -1), masks, projection.maskPublicRooms)) continue
      const sample = (salt: number) => variation(p.x, p.y, salt)
      const inside = at(station, -24)
      const natural = looseRock.some(rock => !outsideBounds(inside, inside, rock.bounds, 0) && pointInPolygon(inside, rock.points))
      if (natural) {
        for (let row = 0; row < 6; row++) {
          const dot = at(station + (sample(row + 10) - .5) * 165, 110 + row * 143 + sample(row + 20) * 155)
          const radius = (13 + sample(row + 30) * 14) * (1 - row * .075)
          const path = row < 3 ? flecks : dust
          path.moveTo(dot.x + radius, dot.y)
          path.arc(dot.x, dot.y, radius, 0, 2 * Math.PI)
        }
        continue
      }
      const lean = Math.floor((p.x + p.y) / 740) % 2 === 0 ? 1 : -1
      const start = at(station, 118 + sample(0) * 108), reach = 370 + sample(1) * 480
      const end = at(station + lean * reach * (.44 + sample(2) * .38), reach)
      hatch.moveTo(start.x, start.y)
      hatch.quadraticCurveTo((start.x + end.x) / 2 + ty * 19, (start.y + end.y) / 2 - tx * 19, end.x, end.y)
      if (sample(3) > .28) {
        const start = at(station + 260 * lean, reach * .46), end = at(station - 130 * lean, reach + sample(4) * 180)
        cross.moveTo(start.x, start.y)
        cross.lineTo(end.x, end.y)
      }
    }
  }
  const tone = explorationPalette[finish]
  ctx.save()
  ctx.clip(outside, 'evenodd')
  ctx.lineCap = 'round'
  ctx.strokeStyle = ctx.fillStyle = finish === 'ink' ? tone.ink : tone.edge
  ctx.lineWidth = 27; ctx.globalAlpha = strength * .69; ctx.stroke(hatch); ctx.fill(flecks)
  ctx.lineWidth = 21; ctx.globalAlpha = strength * .44; ctx.stroke(cross); ctx.fill(dust)
  ctx.restore()
}
