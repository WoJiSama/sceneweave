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
