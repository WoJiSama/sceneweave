import { parseRenderProfile, type RenderProfilePreference } from '@sceneweave/core'

export const controlPresets = { standard: '主流 3D 软件键位（防右键手势）', classic: '经典右键旋转' }
export type ControlPreset = keyof typeof controlPresets
export const planQualities = {
  vector: '2D 精绘',
  sketch: '简明草图',
  'ortho-balanced': '3D 流畅俯视',
  'ortho-high': '3D 实景俯视',
} as const
export type PlanQuality = keyof typeof planQualities

export function isOrthoPlanQuality(quality: PlanQuality | undefined): boolean {
  return quality === 'ortho-balanced' || quality === 'ortho-high'
}

function preference<T extends string>(key: string, choices: Readonly<Record<T, string>>, fallback: T) {
  return {
    read(): T {
      try {
        const value = localStorage.getItem(key)
        if (value && Object.hasOwn(choices, value)) return value as T
      } catch { /* Blocked browser storage. */ }
      return fallback
    },
    save(value: T) {
      try { localStorage.setItem(key, value) } catch { /* Keep the session selection. */ }
    },
  }
}

export const controlPreference = preference<ControlPreset>('sceneweave.controls', controlPresets, 'standard')
export const planPreference = preference<PlanQuality>('sceneweave.planQuality', planQualities, 'vector')
const renderProfileKey = 'sceneweave-v2-render-profile'
const legacyThreeQualityKey = 'sceneweave-v2-three-quality'

export const renderProfilePreference = {
  read(): RenderProfilePreference {
    try {
      const value = localStorage.getItem(renderProfileKey)
      if (value != null) {
        const profile = parseRenderProfile(JSON.parse(value))
        if (profile) return profile
      } else {
        const legacy = localStorage.getItem(legacyThreeQualityKey)
        if (legacy === 'auto') return { preset: 'high', adaptiveFallback: true }
        if (legacy === 'high') return { preset: 'high', adaptiveFallback: false }
      }
    } catch { /* Invalid JSON or blocked browser storage. */ }
    return { preset: 'balanced', adaptiveFallback: false }
  },
  save(profile: RenderProfilePreference) {
    const parsed = parseRenderProfile(profile)
    if (!parsed) return
    try { localStorage.setItem(renderProfileKey, JSON.stringify(parsed)) } catch { /* Keep the session selection. */ }
  },
}
