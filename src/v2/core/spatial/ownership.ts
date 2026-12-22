import { onRingBoundary, pointInPolygonMm } from './privacy.js'
import type { Id, PointMm, TerrainExcavationV2, WorldDocumentV2 } from '../world.js'

/** The arch varies perpendicular to the tunnel. The mesh clips at these same knots. */
export function excavationArchProfile(cavity: TerrainExcavationV2) {
  if (cavity.ceiling?.kind !== 'arch') return
  const direction = cavity.ceiling.axisDeg * Math.PI / 180
  const nx = -Math.sin(direction)
  const ny = Math.cos(direction)
  let min = Infinity
  let max = -Infinity
  for (const p of cavity.polygonMm) {
    const t = nx * p.x + ny * p.y
    min = Math.min(min, t)
    max = Math.max(max, t)
  }
  if (max <= min) return
  const segments = max - min > 12_000 ? 32 : 16
  return { nx, ny, min, max, segments }
}

/** Natural rock adds surface detail only. No displacement of the collision surface. */
export function excavationTopMm(cavity: TerrainExcavationV2, point: PointMm): number {
  const spring = cavity.bottomElevationMm + cavity.clearHeightMm
  if (cavity.ceiling?.kind !== 'arch') return spring
  const profile = excavationArchProfile(cavity)
  if (!profile) return spring
  const { nx, ny, min, max, segments } = profile
  const t = Math.max(0, Math.min(1, (nx * point.x + ny * point.y - min) / (max - min))) * segments
  const k = Math.min(Math.floor(t), segments - 1)
  const sample = (i: number) => Math.sqrt(Math.max(0, 1 - (2 * i / segments - 1) ** 2))
  return spring + cavity.ceiling.riseMm * (sample(k) * (1 - (t - k)) + sample(k + 1) * (t - k))
}

/** Test the open intervals cut by polygon edges too. Checking only vertices
 * would admit a room spanning an unexcavated notch of a concave tunnel. */
export function footprintInside(points: readonly PointMm[], ring: PointMm[], closed = true): boolean {
  const covers = (p: PointMm) => pointInPolygonMm(p, ring) || onRingBoundary(p, ring)
  if (!points.length || !points.every(covers)) return false
  if (points.length < 2) return true
  for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
    const a = points[i], b = points[(i + 1) % points.length]
    const dx = b.x - a.x, dy = b.y - a.y
    const cuts = [0, 1]
    for (let j = 0; j < ring.length; j++) {
      const c = ring[j], d = ring[(j + 1) % ring.length]
      const ux = d.x - c.x, uy = d.y - c.y
      const det = dx * uy - dy * ux
      if (!det) continue
      const t = ((c.x - a.x) * uy - (c.y - a.y) * ux) / det
      const s = ((c.x - a.x) * dy - (c.y - a.y) * dx) / det
      if (t > 0 && t < 1 && s >= 0 && s <= 1) cuts.push(t)
    }
    cuts.sort((l, r) => l - r)
    for (let k = 1; k < cuts.length; k++) {
      if (cuts[k] === cuts[k - 1]) continue
      const t = (cuts[k] + cuts[k - 1]) / 2
      if (!covers({ x: a.x + t * dx, y: a.y + t * dy })) return false
    }
  }
  return true
}

type RoomSite = { floorId: Id; polygonMm: PointMm[]; spaceId?: Id | null; elevationMm?: number }
/** On the surface, a room can still belong to a patch or enclosure. */
export function matchesConstructionSite(room: { spaceId?: Id }, site: Id | null | undefined,
  cuts?: readonly TerrainExcavationV2[]) {
  if (site === undefined) return true
  if (site === null) return !room.spaceId || !cuts?.some(c => c.id === room.spaceId)
  return room.spaceId === site
}

export function roomExcavation(doc: Pick<WorldDocumentV2, 'excavations'>, site: RoomSite): TerrainExcavationV2 | undefined {
  if (!doc.excavations?.length || site.spaceId === null) return
  if (site.spaceId) return doc.excavations.find(cavity => cavity.id === site.spaceId)
  const candidates = doc.excavations.filter(cavity => cavity.floorId === site.floorId
    && (site.elevationMm === undefined || (site.elevationMm >= cavity.bottomElevationMm
      && site.polygonMm.every(p => site.elevationMm! < excavationTopMm(cavity, p))))
    && footprintInside(site.polygonMm, cavity.polygonMm))
  if (candidates.length > 1) throw new RangeError('这里有多层洞腔，请先选择所属空间')
  return candidates[0]
}
