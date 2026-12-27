import type * as Three from 'three'
import type { MaterialCategory, MaterialTriple, TownMaterials3D, TownMaterialsContext, TownRoofTone, WallStyleKind } from '@sceneweave/core'
import type { QuaterniusSurfaceKey, QuaterniusSurfaceStore } from './quaternius-surfaces.js'

const wallColors: Record<WallStyleKind, string> = {
  'plaster-timber': '#d6c3a5',
  'tavern-masonry': '#cdb896',
  'timber-cabin': '#8c694b',
  'ruins-stone': '#8e8777',
  'dungeon-stone': '#4b4e54',
  'cavern-rock': '#574e45',
}

const roofColors: Record<TownRoofTone, string> = {
  clay: '#9d533c', ochre: '#a87444', slate: '#596471',
  sage: '#6d7550', teal: '#516863', plum: '#74504c',
}

type RoofMaterial = NonNullable<TownMaterialsContext['roofMaterial']>
type Weathering = NonNullable<TownMaterialsContext['weatheringLevel']>
type Triple = MaterialTriple<Three.Texture>
type Sample = (u: number, v: number) => readonly [red: number, green: number, blue: number, height: number, roughness: number]

const defaultRoof: Record<TownRoofTone, RoofMaterial> = {
  clay: 'terracotta', plum: 'terracotta', ochre: 'wood-shingle', sage: 'wood-shingle', slate: 'slate', teal: 'slate',
}

const wallSettings: Record<WallStyleKind, { name: string; bumpScale: number; repeatMeters: [number, number] }> = {
  'plaster-timber': { name: 'plaster', bumpScale: 0.015, repeatMeters: [2.4, 2.4] },
  'tavern-masonry': { name: 'tavern-plaster', bumpScale: 0.015, repeatMeters: [2.4, 2.4] },
  'timber-cabin': { name: 'timber', bumpScale: 0.021, repeatMeters: [2.6, 2.4] },
  'ruins-stone': { name: 'ruins-stone', bumpScale: 0.024, repeatMeters: [2.6, 2.3] },
  'dungeon-stone': { name: 'dungeon-stone', bumpScale: 0.029, repeatMeters: [2.6, 2.5] },
  'cavern-rock': { name: 'cavern-rock', bumpScale: 0.036, repeatMeters: [2.9, 2.6] },
}

const weathering: Record<Weathering, { brightness: number; saturation: number; roughness: number; bump: number }> = {
  clean: { brightness: 1.06, saturation: 1.06, roughness: 0.88, bump: 0.78 },
  'lived-in': { brightness: 1.03, saturation: 1.03, roughness: 0.92, bump: 0.9 },
  weathered: { brightness: 1, saturation: 1, roughness: 0.96, bump: 1 },
  ruined: { brightness: 0.89, saturation: 0.88, roughness: 0.99, bump: 1.18 },
}

// Multipliers vary neighboring buildings without creating more texture images.
const variants = [[1, 1, 1], [0.94, 0.96, 1.02], [1.02, 0.96, 0.91], [0.91, 0.93, 0.92]] as const
const tilePixels = 256

function noise(x: number, y: number, seed: number): number {
  let bits = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x5f356495) ^ seed
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d)
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b)
  return ((bits ^ (bits >>> 16)) >>> 0) / 0xffffffff
}

function wrap(value: number, length: number): number {
  return ((value % length) + length) % length
}

function smooth(value: number): number {
  const t = Math.max(0, Math.min(1, value))
  return t * t * (3 - 2 * t)
}

function mix(a: number, b: number, amount: number): number {
  return a + (b - a) * amount
}

/** A periodic value-noise field keeps the generated images tileable. */
function field(u: number, v: number, cells: number, seed: number): number {
  const x = u * cells, y = v * cells
  const i = Math.floor(x), j = Math.floor(y)
  const s = smooth(x - i), t = smooth(y - j)
  const x0 = wrap(i, cells), x1 = wrap(i + 1, cells)
  const y0 = wrap(j, cells), y1 = wrap(j + 1, cells)
  const lower = noise(x0, y0, seed) * (1 - s) + noise(x1, y0, seed) * s
  const upper = noise(x0, y1, seed) * (1 - s) + noise(x1, y1, seed) * s
  return lower * (1 - t) + upper * t - 0.5
}

