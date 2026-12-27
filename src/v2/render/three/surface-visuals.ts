import * as THREE from 'three'
import type { ThreeThemePack } from './architecture.js'
import type { PackResolver } from './pack-context.js'
import type { ThreeQuality } from './prop-adapter.js'
import { finishBuild } from './build-steps.js'
import { outdoorFilm } from './rain-film.js'
import { attachRockSurface } from './rock-surface.js'
import { rockNormalSteps } from './rock-normals.js'
import { attachSurfaceDetail, nativePathShading, setSurfaceDetailSettings, setSurfaceDetailWater } from './surface-detail.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { MaterialCategory, SurfaceDetailKind, resolveVisuals, WallStyleKind, WorldViewV2 } from '@sceneweave/core'
import type { rainField } from '@sceneweave/terrain'
import type { TerrainScene } from './terrain.js'

type Settings = ReturnType<typeof resolveVisuals>['surface']
type Original = Pick<THREE.MeshStandardMaterial, 'color' | 'roughness' | 'bumpScale' | 'normalScale'>

interface SurfaceVisualOptions {
  pack: ThreeThemePack
  resolvePack?: PackResolver
  quality?: ThreeQuality
}

export function categorySurface(category?: MaterialCategory): SurfaceDetailKind {
  if (category === 'wood-floor' || category === 'bridge-timber') return 'wood'
  if (category === 'stone-floor' || category === 'basalt-floor' || category === 'path-cobble' || category === 'path-gravel') return 'stone'
  return 'terrain'
}

export function wallSurface(style: WallStyleKind): SurfaceDetailKind {
  return style === 'timber-cabin' ? 'wood' : style === 'ruins-stone' ? 'stone' : 'wall'
}

export function mountSurfaceDetails(...args: Parameters<typeof mountSurfaceDetailSteps>) {
  finishBuild(mountSurfaceDetailSteps(...args))
}

