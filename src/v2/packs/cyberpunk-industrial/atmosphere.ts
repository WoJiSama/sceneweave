import type { AtmosphereLightingPreset, WeatherPreset } from '../../core/pack.js'
import type { TimeOfDay, WeatherKind } from '../../core/world.js'

const lightingPresets: Record<TimeOfDay, AtmosphereLightingPreset> = {
  dawn: {
    skyTop: '#557990', skyHorizon: '#aed2d4', skyBottom: '#354853',
    fogColor: '#829fa9', fogNearM: 13, fogFarM: 62,
    sunColor: '#b7e7e6', sunIntensity: 1.25, sunPosition: [8, 7, 3],
    hemiSkyColor: '#b3dedf', hemiGroundColor: '#334a56', hemiIntensity: 1.22,
    ambientColor: '#98b8c7', ambientIntensity: 0.39, exposure: 1.11,
    windowEmissiveColor: '#8af2eb', windowEmissiveIntensity: 0.77, pointLightMultiplier: 0.85,
  },
  noon: {
    skyTop: '#748a9c', skyHorizon: '#c6d3da', skyBottom: '#55656e',
    fogColor: '#9caeb7', fogNearM: 21, fogFarM: 84,
    sunColor: '#e2eef5', sunIntensity: 2.15, sunPosition: [-5, 14, 6],
    hemiSkyColor: '#d4e6ed', hemiGroundColor: '#47555d', hemiIntensity: 1.58,
    ambientColor: '#b1c6d0', ambientIntensity: 0.36, exposure: 1.04,
    windowEmissiveColor: '#a8ebee', windowEmissiveIntensity: 0.38, pointLightMultiplier: 0.54,
  },
  dusk: {
    skyTop: '#3c3457', skyHorizon: '#c47f79', skyBottom: '#253b49',
    fogColor: '#716177', fogNearM: 14, fogFarM: 64,
    sunColor: '#ffc19d', sunIntensity: 1.43, sunPosition: [-12, 5, -4],
    hemiSkyColor: '#82bac7', hemiGroundColor: '#2f434e', hemiIntensity: 1.17,
    ambientColor: '#92a6c4', ambientIntensity: 0.39, exposure: 1.17,
    windowEmissiveColor: '#65edf1', windowEmissiveIntensity: 1.1, pointLightMultiplier: 1.21,
  },
  night: {
    skyTop: '#202841', skyHorizon: '#455d7b', skyBottom: '#162735',
    fogColor: '#354c66', fogNearM: 16, fogFarM: 67,
    sunColor: '#a9c6f1', sunIntensity: 1.26, sunPosition: [-8, 11, 5],
    hemiSkyColor: '#b2ceee', hemiGroundColor: '#4c5971', hemiIntensity: 1.43,
    ambientColor: '#a6b6d4', ambientIntensity: 0.65, exposure: 1.32,
    windowEmissiveColor: '#48e5ff', windowEmissiveIntensity: 1.45, pointLightMultiplier: 1.6,
  },
}

const weatherPresets: Record<WeatherKind, WeatherPreset> = {
  clear: { fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#d0e8ec' },
  rain: { fogDensityMultiplier: 1.35, sunMultiplier: 0.71, particleKind: 'rain', particleCount: 720, particleColor: '#a3c6db' },
  snow: { fogDensityMultiplier: 1.26, sunMultiplier: 0.79, particleKind: 'snow', particleCount: 440, particleColor: '#e2eff3' },
  fog: { fogDensityMultiplier: 2.05, sunMultiplier: 0.55, particleKind: 'none', particleCount: 0, particleColor: '#bbd2d8' },
}

export function getCyberpunkAtmosphere(timeOfDay: TimeOfDay, weather: WeatherKind): {
  lighting: AtmosphereLightingPreset
  weather: WeatherPreset
} {
  const lighting = lightingPresets[timeOfDay]
  return {
    lighting: { ...lighting, sunPosition: [...lighting.sunPosition] },
    weather: { ...weatherPresets[weather] },
  }
}
