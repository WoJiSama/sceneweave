import * as THREE from 'three'
import { sameJsonValue, type AudienceSceneV2, type RenderFeatures, type WorldViewV2 } from '@sceneweave/core'
import { bakeSkyVisibility, compileRockContacts, compileRockMassPlan, geologyForView, hasRockMassHosts, planEdgeEcology,
  ROCK_SHAPE_CONTRACTS, skyOccluderTriangles, usesNaturalSurfaceColor, type GeologyV2, type RockMassBoxProxyMm,
  type EdgeEcologyPlanV3, type RockMassArchetype, type RockMassInstanceV3, type RockMassPlanV3,
  type RockSurfaceMeshV3, type RockSurfaceSetV3 } from '@sceneweave/terrain'
import { A4_INSTANCE_SKY_VIS_ATTR, A4_SKY_VIS_ATTR } from './a4-contract.js'
import { resolveSurfaceAssetMaterial } from './architecture.js'
import { cancelBuild, fillBuildWait, finishBuild, type BuildSteps } from './build-steps.js'
import { mountEdgeEcology, mountEdgeEcologySteps, type EdgeEcologyMountResult } from './edge-foliage.js'
import type { SurfaceTextureMode } from './engine.js'
import type { PackResolver } from './pack-context.js'
import type { ThreeQuality } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildRockArchetypeGeometry, type RockArchetypeLod } from './rock-archetypes.js'
import { beginRockBake, preparedRockFloor, startLocalRockBake } from './rock-bake.js'
import { attachGroundContact, attachGroundSky, bindRockContactAtlas, participatesInRockContacts, releaseRockContactAtlas, rockContactAtlas, rockContactBudget } from './rock-contact-atlas.js'
import { registerRockEcologyRunoffs } from './rock-ecology.js'
import { manageRockPbr, setManagedRockPbr, trackRockDetailTextures } from './rock-pbr.js'
import { attachRockSurface } from './rock-surface.js'
import { mineralSurface, registerRockFinish, resolveRockAppearance, rockFinish, rockPaint, type RockMassSurface } from './rock-finish.js'

export type { RockMassSurface } from './rock-finish.js'
export { beginRockBake, prepareRockBakes, startRockBakes } from './rock-bake.js'
type RockBake = ReturnType<typeof beginRockBake>

type RockMassMaterialResolver = (instance: RockMassInstanceV3, packFor: PackResolver, mode: SurfaceTextureMode) => RockMassSurface | undefined
type RockMassHost = { kind: 'escarpment' | 'terrain-area'; id: string }

interface Batch {
  instances: RockMassInstanceV3[]
  castsShadow: boolean
}

const highDetailTriangles = 100_000

const rockMassScenes = new WeakMap<WorldViewV2, AudienceSceneV2>()

/** Carry the audience projection through floor builders that take a view. */
export function bindRockMassScene(view: WorldViewV2, scene: AudienceSceneV2): void {
  rockMassScenes.set(view, scene)
}

export function rockSceneForView(view: WorldViewV2, scene = rockMassScenes.get(view)) {
  if (scene && (scene.audience !== view.audience || scene.sourceId !== view.sourceId ||
    !scene.floors.some(v => v.floor.id === view.floor.id) ||
    scene.floors.some(v => v.audience !== view.audience || v.sourceId !== view.sourceId))) {
    throw new Error('岩体与当前工程、楼层或受众不符。')
  }
  return scene
}

export function rockPlanForView(view: WorldViewV2, scene?: AudienceSceneV2) {
  if (!hasRockMassHosts(view)) return
  scene = rockSceneForView(view, scene)
  return preparedRockFloor(view, scene)?.plan ?? compileRockMassPlan(view, scene)
}

export function rockContactsForView(view: WorldViewV2, scene: AudienceSceneV2 | undefined, quality: ThreeQuality,
  geology?: GeologyV2, plan = rockPlanForView(view, scene)) {
  if (!participatesInRockContacts(view)) return null
  const cached = preparedRockFloor(view, scene)
  if (cached?.quality === quality && cached.plan === plan && cached.contacts !== undefined &&
    (!geology || geologyForView(view) === geology)) return cached.contacts
  return compileRockContacts(view, scene, geology, plan, { quality, maxBytes: rockContactBudget(view, scene) }) ?? null
}

export function hasEdgeEcologyHost(view: WorldViewV2) {
  return view.floor.terrainDomain === 'patches' || hasRockMassHosts(view)
}

function surfaceIndices(geometry: THREE.BufferGeometry): RockSurfaceMeshV3['indices'] {
  const position = geometry.getAttribute('position')
  const { index, drawRange: { start, count } } = geometry
  const length = Math.max(0, Math.min(count, (index?.count ?? position.count) - start))
  const Index = position.count <= 65_536 ? Uint16Array : Uint32Array
  const indices = new Index(length)
  for (let i = 0; i < length; i++) indices[i] = index?.getX(start + i) ?? start + i
  return indices
}

/** Snapshot the draw geometry rather than its fit proxy. Swap Three's up axis
 * to elevation and round only after applying the actual render transform. */
