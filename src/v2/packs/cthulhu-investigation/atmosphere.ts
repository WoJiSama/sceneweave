import type { AtmosphereLightingPreset, WeatherPreset } from '../../core/pack.js'
import type { EnvironmentV2, TimeOfDay, WeatherKind } from '../../core/world.js'

const skyByTime: Record<TimeOfDay, AtmosphereLightingPreset> = {
  dawn: {
    skyTop: '#526e72', skyHorizon: '#c5a386', skyBottom: '#424946',
    fogColor: '#92968a', fogNearM: 10, fogFarM: 87,
    sunColor: '#e9c3a1', sunIntensity: 1.28, sunPosition: [10, 5, -7],
    hemiSkyColor: '#a8bfc0', hemiGroundColor: '#51443a', hemiIntensity: 1.12,
    ambientColor: '#b1a495', ambientIntensity: 0.41, exposure: 1.08,
    windowEmissiveColor: '#ffc37c', windowEmissiveIntensity: 0.87, pointLightMultiplier: 0.94,
  },
  noon: {
    skyTop: '#798e91', skyHorizon: '#cbc2ad', skyBottom: '#575b4f',
    fogColor: '#a4a598', fogNearM: 15, fogFarM: 102,
    sunColor: '#e8ddc2', sunIntensity: 1.84, sunPosition: [-4, 13, 6],
    hemiSkyColor: '#c8d7d0', hemiGroundColor: '#5c5444', hemiIntensity: 1.34,
    ambientColor: '#c1b7a6', ambientIntensity: 0.43, exposure: 1.03,
    windowEmissiveColor: '#ffcc8d', windowEmissiveIntensity: 0.32, pointLightMultiplier: 0.59,
  },
  dusk: {
    skyTop: '#434f59', skyHorizon: '#b7876a', skyBottom: '#3b4543',
    fogColor: '#7d827b', fogNearM: 9, fogFarM: 92,
    sunColor: '#e7aa7a', sunIntensity: 1.12, sunPosition: [-12, 4, -5],
    hemiSkyColor: '#98acb0', hemiGroundColor: '#554439', hemiIntensity: 1.04,
    ambientColor: '#a69b90', ambientIntensity: 0.39, exposure: 1.14,
    windowEmissiveColor: '#ffb669', windowEmissiveIntensity: 1.17, pointLightMultiplier: 1.23,
  },
  night: {
    skyTop: '#172d37', skyHorizon: '#426367', skyBottom: '#253a39',
    fogColor: '#496365', fogNearM: 8, fogFarM: 89,
    sunColor: '#8cc9c8', sunIntensity: 0.91, sunPosition: [-9, 10, 4],
    hemiSkyColor: '#83b2b5', hemiGroundColor: '#3f413b', hemiIntensity: 0.94,
    ambientColor: '#9aafad', ambientIntensity: 0.43, exposure: 1.23,
    windowEmissiveColor: '#ffb061', windowEmissiveIntensity: 1.52, pointLightMultiplier: 1.62,
  },
}

const weatherByKind: Record<WeatherKind, WeatherPreset> = {
  clear: { fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#cac6b4' },
  rain: { fogDensityMultiplier: 1.56, sunMultiplier: 0.62, particleKind: 'rain', particleCount: 710, particleColor: '#9bbab9' },
  snow: { fogDensityMultiplier: 1.41, sunMultiplier: 0.76, particleKind: 'snow', particleCount: 460, particleColor: '#e4e5d9' },
  fog: { fogDensityMultiplier: 2.85, sunMultiplier: 0.39, particleKind: 'none', particleCount: 0, particleColor: '#a5aca0' },
}

type Atmosphere = { lighting: AtmosphereLightingPreset; weather: WeatherPreset }
type AtmosphereEnvironment = Pick<EnvironmentV2, 'timeOfDay' | 'weather'>

export function getCthulhuAtmosphere(env: EnvironmentV2): Atmosphere
export function getCthulhuAtmosphere(env: AtmosphereEnvironment): Atmosphere
export function getCthulhuAtmosphere({ timeOfDay, weather }: AtmosphereEnvironment): Atmosphere {
  const lighting = skyByTime[timeOfDay]
  return {
    lighting: { ...lighting, sunPosition: [...lighting.sunPosition] },
    weather: { ...weatherByKind[weather] },
  }
}
