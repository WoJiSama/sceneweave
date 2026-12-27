import type {
  DecalKind,
  Id,
  MapLetteringStyle,
  NotePinTone,
  PointMm,
  WorldDocumentV2,
  WorldViewV2,
} from './world.js'
import { distancePointToSegmentMm } from './topology.js'

export interface StoryDecalPreset {
  readonly kind: DecalKind
  readonly label: string
  readonly category: 'combat' | 'arcane' | 'interior' | 'trail'
  readonly defaultWidthMm: number
  readonly defaultDepthMm: number
  readonly defaultOpacity: number
  readonly defaultTint?: string
  readonly description: string
}

export const STORY_DECAL_PRESETS: readonly StoryDecalPreset[] = Object.freeze([
  Object.freeze({
    kind: 'bloodstain',
    label: '血迹飞溅',
    category: 'combat',
    defaultWidthMm: 1300,
    defaultDepthMm: 1100,
    defaultOpacity: 0.85,
    defaultTint: '#7c191f',
    description: '暗红飞溅与拖曳血痕，提示刚发生的伏击或激战现场。',
  }),
  Object.freeze({
    kind: 'scorch',
    label: '焦痕爆印',
    category: 'combat',
    defaultWidthMm: 1800,
    defaultDepthMm: 1800,
    defaultOpacity: 0.86,
    defaultTint: '#24201c',
    description: '火球爆燃或雷击留下的放射状焦黑烟痕。',
  }),
  Object.freeze({
    kind: 'floor-crack',
    label: '地裂龟纹',
    category: 'combat',
    defaultWidthMm: 2100,
    defaultDepthMm: 1400,
    defaultOpacity: 0.82,
    defaultTint: '#3a322b',
    description: '重击、震塌或年久失修形成的放射状石板裂隙。',
  }),
  Object.freeze({
    kind: 'arcane-circle',
    label: '奥术法阵',
    category: 'arcane',
    defaultWidthMm: 2600,
    defaultDepthMm: 2600,
    defaultOpacity: 0.90,
    defaultTint: '#3869a8',
    description: '铭刻同心符文与几何阵纹的仪式、传送或封印法阵。',
  }),
  Object.freeze({
    kind: 'woven-rug',
    label: '织锦地毯',
    category: 'interior',
    defaultWidthMm: 3000,
    defaultDepthMm: 2000,
    defaultOpacity: 0.94,
    defaultTint: '#8d2d2a',
    description: '带镶边与菱纹图案的室内织锦地毯，软化大厅与卧房视觉中心。',
  }),
  Object.freeze({
    kind: 'footprints',
    label: '足迹脚印',
    category: 'trail',
    defaultWidthMm: 2200,
    defaultDepthMm: 750,
    defaultOpacity: 0.78,
    defaultTint: '#4e3f32',
    description: '交错前行的泥泞或尘土足迹，引导玩家追踪逃离路线。',
  }),
  Object.freeze({
    kind: 'wagon-ruts',
    label: '车辙轮痕',
    category: 'trail',
    defaultWidthMm: 3400,
    defaultDepthMm: 1600,
    defaultOpacity: 0.74,
    defaultTint: '#5a4836',
    description: '双股平行压痕，标示商队、囚车或补给车刚驶过的道路。',
  }),
  Object.freeze({
    kind: 'rubble',
    label: '碎石瓦砾',
    category: 'combat',
    defaultWidthMm: 1800,
    defaultDepthMm: 1500,
    defaultOpacity: 0.90,
    defaultTint: '#6f665a',
    description: '散落的崩塌砖石与尘屑，适合标示破墙、塌方或废墟边缘。',
  }),
  Object.freeze({
    kind: 'oil-puddle',
    label: '油渍水洼',
    category: 'combat',
    defaultWidthMm: 1700,
    defaultDepthMm: 1300,
    defaultOpacity: 0.82,
    defaultTint: '#2b333d',
    description: '带微弱反光的深色积液或黑油洼地，暗示陷阱或易燃区域。',
  }),
  Object.freeze({
    kind: 'chalk-sigil',
    label: '粉笔暗记',
    category: 'arcane',
    defaultWidthMm: 1000,
    defaultDepthMm: 1000,
    defaultOpacity: 0.86,
    defaultTint: '#f0ead8',
    description: '盗贼暗语、调查员标注或临时绘制的简笔画符记。',
  }),
])