export function rockSurfaceMesh(geometry: THREE.BufferGeometry, identity: Pick<RockSurfaceMeshV3, 'id' | 'hostId' | 'hostKind'>,
  world?: THREE.Matrix4, indices = surfaceIndices(geometry)): RockSurfaceMeshV3 {
  const vertices = geometry.getAttribute('position')
  const positionsMm = new Float32Array(vertices.count * 3)
  const p = new THREE.Vector3()
  let minX = Infinity, minY = Infinity, minElevationMm = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxElevationMm = -Infinity
  for (let i = 0; i < vertices.count; i++) {
    p.fromBufferAttribute(vertices, i)
    if (world) p.applyMatrix4(world)
    positionsMm[i * 3] = Math.round(p.x * 1000)
    positionsMm[i * 3 + 1] = Math.round(p.z * 1000)
    positionsMm[i * 3 + 2] = Math.round(p.y * 1000)
    minX = Math.min(minX, positionsMm[i * 3]); maxX = Math.max(maxX, positionsMm[i * 3])
    minY = Math.min(minY, positionsMm[i * 3 + 1]); maxY = Math.max(maxY, positionsMm[i * 3 + 1])
    minElevationMm = Math.min(minElevationMm, positionsMm[i * 3 + 2]); maxElevationMm = Math.max(maxElevationMm, positionsMm[i * 3 + 2])
  }
  return { ...identity, positionsMm, indices, boundsMm: { minX, minY, minElevationMm, maxX, maxY, maxElevationMm } }
}

/** One receiver set per mounted floor, after all crease splits. All heights
 * are absolute. The stage's camera-relative translation is presentation only. */
export function* bakeTerrainSkySteps(group: THREE.Group, view: WorldViewV2, scene: AudienceSceneV2 | undefined,
  geology: GeologyV2, plan: RockMassPlanV3 | undefined, quality: ThreeQuality, surfaces: readonly THREE.BufferGeometry[],
  bake?: RockBake, defer?: (commit: () => void) => void): BuildSteps<Map<string, number>> {
  if (plan && (plan.audience !== view.audience || plan.floorId !== view.floor.id)) throw new Error('Rock sky projection mismatch')
  const instances = plan?.instances ?? []
  const count = surfaces.reduce((n, g) => n + g.getAttribute('position').count, instances.length)
  const shades = new Map<string, number>()
  if (!count) return shades
  const positionsMm = new Float32Array(count * 3), normals = new Float32Array(count * 3)
  let cursor = 0
  for (const geometry of surfaces) {
    const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal')
    for (let i = 0; i < p.count; i++, cursor += 3) {
      if ((cursor & 8191) === 0) yield
      positionsMm[cursor] = Math.round(p.getX(i) * 1000)
      positionsMm[cursor + 1] = Math.round(p.getZ(i) * 1000)
      positionsMm[cursor + 2] = Math.round(p.getY(i) * 1000)
      normals[cursor] = n?.getX(i) ?? 0
      normals[cursor + 1] = n?.getZ(i) ?? 0
      normals[cursor + 2] = n?.getY(i) ?? 1
    }
  }
  const proxies: { box: RockMassBoxProxyMm; receiver?: number }[] = []
  const rotation = new THREE.Euler(0, 0, 0, 'YXZ'), normal = new THREE.Vector3()
  for (const rock of instances) {
    // The sculptor's +Z front is exposed, while loose talus rests on -Y.
    // Sample the centroid of that face, including pitch, yaw and roll.
    const shape = ROCK_SHAPE_CONTRACTS[rock.archetype], talus = rock.hostKind === 'talus'
    normal.set(0, +talus, +!talus).applyEuler(rotation.set(...rock.rotationRad))
    const radius = 1000 * (talus ? shape.crownY * rock.scaleM[2] : shape.frontZ * rock.scaleM[1])
    positionsMm[cursor] = Math.round(rock.positionMm.x + normal.x * radius)
    positionsMm[cursor + 1] = Math.round(rock.positionMm.y + normal.z * radius)
    positionsMm[cursor + 2] = Math.round(rock.positionMm.elevationMm + normal.y * radius)
    normals[cursor] = normal.x
    normals[cursor + 1] = normal.z
    normals[cursor + 2] = normal.y
    if (rock.role === 'structural') proxies.push({ box: rock.proxyMm, receiver: cursor / 3 })
    cursor += 3
  }
  // The sky collector uses every sibling, even on a single-floor mount.
  // Prime the exact welded tiles cooperatively before its synchronous walk.
  for (const sibling of scene?.floors ?? [view]) {
    if (sibling.floor.terrainDomain === 'none' ||
      view.audience === 'player' && sibling.floor.visibility === 'gm') continue
    for (const tile of geology.tileSteps(sibling.floor.id)) if (!tile || tile.facets.length) yield
  }
  yield
  const trianglesMm = skyOccluderTriangles(view, geology, scene)
  yield
  for (const sibling of scene?.floors ?? []) {
    if (sibling.floor.id === view.floor.id || view.audience === 'player' && sibling.floor.visibility === 'gm') continue
    for (const rock of rockPlanForView(sibling, scene)?.instances ?? []) {
      if (rock.role === 'structural') proxies.push({ box: rock.proxyMm })
    }
  }
  const input = { positionsMm, normals, trianglesMm, proxies }
  const staged = bake && (yield* bake.sky(input, [positionsMm.buffer, normals.buffer, trianglesMm.buffer]))
  // A failed worker or an explicit synchronous capture can interrupt a
  // transfer. Rebuild only detached scratch data from the same projection.
  if (!staged && !positionsMm.length) return yield* bakeTerrainSkySteps(group, view, scene, geology, plan, quality, surfaces, undefined, defer)
  const { visibility, stats } = staged ?? bakeSkyVisibility(input, { quality }, () => performance.now())
  yield
  const commit = () => {
    group.userData.swSkyVisStats = stats
    let offset = 0
    for (const geometry of surfaces) {
      const end = offset + geometry.getAttribute('position').count
      geometry.setAttribute(A4_SKY_VIS_ATTR, new THREE.Uint8BufferAttribute(visibility.subarray(offset, end), 1, true))
      offset = end
    }
  }
  if (defer) defer(commit)
  else commit()
  cursor = surfaces.reduce((sum, geometry) => sum + geometry.getAttribute('position').count, 0)
  for (const instance of instances) shades.set(instance.id, visibility[cursor++])
  return shades
}

