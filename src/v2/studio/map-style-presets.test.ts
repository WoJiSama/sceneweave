import { describe, expect, it } from 'vitest'
import { createBlankMapProject, getMapStylePreset, MAP_STYLE_PRESETS, resolveMapStylePresetId, WorldStore } from '@sceneweave/core'
import { CREATION_THEME_LABELS, creationThemeChoices, DEFAULT_CREATION_THEME, isCreationThemeId, isKnownStudioPackId, STUDIO_PACK_LABELS } from './pack-registry.js'
import { isOrthoPlanQuality, planQualities, type PlanQuality } from './viewport-preferences.js'

describe('2D plan quality tiers', () => {
  it('exposes the 4 M1 plan quality tiers with stable keys and clear labels', () => {
    expect(planQualities).toEqual({
      vector: '2D 精绘',
      sketch: '简明草图',
      'ortho-balanced': '3D 流畅俯视',
      'ortho-high': '3D 实景俯视',
    })
  })

  it('distinguishes pure-2D qualities from 3D orthographic qualities', () => {
    const pure2D: (PlanQuality | undefined)[] = [undefined, 'vector', 'sketch']
    for (const quality of pure2D) {
      expect(isOrthoPlanQuality(quality)).toBe(false)
    }
    const ortho3D: PlanQuality[] = ['ortho-balanced', 'ortho-high']
    for (const quality of ortho3D) {
      expect(isOrthoPlanQuality(quality)).toBe(true)
    }
  })
})

describe('Studio creation themes and legacy pack compatibility', () => {
  it('focuses default creation themes on fantasy packs while keeping modern-urban readable', () => {
    expect(DEFAULT_CREATION_THEME).toBe('fantasy-medieval')
    expect(Object.keys(CREATION_THEME_LABELS)).toEqual(['fantasy-medieval', 'fairytale-riverside'])
    expect(CREATION_THEME_LABELS).not.toHaveProperty('modern-urban')
    expect(isCreationThemeId('fantasy-medieval')).toBe(true)
    expect(isCreationThemeId('fairytale-riverside')).toBe(true)
    expect(isCreationThemeId('modern-urban')).toBe(false)

    expect(STUDIO_PACK_LABELS['modern-urban']).toBe('现代')
    expect(isKnownStudioPackId('modern-urban')).toBe(true)
    expect(creationThemeChoices('modern-urban')).toEqual({
      'fantasy-medieval': '中世纪',
      'fairytale-riverside': '童话',
      'modern-urban': '现代',
    })
    expect(creationThemeChoices('fantasy-medieval')).toEqual(CREATION_THEME_LABELS)
  })
})

describe('Equal-tier 3-style 2D map presets', () => {
  it('maps all three flagship presets round-trip without overlap or ambiguity', () => {
    expect(MAP_STYLE_PRESETS.map(preset => preset.id)).toEqual([
      'pen-parchment',
      'medieval-illustrated',
      'cartoon-storybook',
    ])
    expect(MAP_STYLE_PRESETS.map(preset => preset.label)).toEqual([
      '钢笔羊皮纸',
      '中世纪绘本',
      '童话卡通',
    ])

    for (const preset of MAP_STYLE_PRESETS) {
      expect(getMapStylePreset(preset.id)).toEqual(preset)
      expect(isCreationThemeId(preset.packId)).toBe(true)
      expect(preset.swatches).toHaveLength(3)
      expect(resolveMapStylePresetId(preset.packId, preset.artStyle2D)).toBe(preset.id)

      const blank = createBlankMapProject({ theme: 'indoor', packId: preset.packId, artStyle2D: preset.artStyle2D })
      expect(blank.packId).toBe(preset.packId)
      expect(blank.environment.artStyle2D).toBe(preset.artStyle2D)
      expect(resolveMapStylePresetId(blank.packId, blank.environment.artStyle2D)).toBe(preset.id)
    }

    expect(resolveMapStylePresetId('fantasy-medieval', 'lineArt')).toBeUndefined()
    expect(resolveMapStylePresetId('modern-urban', 'original')).toBeUndefined()
    expect(resolveMapStylePresetId('fantasy-medieval', 'tea')).toBe('pen-parchment')
  })

  it('switches pack and artStyle2D atomically in one undo step via previewCommand + replaceDocument', () => {
    const pen = getMapStylePreset('pen-parchment')
    const cartoon = getMapStylePreset('cartoon-storybook')
    const initial = createBlankMapProject({ theme: 'outdoor', packId: pen.packId, artStyle2D: pen.artStyle2D })
    const store = new WorldStore(initial)

    const preview = store.previewCommand(draft =>
      draft.switchPack(cartoon.packId, { syncProps: true, syncBuildings: true, syncSurfaces: true })
      && draft.setEnvironment({ artStyle2D: cartoon.artStyle2D }),
    )
    expect('doc' in preview).toBe(true)
    if (!('doc' in preview)) return
    expect(store.replaceDocument(preview.doc)).toBe(true)

    expect(store.getSnapshot().packId).toBe('fairytale-riverside')
    expect(store.getSnapshot().environment.artStyle2D).toBe('original')
    expect(resolveMapStylePresetId(store.getSnapshot().packId, store.getSnapshot().environment.artStyle2D)).toBe('cartoon-storybook')

    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().packId).toBe('fantasy-medieval')
    expect(store.getSnapshot().environment.artStyle2D).toBe('handDrawn')
    expect(resolveMapStylePresetId(store.getSnapshot().packId, store.getSnapshot().environment.artStyle2D)).toBe('pen-parchment')
  })
})
