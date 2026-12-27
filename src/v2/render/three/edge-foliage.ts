import * as THREE from 'three'
import type { WorldViewV2 } from '@sceneweave/core'
import type { EdgeEcologyPlanV3 } from '@sceneweave/terrain'
import { addMesh } from './architecture.js'
import { finishBuild, type BuildSteps } from './build-steps.js'
import { botanicalAtlas } from './edge-botanical-atlas.js'
import { buildCascades } from './edge-cascades.js'
import { BotanicalBatch, buildCushions } from './edge-cushions.js'
import { edgeEcologyUniforms, type EdgeEcologyUniformsV3 } from './edge-ecology-frame.js'
import { vegetationMaterial } from './edge-vegetation-material.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'

export interface EdgeEcologyMountOptions {
  readonly frameTracker?: ResourceTracker
  readonly exportStatic?: boolean
}

export interface EdgeEcologyMountResult {
  readonly group: THREE.Group | undefined
  readonly usesBotanicalAtlas: boolean
  readonly opaqueTriangles: number
  readonly foliageTriangles: number
  readonly drawCalls: number
  readonly hasWindMotion: boolean
  readonly maxSwayMm: number
}

function* mountBatch(group: THREE.Group, batch: BotanicalBatch, tracker: ResourceTracker,
  uniforms: EdgeEcologyUniformsV3 | undefined, map: THREE.DataTexture | null, turfOnly: boolean,
  shadowIndices?: number) {
  const geometry = tracker.trackGeometry(new THREE.BufferGeometry())
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(batch.positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(batch.colors, 3))
  if (uniforms) geometry.setAttribute('aEcoWind', new THREE.Float32BufferAttribute(batch.wind, 4))
  const Index = batch.count > 65535 ? Uint32Array : Uint16Array
  const indices = new Index(batch.triangles * 3)
  let offset = 0
  for (const level of batch.levels) {
    indices.set(level, offset)
    offset += level.length
  }
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  yield
  if (map) {
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(batch.normals, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(batch.uv, 2))
  } else geometry.computeVertexNormals()
  yield
  geometry.computeBoundingSphere()
  geometry.boundingSphere!.radius += batch.maxSwayMm * .001
  const { material, depth } = vegetationMaterial(tracker, map, uniforms, turfOnly)
  const mesh = addMesh(group, map ? 'edge-ecology-foliage' : 'edge-ecology-opaque', geometry, material)
  mesh.castShadow = shadowIndices !== 0
  mesh.raycast = () => {}
  geometry.setDrawRange(0, geometry.index!.count)
  if (!uniforms) return
  mesh.customDepthMaterial = depth
  let total = 0
  const counts = batch.levels.map(level => total += level.length)
  const frame = uniforms.swEcologyFrame.value
  // Shadows can run before the first lit pass. Both select the same
  // immutable prefix, including after a fast frame or a capture.
  const select = () => {
    const scale = frame.y ? .4 : frame.w || frame.z ? frame.x : Math.min(.55, frame.x)
    const level = scale >= .925 ? 4 : scale >= .775 ? 3 : scale >= .625 ? 2 : scale >= .475 ? 1 : 0
    if (geometry.drawRange.count !== counts[level]) geometry.setDrawRange(0, counts[level])
  }
  mesh.onBeforeRender = select
  if (shadowIndices === undefined) mesh.onBeforeShadow = select
  else {
    mesh.onBeforeShadow = () => geometry.setDrawRange(0, shadowIndices)
    mesh.onAfterShadow = select
  }
}

/** Realize only geometry that was planned for this audience and floor. */
export function* mountEdgeEcologySteps(
  parent: THREE.Group,
  plan: EdgeEcologyPlanV3,
  view: WorldViewV2,
  tracker: ResourceTracker,
  quality: ThreeQuality,
  options?: EdgeEcologyMountOptions,
): BuildSteps<EdgeEcologyMountResult> {
  const empty = {
    group: undefined, usesBotanicalAtlas: false, opaqueTriangles: 0, foliageTriangles: 0,
    drawCalls: 0, hasWindMotion: false, maxSwayMm: 0,
  }
  if (tracker.isDisposed() || plan.audience !== view.audience || plan.floorId !== view.floor.id ||
    plan.sourceId !== view.sourceId || (!plan.pockets.length && !plan.cascades.length)) return empty
  const animated = !options?.exportStatic && !tracker.staticScene
  const high = quality === 'high' || !animated
  const opaque = new BotanicalBatch(animated)
  const leaves = plan.needsBotanicalAtlas ? new BotanicalBatch(animated) : undefined
  // Shrub fans share the atlas, wind, LOD buckets and Balanced shadow
  // prefix with primary cascades, even on a ledge without hanging vines.
  yield* buildCushions(opaque, plan.pockets, high, leaves)
  const primaryIndices = yield* buildCascades(opaque, leaves, plan.cascades, high)
  const opaqueTriangles = opaque.triangles, foliageTriangles = leaves?.triangles ?? 0
  if (!opaqueTriangles && !foliageTriangles) return empty
  const group = new THREE.Group()
  group.name = 'edge-ecology'
  group.userData.edgeEcology = true
  const uniforms = animated ? edgeEcologyUniforms(options?.frameTracker ?? tracker, quality) : undefined
  const turfOnly = !plan.cascades.length && plan.pockets.every(p => !p.shrubs.length)
  if (opaqueTriangles) yield* mountBatch(group, opaque, tracker, uniforms, null, turfOnly)
  if (leaves && foliageTriangles) {
    yield
    const atlas = botanicalAtlas(tracker)
    yield
    yield* mountBatch(group, leaves, tracker, uniforms, atlas, false, high ? undefined : primaryIndices)
  }
  parent.add(group)
  const maxSwayMm = Math.max(opaque.maxSwayMm, leaves?.maxSwayMm ?? 0)
  return {
    group, usesBotanicalAtlas: foliageTriangles > 0, opaqueTriangles, foliageTriangles,
    drawCalls: group.children.length, hasWindMotion: maxSwayMm > 0, maxSwayMm,
  }
}

export function mountEdgeEcology(...args: Parameters<typeof mountEdgeEcologySteps>) {
  return finishBuild(mountEdgeEcologySteps(...args))
}