export function bakeTerrainSky(...args: Parameters<typeof bakeTerrainSkySteps>) {
  return finishBuild(bakeTerrainSkySteps(...args))
}

/** r187 uploads attributes once per geometry but binds a distinct VAO per
 * InstancedMesh. Register every draw's byte buffer for upload/disposal, and
 * select it under the shader name only for that draw. No archetype clones. */
function bindInstanceSky(mesh: THREE.InstancedMesh, instances: RockMassInstanceV3[], sky: ReadonlyMap<string, number>) {
  const attribute = new THREE.InstancedBufferAttribute(Uint8Array.from(instances, r => sky.get(r.id) ?? 255), 1, true)
  const geometry = mesh.geometry, name = A4_INSTANCE_SKY_VIS_ATTR
  const first = geometry.getAttribute(name)
  if (!first) {
    geometry.setAttribute(name, attribute)
    return
  }
  geometry.setAttribute(name + '_' + mesh.id, attribute)
  mesh.onBeforeRender = () => { geometry.setAttribute(name, attribute) }
  mesh.onAfterRender = () => { geometry.setAttribute(name, first) }
}

function triangleCount(geometry: THREE.BufferGeometry) {
  return (geometry.index?.count ?? geometry.getAttribute('position').count) / 3
}

interface RockMountOptions {
  readonly managed?: boolean
  readonly deferSurfaces?: (capture: (target: RockSurfaceMeshV3[]) => BuildSteps<void>) => void
  readonly beforeBind?: (surfaces: RockSurfaceSetV3) => void | BuildSteps<void>
  readonly exportStatic?: boolean
  readonly sky?: ReadonlyMap<string, number> | ((mesh: THREE.InstancedMesh, instances: RockMassInstanceV3[]) => void)
}

