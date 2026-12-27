import type * as Three from 'three'
import type { MaterialTriple } from '@sceneweave/core'

declare const __SCENEWEAVE_ASSET_PACKS__: readonly string[] | undefined

export type QuaterniusSurfaceKey =
  | 'plaster' | 'brick' | 'red-brick' | 'uneven-stone' | 'cobble'
  | 'round-tiles' | 'round-tiles-neutral' | 'wood-light' | 'wood-dark'
  | 'grass' | 'gravel'

export interface QuaterniusSurfaceConfig {
  readonly key: QuaterniusSurfaceKey
  readonly color: string
  readonly normal: string
  readonly roughness: string
  readonly repeatMeters: readonly [number, number]
  readonly normalScale: readonly [number, number]
}

interface SurfaceDef {
  color: string
  normal: string
  roughness: string
  repeatMeters: [number, number]
  normalScale: [number, number]
}

const SURFACES: Record<QuaterniusSurfaceKey, SurfaceDef> = {
  plaster: {
    color: 'plaster-color.webp', normal: 'plaster-normal.webp', roughness: 'plaster-roughness.webp',
    repeatMeters: [3.2, 3.0], normalScale: [0.55, 0.55],
  },
  brick: {
    color: 'brick-color.webp', normal: 'brick-normal.webp', roughness: 'brick-roughness.webp',
    repeatMeters: [2.4, 2.2], normalScale: [0.85, 0.85],
  },
  'red-brick': {
    color: 'red-brick-color.webp', normal: 'brick-normal.webp', roughness: 'brick-roughness.webp',
    repeatMeters: [2.4, 2.2], normalScale: [0.85, 0.85],
  },
  'uneven-stone': {
    color: 'uneven-stone-color.webp', normal: 'uneven-stone-normal.webp', roughness: 'uneven-stone-roughness.webp',
    repeatMeters: [2.6, 2.4], normalScale: [0.95, 0.95],
  },
  cobble: {
    color: 'cobble-color.webp', normal: 'uneven-stone-normal.webp', roughness: 'uneven-stone-roughness.webp',
    repeatMeters: [2.4, 2.4], normalScale: [0.9, 0.9],
  },
  'round-tiles': {
    color: 'round-tiles-color.webp', normal: 'round-tiles-normal.webp', roughness: 'round-tiles-roughness.webp',
    repeatMeters: [2.3, 1.9], normalScale: [1.0, 1.0],
  },
  'round-tiles-neutral': {
    color: 'round-tiles-neutral-color.webp', normal: 'round-tiles-normal.webp', roughness: 'round-tiles-roughness.webp',
    repeatMeters: [2.3, 1.9], normalScale: [1.0, 1.0],
  },
  'wood-light': {
    color: 'wood-light-color.webp', normal: 'wood-light-normal.webp', roughness: 'wood-light-roughness.webp',
    repeatMeters: [2.6, 2.2], normalScale: [0.7, 0.7],
  },
  'wood-dark': {
    color: 'wood-dark-color.webp', normal: 'wood-dark-normal.webp', roughness: 'wood-dark-roughness.webp',
    repeatMeters: [2.6, 2.2], normalScale: [0.75, 0.75],
  },
  grass: {
    color: 'grass-color.webp', normal: 'plaster-normal.webp', roughness: 'plaster-roughness.webp',
    repeatMeters: [6.0, 6.0], normalScale: [0.22, 0.22],
  },
  gravel: {
    color: 'gravel-color.webp', normal: 'plaster-normal.webp', roughness: 'plaster-roughness.webp',
    repeatMeters: [4.2, 4.2], normalScale: [0.35, 0.35],
  },
}

export const QUATERNIUS_SURFACE_KEYS = [
  'plaster',
  'brick',
  'red-brick',
  'uneven-stone',
  'cobble',
  'round-tiles',
  'round-tiles-neutral',
  'wood-light',
  'wood-dark',
  'grass',
  'gravel',
] as const satisfies readonly QuaterniusSurfaceKey[]

