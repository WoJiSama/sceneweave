import type * as Three from 'three'

export type PropSurfaceKind = 'wood' | 'stone' | 'iron' | 'cloth' | 'ceramic'

type TexturedSurfaceKind = Exclude<PropSurfaceKind, 'ceramic'>
type SurfaceTextures = {
  map: Three.DataTexture
  bumpMap: Three.DataTexture
  roughnessMap: Three.DataTexture
  bumpScale: number
}

const SIZE = 256
const TAU = Math.PI * 2
const bumpScales = { wood: 0.014, stone: 0.018, iron: 0.011, cloth: 0.012 } as const

function hash(x: number, y: number, seed: number): number {
  let bits = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ seed
  bits = Math.imul(bits ^ (bits >>> 13), 1274126177)
  return ((bits ^ (bits >>> 16)) >>> 0) / 4294967295
}

function wrap(value: number, period: number): number {
  return ((value % period) + period) % period
}

/** Periodic lattice noise keeps the low-frequency stains continuous across repeats. */
function noise(u: number, v: number, columns: number, rows: number, seed: number): number {
  const x = u * columns, y = v * rows
  const left = Math.floor(x), top = Math.floor(y)
  const dx = x - left, dy = y - top
  const tx = dx * dx * (3 - 2 * dx), ty = dy * dy * (3 - 2 * dy)
  const a = hash(wrap(left, columns), wrap(top, rows), seed)
  const b = hash(wrap(left + 1, columns), wrap(top, rows), seed)
  const c = hash(wrap(left, columns), wrap(top + 1, rows), seed)
  const d = hash(wrap(left + 1, columns), wrap(top + 1, rows), seed)
  return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty
}

function hammerDent(u: number, v: number): number {
  const x = u * 24, y = v * 24
  const left = Math.floor(x), top = Math.floor(y)
  let distance = 1
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const column = wrap(left + dx, 24), row = wrap(top + dy, 24)
    const px = left + dx + 0.2 + hash(column, row, 71) * 0.6
    const py = top + dy + 0.2 + hash(column, row, 73) * 0.6
    distance = Math.min(distance, Math.hypot(x - px, y - py))
  }
  return Math.max(0, 1 - distance / 0.63) ** 2
}

function byte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}

