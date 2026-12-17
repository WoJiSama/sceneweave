import { filterWorldForAudience, isLayerLocked, resolveEntityPackId, type PointMm, type PropCategory, type PropV2, type Visibility,
  type WorldDocumentV2, type WorldViewV2 } from '@sceneweave/core'
import { MAX_FILL_PROPS, type FillItem, type FillOptions, type FillSource } from '@sceneweave/generators'
import { FILL_PRESETS, catalogFillItem, propFillItem } from './fill-palette.js'

export interface FillTarget extends FillSource {
  points: PointMm[]
  widthMm: number
  label: string
  visibility: Visibility
  locked: boolean
  defaultPreset: string
}

export function fillTargets(doc: WorldDocumentV2, view: WorldViewV2): FillTarget[] {
  if (view.audience !== 'gm') return []
  const result: FillTarget[] = []
  function append(kind: FillSource['kind'], label: string, item: { id: string; visibility: Visibility; layerId?: string },
    points: PointMm[], defaultPreset: string, widthMm = 0) {
    const locked = isLayerLocked(doc, item.layerId)
    const suffix = (item.visibility === 'gm' ? ' · 仅主持人' : '') + (locked ? ' · 已锁定' : '')
    result.push({ kind, id: item.id, points, widthMm, label: label + suffix, visibility: item.visibility, locked, defaultPreset })
  }
  let n = 0
  for (const area of view.terrainAreas) {
    if (area.kind !== 'ground') continue
    const preset = area.material.endsWith('-floor') ? 'warehouse' : area.material === 'ground-rock' ? 'rockery' : 'grove'
    append('ground', area.id === 'base-ground' ? '整张底图' : '地面 ' + ++n, area, area.polygonMm, preset)
  }
  n = 0
  for (const path of view.paths) if (path.kind === 'road') append('road', '道路 ' + ++n, path, path.centerlineMm, 'avenue', path.widthMm)
  for (const [i, room] of view.rooms.entries()) append('room', '房间 ' + (i + 1) + ' · ' + room.name, room, room.polygonMm, 'warehouse')
  return result
}

// History keeps only references. Every use resolves the source again on this visible floor.
export type FillEntry = ({ category: PropCategory } | { sampleId: string }) & { weight: string }
export interface FillSettings {
  preset: string
  entries: FillEntry[]
  pattern: Exclude<FillOptions['pattern'], 'road'>
  rotation: FillOptions['rotation']
  side: NonNullable<FillOptions['side']>
  seed: string
  count: string
  spacing: string
  setback: string
  min: string
  max: string
}

export function presetSettings(id: string, seed = '19'): FillSettings {
  const preset = FILL_PRESETS.find(item => item.id === id) ?? FILL_PRESETS[0]
  return {
    preset: preset.id, pattern: preset.pattern === 'road' ? 'grid' : preset.pattern, rotation: preset.rotation,
    side: 'both', seed, count: String(preset.count), spacing: String(preset.spacingMm / 1000), setback: '0.5',
    min: String(Math.round(preset.minScale * 100)), max: String(Math.round(preset.maxScale * 100)),
    entries: preset.items.map(({ category, weight }) => ({ category, weight: String(weight) })),
  }
}

export function fillSamples(doc: WorldDocumentV2, view: WorldViewV2, selected: ReadonlySet<string>, previous?: FillSettings) {
  const samples = new Map<string, { item: FillItem; private: boolean; selected: boolean }>()
  if (view.audience !== 'gm') return samples
  const remembered = new Set(previous?.entries.flatMap(entry => 'sampleId' in entry ? [entry.sampleId] : []))
  const available = view.props.filter(prop => !prop.token && (selected.has(prop.id) || remembered.has(prop.id)
    || prop.modelAssetId || prop.textureAssetId || prop.sideTextureAssetId))
  if (!available.length) return samples
  // A public prop may still be inside a secret room or a mask. Use the actual player projection.
  const exposed = new Map(filterWorldForAudience(doc, 'player', view.floor.id).props.map(prop => [prop.id, prop]))
  const seen = new Set<string>()
  for (const prop of available) {
    const visible = exposed.get(prop.id)
    const fillItem = propFillItem(visible ?? prop)
    if (!fillItem) continue
    const item = { ...fillItem, ...(prop.packId === undefined ? {} : { packId: prop.packId }),
      ...(prop.nameOrigin === undefined ? {} : { nameOrigin: prop.nameOrigin }) }
    const key = JSON.stringify([!!visible, resolveEntityPackId(prop.packId, view.packId), prop.modelAssetId,
      prop.textureAssetId, prop.sideTextureAssetId, prop.category, prop.tint])
    if (!selected.has(prop.id) && !remembered.has(prop.id) && seen.has(key)) continue
    samples.set(prop.id, { item, private: !visible, selected: selected.has(prop.id) })
    seen.add(key)
  }
  return samples
}

export type FillSamples = ReturnType<typeof fillSamples>

export function fillEntryItem(entry: FillEntry, samples: FillSamples): FillItem | undefined {
  return 'category' in entry ? catalogFillItem(entry.category) : samples.get(entry.sampleId)?.item
}

export function fillPlanOptions(settings: FillSettings, target: FillTarget | undefined, samples: FillSamples):
  { options: FillOptions; error?: never } | { error: string; options?: never } {
  if (!target) return { error: '请先在本层绘制地面、房间或道路。' }
  if (target.locked) return { error: '目标图层已锁定，请选择其他区域。' }
  const { count, seed, spacing, min, max, setback, entries, rotation, side } = settings
  const road = target.kind === 'road'
  if (!Number.isInteger(+count) || +count < 1 || +count > MAX_FILL_PROPS) return { error: '数量上限应为 1 到 10,000 的整数。' }
  if (!seed || !Number.isSafeInteger(+seed)) return { error: '请输入整数种子。' }
  const validMetres = (v: string) => v !== '' && +v >= 0 && Number.isSafeInteger(Math.round(+v * 1000))
  if (!validMetres(spacing) || (road && !validMetres(setback))) return { error: '距离应为非负数。' }
  if (!(+min > 0 && +max >= +min && Number.isFinite(+max))) return { error: '最小比例应大于零，且不能超过最大比例。' }
  if (!entries.length) return { error: '请添加至少一种物件。' }
  const items: FillItem[] = []
  for (const entry of entries) {
    if (!(+entry.weight > 0 && Number.isFinite(+entry.weight))) return { error: '每种物件的权重都应大于零。' }
    const item = fillEntryItem(entry, samples)
    if (!item) return { error: '样本已移除或不在当前图层，请重新选择。' }
    if ('sampleId' in entry && samples.get(entry.sampleId)?.private && target.visibility !== 'gm') {
      return { error: '包含隐藏样本，请改选仅主持人可见的区域，或移除该样本。' }
    }
    items.push({ ...item, weight: +entry.weight })
  }
  return { options: {
    items, seed: +seed, count: +count, spacingMm: Math.round(+spacing * 1000), minScale: +min / 100, maxScale: +max / 100,
    pattern: road ? 'road' : settings.pattern, rotation, ...(road ? { side, setbackMm: Math.round(+setback * 1000) } : {}),
  } }
}

export function countFillItems(props: readonly Omit<PropV2, 'id'>[]) {
  const counts = new Map<string, number>()
  for (const prop of props) counts.set(prop.name, (counts.get(prop.name) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])
}
