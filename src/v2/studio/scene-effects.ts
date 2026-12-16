import { isFluidGuideInsideMm, resolveFluidSettings, type WeatherKind, type WorldViewV2 } from '@sceneweave/core'
import { hasNonZeroHeightfield } from '@sceneweave/terrain'

export const weatherLabels: Record<WeatherKind, string> = { clear: '晴朗', rain: '细雨', snow: '飘雪', fog: '薄雾' }

/** Derive both the preview and the initial framing from the visible floor, including after a save or import. */
export function sceneEffects(view: WorldViewV2) {
  const { weather, stageMode } = view.environment
  const nature = view.floor.nature?.enabled === false ? undefined : view.floor.nature
  const water = view.terrainAreas.filter(area => area.kind === 'water')
  const flow = water.find(area => {
    const settings = resolveFluidSettings(area)
    return settings.mode !== 'still' && settings.speedMmPerSec > 0 && settings.centerlineMm
      && isFluidGuideInsideMm(settings.centerlineMm, area.polygonMm)
  })
  const hasCrossing = !!flow && view.paths.some(path => path.kind === 'bridge')
  const exterior = view.buildings.some(item => item.facade) || view.rooms.some(room => room.frontage)
    || (hasCrossing && (!!nature || view.rooms.some(room => room.purpose === 'shelter' || room.purpose === 'street-building')))
  const hasGrass = !!nature && nature.grass.density > 0
  const labels = [weather === 'fog' ? '体积雾' : weatherLabels[weather]]
  if (flow) labels.push(flow.fluid?.liquid === 'coolant' ? '冷却液流动' : flow.fluid?.liquid === 'lava' ? '熔岩流动' : '流动水面')
  else if (water.length) labels.push('水面')
  if (nature) labels.push(hasGrass && nature.grass.windStrength > 0 ? '风动植被' : '自然地表')
  if (hasNonZeroHeightfield(view.floor.heightfield)) labels.push('地形起伏')
  if (stageMode === 'landscape') labels.push('远景')
  return { hasWater: water.length > 0, singleWater: water.length === 1 ? water[0] : undefined,
    hasCrossing, hasGrass, exterior, flow, labels }
}
