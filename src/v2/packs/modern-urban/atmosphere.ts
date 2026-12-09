import type { AtmosphereLightingPreset, WeatherPreset } from '../../core/pack.js'
import type { EnvironmentV2, TimeOfDay, WeatherKind } from '../../core/world.js'

interface Atmosphere {
  lighting: AtmosphereLightingPreset
  weather: WeatherPreset
}

const daylight: Record<TimeOfDay, AtmosphereLightingPreset> = {
  dawn: {
    skyTop: '#52739c', skyHorizon: '#c7bbc0', skyBottom: '#434e58',
    fogColor: '#99a8b7', fogNearM: 24, fogFarM: 100,
    sunColor: '#ffe3c9', sunIntensity: 1.18, sunPosition: [12, 3, 6],
    hemiSkyColor: '#c6d8ee', hemiGroundColor: '#72757a', hemiIntensity: 1.26,
    ambientColor: '#d2dbe6', ambientIntensity: 0.36, exposure: 1.09,
    windowEmissiveColor: '#ffe1b8', windowEmissiveIntensity: 0.62, pointLightMultiplier: 0.78,
  },
  noon: {
    skyTop: '#6093c4', skyHorizon: '#dce6ec', skyBottom: '#777f83',
    fogColor: '#c5d0d6', fogNearM: 38, fogFarM: 155,
    sunColor: '#fff8ed', sunIntensity: 2.32, sunPosition: [-6, 15, 7],
    hemiSkyColor: '#e0edfa', hemiGroundColor: '#8b8680', hemiIntensity: 1.44,
    ambientColor: '#eef1f2', ambientIntensity: 0.31, exposure: 1.02,
    windowEmissiveColor: '#ffefda', windowEmissiveIntensity: 0.15, pointLightMultiplier: 0.38,
  },
  dusk: {
    skyTop: '#4b6089', skyHorizon: '#eeb38b', skyBottom: '#4d4853',
    fogColor: '#b29da1', fogNearM: 26, fogFarM: 110,
    sunColor: '#ffc78b', sunIntensity: 1.58, sunPosition: [-14, 3, -5],
    hemiSkyColor: '#aebfe0', hemiGroundColor: '#776b68', hemiIntensity: 1.17,
    ambientColor: '#c1cce0', ambientIntensity: 0.38, exposure: 1.10,
    windowEmissiveColor: '#ffddb1', windowEmissiveIntensity: 0.94, pointLightMultiplier: 1.09,
  },
  night: {
    skyTop: '#16263e', skyHorizon: '#445874', skyBottom: '#222c38',
    fogColor: '#405471', fogNearM: 22, fogFarM: 91,
    sunColor: '#bbd1f2', sunIntensity: 0.72, sunPosition: [-7, 10, 4],
    hemiSkyColor: '#9cafce', hemiGroundColor: '#4c535d', hemiIntensity: 1.02,
    ambientColor: '#a4b5cc', ambientIntensity: 0.37, exposure: 1.20,
    windowEmissiveColor: '#ffdb9f', windowEmissiveIntensity: 1.38, pointLightMultiplier: 1.58,
  },
}

type SkyPalette = Pick<AtmosphereLightingPreset, 'skyTop' | 'skyHorizon' | 'fogColor'>

const overcast: Record<Exclude<WeatherKind, 'clear'>, Record<TimeOfDay, SkyPalette>> = {
  rain: {
    dawn: { skyTop: '#52677e', skyHorizon: '#a1aab7', fogColor: '#879aa9' },
    noon: { skyTop: '#6c808f', skyHorizon: '#b9c7cc', fogColor: '#a1b3bd' },
    dusk: { skyTop: '#4d5c72', skyHorizon: '#a0908f', fogColor: '#76828f' },
    night: { skyTop: '#202f44', skyHorizon: '#4e5c70', fogColor: '#46566c' },
  },
  snow: {
    dawn: { skyTop: '#7a8c9e', skyHorizon: '#c9c9d0', fogColor: '#afbdc8' },
    noon: { skyTop: '#93a6b3', skyHorizon: '#e0e7e9', fogColor: '#cbd9df' },
    dusk: { skyTop: '#65768f', skyHorizon: '#c8b4b8', fogColor: '#a6aabb' },
    night: { skyTop: '#2a3c55', skyHorizon: '#60758e', fogColor: '#596f89' },
  },
  fog: {
    dawn: { skyTop: '#81919f', skyHorizon: '#bcc4c9', fogColor: '#b1bcc4' },
    noon: { skyTop: '#9aa9b2', skyHorizon: '#d1dadd', fogColor: '#c7d1d6' },
    dusk: { skyTop: '#737b8e', skyHorizon: '#b9abaa', fogColor: '#a7a4ad' },
    night: { skyTop: '#34455d', skyHorizon: '#657386', fogColor: '#586a80' },
  },
}

const conditions: Record<WeatherKind, WeatherPreset> = {
  clear: { fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#dce6ec' },
  rain: { fogDensityMultiplier: 1.54, sunMultiplier: 0.61, particleKind: 'rain', particleCount: 760, particleColor: '#a9c1d3' },
  snow: { fogDensityMultiplier: 1.35, sunMultiplier: 0.74, particleKind: 'snow', particleCount: 490, particleColor: '#eff5ff' },
  fog: { fogDensityMultiplier: 2.65, sunMultiplier: 0.43, particleKind: 'none', particleCount: 0, particleColor: '#c7d1d6' },
}

export function getModernUrbanAtmosphere(env: EnvironmentV2): Atmosphere
export function getModernUrbanAtmosphere(timeOfDay: TimeOfDay, weather: WeatherKind): Atmosphere
export function getModernUrbanAtmosphere(environment: EnvironmentV2 | TimeOfDay, kind: WeatherKind = 'clear'): Atmosphere {
  const { timeOfDay, weather } = typeof environment === 'string' ? { timeOfDay: environment, weather: kind } : environment
  const preset = daylight[timeOfDay]
  const sky = weather === 'clear' ? preset : overcast[weather][timeOfDay]
  return {
    lighting: {
      ...preset,
      skyTop: sky.skyTop,
      skyHorizon: sky.skyHorizon,
      fogColor: sky.fogColor,
      sunPosition: [...preset.sunPosition],
      ambientIntensity: preset.ambientIntensity + (1 - conditions[weather].sunMultiplier) * 0.23,
    },
    weather: { ...conditions[weather] },
  }
}
