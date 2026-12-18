import type { WorldDocumentV2, WorldViewV2 } from '@sceneweave/core'
import { districtBounds } from '@sceneweave/generators'

interface Entrance {
  xMm: number
  yMm: number
  baseMm?: number
  scale: number
  heightScale: number
}

/** One clock for both editors. Start on the first draw, after the command and
 * any synchronous geometry work. Nothing here changes the document or camera. */
export function placementMotion(before: WorldDocumentV2, view: WorldViewV2) {
  if (view.audience !== 'gm' || before.id !== view.sourceId) return
  const parts = new Map<string, Entrance>()
  const groups: Entrance[] = []
  function group(xMm: number, yMm: number, baseMm?: number) {
    const entry = { xMm, yMm, baseMm, scale: 1, heightScale: 1 }
    groups.push(entry)
    return entry
  }
  const existing = new Set(before.rooms.map(room => room.id))
  const rooms = new Map(view.rooms.map(room => [room.id, room]))
  for (const building of view.buildings) {
    const added = building.roomIds.flatMap(id => existing.has(id) ? [] : rooms.get(id) ?? [])
    if (!added.length) continue
    const b = districtBounds(added.flatMap(room => room.polygonMm))
    const entry = group(b.x + b.width / 2, b.y + b.height / 2, added[0].elevationMm)
    // Joining a new room can extend an existing roof across both rooms.
    // Only lift a whole roof if all of its rooms are new.
    if (added.length === building.roomIds.length) parts.set(building.id, entry)
    for (const room of added) parts.set(room.id, entry)
  }
  for (const wall of view.walls) {
    // A shared wall that already stood beside the new room must stay put.
    if (wall.roomIds.some(id => existing.has(id))) continue
    const entry = parts.get(wall.roomIds[0]) ?? (wall.buildingId && parts.get(wall.buildingId))
    if (entry) parts.set(wall.id, entry)
  }
  // Large forests and fills already stream in spatial chunks. Avoid changing
  // thousands of instance matrices on every frame of the entrance.
  if (view.props.length <= before.props.length + 128) {
    const prior = new Set(before.props.map(p => p.id))
    const added = view.props.filter(p => !prior.has(p.id))
    if (added.length <= 128) for (const prop of added) {
      const room = prop.roomId && parts.get(prop.roomId)
      parts.set(prop.id, room || group(prop.positionMm.x, prop.positionMm.y))
    }
  }
  if (!groups.length) return
  const stagger = Math.min(40, 140 / Math.max(1, groups.length - 1))
  const duration = 300
  let start: number | undefined
  return (now: number) => {
    start ??= now
    const elapsed = now - start
    if (elapsed >= duration + (groups.length - 1) * stagger) return
    for (let i = 0; i < groups.length; i++) {
      const t = Math.max(0, Math.min(1, (elapsed - i * stagger) / duration)) - 1
      // Ease out with a small overshoot, then settle exactly on the authored size.
      const offset = t * t * (2.55 * t + 1.55)
      groups[i].scale = 1 + 0.26 * offset
      groups[i].heightScale = 1 + 0.64 * offset
    }
    return parts
  }
}
