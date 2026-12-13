import * as THREE from 'three'
import type { ResourceTracker } from './resource-tracker.js'

type ColorMaterial = THREE.Material & { color: THREE.Color }
export type BuiltinMaterialColor = { base: ColorMaterial; multiplier: THREE.Color }
type Variant = BuiltinMaterialColor & { material: ColorMaterial; fields: string[] }

const variantsByView = new WeakMap<ResourceTracker, WeakMap<ColorMaterial, Map<string, Variant>>>()
const colorsByMaterial = new WeakMap<THREE.Material, Variant>()
const metadataFields = new Set(['color', 'defines', 'id', 'name', 'userData', 'uuid', 'version'])

export function colorBuiltinMaterial(
  base: THREE.Material, factors: readonly [number, number, number], tracker: ResourceTracker,
): THREE.Material {
  if (!('color' in base) || !(base.color instanceof THREE.Color)
    || factors.every(factor => factor === 1) || !factors.every(factor => factor >= 0 && Number.isFinite(Math.fround(factor)))) return base
  const material = base as ColorMaterial
  const { r, g, b } = material.color
  if ([r, g, b].some(value => !Number.isFinite(value) || value < 0)) return base
  // glTF base colors are bounded. Use the same effective factor for the instance and the exported material.
  const effective = (value: number, factor: number) => value > 0 ? Math.min(factor, 1 / value) : factor
  const [red, green, blue] = [effective(r, factors[0]), effective(g, factors[1]), effective(b, factors[2])]
  if (red === 1 && green === 1 && blue === 1) return base

  let variants = variantsByView.get(tracker)
  if (!variants) {
    variants = new WeakMap()
    variantsByView.set(tracker, variants)
  }
  let palette = variants.get(material)
  if (!palette) {
    palette = new Map()
    variants.set(material, palette)
    tracker.trackMaterial(material)
  }
  const key = `${red}/${green}/${blue}`
  const cached = palette.get(key)
  if (cached) return cached.material
  const colored = material.clone()
  const multiplier = new THREE.Color(red, green, blue)
  colored.color.setRGB(Math.min(1, r * red), Math.min(1, g * green), Math.min(1, b * blue))
  const variant = { base: material, multiplier, material: colored, fields: Object.keys(material).filter(key => !metadataFields.has(key)) }
  palette.set(key, variant)
  colorsByMaterial.set(colored, variant)
  return tracker.trackMaterial(colored)
}

function matches({ base, multiplier, material, fields }: Variant): boolean {
  const { r, g, b } = base.color, { color } = material
  if (color.r !== Math.min(1, r * multiplier.r) || color.g !== Math.min(1, g * multiplier.g) || color.b !== Math.min(1, b * multiplier.b)) return false
  for (const field of fields) {
    const original: unknown = Reflect.get(base, field)
    const colored: unknown = Reflect.get(material, field)
    if (original === colored) continue
    if (original instanceof THREE.Color && colored instanceof THREE.Color && original.equals(colored)) continue
    if (original instanceof THREE.Vector2 && colored instanceof THREE.Vector2 && original.equals(colored)) continue
    if (original instanceof THREE.Euler && colored instanceof THREE.Euler && original.equals(colored)) continue
    return false
  }
  return true
}

/** Resolve the instance color once per material and frame, preserving live material overrides. */
export function builtinMaterialColor(
  material: THREE.Material, checked: Map<THREE.Material, BuiltinMaterialColor | null>,
): BuiltinMaterialColor | undefined {
  const variant = colorsByMaterial.get(material)
  if (!variant) return
  let binding = checked.get(material)
  if (binding === undefined) {
    binding = matches(variant) ? variant : null
    checked.set(material, binding)
  }
  return binding ?? undefined
}