function grit(u: number, v: number, seed: number): number {
  return noise(Math.floor(u * tilePixels), Math.floor(v * tilePixels), seed) - 0.5
}

/** Courses meet at the tile boundary and vary in width from stone to stone. */
function courses(columns: number, phases: readonly number[], seed: number) {
  const rows = phases.length
  const joints = phases.map((phase, row) => Array.from({ length: columns }, (_, column) =>
    phase + (noise(column, row, seed) - 0.5) * 0.3))
  return (u: number, v: number) => {
    const course = v * rows
    const row = Math.floor(course)
    const x = u * columns
    const boundary = (column: number) => column + joints[row][wrap(column, columns)]
    let column = Math.floor(x - phases[row])
    if (x < boundary(column)) column--
    else if (x > boundary(column + 1)) column++
    const left = boundary(column)
    return {
      across: (x - left) / (boundary(column + 1) - left), along: course - row,
      variation: noise(wrap(column, columns), row, seed ^ 0x28fc621) - 0.5,
    }
  }
}

function plaster(seed: number): Sample {
  return (u, v) => {
    const broad = field(u, v, 4, seed) * 20 + field(u, v, 11, seed + 1) * 14
    const fine = field(u, v, 29, seed + 2) * 8 + field(u, v, 71, seed + 3) * 5 + grit(u, v, seed + 4) * 5
    const repair = smooth((field(u, v, 6, seed + 5) - 0.16) / 0.18) * 10
    const stain = smooth((field(u, v, 8, seed + 6) - 0.16) / 0.2) * 13
    const value = broad + fine + repair - stain
    return [241 + value, 236 + value * 0.94, 225 + value * 0.8,
      132 + fine * 1.2 + broad * 0.25 + repair * 0.35, 240 + fine * 0.5 + stain * 0.3]
  }
}

interface StoneOptions {
  seed: number
  columns: number
  phases: number[]
  grout: readonly [number, number, number]
  rounded?: boolean
}

function stone({ seed, columns, phases, grout, rounded = false }: StoneOptions): Sample {
  const blocks = courses(columns, phases, seed)
  return (u, v) => {
    const { across, along, variation } = blocks(u, v)
    const x = Math.min(across, 1 - across), y = Math.min(along, 1 - along)
    const corner = 0.18 - Math.hypot(Math.max(0, 0.18 - x), Math.max(0, 0.18 - y))
    const edge = (rounded ? Math.min(x, y, corner) : Math.min(x, y))
      + field(u, v, 21, seed + 1) * 0.028 + field(u, v, 47, seed + 2) * 0.012
    const face = smooth((edge - 0.018) / 0.055)
    const grain = field(u, v, 13, seed + 3) * 14 + field(u, v, 53, seed + 4) * 10 + grit(u, v, seed + 5) * 7
    const moss = smooth((field(u, v, 17, seed + 6) - 0.2) / 0.17) * (1 - smooth((edge + 0.025) / 0.14)) * 0.6
    const crack = variation > 0.13 && Math.abs(across - 0.48 + 0.05 * Math.sin(along * 15)) < 0.009
      && along > 0.15 && along < 0.72 ? 1 : 0
    const shade = variation * 38 + grain - crack * 30
    const r = mix(grout[0], 222 + shade + variation * 8, face)
    const g = mix(grout[1], 216 + shade, face)
    const b = mix(grout[2], 204 + shade - variation * 9, face)
    return [mix(r, 128, moss), mix(g, 144, moss), mix(b, 98, moss),
      58 + face * (115 + grain * 1.6 + variation * 22 - crack * 28), 231 + face * 12 + grain * 0.5]
  }
}

