import * as THREE from 'three'
import { lampAtlasId, plainLampShader } from './lamp-shadows.js'
import { mergedSurfaceDetail } from './surface-detail.js'
import { setGeometryBounds } from './geometry-bounds.js'

export type MergedPropMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

// Material defaults outside the key must stay equivalent, including
// sidedness and shadow behavior. The editor can also copy UV0 and bake tint.
const defaults = new THREE.MeshStandardMaterial({ vertexColors: true })
const varyingFields = ['roughness', 'metalness', 'flatShading', 'side', 'fog', 'toneMapped'] as const
const keyFields = new Set<string>([...varyingFields, 'uuid', 'name', 'version', 'userData', 'defines'])
const fixedFields = Object.keys(defaults).filter(key => !keyFields.has(key)) as (keyof THREE.MeshStandardMaterial)[]

function isMergeMaterial(material: THREE.Material, stable = false): material is THREE.MeshStandardMaterial {
  if (Object.getPrototypeOf(material) !== THREE.MeshStandardMaterial.prototype || !(material instanceof THREE.MeshStandardMaterial)
    || material.alphaHash || material.wireframe || material.alphaTest !== 0 || material.opacity !== 1
    || !(plainLampShader(material) || stable && mergedSurfaceDetail(material))
    || material.onBeforeRender !== THREE.Material.prototype.onBeforeRender) return false
  if (Object.keys(material.defines ?? {}).length !== 1 || material.defines?.STANDARD !== '') return false
  for (const field of fixedFields) {
    if (stable && (field === 'color' || field === 'vertexColors' || field === 'bumpScale')) continue
    if (stable && (field === 'map' || field === 'roughnessMap' || field === 'bumpMap')) {
      const texture = material[field]
      if (texture && (texture.channel !== 0 || texture.mapping !== THREE.UVMapping)) return false
      continue
    }
    const expected = defaults[field]
    const actual = material[field]
    if (expected instanceof THREE.Color) {
      if (!(actual instanceof THREE.Color) || !expected.equals(actual)) return false
    } else if (expected instanceof THREE.Vector2) {
      if (!(actual instanceof THREE.Vector2) || !expected.equals(actual)) return false
    } else if (expected instanceof THREE.Euler) {
      if (!(actual instanceof THREE.Euler) || !expected.equals(actual)) return false
    } else if (actual !== expected) return false
  }
  return true
}

const attributeNames = ['normal', 'position', 'uv']