function* mountRockMassesSteps(group: THREE.Group, view: WorldViewV2, scene: AudienceSceneV2 | undefined, packFor: PackResolver,
  tracker: ResourceTracker, quality: ThreeQuality, mode: SurfaceTextureMode, resolveMaterial?: RockMassMaterialResolver,
  plan: RockMassPlanV3 | undefined = rockPlanForView(view, scene), options: RockMountOptions = {}): BuildSteps<RockSurfaceSetV3> {
  const meshes: RockSurfaceMeshV3[] = []
  const surfaces = { sourceId: view.sourceId, floorId: view.floor.id, audience: view.audience, quality, meshes }
  if (!plan?.instances.length) {
    const pending = options.beforeBind?.(surfaces)
    if (pending) yield* pending
    return surfaces
  }
  if (plan.audience !== view.audience || plan.floorId !== view.floor.id) throw new Error('岩体与当前楼层或受众不符。')
  const exportStatic = options.exportStatic || tracker.staticScene
  const sky = exportStatic ? undefined : options.sky ??
    (yield* bakeTerrainSkySteps(group, view, rockSceneForView(view, scene), geologyForView(view), plan, quality, []))

  const batches = new Map<string, Batch>()
  const materials = new Map<RockMassInstanceV3, THREE.MeshStandardMaterial>()
  const prepared = new Map<THREE.MeshStandardMaterial, number[]>()
  const cliffs = new Map(view.escarpments?.map(cliff => [cliff.id, cliff]))
  const areas = new Map(view.terrainAreas.map(area => [area.id, area]))
  const finishes = new Map<string, RockMassSurface>()
  function terrainFinish({ hostId, lithology }: RockMassInstanceV3): RockMassSurface {
    const area = areas.get(hostId)
    const pack = packFor(area?.packId)
    const ref = cliffs.get(hostId)?.surfaceAssetRef ?? area?.surfaceAssetRef
    const custom = ref || area?.textureAssetId
    const painted = area && (custom || area.townSurface || !usesNaturalSurfaceColor(area)) ? area : undefined
    const category = painted?.material ?? 'ground-rock'
    const town = painted?.townSurface === true
    const cohort = custom ? 'area/' + hostId : JSON.stringify([pack.id, category, town])
    const input = { ...rockPaint(ref, area, !!painted && category !== 'ground-rock'),
      planner: painted && !custom ? undefined : lithology }
    const key = JSON.stringify([cohort, resolveRockAppearance(input).lithology])
    let finish = finishes.get(key)
    if (!finish) {
      const base = (town ? pack.getTownGroundMaterial?.(THREE, category) : undefined) ?? pack.getSurfaceMaterial(THREE, category)
      const triple = painted ? base : mineralSurface(base)
      const material = resolveSurfaceAssetMaterial(triple, ref, view, tracker, mode, area?.textureAssetId, [3, 3], .5,
        () => { if (finish) rockFinish(finish.material)?.refresh() })
      finish = registerRockFinish({ material, repeat: triple.repeatMeters ?? [1, 1], cohort }, input)
      finishes.set(key, finish)
    }
    return finish
  }
  for (const [i, planned] of plan.instances.entries()) {
    if (!(i & 63)) yield
    const prefix = planned.floorId + '|'
    const { hostId } = planned
    // Resolve a floor-qualified plan owner to the editor's authored ID.
    const instance = hostId.startsWith(prefix) && !cliffs.has(hostId) && !areas.has(hostId)
      ? { ...planned, hostId: hostId.slice(prefix.length) } : planned
    const { archetype, role, scaleM } = instance
    const { material, repeat, cohort } = resolveMaterial?.(instance, packFor, mode) ?? terrainFinish(instance)
    materials.set(instance, material)
    if (!prepared.has(material)) {
      prepared.set(material, repeat)
      // A custom resolver can supply a plain, locally owned material. Its
      // first binding defines the finish for all users of that material.
      if (!rockFinish(material)) registerRockFinish({ material, repeat, cohort }, {
        planner: instance.lithology, paint: material.normalMap || material.roughnessMap ? 'pbr' : 'automatic',
      })
      if (!material.vertexColors) {
        material.vertexColors = true
        material.needsUpdate = true
      }
    }
    // At the balanced budget, shadow only the boulders with a metre or more of span.
    const castsShadow = role === 'structural' || !options.managed && quality === 'high' || archetype === 'talus-boulder' && Math.max(...scaleM) >= 1
    const area = areas.get(instance.hostId)
    const authored = cliffs.get(instance.hostId)?.surfaceAssetRef || area?.surfaceAssetRef || area?.textureAssetId
    const key = JSON.stringify([archetype, role, cohort ?? (authored ? instance.hostId : area?.packId), castsShadow])
    let batch = batches.get(key)
    if (!batch) batches.set(key, batch = { instances: [], castsShadow })
    batch.instances.push(instance)
  }

  const rocks = new THREE.Group()
  rocks.name = 'rock-masses'
  group.add(rocks)
  rocks.updateWorldMatrix(true, false)
  const lod = !options.managed && quality === 'high' ? 'high' : 'low'
  const geometries = new Map<string, THREE.BufferGeometry>()
  function geometryFor(archetype: RockMassArchetype, detail: RockArchetypeLod) {
    const key = archetype + '/' + detail
    let geometry = geometries.get(key)
    if (!geometry) {
      geometry = tracker.trackGeometry(buildRockArchetypeGeometry(archetype, detail))
      geometries.set(key, geometry)
    }
    return geometry
  }
  function* allocateLod() {
    for (const batch of batches.values()) {
      const { instances } = batch
      const { archetype } = instances[0]
      const geometry = geometryFor(archetype, lod)
      const high = triangleCount(geometry)
      if (lod === 'low' || instances.length === 1 || high * instances.length <= highDetailTriangles) {
        yield { ...batch, geometry }
        continue
      }
      // Avoid submitting every bevel on dense repetitions in both passes.
      // The two LODs share their support envelope and the largest rocks keep their high detail.
      const lowGeometry = geometryFor(archetype, 'low')
      const low = triangleCount(lowGeometry)
      if (low >= high) {
        yield { ...batch, geometry }
        continue
      }
      const keep = Math.max(1, Math.floor((highDetailTriangles - low * instances.length) / (high - low)))
      const volume = ({ scaleM: [w, d, h] }: RockMassInstanceV3) => w * d * h
      const ordered = instances.toSorted((a, b) => volume(b) - volume(a))
      yield { ...batch, geometry, instances: ordered.slice(0, keep) }
      yield { ...batch, geometry: lowGeometry, instances: ordered.slice(keep) }
    }
  }
  function* drawBatches() {
    // A second lithology cannot restart the 100k triangle budget. Partition each
    // selected LOD in order so instance matrices, shades and picking stay aligned.
    for (const { geometry, castsShadow, instances } of allocateLod()) {
      const parts = new Map<THREE.MeshStandardMaterial, RockMassInstanceV3[]>()
      for (const instance of instances) {
        const material = materials.get(instance)!
        let part = parts.get(material)
        if (!part) parts.set(material, part = [])
        part.push(instance)
      }
      for (const [material, part] of parts) yield { geometry, castsShadow, material, instances: part }
    }
  }
  const position = new THREE.Vector3(), rotation = new THREE.Euler(0, 0, 0, 'YXZ')
  const scale = new THREE.Vector3(), quaternion = new THREE.Quaternion(), matrix = new THREE.Matrix4()
  const indexByGeometry = new Map<THREE.BufferGeometry, RockSurfaceMeshV3['indices']>()
  const shade = new THREE.Color()
  for (const { instances, material, castsShadow, geometry } of drawBatches()) {
    yield
    const { archetype, role } = instances[0]
    const mesh = new THREE.InstancedMesh(geometry, material, instances.length)
    if (typeof sky === 'function') sky(mesh, instances)
    else if (sky) bindInstanceSky(mesh, instances, sky)
    tracker.trackInstance(mesh)
    mesh.name = archetype
    mesh.castShadow = castsShadow
    mesh.receiveShadow = mesh.frustumCulled = true
    for (let i = 0; i < instances.length; i++) {
      const instance = instances[i]
      const { x, y, elevationMm } = instance.positionMm
      position.set(x / 1000, elevationMm / 1000, y / 1000)
      quaternion.setFromEuler(rotation.set(...instance.rotationRad))
      // The plan uses map width, map depth and elevation, with Three's Y up.
      const [width, depth, height] = instance.scaleM
      scale.set(width, height, depth)
      mesh.setMatrixAt(i, matrix.compose(position, quaternion, scale))
      mesh.setColorAt(i, shade.setScalar(instance.shade))
    }
    mesh.instanceMatrix.needsUpdate = true
    mesh.instanceColor!.needsUpdate = true
    mesh.computeBoundingSphere()
    if (role === 'structural') {
      if (options.managed) {
        const pickBounds = mesh.boundingSphere
        mesh.raycast = function (raycaster, hits) {
          const display = this.geometry, bounds = this.boundingSphere
          this.geometry = geometry
          this.boundingSphere = pickBounds
          try { THREE.InstancedMesh.prototype.raycast.call(this, raycaster, hits) }
          finally {
            this.geometry = display
            this.boundingSphere = bounds
          }
        }
      }
      function* capture(target: RockSurfaceMeshV3[]): BuildSteps<void> {
        let indices = indexByGeometry.get(geometry)
        if (!indices) indexByGeometry.set(geometry, indices = surfaceIndices(geometry))
        for (let i = 0; i < instances.length; i++) {
          if (i && !(i & 31)) yield
          const { id, hostId, hostKind } = instances[i]
          mesh.getMatrixAt(i, matrix)
          const world = options.deferSurfaces ? matrix : matrix.premultiply(rocks.matrixWorld)
          target.push(rockSurfaceMesh(geometry, { id, hostId, hostKind }, world, indices))
        }
      }
      if (options.deferSurfaces) options.deferSurfaces(capture)
      else yield* capture(meshes)
      mesh.userData.rockMassHosts = instances.map(({ hostKind, hostId }): RockMassHost | undefined => {
        if (hostKind === 'escarpment' || hostKind === 'talus' && cliffs.has(hostId)) return { kind: 'escarpment', id: hostId }
        if (areas.has(hostId)) return { kind: 'terrain-area', id: hostId }
        // An unpainted slope has a floor owner but no authored selection target.
      })
    } else mesh.raycast = () => {}
    rocks.add(mesh)
  }
  yield
  const pending = options.beforeBind?.(surfaces)
  if (pending) yield* pending
  if (!exportStatic) for (const [material, repeat] of prepared) attachRockSurface(material, view, tracker, quality, repeat)
  return surfaces
}