const cabinBoards = courses(3, [0.05, 0.59, 0.18, 0.72, 0.32, 0.84, 0.43, 0.94, 0.52], 731)
function timber(u: number, v: number): ReturnType<Sample> {
  const { across, along, variation } = cabinBoards(u, v)
  const edge = Math.min(along, 1 - along)
  const seam = 1 - smooth(edge / 0.08)
  const end = 1 - smooth(Math.min(across, 1 - across) / 0.025)
  const warp = field(u, v, 9, 820)
  const fibers = Math.sin(along * 52 + warp * 5 + Math.sin(across * 10) * 0.8) * 5
    + Math.sin(across * 76 + warp * 4) * 2
  const knotX = (across - (0.48 + variation * 0.4)) * 4
  const knotY = (along - 0.5) * 2.4
  const knotRadius = Math.hypot(knotX, knotY)
  const knot = (1 - smooth(knotRadius / 0.3)) * (5 + 8 * Math.cos(knotRadius * 28))
  const grain = field(u, v, 31, 821) * 10 + grit(u, v, 822) * 5 + fibers - knot
  const shade = (variation * 32 - end * 25) * (1 - seam) + grain - seam * 55
    + Math.sin(Math.PI * smooth(edge / 0.16)) * 8
  return [226 + shade, 211 + shade * 0.94, 192 + shade * 0.85,
    145 + grain * 1.3 - seam * 62 - end * 27 * (1 - seam) + Math.sin(Math.PI * along) * 12, 238 + grain * 0.4]
}

const roofCourses = courses(10, [0.08, 0.58, 0.21, 0.72, 0.33, 0.84, 0.45, 0.96], 421)
function roofing(kind: 'terracotta' | 'slate' | 'wood-shingle'): Sample {
  return (u, v) => {
    const { across, along, variation } = roofCourses(u, v)
    const edge = Math.min(along, 1 - along)
    const lap = 1 - smooth(edge / 0.1)
    const split = 1 - smooth((Math.min(across, 1 - across) + field(u, v, 43, 922) * 0.01) / 0.045)
    const grain = field(u, v, 19, 929) * 10 + field(u, v, 61, 930) * 8 + grit(u, v, 931) * 5
    const moss = smooth((field(u, v, 15, 932) - 0.2) / 0.2) * (0.2 + lap * 0.45)
    const curve = Math.sin(Math.PI * across)
    const fiber = kind === 'wood-shingle' ? Math.sin(across * 65 + field(u, v, 13, 933) * 5) * 6 : 0
    const fleck = kind === 'slate' ? field(u, v, 67, 934) * 12 : 0
    const ridge = kind === 'terracotta' ? curve * 17 : 4
    const shade = variation * 35 + grain + fiber + fleck + ridge - lap * 46 - split * 39
    const base = kind === 'terracotta' ? [227, 214, 201] : kind === 'slate' ? [216, 220, 222] : [225, 216, 198]
    return [mix(base[0] + shade, 142, moss), mix(base[1] + shade, 157, moss), mix(base[2] + shade, 108, moss),
      150 + ridge * 2 + grain + fiber - lap * 62 - split * 43, 235 + grain * 0.5 + lap * 8]
  }
}

function thatch(u: number, v: number): ReturnType<Sample> {
  const layer = wrap(v * 9 + Math.sin(u * Math.PI * 4) * 0.08, 1)
  const lap = 1 - smooth(Math.min(layer, 1 - layer) / 0.12)
  const stems = Math.sin(u * Math.PI * 166 + v * Math.PI * 18 + Math.sin(v * Math.PI * 8) * 1.5) * 10
    + Math.sin(u * Math.PI * 234 - v * Math.PI * 12) * 5
  const grain = field(u, v, 9, 552) * 17 + field(u, v, 39, 553) * 9 + grit(u, v, 554) * 7
  const shade = stems + grain - lap * 42
  return [222 + shade, 211 + shade, 181 + shade * 0.8, 141 + stems * 1.6 + grain - lap * 54, 242 + grain * 0.5]
}