export const DECAL_KIND_LABELS: Readonly<Record<DecalKind, string>> = Object.freeze(
  Object.fromEntries(STORY_DECAL_PRESETS.map(preset => [preset.kind, preset.label])) as Record<DecalKind, string>,
)

const DECAL_PRESET_BY_KIND: Readonly<Record<DecalKind, StoryDecalPreset>> = Object.freeze(
  Object.fromEntries(STORY_DECAL_PRESETS.map(preset => [preset.kind, preset])) as Record<DecalKind, StoryDecalPreset>,
)

export function getStoryDecalPreset(kind: DecalKind): StoryDecalPreset {
  return DECAL_PRESET_BY_KIND[kind]
}

export const NOTE_PIN_TONES: readonly {
  readonly tone: NotePinTone
  readonly label: string
  readonly fill: string
  readonly border: string
  readonly text: string
}[] = Object.freeze([
  Object.freeze({ tone: 'crimson', label: '战斗/危险', fill: '#9f2a2b', border: '#e5b869', text: '#fff7e8' }),
  Object.freeze({ tone: 'amber', label: '事件/线索', fill: '#b8761f', border: '#f4e0b1', text: '#fffaf0' }),
  Object.freeze({ tone: 'cobalt', label: '地点/NPC', fill: '#2c5488', border: '#d9c598', text: '#f6f9ff' }),
  Object.freeze({ tone: 'emerald', label: '宝藏/补给', fill: '#2a6f56', border: '#e0c684', text: '#f4fff9' }),
  Object.freeze({ tone: 'slate', label: '背景/注记', fill: '#4b5563', border: '#d1c7b2', text: '#f8fafc' }),
])

export const MAP_LETTERING_STYLES: readonly {
  readonly style: MapLetteringStyle
  readonly label: string
  readonly description: string
}[] = Object.freeze([
  Object.freeze({ style: 'region', label: '大区标题', description: '宽字距衬线大字，用于领地、森林或街区名称。' }),
  Object.freeze({ style: 'river', label: '河流水系', description: '斜体水系铭文，随河道中心线舒展弯排。' }),
  Object.freeze({ style: 'road', label: '道路古道', description: '沿道路走向排列的清晰路名与商道标注。' }),
  Object.freeze({ style: 'landmark', label: '地标铭文', description: '醒目的独立地标字标，适合遗迹、桥梁与广场。' }),
  Object.freeze({ style: 'banner', label: '卷轴横幅', description: '带羊皮纸饰带底衬的标题铭牌，用于地图主名。' }),
])

/**
 * Formats an encounter pin number as a circled numeral (①–⑳) for 1..20,
 * or decimal text for 21..99.
 */
export function formatCircledPinNumber(pinNumber: number): string {
  const n = Math.round(pinNumber)
  if (n >= 1 && n <= 20) return String.fromCharCode(0x245f + n)
  return String(n)
}

/**
 * Computes the next available encounter pin number (1..99) on a floor.
 */
export function nextEncounterPinNumber(doc: Pick<WorldDocumentV2, 'notes'>, floorId: Id): number {
  let maxPin = 0
  for (const note of doc.notes) {
    if (note.floorId !== floorId) continue
    if (typeof note.pinNumber !== 'number' || !Number.isFinite(note.pinNumber)) continue
    const n = Math.round(note.pinNumber)
    if (n >= 1 && n > maxPin) maxPin = n
  }
  return Math.min(99, maxPin + 1)
}

const HOST_CURVE_HALF_SPAN_MM = 3500

function roundPoint(p: PointMm): PointMm {
  return { x: Math.round(p.x), y: Math.round(p.y) }
}

