import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type PropV2 } from '@sceneweave/core'
import { createCthulhuInvestigationPack } from '@sceneweave/pack-cthulhu-investigation'
import { createCyberpunkIndustrialPack } from '@sceneweave/pack-cyberpunk-industrial'
import { createModernUrbanPack } from '@sceneweave/pack-modern-urban'
import { createOceanArchipelagoPack } from '@sceneweave/pack-ocean-archipelago'
import { buildPropNode } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'

const pine: PropV2 = {
  id: 'pine-1', floorId: 'ground', category: 'pine-tree', name: 'Pine', layer: 'canopy', visibility: 'public',
  positionMm: { x: 1500, y: 2000 }, elevationMm: 0, rotationDeg: 0, sizeMm: { width: 2300, depth: 2200, height: 5200 },
  modelSeed: 0, volumeKind: 'tree',
}

function parts(object: THREE.Object3D) {
  const meshes: THREE.Mesh[] = []
  object.traverse(node => { if (node instanceof THREE.Mesh) meshes.push(node) })
  return meshes
}

describe.each([createCthulhuInvestigationPack, createCyberpunkIndustrialPack, createModernUrbanPack, createOceanArchipelagoPack])(
  'static model templates %s', makePack => {
    it.each(['pine-tree', 'broadleaf-tree'] as const)('shares the %s only within a mount and keeps entity transforms independent', category => {
      const pack = makePack()
      const view = filterWorldForAudience({ ...createBlankWorld(), packId: pack.id }, 'gm')
      const same = new ResourceTracker(), separate = new ResourceTracker()
      const make = (patch: Partial<PropV2>, tracker = same) => buildPropNode({ ...pine, category, ...patch }, view, pack, tracker, 'high')
      const build = vi.spyOn(pack, 'buildProp')
      try {
        const a = make({})
        const b = make({ id: 'other', rotationDeg: 45, scale: .8, positionMm: { x: 5000, y: 4300 } })
        expect(build).toHaveBeenCalledTimes(1)
        expect(b.userData.entity.id).toBe('other')
        expect(b.position.x).toBe(5)
        expect(b.scale.y).toBe(.8)
        expect(a.rotation.y).not.toBe(b.rotation.y)
        const source = parts(a)
        const copies = parts(b)
        expect(source.length).toBeGreaterThan(0)
        expect(source.length).toEqual(copies.length)
        source.forEach((part, i) => {
          expect(part).not.toBe(copies[i])
          expect(part.geometry).toBe(copies[i].geometry)
          expect(part.material).toBe(copies[i].material)
        })
        const other = make({ id: 'elsewhere' }, separate)
        expect(parts(other)[0].geometry).not.toBe(source[0].geometry)
        make({ id: 'tree-2', modelSeed: 5 })
        make({ id: 'tree-3', modelSeed: undefined })
        make({ id: 'tree-4', modelSeed: undefined })
        make({ id: 'tree-5', sizeMm: { ...pine.sizeMm, height: 4000 } })
        make({ id: 'tree-6', glow: { color: '#ef9', intensity: 2, radiusMm: 1300 } })
        expect(build).toHaveBeenCalledTimes(7)
        const released = vi.fn()
        source[0].geometry.addEventListener('dispose', released)
        separate.disposeAll()
        expect(released).not.toHaveBeenCalled()
        same.disposeAll()
        expect(released).toHaveBeenCalledTimes(1)
      } finally {
        same.disposeAll()
        separate.disposeAll()
        pack.disposeTextures()
        build.mockRestore()
      }
    })
  },
)