function* mountSurfaceDetailSteps(root: THREE.Object3D, view: WorldViewV2, tracker: ResourceTracker, options: SurfaceVisualOptions,
  terrain?: TerrainScene) {
  const resolve = options.resolvePack ?? (() => options.pack)
  const walls = new Map(view.walls.map(item => [item.id, item]))
  const buildings = new Map(view.buildings.map(item => [item.id, item]))
  const rooms = new Map(view.rooms.map(item => [item.id, item]))
  const areas = new Map(view.terrainAreas.map(item => [item.id, item]))
  const paths = new Map(view.paths.map(item => [item.id, item]))
  const liquids = new Set(terrain?.fluidSurfaces)
  const legacy: Parameters<typeof rockNormalSteps>[0] = []
  let waterLayer: ReturnType<typeof setSurfaceDetailWater> | undefined
  const visit = (node: THREE.Object3D) => {
    if (!(node instanceof THREE.Mesh) || liquids.has(node) || node.userData.exportExclude
      || node.userData.sceneweaveDynamic || /glass|pane\b|glow|pennant|mask|grass|leaf|liquid|soil-skirt/i.test(node.name)) return
    if (terrain && node.userData.rockRepeat && node.material instanceof THREE.MeshStandardMaterial) {
      if (!node.userData.rockSurface) {
        const normals = node.geometry.getAttribute('normal')
        let steep = false
        for (let i = 0; normals && i < normals.count; i++) {
          if (normals.getY(i) < .76) { steep = true; break }
        }
        if (steep) {
          legacy.push({ geometry: node.geometry, rock: false, heightfield: true })
          node.userData.rockSurface = true
          node.userData.weldedTerrain = true
          const area = areas.get(node.userData.terrainId)
          node.userData.autoStone = !area || (!area.surfaceAssetRef && !area.textureAssetId &&
            (area.material === 'ground-grass' || area.material === 'ground-loam'))
        }
      }
      if (node.userData.rockSurface) {
        attachRockSurface(node.material, view, tracker, options.quality, node.userData.rockRepeat,
          node.userData.naturalSurface, node.userData.autoStone || node.userData.naturalSurface)
        return
      }
    }
    const context: Record<string, string> = {}
    for (let parent: THREE.Object3D | null = node; parent; parent = parent.parent) {
      for (const key of ['roomId', 'buildingId', 'wallId', 'terrainId', 'pathId', 'packId']) {
        if (context[key] === undefined && typeof parent.userData[key] === 'string') context[key] = parent.userData[key]
      }
      if (parent === root) break
    }
    const wall = walls.get(context.wallId), room = rooms.get(context.roomId)
    const building = buildings.get(context.buildingId ?? room?.buildingId ?? '')
    const area = areas.get(context.terrainId), path = paths.get(context.pathId)
    const pack = resolve(context.packId ?? wall?.packId ?? room?.packId ?? building?.packId ?? area?.packId ?? path?.packId)
    const recipes = pack.renderRecipe?.surface
    if (!recipes) return
    let kind: SurfaceDetailKind | undefined
    if (/wood|shutter|door-leaf|timber|trim|beam|plank|post/i.test(node.name)) kind = 'wood'
    else if (/roof|tile|flashing/i.test(node.name)) kind = 'roof'
    else if (/stone|masonry|chimney|foundation|pier|cobble/i.test(node.name)) kind = 'stone'
    else if (wall) kind = wallSurface(wall.style)
    else if (area || path) kind = categorySurface(area?.material ?? path?.material)
    else if (room && node.name === 'room-floor') kind = categorySurface(room.floorMaterial)
    else if (node.userData.naturalSurface || /terrain-ground|landscape|road-ribbon/.test(node.name)) kind = 'terrain'
    else if (room || building) kind = 'wall'
    if (!kind) return
    const recipe = recipes[kind]
    if (!recipe) return
    const detail = (material: THREE.Material) => {
      if (!(material instanceof THREE.MeshStandardMaterial) || material.emissive.getHex() !== 0 || material.emissiveMap) return material
      let localGrain: 'x' | 'y' | 'z' | undefined
      if (kind === 'wood' && !wall) {
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox()
        const size = node.geometry.boundingBox?.getSize(new THREE.Vector3())
        if (size) localGrain = size.x >= Math.max(size.y, size.z) ? 'x' : size.y >= size.z ? 'y' : 'z'
      }
      return attachSurfaceDetail(material, tracker, { kind, recipe, localGrain, quality: options.quality,
        pathShade: path && nativePathShading.get(node.geometry),
        elevationMm: wall?.elevationMm ?? room?.elevationMm ?? area?.elevationMm ?? view.floor.elevationMm,
        waterLayer: waterLayer ??= setSurfaceDetailWater(tracker, view), mossTint: pack.renderRecipe?.canopy?.leafTint,
        imported: !!(wall?.surfaceAssetRef || room?.surfaceAssetRef || area?.surfaceAssetRef || path?.surfaceAssetRef) })
    }
    node.material = Array.isArray(node.material) ? node.material.map(detail) : detail(node.material)
  }
  // Match Object3D.traverse order, including hidden leaves. Keep visibility
  // and child arrays untouched while another floor remains interactive.
  const pending = [root]
  let processed = 0
  while (pending.length) {
    const node = pending.pop()!
    visit(node)
    for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i])
    if (++processed % 64 === 0) yield
  }
  if (legacy.length) {
    yield* rockNormalSteps(legacy)
    // The sculpt brush refreshes just the one-ring of changed vertices
    // using Three's area weighting. For one uninterrupted slab there is
    // no second tile to weld. Use that same weighting after hard splits.
    if (legacy.length === 1) legacy[0].geometry.computeVertexNormals()
  }
}

/** Only local floor materials are edited. Liquid shaders, glass, props and
 * shared theme textures keep their own responses. Never multiply a prior edit. */
export function surfaceVisuals(...args: Parameters<typeof surfaceVisualSteps>) {
  return finishBuild(surfaceVisualSteps(...args))
}

export function* surfaceVisualSteps(terrain: TerrainScene | undefined, architecture: THREE.Group | undefined, view: WorldViewV2, tracker: ResourceTracker,
  field?: ReturnType<typeof rainField>, options?: SurfaceVisualOptions) {
  if (options && terrain) yield* mountSurfaceDetailSteps(terrain.group, view, tracker, options, terrain)
  if (terrain?.batchPathSteps) yield* terrain.batchPathSteps()
  else terrain?.batchPaths?.()
  if (options && architecture) yield* mountSurfaceDetailSteps(architecture, view, tracker, options)
  yield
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
    if (options) {
      setSurfaceDetailSettings(tracker, settings)
      if (current !== view) setSurfaceDetailWater(tracker, current)
    }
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
