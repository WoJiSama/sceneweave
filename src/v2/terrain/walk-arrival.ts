import type { CapsuleMmV2, SpatialQueryV2, WorldPointMm } from '@sceneweave/core'

/** The camera host and the walking layer must accept exactly the same arrival.
 * Never substitute another floor, or move a person's target sideways. */
export function resolveWalkArrival(query: SpatialQueryV2, feetMm: WorldPointMm,
  capsule: CapsuleMmV2 = { radiusMm: 360, heightMm: 1700 }): WorldPointMm | undefined {
  const { x, y, width, height } = query.boundsMm
  const { radiusMm: r, heightMm: h } = capsule
  if (!Number.isFinite(feetMm.x + feetMm.y + feetMm.elevationMm + h + r) || r <= 0 || h < 2 * r
    || feetMm.x < x + r || feetMm.x > x + width - r || feetMm.y < y + r || feetMm.y > y + height - r) return
  const support = query.supportBelow(feetMm, { maxRiseMm: 450, maxDropMm: 450 })
  if (!support || support.normal.z < Math.cos(50 * Math.PI / 180)) return
  // The centre of a rounded foot tangent to an incline lies r / cos(slope)
  // above the surface. Keep that correction out of the visible foot position.
  const rise = Math.max(0, Math.min(h - 2 * r, 1 + r * (1 / support.normal.z - 1)))
  const base = { ...support.pointMm, elevationMm: support.pointMm.elevationMm + rise }
  if (!query.intersectsCapsule(base, { radiusMm: r, heightMm: h - rise })) return support.pointMm
}
