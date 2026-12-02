import { z } from 'zod'
import type { PointMm, SceneDocument, TerrainArea } from '../model/scene.js'
import type { OutdoorCommand } from '../commands/outdoor.js'
import { distanceToSegment } from '../geometry/geometry.js'
import { canonicalJson } from '../validation/json.js'
import { color, id } from '../validation/primitives.js'

const unit = z.number().min(0).max(1)
export const naturalEdgeStyleSchema = z.object({
  form: z.enum(['layered', 'stone', 'earth', 'waterfall']),
  widthMm: z.number().int().min(180).max(5000),
  grainMm: z.number().int().min(180).max(5000),
  grass: unit,
  rubble: unit,
  color,
  accentColor: color,
  weathering: unit.optional(),
}).strict()
export type NaturalEdgeStyle = z.infer<typeof naturalEdgeStyleSchema>
export type NaturalEdgeField = keyof NaturalEdgeStyle
export const naturalEdgePatchSchema = naturalEdgeStyleSchema.partial()
export const naturalEdgeFieldSchema = naturalEdgeStyleSchema.keyof()

export const NATURAL_EDGE_PRESETS = {
  'layered-bank': { label: '层岩河岸', style: { form: 'layered', widthMm: 2350, grainMm: 1440, grass: .66, rubble: .58, color: '#51483C', accentColor: '#B7A486' } },
  'weathered-ledge': { label: '风化岩台', style: { form: 'layered', widthMm: 3050, grainMm: 1660, grass: .60, rubble: .45,
    color: '#3C342B', accentColor: '#BCA88B', weathering: .86 } },
  'bare-stone': { label: '裸露石面', style: { form: 'stone', widthMm: 1420, grainMm: 1670, grass: 0, rubble: .25, color: '#403E41', accentColor: '#AAA598' } },
  'earth-bank': { label: '圆缓土边', style: { form: 'earth', widthMm: 1650, grainMm: 1050, grass: .25, rubble: .07, color: '#62523A', accentColor: '#B8A075' } },
  waterfall: { label: '跌水', style: { form: 'waterfall', widthMm: 1380, grainMm: 510, grass: 0, rubble: 0, color: '#315574', accentColor: '#F0F3E1' } },
} as const satisfies Record<string, { label: string; style: NaturalEdgeStyle }>
export const naturalEdgePresetSchema = z.enum(Object.keys(NATURAL_EDGE_PRESETS) as Array<keyof typeof NATURAL_EDGE_PRESETS>)
export const naturalEdgeStyleInputSchema = z.union([naturalEdgePresetSchema, naturalEdgeStyleSchema])
export type NaturalEdgeStyleInput = z.infer<typeof naturalEdgeStyleInputSchema>
export const naturalEdgeStyle = (input: NaturalEdgeStyleInput): NaturalEdgeStyle =>
  typeof input === 'string' ? { ...NATURAL_EDGE_PRESETS[input].style } : { ...input }

export const terrainEdgeFinishSchema = z.object({
  base: naturalEdgeStyleSchema.optional(),
  local: z.record(id, naturalEdgePatchSchema).refine(rows => Object.keys(rows).length <= 2048, '每片地形最多 2048 个局部边缘设置。'),
}).strict().refine(value => value.base || Object.values(value.local).some(row => Object.keys(row).length), '边缘须有大样或局部设置。')
export type TerrainEdgeFinish = z.infer<typeof terrainEdgeFinishSchema>

export function resolvedNaturalEdge(finish: TerrainEdgeFinish | undefined, segmentId?: string): NaturalEdgeStyle | undefined {
  if (!finish) return undefined
  const local = segmentId && Object.hasOwn(finish.local, segmentId) ? finish.local[segmentId] : undefined
  return local ? { ...(finish.base ?? NATURAL_EDGE_PRESETS['earth-bank'].style), ...local } : finish.base
}