export function mountRockMasses(...args: Parameters<typeof mountRockMassesSteps>) {
  return finishBuild(mountRockMassesSteps(...args))
}

const residentEcology = new WeakMap<ResourceTracker, { surfaces: RockSurfaceSetV3; plan: EdgeEcologyPlanV3 }>()
const residentPlans = new WeakMap<ResourceTracker, RockMassPlanV3>()

export function residentRockPlan(tracker: ResourceTracker) {
  return residentPlans.get(tracker)
}

function saveEcology(tracker: ResourceTracker, surfaces: RockSurfaceSetV3, plan: EdgeEcologyPlanV3) {
  // Reuse the filtered planner arrays, never a mutable or attached attribute.
  // Index buffers are shared within an archetype, count each allocation once.
  let bytes = 0
  const buffers = new Set<ArrayBufferLike>()
  for (const mesh of surfaces.meshes) for (const a of [mesh.indices, mesh.positionsMm]) {
    if (buffers.has(a.buffer)) continue
    buffers.add(a.buffer)
    bytes += a.buffer.byteLength
    if (bytes > 12 * 1024 * 1024) return
  }
  residentEcology.set(tracker, { surfaces, plan })
  tracker.onDispose(() => residentEcology.delete(tracker))
}

/** The caller first proves unchanged structural geometry. Re-evaluate every
 * exclusion, climate and runoff against the new projection and compare the
 * full result, never just its diagnostic hash. */
export function* sameRockEcology(tracker: ResourceTracker, view: WorldViewV2, scene: AudienceSceneV2,
  quality: ThreeQuality): BuildSteps<boolean> {
  const previous = residentEcology.get(tracker)
  if (!previous || view.audience !== 'gm' || tracker.isDisposed()) return false
  const { surfaces, plan } = previous
  if (surfaces.sourceId !== view.sourceId || surfaces.floorId !== view.floor.id ||
    surfaces.audience !== view.audience || surfaces.quality !== quality) return false
  const rockPlan = rockPlanForView(view, scene)
  const geology = geologyForView(view)
  const bake = beginRockBake(view, scene, geology, rockPlan, quality, tracker)
  const staged = bake && (yield* bake.ecology(surfaces))
  if (bake && !staged) return false
  const next = staged ?? planEdgeEcology({ view, scene, geology, quality, rockPlan, surfaces,
    contacts: rockContactsForView(view, scene, quality, geology, rockPlan) ?? undefined })
  return !tracker.isDisposed() && sameJsonValue(next, plan)
}

interface TerrainRockOptions {
  readonly bake?: RockBake
  readonly geology?: GeologyV2
  readonly plan?: RockMassPlanV3
  readonly hostSurfaces?: readonly RockSurfaceMeshV3[]
  readonly captureHosts?: (target: RockSurfaceMeshV3[], local?: boolean) => BuildSteps<void>
  readonly details?: TerrainRockDetails
  readonly groundContacts?: ReadonlyMap<THREE.MeshStandardMaterial, boolean>
  readonly resolveMaterial?: RockMassMaterialResolver
  readonly exportStatic?: boolean
  readonly sky?: ReadonlyMap<string, number>
  readonly skySurfaces?: readonly THREE.BufferGeometry[]
}

/** Shared geological and sampled terrain assembly. Ground shader hooks must
 * see the same completed contact binding as the newly mounted rock batches. */
