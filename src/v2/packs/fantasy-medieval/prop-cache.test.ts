import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { PropV2 } from '@sceneweave/core'
import { buildFantasyProp } from './props.js'

const prop: PropV2 = {
  id: 'brazier', category: 'brazier', name: 'Brazier', floorId: 'ground',
  positionMm: { x: 0, y: 0 }, elevationMm: 0, rotationDeg: 0,
  sizeMm: { width: 850, height: 1130, depth: 690 }, layer: 'object', visibility: 'public',
}

describe.each(['brazier', 'lantern'] as const)('%s frame cache', category => {
  it('keeps quality variants and independent animation state when returning to a cached frame', () => {
    const resourceScope = {}
    const build = (quality: 'high' | 'balanced', seed: number, scope = resourceScope) => {
      let state = seed
      const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296)
      const built = buildFantasyProp(THREE, { ...prop, category }, { quality, rand, resourceScope: scope })!
      const parts: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = []
      built.object.traverse(node => {
        if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) parts.push(node)
      })
      return { ...built, parts }
    }
    const high = build('high', 7), balanced = build('balanced', 8), cached = build('high', 9)
    const rigid = (built: typeof high) => built.parts.filter(part => part.userData.staticPart)
    expect(rigid(high).length).toBeGreaterThan(0)
    for (const [index, part] of rigid(high).entries()) {
      expect(part.geometry).toBe(rigid(cached)[index].geometry)
      expect(part.material).toBe(rigid(cached)[index].material)
      expect(part.geometry).not.toBe(rigid(balanced)[index].geometry)
    }
    const otherView = build('high', 7, {})
    const panes = (built: typeof high) => built.parts.find(part => part.material.transparent && !part.renderOrder)
    const moving = (built: typeof high) => built.parts.filter(part => part.material.emissive.getHex() !== 0
      && (!part.material.transparent || part.renderOrder > 0))
    const fire = (built: typeof high) => moving(built).filter(part => part.material.transparent)
    for (const [index, part] of fire(cached).entries()) {
      expect(part.geometry).toBe(fire(high)[index].geometry)
      expect(part.geometry).not.toBe(fire(otherView)[index].geometry)
      expect(part).not.toBe(fire(high)[index])
    }
    expect(fire(cached)[0].geometry).toBe(fire(cached)[1].geometry)
    const snapshot = (built: typeof high) => moving(built).map(part =>
      [part.material.opacity, part.material.emissiveIntensity, ...part.scale.toArray()])
    const before = snapshot(high)
    const otherMaterials = new Set(moving(high).map(part => part.material))
    expect(moving(cached).every(part => !otherMaterials.has(part.material))).toBe(true)
    const initial = snapshot(cached)
    for (const animate of cached.animators!) animate(1.4, 1 / 60)
    expect(snapshot(cached)).not.toEqual(initial)
    expect(snapshot(high)).toEqual(before)
    if (category === 'lantern') {
      const glow = { color: '#fadbaa', intensity: 0.37, radiusMm: 3200, flicker: 0.06 }
      const lit = buildFantasyProp(THREE, { ...prop, category, glow }, { quality: 'high', rand: () => 0.5, resourceScope })!
      expect(lit.lights).toEqual([{ ...cached.lights![0], color: glow.color, intensity: 0.37, distance: 3.2, flicker: 0.06 }])
      expect(lit.lights![0].y).toBeCloseTo(high.lights![0].y, 6)
      expect(moving(cached)).toHaveLength(2)
      expect(panes(cached)!.material).toBe(panes(high)!.material)
      expect(panes(cached)!.material).not.toBe(panes(otherView)!.material)
      expect(panes(cached)!.geometry).toBe(panes(high)!.geometry)
    }
    const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>()
    for (const built of [high, balanced, cached, otherView]) for (const part of built.parts) {
      geometries.add(part.geometry)
      materials.add(part.material)
    }
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
  })
})
