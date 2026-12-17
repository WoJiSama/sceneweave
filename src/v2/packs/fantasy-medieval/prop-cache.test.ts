import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { PropV2 } from '@sceneweave/core'
import { buildFantasyProp } from './props.js'

const prop: PropV2 = {
  id: 'brazier', category: 'brazier', name: 'Brazier', floorId: 'ground',
  positionMm: { x: 0, y: 0 }, elevationMm: 0, rotationDeg: 0,
  sizeMm: { width: 850, height: 1130, depth: 690 }, layer: 'object', visibility: 'public',
}

describe('brazier frame cache', () => {
  it('keeps quality variants and independent animation state when returning to a cached frame', () => {
    const resourceScope = {}
    const build = (quality: 'high' | 'balanced', seed: number) => {
      let state = seed
      const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296)
      const built = buildFantasyProp(THREE, prop, { quality, rand, resourceScope })!
      const parts: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = []
      built.object.traverse(node => {
        if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) parts.push(node)
      })
      return { ...built, parts }
    }
    const high = build('high', 7), balanced = build('balanced', 8), cached = build('high', 9)
    const rigid = (built: typeof high) => built.parts.filter(part => part.userData.staticPart)
    for (const [index, part] of rigid(high).entries()) {
      expect(part.geometry).toBe(rigid(cached)[index].geometry)
      expect(part.material).toBe(rigid(cached)[index].material)
      expect(part.geometry).not.toBe(rigid(balanced)[index].geometry)
    }
    const moving = (built: typeof high) => built.parts.filter(part => part.material.emissive.getHex() !== 0)
    const snapshot = (built: typeof high) => moving(built).map(part =>
      [part.material.opacity, part.material.emissiveIntensity, ...part.scale.toArray()])
    const before = snapshot(high)
    const otherMaterials = new Set(moving(high).map(part => part.material))
    expect(moving(cached).every(part => !otherMaterials.has(part.material))).toBe(true)
    const initial = snapshot(cached)
    for (const animate of cached.animators!) animate(1.4, 1 / 60)
    expect(snapshot(cached)).not.toEqual(initial)
    expect(snapshot(high)).toEqual(before)
    const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>()
    for (const built of [high, balanced, cached]) for (const part of built.parts) {
      geometries.add(part.geometry)
      materials.add(part.material)
    }
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
  })
})
