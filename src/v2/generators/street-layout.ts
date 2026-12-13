import { wallLengthMm, type BuildingStamp, type PointMm, type measurePathDeckMm } from '@sceneweave/core'
import type { createSeededRng } from './rng.js'

export type StreetSide = 'left' | 'right'
export const MAX_DOOR_SHIFT_MM = 850
type Rng = ReturnType<typeof createSeededRng>

export interface RoadFrame {
  origin: PointMm
  tangent: PointMm
  normal: PointMm
}

export type RoadDeck = NonNullable<ReturnType<typeof measurePathDeckMm>>

export function roadPointAt({ corners, lengthMm }: RoadDeck, distanceMm: number): PointMm {
  if (distanceMm <= 0) return corners[0].center
  if (distanceMm >= lengthMm) return corners[corners.length - 1].center
  let left = 0, right = corners.length - 1
  while (right - left > 1) {
    const middle = (left + right) >>> 1
    if (corners[middle].distanceMm < distanceMm) left = middle
    else right = middle
  }
  const a = corners[left], b = corners[right]
  const t = (distanceMm - a.distanceMm) / (b.distanceMm - a.distanceMm)
  return { x: a.center.x + (b.center.x - a.center.x) * t, y: a.center.y + (b.center.y - a.center.y) * t }
}

export function roadFrame(deck: RoadDeck, distanceMm: number, side: StreetSide): RoadFrame | undefined {
  const a = roadPointAt(deck, distanceMm - 1200), b = roadPointAt(deck, distanceMm + 1200)
  const x = b.x - a.x, y = b.y - a.y
  const length = Math.hypot(x, y)
  if (length < 100) return
  const tangent = { x: x / length, y: y / length }
  const sign = side === 'left' ? 1 : -1
  return { origin: roadPointAt(deck, distanceMm), tangent, normal: { x: sign * tangent.y, y: -sign * tangent.x } }
}

export function at({ origin, tangent, normal }: RoadFrame, alongMm: number, awayMm: number): PointMm {
  return { x: origin.x + tangent.x * alongMm + normal.x * awayMm, y: origin.y + tangent.y * alongMm + normal.y * awayMm }
}

export function rectangle(frame: RoadFrame, halfWidthMm: number, frontMm: number, backMm: number): PointMm[] {
  return [at(frame, -halfWidthMm, frontMm), at(frame, halfWidthMm, frontMm),
    at(frame, halfWidthMm, backMm), at(frame, -halfWidthMm, backMm)]
}

export function roundPoint({ x, y }: PointMm): PointMm {
  return { x: Math.round(x) + 0, y: Math.round(y) + 0 }
}

export function stableHash(value: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193)
  return hash >>> 0
}

export function lotOpenings(polygon: PointMm[], rng: Rng, partyWalls?: { before: boolean; after: boolean }): BuildingStamp['openings'] {
  const openings: BuildingStamp['openings'] = []
  const frontLength = wallLengthMm({ startMm: polygon[0], endMm: polygon[1] })
  const doorWidthMm = rng.pick([900, 1000, 1100])
  const shifts = partyWalls ? (frontLength < 3600 ? [-480, 480] : [-650, 0, 650]) : [-MAX_DOOR_SHIFT_MM, 0, MAX_DOOR_SHIFT_MM]
  const centerOffsetMm = Math.round(frontLength / 2) + rng.pick(shifts)
  openings.push({ edgeIndex: 0, kind: 'door', centerOffsetMm, widthMm: doorWidthMm, sillMm: 0,
    heightMm: rng.pick([2050, 2150, 2250]) })
  const sillMm = rng.pick([850, 950, 1050])
  const heightMm = rng.pick([850, 1000, 1050])

  function addWindows(edgeIndex: number, fromMm: number, toMm: number) {
    const length = toMm - fromMm
    if (length < 600) return
    const count = length >= 2100 && rng.chance(0.72) ? 2 : 1
    const bayMm = length / count
    const widthMm = Math.min(Math.floor(bayMm - (count > 1 ? 300 : 0)), rng.pick([620, 720, 850, 1000, 1150]))
    for (let i = 0; i < count; i++) openings.push({
      edgeIndex, kind: 'window', centerOffsetMm: Math.round(fromMm + bayMm * (i + 0.5)), widthMm, sillMm, heightMm,
    })
  }

  addWindows(0, 270, centerOffsetMm - doorWidthMm / 2 - 220)
  addWindows(0, centerOffsetMm + doorWidthMm / 2 + 220, frontLength - 270)
  for (const edgeIndex of [1, 2, 3]) {
    if ((edgeIndex === 1 && partyWalls?.after) || (edgeIndex === 3 && partyWalls?.before)) continue
    if (edgeIndex === 2 && !rng.chance(0.6)) continue
    const length = wallLengthMm({ startMm: polygon[edgeIndex], endMm: polygon[(edgeIndex + 1) % 4] })
    const inset = Math.max(450, length * 0.15)
    addWindows(edgeIndex, inset, length - inset)
  }
  return openings
}