function compatibleGeometry(geometry: THREE.BufferGeometry, color: boolean, allowMissingUV: boolean): boolean {
  const names = Object.keys(geometry.attributes)
  if (geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return false
  if (Object.keys(geometry.morphAttributes).length > 0) return false
  const count = geometry.getAttribute('position')?.count
  if (!count || count > 4096) return false
  const index = geometry.getIndex()
  if ((index?.count ?? count ?? 0) % 3 !== 0) return false
  if (geometry.hasAttribute('color') !== color || !geometry.hasAttribute('normal') || (!allowMissingUV && !geometry.hasAttribute('uv'))) return false
  return names.every(name => {
    if (name !== 'color' && !attributeNames.includes(name)) return false
    const attribute = geometry.getAttribute(name)
    return attribute instanceof THREE.BufferAttribute && attribute.array instanceof Float32Array && !attribute.normalized
      && attribute.count === count && attribute.itemSize === (name === 'uv' ? 2 : 3)
  })
}

export function mergePropMeshKey(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>, stable = false,
  checked?: Map<THREE.Material, THREE.MeshStandardMaterial | null>): string | undefined {
  const { geometry, material } = mesh
  if (!compatibleGeometry(geometry, material.vertexColors, stable) || !(mesh.matrixWorld.determinant() > 0)) return
  let standard = checked?.get(material)
  if (standard === undefined) {
    standard = isMergeMaterial(material, stable) ? material : null
    checked?.set(material, standard)
  }
  if (!standard) return
  const { map, bumpMap, roughnessMap, bumpScale, color } = standard
  const bakeTint = stable && (!standard.vertexColors || color.r !== 1 || color.g !== 1 || color.b !== 1)
  if ((map || bumpMap || roughnessMap) && !geometry.hasAttribute('uv')) return
  return [material.customProgramCacheKey(), lampAtlasId(material), mergedSurfaceDetail(material)?.uniformKey,
    +!!geometry.index, +geometry.hasAttribute('uv'), +bakeTint,
    map?.id, bumpMap?.id, roughnessMap?.id, bumpScale, ...varyingFields.map(field => standard[field])].join('/')
}

export function matchesMergedPropMaterial(source: THREE.Material, representative: THREE.MeshStandardMaterial): boolean {
  return isMergeMaterial(source) && source.customProgramCacheKey() === representative.customProgramCacheKey() && varyingFields.every(field => source[field] === representative[field])
}

export type MergeMember = {
  source: MergedPropMesh
  matrix: THREE.Matrix4
  geometry: THREE.BufferGeometry
  material: THREE.MeshStandardMaterial
  index: THREE.BufferAttribute | null
  indexVersion: number | undefined
  attributes: { name: string; attribute: THREE.BufferAttribute; version: number }[]
}

export function mergeMember(source: THREE.Mesh<THREE.BufferGeometry, THREE.Material>): MergeMember {
  return {
    source: source as MergedPropMesh, matrix: source.matrixWorld.clone(),
    geometry: source.geometry, material: source.material as THREE.MeshStandardMaterial,
    index: source.geometry.index, indexVersion: source.geometry.index?.version,
    attributes: Object.keys(source.geometry.attributes).map(name => {
      const attribute = source.geometry.getAttribute(name) as THREE.BufferAttribute
      return { name, attribute, version: attribute.version }
    }),
  }
}

export function changedMergeMember(member: MergeMember): boolean {
  const { source, matrix, geometry, material, index, indexVersion, attributes } = member
  return source.geometry !== geometry || source.material !== material || !matrix.equals(source.matrixWorld)
    || geometry.index !== index || geometry.index?.version !== indexVersion
    || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity || geometry.hasAttribute('tangent')
    || Boolean(geometry.morphAttributes.position || geometry.morphAttributes.normal || geometry.morphAttributes.color)
    || Object.keys(geometry.attributes).length !== attributes.length
    || attributes.some(({ name, attribute, version }) => geometry.getAttribute(name) !== attribute || attribute.version !== version)
}

/** Always transform the original attributes. Repeated moves must not
 * accumulate rounding error on the shared render buffer. */
export function writeTransform(target: THREE.BufferGeometry, offset: number, source: THREE.BufferGeometry, matrix: THREE.Matrix4,
  scratch = new THREE.Matrix3()) {
  // compatibleGeometry guarantees tightly packed, unnormalized float triples.
  const position = target.getAttribute('position').array, normal = target.getAttribute('normal').array
  const points = source.getAttribute('position').array, normals = source.getAttribute('normal').array
  const m = matrix.elements, n = scratch.getNormalMatrix(matrix).elements
  for (let i = 0, j = offset * 3; i < points.length; i += 3, j += 3) {
    // Same order and perspective divide as Vector3.applyMatrix4. Retain
    // inverse-transpose normalization for unequal scale and shear.
    const x = points[i], y = points[i + 1], z = points[i + 2]
    const w = 1 / (m[3] * x + m[7] * y + m[11] * z + m[15])
    position[j] = (m[0] * x + m[4] * y + m[8] * z + m[12]) * w
    position[j + 1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) * w
    position[j + 2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) * w
    const a = normals[i], b = normals[i + 1], c = normals[i + 2]
    const nx = n[0] * a + n[3] * b + n[6] * c
    const ny = n[1] * a + n[4] * b + n[7] * c
    const nz = n[2] * a + n[5] * b + n[8] * c
    const inv = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
    normal[j] = nx * inv
    normal[j + 1] = ny * inv
    normal[j + 2] = nz * inv
  }
}

// Keep the members which moved, not a second copy of their vertex buffers.
// A depth pass can then bound their displacement since its last capture.
const moving = new WeakMap<THREE.BufferGeometry, Set<MergeMember>>()
export const movingMergeMembers = (geometry: THREE.BufferGeometry): ReadonlySet<MergeMember> | undefined => moving.get(geometry)

export function moveMergedProp(mesh: MergedPropMesh, member: MergeMember, offset: number) {
  const { geometry, matrix, source } = member
  if (matrix.equals(source.matrixWorld)) return
  if (mesh.castShadow) {
    let members = moving.get(mesh.geometry)
    if (!members) moving.set(mesh.geometry, members = new Set())
    members.add(member)
  }
  matrix.copy(source.matrixWorld)
  writeTransform(mesh.geometry, offset, geometry, matrix)
  mesh.geometry.boundingSphere = mesh.geometry.boundingBox = null
  const count = geometry.getAttribute('position').count * 3
  for (const name of ['position', 'normal']) {
    const attribute = mesh.geometry.getAttribute(name) as THREE.BufferAttribute
    // Off-camera buffers may be edited many times before the next upload.
    if (attribute.updateRanges.length >= 64) {
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, attribute.array.length)
    } else attribute.addUpdateRange(offset * 3, count)
    attribute.needsUpdate = true
  }
}

