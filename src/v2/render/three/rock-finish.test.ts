import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience } from '@sceneweave/core'
import { mineralPalette, registerRockFinish, resolveRockAppearance, rockFinish, rockPaint } from './rock-finish.js'
import { collectRockCustomTextures } from './rock-pbr.js'
import { ResourceTracker } from './resource-tracker.js'
import { attachRockSurface } from './rock-surface.js'

describe('geological finish resolution', () => {
  it.each([
    ['canyon-city', 0x9c735c, 'sandstone'], ['cliff-fortress', 0x5e636e, 'basalt'], ['pale neutral', 0xcac6cf, 'granite'],
  ] as const)('classifies the decoded %s swatch in sRGB', (_, rgb, expected) => {
    const palette = new THREE.Color(rgb)
    const original = palette.clone()
    expect(mineralPalette(palette)).toBe(expected)
    expect(resolveRockAppearance({ palette, paint: 'colour', planner: 'sandstone' })).toMatchObject({
      lithology: expected, strength: .74, library: true,
    })
    expect(palette).toEqual(original)
  })

  it('keeps ambiguous pigments geological and ignores filenames, preserving authored channels', () => {
    const palette = new THREE.Color('#457830')
    expect(mineralPalette(palette)).toBeUndefined()
    expect(resolveRockAppearance({ ...rockPaint({ source: 'embedded', assetId: 'sandstone' }), palette, planner: 'granite' })
      .lithology).toBe('granite')
    expect(resolveRockAppearance({ paint: 'colour', semantics: 'basalt', planner: 'sandstone', palette: new THREE.Color('#bd734d') })
      .lithology).toBe('basalt')
    const pbr = resolveRockAppearance({ ...rockPaint({ source: 'pack', packId: 'p', surfaceKey: 'basalt' }),
      palette: new THREE.Color('#5e636e'), planner: 'granite' })
    expect(pbr).toMatchObject({ paint: 'pbr', library: false, lithology: 'granite' })
    expect(pbr.strength).toBeLessThan(.3)
    expect(resolveRockAppearance({ planner: 'granite', islandSeed: 7 }).lithology).toBe('granite')
    expect(resolveRockAppearance({ islandSeed: 7 }).lithology).toBe('basalt')
    expect(resolveRockAppearance({ islandSeed: 24 }).lithology).toBe('granite')
  })

  it('defers demand until the embedded image is decoded, retaining the live material and shader', () => {
    const view = filterWorldForAudience(createBlankWorld(), 'player')
    const tracker = new ResourceTracker()
    const material = new THREE.MeshStandardMaterial({ map: new THREE.Texture() })
    const finish = registerRockFinish({ material, repeat: [2, 2] }, { paint: 'colour', planner: 'sandstone' })
    try {
      attachRockSurface(material,view,tracker,'high',[2,2])
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      const key = material.customProgramCacheKey(), version = material.version
      expect(finish.pending).toBe(true)
      expect(collectRockCustomTextures(tracker)).toHaveLength(0)
      vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({
        drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray([94,99,110,255]) }),
      }) }) })
      material.map!.image = { width: 1, height: 1 }
      finish.refresh()
      expect(rockFinish(material)).toBe(finish)
      expect(finish.lithology).toBe('basalt')
      expect(shader.uniforms.swRockProfile.value.x).toBe(1)
      expect(collectRockCustomTextures(tracker)).toHaveLength(3)
      expect(material.customProgramCacheKey()).toBe(key)
      expect(material.version).toBe(version)
    } finally { vi.unstubAllGlobals(); tracker.disposeAll() }
  })
})
