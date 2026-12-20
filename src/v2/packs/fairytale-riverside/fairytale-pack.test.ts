import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { PropCategory, PropV2 } from '@sceneweave/core'
import { createFairytaleRiversidePack } from './index.js'

describe('fairytale riverside theme', () => {
  it('tiles stone colour and relief at the plan scale and releases the cached textures', () => {
    const theme = createFairytaleRiversidePack()
    const paving = () => theme.getTownGroundMaterial!(THREE, 'path-cobble')!
    const tile = paving()
    expect(tile.repeatMeters).toEqual([2, 2])
    expect(tile.map?.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(tile.bumpMap?.colorSpace).toBe(THREE.NoColorSpace)
    expect(tile.map?.wrapS).toBe(THREE.RepeatWrapping)
    expect(tile.map?.wrapT).toBe(THREE.RepeatWrapping)
    expect(paving()).toBe(tile)
    let disposed = 0
    for (const texture of [tile.map, tile.bumpMap]) texture!.addEventListener('dispose', () => disposed++)
    theme.disposeTextures()
    expect(disposed).toBe(2)
    expect(paving().map).not.toBe(tile.map)
    theme.disposeTextures()
  })

  it('is an independent creation theme with its own town and bridge details', () => {
    const pack = createFairytaleRiversidePack()
    expect(pack.id).toBe('fairytale-riverside')
    expect(pack.getTownFrontageStyle?.()).toMatchObject({ minRoofPitchDeg: 43, terraceRailing: 'timber-post-rail' })
    expect(pack.getBridgeStyle?.()).toMatchObject({ stoneAbutments: true, railingColor: '#996147' })
    expect(pack.getRelationStyle?.().architecture).toBe('hearth')
    pack.disposeTextures()
  })

  const streetProps: PropCategory[] = [
    'trestle-table', 'watch-table', 'bed', 'wooden-bench', 'stone-bench', 'counter-kitchen', 'stool',
    'tool-rack', 'grain-sack', 'tableware', 'barrel', 'crate', 'handcart', 'wooden-fence', 'grass-tuft', 'boulder',
    'market-stall', 'stone-well', 'notice-board', 'street-lamp', 'pine-tree', 'broadleaf-tree', 'willow-tree', 'shrub', 'flower-patch',
  ]
  it.each(streetProps)('keeps the %s model grounded and centered on its plan footprint', category => {
    const pack = createFairytaleRiversidePack()
    const prop: PropV2 = {
      id: 'prop', name: category, category, floorId: 'floor', layer: 'object', visibility: 'public',
      sizeMm: { width: 1260, height: 970, depth: 750 }, positionMm: { x: 0, y: 0 }, elevationMm: 0, rotationDeg: 0,
    }
    const model = pack.buildProp(THREE, prop, { rand: () => .5, quality: 'high' })!.object
    const bounds = new THREE.Box3().setFromObject(model)
    const center = bounds.getCenter(new THREE.Vector3())
    const size = bounds.getSize(new THREE.Vector3())
    expect(center.x).toBeCloseTo(0)
    expect(center.z).toBeCloseTo(0)
    expect(bounds.min.y).toBeCloseTo(0)
    expect(size.x).toBeCloseTo(1.26)
    expect(size.y).toBeCloseTo(.97)
    expect(size.z).toBeCloseTo(.75)
    expect(pack.buildProp(THREE, { ...prop, volumeKind: 'flat' }, { rand: () => .5, quality: 'high' })).toBeNull()
    pack.disposeTextures()
  })
})
