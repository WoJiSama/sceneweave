import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import type { PropV2 } from '@sceneweave/core'
import { allowsExternalPackModel, createFantasyMedievalPack } from './index.js'
import {
  createQuaterniusSurfaces, getQuaterniusSurfaceConfig, isQuaterniusSurfaceKey,
  QUATERNIUS_SURFACE_KEYS, QUATERNIUS_SURFACES,
} from './quaternius-surfaces.js'

const sampleProp: PropV2 = {
  id: 'sample',
  category: 'candle-cluster',
  name: 'Candle Cluster',
  floorId: 'floor',
  positionMm: { x: 0, y: 0 },
  elevationMm: 0,
  rotationDeg: 0,
  sizeMm: { width: 420, depth: 420, height: 680 },
  layer: 'object',
  visibility: 'public',
}

describe('fantasy-medieval external model activation', () => {
  it('enables candle-cluster while keeping flame/ember procedural recipes guarded', () => {
    const pack = createFantasyMedievalPack()
    expect(allowsExternalPackModel('candle-cluster')).toBe(true)
    expect(pack.canUseCachedModel?.(sampleProp)).toBe(true)
    expect(pack.canUseCachedModel?.({ ...sampleProp, category: 'crate' })).toBe(true)

    for (const guarded of ['campfire', 'lantern', 'brazier', 'stove-masonry', 'forge', 'street-lamp'] as const) {
      expect(allowsExternalPackModel(guarded)).toBe(false)
      expect(pack.canUseCachedModel?.({ ...sampleProp, category: guarded })).toBe(false)
    }
  })

  it('covers every model category listed in the fantasy-medieval asset manifest', () => {
    const manifestPath = resolve(process.cwd(), 'public/assets/packs/fantasy-medieval/manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { models: { category: string }[] }
    for (const model of manifest.models) {
      expect(allowsExternalPackModel(model.category), model.category).toBe(true)
    }
  })
})

describe('quaternius PBR surface catalog', () => {
  it('keeps the first configured loader and owns each surface once across shared material slots', () => {
    const store = createQuaterniusSurfaces()
    const files: string[] = [], disposed: string[] = []
    store.setSurfaceTextureLoader((three, file) => {
      files.push(file)
      const texture = new three.Texture()
      texture.addEventListener('dispose', () => disposed.push(file))
      return texture
    })
    store.setSurfaceTextureLoader(() => { throw new Error('loader was replaced') })
    try {
      const brick = store.get(THREE, 'brick')
      const red = store.get(THREE, 'red-brick')
      expect(brick.map).not.toBe(red.map)
      expect(brick.normalMap).toBe(red.normalMap)
      expect(brick.roughnessMap).toBe(red.roughnessMap)
      expect(brick.map?.colorSpace).toBe(THREE.SRGBColorSpace)
      expect(brick.normalMap?.colorSpace).toBe(THREE.NoColorSpace)
      expect(files).toHaveLength(4)
    } finally { store.disposeAll() }
    store.disposeAll()
    expect(disposed).toEqual(files)
  })

  it('exports all 11 PBR surfaces including red-brick with valid texture filenames', () => {
    expect(QUATERNIUS_SURFACE_KEYS).toEqual([
      'plaster', 'brick', 'red-brick', 'uneven-stone', 'cobble',
      'round-tiles', 'round-tiles-neutral', 'wood-light', 'wood-dark',
      'grass', 'gravel',
    ])
    expect(Object.keys(QUATERNIUS_SURFACES)).toEqual([...QUATERNIUS_SURFACE_KEYS])
    expect(isQuaterniusSurfaceKey('red-brick')).toBe(true)
    expect(isQuaterniusSurfaceKey('unknown-surface')).toBe(false)

    const redBrick = getQuaterniusSurfaceConfig('red-brick')
    expect(redBrick).toMatchObject({
      key: 'red-brick',
      color: 'red-brick-color.webp',
      normal: 'brick-normal.webp',
      roughness: 'brick-roughness.webp',
    })

    const store = createQuaterniusSurfaces()
    expect(store.listKeys()).toEqual(QUATERNIUS_SURFACE_KEYS)
    expect(store.getConfig('red-brick')).toBe(redBrick)

    for (const key of QUATERNIUS_SURFACE_KEYS) {
      const cfg = getQuaterniusSurfaceConfig(key)
      expect(cfg.key).toBe(key)
      expect(cfg.color.endsWith('.webp')).toBe(true)
      expect(cfg.normal.endsWith('.webp')).toBe(true)
      expect(cfg.roughness.endsWith('.webp')).toBe(true)
      expect(cfg.repeatMeters[0]).toBeGreaterThan(0)
      expect(cfg.repeatMeters[1]).toBeGreaterThan(0)
      expect(cfg.normalScale[0]).toBeGreaterThan(0)
      expect(cfg.normalScale[1]).toBeGreaterThan(0)
    }
  })

  it('matches every texture key present in the fantasy-medieval manifest', () => {
    const manifestPath = resolve(process.cwd(), 'public/assets/packs/fantasy-medieval/manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      textures: Record<string, { color: string; normal?: string; roughness?: string }>
    }
    const manifestKeys = Object.keys(manifest.textures)
    expect(manifestKeys).toHaveLength(11)
    for (const key of manifestKeys) {
      expect(isQuaterniusSurfaceKey(key), key).toBe(true)
      const cfg = getQuaterniusSurfaceConfig(key as (typeof QUATERNIUS_SURFACE_KEYS)[number])
      const entry = manifest.textures[key]
      expect(entry.color.endsWith(`/${cfg.color}`)).toBe(true)
      if (entry.normal) expect(entry.normal.endsWith(`/${cfg.normal}`)).toBe(true)
      if (entry.roughness) expect(entry.roughness.endsWith(`/${cfg.roughness}`)).toBe(true)
    }
  })
})
