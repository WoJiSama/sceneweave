import * as THREE from 'three'
import { isLayerHidden, type AudienceSceneV2, type WorldViewV2 } from '@sceneweave/core'
import { compileRockContacts, compileRockMassPlan, hasRockMassHosts, planEdgeEcology, usesNaturalSurfaceColor, type GeologyV2,
  type RockMassArchetype, type RockMassInstanceV3, type RockMassPlanV3, type RockSurfaceMeshV3, type RockSurfaceSetV3 } from '@sceneweave/terrain'
import { resolveSurfaceAssetMaterial } from './architecture.js'
import { mountEdgeEcology } from './edge-foliage.js'
import type { SurfaceTextureMode } from './engine.js'
import type { PackResolver } from './pack-context.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import { buildRockArchetypeGeometry, type RockArchetypeLod } from './rock-archetypes.js'
import { attachGroundContact, bindRockContactAtlas } from './rock-contact-atlas.js'
import { registerRockEcologyRunoffs } from './rock-ecology.js'
import { attachRockSurface } from './rock-surface.js'
import { mineralSurface, registerRockFinish, resolveRockAppearance, rockFinish, rockPaint, type RockMassSurface } from './rock-finish.js'

export type { RockMassSurface } from './rock-finish.js'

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
  if (hasRockMassHosts(view)) return compileRockMassPlan(view, rockSceneForView(view, scene))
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

interface RockMountOptions {
  readonly beforeBind?: (surfaces: RockSurfaceSetV3) => void
  readonly exportStatic?: boolean
}

export function mountRockMasses(group: THREE.Group, view: WorldViewV2, scene: AudienceSceneV2 | undefined, packFor: PackResolver,
  tracker: ResourceTracker, quality: ThreeQuality, mode: SurfaceTextureMode, resolveMaterial?: RockMassMaterialResolver,
  plan: RockMassPlanV3 | undefined = rockPlanForView(view, scene), options: RockMountOptions = {}): RockSurfaceSetV3 {
  const meshes: RockSurfaceMeshV3[] = []
  const surfaces = { sourceId: view.sourceId, floorId: view.floor.id, audience: view.audience, quality, meshes }
  if (!plan?.instances.length) {
    options.beforeBind?.(surfaces)
    return surfaces
  }
  if (plan.audience !== view.audience || plan.floorId !== view.floor.id) throw new Error('岩体与当前楼层或受众不符。')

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
  for (const planned of plan.instances) {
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
    const castsShadow = role === 'structural' || quality === 'high' || archetype === 'talus-boulder' && Math.max(...scaleM) >= 1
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
  const lod = quality === 'high' ? 'high' : 'low'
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
    const triangles = (geometry: THREE.BufferGeometry) => (geometry.index?.count ?? geometry.getAttribute('position').count) / 3
    for (const batch of batches.values()) {
      const { instances } = batch
      const { archetype } = instances[0]
      const geometry = geometryFor(archetype, lod)
      const high = triangles(geometry)
      if (lod === 'low' || instances.length === 1 || high * instances.length <= highDetailTriangles) {
        yield { ...batch, geometry }
        continue
      }
      // Avoid submitting every bevel on dense repetitions in both passes.
      // The two LODs share their support envelope and the largest rocks keep their high detail.
      const lowGeometry = geometryFor(archetype, 'low')
      const low = triangles(lowGeometry)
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
    const { archetype, role } = instances[0]
    const mesh = new THREE.InstancedMesh(geometry, material, instances.length)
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
      let indices = indexByGeometry.get(geometry)
      if (!indices) indexByGeometry.set(geometry, indices = surfaceIndices(geometry))
      for (let i = 0; i < instances.length; i++) {
        const { id, hostId, hostKind } = instances[i]
        mesh.getMatrixAt(i, matrix)
        meshes.push(rockSurfaceMesh(geometry, { id, hostId, hostKind }, matrix.premultiply(rocks.matrixWorld), indices))
      }
      mesh.userData.rockMassHosts = instances.map(({ hostKind, hostId }): RockMassHost | undefined => {
        if (hostKind === 'escarpment' || hostKind === 'talus' && cliffs.has(hostId)) return { kind: 'escarpment', id: hostId }
        if (areas.has(hostId)) return { kind: 'terrain-area', id: hostId }
        // An unpainted slope has a floor owner but no authored selection target.
      })
    } else mesh.raycast = () => {}
    rocks.add(mesh)
  }
  options.beforeBind?.(surfaces)
  if (!options.exportStatic) for (const [material, repeat] of prepared) attachRockSurface(material, view, tracker, quality, repeat)
  return surfaces
}

