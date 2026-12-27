import { createNaturalSurface, NATURAL_BIOMES, type NaturalBiomeV2, type NaturalSeasonV2, type WorldViewV2 } from '@sceneweave/core'
import { clamp01, mix, smoothstep01 } from './fluid-geometry.js'
import { decodeHeightfieldRle, sampleHeightfieldMm, sampleHeightfieldNormal } from './heightfield.js'
import { createNaturalContacts } from './natural-contacts.js'
import { naturalNoise } from './natural-noise.js'
import { applyNaturalLock, createNaturalStrokeField } from './natural-strokes.js'

type BiomeWeights = Record<NaturalBiomeV2, number>

export interface NaturalSample<Color extends string | number = string> {
  /** Local growth probability. The renderer applies the global grass density. */
  grass: number
  wear: number
  wetness: number
  road: number
  water: number
  indoor: number
  /** Outdoor surface still available for weather after manual wetness and protection. */
  rainExposure: number
  locked: number
  biomes: BiomeWeights
  /** Composed sRGB ground color in #rrggbb or packed 0xRRGGBB. */
  color: Color
}

export interface NaturalField {
  /** Pass a previous sample to reuse its storage. Coordinates are world millimetres. */
  sample(xMm: number, yMm: number, out?: NaturalSample): NaturalSample
  /** Raster callers can use the channels without a round trip through CSS. */
  samplePacked?(xMm: number, yMm: number, out?: NaturalSample<number>): NaturalSample<number>
}

const reliefBiome = { meadow: 'mud', sand: 'rock', snow: 'rock', mud: 'meadow', rock: 'sand' } satisfies Record<NaturalBiomeV2, NaturalBiomeV2>
const biomeColors = {
  meadow: [0x485a32, 0x839451], sand: [0x917349, 0xd4ba84], snow: [0x9eafb4, 0xeceee8],
  mud: [0x4b4130, 0x8b7358], rock: [0x565754, 0x9e9b90],
} satisfies Record<NaturalBiomeV2, readonly [number, number]>
const seasonColors = {
  spring: { tint: 0x78984d, amount: 0.25 }, summer: { tint: 0x929058, amount: 0.07 },
  autumn: { tint: 0x9f743e, amount: 0.42 }, winter: { tint: 0xb0b8b0, amount: 0.44 },
  blight: { tint: 0x67535b, amount: 0.67 },
} satisfies Record<NaturalSeasonV2, { tint: number; amount: number }>

function biomeWeights(): BiomeWeights {
  return { meadow: 0, sand: 0, snow: 0, mud: 0, rock: 0 }
}

function copyWeights(to: BiomeWeights, from: BiomeWeights) {
  to.meadow = from.meadow
  to.sand = from.sand
  to.snow = from.snow
  to.mud = from.mud
  to.rock = from.rock
}

function overlayBiome(weights: BiomeWeights, biome: NaturalBiomeV2, amount: number) {
  if (!amount) return
  const base = 1 - amount
  weights.meadow = weights.meadow * base + (biome === 'meadow' ? amount : 0)
  weights.sand = weights.sand * base + (biome === 'sand' ? amount : 0)
  weights.snow = weights.snow * base + (biome === 'snow' ? amount : 0)
  weights.mud = weights.mud * base + (biome === 'mud' ? amount : 0)
  weights.rock = weights.rock * base + (biome === 'rock' ? amount : 0)
}

// Unpack each colour ramp once. Preserve the interpolation order and
// round only the final channel shared by the plan and the 3D ground.
const channels = [16, 8, 0].map(shift => {
  const ramp = ([low, high]: readonly [number, number]) => {
    const start = (low >> shift) & 255
    return { start, delta: ((high >> shift) & 255) - start }
  }
  return { shift, meadow: ramp(biomeColors.meadow), sand: ramp(biomeColors.sand), snow: ramp(biomeColors.snow),
    mud: ramp(biomeColors.mud), rock: ramp(biomeColors.rock) }
})