export function retainTerrainEdgeFinishSegments(area: TerrainArea, previous?: TerrainArea['boundaryMm']) {
  if (!area.edgeFinish) return
  const saved = area.edgeFinish.local
  const former = previous?.flatMap((row, i) => Object.hasOwn(saved, row.segmentId) ?
    [{ start: row.positionMm, end: previous[(i + 1) % previous.length].positionMm, patch: saved[row.segmentId] }] : []) ?? []
  const covered = (point: PointMm, start: PointMm, end: PointMm) => distanceToSegment(point, start, end) < .0001
  const local = Object.fromEntries(area.boundaryMm.flatMap((row, i, outline) => {
    if (Object.hasOwn(saved, row.segmentId)) return [[row.segmentId, saved[row.segmentId]]]
    const end = outline[(i + 1) % outline.length].positionMm
    const source = former.find(source => covered(row.positionMm, source.start, source.end) && covered(end, source.start, source.end))
    return source ? [[row.segmentId, source.patch]] : []
  }))
  if (area.edgeFinish.base || Object.keys(local).length) area.edgeFinish = { ...area.edgeFinish, local }
  else delete area.edgeFinish
}

export function edgeSegmentRange(area: Pick<TerrainArea, 'boundaryMm'>, from: string, through: string) {
  const boundary = area.boundaryMm.map(row => row.segmentId)
  const first = boundary.indexOf(from), last = boundary.indexOf(through)
  if (first < 0 || last < 0) throw new Error('所选边段已变化，请重新选择。')
  return first <= last ? boundary.slice(first, last + 1) : [...boundary.slice(first), ...boundary.slice(0, last + 1)]
}

export function nearestTerrainSegment(area: TerrainArea, at: PointMm) {
  let best = Infinity, picked: string | undefined
  for (const [index, row] of area.boundaryMm.entries()) {
    const distance = distanceToSegment(at, row.positionMm, area.boundaryMm[(index + 1) % area.boundaryMm.length].positionMm)
    if (distance < best) { best = distance; picked = row.segmentId }
  }
  if (!picked) throw new Error('这片地形没有可选的边段。')
  return picked
}

export function terrainEdgeAppearanceCommands(scene: SceneDocument, areaIds: readonly string[], edit:
  | { kind: 'base'; style: NaturalEdgeStyleInput | null }
  | { kind: 'base'; patch: Partial<NaturalEdgeStyle> }
  | { kind: 'local'; segments: readonly string[]; patch?: Partial<NaturalEdgeStyle>; reset?: readonly NaturalEdgeField[] }): OutdoorCommand[] {
  if (!areaIds.length || (edit.kind === 'local' && areaIds.length !== 1)) throw new Error('逐段调整时请选择一片地形。')
  const commands: OutdoorCommand[] = []
  for (const id of new Set(areaIds)) {
    const area = Object.hasOwn(scene.terrainAreas, id) ? scene.terrainAreas[id] : undefined
    if (!area || area.rockBody || area.facade) throw new Error('请选择普通地形的边缘。')
    const previous = area.edgeFinish
    const local = { ...previous?.local }
    let base = previous?.base
    if (edit.kind === 'base') {
      if ('patch' in edit) base = { ...(base ?? NATURAL_EDGE_PRESETS['earth-bank'].style), ...naturalEdgePatchSchema.parse(edit.patch) }
      else base = edit.style === null ? undefined : naturalEdgeStyle(naturalEdgeStyleInputSchema.parse(edit.style))
    } else {
      const boundary = new Set(area.boundaryMm.map(row => row.segmentId))
      const patch = naturalEdgePatchSchema.parse(edit.patch ?? {})
      if (!edit.segments.length || edit.segments.some(segment => !boundary.has(segment))) throw new Error('所选边段已变化，请重新选择。')
      for (const segment of edit.segments) {
        const overrides = { ...local[segment], ...patch }
        for (const key of edit.reset ?? []) delete overrides[key]
        if (Object.keys(overrides).length) local[segment] = overrides
        else delete local[segment]
      }
    }
    const next = base || Object.keys(local).length ? { ...(base ? { base } : {}), local } : null
    if (canonicalJson(previous ?? null) !== canonicalJson(next)) commands.push({ type: 'updateTerrainArea', id, changes: { edgeFinish: next } })
  }
  return commands
}
