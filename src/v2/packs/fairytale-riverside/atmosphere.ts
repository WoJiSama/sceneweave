import type { AtmosphereLightingPreset, TimeOfDay, WeatherKind, WeatherPreset } from '@sceneweave/core'

const base: AtmosphereLightingPreset = {
  skyTop: '#8eb9e5', skyHorizon: '#e2f1ef', skyBottom: '#9cbfaa',
  fogColor: '#d3e6dd', fogNearM: 38, fogFarM: 165,
  sunColor: '#fff2cf', sunIntensity: 3.05, sunPosition: [-18, 28, 12],
  hemiSkyColor: '#d8e6ff', hemiGroundColor: '#9ca87d', hemiIntensity: 1.64,
  ambientColor: '#f1e5ee', ambientIntensity: .46, exposure: 1.08,
  windowEmissiveColor: '#ffd895', windowEmissiveIntensity: .29, pointLightMultiplier: 1,
}

const time: Record<TimeOfDay, Partial<AtmosphereLightingPreset>> = {
  dawn: { skyTop: '#a095cf', skyHorizon: '#f8cebb', sunColor: '#ffd6a5', sunIntensity: 2.2, sunPosition: [-25, 10, 15] },
  noon: {},
  dusk: { skyTop: '#796db0', skyHorizon: '#f3b5a5', sunColor: '#ffbd8e', sunIntensity: 1.65,
    sunPosition: [22, 12, -18], windowEmissiveIntensity: .92, pointLightMultiplier: 1.3 },
  night: { skyTop: '#202447', skyHorizon: '#66678d', skyBottom: '#4c5272', fogColor: '#515779',
    sunColor: '#a5b7ff', sunIntensity: .33, sunPosition: [19, 24, -18], hemiSkyColor: '#97a8ef',
    hemiGroundColor: '#656678', hemiIntensity: .59, ambientColor: '#b3bbe9', ambientIntensity: .28,
    exposure: .92, windowEmissiveIntensity: 1.9, pointLightMultiplier: 1.9 },
}

const weather: Record<WeatherKind, WeatherPreset> = {
  clear: { fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0, particleColor: '#ffffff' },
  fog: { fogDensityMultiplier: 2.1, sunMultiplier: .64, particleKind: 'none', particleCount: 0, particleColor: '#ffffff' },
  rain: { fogDensityMultiplier: 1.4, sunMultiplier: .54, particleKind: 'rain', particleCount: 320, particleColor: '#a7c3e5' },
  snow: { fogDensityMultiplier: 1.3, sunMultiplier: .66, particleKind: 'snow', particleCount: 420, particleColor: '#f4f3ff' },
}

export function fairytaleAtmosphere(timeOfDay: TimeOfDay, kind: WeatherKind) {
  return { lighting: { ...base, ...time[timeOfDay] }, weather: weather[kind] }
}
