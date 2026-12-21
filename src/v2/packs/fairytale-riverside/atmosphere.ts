import type { AtmosphereLightingPreset, TimeOfDay, WeatherKind, WeatherPreset } from '@sceneweave/core'

const base: AtmosphereLightingPreset = {
  skyTop: '#92c2ec', skyHorizon: '#faeed4', skyBottom: '#b8d1b5',
  fogColor: '#f5ebd3', fogNearM: 46, fogFarM: 185,
  sunColor: '#fff1cc', sunIntensity: 3.15, sunPosition: [-18, 28, 12],
  hemiSkyColor: '#d8e9ff', hemiGroundColor: '#dfd4ab', hemiIntensity: 1.72,
  ambientColor: '#fff6e8', ambientIntensity: .42, exposure: 1.05,
  windowEmissiveColor: '#ffd480', windowEmissiveIntensity: .25, pointLightMultiplier: 1,
}

const time: Record<TimeOfDay, Partial<AtmosphereLightingPreset>> = {
  dawn: { skyTop: '#9aaee2', skyHorizon: '#ffdbb8', fogColor: '#f7dec4',
    sunColor: '#ffd498', sunIntensity: 2.45, sunPosition: [-25, 10, 15], hemiGroundColor: '#e6c5a3' },
  noon: {},
  dusk: { skyTop: '#7682be', skyHorizon: '#ffbe8d', fogColor: '#f1c3a3',
    sunColor: '#ffaa5e', sunIntensity: 2.05, sunPosition: [22, 12, -18],
    hemiSkyColor: '#c9d0ff', hemiGroundColor: '#e5a795', windowEmissiveIntensity: 1.32, pointLightMultiplier: 1.55 },
  night: { skyTop: '#2a3660', skyHorizon: '#6f7ca9', skyBottom: '#535f86', fogColor: '#67739e',
    sunColor: '#b9c8ff', sunIntensity: .48, sunPosition: [19, 24, -18], hemiSkyColor: '#9fb4f2',
    hemiGroundColor: '#7e73a3', hemiIntensity: .92, ambientColor: '#b9c4ec', ambientIntensity: .30,
    exposure: 1, windowEmissiveColor: '#ffc86e', windowEmissiveIntensity: 2.15, pointLightMultiplier: 2.15 },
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
