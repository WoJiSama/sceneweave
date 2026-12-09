import type { AtmosphereLightingPreset, WeatherPreset } from '../../core/pack.js'
import type { EnvironmentV2, TimeOfDay, WeatherKind } from '../../core/world.js'

const daylight: Record<TimeOfDay, AtmosphereLightingPreset> = {
  dawn: {
    skyTop: '#648fc9', skyHorizon: '#ffc9a8', skyBottom: '#498d9a',
    fogColor: '#b9d6d4', fogNearM: 18, fogFarM: 88,
    sunColor: '#ffd6a8', sunIntensity: 1.55, sunPosition: [13, 5, 7],
    hemiSkyColor: '#c6e5ff', hemiGroundColor: '#8e8265', hemiIntensity: 1.22,
    ambientColor: '#d9edf5', ambientIntensity: 0.36, exposure: 1.05,
    windowEmissiveColor: '#ffc38a', windowEmissiveIntensity: 0.66, pointLightMultiplier: 0.9,
  },
  noon: {
    skyTop: '#27badb', skyHorizon: '#b6f6eb', skyBottom: '#5da596',
    fogColor: '#a3dfdb', fogNearM: 29, fogFarM: 128,
    sunColor: '#fff2ce', sunIntensity: 2.65, sunPosition: [-4, 16, 6],
    hemiSkyColor: '#cbf8ff', hemiGroundColor: '#a8946c', hemiIntensity: 1.55,
    ambientColor: '#e4f9fb', ambientIntensity: 0.34, exposure: 1.05,
    windowEmissiveColor: '#ffe5b5', windowEmissiveIntensity: 0.23, pointLightMultiplier: 0.52,
  },
  dusk: {
    skyTop: '#69517e', skyHorizon: '#ff946f', skyBottom: '#3e728b',
    fogColor: '#d99889', fogNearM: 16, fogFarM: 78,
    sunColor: '#ffad73', sunIntensity: 1.68, sunPosition: [-15, 4, -5],
    hemiSkyColor: '#c3bada', hemiGroundColor: '#76575d', hemiIntensity: 1.14,
    ambientColor: '#dfb9b4', ambientIntensity: 0.43, exposure: 1.09,
    windowEmissiveColor: '#ffb374', windowEmissiveIntensity: 1.08, pointLightMultiplier: 1.25,
  },
  night: {
    skyTop: '#101b46', skyHorizon: '#42668d', skyBottom: '#182e4d',
    fogColor: '#354d73', fogNearM: 15, fogFarM: 70,
    sunColor: '#b6d8ff', sunIntensity: 0.98, sunPosition: [8, 11, -7],
    hemiSkyColor: '#a5c8f6', hemiGroundColor: '#394d68', hemiIntensity: 0.93,
    ambientColor: '#99b3df', ambientIntensity: 0.37, exposure: 1.12,
    windowEmissiveColor: '#ffbe77', windowEmissiveIntensity: 1.42, pointLightMultiplier: 1.65,
  },
}

interface OceanWeather {
  effects: WeatherPreset
  haze?: { color: string; skyBlend: number; fogBlend: number; exposure: number }
}

const coastalWeather: Record<WeatherKind, OceanWeather> = {
  clear: {
    effects: { fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#d5faf6' },
  },
  rain: {
    effects: { fogDensityMultiplier: 1.8, sunMultiplier: 0.49, particleKind: 'rain', particleCount: 1020, particleColor: '#b5d7dc' },
    haze: { color: '#445e72', skyBlend: 0.56, fogBlend: 0.48, exposure: 0.93 },
  },
  snow: {
    effects: { fogDensityMultiplier: 1.42, sunMultiplier: 0.7, particleKind: 'snow', particleCount: 410, particleColor: '#f0fbff' },
    haze: { color: '#a9c4d4', skyBlend: 0.32, fogBlend: 0.4, exposure: 1.04 },
  },
  fog: {
    effects: { fogDensityMultiplier: 2.65, sunMultiplier: 0.46, particleKind: 'none', particleCount: 0, particleColor: '#c8e3dc' },
    haze: { color: '#90b8b9', skyBlend: 0.41, fogBlend: 0.63, exposure: 0.99 },
  },
}

function blendColor(base: string, tint: string, weight: number): string {
  const channels = [1, 3, 5].map(start => {
    const from = Number.parseInt(base.slice(start, start + 2), 16)
    const to = Number.parseInt(tint.slice(start, start + 2), 16)
    return Math.round(from + (to - from) * weight).toString(16).padStart(2, '0')
  })
  return `#${channels.join('')}`
}

export function getOceanArchipelagoAtmosphere({ timeOfDay, weather }: Pick<EnvironmentV2, 'timeOfDay' | 'weather'>): {
  lighting: AtmosphereLightingPreset
  weather: WeatherPreset
} {
  const base = daylight[timeOfDay]
  const { effects, haze } = coastalWeather[weather]
  const lighting: AtmosphereLightingPreset = { ...base, sunPosition: [...base.sunPosition] }
  if (haze) {
    lighting.skyTop = blendColor(base.skyTop, haze.color, haze.skyBlend)
    lighting.skyHorizon = blendColor(base.skyHorizon, haze.color, haze.skyBlend)
    lighting.skyBottom = blendColor(base.skyBottom, haze.color, haze.skyBlend)
    lighting.fogColor = blendColor(base.fogColor, haze.color, haze.fogBlend)
    lighting.hemiSkyColor = blendColor(base.hemiSkyColor, haze.color, haze.skyBlend * 0.5)
    lighting.exposure *= haze.exposure
  }
  return { lighting, weather: { ...effects } }
}
