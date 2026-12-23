import * as THREE from 'three'
import type { MaterialTriple, SurfaceAssetRefV2, TerrainAreaV2 } from '@sceneweave/core'
import type { RockLithology, RockMassPlanV3 } from '@sceneweave/terrain'

const surfaceColors = new WeakMap<object, { version: number; color?: THREE.Color }>()

// Sample the decoded albedo, never the renderer. Pack clones share the same
// image, whereas a painted canvas can change in place.
export function surfaceAverage(map: THREE.Texture): THREE.Color | undefined {
  const image = map.image as CanvasImageSource | undefined
  if (!image || typeof document === 'undefined') return
  const version = map instanceof THREE.CanvasTexture ? map.version : 0
  const cached = surfaceColors.get(image)
  if (cached?.version === version) return cached.color
  const canvas = document.createElement('canvas')
  const size = map instanceof THREE.CanvasTexture ? 1 : 8
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  let color: THREE.Color | undefined
  if (ctx) {
    try {
      if (size > 1) ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image, 0, 0, size, size)
      const bytes = ctx.getImageData(0, 0, size, size).data
      const sum = new THREE.Color(0, 0, 0), pixel = new THREE.Color()
      for (let i = 0; i < bytes.length; i += 4) {
        sum.add(pixel.setRGB(bytes[i] / 255, bytes[i + 1] / 255, bytes[i + 2] / 255, THREE.SRGBColorSpace))
      }
      color = sum.multiplyScalar(4 / bytes.length)
    } catch { /* Keep the pack swatch for unreadable images. */ }
  }
  surfaceColors.set(image, { version, color })
  return color
}

export function surfaceSwatch(surface: MaterialTriple<THREE.Texture>, finish?: THREE.MeshStandardMaterial): THREE.Color {
  if (finish?.map && finish.userData.surfaceSource !== 'pure-3d') {
    const sample = surfaceAverage(finish.map)
    if (sample) return finish.color.clone().multiply(sample)
  }
  const color = new THREE.Color(surface.color)
  const sample = surface.map instanceof THREE.CanvasTexture && surfaceAverage(surface.map)
  return sample ? color.multiply(sample) : color
}

/** A metre-scale pack gravel pattern must not repeat across a whole cliff. */
export function mineralSurface(base: MaterialTriple<THREE.Texture>, color = surfaceSwatch(base)): MaterialTriple<THREE.Texture> {
  return { color: '#' + color.getHexString(), roughness: THREE.MathUtils.clamp(base.roughness, .72, .96),
    metalness: base.metalness, repeatMeters: base.repeatMeters }
}

type Standard = THREE.MeshStandardMaterial
type Paint = 'automatic' | 'colour' | 'pbr' | 'authored' | 'landscape'
export interface RockFinishInput {
  planner?: RockLithology
  semantics?: RockLithology
  palette?: THREE.Color
  paint?: Paint
  islandSeed?: number
}

export function mineralPalette(linear: THREE.Color): RockLithology | undefined {
  const { r, g, b } = linear.clone().convertLinearToSRGB().multiplyScalar(255)
  const chroma = Math.max(r, g, b) - Math.min(r, g, b)
  const light = .21 * r + .72 * g + .07 * b
  if (r > g + 15 && g > b + 7 && r - b > 35 && chroma < 116 && light > 60) return 'sandstone'
  if (chroma <= 38 && b >= r && b >= g - 3 && light <= 120) return 'basalt'
  if (chroma <= 32 && light >= 158) return 'granite'
}

/** Do not infer geology from asset identifiers. A complete authored finish owns its PBR channels. */
export function resolveRockAppearance({ planner, semantics, palette, paint = 'automatic', islandSeed }: RockFinishInput) {
  const fallback = islandSeed === undefined ? 'sandstone' : islandSeed & 2 ? 'basalt' : 'granite'
  const lithology: RockLithology = semantics ?? (paint === 'colour' && palette ? mineralPalette(palette) : undefined)
    ?? planner ?? fallback
  const strength = { automatic: .93, colour: .74, pbr: .12, authored: .24, landscape: .36 }[paint]
  return { lithology, paint, strength, library: paint === 'automatic' || paint === 'colour' }
}

export function rockPaint(ref?: SurfaceAssetRefV2 | null, area?: TerrainAreaV2, authored = false): RockFinishInput {
  const support = area?.groundSupport
  return {
    paint: ref?.source === 'pack' ? 'pbr' : ref || area?.textureAssetId ? 'colour' : authored ? 'authored' : 'automatic',
    semantics: area?.material === 'basalt-floor' ? 'basalt' : undefined,
    islandSeed: support && 'seed' in support ? support.seed : undefined,
  }
}

export function plannedLithologies(plan?: RockMassPlanV3) {
  const result = new Map<string, RockLithology>()
  for (const i of plan?.instances ?? []) {
    const prefix = i.floorId + '|'
    const id = i.hostId.startsWith(prefix) ? i.hostId.slice(prefix.length) : i.hostId
    if (!result.has(id) || i.hostKind !== 'talus') result.set(id, i.lithology)
  }
  return result
}

export interface RockMassSurface {
  material: Standard
  repeat: [number, number]
  /** Mineral swatch on the steep portion of a mixed turf/rock mesh. */
  stoneColor?: THREE.Color
  /** Pre-lithology material identity used by the geometry allocator. */
  cohort?: string
}

export type RockFinish = RockMassSurface & ReturnType<typeof resolveRockAppearance> & {
  pending: boolean
  refresh(): void
  onResolved?: () => void
}

// Floor materials are local. Do not serialize shader state, leases or picking metadata into userData.
const finishes = new WeakMap<Standard, RockFinish>()
export function rockFinish(material: Standard) { return finishes.get(material) }

export function registerRockFinish(surface: RockMassSurface, input: RockFinishInput): RockFinish {
  const { material } = surface
  const finish: RockFinish = {
    ...surface, ...resolveRockAppearance(input), pending: false,
    refresh() {
      const map = material.map
      // An embedded texture starts with a null image. Defer demand until the existing
      // decoder supplies the swatch, so a cool cliff never speculatively leases sandstone.
      finish.pending = input.paint === 'colour' && !!map && !map.image
      const palette = input.paint === 'colour' && map?.image && material.userData.surfaceSource !== 'pure-3d'
        ? surfaceAverage(map) : input.palette
      Object.assign(finish, resolveRockAppearance({ ...input, palette }))
      if (!finish.pending) finish.onResolved?.()
    },
  }
  finish.refresh()
  finishes.set(material, finish)
  return finish
}
