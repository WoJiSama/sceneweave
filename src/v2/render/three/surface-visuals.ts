import * as THREE from 'three'
import { outdoorFilm } from './rain-film.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { resolveVisuals, WorldViewV2 } from '@sceneweave/core'
import type { rainField } from '@sceneweave/terrain'
import type { TerrainScene } from './terrain.js'

type Settings = ReturnType<typeof resolveVisuals>['surface']
type Original = Pick<THREE.MeshStandardMaterial, 'color' | 'roughness' | 'bumpScale' | 'normalScale'>

/** Only local floor materials are edited. Liquid shaders, glass, props and
 * shared theme textures keep their own responses. Never multiply a prior edit. */
export function surfaceVisuals(terrain: TerrainScene | undefined, architecture: THREE.Group | undefined, view: WorldViewV2, tracker: ResourceTracker,
  field?: ReturnType<typeof rainField>) {
  const film = terrain && outdoorFilm(view, terrain.group, tracker, field)
  const sources = new Map<THREE.MeshStandardMaterial, Original>()
  function collect() {
    const liquids = new Set(terrain?.fluidSurfaces)
    function visit(node: THREE.Object3D) {
      if (!(node instanceof THREE.Mesh) || liquids.has(node)) return
      for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
        if (!(m instanceof THREE.MeshStandardMaterial) || m.transparent || sources.has(m)) continue
        sources.set(m, { color: m.color.clone(), roughness: m.roughness, bumpScale: m.bumpScale, normalScale: m.normalScale.clone() })
      }
    }
    terrain?.group.traverse(visit)
    architecture?.traverse(visit)
  }

  let last: Settings | undefined
  return (settings: Settings, rain: number, sun: { x: number; y: number; z: number }, current = view) => {
    film?.(rain > 0 ? 0 : settings.drying, sun, current)
    const { roughness, relief, wet } = settings
    const polish = roughness / 100 * (1 - wet * 0.006)
    terrain?.naturalResponse?.set(polish, relief / 100, rain)
    if (last && last.roughness === roughness && last.relief === relief && last.wet === wet) return
    const neutral = roughness === 100 && relief === 100 && wet === 0
    if (neutral && !last) return
    if (!sources.size) collect()
    for (const [material, base] of sources) {
      material.color.copy(base.color).multiplyScalar(1 - wet * 0.0046)
      material.roughness = neutral ? base.roughness : Math.min(1, base.roughness * polish)
      material.bumpScale = base.bumpScale * (relief / 100)
      material.normalScale.copy(base.normalScale).multiplyScalar(relief / 100)
    }
    if (neutral) sources.clear()
    last = neutral ? undefined : settings
  }
}
