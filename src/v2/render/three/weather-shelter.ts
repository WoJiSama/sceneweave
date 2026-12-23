import { compileEnclosures, type EnclosureV2, type SpatialQueryV2, type WorldViewV2 } from '@sceneweave/core'
import { terrainRange, type RoofShelter } from '@sceneweave/terrain'

const rockByTerrain = new WeakMap<SpatialQueryV2['terrainIntervalsAt'], {
  floors: string; top: number; height: (x: number, z: number) => number
}>()

/** Only roofs formed by actual rock need terrain lookups. A small direct
 * mapped cache is scoped to this mounted projection and discarded with it.
 * Sample a vertical column, never the full room/prop collision scene. */
function rockCoverage(query: Pick<SpatialQueryV2, 'terrainIntervalsAt'> | undefined, views: readonly WorldViewV2[]) {
  if (!query) return
  const hosts = new Set<string>()
  for (const view of views) {
    if (view.floor.terrainDomain === 'patches' || view.escarpments?.length) hosts.add(view.floor.id)
    for (const cut of view.excavations ?? []) hosts.add(cut.terrainFloorId)
  }
  if (!hosts.size) return
  const { terrainIntervalsAt } = query
  const floors = JSON.stringify([views.map(v => v.floor.id), [...hosts]])
  const cached = rockByTerrain.get(terrainIntervalsAt)
  if (cached?.floors === floors) return cached
  let top = -Infinity
  for (const view of views) {
    if (!hosts.has(view.floor.id)) continue
    const highest = Math.max(0, terrainRange(view.floor.heightfield).max)
    top = Math.max(top, (view.floor.elevationMm + highest) / 1000)
    for (const area of view.terrainAreas) top = Math.max(top, area.elevationMm / 1000)
    for (const cliff of view.escarpments ?? []) for (const station of cliff.stations) top = Math.max(top, station.topElevationMm / 1000)
    for (const room of view.rooms) top = Math.max(top, room.elevationMm / 1000)
  }
  if (!Number.isFinite(top)) return
  const size = 8192
  const keys = new Float64Array(size).fill(NaN)
  const levels = new Float32Array(size)
  const p = { x: 0, y: 0 }
  function height(x: number, z: number) {
    const i = Math.floor(x * 4), j = Math.floor(z * 4)
    const key = i * 2 ** 25 + j
    const slot = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) & (size - 1)
    if (keys[slot] === key) return levels[slot]
    p.x = i * 250 + 125
    p.y = j * 250 + 125
    let level = -Infinity
    for (const host of hosts) {
      for (const span of terrainIntervalsAt(host, p, 'excavated')) {
        level = Math.max(level, span.topElevationMm / 1000)
      }
    }
    keys[slot] = key
    levels[slot] = level
    return level
  }
  const result = { floors, top, height }
  rockByTerrain.set(terrainIntervalsAt, result)
  return result
}

/** Rain is a finite line, not a point. Stop the whole line at the first
 * roof, water or sealed boundary. Tests are in world metres at this edge. */
export function spatialRoofShelter(roof: RoofShelter | undefined, query: Pick<SpatialQueryV2, 'terrainIntervalsAt'> | undefined,
  items: readonly EnclosureV2[], levelMm?: number, views: readonly WorldViewV2[] = []): RoofShelter | undefined {
  const rock = rockCoverage(query, views)
  const sealed = items.filter(item => item.sealMedium)
  if (!sealed.length && levelMm === undefined && !rock) return roof
  const field = sealed.length ? compileEnclosures(sealed) : undefined
  const ocean = (levelMm ?? -Infinity) / 1000
  const ceiling = Math.max(ocean, rock?.top ?? -Infinity,
    ...sealed.map(s => (s.baseElevationMm + s.shape.heightMm) / 1000))
  const p = { x: 0, y: 0, elevationMm: 0 }, q = { ...p }
  function contains(x: number, y: number, z: number) {
    if (y <= ocean || roof?.contains(x, y, z)) return true
    if (y > ceiling) return false
    if (rock && y <= rock.height(x, z)) return true
    p.x = x * 1000
    p.y = z * 1000
    p.elevationMm = y * 1000
    return field?.contains(p) ?? false
  }
  return {
    maxHeight: Math.max(ceiling, roof?.maxHeight ?? -Infinity),
    contains,
    exposedFraction(x0, y0, z0, x1, y1, z1) {
      let t = roof?.exposedFraction(x0, y0, z0, x1, y1, z1) ?? 1
      if (t === 0 || Math.min(y0, y1) > ceiling) return t
      const stop = Math.max(ocean, rock?.height(x1, z1) ?? -Infinity)
      if (y0 <= stop) return 0
      if (y1 <= stop) t = Math.min(t, (y0 - stop) / (y0 - y1))
      p.x = x0 * 1000
      p.y = z0 * 1000
      p.elevationMm = y0 * 1000
      q.x = x1 * 1000
      q.y = z1 * 1000
      q.elevationMm = y1 * 1000
      if (field) {
        if (field.contains(p)) return 0
        const hit = field.traceSegment(p, q)
        if (hit) t = Math.min(t, hit.t)
      }
      return Math.max(0, t < 1 ? t - .002 : t)
    },
  }
}
