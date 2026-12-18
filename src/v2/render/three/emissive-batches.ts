import * as THREE from 'three'
import { canInstance } from './instance-transform.js'
import { plainLampShader } from './lamp-shadows.js'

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
    m.customProgramCacheKey(), m.transparent, m.toneMapped, m.fog, m.flatShading, m.roughness, m.metalness,
    ...m.color.toArray(), ...m.emissive.toArray()].join('/')
  const parts = buckets.get(key)
  if (parts) parts.push(mesh as Part)
  else buckets.set(key, [mesh as Part])
}

function pulseMaterial(source: THREE.MeshStandardMaterial) {
  const material = source.clone()
  material.emissiveIntensity = material.opacity = 1
  material.customProgramCacheKey = () => source.customProgramCacheKey() + '/pulse'
  material.onBeforeCompile = (program, renderer) => {
    source.onBeforeCompile(program, renderer)
    // Use Three's per-instance colour texture for two independent scalars.
    // Its indirection follows the depth sort, including on the non-multidraw path.
    const varying = 'varying vec2 vPulse;\n'
    program.vertexShader = varying + program.vertexShader.replace('#include <color_vertex>',
      'vPulse = getBatchingColor(getIndirectIndex(gl_DrawID)).rg;')
    program.fragmentShader = varying + program.fragmentShader.replace('#include <color_fragment>',
      'totalEmissiveRadiance *= vPulse.x; diffuseColor.a *= vPulse.y;')
  }
  return material
}

/** Preserve separate render orders and sort individual transparent parts
 * within each batch. Matrices are read after the source hierarchy updates. */
export function buildEmissiveBatch(parts: Part[]) {
  const shapes = new Map<THREE.BufferGeometry, number>()
  let vertices = 0, indices = 0
  for (const { geometry } of parts) if (!shapes.has(geometry)) {
    shapes.set(geometry, -1)
    vertices += geometry.attributes.position.count
    indices += geometry.index?.count ?? 0
  }
  const first = parts[0]
  const material = pulseMaterial(first.material)
  const proxy = new THREE.BatchedMesh(parts.length, vertices, indices, material)
  proxy.name = 'emissive-parts'
  proxy.renderOrder = first.renderOrder
  proxy.castShadow = first.castShadow
  proxy.receiveShadow = first.receiveShadow
  proxy.sortObjects = material.transparent
  proxy.frustumCulled = false // BatchedMesh culls each moving instance separately.
  proxy.raycast = () => {}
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
