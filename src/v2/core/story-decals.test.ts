import { describe, expect, it } from 'vitest'
import type { DecalKind, NoteV2, PathV2, TerrainAreaV2 } from './world.js'
import {
  DECAL_KIND_LABELS,
  MAP_LETTERING_STYLES,
  NOTE_PIN_TONES,
  STORY_DECAL_PRESETS,
  extractNearestHostCurveMm,
  formatCircledPinNumber,
  getStoryDecalPreset,
  nextEncounterPinNumber,
} from './story-decals.js'

const ALL_DECAL_KINDS: DecalKind[] = [
  'bloodstain',
  'scorch',
  'floor-crack',
  'arcane-circle',
  'woven-rug',
  'footprints',
  'wagon-ruts',
  'rubble',
  'oil-puddle',
  'chalk-sigil',
]

describe('story-decals catalog', () => {
  it('covers all 10 DecalKind presets with realistic Chinese metadata', () => {
    expect(STORY_DECAL_PRESETS).toHaveLength(10)
    const kinds = STORY_DECAL_PRESETS.map(p => p.kind)
    expect(new Set(kinds)).toEqual(new Set(ALL_DECAL_KINDS))

    for (const kind of ALL_DECAL_KINDS) {
      const preset = getStoryDecalPreset(kind)
      expect(preset.kind).toBe(kind)
      expect(DECAL_KIND_LABELS[kind]).toBe(preset.label)
      expect(preset.defaultWidthMm).toBeGreaterThan(0)
      expect(preset.defaultDepthMm).toBeGreaterThan(0)
      expect(preset.defaultOpacity).toBeGreaterThanOrEqual(0.15)
      expect(preset.defaultOpacity).toBeLessThanOrEqual(1)
      expect(preset.description.length).toBeGreaterThan(0)
    }

    expect(getStoryDecalPreset('bloodstain')).toMatchObject({
      label: '血迹飞溅',
      category: 'combat',
      defaultWidthMm: 1300,
      defaultDepthMm: 1100,
      defaultOpacity: 0.85,
      defaultTint: '#7c191f',
    })
    expect(getStoryDecalPreset('wagon-ruts')).toMatchObject({
      label: '车辙轮痕',
      category: 'trail',
      defaultWidthMm: 3400,
      defaultDepthMm: 1600,
      defaultOpacity: 0.74,
      defaultTint: '#5a4836',
    })
    expect(getStoryDecalPreset('chalk-sigil')).toMatchObject({
      label: '粉笔暗记',
      category: 'arcane',
      defaultWidthMm: 1000,
      defaultDepthMm: 1000,
      defaultOpacity: 0.86,
      defaultTint: '#f0ead8',
    })
  })

  it('defines note pin tones and map lettering styles', () => {
    expect(NOTE_PIN_TONES.map(t => t.tone)).toEqual(['crimson', 'amber', 'cobalt', 'emerald', 'slate'])
    for (const tone of NOTE_PIN_TONES) {
      expect(tone.label).toBeTruthy()
      expect(tone.fill).toMatch(/^#[0-9a-f]{6}$/i)
      expect(tone.border).toMatch(/^#[0-9a-f]{6}$/i)
      expect(tone.text).toMatch(/^#[0-9a-f]{6}$/i)
    }

    expect(MAP_LETTERING_STYLES.map(s => s.style)).toEqual(['region', 'river', 'road', 'landmark', 'banner'])
    for (const style of MAP_LETTERING_STYLES) {
      expect(style.label).toBeTruthy()
      expect(style.description).toBeTruthy()
    }
  })
})

describe('encounter pin helpers', () => {
  it('formats circled numbers for 1..20 and decimals for 21..99', () => {
    expect(formatCircledPinNumber(1)).toBe('①')
    expect(formatCircledPinNumber(10)).toBe('⑩')
    expect(formatCircledPinNumber(20)).toBe('⑳')
    expect(formatCircledPinNumber(21)).toBe('21')
    expect(formatCircledPinNumber(99)).toBe('99')
    expect(formatCircledPinNumber(12.4)).toBe('⑫')
  })

  it('computes nextEncounterPinNumber per floor and caps at 99', () => {
    const mkNote = (id: string, floorId: string, pinNumber?: number): NoteV2 => ({
      id,
      floorId,
      positionMm: { x: 0, y: 0 },
      text: id,
      kind: 'note',
      visibility: 'gm',
      pinNumber,
    })

    expect(nextEncounterPinNumber({ notes: [] }, 'f1')).toBe(1)
    expect(nextEncounterPinNumber({
      notes: [mkNote('n1', 'f1'), mkNote('n2', 'f2', 7)],
    }, 'f1')).toBe(1)
    expect(nextEncounterPinNumber({
      notes: [mkNote('n1', 'f1', 1), mkNote('n2', 'f1', 4), mkNote('n3', 'f2', 12)],
    }, 'f1')).toBe(5)
    expect(nextEncounterPinNumber({
      notes: [mkNote('n1', 'f1', 99)],
    }, 'f1')).toBe(99)
  })
})

describe('extractNearestHostCurveMm', () => {
  const mkPath = (id: string, centerlineMm: { x: number; y: number }[]): PathV2 => ({
    id,
    floorId: 'f1',
    kind: 'road',
    centerlineMm,
    widthMm: 2400,
    elevationMm: 0,
    material: 'path-cobble',
    visibility: 'public',
  })

  const mkRiver = (id: string, centerlineMm: { x: number; y: number }[]): TerrainAreaV2 => ({
    id,
    floorId: 'f1',
    kind: 'water',
    polygonMm: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 3000 }, { x: 0, y: 3000 }],
    elevationMm: -400,
    priority: 1,
    material: 'water-stream',
    visibility: 'public',
    fluid: {
      liquid: 'water',
      mode: 'river',
      bank: 'auto',
      centerlineMm,
    },
  })

  it('extracts and orients a nearby road centerline left-to-right', () => {
    const view = {
      paths: [mkPath('road-1', [{ x: 12000, y: 2000 }, { x: 6000, y: 2200 }, { x: 0, y: 2000 }])],
      terrainAreas: [],
    }
    const result = extractNearestHostCurveMm(view, { x: 6000, y: 3000 })
    expect(result).not.toBeNull()
    expect(result!.labelStyle).toBe('road')
    expect(result!.curvePointsMm.length).toBeGreaterThanOrEqual(2)
    expect(result!.curvePointsMm[0].x).toBeLessThanOrEqual(result!.curvePointsMm.at(-1)!.x)
    for (const pt of result!.curvePointsMm) {
      expect(Number.isInteger(pt.x)).toBe(true)
      expect(Number.isInteger(pt.y)).toBe(true)
    }
    // Should span ~7000mm around the projected center.
    const span = result!.curvePointsMm.at(-1)!.x - result!.curvePointsMm[0].x
    expect(span).toBeGreaterThan(6800)
    expect(span).toBeLessThanOrEqual(7100)
  })

  it('prefers the nearest river centerline and returns null beyond maxDistMm', () => {
    const view = {
      paths: [mkPath('road-1', [{ x: 0, y: 0 }, { x: 8000, y: 0 }])],
      terrainAreas: [mkRiver('river-1', [{ x: 0, y: 4000 }, { x: 5000, y: 4200 }, { x: 10000, y: 4000 }])],
    }
    const nearRiver = extractNearestHostCurveMm(view, { x: 5000, y: 3500 })
    expect(nearRiver?.labelStyle).toBe('river')
    expect(nearRiver?.curvePointsMm[0].x).toBeLessThan(nearRiver!.curvePointsMm.at(-1)!.x)

    const tooFar = extractNearestHostCurveMm(view, { x: 5000, y: 12000 }, 4500)
    expect(tooFar).toBeNull()
  })

  it('ignores non-water terrain and short centerlines', () => {
    const view = {
      paths: [mkPath('short', [{ x: 100, y: 100 }])],
      terrainAreas: [{
        ...mkRiver('ground-1', [{ x: 0, y: 0 }, { x: 5000, y: 0 }]),
        kind: 'ground' as const,
      }],
    }
    expect(extractNearestHostCurveMm(view, { x: 100, y: 100 })).toBeNull()
  })
})
