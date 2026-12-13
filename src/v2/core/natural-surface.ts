import type { PointMm } from './world.js'

export const NATURAL_BIOMES = ['meadow', 'sand', 'snow', 'mud', 'rock'] as const
export const NATURAL_SEASONS = ['spring', 'summer', 'autumn', 'winter', 'blight'] as const
export const MAX_NATURAL_STROKES = 256
export const MAX_NATURAL_STROKE_POINTS = 256

export type NaturalBiomeV2 = typeof NATURAL_BIOMES[number]
export type NaturalSeasonV2 = typeof NATURAL_SEASONS[number]

export interface NaturalGrassV2 {
  density: number
  heightMm: number
  rootColor: string
  tipColor: string
  windStrength: number
  windAngleDeg: number
  gust: number
  sheen: number
  clumping: number
  bend: number
  radiusMm: number
  recoverySec: number
}

/** Strokes apply in their saved order. Erasing restores automatic conditions in the affected area. */
export type NaturalSurfaceStrokeV2 = { pointsMm: PointMm[]; radiusMm: number; strength: number } & (
  { kind: 'biome'; biome: NaturalBiomeV2 } |
  { kind: 'wear' | 'wetness' | 'grass'; value: number } |
  { kind: 'erase' | 'lock' | 'unlock' }
)

export interface NaturalSurfaceV2 {
  /** False disables the effect while retaining its settings and strokes. */
  enabled?: boolean
  biome: NaturalBiomeV2
  season: NaturalSeasonV2
  seed: number
  wear: number
  wetness: number
  grass: NaturalGrassV2
  strokes: NaturalSurfaceStrokeV2[]
}

const biomeDefaults = {
  meadow: { wear: 0.07, wetness: 0.21, density: 0.67, heightMm: 280, rootColor: '#3b572a', tipColor: '#aabc66', clumping: 0.40 },
  sand: { wear: 0.18, wetness: 0.04, density: 0.29, heightMm: 155, rootColor: '#71613a', tipColor: '#d8bb73', clumping: 0.76 },
  snow: { wear: 0.08, wetness: 0.32, density: 0.24, heightMm: 125, rootColor: '#5e6455', tipColor: '#b6b59e', clumping: 0.58 },
  mud: { wear: 0.23, wetness: 0.69, density: 0.48, heightMm: 220, rootColor: '#354b28', tipColor: '#8e9f55', clumping: 0.62 },
  rock: { wear: 0.16, wetness: 0.12, density: 0.31, heightMm: 175, rootColor: '#515a32', tipColor: '#b7b275', clumping: 0.68 },
} satisfies Record<NaturalBiomeV2, { wear: number; wetness: number } & Pick<NaturalGrassV2, 'density' | 'heightMm' | 'rootColor' | 'tipColor' | 'clumping'>>

const seasonDefaults = {
  spring: { density: 1.12, height: 0.83, wetness: 0.13, wind: 0.36, gust: 0.26, sheen: 0.34, tint: 0.48, root: '#36572b', tip: '#8abb5d' },
  summer: { density: 1, height: 1, wetness: 0, wind: 0.34, gust: 0.30, sheen: 0.24, tint: 0, root: '#546739', tip: '#b9b768' },
  autumn: { density: 0.78, height: 0.92, wetness: 0.07, wind: 0.51, gust: 0.46, sheen: 0.22, tint: 0.67, root: '#69512e', tip: '#cf9c4f' },
  winter: { density: 0.40, height: 0.64, wetness: 0.16, wind: 0.58, gust: 0.51, sheen: 0.30, tint: 0.65, root: '#625e50', tip: '#beb6a1' },
  blight: { density: 0.49, height: 0.73, wetness: -0.09, wind: 0.42, gust: 0.47, sheen: 0.09, tint: 0.82, root: '#4a383e', tip: '#a58b74' },
} satisfies Record<NaturalSeasonV2, { density: number; height: number; wetness: number; wind: number; gust: number; sheen: number; tint: number; root: string; tip: string }>

function mixHex(a: string, b: string, weight: number): string {
  const hexA = Number.parseInt(a.slice(1), 16), hexB = Number.parseInt(b.slice(1), 16)
  let mixed = 0
  for (const shift of [16, 8, 0]) {
    const from = (hexA >> shift) & 255, to = (hexB >> shift) & 255
    mixed |= Math.round(from + (to - from) * weight) << shift
  }
  return `#${mixed.toString(16).padStart(6, '0')}`
}

export function createNaturalSurface(biome: NaturalBiomeV2 = 'meadow', season: NaturalSeasonV2 = 'summer'): NaturalSurfaceV2 {
  const base = biomeDefaults[biome], seasonal = seasonDefaults[season]
  return {
    enabled: true, biome, season, seed: 1, wear: base.wear,
    wetness: Math.max(0, Math.min(1, base.wetness + seasonal.wetness)), strokes: [],
    grass: {
      density: base.density * seasonal.density, heightMm: Math.round(base.heightMm * seasonal.height),
      rootColor: mixHex(base.rootColor, seasonal.root, seasonal.tint), tipColor: mixHex(base.tipColor, seasonal.tip, seasonal.tint),
      windStrength: seasonal.wind, windAngleDeg: 35, gust: seasonal.gust, sheen: seasonal.sheen,
      clumping: base.clumping, bend: 0.65, radiusMm: 1000, recoverySec: 1.6,
    },
  }
}

/** Follow the new preset where the previous preset still supplies the value. */
export function setNaturalSurfacePreset(surface: NaturalSurfaceV2, biome: NaturalBiomeV2, season: NaturalSeasonV2): NaturalSurfaceV2 {
  if (surface.biome === biome && surface.season === season) return surface
  const prior = createNaturalSurface(surface.biome, surface.season)
  const next = createNaturalSurface(biome, season)
  const grass = { ...next.grass }
  function retainGrassValue<K extends keyof NaturalGrassV2>(key: K) {
    if (surface.grass[key] !== prior.grass[key]) grass[key] = surface.grass[key]
  }
  for (const key of Object.keys(grass) as (keyof NaturalGrassV2)[]) retainGrassValue(key)
  return {
    ...surface, biome, season, grass,
    wear: surface.wear === prior.wear ? next.wear : surface.wear,
    wetness: surface.wetness === prior.wetness ? next.wetness : surface.wetness,
  }
}
