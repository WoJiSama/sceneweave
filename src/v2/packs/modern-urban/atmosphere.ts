import type {
  AtmosphereLightingPreset, EnvironmentV2, TimeOfDay, WeatherKind, WeatherPreset,
} from '@sceneweave/core'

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
    skyTop: '#6aa9d8', skyHorizon: '#e2f2f5', skyBottom: '#8ea3a8',
    fogColor: '#cee7ee', fogNearM: 48, fogFarM: 195,
    sunColor: '#ffecc9', sunIntensity: 3.1, sunPosition: [-6, 15, 7],
    hemiSkyColor: '#d4e9ff', hemiGroundColor: '#c5beb4', hemiIntensity: 1.48,
    ambientColor: '#f2f6f8', ambientIntensity: 0.32, exposure: 1.04,
    windowEmissiveColor: '#ffefda', windowEmissiveIntensity: 0.14, pointLightMultiplier: 0.38,
  },
  dusk: {
    skyTop: '#5b76a8', skyHorizon: '#ffd5ab', skyBottom: '#4d4853',
    fogColor: '#f0d4be', fogNearM: 26, fogFarM: 110,
    sunColor: '#ffb566', sunIntensity: 2.2, sunPosition: [-14, 3, -5],
    hemiSkyColor: '#ffd8d2', hemiGroundColor: '#c8b0a8', hemiIntensity: 1.38,
    ambientColor: '#c1cce0', ambientIntensity: 0.38, exposure: 1.10,
    windowEmissiveColor: '#ffddb1', windowEmissiveIntensity: 1.15, pointLightMultiplier: 1.35,
  },
  night: {
    skyTop: '#1d2e50', skyHorizon: '#485e85', skyBottom: '#222c38',
    fogColor: '#445578', fogNearM: 22, fogFarM: 91,
    sunColor: '#b4ceff', sunIntensity: 0.62, sunPosition: [-7, 10, 4],
    hemiSkyColor: '#98b4f0', hemiGroundColor: '#6d6685', hemiIntensity: 0.92,
    ambientColor: '#a4b5cc', ambientIntensity: 0.37, exposure: 1.14,
    windowEmissiveColor: '#ffdb99', windowEmissiveIntensity: 1.85, pointLightMultiplier: 1.85,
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
