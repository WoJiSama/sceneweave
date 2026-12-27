import { isFluidGuideInsideMm, isSolidPlanLayer, resolveFluidSettings, resolveVisuals, type ResolvedPlanViewSlice, type WeatherKind, type WorldViewV2 } from '@sceneweave/core'
import { hasNonZeroHeightfield, isWindTree } from '@sceneweave/terrain'

export const weatherLabels: Record<WeatherKind, string> = { clear: '晴朗', rain: '细雨', snow: '飘雪', fog: '薄雾' }

/** Use the visible floor for both the editor and the export default. A catalog
 * house or a tower has an exterior before the author assigns an address. */
export function hasPlanRoofs(view: WorldViewV2, slice?: ResolvedPlanViewSlice): boolean {
  if (slice) return slice.layers.some(layer => isSolidPlanLayer(layer) && hasPlanRoofs(layer.view))
  const roofed = new Set(view.buildings.filter(building => building.roof.style !== 'none').map(building => building.id))
  return view.rooms.some(room => {
    if (room.storeySection?.hasRoof === false || !room.buildingId) return false
    if (room.frontage) return room.frontage.roof.style !== 'none'
    return roofed.has(room.buildingId) && !!(room.address || room.tower || room.purpose === 'street-building')
  })
}

/** Derive both the preview and the initial framing from the visible floor, including after a save or import. */
export function sceneEffects(view: WorldViewV2) {
  const { weather, stageMode } = view.environment
  const { air, wind, motion } = resolveVisuals(view.environment)
  const nature = view.floor.nature?.enabled === false ? undefined : view.floor.nature
  const water = view.terrainAreas.filter(area => area.kind === 'water')
  const flow = water.find(area => {
    const settings = resolveFluidSettings(area)
    return settings.mode !== 'still' && settings.speedMmPerSec > 0 && settings.centerlineMm
      && isFluidGuideInsideMm(settings.centerlineMm, area.polygonMm)
  })
  const hasCrossing = !!flow && view.paths.some(path => path.kind === 'bridge')
  const hasStreetFrontage = view.buildings.some(item => item.facade) || view.rooms.some(room => room.frontage)
  const planRoofs = hasPlanRoofs(view)
  const exterior = hasStreetFrontage || planRoofs
    || (hasCrossing && (!!nature || view.rooms.some(room => room.purpose === 'shelter' || room.purpose === 'street-building')))
  const hasGrass = !!nature && nature.grass.density > 0
  const hasTrees = view.props.some(isWindTree)
  const labels = [weather === 'fog' && air.mist ? '体积雾' : weatherLabels[weather]]
  if (air.mist && weather !== 'fog') labels.push('体积雾')
  if (flow && motion.water) labels.push(flow.fluid?.liquid === 'coolant' ? '冷却液流动' : flow.fluid?.liquid === 'lava' ? '熔岩流动' : '流动水面')
  else if (water.length) labels.push('水面')
  if (wind.strength && ((hasGrass && nature.grass.windStrength > 0) || (hasTrees && wind.sway))) labels.push('风动植被')
  else if (nature) labels.push('自然地表')
  if (hasNonZeroHeightfield(view.floor.heightfield)) labels.push('地形起伏')
  if (stageMode === 'landscape') labels.push('远景')
  return { hasWater: water.length > 0, singleWater: water.length === 1 ? water[0] : undefined,
    hasCrossing, hasGrass, hasTrees, hasClouds: air.clouds > 0, hasStreetFrontage, planRoofs, exterior, flow, labels }
}
