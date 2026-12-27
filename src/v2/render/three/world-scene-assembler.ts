import * as THREE from 'three'
import { collectViewPackIds, resolveWeathering, type RenderFeatures, type WorldViewV2 } from '@sceneweave/core'
import { compileSpatialQuery } from '@sceneweave/terrain'
import { addPrivacyMasks, type ThreeThemePack } from './architecture.js'
import { shareArchitectureMaterials } from './architecture-details.js'
import { fillBuildWait, type BuildSteps } from './build-steps.js'
import { buildEnclosureGroup, buildStaticOcean } from './enclosure-mesh.js'
import type { MountedView, SurfaceTextureMode } from './engine.js'
import type { LightSource } from './floor-lights.js'
import { attachFloorLamps, disposeFloor, mountFloor, playableBounds, type ResidentFloor } from './floor-mount.js'
import { LampShadows } from './lamp-shadows.js'
import { LocalLights } from './local-lights.js'
import { collectLoadedPacksKey, type ThemePackLoadOptions } from './pack-context.js'
import type { ThreeQuality } from './prop-adapter.js'
import { lightingBudget } from './quality-governor.js'
import { ResourceTracker } from './resource-tracker.js'
import { spatialShelter, spatialViews } from './spatial-view.js'
import { setFluidShelterSteps, type TerrainMeshCache, type TerrainScene } from './terrain.js'
import { terrainPreviewSamples } from './terrain-preview.js'
import { requiresMediumPass } from './volumetric-fog.js'
import { WorldComposition } from './world-composition.js'

export function usesLocalLights(view: WorldViewV2, pack: ThreeThemePack, options?: ThemePackLoadOptions) {
  if (pack.renderRecipe?.light) return true
  const packs = options?.packs
  return !!packs?.size && collectViewPackIds(options?.spatial?.composition === 'world' ? options.spatial.scene.floors : [view])
    .some(id => !!packs.get(id)?.renderRecipe?.light)
}

// An empty scene has no untextured, lit props. Preparing the common prop,
// contact shadow and selection materials here keeps the first stamp responsive.
function editorSamples(tracker: ResourceTracker, view: WorldViewV2, shadows: LampShadows) {
  const plane = new THREE.PlaneGeometry()
  // Interactive layers can add lit objects even on an empty player floor.
  const samples = new THREE.Group().add(new THREE.Mesh(plane, new THREE.MeshStandardMaterial()))
  if (view.audience === 'player') {
    shadows.attach(samples)
    return tracker.trackObject(samples)
  }
  const colored = plane.clone()
  colored.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(12).fill(1), 3))
  const decal = plane.clone()
  decal.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(16).fill(1), 4))
  const foliage = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide })
  const foliageInstances = new THREE.InstancedMesh(colored, foliage.clone(), 1)
  foliageInstances.castShadow = true
  samples.add(
    new THREE.Mesh(colored, new THREE.MeshStandardMaterial({ vertexColors: true })),
    new THREE.Mesh(colored, foliage), foliageInstances,
    new THREE.InstancedMesh(decal, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }), 1),
    new THREE.InstancedMesh(plane, new THREE.MeshStandardMaterial(), 1),
    new THREE.Mesh(plane, new THREE.MeshStandardMaterial({ transparent: true })),
    new THREE.Mesh(decal, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })),
    ...terrainPreviewSamples(plane),
    new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false, toneMapped: false })),
  )
  // Even the first stamp on a blank floor can replace its procedural shell
  // with a double-sided GLB during a gesture. Repeating that stamp then
  // switches the same material to an instanced draw.
  const map = new THREE.DataTexture(Uint8Array.of(255, 255, 255, 255), 1, 1)
  map.needsUpdate = true
  const detailed = new THREE.MeshStandardMaterial({
    map, normalMap: map, roughnessMap: map, metalnessMap: map, vertexColors: true, side: THREE.DoubleSide,
  })
  samples.add(new THREE.Mesh(decal, detailed), new THREE.InstancedMesh(decal, detailed.clone(), 1))
  // A first furniture stamp can introduce a merged, vertex-coloured surface
  // before its GLB replaces the procedural parts, even on an empty floor.
  samples.add(new THREE.Mesh(colored, new THREE.MeshStandardMaterial({ map, bumpMap: map, roughnessMap: map, vertexColors: true })))
  // Adding a room may cross the instancing threshold for either wall finish.
  if (view.walls.length) {
    for (const relief of [{ bumpMap: map }, { normalMap: map }]) {
      samples.add(new THREE.InstancedMesh(plane, new THREE.MeshStandardMaterial({ map, roughnessMap: map, ...relief }), 1))
    }
  }
  shadows.attach(samples)
  return tracker.trackObject(samples)
}

/** Assemble a filtered projection off-scene. Ownership is handed over only
 * after all resident floors, shared lights and spatial queries are coherent. */
