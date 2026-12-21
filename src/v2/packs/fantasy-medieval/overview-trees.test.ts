import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import type { PropV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from './index.js'

const overview = createFantasyMedievalPack().overviewModels!
const tree: PropV2 = {
  id: 'tree', name: 'Tree', floorId: 'floor', category: 'pine-tree', positionMm: { x: 0, y: 0 },
  elevationMm: 0, rotationDeg: 0, visibility: 'public', layer: 'canopy',
  sizeMm: { width: 2300, height: 5200, depth: 2200 },
}

describe('fantasy overview tree models', () => {
  it('recognizes seeded forest trees without taking over custom appearances', () => {
    const forest = { ...tree, modelSeed: 0 }
    expect(overview.key(forest)).toMatch(/^pine-tree:[0-2]$/)
    expect(overview.key({ ...forest, id: 'copy', rotationDeg: 73, positionMm: { x: 18, y: 26 }, scale: 1.63 })).toEqual(overview.key(forest))
    const authored = [
      tree, { ...forest, category: 'willow-tree' }, { ...forest, category: 'dead-tree' }, { ...forest, volumeKind: 'flat' },
      { ...forest, modelAssetId: 'embedded-tree' }, { ...forest, textureAssetId: 'linden' }, { ...forest, sideTextureAssetId: 'bark' },
      { ...forest, tint: '#e1ae37' }, { ...forest, glow: { color: '#fcaa82', intensity: 1, radiusMm: 2500 } },
    ] as const
    for (const prop of authored) expect(overview.key(prop)).toBeUndefined()
    expect(overview.build(THREE, 'pine-tree:3')).toBeNull()
    expect(overview.build(THREE, 'oak:0')).toBeNull()
  })

  it('colors the same crown at both distances while preserving bark, unseeded and custom models', () => {
    const tone = createFantasyMedievalPack().builtinMaterialMultiplier!
    const variants = new Set<string>()
    for (const modelSeed of [1, 5, 19]) {
      const pine = { ...tree, modelSeed }
      const factors = tone(pine, 'Pine shadow')!
      expect(tone({ ...pine, category: 'broadleaf-tree' }, 'Broadleaf canopy 2')).toEqual(factors)
      expect(tone({ ...pine, modelAssetId: 'custom' }, 'Pine shadow')).toBeUndefined()
      expect(tone(pine, 'Tree bark')).toBeUndefined()
      expect(tone(pine, 'Unknown material')).toBeUndefined()
      variants.add(String(factors))
      const mesh = overview.build(THREE, overview.key(pine)!) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      const colors = mesh.geometry.getAttribute('color')
      const firstUnderside = 8 + 6
      const expected = new THREE.Color('#395748').lerp(new THREE.Color('#2e543e'), .4).multiply(new THREE.Color().fromArray(factors))
      expect(colors.getX(firstUnderside)).toBeCloseTo(expected.r)
      expect(colors.getY(firstUnderside)).toBeCloseTo(expected.g)
      expect(colors.getZ(firstUnderside)).toBeCloseTo(expected.b)
      expect(colors.getY(firstUnderside + 1)).toBeGreaterThan(colors.getY(firstUnderside))
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
    expect(tone(tree, 'Pine shadow')).toBeUndefined()
    expect(variants.size).toEqual(3)
  })

  it.each([
    ['pine-tree', 58, 0.09, 0.18],
    ['broadleaf-tree', 70, 0.43, 0.55],
  ] as const)('makes three distinct unit %s meshes within the triangle budget', (category, triangles, crownMin, crownMax) => {
    const keys = [1, 5, 19].map(modelSeed => overview.key({ ...tree, category, modelSeed })!)
    expect(new Set(keys).size).toBe(3)
    const shapes = new Set<string>()
    for (const key of keys) {
      const object = overview.build(THREE, key)
      expect(object).toBeInstanceOf(THREE.Mesh)
      const mesh = object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      try {
        expect(mesh.children).toEqual([])
        expect(mesh.position.toArray()).toEqual([0, 0, 0])
        expect(mesh.quaternion.toArray()).toEqual([0, 0, 0, 1])
        expect(mesh.scale.toArray()).toEqual([1, 1, 1])
        expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial)
        expect(mesh.material).toMatchObject({ vertexColors: true, flatShading: false, map: null })

        const { geometry } = mesh
        const box = geometry.boundingBox!
        for (const axis of ['x', 'z'] as const) {
          expect(box.min[axis]).toBeCloseTo(-0.5, 6)
          expect(box.max[axis]).toBeCloseTo(0.5, 6)
        }
        expect(box.min.y).toBe(0)
        expect(box.max.y).toBeCloseTo(1, 6)
        const positions = geometry.getAttribute('position'), colors = geometry.getAttribute('color')
        const normals = geometry.getAttribute('normal')
        expect(colors.itemSize).toBe(3)
        expect(colors.count).toBe(positions.count)
        expect(Array.from(normals.array).every(Number.isFinite)).toBe(true)
        expect(Array.from(colors.array).every(value => Number.isFinite(value) && value >= 0 && value <= 1)).toBe(true)
        const foliage = Array.from({ length: colors.count }, (_, i) => i).filter(i => colors.getY(i) > colors.getX(i))
        const bottom = Math.min(...foliage.map(i => positions.getY(i)))
        expect(bottom).toBeGreaterThan(crownMin)
        expect(bottom).toBeLessThan(crownMax)
        expect(foliage.length).toBeGreaterThan(positions.count / 2)
        expect(colors.getX(0)).toBeGreaterThan(colors.getY(0))
        expect(geometry.index!.count / 3).toBe(triangles)
        shapes.add(Array.from(positions.array).join(','))

        const a = new THREE.Vector3(), b = a.clone(), c = a.clone()
        const indices = geometry.index!.array
        for (let i = 0; i < indices.length; i += 3) {
          a.fromBufferAttribute(positions, indices[i])
          b.fromBufferAttribute(positions, indices[i + 1]).sub(a)
          c.fromBufferAttribute(positions, indices[i + 2]).sub(a)
          expect(b.cross(c).length()).toBeGreaterThan(1e-6)
        }
      } finally {
        mesh.geometry.dispose()
        mesh.material.dispose()
      }
    }
    expect(shapes.size).toBe(3)
  })

  it('gives each renderer its own disposable geometry and material for a stable key', () => {
    const key = overview.key({ ...tree, modelSeed: 19 })!
    const first = overview.build(THREE, key) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const second = overview.build(THREE, key) as typeof first
    try {
      expect(first.geometry).not.toBe(second.geometry)
      expect(first.material).not.toBe(second.material)
      expect(first.geometry.getAttribute('position').array).toEqual(second.geometry.getAttribute('position').array)
      expect(first.geometry.getAttribute('color').array).toEqual(second.geometry.getAttribute('color').array)
    } finally {
      first.geometry.dispose()
      first.material.dispose()
      second.geometry.dispose()
      second.material.dispose()
    }
  })
})
