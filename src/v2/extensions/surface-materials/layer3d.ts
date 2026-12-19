import type { WorldViewV2 } from '@sceneweave/core'
import type * as THREE from 'three'
import { GRASS_STYLE_RECIPES, ROAD_STYLE_RECIPES, SURFACE_SLOTS, type SurfaceMaterialsState, type SurfaceSlot } from './model.js'

export interface SurfaceMaterials3DContext {
  readonly three: typeof THREE
  readonly scene: THREE.Scene
  readonly state: SurfaceMaterialsState | undefined
}

type SurfaceMaterial = THREE.MeshStandardMaterial
type MeshMaterial = THREE.Material | THREE.Material[]
type SurfaceMesh = THREE.Mesh<THREE.BufferGeometry, MeshMaterial>

interface MaterialSnapshot {
  colorHex: number
  linearColor?: THREE.Color
  map: THREE.Texture | null
  roughness: number
}

interface Appearance {
  color?: string
  map?: THREE.Texture
  roughness?: number
}

interface TextureRequest {
  url: string
  status: 'loading' | 'ready' | 'failed'
  ready: Promise<void>
  texture?: THREE.Texture
}

interface MaterialBinding {
  original: MeshMaterial
  applied: MeshMaterial
}

function surfaceSlot(name: string): SurfaceSlot | undefined {
  if (name === 'terrain-ground' || name === 'sloped-ground-skirt' || name === 'distant-landscape') return 'ground'
  if (name === 'road-ribbon' || name.startsWith('path-') || name === 'stair-tread' || name === 'ramp-wedge') return 'road'
  if (name.startsWith('wall-')) return 'wall'
  if (name === 'room-floor' || name.startsWith('bridge-')) return 'wood'
  if (name.startsWith('roof-') || name.startsWith('flat-roof-') || name === 'pitched-roof-deck' || name.startsWith('parapet-')) return 'roof'
  return undefined
}

function isSurfaceMaterial(material: THREE.Material): material is SurfaceMaterial {
  return (material as SurfaceMaterial).isMeshStandardMaterial === true
}