export class WorldSceneAssembler {
  static *mount(view: WorldViewV2, pack: ThreeThemePack, quality: ThreeQuality, mode: SurfaceTextureMode, meshes: TerrainMeshCache,
    rasters?: ReadonlyMap<string, TerrainScene['naturalPixels']>, interactive = false, queuePrograms?: (samples: THREE.Group, localLights: boolean) => void,
    options?: ThemePackLoadOptions, opening?: { modelsPending(): boolean; layout: ReturnType<typeof spatialViews>
      terrain: BuildSteps<void>; queueRockMaps?: (tracker: ResourceTracker, terrain?: THREE.Group) => void }, features?: RenderFeatures): BuildSteps<MountedView> {
    options = options && { ...options, packs: options.packs && new Map(options.packs) }
    const spatial = options?.spatial
    const layout = opening?.layout ?? spatialViews(view, spatial)
    view = layout.view
    const world = layout.siblings.length ? new WorldComposition() : undefined
    const finishes = world ? shareArchitectureMaterials(pack, options?.packs) : { pack, packs: options?.packs }
    const packsSignature = collectLoadedPacksKey(pack, options?.packs)
    const weatheringLevel = resolveWeathering(view.environment, view.packId)
    const tracker = new ResourceTracker()
    const shared = world?.tracker ?? tracker
    let layer: ResidentFloor | undefined
    let installed = false
    try {
      const budget = features && lightingBudget(features)
      const localLights = usesLocalLights(view, pack, options) ? new LocalLights(budget?.localLights ?? (quality === 'high' ? 32 : 16)) : undefined
      const queue = queuePrograms && ((samples: THREE.Group) => queuePrograms(samples, !!localLights))
      let lampShadows = interactive || localLights
        ? new LampShadows(view, shared, localLights ? 0 : budget?.pointLights ?? (quality === 'high' ? 24 : 12), localLights) : undefined
      const samples = lampShadows ? editorSamples(shared, view, lampShadows) : undefined
      if (samples && queue) {
        // Queue a few shaders at a time. In particular, the very first call
        // also allocates the visual pass and probes driver capabilities.
        for (let i = 0; i < samples.children.length; i += 4) {
          const slice = new THREE.Group()
          slice.children = samples.children.slice(i, i + 4)
          queue(slice)
          if (spatial || opening) yield
          else yield 'frame'
        }
      }
      // Compile the common shaders while solving rocks. Geometry, collision
      // and material demand all consume the same completed plan.
      if (opening) yield* opening.terrain
      const query = spatial && compileSpatialQuery(spatial.scene, spatial.composition === 'world' ? undefined
        : { activeFloorId: view.floor.id, composition: spatial.composition })
      const lights: LightSource[] = []
      const floor = mountFloor(view, finishes.pack, quality, mode, lights, { meshes, features, previous: rasters?.get(view.floor.id), tracker, interactive, lampShadows, query,
        packs: finishes.packs, sharedMasks: !!world, staticExport: spatial?.staticExport, queuePrograms: queue,
        queueRockMaps: opening?.queueRockMaps, modelsPending: opening?.modelsPending })
      // Once the active floor has exhausted its architecture, use the remaining
      // sky/ecology wait for siblings. Their groups and lights stay detached.
      const siblings = world?.build(layout.siblings, finishes.pack, quality, mode, lampShadows, finishes.packs, spatial?.staticExport,
        rasters, queue, opening?.queueRockMaps, features)
      layer = yield* fillBuildWait(floor, siblings)
      if (siblings) yield* siblings
      const { group, surfaces, staticBounds } = layer
      if (world) addPrivacyMasks(group, view, shared)
      if (view.enclosures?.length) group.add(buildEnclosureGroup(view.enclosures, shared, spatial?.staticExport))
      if (spatial?.staticExport && view.environment.globalWaterLevelMm !== undefined) {
        group.add(buildStaticOcean(view.environment, query?.boundsMm ?? view.boundsMm, view.enclosures ?? [], tracker, [view, ...layout.siblings]))
      }
      if (world) lights.push(...world.lights)
      if (!lampShadows && view.walls.length && lights.length) {
        lampShadows = new LampShadows(view, shared)
        yield* attachFloorLamps(lampShadows, surfaces, layer.props)
      }
      const { x, y, width, height } = view.boundsMm
      const datum = view.floor.elevationMm / 1000
      const bounds = playableBounds(view, group, surfaces.terrain, staticBounds)
      if (world) bounds.union(world.bounds)
      yield
      const shelter = spatial || requiresMediumPass(view.environment, view.enclosures)
        ? spatialShelter(view, query, [surfaces.architecture.roofShelter,
        ...world?.architectures.map(a => a.roofShelter) ?? []], [view, ...layout.siblings]) : undefined
      if (spatial) for (const layer of [surfaces.terrain, ...world?.terrains ?? []]) {
        yield* setFluidShelterSteps(layer, shelter)
        yield
      }
      const center = new THREE.Vector3((x + width / 2) / 1000, (bounds.min.y + bounds.max.y) / 2, (y + height / 2) / 1000)
      installed = true
      return { ...layer, pack, lights, lampShadows, localLights, bounds, center, datum,
        publicScene: options?.publicScene, spatial, world, query, shelter, siblingViews: layout.siblings,
        editorSamples: samples, pendingProps: new Map(), packs: options?.packs,
        packsSignature, weatheringLevel, visualRevision: options?.visualRevision }
    } finally {
      if (!installed) {
        world?.dispose()
        if (layer) disposeFloor(layer)
        else tracker.disposeAll()
      }
    }
  }
}
