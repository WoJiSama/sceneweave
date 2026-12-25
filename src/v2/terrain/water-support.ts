import {
  getFluidSurfaceElevationMm, isLayerHidden, pointInPolygonMm, type AudienceSceneV2, type PropV2,
  type SpatialQueryV2, type SpatialSurfaceHitV2, type TerrainAreaV2,
} from '@sceneweave/core'

/** Find the highest reachable waterline for a prop's absolute base and draft. */
export function waterSupportAt(scene: AudienceSceneV2, query: SpatialQueryV2, item: PropV2,
  maxRiseMm: number, maxDropMm: number): SpatialSurfaceHitV2 | undefined {
  const draft = item.waterDraftMm
  if (draft === undefined || scene.audience !== query.audience) return
  const view = scene.floors.find(floor => floor.floor.id === item.floorId)
  if (!view || isLayerHidden(view.layers, item.layerId)) return
  const position = item.positionMm
  const waterline = item.elevationMm + draft
  const candidates: SpatialSurfaceHitV2[] = []
  const normal = { x: 0, y: 0, z: 1 }
  const ocean = scene.environment.globalWaterLevelMm
  if (ocean !== undefined) candidates.push({ kind: 'water', pointMm: { ...position, elevationMm: ocean }, normal })
  const hostIds = new Set([item.floorId, view.floor.surfaceHostFloorId])
  for (const cut of scene.excavations) if (cut.floorId === item.floorId && cut.id === item.spaceId) hostIds.add(cut.terrainFloorId)
  for (const host of scene.floors) {
    if (!hostIds.has(host.floor.id)) continue
    let winner: TerrainAreaV2 | undefined
    let level = -Infinity
    for (const area of host.terrainAreas) {
      if (area.kind !== 'water' || isLayerHidden(host.layers, area.layerId) || !pointInPolygonMm(position, area.polygonMm)) continue
      const elevation = getFluidSurfaceElevationMm(host, area)
      if (!winner || area.priority > winner.priority || area.priority === winner.priority && elevation > level) {
        winner = area
        level = elevation
      }
    }
    if (winner && (winner.fluid?.liquid ?? 'water') === 'water') {
      candidates.push({ kind: 'water', floorId: host.floor.id, entityId: winner.id, pointMm: { ...position, elevationMm: level }, normal })
    }
  }
  const reachable = candidates.filter(hit => hit.pointMm.elevationMm >= waterline - maxDropMm &&
    hit.pointMm.elevationMm <= waterline + maxRiseMm).sort((a, b) => b.pointMm.elevationMm - a.pointMm.elevationMm)
  if (!reachable.length) return
  const solids = query.solidIntervalsAt(position, { excludeEntityId: item.id })
  return reachable.find(hit => {
    const level = hit.pointMm.elevationMm
    // Sample below the interface even for a zero draft, so a flush dry bank cannot be buoyant.
    const below = level - 0.01
    const base = Math.min(below, level - draft)
    const top = Math.max(level, base + item.sizeMm.height * (item.scale ?? 1))
    if (solids.some(span => span.topElevationMm > base &&
      span.bottomElevationMm <= (span.top === 'privacy-mask' ? top : level))) return false
    return !query.exposureAt({ ...position, elevationMm: below }).sealed &&
      (base === below || !query.exposureAt({ ...position, elevationMm: base }).sealed)
  })
}
