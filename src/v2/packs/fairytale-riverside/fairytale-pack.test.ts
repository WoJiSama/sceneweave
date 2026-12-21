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

  it('moves from peach dawn and sunlit noon to golden dusk and lantern-lit twilight', () => {
    const pack = createFairytaleRiversidePack()
    const dawn = pack.getAtmosphere('dawn', 'clear').lighting
    const noon = pack.getAtmosphere('noon', 'clear').lighting
    const dusk = pack.getAtmosphere('dusk', 'clear').lighting
    const night = pack.getAtmosphere('night', 'clear').lighting
    expect(dawn).toMatchObject({ skyHorizon: '#ffdbb8', fogColor: '#f7dec4' })
    expect(noon).toMatchObject({ fogNearM: 46, fogFarM: 185, hemiGroundColor: '#dfd4ab', hemiIntensity: 1.72 })
    expect(dusk).toMatchObject({ sunColor: '#ffaa5e', fogColor: '#f1c3a3', hemiGroundColor: '#e5a795' })
    expect(night).toMatchObject({ skyTop: '#2a3660', hemiIntensity: .92, windowEmissiveColor: '#ffc86e' })
    expect(noon.sunIntensity).toBeGreaterThan(dawn.sunIntensity)
    expect(dawn.sunIntensity).toBeGreaterThan(dusk.sunIntensity)
    expect(dusk.sunIntensity).toBeGreaterThan(night.sunIntensity)
    expect(dusk.windowEmissiveIntensity).toBeGreaterThan(noon.windowEmissiveIntensity)
    expect(night.windowEmissiveIntensity).toBeGreaterThan(dusk.windowEmissiveIntensity)
    expect(night.pointLightMultiplier).toBeGreaterThan(dusk.pointLightMultiplier)
  })

  it('softens direct light in fog while keeping the warm dusk haze and fill', () => {
    const pack = createFairytaleRiversidePack()
    const clear = pack.getAtmosphere('dusk', 'clear')
    const fog = pack.getAtmosphere('dusk', 'fog')
    expect(fog.lighting).toMatchObject({ fogColor: '#f1c3a3', hemiGroundColor: '#e5a795' })
    expect(fog.weather.fogDensityMultiplier).toBeGreaterThan(clear.weather.fogDensityMultiplier)
    expect(fog.weather.sunMultiplier).toBeLessThan(clear.weather.sunMultiplier)
    expect(fog.lighting.windowEmissiveIntensity).toBe(clear.lighting.windowEmissiveIntensity)
  })

  it('uses lightly weathered plaster and roofs with a turquoise brook palette', () => {
    expect(createFairytaleRiversidePack()).toMatchObject({
      renderRecipe: {
        surface: {
          wall: { relief: .30, staining: .10, moss: .08, importedWeight: 0 },
          roof: { relief: .48, staining: .11, moss: .06, importedWeight: 0 },
        },
        grade: { coolAmbient: '#bdd4ff', warmSun: '#fff3ce', ambientOcclusion: .30 },
      },
      fluidStyle: { shallow: '#7cc6c6', deep: '#4189ad', foam: '#ecfaf2' },
    })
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
