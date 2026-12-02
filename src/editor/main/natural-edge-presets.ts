import { z } from 'zod'
import { naturalEdgeStyleSchema, type NaturalEdgeStyle } from '../../shared/visual/natural-edge-finish'

const storageKey = 'sceneweave.natural-edge-presets.v1'
const presets = z.array(z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(40), style: naturalEdgeStyleSchema }).strict()).max(24)
export type PersonalEdgePreset = z.infer<typeof presets>[number]

export function readPersonalEdgePresets(): PersonalEdgePreset[] {
  try {
    const saved = presets.safeParse(JSON.parse(localStorage.getItem(storageKey) ?? '[]'))
    return saved.success ? saved.data : []
  } catch { return [] }
}

export function savePersonalEdgePreset(name: string, style: NaturalEdgeStyle) {
  const current = readPersonalEdgePresets(), existing = current.find(row => row.name === name)
  const saved = presets.parse([...current.filter(row => row.id !== existing?.id), { id: existing?.id ?? crypto.randomUUID(), name, style }])
  localStorage.setItem(storageKey, JSON.stringify(saved))
  return saved
}

export function removePersonalEdgePreset(id: string) {
  const saved = readPersonalEdgePresets().filter(row => row.id !== id)
  localStorage.setItem(storageKey, JSON.stringify(saved))
  return saved
}
