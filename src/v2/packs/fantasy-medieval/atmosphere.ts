import type { AtmosphereLightingPreset, TimeOfDay, WeatherKind, WeatherPreset } from '@sceneweave/core'

const daylight: Record<TimeOfDay, AtmosphereLightingPreset> = {
  dawn: {
    skyTop: '#7898c6', skyHorizon: '#f4c7a5', skyBottom: '#a79098',
    fogColor: '#dfd0c8', fogNearM: 15, fogFarM: 87,
    sunColor: '#ffd4a0', sunIntensity: 1.95, sunPosition: [-29, 13, -17],
    hemiSkyColor: '#c1ccf6', hemiGroundColor: '#9b8373', hemiIntensity: 1.18,
    ambientColor: '#eed6ec', ambientIntensity: 0.27, exposure: 1.02,
    windowEmissiveColor: '#ffbd70', windowEmissiveIntensity: 0.68, pointLightMultiplier: 0.78,
  },
  noon: {
    skyTop: '#6ba4da', skyHorizon: '#f1ead7', skyBottom: '#b8b69d',
    fogColor: '#e7e2cf', fogNearM: 44, fogFarM: 175,
    sunColor: '#ffebc2', sunIntensity: 2.95, sunPosition: [-32, 29, 22],
    hemiSkyColor: '#cee1fc', hemiGroundColor: '#bca989', hemiIntensity: 1.48,
    ambientColor: '#faf0de', ambientIntensity: 0.30, exposure: 1.04,
    windowEmissiveColor: '#ffcb74', windowEmissiveIntensity: 0.35, pointLightMultiplier: 0.85,
  },
  dusk: {
    skyTop: '#566494', skyHorizon: '#f1b385', skyBottom: '#936c72',
    fogColor: '#caa9a8', fogNearM: 18, fogFarM: 92,
    sunColor: '#ffb978', sunIntensity: 1.85, sunPosition: [33, 15, -16],
    hemiSkyColor: '#bccbf2', hemiGroundColor: '#96746b', hemiIntensity: 1.18,
    ambientColor: '#e6c9d1', ambientIntensity: 0.25, exposure: 1.04,
    windowEmissiveColor: '#ffb75c', windowEmissiveIntensity: 1.45, pointLightMultiplier: 1.55,
  },
  night: {
    skyTop: '#1c294a', skyHorizon: '#4e6189', skyBottom: '#333a59',
    fogColor: '#485578', fogNearM: 16, fogFarM: 82,
    sunColor: '#b4ccff', sunIntensity: 0.72, sunPosition: [-23, 25, 21],
    hemiSkyColor: '#a6beff', hemiGroundColor: '#5c5875', hemiIntensity: 1.02,
    ambientColor: '#c3ccf0', ambientIntensity: 0.30, exposure: 1.12,
    windowEmissiveColor: '#ffba58', windowEmissiveIntensity: 1.95, pointLightMultiplier: 1.95,
  },
}

interface WeatherStyle extends WeatherPreset {
  cloudColor: string
  nightCloudColor: string
  cloudCover: number
  fill: number
  lampMultiplier: number
}

const weatherStyles: Record<WeatherKind, WeatherStyle> = {
  clear: {
    fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0,
    particleColor: '#ffffff', cloudColor: '#b3c1cc', nightCloudColor: '#455374', cloudCover: 0, fill: 0, lampMultiplier: 1,
  },
  rain: {
    fogDensityMultiplier: 1.85, sunMultiplier: 0.56, particleKind: 'rain', particleCount: 570,
    particleColor: '#bdcce2', cloudColor: '#9fb0c2', nightCloudColor: '#3f4f73', cloudCover: 0.53, fill: 0.11, lampMultiplier: 1.10,
  },
  snow: {
    fogDensityMultiplier: 1.55, sunMultiplier: 0.74, particleKind: 'snow', particleCount: 390,
    particleColor: '#f4f7ff', cloudColor: '#ced9e2', nightCloudColor: '#596880', cloudCover: 0.42, fill: 0.09, lampMultiplier: 1,
  },
  fog: {
    fogDensityMultiplier: 3.15, sunMultiplier: 0.62, particleKind: 'none', particleCount: 0,
    particleColor: '#d4dce0', cloudColor: '#9fb0c2', nightCloudColor: '#3f4f73', cloudCover: 0.57, fill: 0.13, lampMultiplier: 1.15,
  },
}

function mixColor(first: string, second: string, amount: number): string {
  const left = Number.parseInt(first.slice(1), 16)
  const right = Number.parseInt(second.slice(1), 16)
  const channels = [16, 8, 0].map(shift => {
    const a = (left >> shift) & 255
    const b = (right >> shift) & 255
    return Math.round(a + (b - a) * amount).toString(16).padStart(2, '0')
  })
  return `#${channels.join('')}`
}

export function getFantasyAtmosphere(timeOfDay: TimeOfDay, weather: WeatherKind, _context?: { townSurface: boolean }): {
  lighting: AtmosphereLightingPreset
  weather: WeatherPreset
} {
  const base = daylight[timeOfDay]
  const { cloudColor, nightCloudColor, cloudCover, fill, lampMultiplier, ...effects } = weatherStyles[weather]
  const clouds = timeOfDay === 'night' ? nightCloudColor : cloudColor
  return {
    lighting: {
      ...base,
      sunPosition: [...base.sunPosition],
      skyTop: mixColor(base.skyTop, clouds, cloudCover * 0.8),
      skyHorizon: mixColor(base.skyHorizon, clouds, cloudCover),
      skyBottom: mixColor(base.skyBottom, clouds, cloudCover * 0.6),
      fogColor: mixColor(base.fogColor, clouds, cloudCover),
      sunColor: mixColor(base.sunColor, cloudColor, cloudCover * 0.24),
      hemiSkyColor: mixColor(base.hemiSkyColor, cloudColor, cloudCover * 0.35),
      hemiIntensity: base.hemiIntensity + fill,
      ambientIntensity: base.ambientIntensity + fill * 0.4,
      exposure: base.exposure + fill * 0.25,
      windowEmissiveIntensity: base.windowEmissiveIntensity * lampMultiplier,
      pointLightMultiplier: base.pointLightMultiplier * lampMultiplier,
    },
    weather: effects,
  }
}