export function mount3d({ three, scene, state: initialState }: SurfaceMaterials3DContext) {
  const snapshots = new WeakMap<SurfaceMaterial, MaterialSnapshot>()
  const originalMutations = new Set<SurfaceMaterial>()
  const unbatchedProps = new Set<THREE.Object3D>()
  const textures = new Map<SurfaceSlot, TextureRequest>()
  const hexColor = new three.Color()
  let variants = new Map<SurfaceMaterial, Map<SurfaceSlot, SurfaceMaterial>>()
  let bindings = new Map<SurfaceMesh, MaterialBinding>()
  let loader: THREE.TextureLoader | undefined
  let state: SurfaceMaterialsState | undefined
  let disposed = false

  function writeMaterial(material: SurfaceMaterial, appearance?: Appearance) {
    let original = snapshots.get(material)
    if (!original) {
      if (!appearance) return
      const colorHex = material.color.getHex()
      original = {
        colorHex,
        // Procedural theme tints can have precision or range beyond a 24-bit sRGB hex color.
        linearColor: material.color.equals(hexColor.setHex(colorHex)) ? undefined : material.color.clone(),
        map: material.map,
        roughness: material.roughness,
      }
      snapshots.set(material, original)
    }
    if (appearance?.color !== undefined) material.color.set(appearance.color)
    else if (original.linearColor) material.color.copy(original.linearColor)
    else material.color.setHex(original.colorHex)

    material.roughness = appearance?.roughness ?? original.roughness
    const map = appearance?.map ?? original.map
    if (material.map !== map) {
      material.map = map
      material.needsUpdate = true
    }
    if (!appearance) snapshots.delete(material)
  }

  function originalMaterial(mesh: SurfaceMesh): MeshMaterial {
    const binding = bindings.get(mesh)
    return binding && mesh.material === binding.applied ? binding.original : mesh.material
  }

  function refreshMaterials() {
    const appearances = new Map<SurfaceSlot, Appearance>()
    if (state) {
      for (const slot of SURFACE_SLOTS) {
        const custom = state.slots[slot]
        const recipe = slot === 'ground' ? GRASS_STYLE_RECIPES[state.grassStyle]
          : slot === 'road' ? ROAD_STYLE_RECIPES[state.roadStyle] : undefined
        const request = textures.get(slot)
        const map = request?.status === 'ready' ? request.texture : undefined
        const color = custom?.color ?? recipe?.tint
        const roughness = custom?.roughness ?? recipe?.roughness
        if (color !== undefined || map !== undefined || roughness !== undefined) appearances.set(slot, { color, map, roughness })
      }
    }

    const targetMeshes = new Map<SurfaceMesh, SurfaceSlot>()
    const materialSlots = new Map<SurfaceMaterial, Set<SurfaceSlot>>()
    const unstyledMaterials = new Set<SurfaceMaterial>()
    unbatchedProps.clear()
    if (appearances.size || textures.size) scene.traverse(node => {
      const mesh = node as SurfaceMesh
      // A wall proxy borrows the original material. Counting it as another
      // unstyled user would force a clone and invalidate its own batch.
      if (!mesh.isMesh || mesh.userData.renderProxy) return
      const slot = mesh.userData.naturalSurface ? undefined : surfaceSlot(mesh.name)
      const styled = slot !== undefined && appearances.has(slot)
      // Preserve any named parts of imported props that opt into a surface
      // slot. An image may finish loading after this sync.
      if (styled || (slot && textures.has(slot))) {
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (parent.userData.entity?.kind === 'prop') { unbatchedProps.add(parent); break }
        }
      }
      if (styled) targetMeshes.set(mesh, slot)
      const original = originalMaterial(mesh)
      for (const material of Array.isArray(original) ? original : [original]) {
        if (!isSurfaceMaterial(material)) continue
        if (!styled) {
          unstyledMaterials.add(material)
          continue
        }
        let slots = materialSlots.get(material)
        if (!slots) {
          slots = new Set()
          materialSlots.set(material, slots)
        }
        slots.add(slot)
      }
    })

    function canMutateOriginal(material: SurfaceMaterial) {
      return materialSlots.get(material)?.size === 1 && !unstyledMaterials.has(material)
    }

    for (const material of originalMutations) {
      if (canMutateOriginal(material)) continue
      writeMaterial(material)
      originalMutations.delete(material)
    }

    // Walls, openings, and roofs can share palette materials. Isolate just the conflicting uses.
    const nextVariants = new Map<SurfaceMaterial, Map<SurfaceSlot, SurfaceMaterial>>()
    for (const [material, slots] of materialSlots) {
      if (canMutateOriginal(material)) {
        const [slot] = slots
        writeMaterial(material, appearances.get(slot))
        originalMutations.add(material)
        continue
      }
      const replacements = new Map<SurfaceSlot, SurfaceMaterial>()
      for (const slot of slots) {
        const variant = variants.get(material)?.get(slot) ?? material.clone()
        // Material.clone omits shader hooks. Keep the source's lighting
        // program and its uniform bindings across palette overrides.
        variant.onBeforeCompile = material.onBeforeCompile
        variant.customProgramCacheKey = material.customProgramCacheKey
        writeMaterial(variant, appearances.get(slot))
        replacements.set(slot, variant)
      }
      nextVariants.set(material, replacements)
    }

    const nextBindings = new Map<SurfaceMesh, MaterialBinding>()
    for (const [mesh, slot] of targetMeshes) {
      const original = originalMaterial(mesh)
      const replace = (material: THREE.Material) => isSurfaceMaterial(material)
        ? nextVariants.get(material)?.get(slot) ?? material : material
      let applied: MeshMaterial = original
      if (Array.isArray(original)) {
        const materials = original.map(replace)
        if (materials.some((material, index) => material !== original[index])) {
          const previous = bindings.get(mesh)?.applied
          applied = Array.isArray(previous) && mesh.material === previous
            && materials.every((material, index) => material === previous[index]) ? previous : materials
        }
      } else {
        applied = replace(original)
      }
      if (applied === original) continue
      mesh.material = applied
      nextBindings.set(mesh, { original, applied })
    }

    for (const [mesh, binding] of bindings) {
      if (!nextBindings.has(mesh) && mesh.material === binding.applied) mesh.material = binding.original
    }
    for (const [original, replacements] of variants) {
      for (const [slot, variant] of replacements) {
        if (nextVariants.get(original)?.get(slot) !== variant) variant.dispose()
      }
    }
    bindings = nextBindings
    variants = nextVariants
  }

  function loadTexture(slot: SurfaceSlot, url: string) {
    let finish!: () => void
    const ready = new Promise<void>(resolve => { finish = resolve })
    const request: TextureRequest = { url, status: 'loading', ready }
    textures.set(slot, request)
    try {
      const texture = (loader ??= new three.TextureLoader()).load(url, () => {
        finish()
        if (textures.get(slot) !== request || request.status !== 'loading') return
        request.status = 'ready'
        if (request.texture) refreshMaterials()
      }, undefined, () => {
        finish()
        if (textures.get(slot) !== request || request.status !== 'loading') return
        request.status = 'failed'
        request.texture?.dispose()
        request.texture = undefined
      })
      if (request.status === 'failed') {
        texture.dispose()
      } else {
        texture.wrapS = texture.wrapT = three.RepeatWrapping
        texture.colorSpace = three.SRGBColorSpace
        request.texture = texture
      }
    } catch {
      request.status = 'failed'
      finish()
    }
  }

  function applyState(next: SurfaceMaterialsState | undefined) {
    state = next
    const retired: THREE.Texture[] = []
    for (const slot of SURFACE_SLOTS) {
      const custom = state?.slots[slot]
      const current = textures.get(slot)
      const url = custom?.textureDataUrl
      if (current?.url !== url) {
        if (current?.texture) retired.push(current.texture)
        textures.delete(slot)
        if (url) loadTexture(slot, url)
      }
      const texture = textures.get(slot)?.texture
      const repeat = custom?.repeat ?? 1
      if (texture && (texture.repeat.x !== repeat || texture.repeat.y !== repeat)) texture.repeat.set(repeat, repeat)
    }
    try { refreshMaterials() } finally {
      for (const texture of retired) texture.dispose()
    }
  }

  applyState(initialState)
  return {
    async whenReady() {
      const requests = [...textures.values()]
      await Promise.all(requests.map(request => request.ready))
      if (requests.some(request => request.status !== 'ready')) throw new Error('地表材质贴图加载失败。')
    },
    get preservesStaticMeshes() { return bindings.size === 0 && originalMutations.size === 0 },
    incrementalEdits: {
      unbatchedProps,
      get changesSurfaces() { return bindings.size > 0 },
    },
    sync(_view: WorldViewV2, next: SurfaceMaterialsState | undefined) {
      if (!disposed) applyState(next)
    },
    dispose() {
      if (disposed) return
      disposed = true
      applyState(undefined)
    },
  }
}
