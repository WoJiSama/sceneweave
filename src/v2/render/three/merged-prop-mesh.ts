import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

export type MergedPropMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

// Restrict merging to ordinary non-textured vertex-colored meshes. Material defaults
// outside the key must stay equivalent, including sidedness and shadow behavior.
const defaults = new THREE.MeshStandardMaterial({ vertexColors: true })
const varyingFields = ['roughness', 'metalness', 'flatShading', 'side', 'fog', 'toneMapped'] as const
const keyFields = new Set<string>([...varyingFields, 'uuid', 'name', 'version', 'userData', 'defines'])
const fixedFields = Object.keys(defaults).filter(key => !keyFields.has(key)) as (keyof THREE.MeshStandardMaterial)[]

function isMergeMaterial(material: THREE.Material): material is THREE.MeshStandardMaterial {
  if (Object.getPrototypeOf(material) !== THREE.MeshStandardMaterial.prototype || !(material instanceof THREE.MeshStandardMaterial)
    || material.alphaHash || material.wireframe || material.alphaTest !== 0 || material.opacity !== 1
    || material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
    || material.onBeforeRender !== THREE.Material.prototype.onBeforeRender
    || material.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey) return false
  if (Object.keys(material.defines ?? {}).length !== 1 || material.defines?.STANDARD !== '') return false
  for (const field of fixedFields) {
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

const attributeNames = ['color', 'normal', 'position', 'uv']

function compatibleGeometry(geometry: THREE.BufferGeometry): boolean {
  const names = Object.keys(geometry.attributes)
  if (names.length !== attributeNames.length || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return false
  if (Object.keys(geometry.morphAttributes).length > 0) return false
  const count = geometry.getAttribute('position')?.count
  if (!count || count > 4096) return false
  const index = geometry.getIndex()
  if ((index?.count ?? count ?? 0) % 3 !== 0) return false
  return attributeNames.every(name => {
    const attribute = geometry.getAttribute(name)
    return attribute instanceof THREE.BufferAttribute && attribute.array instanceof Float32Array && !attribute.normalized
      && attribute.count === count && attribute.itemSize === (name === 'uv' ? 2 : 3)
  })
}

export function mergePropMeshKey(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>): string | undefined {
  if (!compatibleGeometry(mesh.geometry) || !(mesh.matrixWorld.determinant() > 0)) return
  const { material } = mesh
  if (isMergeMaterial(material)) return `${+Boolean(mesh.geometry.index)}/${varyingFields.map(field => material[field]).join('/')}`
}

export function matchesMergedPropMaterial(source: THREE.Material, representative: THREE.MeshStandardMaterial): boolean {
  return isMergeMaterial(source) && varyingFields.every(field => source[field] === representative[field])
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
    attributes: attributeNames.map(name => {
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
    || attributes.some(({ name, attribute, version }) => geometry.getAttribute(name) !== attribute || attribute.version !== version)
}

export function buildMergedPropMesh(members: MergeMember[]): MergedPropMesh | undefined {
  const geometries = members.map(({ geometry, matrix }) => new THREE.BufferGeometry().copy(geometry).applyMatrix4(matrix))
  try {
    const geometry = mergeGeometries(geometries)
    if (!geometry) return
    const source = members[0].source
    const mesh = new THREE.Mesh(geometry, source.material)
    mesh.castShadow = source.castShadow
    mesh.receiveShadow = source.receiveShadow
    return mesh
  } finally {
    for (const geometry of geometries) geometry.dispose()
  }
}
