import * as THREE from 'three'
import { canInstance } from './instance-transform.js'
import { lampAtlasId, plainLampShader } from './lamp-shadows.js'
import { buildMergedPropGeometry, mergeMember, moveMergedProp, type MergeMember } from './merged-prop-mesh.js'

type Part = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

/** An opt-in part may animate its local transform, emission and opacity.
 * Keep glass and other transparencies in the ordinary depth-sorted pass. */
export function collectEmissivePart(buckets: Map<string, Part[]>, mesh: THREE.Mesh) {
  const { material: m, geometry: g } = mesh
  if (!(m instanceof THREE.MeshStandardMaterial) || m.userData.pulsing !== true
    || Object.getPrototypeOf(m) !== THREE.MeshStandardMaterial.prototype || !plainLampShader(m)
    || m.onBeforeRender !== THREE.Material.prototype.onBeforeRender || !m.visible || !m.depthTest || !m.colorWrite
    || m.transparent === m.depthWrite || (m.transparent && (!mesh.renderOrder || mesh.castShadow))
    || m.blending !== THREE.NormalBlending || m.vertexColors || m.alphaTest || m.alphaHash || m.wireframe
    || m.stencilWrite || m.clippingPlanes || m.polygonOffset || m.side !== THREE.FrontSide
    || Object.values(m).some(value => value instanceof THREE.Texture)
    || mesh.customDepthMaterial || mesh.customDistanceMaterial || !canInstance(mesh.matrixWorld)) return
  if (g.drawRange.start !== 0 || g.drawRange.count !== Infinity || g.attributes.position.count > 4096
    || !g.attributes.normal || Object.entries(g.attributes).some(([name, a]) =>
      !['position', 'normal', 'uv'].includes(name) || !(a instanceof THREE.BufferAttribute) ||
      !(a.array instanceof Float32Array) || a.normalized || a.itemSize !== (name === 'uv' ? 2 : 3))) return
  const key = [mesh.renderOrder, mesh.castShadow, mesh.receiveShadow, !!g.index, g.hasAttribute('uv'),
    m.customProgramCacheKey(), lampAtlasId(m), m.transparent, m.toneMapped, m.fog, m.flatShading, m.roughness, m.metalness,
    ...m.color.toArray(), ...m.emissive.toArray()].join('/')
  const parts = buckets.get(key)
  if (parts) parts.push(mesh as Part)
  else buckets.set(key, [mesh as Part])
}

function pulseMaterial(source: THREE.MeshStandardMaterial, merged: boolean) {
  const material = source.clone()
  material.emissiveIntensity = material.opacity = 1
  material.customProgramCacheKey = () => source.customProgramCacheKey() + (merged ? '/pulse-vertex' : '/pulse')
  material.onBeforeCompile = (program, renderer) => {
    source.onBeforeCompile(program, renderer)
    // Only oversized batches need the batching indirection textures.
    const varying = 'varying vec2 vPulse;\n'
    const pair = merged ? 'swPulse' : 'getBatchingColor(getIndirectIndex(gl_DrawID)).rg'
    program.vertexShader = (merged ? 'attribute vec2 swPulse;\n' : '') + varying +
      program.vertexShader.replace('#include <color_vertex>', `vPulse = ${pair};`)
    program.fragmentShader = varying + program.fragmentShader.replace('#include <color_fragment>',
      'totalEmissiveRadiance *= vPulse.x; diffuseColor.a *= vPulse.y;')
  }
  return material
}

function setup(proxy: THREE.Mesh, first: Part) {
  proxy.name = 'emissive-parts'
  proxy.renderOrder = first.renderOrder
  proxy.castShadow = first.castShadow
  proxy.receiveShadow = first.receiveShadow
  proxy.raycast = () => {}
}

/** The compact buffer is in world coordinates. Sort complete flames for
 * each camera, including reflections, before Three uploads the index.
 * No per-draw matrix, color or indirection textures for small batches. */