/** Use the atlas's whole-scene allocation budget for the CPU field as well. */
function contactFloor(view: WorldViewV2) {
  if (view.floor.terrainDomain === 'none' || view.audience === 'player' && view.floor.visibility === 'gm') return false
  const visible = ({ visibility, layerId }: { visibility: string; layerId?: string }) =>
    (view.audience === 'gm' || visibility === 'public') && !isLayerHidden(view.layers, layerId)
  return view.floor.terrainDomain === 'patches' || view.escarpments?.some(visible) ||
    view.excavations?.some(c => c.terrainFloorId === view.floor.id && visible(c)) || hasRockMassHosts(view)
}

interface TerrainRockOptions {
  readonly geology?: GeologyV2
  readonly plan?: RockMassPlanV3
  readonly hostSurfaces?: readonly RockSurfaceMeshV3[]
  readonly groundContacts?: ReadonlyMap<THREE.MeshStandardMaterial, boolean>
  readonly resolveMaterial?: RockMassMaterialResolver
  readonly exportStatic?: boolean
}

/** Shared geological and sampled terrain assembly. Ground shader hooks must
 * see the same completed contact binding as the newly mounted rock batches. */
export function mountTerrainRocks(group: THREE.Group, view: WorldViewV2, scene: AudienceSceneV2 | undefined,
  packFor: PackResolver, tracker: ResourceTracker, quality: ThreeQuality, mode: SurfaceTextureMode,
  { geology, plan, hostSurfaces = [], groundContacts, resolveMaterial, exportStatic = tracker.staticScene }: TerrainRockOptions) {
  let ecologyPlan: ReturnType<typeof planEdgeEcology> | undefined
  mountRockMasses(group, view, scene, packFor, tracker, quality, mode, resolveMaterial, plan, {
    exportStatic,
    beforeBind(rockSurfaces) {
      let contacts
      if (plan || view.floor.terrainDomain === 'patches') {
        const count = 1 + (scene?.floors.filter(f => f.floor.id !== view.floor.id && contactFloor(f)).length ?? 0)
        contacts = compileRockContacts(view, scene, geology, plan, { quality, maxBytes: Math.floor(4 * 1024 * 1024 / count) }) ?? null
        const surfaces = { ...rockSurfaces, meshes: [...hostSurfaces, ...rockSurfaces.meshes] }
        ecologyPlan = planEdgeEcology({ view, scene, geology, rockPlan: plan, contacts: contacts ?? undefined, surfaces, quality })
        registerRockEcologyRunoffs(tracker, view, ecologyPlan.sprayRunoffs?.length
          ? [...ecologyPlan.runoffs, ...ecologyPlan.sprayRunoffs] : ecologyPlan.runoffs, scene)
      }
      if (!exportStatic) {
        bindRockContactAtlas(view, tracker, quality, scene, geology, plan, contacts)
        if (groundContacts) for (const [material, natural] of groundContacts) attachGroundContact(material, view, tracker, natural)
      }
    },
  })
  if (ecologyPlan) return mountEdgeEcology(group, ecologyPlan, view, tracker, quality, { exportStatic })
}
