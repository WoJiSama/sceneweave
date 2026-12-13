import type * as Three from 'three'
import type { MaterialCategory, MaterialTriple, TownMaterials3D, TownRoofTone, WallStyleKind } from '@sceneweave/core'

const wallColors: Record<WallStyleKind, string> = {
  'plaster-timber': '#efe5d1',
  'tavern-masonry': '#d9b77f',
  'ruins-stone': '#e0e4e2',
  'timber-cabin': '#bd906d',
}

const roofColors: Record<TownRoofTone, string> = {
  clay: '#b4664e',
  ochre: '#ce8959',
  slate: '#71829a',
  teal: '#589795',
  sage: '#758d68',
  plum: '#a38daf',
}

const groundStyles = new Map<MaterialCategory, { color: string; repeatMeters: [number, number]; paved?: boolean }>([
  ['path-cobble', { color: '#aaa8a0', repeatMeters: [2.85, 1.56], paved: true }],
  ['stone-floor', { color: '#b7b1a6', repeatMeters: [2.4, 1.6], paved: true }],
  ['ground-grass', { color: '#859563', repeatMeters: [6.4, 6.4] }],
  ['ground-gravel', { color: '#b1a794', repeatMeters: [3.2, 3.2] }],
])

const tilePixels = 256
type Sample = (u: number, v: number) => readonly [color: number, relief?: number]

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

function plaster(u: number, v: number): readonly [number] {
  return [249 + field(u, v, 5, 145) * 7 + field(u, v, 23, 285) * 4 + field(u, v, 91, 392) * 3]
}

function ground(u: number, v: number): readonly [number] {
  return [247 + field(u, v, 7, 418) * 10 + field(u, v, 29, 724) * 4 + field(u, v, 71, 168) * 3]
}