export function* mountTerrainRocksSteps(group: THREE.Group, view: WorldViewV2, scene: AudienceSceneV2 | undefined,
  packFor: PackResolver, tracker: ResourceTracker, quality: ThreeQuality, mode: SurfaceTextureMode,
  { geology, plan, hostSurfaces = [], captureHosts, groundContacts, resolveMaterial, sky, skySurfaces, bake, details,
    exportStatic = tracker.staticScene }: TerrainRockOptions):
  BuildSteps<EdgeEcologyMountResult | undefined> {
  let ecologyPlan: ReturnType<typeof planEdgeEcology> | undefined
  const synchronous = yield
  if (!exportStatic && plan && view.audience === 'gm') {
    residentPlans.set(tracker, plan)
    tracker.onDispose(() => residentPlans.delete(tracker))
  }
  if (details && !exportStatic) {
    yield* mountManagedTerrainRocks(group, view, scene, packFor, tracker, quality, mode, details,
      { geology, plan, hostSurfaces, captureHosts, groundContacts, resolveMaterial, skySurfaces })
    return
  }
  if (!synchronous && !exportStatic && scene) {
    bake ??= beginRockBake(view, scene, geology ?? geologyForView(view), plan, quality, tracker)
  }
  if (!exportStatic && groundContacts) {
    // Painted ground also receives sky light. Only the automatic finishes
    // in groundContacts can pick up toe pigment and sediment.
    const ground: THREE.BufferGeometry[] = []
    for (const node of group.children) {
      if (!(node instanceof THREE.Mesh) || node.name !== 'terrain-ground') continue
      if (!sky && !skySurfaces) ground.push(node.geometry)
      if (node.material instanceof THREE.MeshStandardMaterial) attachGroundSky(node.material, tracker)
    }
    if (ground.length) skySurfaces = ground
  }
  // Sky visibility is a per-draw attribute, independent of every instance
  // transform and ecology probe. Fill the worker wait with that work, then
  // bind in draw order before exposing the completed floor to the renderer.
  const lighting = !exportStatic && !sky && skySurfaces &&
    bakeTerrainSkySteps(group, view, scene, geology ?? geologyForView(view), plan, quality, skySurfaces, bake)
  const draws: { mesh: THREE.InstancedMesh; instances: RockMassInstanceV3[] }[] = []
  const hosts = [...hostSurfaces]
  const rocks = mountRockMassesSteps(group, view, scene, packFor, tracker, quality, mode, resolveMaterial, plan, {
    exportStatic, sky: lighting ? (mesh, instances) => {
      if (sky) bindInstanceSky(mesh, instances, sky)
      else draws.push({ mesh, instances })
    } : sky,
    *beforeBind(rockSurfaces) {
      if (exportStatic && !plan && view.floor.terrainDomain !== 'patches') return
      if (bake) yield* bake.prepare(true)
      const contacts = rockContactsForView(view, scene, quality, geology, plan)
      yield
      if (plan || view.floor.terrainDomain === 'patches') {
        const surfaces = { ...rockSurfaces, meshes: [...hosts, ...rockSurfaces.meshes] }
        const staged = bake && (yield* bake.ecology(surfaces))
        ecologyPlan = staged ?? planEdgeEcology({ view, scene, geology, rockPlan: plan, contacts: contacts ?? undefined, surfaces, quality })
        if (!exportStatic && scene && view.audience === 'gm') saveEcology(tracker, surfaces, ecologyPlan)
        yield
        registerRockEcologyRunoffs(tracker, view, ecologyPlan.sprayRunoffs?.length
          ? [...ecologyPlan.runoffs, ...ecologyPlan.sprayRunoffs] : ecologyPlan.runoffs, scene)
      }
      if (!exportStatic) {
        bindRockContactAtlas(view, tracker, quality, scene, geology, plan, contacts)
        if (groundContacts) for (const [material, natural] of groundContacts) attachGroundContact(material, view, tracker, natural)
      }
    },
  })
  function* build(): BuildSteps<void> {
    if (captureHosts) yield* captureHosts(hosts)
    yield* rocks
  }
  const assembly = build()
  if (lighting) {
    sky = yield* fillBuildWait(lighting, assembly)
    for (const { mesh, instances } of draws) bindInstanceSky(mesh, instances, sky)
  }
  yield* assembly
  if (!ecologyPlan) return
  if (synchronous || exportStatic) return mountEdgeEcology(group, ecologyPlan, view, tracker, quality, { exportStatic })
  return yield* mountEdgeEcologySteps(group, ecologyPlan, view, tracker, quality)
}

type TerrainRockDetailFeatures = Pick<RenderFeatures['detail'], 'rockDetail' | 'edgeFoliage'>

export class TerrainRockDetails {
  apply?: (detail: TerrainRockDetailFeatures) => void
  work?: BuildSteps<void>
  activeWorker = false
  ecology?: EdgeEcologyMountResult

  advance(synchronous = false) {
    if (!this.work) return false
    if (synchronous) {
      finishBuild(this.work)
      this.work = undefined
      return false
    }
    const deadline = performance.now() + 4
    do {
      const step = this.work.next()
      if (step.done) {
        this.work = undefined
        return false
      }
      if (step.value === 'frame') break
    } while (performance.now() < deadline)
    return true
  }

  cancel() {
    if (this.work) cancelBuild(this.work)
    this.work = undefined
  }
}

