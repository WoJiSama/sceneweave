import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderProfilePreference } from './viewport-preferences.js'

const profileKey = 'sceneweave-v2-render-profile'
const legacyKey = 'sceneweave-v2-three-quality'
const defaultProfile = { preset: 'balanced', adaptiveFallback: false }

function storage(saved = new Map<string, string>()) {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  })
  return saved
}

afterEach(() => vi.unstubAllGlobals())

describe('render profile preference', () => {
  it.each([
    ['auto', 'high', true],
    ['high', 'high', false],
    ['balanced', 'balanced', false],
  ])('migrates legacy %s without rewriting the old key', (legacy, preset, adaptiveFallback) => {
    const saved = storage(new Map([[legacyKey, legacy]]))
    const profile = renderProfilePreference.read()
    expect(profile).toEqual({ preset, adaptiveFallback })
    renderProfilePreference.save(profile)
    expect(saved.get(legacyKey)).toBe(legacy)
    expect(JSON.parse(saved.get(profileKey)!)).toEqual(profile)
  })

  it('prioritizes the new key and remembers nested overrides', () => {
    const saved = storage(new Map([[legacyKey, 'auto']]))
    renderProfilePreference.save({ preset: 'draft', overrides: { postFx: { ao: true }, detail: { grass: 'full' } } })
    expect(renderProfilePreference.read()).toEqual({
      preset: 'draft', adaptiveFallback: false, overrides: { postFx: { ao: true }, detail: { grass: 'full' } },
    })
    expect(saved.get(legacyKey)).toBe('auto')
  })

  it('defaults to balanced when the saved profile or storage is unavailable', () => {
    storage()
    expect(renderProfilePreference.read()).toEqual(defaultProfile)
    for (const malformed of ['{', '', 'null', '{"preset":"high","overrides":{"clay":true}}']) {
      storage(new Map([[profileKey, malformed], [legacyKey, 'auto']]))
      expect(renderProfilePreference.read()).toEqual(defaultProfile)
    }
    vi.stubGlobal('localStorage', {
      getItem() { throw new Error('Blocked') },
      setItem() { throw new Error('Blocked') },
    })
    expect(renderProfilePreference.read()).toEqual(defaultProfile)
    expect(() => renderProfilePreference.save({ preset: 'draft' })).not.toThrow()
  })
})
