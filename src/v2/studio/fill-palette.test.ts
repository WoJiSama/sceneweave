import { describe, expect, it } from 'vitest'
import { propSchema, type PropV2 } from '@sceneweave/core'
import { catalogFillItem, FILL_PRESETS, propFillItem } from './fill-palette.js'
import { catalogProp } from './furniture.js'
import { PROP_CATALOG } from './prop-catalog.js'

const placement = { id: 'filled', floorId: 'ground', positionMm: { x: 1000, y: 2000 }, elevationMm: 0,
  visibility: 'public', rotationDeg: 0 } as const

describe('fill palette', () => {
  it('uses valid catalog categories and weights for each of the nine preset layouts', () => {
    expect(FILL_PRESETS).toHaveLength(9)
    expect(new Set(FILL_PRESETS.map(preset => preset.id)).size).toBe(FILL_PRESETS.length)
    expect(FILL_PRESETS[0]).toMatchObject({ id: 'grove', label: '林下混生', pattern: 'natural' })
    for (const id of ['meadow', 'avenue', 'warehouse']) expect(FILL_PRESETS.some(preset => preset.id === id)).toBe(true)
    expect(new Set(FILL_PRESETS.map(preset => preset.pattern))).toEqual(new Set(['natural', 'clusters', 'grid', 'road']))
    for (const preset of FILL_PRESETS) {
      expect(Number.isSafeInteger(preset.count) && preset.count > 0).toBe(true)
      expect(Number.isSafeInteger(preset.spacingMm) && preset.spacingMm > 0).toBe(true)
      expect(preset.minScale).toBeGreaterThan(0)
      expect(preset.maxScale).toBeGreaterThanOrEqual(preset.minScale)
      expect(new Set(preset.items.map(item => item.category)).size).toBe(preset.items.length)
      for (const { category, weight } of preset.items) {
        expect(Number.isFinite(weight) && weight > 0).toBe(true)
        expect(catalogFillItem(category, weight)).toMatchObject({ category, weight })
      }
    }
  })

  it('makes every placeable catalog entry into a valid prop with the same defaults', () => {
    for (const item of PROP_CATALOG) {
      const expected = catalogProp(item)
      const fill = catalogFillItem(item.category)
      expect(fill).toMatchObject({ category: expected.category, name: expected.name, layer: expected.layer,
        sizeMm: expected.sizeMm, rotationDeg: expected.rotationDeg })
      expect(fill.glow).toEqual(expected.glow)
      expect(fill.sizeMm).not.toBe(expected.sizeMm)
      if (expected.glow) expect(fill.glow).not.toBe(expected.glow)
      expect(propSchema.safeParse({ ...placement, ...fill }).success).toBe(true)
    }
  })
})

const placedProp: PropV2 = {
  id: 'private prop', floorId: 'upper', layerId: 'hidden', roomId: 'secret', name: '彩绘格栅', category: 'generic',
  positionMm: { x: -10400, y: 22500 }, elevationMm: 1600, scale: 1.7, rotationDeg: 125, visibility: 'gm',
  sizeMm: { width: 800, depth: 760, height: 0 }, layer: 'object', volumeKind: 'flat', modelSeed: 0,
  modelAssetId: 'grille-glb', textureAssetId: 'grille-top', sideTextureAssetId: 'grille-side',
  tint: '#48566a', glow: { color: '#f6ba84', radiusMm: 2000, intensity: 0.76, flicker: 0.03 }, isDecoration: false,
  fluidContact: 'metal', sightlineSegmentsMm: [[{ x: -300, y: 0 }, { x: 270, y: 35 }]],
  extras: { privateData: 'do not carry into a new room' },
}

describe('existing prop prototype', () => {
  it('keeps appearance, transforms and independent local sight lines, with the target owning placement', () => {
    const item = propFillItem(placedProp, 2)!
    expect(item).toEqual({
      category: 'generic', name: '彩绘格栅', sizeMm: { width: 800, depth: 760, height: 0 },
      layer: 'object', volumeKind: 'flat', scale: 1.7, rotationDeg: 125, modelSeed: 0,
      modelAssetId: 'grille-glb', textureAssetId: 'grille-top', sideTextureAssetId: 'grille-side', tint: '#48566a',
      glow: placedProp.glow, isDecoration: false, fluidContact: 'metal', sightlineSegmentsMm: placedProp.sightlineSegmentsMm, weight: 2,
    })
    expect(item.sizeMm).not.toBe(placedProp.sizeMm)
    expect(item.glow).not.toBe(placedProp.glow)
    expect(item.sightlineSegmentsMm![0]).not.toBe(placedProp.sightlineSegmentsMm![0])
    expect(item.sightlineSegmentsMm![0][0]).not.toBe(placedProp.sightlineSegmentsMm![0][0])
    expect(propSchema.safeParse({ ...placement, ...item }).success).toBe(true)
  })

  it('preserves cleared optional settings and excludes map tokens', () => {
    const dark = propFillItem({ ...placedProp, tint: null, glow: null, sightlineSegmentsMm: [] })
    expect(dark).toMatchObject({ tint: null, glow: null, sightlineSegmentsMm: [] })
    expect(dark).not.toHaveProperty('weight')
    expect(propFillItem({ ...placedProp, token: { footprint: { mode: 'cells', columns: 1, rows: 1 } } })).toBeUndefined()
  })
})