function groundColor(weights: BiomeWeights, seasonal: typeof seasonColors[NaturalSeasonV2],
  shade: number, wear: number, wetness: number, ash: number): number {
  const tint = seasonal.amount * (0.90 * weights.meadow + 0.40 * weights.mud + 0.16 * weights.sand + 0.20 * weights.rock + 0.18 * weights.snow)
  const compacted = wear * (1 - weights.snow * 0.65 - weights.rock * 0.28) * 0.50
  const wetShade = 1 - 0.23 * wetness
  let packed = 0
  for (let i = 0; i < channels.length; i++) {
    const { shift, meadow, sand, snow, mud, rock } = channels[i]
    let channel = weights.meadow * (meadow.start + meadow.delta * shade)
      + weights.sand * (sand.start + sand.delta * shade)
      + weights.snow * (snow.start + snow.delta * shade)
      + weights.mud * (mud.start + mud.delta * shade)
      + weights.rock * (rock.start + rock.delta * shade)
    channel = mix(channel, (seasonal.tint >> shift) & 255, tint)
    channel = mix(channel, (0x725d49 >> shift) & 255, compacted)
    channel = mix(channel, (0x736c63 >> shift) & 255, ash * 0.62) * wetShade
    packed |= Math.round(channel) << shift
  }
  return packed
}

function emptySample<Color extends string | number>(color: Color): NaturalSample<Color> {
  return { grass: 0, wear: 0, wetness: 0, road: 0, water: 0, indoor: 0, rainExposure: 0, locked: 0, biomes: biomeWeights(), color }
}