function grass(u: number, v: number): ReturnType<Sample> {
  const broad = field(u, v, 5, 304) * 44 + field(u, v, 13, 305) * 32
  const fine = field(u, v, 47, 306) * 18 + grit(u, v, 307) * 12
  const dry = smooth((field(u, v, 8, 308) - 0.05) / 0.28)
  const blades = Math.sin(u * Math.PI * 130 + Math.sin(v * Math.PI * 12) * 2) * 3
    + Math.sin(u * Math.PI * 82 + v * Math.PI * 30) * 3
  const shade = broad + fine + blades
  return [194 + shade + dry * 22, 213 + shade * 0.8 + dry * 5, 174 + shade * 0.7 - dry * 12,
    130 + fine * 1.6 + blades * 2 + broad * 0.25, 238 + fine * 0.5 + dry * 6]
}

function gravel(u: number, v: number): ReturnType<Sample> {
  const earth = field(u, v, 5, 605) * 40 + field(u, v, 17, 606) * 28 + field(u, v, 53, 607) * 15
  const speck = grit(u, v, 608)
  const pebble = smooth((field(u, v, 83, 609) - 0.13) / 0.2) * 26
  const shade = earth + speck * 18 + pebble
  return [213 + shade, 196 + shade * 0.92, 169 + shade * 0.8,
    125 + speck * 18 + pebble * 1.1 + earth * 0.45, 239 + speck * 8 + pebble * 0.3]
}

function cavernRock(seed: number): Sample {
  return (u, v) => {
    const warp = field(u, v, 4, seed) * 0.12 + field(u, v, 9, seed + 1) * 0.05
    const strata = Math.sin((v + warp) * Math.PI * 10) * 18 + field(u, v, 6, seed + 2) * 34
    const fissure = Math.abs(field(u, v, 11, seed + 3) + field(u, v, 23, seed + 4) * 0.45)
    const crack = 1 - smooth(fissure / 0.065)
    const micro = field(u, v, 31, seed + 5) * 16 + grit(u, v, seed + 6) * 11
    const baseMoss = smooth((1 - v - 0.58 + field(u, v, 7, seed + 7) * 0.25) / 0.22) * 0.48
    const shade = strata + micro - crack * 46
    const r = mix(106 + shade, 68, baseMoss)
    const g = mix(97 + shade * 0.94, 82, baseMoss)
    const b = mix(86 + shade * 0.88, 56, baseMoss)
    return [r, g, b, 132 + strata * 1.4 + micro * 1.2 - crack * 76, 236 + crack * 12 + micro * 0.4]
  }
}

const samples: Record<string, Sample> = {
  plaster: plaster(145), 'tavern-plaster': plaster(246), timber,
  'ruins-stone': stone({ seed: 330, columns: 5, phases: [0.1, 0.59, 0.25, 0.78, 0.39, 0.92], grout: [106, 102, 95] }),
  'dungeon-stone': stone({ seed: 519, columns: 4, phases: [0.08, 0.57, 0.22, 0.74, 0.38], grout: [31, 33, 37] }),
  'cavern-rock': cavernRock(617),
  dado: stone({ seed: 470, columns: 5, phases: [0.15, 0.64, 0.31, 0.84], grout: [113, 103, 92] }),
  terracotta: roofing('terracotta'), slate: roofing('slate'), 'wood-shingle': roofing('wood-shingle'), thatch,
  paving: stone({ seed: 671, columns: 6, phases: [0.12, 0.62, 0.26, 0.77, 0.39, 0.9], grout: [107, 99, 86], rounded: true }),
  'stone-floor': stone({ seed: 772, columns: 5, phases: [0.11, 0.61, 0.27, 0.79, 0.4], grout: [108, 104, 96] }),
  grass, gravel,
}

function texture(three: typeof Three, bytes: Uint8ClampedArray, name: string, colorSpace: Three.ColorSpace) {
  const map = new three.DataTexture(bytes, tilePixels, tilePixels, three.RGBAFormat, three.UnsignedByteType)
  map.name = `fantasy-medieval/town/${name}`
  map.colorSpace = colorSpace
  map.wrapS = map.wrapT = three.RepeatWrapping
  map.magFilter = three.LinearFilter
  map.minFilter = three.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.anisotropy = 4
  map.needsUpdate = true
  return map
}