/** Stagger courses irregularly, with restrained differences in neighboring tile widths. */
function courses(columns: number, phases: readonly number[], seed: number) {
  const rows = phases.length
  const joints = phases.map((phase, row) => Array.from({ length: columns }, (_, column) =>
    phase + (noise(column, row, seed) - 0.5) * 0.23))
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

const roofCourses = courses(11, [0.14, 0.63, 0.28, 0.81, 0.41, 0.92, 0.52, 0.03], 421)

/** Overlapping matte clay tiles. V runs from the eave toward the ridge. */
function roof(u: number, v: number): readonly [number, number] {
  const { across, along, variation } = roofCourses(u, v)
  const curve = Math.sin(Math.PI * across) ** 0.85
  const edgeWear = field(u, v, 37, 112)
  const joint = (1 - smooth((Math.min(across, 1 - across) + edgeWear * 0.02) / 0.14)) * (0.28 + 0.72 * Math.sin(Math.PI * along))
  const lap = 1 - smooth(along / 0.17)
  const lip = Math.sin(Math.PI * smooth(along / 0.23)) * (1 - lap)
  const grain = field(u, v, 49, 903)
  const firing = field(u, v, 7, 329) * 8 + field(u, v, 19, 628) * 4
  return [
    245 + variation * 9 + curve * 3 + lip * 4 + firing + grain * 3 - joint * 10 - lap * 19,
    133 + curve * 31 + lip * 8 + grain * 5 - joint * 13 - lap * 34,
  ]
}

const pavingCourses = courses(5, [0.27, 0.77, 0.38, 0.9], 671)

function paving(u: number, v: number): readonly [number, number] {
  const { across, along, variation } = pavingCourses(u, v)
  const vertical = Math.min(across, 1 - across)
  const horizontal = Math.min(along, 1 - along)
  const bevel = smooth((Math.min(vertical, horizontal) + field(u, v, 31, 144) * 0.018) / 0.055)
  const variationInStone = field(u, v, 11, 871) * 5 + field(u, v, 61, 123) * 3
  return [
    226 + bevel * (20 + variation * 10 + variationInStone),
    122 + bevel * (43 + variationInStone * 2),
  ]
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

function gray(bytes: Uint8ClampedArray, offset: number, value: number) {
  bytes[offset] = bytes[offset + 1] = bytes[offset + 2] = value
  bytes[offset + 3] = 255
}

function maps(three: typeof Three, name: string, sample: Sample, bump: boolean) {
  const pixels = tilePixels * tilePixels * 4
  const color = new Uint8ClampedArray(pixels)
  const relief = bump ? new Uint8ClampedArray(pixels) : undefined
  for (let row = 0; row < tilePixels; row++) for (let col = 0; col < tilePixels; col++) {
    const offset = (row * tilePixels + col) * 4
    const [tone, height] = sample((col + 0.5) / tilePixels, (row + 0.5) / tilePixels)
    gray(color, offset, tone)
    if (relief) gray(relief, offset, height ?? 128)
  }
  return {
    map: texture(three, color, name + '/color', three.SRGBColorSpace),
    ...(relief && { bumpMap: texture(three, relief, name + '/height', three.NoColorSpace) }),
  }
}

type Triple = MaterialTriple<Three.Texture>

function createMaterials(three: typeof Three) {
  const plasterMaps = maps(three, 'plaster', plaster, false)
  const roofMaps = maps(three, 'tile', roof, true)
  const pavingMaps = maps(three, 'paving', paving, true)
  const walls = new Map<WallStyleKind, Triple>()
  const roofs = new Map<TownRoofTone, Triple>()
  const combinations = new Map<string, TownMaterials3D<Three.Texture>>()
  const groundMaterials = new Map<MaterialCategory, Triple>()
  let groundMaps: ReturnType<typeof maps> | undefined
  const terrace: Triple = { ...pavingMaps, color: '#b9b3a7', roughness: 0.97, metalness: 0, bumpScale: 0.004, repeatMeters: [2.4, 1.6] }

  return {
    get(style: WallStyleKind, tone: TownRoofTone) {
      const key = style + '/' + tone
      const cached = combinations.get(key)
      if (cached) return cached
      let wall = walls.get(style)
      if (!wall) {
        wall = { ...plasterMaps, color: wallColors[style], roughness: 0.96, metalness: 0, repeatMeters: [2.4, 2.4] }
        walls.set(style, wall)
      }
      let roof = roofs.get(tone)
      if (!roof) {
        roof = { ...roofMaps, color: roofColors[tone], roughness: 0.93, metalness: 0, bumpScale: 0.004, repeatMeters: [2.16, 1.44] }
        roofs.set(tone, roof)
      }
      const materials = { wall, roof, terrace, trimColor: '#63594e', sillColor: '#b1a99a',
        doorColor: '#7e5d46', glassColor: '#68787e', ironColor: '#484842' }
      combinations.set(key, materials)
      return materials
    },
    getGround(category: MaterialCategory, { color, repeatMeters, paved }: NonNullable<ReturnType<typeof groundStyles.get>>) {
      const cached = groundMaterials.get(category)
      if (cached) return cached
      const textures = paved ? pavingMaps : (groundMaps ??= maps(three, 'ground', ground, false))
      const material: Triple = {
        ...textures, color, repeatMeters, roughness: 0.98, metalness: 0,
        ...(paved && { bumpScale: 0.004 }),
      }
      groundMaterials.set(category, material)
      return material
    },
    dispose() {
      for (const { map, bumpMap } of [plasterMaps, roofMaps, pavingMaps]) {
        map.dispose()
        bumpMap?.dispose()
      }
      groundMaps?.map.dispose()
    },
  }
}

export function createTownTextures() {
  const runtimes = new Map<typeof Three, ReturnType<typeof createMaterials>>()
  function getRuntime(three: typeof Three) {
    let runtime = runtimes.get(three)
    if (!runtime) {
      runtime = createMaterials(three)
      runtimes.set(three, runtime)
    }
    return runtime
  }
  return {
    get(three: typeof Three, style: WallStyleKind, tone: TownRoofTone) {
      return getRuntime(three).get(style, tone)
    },
    getGround(three: typeof Three, category: MaterialCategory) {
      const kind = category === 'path-gravel' ? 'stone-floor' : category
      const style = groundStyles.get(kind)
      return style && getRuntime(three).getGround(kind, style)
    },
    disposeAll() {
      for (const runtime of runtimes.values()) runtime.dispose()
      runtimes.clear()
    },
  }
}
