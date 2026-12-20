import * as THREE from 'three'
import type { BuiltProp3D, ResolvedPropV2 } from '@sceneweave/core'
import type { ThreeThemePack } from './architecture.js'

/** The local XY plane follows the exposed face. Keeping one indexed mesh per
 * plant lets the editor batch it and still pick/export the authored source. */
export function buildContactGrowth(prop: ResolvedPropV2, pack: ThreeThemePack): BuiltProp3D<THREE.Group> | undefined {
  if (!prop.growth) return
  const vine = prop.growth === 'vine'
  const w = prop.sizeMm.width / 1000, h = prop.sizeMm.height / 1000, d = prop.sizeMm.depth / 1000
  const tint = new THREE.Color(prop.tint ?? pack.getRelationStyle?.().foliage ?? pack.renderRecipe?.canopy?.leafTint ?? '#628349')
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  const vertex = (x: number, y: number, z: number, tone: number) => {
    positions.push(x * w, y * h, z * d)
    colors.push(tint.r * tone, tint.g * tone, tint.b * tone)
  }
  const count = vine ? 3 : 11
  for (let i = 0; i < count; i++) {
    const u = (i + .5) / count - .5
    const length = (1 - .58 * Math.abs(u)) * (.86 + .14 * Math.sin(i * 7 + 1.2))
    if (!vine) {
      const start = positions.length / 3
      vertex(u, length, 0, 1.2)
      for (let j = 0; j < 7; j++) {
        const angle = j * Math.PI / 3
        vertex(u + .054 * Math.cos(angle), 0, .48 * Math.sin(angle), .62 + .14 * Math.cos(i + j))
        if (j) indices.push(start, start + j + 1, start + j)
      }
      continue
    }
    const stem = positions.length / 3
    for (let j = 0; j <= 10; j++) {
      const x = u + Math.sin(j * .6 + i) * .06
      for (const side of [-1, 1]) vertex(x + side * .012, length * j / 10, -.3, .45)
      const a = stem + j * 2
      if (j) indices.push(a - 2, a - 1, a, a, a - 1, a + 1)
    }
    for (let j = 0; j < 10; j++) {
      const side = (i + j) % 2 ? -1 : 1, x = u + Math.sin(j * .6 + i) * .06
      const y = length * (j + .4) / 10
      const b = positions.length / 3
      vertex(x, y, -.3, .65)
      vertex(x + side * .05, y + .045, .06, 1.08)
      vertex(x + side * .108, y + .014, .41, .88)
      vertex(x + side * .047, y - .026, .04, .74)
      vertex(x + side * .055, y + .01, .44, 1.24)
      indices.push(b, b + 1, b + 4, b + 1, b + 2, b + 4, b + 2, b + 3, b + 4, b + 3, b, b + 4)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: .96 }))
  mesh.name = 'contact-foliage-' + prop.growth
  return { object: new THREE.Group().add(mesh), castShadow: false, receiveShadow: true, ownsDrawResources: true }
}