const SURFACE_KEY_SET: ReadonlySet<string> = new Set(QUATERNIUS_SURFACE_KEYS)

export const QUATERNIUS_SURFACES: Readonly<Record<QuaterniusSurfaceKey, QuaterniusSurfaceConfig>> = Object.freeze(
  Object.fromEntries(
    QUATERNIUS_SURFACE_KEYS.map(key => {
      const def = SURFACES[key]
      return [key, Object.freeze({
        key,
        color: def.color,
        normal: def.normal,
        roughness: def.roughness,
        repeatMeters: Object.freeze([def.repeatMeters[0], def.repeatMeters[1]] as const),
        normalScale: Object.freeze([def.normalScale[0], def.normalScale[1]] as const),
      })]
    }),
  ) as Record<QuaterniusSurfaceKey, QuaterniusSurfaceConfig>,
)

export function isQuaterniusSurfaceKey(key: string): key is QuaterniusSurfaceKey {
  return SURFACE_KEY_SET.has(key)
}

export function getQuaterniusSurfaceConfig(key: QuaterniusSurfaceKey): QuaterniusSurfaceConfig {
  return QUATERNIUS_SURFACES[key]
}

export function isQuaterniusFantasyInstalled(): boolean {
  if (typeof document === 'undefined' || typeof __SCENEWEAVE_ASSET_PACKS__ === 'undefined') return false
  return __SCENEWEAVE_ASSET_PACKS__.includes('fantasy-medieval')
}

export type QuaterniusSurfaceStore = ReturnType<typeof createQuaterniusSurfaces>

export function createQuaterniusSurfaces() {
  const byThree = new Map<typeof Three, Map<string, Three.Texture>>()
  let loadSurface: ((three: typeof Three, url: string) => Three.Texture) | undefined
  const base = `${import.meta.env?.BASE_URL ?? '/'}assets/packs/fantasy-medieval/textures/surfaces/`

  function load(three: typeof Three, file: string, colorSpace: Three.ColorSpace): Three.Texture {
    let textures = byThree.get(three)
    if (!textures) {
      textures = new Map()
      byThree.set(three, textures)
    }
    const existing = textures.get(file)
    if (existing) return existing
    const tex = loadSurface?.(three, base + file) ?? new three.TextureLoader().load(base + file)
    if (colorSpace === three.NoColorSpace) tex.userData.staticSurface = true
    tex.name = `fantasy-medieval/quaternius/${file}`
    tex.colorSpace = colorSpace
    tex.wrapS = tex.wrapT = three.RepeatWrapping
    tex.anisotropy = 4
    textures.set(file, tex)
    return tex
  }

  return {
    setSurfaceTextureLoader(loader: (three: typeof Three, url: string) => Three.Texture) {
      loadSurface ??= loader
    },
    isActive: isQuaterniusFantasyInstalled,
    listKeys: () => QUATERNIUS_SURFACE_KEYS,
    getConfig: getQuaterniusSurfaceConfig,
    get(
      three: typeof Three,
      key: QuaterniusSurfaceKey,
      overrides: Partial<Pick<MaterialTriple<Three.Texture>, 'color' | 'roughness' | 'metalness' | 'repeatMeters' | 'normalScale'>> = {},
    ): MaterialTriple<Three.Texture> {
      const def = SURFACES[key]
      return {
        map: load(three, def.color, three.SRGBColorSpace),
        normalMap: load(three, def.normal, three.NoColorSpace),
        roughnessMap: load(three, def.roughness, three.NoColorSpace),
        normalScale: overrides.normalScale ?? def.normalScale,
        color: overrides.color ?? '#ffffff',
        roughness: overrides.roughness ?? 0.94,
        metalness: overrides.metalness ?? 0,
        repeatMeters: overrides.repeatMeters ?? def.repeatMeters,
      }
    },
    disposeAll() {
      for (const textures of byThree.values()) {
        for (const tex of textures.values()) tex.dispose()
      }
      byThree.clear()
    },
  }
}
