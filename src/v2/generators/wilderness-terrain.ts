import {
  createNaturalSurface, filterWorldForAudience, polygonAreaMm2, type FluidSettingsV2,
  type MaterialCategory, type NaturalBiomeV2, type NaturalSeasonV2, type WeatherKind, type WorldDocumentV2,
} from '@sceneweave/core'
import { createNaturalRelief, getFluidSurfaceElevationMm, hasNonZeroHeightfield } from '@sceneweave/terrain'

interface WildernessTerrainProfile {
  biome: NaturalBiomeV2
  season: NaturalSeasonV2
  weather: WeatherKind
  reliefMm: number
}

const meadow = { biome: 'meadow', season: 'spring', weather: 'fog', reliefMm: 920 } as const
const wetWoodland = { biome: 'mud', season: 'autumn', weather: 'fog', reliefMm: 760 } as const
const coast = { biome: 'sand', season: 'summer', weather: 'clear', reliefMm: 620 } as const
const naturalGround = new Set<MaterialCategory>(['ground-grass', 'ground-moss', 'ground-loam', 'ground-gravel', 'ground-rock', 'dirt-floor'])

export function wildernessTerrainProfile(packId: string): WildernessTerrainProfile | undefined {
  switch (packId) {
    case 'cyberpunk-industrial':
    case 'modern-urban': return undefined
    case 'cthulhu-investigation': return wetWoodland
    case 'ocean-archipelago': return coast
    default: return meadow
  }
}

export function supportsWildernessTerrain(doc: WorldDocumentV2, floorId = doc.floors[0]?.id): boolean {
  if (!wildernessTerrainProfile(doc.packId) || !doc.floors.some(floor => floor.id === floorId)) return false
  if (doc.paths.some(path => path.floorId === floorId && path.visibility === 'public' && path.townSurface)) return false
  let largestArea = 0
  let material: MaterialCategory | undefined
  for (const area of doc.terrainAreas) {
    if (area.floorId !== floorId || area.kind !== 'ground' || area.visibility !== 'public') continue
    if (area.townSurface) return false
    const areaMm2 = polygonAreaMm2(area.polygonMm)
    if (areaMm2 > largestArea) {
      largestArea = areaMm2
      material = area.material
    }
  }
  return material === undefined || naturalGround.has(material)
}

interface WildernessTerrainOptions {
  floorId?: string
  seed?: number
  weather?: WeatherKind
}

/** Add terrain defaults to one floor, using only public geometry to determine the relief. */
export function withWildernessTerrain(doc: WorldDocumentV2, options: WildernessTerrainOptions = {}): WorldDocumentV2 {
  const { floorId = doc.floors[0]?.id, seed = 1 } = options
  const profile = wildernessTerrainProfile(doc.packId)
  const floor = doc.floors.find(candidate => candidate.id === floorId)
  if (!profile || !floor || !supportsWildernessTerrain(doc, floor.id)) return doc
  const weather = options.weather ?? profile.weather
  const stageMode = doc.environment.stageMode ?? 'landscape'
  const environment = doc.environment.weather === weather && doc.environment.stageMode === stageMode
    ? doc.environment : { ...doc.environment, weather, stageMode }
  if (floor.nature && (floor.heightfield || floor.nature.enabled === false)) {
    return environment === doc.environment ? doc : { ...doc, environment }
  }

  const season = weather === 'snow' ? 'winter' : profile.season
  const nature = floor.nature ?? { ...createNaturalSurface(profile.biome, season), seed: seed & 0x7fffffff }
  const floors = doc.floors.map(candidate => candidate === floor ? { ...floor, nature } : candidate)
  const next = { ...doc, environment, floors }
  if (floor.heightfield) return next

  const view = filterWorldForAudience(next, 'player', floor.id)
  const heightfield = createNaturalRelief(view, profile.reliefMm, 8500)
  const terrainAreas = hasNonZeroHeightfield(heightfield) ? doc.terrainAreas.map(area => {
    if (area.floorId !== floor.id || area.kind !== 'water' || area.fluid?.surfaceElevationMm !== undefined) return area
    // An implicit water level changes when a flat map gains a heightfield. Keep the level the map already displayed.
    const fluid: FluidSettingsV2 = area.fluid ?? { liquid: 'water', mode: 'still', bank: 'auto' }
    return { ...area, fluid: { ...fluid, surfaceElevationMm: getFluidSurfaceElevationMm(view, area) } }
  }) : doc.terrainAreas
  return { ...next, terrainAreas, floors: floors.map(candidate => candidate.id === floor.id ? { ...candidate, heightfield } : candidate) }
}
