import { pointInPolygonMm } from './audience.js'
import { bufferStrokeMm, isSimplePolylineMm, MAX_BRUSH_TURNS, type StrokeFootprintMm } from './drawing.js'
import type { FluidBankAnchorV2, FluidLiquidV2, FluidSettingsV2, FluidWidthPointV2, PointMm, TerrainAreaV2 } from './world.js'

export const MAX_FLUID_CENTERLINE_POINTS = MAX_BRUSH_TURNS
export const MAX_FLUID_WIDTH_POINTS = 64
export const MAX_FLUID_BANK_OVERRIDES = 64
export const MAX_FLUID_POLYGON_POINTS = 512
export const DEFAULT_FLUID_WIDTH_MM = 1500

const defaults = {
  water: { depthMm: 520, riverSpeed: 480, canalSpeed: 300, opacity: 0.72, bedMaterial: 'ground-gravel',
    erosion: 0.38, wetness: 0.65, ripple: 0.54, glint: 0.45, foam: 0.36, decorationDensity: 0.32 },
  coolant: { depthMm: 620, riverSpeed: 360, canalSpeed: 260, opacity: 0.86, bedMaterial: 'basalt-floor',
    erosion: 0.12, wetness: 0.48, ripple: 0.37, glint: 0.4, foam: 0.15, decorationDensity: 0.08 },
  lava: { depthMm: 720, riverSpeed: 130, canalSpeed: 85, opacity: 1, bedMaterial: 'ground-rock',
    erosion: 0.28, wetness: 0.25, ripple: 0.24, glint: 0.68, foam: 0, decorationDensity: 0 },
} as const satisfies Record<FluidLiquidV2, Partial<FluidSettingsV2> & { riverSpeed: number; canalSpeed: number }>

type DefaultedSetting = 'depthMm' | 'widthMm' | 'speedMmPerSec' | 'reversed' | 'opacity' | 'bedMaterial' | 'erosion' |
  'wetness' | 'ripple' | 'glint' | 'foam' | 'decorationDensity' | 'seed' | 'styleVersion'
export type ResolvedFluidSettingsV2 = FluidSettingsV2 & Required<Pick<FluidSettingsV2, DefaultedSetting>>

function seedFromId(id: string): number {
  let seed = 2166136261
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619)
  return seed >>> 0
}

export function resolveFluidSettings({ id, fluid }: Pick<TerrainAreaV2, 'id' | 'fluid'>): ResolvedFluidSettingsV2 {
  const liquid = fluid?.liquid ?? 'water', mode = fluid?.mode ?? 'still', bank = fluid?.bank ?? 'auto'
  const { riverSpeed, canalSpeed, ...appearance } = defaults[liquid]
  return {
    ...fluid, liquid, mode, bank, reversed: fluid?.reversed ?? false,
    depthMm: fluid?.depthMm ?? appearance.depthMm, widthMm: fluid?.widthMm ?? DEFAULT_FLUID_WIDTH_MM,
    speedMmPerSec: fluid?.speedMmPerSec ?? (mode === 'river' ? riverSpeed : mode === 'canal' ? canalSpeed : 0),
    opacity: fluid?.opacity ?? appearance.opacity, bedMaterial: fluid?.bedMaterial ?? appearance.bedMaterial,
    erosion: fluid?.erosion ?? appearance.erosion, wetness: fluid?.wetness ?? appearance.wetness,
    ripple: fluid?.ripple ?? appearance.ripple, glint: fluid?.glint ?? appearance.glint,
    foam: fluid?.foam ?? appearance.foam, decorationDensity: fluid?.decorationDensity ?? appearance.decorationDensity,
    seed: fluid?.seed ?? seedFromId(id), styleVersion: fluid?.styleVersion ?? 1,
  }
}

export interface FluidCenterlineSegmentMm {
  startMm: PointMm
  endMm: PointMm
  distanceMm: number
  lengthMm: number
  flow: PointMm
}

