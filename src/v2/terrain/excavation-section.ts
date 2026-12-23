import type { PointMm, TerrainExcavationV2, WorldViewV2 } from '@sceneweave/core'
import { geologyForView } from './geology.js'

type Segment = [PointMm, PointMm]
const sheets = new WeakMap<object, Map<string, readonly Segment[]>>()

/** One horizontal cut per host and editing storey. A low tunnel is sampled
 * below its spring line. Outlines of cavities on other storeys stay out of LOS. */
export function excavationWallSegments(view: WorldViewV2): readonly Segment[] {
  const cliff = !!view.escarpments?.length
  if (!cliff && !view.excavations?.length) return []
  const nearest = new Map<string, TerrainExcavationV2>()
  const difference = (cut: TerrainExcavationV2) => Math.abs(cut.bottomElevationMm - view.floor.elevationMm)
  for (const cut of view.excavations ?? []) {
    if (cut.floorId !== view.floor.id) continue
    const previous = nearest.get(cut.terrainFloorId)
    if (!previous || difference(cut) < difference(previous)) nearest.set(cut.terrainFloorId, cut)
  }
  if (!nearest.size && !cliff) return []
  const geology = geologyForView(view)
  let cache = sheets.get(geology)
  if (!cache) sheets.set(geology, cache = new Map())
  const sections: (readonly Segment[])[] = []
  const own = view.floor.id
  if (cliff && !nearest.has(own)) sections.push(geology.section(own, view.floor.elevationMm + 1200))
  for (const [host, cut] of nearest) {
    const height = cut.bottomElevationMm + Math.min(1200, Math.floor(cut.clearHeightMm * .8))
    const key = JSON.stringify([host, height])
    let section = cache.get(key)
    if (!section) {
      section = geology.section(host, height)
      cache.set(key, section)
    }
    sections.push(section)
  }
  return sections.length === 1 ? sections[0] : sections.flat()
}