function maps(three: typeof Three, name: string, sample: Sample) {
  const pixels = tilePixels * tilePixels * 4
  const color = new Uint8ClampedArray(pixels)
  const height = new Uint8ClampedArray(pixels)
  const roughness = new Uint8ClampedArray(pixels)
  for (let row = 0; row < tilePixels; row++) for (let col = 0; col < tilePixels; col++) {
    const offset = (row * tilePixels + col) * 4
    const [red, green, blue, relief, matte] = sample((col + 0.5) / tilePixels, (row + 0.5) / tilePixels)
    color[offset] = red
    color[offset + 1] = green
    color[offset + 2] = blue
    color[offset + 3] = 255
    height[offset] = height[offset + 1] = height[offset + 2] = relief
    height[offset + 3] = 255
    roughness[offset] = roughness[offset + 1] = roughness[offset + 2] = matte
    roughness[offset + 3] = 255
  }
  return {
    map: texture(three, color, name + '/color', three.SRGBColorSpace),
    bumpMap: texture(three, height, name + '/height', three.NoColorSpace),
    roughnessMap: texture(three, roughness, name + '/roughness', three.NoColorSpace),
  }
}

function adjustedColor(color: string, level: Weathering, variant: number, cap = false): string {
  const base = [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16))
  const { brightness, saturation } = weathering[level]
  const luminance = base[0] * 0.2126 + base[1] * 0.7152 + base[2] * 0.0722
  const channels = base.map((channel, index) => {
    // Leave headroom below the plaster ceiling for visible age-related changes.
    const adjusted = (luminance + (channel - luminance) * saturation) * brightness * (cap ? 0.94 : 1) * variants[variant][index]
    return Math.max(0, Math.min(cap ? channel : 255, Math.round(adjusted))).toString(16).padStart(2, '0')
  })
  return `#${channels.join('')}`
}

const quaterniusWall: Record<WallStyleKind, { key: QuaterniusSurfaceKey; color: string }> = {
  'plaster-timber': { key: 'plaster', color: '#f7f0e4' },
  'tavern-masonry': { key: 'plaster', color: '#f1e7d5' },
  'timber-cabin': { key: 'wood-dark', color: '#f0e6dc' },
  'ruins-stone': { key: 'uneven-stone', color: '#ede7dc' },
  'dungeon-stone': { key: 'uneven-stone', color: '#6b6f78' },
  'cavern-rock': { key: 'uneven-stone', color: '#70655a' },
}

const quaterniusRoof: Record<TownRoofTone, { key: QuaterniusSurfaceKey; color: string }> = {
  clay: { key: 'round-tiles', color: '#ffffff' },
  ochre: { key: 'round-tiles-neutral', color: '#d89f64' },
  slate: { key: 'round-tiles-neutral', color: '#7f95ab' },
  sage: { key: 'round-tiles-neutral', color: '#8fa872' },
  teal: { key: 'round-tiles-neutral', color: '#709a92' },
  plum: { key: 'round-tiles-neutral', color: '#aa7772' },
}