function sortEmitters(proxy: Part, members: MergeMember[]) {
  const g = proxy.geometry
  if (!g.index) g.setIndex(new THREE.BufferAttribute(Uint16Array.from(
    { length: g.attributes.position.count }, (_, i) => i), 1))
  const index = g.index!.setUsage(THREE.DynamicDrawUsage)
  const original = index.array.slice()
  const projection = new THREE.Matrix4(), frustum = new THREE.Frustum(), bounds = new THREE.Sphere()
  let cursor = 0
  const parts = members.map(member => {
    const { geometry } = member
    if (!geometry.boundingSphere) geometry.computeBoundingSphere()
    const start = cursor
    cursor += geometry.index?.count ?? geometry.attributes.position.count
    return { member, start, end: cursor, offset: start, depth: 0 }
  })
  const visible: typeof parts = []
  proxy.frustumCulled = false
  proxy.onBeforeRender = (_renderer, _scene, camera) => {
    const v = camera.matrixWorldInverse.elements
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(projection, camera.coordinateSystem, camera.reversedDepth)
    visible.length = 0
    for (const part of parts) {
      const { geometry, matrix } = part.member
      bounds.copy(geometry.boundingSphere!).applyMatrix4(matrix)
      if (!frustum.intersectsSphere(bounds)) { part.offset = -1; continue }
      const { x, y, z } = bounds.center
      part.depth = v[2] * x + v[6] * y + v[10] * z
      visible.push(part)
    }
    visible.sort((a, b) => a.depth - b.depth)
    let offset = 0, changed = false
    for (const part of visible) {
      if (part.offset !== offset) {
        index.array.set(original.subarray(part.start, part.end), offset)
        part.offset = offset
        changed = true
      }
      offset += part.end - part.start
    }
    g.setDrawRange(0, offset)
    if (changed) index.needsUpdate = true
  }
}

// Flicker touches only two floats per vertex, so stationary casters
// keep their shadow map. The original meshes remain available to picking.
function mergeEmitters(parts: Part[], count: number) {
  const members = parts.map(mergeMember)
  const pulse = new THREE.BufferAttribute(new Float32Array(count * 2), 2).setUsage(THREE.DynamicDrawUsage)
  const geometry = buildMergedPropGeometry(members, pulse)
  const material = pulseMaterial(parts[0].material, true)
  const proxy = new THREE.Mesh(geometry, material)
  setup(proxy, parts[0])
  if (material.transparent) sortEmitters(proxy, members)
  const update = () => {
    let offset = 0, changed = false
    for (const member of members) {
      moveMergedProp(proxy, member, offset)
      const end = offset + member.geometry.attributes.position.count
      const { emissiveIntensity, opacity } = member.material
      if (pulse.getX(offset) === Math.fround(emissiveIntensity) && pulse.getY(offset) === Math.fround(opacity)) {
        offset = end
        continue
      }
      changed = true
      for (; offset < end; offset++) pulse.setXY(offset, emissiveIntensity, opacity)
    }
    if (changed) pulse.needsUpdate = true
  }
  update()
  return { proxy, parts, update, dispose() { geometry.dispose(); material.dispose() } }
}

/** Preserve separate render orders and sort individual transparent parts
 * within each batch. Matrices are read after the source hierarchy updates. */
export function buildEmissiveBatch(parts: Part[]) {
  const first = parts[0]
  const count = parts.reduce((n, part) => n + part.geometry.attributes.position.count, 0)
  if (count <= 65_535) return mergeEmitters(parts, count)
  const shapes = new Map<THREE.BufferGeometry, number>()
  let vertices = 0, indices = 0
  for (const { geometry } of parts) if (!shapes.has(geometry)) {
    shapes.set(geometry, -1)
    vertices += geometry.attributes.position.count
    indices += geometry.index?.count ?? 0
  }
  const material = pulseMaterial(first.material, false)
  const proxy = new THREE.BatchedMesh(parts.length, vertices, indices, material)
  setup(proxy, first)
  proxy.sortObjects = material.transparent
  proxy.frustumCulled = false // BatchedMesh culls each moving instance separately.
  for (const geometry of shapes.keys()) shapes.set(geometry, proxy.addGeometry(geometry))
  for (const { geometry } of parts) proxy.addInstance(shapes.get(geometry)!)
  const pair = new THREE.Color()
  const update = () => {
    for (let i = 0; i < parts.length; i++) {
      const { matrixWorld, material } = parts[i]
      proxy.setMatrixAt(i, matrixWorld)
      proxy.setColorAt(i, pair.setRGB(material.emissiveIntensity, material.opacity, 0))
    }
  }
  update()
  return { proxy, parts, update, dispose() { proxy.dispose(); material.dispose() } }
}
