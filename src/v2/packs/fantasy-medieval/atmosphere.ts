import type { AtmosphereLightingPreset, TimeOfDay, WeatherKind, WeatherPreset } from '@sceneweave/core'

const daylight: Record<TimeOfDay, AtmosphereLightingPreset> = {
  dawn: {
    skyTop: '#627fad', skyHorizon: '#efbb9e', skyBottom: '#a79098',
    fogColor: '#bbacba', fogNearM: 15, fogFarM: 87,
    sunColor: '#ffd1a1', sunIntensity: 1.5, sunPosition: [-29, 13, -17],
    hemiSkyColor: '#c1ccf6', hemiGroundColor: '#625048', hemiIntensity: 1.18,
    ambientColor: '#eed6ec', ambientIntensity: 0.27, exposure: 1.02,
    windowEmissiveColor: '#ffbd70', windowEmissiveIntensity: 0.68, pointLightMultiplier: 0.78,
  },
  noon: {
    skyTop: '#4e8bc9', skyHorizon: '#e5dfc8', skyBottom: '#a6a088',
    fogColor: '#d9d3bc', fogNearM: 38, fogFarM: 145,
    sunColor: '#ffe4b5', sunIntensity: 2.35, sunPosition: [-32, 29, 22],
    hemiSkyColor: '#bad6f7', hemiGroundColor: '#856d4f', hemiIntensity: 1.15,
    ambientColor: '#f7e4c8', ambientIntensity: 0.24, exposure: 1.02,
    windowEmissiveColor: '#ffcb77', windowEmissiveIntensity: 0.42, pointLightMultiplier: 0.72,
  },
  dusk: {
    skyTop: '#555984', skyHorizon: '#eab08b', skyBottom: '#936c72',
    fogColor: '#b299a4', fogNearM: 18, fogFarM: 92,
    sunColor: '#ffc38b', sunIntensity: 1.58, sunPosition: [33, 15, -16],
    hemiSkyColor: '#b9c6ef', hemiGroundColor: '#695049', hemiIntensity: 1.04,
    ambientColor: '#e6c9d1', ambientIntensity: 0.25, exposure: 1.04,
    windowEmissiveColor: '#ffb75c', windowEmissiveIntensity: 1.16, pointLightMultiplier: 1.28,
  },
  night: {
    skyTop: '#151e39', skyHorizon: '#435579', skyBottom: '#292c48',
    fogColor: '#414866', fogNearM: 16, fogFarM: 82,
    sunColor: '#a9c2ff', sunIntensity: 0.65, sunPosition: [-23, 25, 21],
    hemiSkyColor: '#a5baff', hemiGroundColor: '#48435e', hemiIntensity: 0.93,
    ambientColor: '#bfc5ed', ambientIntensity: 0.29, exposure: 1.14,
    windowEmissiveColor: '#ffb04f', windowEmissiveIntensity: 1.35, pointLightMultiplier: 1.55,
  },
}

interface WeatherStyle extends WeatherPreset {
  cloudColor: string
  nightCloudColor: string
  cloudCover: number
  fill: number
}

const weatherStyles: Record<WeatherKind, WeatherStyle> = {
  clear: {
    fogDensityMultiplier: 1, sunMultiplier: 1, particleKind: 'none', particleCount: 0,
    particleColor: '#ffffff', cloudColor: '#b3c1cc', nightCloudColor: '#455374', cloudCover: 0, fill: 0,
  },
  rain: {
    fogDensityMultiplier: 1.85, sunMultiplier: 0.56, particleKind: 'rain', particleCount: 570,
    particleColor: '#bdcce2', cloudColor: '#8392a2', nightCloudColor: '#3b4866', cloudCover: 0.53, fill: 0.11,
  },
  snow: {
    fogDensityMultiplier: 1.55, sunMultiplier: 0.74, particleKind: 'snow', particleCount: 390,
    particleColor: '#f4f7ff', cloudColor: '#ced9e2', nightCloudColor: '#596880', cloudCover: 0.42, fill: 0.09,
  },
  fog: {
    fogDensityMultiplier: 3.15, sunMultiplier: 0.62, particleKind: 'none', particleCount: 0,
    particleColor: '#d4dce0', cloudColor: '#bcc5c6', nightCloudColor: '#505b75', cloudCover: 0.57, fill: 0.13,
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
  const { cloudColor, nightCloudColor, cloudCover, fill, ...effects } = weatherStyles[weather]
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
    },
    weather: effects,
  }
}