export function measureFluidCenterlineMm(points: readonly PointMm[]): FluidCenterlineSegmentMm[] {
  const spans: FluidCenterlineSegmentMm[] = []
  let distanceMm = 0
  for (let i = 1; i < points.length; i++) {
    const startMm = points[i - 1], endMm = points[i]
    const x = endMm.x - startMm.x, y = endMm.y - startMm.y
    const lengthMm = Math.hypot(x, y)
    if (!lengthMm) continue
    spans.push({ startMm, endMm, distanceMm, lengthMm, flow: { x: x / lengthMm, y: y / lengthMm } })
    distanceMm += lengthMm
  }
  return spans
}

export function projectFluidCenterlineSegmentMm(span: FluidCenterlineSegmentMm, point: PointMm) {
  const { startMm, flow } = span
  const dx = point.x - startMm.x, dy = point.y - startMm.y
  const along = Math.max(0, Math.min(span.lengthMm, dx * flow.x + dy * flow.y))
  const pointMm = { x: startMm.x + flow.x * along, y: startMm.y + flow.y * along }
  return { pointMm, flow, distanceMm: span.distanceMm + along, offsetMm: dy * flow.x - dx * flow.y,
    separationMm: Math.hypot(dx - flow.x * along, dy - flow.y * along) }
}

export function projectFluidCenterlineMm(points: readonly PointMm[], point: PointMm) {
  let nearest: ReturnType<typeof projectFluidCenterlineSegmentMm> | undefined
  for (const span of measureFluidCenterlineMm(points)) {
    const candidate = projectFluidCenterlineSegmentMm(span, point)
    if (!nearest || candidate.separationMm < nearest.separationMm) nearest = candidate
  }
  return nearest
}

function coversGuidePoint(point: PointMm, ring: PointMm[], edges: FluidCenterlineSegmentMm[]): boolean {
  return pointInPolygonMm(point, ring) || edges.some(edge => projectFluidCenterlineSegmentMm(edge, point).separationMm < 1e-5)
}

/** A guide may run along an edge, including through a corner, but must stay inside the entire outline. */
export function isFluidGuideInsideMm(points: readonly PointMm[], polygonMm: PointMm[]): boolean {
  if (points.length > MAX_FLUID_CENTERLINE_POINTS || polygonMm.length < 3 || polygonMm.length > MAX_FLUID_POLYGON_POINTS
    || !points.every(point => Number.isSafeInteger(point.x) && Number.isSafeInteger(point.y)) || !isSimplePolylineMm(points)) return false
  const edges = measureFluidCenterlineMm([...polygonMm, polygonMm[0]])
  if (points.some(point => !coversGuidePoint(point, polygonMm, edges))) return false
  for (const span of measureFluidCenterlineMm(points)) {
    const cuts = [0, span.lengthMm]
    for (const edge of edges) {
      const dx = edge.startMm.x - span.startMm.x, dy = edge.startMm.y - span.startMm.y
      const denominator = span.flow.x * edge.flow.y - span.flow.y * edge.flow.x
      const side = dx * span.flow.y - dy * span.flow.x
      if (Math.abs(denominator) < 1e-12) continue
      const along = (dx * edge.flow.y - dy * edge.flow.x) / denominator
      const across = side / denominator
      if (along > 0 && along < span.lengthMm && across >= -1e-6 && across <= edge.lengthMm + 1e-6) cuts.push(along)
    }
    cuts.sort((a, b) => a - b)
    for (let i = 1; i < cuts.length; i++) {
      const t = (cuts[i - 1] + cuts[i]) / 2
      if (!coversGuidePoint({ x: span.startMm.x + span.flow.x * t, y: span.startMm.y + span.flow.y * t }, polygonMm, edges)) return false
    }
  }
  return true
}

function widthStations(widthMm: number, distanceMm: number, controls: readonly FluidWidthPointV2[]) {
  const stations = [...controls]
  if (stations[0]?.distanceMm !== 0) stations.unshift({ distanceMm: 0, widthMm })
  const last = stations[stations.length - 1]
  if (last.distanceMm === Math.round(distanceMm)) stations[stations.length - 1] = { ...last, distanceMm }
  else stations.push({ distanceMm, widthMm })
  return stations
}