function interpolateSegment(a: PointMm, b: PointMm, t: number): PointMm {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function slicePolylineByArcLength(points: readonly PointMm[], startDist: number, endDist: number): PointMm[] {
  const result: PointMm[] = []
  const pushUnique = (pt: PointMm) => {
    const rounded = roundPoint(pt)
    const prev = result[result.length - 1]
    if (!prev || prev.x !== rounded.x || prev.y !== rounded.y) result.push(rounded)
  }

  let acc = 0
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    if (len <= 0) continue
    const segStart = acc
    const segEnd = acc + len
    if (segEnd >= startDist && segStart <= endDist) {
      const clampedStart = Math.max(startDist, segStart)
      const clampedEnd = Math.min(endDist, segEnd)
      pushUnique(interpolateSegment(a, b, (clampedStart - segStart) / len))
      if (clampedEnd > clampedStart) {
        pushUnique(interpolateSegment(a, b, (clampedEnd - segStart) / len))
      }
    }
    acc = segEnd
  }
  return result
}

function polylineTotalLength(points: readonly PointMm[]): number {
  let total = 0
  for (let i = 0; i < points.length - 1; i++) {
    total += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y)
  }
  return total
}

function orientLeftToRight(points: PointMm[]): PointMm[] {
  if (points.length < 2) return points
  const first = points[0]
  const last = points[points.length - 1]
  if (last.x < first.x || (last.x === first.x && last.y < first.y)) {
    return points.slice().reverse()
  }
  return points
}

interface HostCurveCandidate {
  distMm: number
  centerline: readonly PointMm[]
  targetDistMm: number
  totalLenMm: number
  labelStyle: MapLetteringStyle
}

function findNearestOnCenterline(
  centerline: readonly PointMm[] | undefined,
  labelStyle: MapLetteringStyle,
  pointMm: PointMm,
  maxDistMm: number,
): HostCurveCandidate | null {
  if (!centerline || centerline.length < 2) return null
  const totalLenMm = polylineTotalLength(centerline)
  if (totalLenMm <= 0) return null

  let best: HostCurveCandidate | null = null
  let acc = 0
  for (let i = 0; i < centerline.length - 1; i++) {
    const a = centerline[i]
    const b = centerline[i + 1]
    const segLen = Math.hypot(b.x - a.x, b.y - a.y)
    if (segLen <= 0) continue
    const hit = distancePointToSegmentMm(pointMm, a, b)
    if (hit.distMm <= maxDistMm && (!best || hit.distMm < best.distMm)) {
      best = {
        distMm: hit.distMm,
        centerline,
        targetDistMm: acc + hit.offsetMm,
        totalLenMm,
        labelStyle,
      }
    }
    acc += segLen
  }
  return best
}

/**
 * Finds the nearest road path or river water centerline within `maxDistMm`
 * and extracts an upright left-to-right sub-curve (up to ~7000 mm) centered
 * around the closest projection point for curved map lettering.
 */
export function extractNearestHostCurveMm(
  view: Pick<WorldViewV2, 'paths' | 'terrainAreas'>,
  pointMm: PointMm,
  maxDistMm = 4500,
): { curvePointsMm: PointMm[]; labelStyle: MapLetteringStyle } | null {
  if (!Number.isFinite(pointMm.x) || !Number.isFinite(pointMm.y) || !Number.isFinite(maxDistMm) || maxDistMm < 0) {
    return null
  }

  let best: HostCurveCandidate | null = null
  for (const path of view.paths) {
    const hit = findNearestOnCenterline(path.centerlineMm, 'road', pointMm, maxDistMm)
    if (hit && (!best || hit.distMm < best.distMm)) best = hit
  }
  for (const area of view.terrainAreas) {
    if (area.kind !== 'water' || !area.fluid?.centerlineMm) continue
    const hit = findNearestOnCenterline(area.fluid.centerlineMm, 'river', pointMm, maxDistMm)
    if (hit && (!best || hit.distMm < best.distMm)) best = hit
  }

  if (!best) return null

  let startDist = best.targetDistMm - HOST_CURVE_HALF_SPAN_MM
  let endDist = best.targetDistMm + HOST_CURVE_HALF_SPAN_MM
  if (startDist < 0) {
    endDist = Math.min(best.totalLenMm, endDist - startDist)
    startDist = 0
  } else if (endDist > best.totalLenMm) {
    startDist = Math.max(0, startDist - (endDist - best.totalLenMm))
    endDist = best.totalLenMm
  }

  const sliced = slicePolylineByArcLength(best.centerline, startDist, endDist)
  if (sliced.length < 2) return null

  return {
    curvePointsMm: orientLeftToRight(sliced),
    labelStyle: best.labelStyle,
  }
}