function createMaterials(three: typeof Three, quaternius?: QuaterniusSurfaceStore) {
  const useQuaternius = Boolean(quaternius?.isActive())
  const images = new Map<string, ReturnType<typeof maps>>()
  const combinations = new Map<string, TownMaterials3D<Three.Texture>>()
  const walls = new Map<string, Triple>()
  const roofs = new Map<string, Triple>()
  const dados = new Map<string, Triple>()
  const groundMaterials = new Map<string, Triple>()
  const getMaps = (name: string) => {
    let result = images.get(name)
    if (!result) {
      result = maps(three, name, samples[name])
      images.set(name, result)
    }
    return result
  }
  const terrace = () => {
    let result = groundMaterials.get('terrace')
    if (!result) {
      result = useQuaternius && quaternius
        ? quaternius.get(three, 'brick', { color: '#eae3d6', roughness: 0.96, repeatMeters: [2.4, 2.0] })
        : { ...getMaps('stone-floor'), color: '#9c9282', roughness: 0.98, metalness: 0,
          bumpScale: 0.016, repeatMeters: [2.3, 1.9] }
      groundMaterials.set('terrace', result)
    }
    return result
  }
  return {
    get(style: WallStyleKind, tone: TownRoofTone, context?: TownMaterialsContext) {
      const variant = ((context?.variant ?? 0) % 4 + 4) % 4
      const level = context?.weatheringLevel ?? 'weathered'
      const roofMaterial = context?.roofMaterial ?? defaultRoof[tone]
      const key = `${style}/${tone}/${roofMaterial}/${level}/${variant}`
      const cached = combinations.get(key)
      if (cached) return cached
      const profile = weathering[level]
      const quaterniusPlasterTints = ['#f7efe0', '#ecd7b4', '#e8ccb0', '#e3dfd5'] as const
      const wallKey = `${style}/${level}/${variant}`
      let wall = walls.get(wallKey)
      let upperWall: Triple | undefined
      if (!wall) {
        if (useQuaternius && quaternius) {
          const q = quaterniusWall[style]
          const tint = style === 'plaster-timber' ? quaterniusPlasterTints[variant] : q.color
          wall = quaternius.get(three, q.key, {
            color: adjustedColor(tint, level, variant, style !== 'plaster-timber'),
            roughness: profile.roughness,
          })
        } else {
          const settings = wallSettings[style]
          wall = { ...getMaps(settings.name), color: adjustedColor(wallColors[style], level, variant, style === 'plaster-timber'),
            roughness: profile.roughness, metalness: 0, bumpScale: settings.bumpScale * profile.bump, repeatMeters: settings.repeatMeters }
        }
        walls.set(wallKey, wall)
      }
      // Classic medieval two-tone houses: rough stone ground floor + warm half-timbered plaster upper storeys.
      if (useQuaternius && quaternius && (style === 'tavern-masonry' || (style === 'timber-cabin' && variant % 2 === 0))) {
        const upperKey = `upper-plaster/${level}/${variant}`
        upperWall = walls.get(upperKey)
        if (!upperWall) {
          upperWall = quaternius.get(three, 'plaster', {
            color: adjustedColor(quaterniusPlasterTints[(variant + 1) % 4], level, variant),
            roughness: profile.roughness,
          })
          walls.set(upperKey, upperWall)
        }
      }
      const roofKey = `${tone}/${roofMaterial}/${level}/${variant}`
      let roof = roofs.get(roofKey)
      if (!roof) {
        if (useQuaternius && quaternius && roofMaterial !== 'thatch') {
          const q = quaterniusRoof[tone]
          const key: QuaterniusSurfaceKey = roofMaterial === 'wood-shingle' && tone === 'ochre' ? 'wood-dark' : q.key
          const baseColor = key === 'wood-dark' ? '#e8d4bc' : q.color
          roof = quaternius.get(three, key, {
            color: adjustedColor(baseColor, level, variant),
            roughness: profile.roughness,
          })
        } else {
          const name = roofMaterial === 'stone' ? 'slate' : roofMaterial
          const bumpScale = roofMaterial === 'terracotta' ? 0.024 : roofMaterial === 'wood-shingle' ? 0.02
            : roofMaterial === 'stone' ? 0.022 : 0.019
          roof = { ...getMaps(name), color: adjustedColor(roofColors[tone], level, variant), roughness: profile.roughness,
            metalness: 0, bumpScale: bumpScale * profile.bump, repeatMeters: [2.16, 1.44] }
        }
        roofs.set(roofKey, roof)
      }
      let groundDado: Triple | undefined
      if (style === 'tavern-masonry' || (useQuaternius && style === 'plaster-timber')) {
        const dadoKey = `${style}/${level}/${variant}`
        groundDado = dados.get(dadoKey)
        if (!groundDado) {
          groundDado = useQuaternius && quaternius
            ? quaternius.get(three, style === 'plaster-timber' ? 'uneven-stone' : 'brick', {
              color: adjustedColor('#efe8dc', level, variant),
              roughness: profile.roughness,
              repeatMeters: [2.3, 1.35],
            })
            : { ...getMaps('dado'), color: adjustedColor('#998d78', level, variant), roughness: profile.roughness,
              metalness: 0, bumpScale: 0.022 * profile.bump, repeatMeters: [2.4, 1.2] }
          dados.set(dadoKey, groundDado)
        }
      }
      const result: TownMaterials3D<Three.Texture> = useQuaternius
        ? {
          wall, ...(upperWall && { upperWall }), roof, terrace: terrace(), ...(groundDado && { groundDado }),
          trimColor: '#6d4a32', beamColor: '#5c3c27', sillColor: '#b5a690',
          doorColor: '#845938', glassColor: '#5c727a', ironColor: '#45403c',
        }
        : {
          wall, roof, terrace: terrace(), ...(groundDado && { groundDado }),
          trimColor: '#4c3423', beamColor: '#3f2a1c', sillColor: '#8f8472',
          doorColor: '#66462f', glassColor: '#4d5d63', ironColor: '#3a3632',
        }
      combinations.set(key, result)
      return result
    },
    getGround(category: MaterialCategory) {
      const kind = category === 'path-gravel' ? 'stone-floor' : category
      const settings = kind === 'path-cobble' ? { name: 'paving', color: '#9e9483', bumpScale: 0.019, repeatMeters: [2, 1.8] as [number, number] }
        : kind === 'stone-floor' ? { name: 'stone-floor', color: '#9a9285', bumpScale: 0.017, repeatMeters: [2.3, 1.9] as [number, number] }
          : kind === 'ground-grass' ? { name: 'grass', color: '#778357', bumpScale: 0.015, repeatMeters: [3.2, 3.2] as [number, number] }
            : kind === 'ground-gravel' ? { name: 'gravel', color: '#a19278', bumpScale: 0.016, repeatMeters: [2.2, 2.2] as [number, number] }
              : undefined
      if (!settings) return undefined
      let result = groundMaterials.get(kind)
      if (!result) {
        if (useQuaternius && quaternius) {
          const qKey: QuaterniusSurfaceKey = kind === 'path-cobble' ? 'cobble'
            : kind === 'stone-floor' ? 'uneven-stone'
              : kind === 'ground-grass' ? 'grass' : 'gravel'
          result = quaternius.get(three, qKey, {
            color: qKey === 'grass' ? '#ffffff' : '#f2ece2',
            roughness: 0.96,
          })
        } else {
          result = { ...getMaps(settings.name), color: settings.color, roughness: 0.98, metalness: 0,
            bumpScale: settings.bumpScale, repeatMeters: settings.repeatMeters }
        }
        groundMaterials.set(kind, result)
      }
      return result
    },
    dispose() {
      for (const { map, bumpMap, roughnessMap } of images.values()) {
        map.dispose()
        bumpMap.dispose()
        roughnessMap.dispose()
      }
      images.clear()
    },
  }
}

export function createTownTextures(quaternius?: QuaterniusSurfaceStore) {
  const runtimes = new Map<typeof Three, ReturnType<typeof createMaterials>>()
  function getRuntime(three: typeof Three) {
    let runtime = runtimes.get(three)
    if (!runtime) {
      runtime = createMaterials(three, quaternius)
      runtimes.set(three, runtime)
    }
    return runtime
  }
  return {
    get(three: typeof Three, style: WallStyleKind, tone: TownRoofTone, context?: TownMaterialsContext) {
      return getRuntime(three).get(style, tone, context)
    },
    getGround(three: typeof Three, category: MaterialCategory) {
      return getRuntime(three).getGround(category)
    },
    disposeAll() {
      for (const runtime of runtimes.values()) runtime.dispose()
      runtimes.clear()
    },
  }
}