export function createNaturalField(view: WorldViewV2): Required<NaturalField> {
  const configured = view.floor.nature
  const surface = configured?.enabled === false || !configured ? createNaturalSurface() : configured
  const { biome, season, seed, grass: settings } = surface
  const { heightfield } = view.floor
  const heights = heightfield && decodeHeightfieldRle(heightfield)
  const contacts = createNaturalContacts(view)
  const paint = createNaturalStrokeField(surface.strokes)
  const original = biomeWeights()
  const initial = biomeWeights()
  initial[biome] = 1
  const seasonal = seasonColors[season], relief = reliefBiome[biome]

  function evaluate(xMm: number, yMm: number, out: NaturalSample<string | number>): number {
    if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) throw new RangeError('Expected finite natural surface coordinates')
    const point = { x: xMm, y: yMm }
    const coarse = naturalNoise(xMm / 6800, yMm / 6800, seed ^ 0x34066d1f)
    const fine = naturalNoise(xMm / 1450, yMm / 1450, seed ^ 0x1375873b)
    const slope = heightfield ? 1 - sampleHeightfieldNormal(heightfield, xMm, yMm, heights).y : 0
    const exposedRock = 0.82 * smoothstep01((slope - 0.06) / 0.37)
    const { water, wet, shore, biome: shoreBiome } = contacts.water(point)
    const prop = contacts.prop(point)
    let groundRoad = 0, groundIndoor = 0

    const weights = out.biomes
    // Only an erase stroke needs the original weights after applying paint.
    const naturalBiomes = surface.strokes.length ? original : weights
    copyWeights(naturalBiomes, initial)
    overlayBiome(naturalBiomes, relief, 0.43 * smoothstep01((coarse - 0.46) / 0.45))
    for (const { area, amount } of contacts.ground(point)) {
      if (area.biome) overlayBiome(naturalBiomes, area.biome, amount)
      groundRoad = mix(groundRoad, Number(area.road), amount)
      groundIndoor = mix(groundIndoor, Number(!area.road && !area.biome), amount)
    }
    const road = Math.max(groundRoad, contacts.road(point))
    const foundation = contacts.indoor(point)
    const indoor = Math.max(groundIndoor, foundation)
    const shoulder = smoothstep01(road * (1.2 + fine * 0.75))
    overlayBiome(naturalBiomes, biome === 'sand' ? 'sand' : 'mud', shoulder * 0.53)
    overlayBiome(naturalBiomes, 'rock', exposedRock)
    overlayBiome(naturalBiomes, 'mud', prop.mud)
    overlayBiome(naturalBiomes, 'rock', prop.rock)
    overlayBiome(naturalBiomes, shoreBiome, 0.76 * shore)
    // Soil and contact shade fade out from walls, including freestanding walls.
    const footing = foundation * (0.55 + 0.45 * fine) * (1 - shore)
    overlayBiome(naturalBiomes, 'mud', 0.32 * footing)
    if (season === 'winter') {
      const heightMm = heightfield ? sampleHeightfieldMm(heightfield, xMm, yMm, heights) : 0
      const frost = smoothstep01((coarse + heightMm / 8000 - 0.35) / 0.55)
      overlayBiome(naturalBiomes, 'snow', frost * (0.58 * naturalBiomes.meadow + 0.30 * naturalBiomes.rock) * (1 - shore))
    }

    const naturalWear = Math.max(prop.wear, 0.92 * road, shoulder * 0.64, footing * 0.50, clamp01(surface.wear + (fine - 0.48) * 0.16))
    const naturalWet = Math.max(wet, clamp01(surface.wetness + (coarse - 0.45) * 0.18 - exposedRock * 0.12))
    if (naturalBiomes !== weights) copyWeights(weights, naturalBiomes)
    let wear = naturalWear, wetness = naturalWet, ash = prop.ash, locked = 0, grassOverride = 0, grassTarget = 0, wetPaint = 0
    if (surface.strokes.length) paint(point, (stroke, weight) => {
      if (stroke.kind === 'lock' || stroke.kind === 'unlock') {
        locked = applyNaturalLock(locked, stroke, weight)
        return
      }
      const amount = weight * (1 - locked)
      if (amount <= 0) return
      switch (stroke.kind) {
        case 'biome':
          overlayBiome(weights, stroke.biome, amount)
          ash *= 1 - amount
          break
        case 'wear': wear = mix(wear, stroke.value, amount); break
        case 'wetness':
          wetness = mix(wetness, stroke.value, amount)
          wetPaint = mix(wetPaint, 1, amount)
          break
        case 'grass':
          grassOverride = mix(grassOverride, 1, amount)
          grassTarget = mix(grassTarget, stroke.value, amount)
          break
        case 'erase':
          for (const key of NATURAL_BIOMES) weights[key] = mix(weights[key], naturalBiomes[key], amount)
          wear = mix(wear, naturalWear, amount)
          wetness = mix(wetness, naturalWet, amount)
          wetPaint *= 1 - amount
          ash = mix(ash, prop.ash, amount)
          grassOverride *= 1 - amount
          grassTarget *= 1 - amount
          break
      }
    })

    const naturalGrowth = 0.97 * weights.meadow + 0.15 * weights.sand + 0.13 * weights.snow + 0.51 * weights.mud + 0.18 * weights.rock
    const clumpedGrowth = naturalGrowth * mix(1, mix(0.15, 1, smoothstep01((fine + coarse - 0.40) / 0.95)), settings.clumping)
    const growth = clumpedGrowth * (1 - grassOverride) + grassTarget
    const groundCover = (1 - indoor) * (1 - road) * (1 - water) * (1 - prop.block)
    const grass = clamp01(growth * groundCover * (1 - 0.82 * wear) * (1 - 0.25 * wetness) * (1 - exposedRock * 0.45))
    const rainExposure = (1 - wetPaint) * (1 - locked) * (1 - indoor) * (1 - prop.block) * (1 - wetness)
      * (1 - exposedRock * 0.45) * (0.72 + 0.28 * fine)
    out.grass = grass
    out.wear = wear
    out.wetness = wetness
    out.road = road
    out.water = water
    out.indoor = indoor
    out.rainExposure = rainExposure
    out.locked = locked
    return groundColor(weights, seasonal, clamp01(0.17 + coarse * 0.46 + fine * 0.34 - footing * 0.46 - prop.shade * 0.43), wear, wetness, ash)
  }

  return {
    sample(x, y, out = emptySample('')) {
      out.color = `#${evaluate(x, y, out).toString(16).padStart(6, '0')}`
      return out
    },
    samplePacked(x, y, out = emptySample(0)) {
      out.color = evaluate(x, y, out)
      return out
    },
  }
}
