import * as THREE from 'three'
import type { MaterialCategory, MaterialTriple, WallStyleKind } from '@sceneweave/core'
import { surfaceMaterial, type ThreeThemePack } from './architecture.js'
import { stagePackLayers } from './pack-layers.js'
import type { ResourceTracker } from './resource-tracker.js'
import { stageSurfaceShader } from './surface-detail.js'
import { categorySurface, wallSurface } from './surface-visuals.js'

/** These samples go only to renderer.compile. Borrow the chosen palette's
 * actual map slots and layer bindings without drawing a draft room. */
export function roomProgramSamples(tracker: ResourceTracker, pack: ThreeThemePack,
  wall: ReturnType<ThreeThemePack['getWallMaterials']>, style: WallStyleKind, floor: MaterialTriple<THREE.Texture>,
  category: MaterialCategory, existingBuildings: boolean) {
  const plane = tracker.trackGeometry(new THREE.PlaneGeometry())
  const group = new THREE.Group()
  const recipes = pack.renderRecipe?.surface
  const finishes = [wall.exterior, wall.interior, wall.cap].map(finish => {
    const material = surfaceMaterial(finish, tracker)
    stageSurfaceShader(material, recipes?.[wallSurface(style)])
    return material
  })
  const walls = new THREE.InstancedMesh(plane, finishes, 1)
  tracker.trackInstance(walls)
  const slab = surfaceMaterial(floor, tracker)
  slab.side = THREE.DoubleSide
  stageSurfaceShader(slab, recipes?.[categorySurface(category)])
  group.add(walls, new THREE.Mesh(plane, slab))
  if (existingBuildings && recipes?.wood) {
    // A structural re-batch may merge timber using per-piece coordinates.
    const trim = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    trim.defines = { ...trim.defines, SW_BATCH_LOCAL_GRAIN: '' }
    stageSurfaceShader(trim, recipes.wood)
    group.add(new THREE.Mesh(plane, trim))
  }
  return group
}

/** Only the selected room's finishes, after shader linking. Reuse the live
 * floor's packed channels and leave headroom for shadows and reflections. */
export function queueRoomMaps(renderer: THREE.WebGLRenderer, materials: ReadonlySet<THREE.Material>,
  owner: ResourceTracker, enqueue: (task: () => void) => void, live: () => boolean) {
  const maps = new Set<THREE.Texture>()
  for (const m of materials) if (m instanceof THREE.MeshStandardMaterial) {
    for (const t of [m.map, m.normalMap, m.bumpMap, m.roughnessMap]) if (t) maps.add(t)
  }
  stagePackLayers(renderer, materials, maps, true)
  const until = performance.now() + 1800
  let frame: number | undefined
  function next() {
    frame = undefined
    if (!live() || renderer.info.memory.textures >= 56) return
    for (const map of maps) {
      if (!map.image || !map.version) continue
      maps.delete(map)
      const { width, height } = map.image as { width?: number; height?: number }
      if (renderer.properties.has(map) || map.isRenderTargetTexture || map instanceof THREE.VideoTexture ||
        !width || !height || width * height > 1024 * 1024) continue
      enqueue(() => {
        if (live() && renderer.info.memory.textures < 56 && !renderer.properties.has(map)) renderer.initTexture(map)
      })
    }
    if (maps.size && performance.now() < until) frame = requestAnimationFrame(next)
  }
  owner.onDispose(() => { if (frame !== undefined) cancelAnimationFrame(frame) })
  next()
}