function createSurface(three: typeof Three, kind: TexturedSurfaceKind): SurfaceTextures {
  const color = new Uint8Array(SIZE * SIZE * 4)
  // Three reads bump in R and roughness in G. Both are unencoded linear
  // channels with the same UVs and mip chain, separate from the sRGB albedo.
  const relief = new Uint8Array(color.length)
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const u = x / SIZE, v = y / SIZE
    const fine = hash(x, y, 97) * 2 - 1
    let brightness: number, height: number, grainRoughness: number
    if (kind === 'wood') {
      const bend = noise(u, v, 6, 3, 11) * 1.7 + Math.sin(v * TAU * 2) * 0.17
      const fiber = Math.sin(u * TAU * 27 + bend)
      const pores = ((Math.sin(u * TAU * 81 + bend * 3) + 1) / 2) ** 12
      const knocks = Math.max(0, noise(u, v, 37, 31, 13) - 0.72) / 0.28
      brightness = 231 + fiber * 7 + fine * 2 - pores * 25 - knocks * 24
      height = 0.53 + fiber * 0.09 + fine * 0.018 - pores * 0.17 - knocks * 0.21
      grainRoughness = 245 + pores * 9 - fiber * 3 + knocks * 5
    } else if (kind === 'stone') {
      const grain = noise(u, v, 73, 73, 23) * 2 - 1
      const contour = Math.abs(noise(u, v, 11, 13, 29) - 0.5)
      const crack = Math.max(0, 1 - contour / 0.018) * noise(u, v, 7, 9, 31)
      const patina = Math.max(0, 0.47 - noise(u, v, 5, 5, 37)) / 0.47
      brightness = 230 + grain * 10 + fine * 8 - crack * 32 - patina * 13
      height = 0.53 + grain * 0.17 + fine * 0.055 - crack * 0.27 - patina * 0.04
      grainRoughness = 247 + grain * 5 + patina * 8
    } else if (kind === 'iron') {
      const dent = hammerDent(u, v)
      const oxide = Math.max(0, noise(u, v, 7, 7, 43) - 0.47) / 0.53
      brightness = 231 - dent * 21 - oxide * 25 + fine * 5
      height = 0.58 - dent * 0.33 + fine * 0.027 - oxide * 0.05
      grainRoughness = 230 + oxide * 22 + dent * 8 + fine * 3
    } else {
      const warp = Math.cos(u * TAU * 64), weft = Math.cos(v * TAU * 64)
      const over = (Math.floor(u * 64) + Math.floor(v * 64)) % 2 === 0
      const yarn = over ? warp * 0.75 + weft * 0.25 : weft * 0.75 + warp * 0.25
      const gaps = Math.max(0, -warp) * Math.max(0, -weft)
      const stain = Math.max(0, noise(u, v, 5, 7, 53) - 0.4) / 0.6
      brightness = 230 + yarn * 12 + fine * 3 - gaps * 14 - stain * 13
      height = 0.54 + yarn * 0.19 - gaps * 0.14 + fine * 0.02
      grainRoughness = 247 - yarn * 4 + stain * 7
    }
    const i = (y * SIZE + x) * 4
    const warmth = kind === 'wood' || kind === 'cloth' ? 2 : 0
    color[i] = byte(brightness + warmth)
    color[i + 1] = byte(brightness)
    color[i + 2] = byte(brightness - warmth)
    relief[i] = byte(height * 255)
    relief[i + 1] = byte(grainRoughness)
    color[i + 3] = relief[i + 2] = relief[i + 3] = 255
  }

  function texture(pixels: Uint8Array, channel: string, colorSpace: Three.ColorSpace): Three.DataTexture {
    const result = new three.DataTexture(pixels, SIZE, SIZE, three.RGBAFormat, three.UnsignedByteType)
    result.name = `fantasy-prop/${kind}/${channel}`
    result.colorSpace = colorSpace
    result.wrapS = result.wrapT = three.RepeatWrapping
    result.magFilter = three.LinearFilter
    result.minFilter = three.LinearMipmapLinearFilter
    result.generateMipmaps = true
    result.anisotropy = 4
    result.needsUpdate = true
    return result
  }

  const linear = texture(relief, 'height-roughness', three.NoColorSpace)
  linear.userData.staticSurface = true
  return {
    map: texture(color, 'color', three.SRGBColorSpace),
    bumpMap: linear,
    roughnessMap: linear,
    bumpScale: bumpScales[kind],
  }
}

/** Four shared masters use about 2.7 MiB including mipmaps. Weathering only changes materials. */
export function createFantasyPropTextures() {
  const instances = new Map<typeof Three, Map<TexturedSurfaceKind, SurfaceTextures>>()
  return {
    get(three: typeof Three, kind: PropSurfaceKind): SurfaceTextures | undefined {
      // Glazed pottery and wax retain their smooth highlights without a stone bump map.
      if (kind === 'ceramic') return undefined
      let surfaces = instances.get(three)
      if (!surfaces) instances.set(three, surfaces = new Map())
      let surface = surfaces.get(kind)
      if (!surface) surfaces.set(kind, surface = createSurface(three, kind))
      return surface
    },
    disposeAll(): void {
      for (const surfaces of instances.values()) for (const surface of surfaces.values()) {
        surface.map.dispose()
        surface.bumpMap.dispose()
      }
      instances.clear()
    },
  }
}

export type FantasyPropTextures = ReturnType<typeof createFantasyPropTextures>

let defaultPropTextures: FantasyPropTextures | undefined

export function getDefaultFantasyPropTextures(): FantasyPropTextures {
  return defaultPropTextures ??= createFantasyPropTextures()
}

export function disposeDefaultFantasyPropTextures(): void {
  defaultPropTextures?.disposeAll()
  defaultPropTextures = undefined
}
