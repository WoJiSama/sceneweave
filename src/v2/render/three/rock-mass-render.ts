import * as THREE from 'three'
import type { AudienceSceneV2, WorldViewV2 } from '@sceneweave/core'
import { compileRockMassPlan, hasRockMassHosts, usesNaturalSurfaceColor, type RockMassArchetype, type RockMassInstanceV3 } from '@sceneweave/terrain'
import { resolveSurfaceAssetMaterial } from './architecture.js'
import type { SurfaceTextureMode } from './engine.js'
import type { PackResolver } from './pack-context.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import { buildRockArchetypeGeometry, type RockArchetypeLod } from './rock-archetypes.js'
import { attachRockSurface } from './rock-surface.js'

export interface RockMassSurface {
  material: THREE.MeshStandardMaterial
  repeat: [number, number]
}

type RockMassMaterialResolver = (instance: RockMassInstanceV3, packFor: PackResolver, mode: SurfaceTextureMode) => RockMassSurface | undefined
type RockMassHost = { kind: 'escarpment' | 'terrain-area'; id: string }

interface Batch {
  instances: RockMassInstanceV3[]
  material: THREE.MeshStandardMaterial
  castsShadow: boolean
}

const highDetailTriangles = 100_000

const rockMassScenes = new WeakMap<WorldViewV2, AudienceSceneV2>()

/** Carry the audience projection through floor builders that take a view. */
export function bindRockMassScene(view: WorldViewV2, scene: AudienceSceneV2): void {
  rockMassScenes.set(view, scene)
}

export function mountRockMasses(group: THREE.Group, view: WorldViewV2, scene: AudienceSceneV2 | undefined, packFor: PackResolver,
  tracker: ResourceTracker, quality: ThreeQuality, mode: SurfaceTextureMode, resolveMaterial?: RockMassMaterialResolver): void {
  if (!hasRockMassHosts(view)) return
  scene ??= rockMassScenes.get(view)
  const plan = compileRockMassPlan(view, scene?.audience === view.audience && scene.sourceId === view.sourceId ? scene : undefined)
  if (!plan.instances.length) return

  const batches = new Map<string, Batch>()
  const prepared = new Set<THREE.MeshStandardMaterial>()
  const cliffIds = new Set(view.escarpments?.map(cliff => cliff.id))
  const areas = new Map(view.terrainAreas.map(area => [area.id, area]))
  const finishes = new Map<string, RockMassSurface>()
  function terrainFinish(hostId: string): RockMassSurface {
    const area = areas.get(hostId)
    const pack = packFor(area?.packId)
    const custom = area?.surfaceAssetRef || area?.textureAssetId
    const painted = area && (custom || !usesNaturalSurfaceColor(area)) ? area : undefined
    const category = painted?.material ?? 'ground-rock'
    const town = painted?.townSurface === true
    const key = custom ? 'area/' + hostId : JSON.stringify([pack.id, category, town])
    let finish = finishes.get(key)
    if (!finish) {
      const triple = (town ? pack.getTownGroundMaterial?.(THREE, category) : undefined) ?? pack.getSurfaceMaterial(THREE, category)
      const material = resolveSurfaceAssetMaterial(triple, area?.surfaceAssetRef, view, tracker, mode, area?.textureAssetId, [3, 3], .5)
      finishes.set(key, finish = { material, repeat: triple.repeatMeters ?? [1, 1] })
    }
    return finish
  }
  for (const planned of plan.instances) {
    const prefix = planned.floorId + '|'
    const { hostId } = planned
    // Resolve a floor-qualified plan owner to the editor's authored ID.
    const instance = hostId.startsWith(prefix) && !cliffIds.has(hostId) && !areas.has(hostId)
      ? { ...planned, hostId: hostId.slice(prefix.length) } : planned
    const { archetype, role, scaleM } = instance
    const { material, repeat } = resolveMaterial?.(instance, packFor, mode) ?? terrainFinish(instance.hostId)
    if (!prepared.has(material)) {
      prepared.add(material)
      if (!material.vertexColors) {
        material.vertexColors = true
        material.needsUpdate = true
      }
      attachRockSurface(material, view, tracker, quality, repeat)
    }
    // At the balanced budget, shadow only the boulders with a metre or more of span.
    const castsShadow = role === 'structural' || quality === 'high' || archetype === 'talus-boulder' && Math.max(...scaleM) >= 1
    // Appearance is carried by the resolved material and instance shade.
    const key = JSON.stringify([archetype, role, material.id, castsShadow])
    let batch = batches.get(key)
    if (!batch) batches.set(key, batch = { instances: [], material, castsShadow })
    batch.instances.push(instance)
  }

  const rocks = new THREE.Group()
  rocks.name = 'rock-masses'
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
  function* drawBatches() {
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
  const position = new THREE.Vector3(), rotation = new THREE.Euler(0, 0, 0, 'YXZ')
  const scale = new THREE.Vector3(), quaternion = new THREE.Quaternion(), matrix = new THREE.Matrix4()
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
      mesh.userData.rockMassHosts = instances.map(({ hostKind, hostId }): RockMassHost | undefined => {
        if (hostKind === 'escarpment' || hostKind === 'talus' && cliffIds.has(hostId)) return { kind: 'escarpment', id: hostId }
        if (areas.has(hostId)) return { kind: 'terrain-area', id: hostId }
        // An unpainted slope has a floor owner but no authored selection target.
      })
    } else mesh.raycast = () => {}
    rocks.add(mesh)
  }
  group.add(rocks)
}