export function buildMergedPropGeometry(members: MergeMember[], pulse?: THREE.BufferAttribute): THREE.BufferGeometry {
  const source = members[0].source
  const vertices = members.reduce((n, m) => n + m.geometry.getAttribute('position').count, 0)
  const geometry = new THREE.BufferGeometry()
  const color = pulse ?? new THREE.BufferAttribute(new Float32Array(vertices * 3), 3)
  // A merged mesh is in world space. Preserve local positions for the wood
  // shader, including after the individual pieces rotate, move or sway.
  const local = mergedSurfaceDetail(source.material)?.worldGrain === false
    ? new THREE.BufferAttribute(new Float32Array(vertices * 3), 3) : undefined
  if (local) geometry.setAttribute('swOriginalPosition', local)
  const uv = source.geometry.hasAttribute('uv') && new THREE.BufferAttribute(new Float32Array(vertices * 2), 2)
  const indices = source.geometry.index && new Uint16Array(members.reduce((n, m) => n + m.geometry.index!.count, 0))
  const positions = new Float32Array(vertices * 3)
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3))
  geometry.setAttribute(pulse ? 'swPulse' : 'color', color)
  if (uv) geometry.setAttribute('uv', uv)
  if (indices) geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  const normalMatrix = new THREE.Matrix3()
  let offset = 0, cursor = 0
  for (const { geometry: part, material, matrix } of members) {
    const count = part.getAttribute('position').count
    writeTransform(geometry, offset, part, matrix, normalMatrix)
    if (local) local.set(part.getAttribute('position').array, offset * 3)
    if (uv) uv.set(part.getAttribute('uv').array, offset * 2)
    if (indices && part.index) {
      for (let i = 0; i < part.index.count; i++) indices[cursor++] = part.index.getX(i) + offset
    }
    if (pulse) { offset += count; continue }
    const { r, g, b } = material.color
    const input = material.vertexColors ? part.getAttribute('color').array : undefined
    if (input && r === 1 && g === 1 && b === 1) color.set(input, offset * 3)
    else for (let i = 0, j = offset * 3; i < count * 3; i += 3, j += 3) {
      color.array[j] = input ? input[i] * r : r
      color.array[j + 1] = input ? input[i + 1] * g : g
      color.array[j + 2] = input ? input[i + 2] * b : b
    }
    offset += count
  }
  setGeometryBounds(geometry, positions)
  return geometry
}

export function buildMergedPropMesh(members: MergeMember[]): MergedPropMesh {
  const geometry = buildMergedPropGeometry(members)
  const source = members[0].source
  const local = geometry.hasAttribute('swOriginalPosition')
  let material = source.material
  if (local || !material.vertexColors || material.color.r !== 1 || material.color.g !== 1 || material.color.b !== 1) {
    material = source.material.clone()
    material.color.setScalar(1)
    material.vertexColors = true
    if (local) material.defines = { ...source.material.defines, SW_BATCH_LOCAL_GRAIN: '' }
    // Three does not clone the verified surface and lamp program hooks.
    material.onBeforeCompile = source.material.onBeforeCompile
    material.customProgramCacheKey = source.material.customProgramCacheKey
  }
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = source.castShadow
  mesh.receiveShadow = source.receiveShadow
  return mesh
}