function* mountManagedTerrainRocks(group: THREE.Group, view: WorldViewV2, scene: AudienceSceneV2 | undefined,
  packFor: PackResolver, tracker: ResourceTracker, quality: ThreeQuality, mode: SurfaceTextureMode, details: TerrainRockDetails,
  { geology, plan, hostSurfaces = [], captureHosts, groundContacts, resolveMaterial, skySurfaces }: TerrainRockOptions): BuildSteps<void> {
  manageRockPbr(view, tracker)
  const ground: THREE.BufferGeometry[] = []
  const materials = new Set<THREE.MeshStandardMaterial>()
  for (const node of group.children) {
    if (!(node instanceof THREE.Mesh) || node.name !== 'terrain-ground') continue
    ground.push(node.geometry)
    if (node.material instanceof THREE.MeshStandardMaterial && groundContacts) {
      attachGroundSky(node.material, tracker)
      materials.add(node.material)
    }
  }
  if (groundContacts) for (const [material, natural] of groundContacts) {
    attachGroundContact(material, view, tracker, natural, true)
    materials.add(material)
  }
  const receivers = skySurfaces ?? ground
  const draws: { mesh: THREE.InstancedMesh; instances: RockMassInstanceV3[];
    low: THREE.BufferGeometry; castsShadow: boolean;
    before: THREE.InstancedMesh['onBeforeRender']; after: THREE.InstancedMesh['onAfterRender'] }[] = []
  const captures: ((target: RockSurfaceMeshV3[]) => BuildSteps<void>)[] = []
  const rockSurfaces = yield* mountRockMassesSteps(group, view, scene, packFor, tracker, quality, mode, resolveMaterial, plan, {
    managed: true,
    sky(mesh, instances) {
      if (mesh.material instanceof THREE.MeshStandardMaterial) materials.add(mesh.material)
      const { role, archetype, scaleM } = instances[0]
      draws.push({ mesh, instances, low: mesh.geometry,
        castsShadow: role === 'structural' || archetype === 'talus-boulder' && Math.max(...scaleM) >= 1,
        before: mesh.onBeforeRender, after: mesh.onAfterRender })
    },
    deferSurfaces(capture) { captures.push(capture) },
  })
  for (const node of group.children) {
    if (node instanceof THREE.Mesh && node.userData.rockRepeat && node.material instanceof THREE.MeshStandardMaterial)
      materials.add(node.material)
  }

  // Surface decoration clones the ground materials after this mount. Retire
  // programs on the actual receivers too, so a texture-array replacement
  // cannot leave an old uniform list bound to a new shader (or vice versa).
  const invalidateContacts = () => {
    const receivers = new Set(materials)
    for (const node of group.children) {
      if (node instanceof THREE.Mesh && (node.name === 'terrain-ground' || node.userData.rockRepeat)
        && node.material instanceof THREE.MeshStandardMaterial) receivers.add(node.material)
    }
    for (const material of receivers) material.dispose()
  }
  const hasEcology = hasEdgeEcologyHost(view)
  const hasContacts = participatesInRockContacts(view)
  let wanted: TerrainRockDetailFeatures | undefined
  let installed: TerrainRockDetailFeatures | undefined
  let ecologyOwner: ResourceTracker | undefined
  let skyTier: TerrainRockDetailFeatures['rockDetail'] | undefined
  let surfaces: RockSurfaceSetV3 | undefined
  const skyGeometries = new Set<THREE.BufferGeometry>()
  const displayedHigh = new Set<THREE.BufferGeometry>()
  function releaseDisplay() {
    for (const { mesh, low, castsShadow } of draws) {
      mesh.geometry = low
      mesh.computeBoundingSphere()
      mesh.castShadow = castsShadow
    }
    for (const geometry of displayedHigh) tracker.disposeGeometry(geometry)
    displayedHigh.clear()
  }

  function* prepareDisplay(high: Map<RockMassArchetype, THREE.BufferGeometry>) {
    const replacements = new Map<THREE.InstancedMesh, THREE.BufferGeometry>()
    let remaining = highDetailTriangles
    for (const { mesh, low, instances } of draws) {
      const archetype = instances[0].archetype
      if (remaining <= 0 || instances.length > remaining / triangleCount(low)) continue
      if (!high.has(archetype)) {
        yield
        high.set(archetype, tracker.trackGeometry(buildRockArchetypeGeometry(archetype, 'high')))
      }
      const detail = high.get(archetype)!
      const cost = triangleCount(detail) * instances.length
      if (cost > remaining || triangleCount(detail) <= triangleCount(low)) continue
      remaining -= cost
      replacements.set(mesh, detail)
    }
    return replacements
  }
  const clear = (removeSky = true) => {
    details.ecology?.group?.removeFromParent()
    details.ecology = undefined
    ecologyOwner?.disposeAll()
    ecologyOwner = undefined
    if (removeSky && skyGeometries.size) {
      if (!tracker.isDisposed()) for (const geometry of skyGeometries) {
        // An upgraded display geometry is released as a whole on downgrade.
        // Three releases only the attributes attached at disposal time.
        if (displayedHigh.has(geometry)) continue
        geometry.dispose()
        for (const name of Object.keys(geometry.attributes)) {
          if (name === A4_SKY_VIS_ATTR || name.startsWith(A4_INSTANCE_SKY_VIS_ATTR)) geometry.deleteAttribute(name)
        }
      }
      for (const { mesh, before, after } of draws) {
        mesh.onBeforeRender = before
        mesh.onAfterRender = after
      }
      skyGeometries.clear()
      delete group.userData.swSkyVisStats
    }
    if (removeSky) skyTier = undefined
    const hadContact = releaseRockContactAtlas(view, tracker)
    registerRockEcologyRunoffs(tracker, view, [])
    if (installed) {
      residentEcology.delete(tracker)
    }
    installed = undefined
    return hadContact
  }

  function* build(detail: TerrainRockDetailFeatures): BuildSteps<void> {
    const rock = detail.rockDetail !== 'basic'
    const flora = detail.edgeFoliage && hasEcology
    const tier = detail.rockDetail === 'full' ? 'high' : 'balanced'
    const synchronous = yield
    if (rock) setManagedRockPbr(view, tracker, true)
    const bake = synchronous ? undefined : startLocalRockBake(view, scene, tier, flora)
    details.activeWorker = !!bake
    const candidate = flora ? new ResourceTracker() : undefined
    const staging = new THREE.Group()
    const high = new Map<RockMassArchetype, THREE.BufferGeometry>()
    let commitSky: (() => void) | undefined
    let committed = false
    try {
      if (bake && (hasContacts || flora)) yield* bake.prepare(true)
      const stagedContacts = bake?.contactField()
      const contacts = (rock || flora) && hasContacts
        ? stagedContacts === undefined ? rockContactsForView(view, scene, tier, geology, plan) : stagedContacts
        : null
      yield
      let ecologyPlan: EdgeEcologyPlanV3 | undefined
      let ecology: EdgeEcologyMountResult | undefined
      if (candidate) {
        if (!surfaces) {
          const meshes = [...hostSurfaces]
          if (captureHosts) yield* captureHosts(meshes, true)
          for (const capture of captures) yield* capture(meshes)
          surfaces = { ...rockSurfaces, meshes }
        }
        const staged = bake && (yield* bake.ecology({ ...surfaces, quality: tier }))
        ecologyPlan = staged ?? planEdgeEcology({ view, scene, geology, rockPlan: plan,
          contacts: contacts ?? undefined, surfaces, quality: tier })
        yield
        ecology = yield* mountEdgeEcologySteps(staging, ecologyPlan, view, candidate, tier, { frameTracker: tracker })
      }
      const updateSky = skyTier !== detail.rockDetail
      const replacements = updateSky && tier === 'high' ? yield* prepareDisplay(high) : undefined
      const sky = rock && updateSky && (yield* bakeTerrainSkySteps(group, view, scene, geology ?? geologyForView(view),
        plan, tier, receivers, bake, commit => { commitSky = commit }))
      if (tracker.isDisposed() || wanted !== detail) return
      const hadContact = clear(updateSky)
      if (updateSky && displayedHigh.size) releaseDisplay()
      if (replacements) for (const [mesh, geometry] of replacements) {
        mesh.geometry = geometry
        // The two forms share the placement envelope. Recompute the sphere
        // for the renderer without changing the canonical picking surface.
        mesh.boundingSphere = null
        mesh.computeBoundingSphere()
        displayedHigh.add(geometry)
      }
      commitSky?.()
      if (sky) {
        skyTier = detail.rockDetail
        for (const geometry of receivers) if (geometry.hasAttribute(A4_SKY_VIS_ATTR)) skyGeometries.add(geometry)
        for (const { mesh, instances } of draws) {
          bindInstanceSky(mesh, instances, sky)
          skyGeometries.add(mesh.geometry)
        }
      }
      if (ecologyPlan && surfaces) {
        if (scene && view.audience === 'gm') saveEcology(tracker, { ...surfaces, quality: tier }, ecologyPlan)
        registerRockEcologyRunoffs(tracker, view, ecologyPlan.sprayRunoffs?.length
          ? [...ecologyPlan.runoffs, ...ecologyPlan.sprayRunoffs] : ecologyPlan.runoffs, scene)
      }
      if (rock) bindRockContactAtlas(view, tracker, tier, scene, geology, plan, contacts)
      if (ecology?.group) group.add(ecology.group)
      ecologyOwner = candidate
      if (candidate) trackRockDetailTextures(tracker, candidate)
      details.ecology = ecology
      installed = detail
      committed = true
      if (hadContact || rockContactAtlas(view, tracker)) invalidateContacts()
    } finally {
      bake?.stop()
      details.activeWorker = false
      for (const geometry of high.values()) if (!displayedHigh.has(geometry)) tracker.disposeGeometry(geometry)
      if (!committed) candidate?.disposeAll()
    }
  }

  const rank = { basic: 0, standard: 1, full: 2 }
  details.apply = (detail) => {
    if (tracker.isDisposed() || wanted?.rockDetail === detail.rockDetail && wanted.edgeFoliage === detail.edgeFoliage) return
    wanted = detail
    details.cancel()
    if (installed && (rank[detail.rockDetail] < rank[installed.rockDetail] || installed.edgeFoliage && !detail.edgeFoliage)) {
      if (clear(detail.rockDetail !== installed.rockDetail)) invalidateContacts()
    }
    if (detail.rockDetail !== 'full' && displayedHigh.size) releaseDisplay()
    for (const { mesh, castsShadow } of draws) mesh.castShadow = castsShadow || detail.rockDetail === 'full'
    if (!detail.edgeFoliage) surfaces = undefined
    if (detail.rockDetail === 'basic') setManagedRockPbr(view, tracker, false)
    if (detail.rockDetail !== 'basic' && (receivers.length || draws.length || hasContacts) || detail.edgeFoliage && hasEcology)
      details.work = build(detail)
  }
  tracker.onDispose(() => { details.cancel(); clear() })
}

export function mountTerrainRocks(...args: Parameters<typeof mountTerrainRocksSteps>) {
  return finishBuild(mountTerrainRocksSteps(...args))
}