function interpolateWidth(a: FluidWidthPointV2, b: FluidWidthPointV2, distanceMm: number) {
  return Math.round(a.widthMm + (b.widthMm - a.widthMm) * (distanceMm - a.distanceMm) / (b.distanceMm - a.distanceMm))
}

export function sampleFluidWidthMm(fluid: FluidSettingsV2, distanceMm: number): number {
  const widthMm = fluid.widthMm ?? DEFAULT_FLUID_WIDTH_MM
  if (!fluid.widthPoints?.length || !fluid.centerlineMm) return widthMm
  const last = measureFluidCenterlineMm(fluid.centerlineMm).at(-1)
  if (!last) return widthMm
  const lengthMm = last.distanceMm + last.lengthMm
  const distance = Math.max(0, Math.min(distanceMm, lengthMm))
  const stations = widthStations(widthMm, lengthMm, fluid.widthPoints)
  const i = stations.findIndex((station, index) => index > 0 && station.distanceMm >= distance)
  return interpolateWidth(stations[i - 1], stations[i], distance)
}

export function buildFluidFootprintMm(fluid: FluidSettingsV2): StrokeFootprintMm {
  const line = fluid.centerlineMm, controls = fluid.widthPoints ?? []
  if (fluid.footprint !== 'stroke' || !line || line.length > MAX_FLUID_CENTERLINE_POINTS || controls.length > MAX_FLUID_WIDTH_POINTS
    || !line.every(point => Number.isSafeInteger(point.x) && Number.isSafeInteger(point.y)) || !isSimplePolylineMm(line)) return { reason: 'invalid' }
  const segments = measureFluidCenterlineMm(line), last = segments[segments.length - 1]
  const lengthMm = last.distanceMm + last.lengthMm
  if (!Number.isSafeInteger(Math.round(lengthMm)) || controls.some((control, i) => !Number.isInteger(control.distanceMm) || control.distanceMm < 0
    || control.distanceMm > Math.round(lengthMm) || (i > 0 && controls[i - 1].distanceMm >= control.distanceMm))) return { reason: 'invalid' }
  const widthMm = fluid.widthMm ?? DEFAULT_FLUID_WIDTH_MM
  const stations = widthStations(widthMm, lengthMm, controls)
  const distances = [...new Set([...segments.map(span => span.distanceMm), ...stations.map(station => station.distanceMm)])].sort((a, b) => a - b)
  const points: PointMm[] = [], widths: number[] = []
  let edge = 0, widthSegment = 0
  for (const distance of distances) {
    while (edge + 1 < segments.length && distance >= segments[edge + 1].distanceMm) edge++
    while (widthSegment + 1 < stations.length - 1 && distance >= stations[widthSegment + 1].distanceMm) widthSegment++
    const span = segments[edge], t = distance - span.distanceMm
    points.push({ x: Math.round(span.startMm.x + span.flow.x * t), y: Math.round(span.startMm.y + span.flow.y * t) })
    widths.push(interpolateWidth(stations[widthSegment], stations[widthSegment + 1], distance))
  }
  return bufferStrokeMm(points, widths)
}

export function transformFluidSettingsMm(
  fluid: FluidSettingsV2 | undefined, mapPoint: (point: PointMm) => PointMm,
  mapDirection: (point: PointMm) => PointMm = point => point, elevationOffsetMm = 0,
): FluidSettingsV2 | undefined {
  if (!fluid) return undefined
  const anchor = (value: FluidBankAnchorV2): FluidBankAnchorV2 => ({ ...value, pointMm: mapPoint(value.pointMm), outwardMm: mapDirection(value.outwardMm) })
  return {
    ...fluid, centerlineMm: fluid.centerlineMm?.map(mapPoint),
    surfaceElevationMm: fluid.surfaceElevationMm === undefined ? undefined : fluid.surfaceElevationMm + elevationOffsetMm,
    bankOverrides: fluid.bankOverrides?.map(override => ({ ...override, start: anchor(override.start), end: anchor(override.end) })),
  }
}
