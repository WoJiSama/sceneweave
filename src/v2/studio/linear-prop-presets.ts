import type { Id, PointMm, PropCategory, PropGlowV2, PropV2, Visibility } from '@sceneweave/core'

export type LinearPropPresetId =
  | 'wooden-fence'
  | 'stone-wall'
  | 'bookshelf-row'
  | 'pillar-row'
  | 'crate-line'
  | 'torch-row'
  | 'stalagmites'
  | 'hedge-row'

export interface LinearPropPreset {
  id: LinearPropPresetId
  label: string
  categories: readonly PropCategory[]
  propName: string
  categoryNames?: Readonly<Partial<Record<PropCategory, string>>>
  defaultSpacingMm: number
  sizeMm: PropV2['sizeMm']
  categorySizes?: Readonly<Partial<Record<PropCategory, PropV2['sizeMm']>>>
  layer: PropV2['layer']
  angleOffsetDeg: number
  defaultJitterMm: number
  defaultAngleJitterDeg: number
  scaleRange?: readonly [min: number, max: number]
  defaultGlow?: PropGlowV2
}

export const LINEAR_PROP_PRESETS: readonly LinearPropPreset[] = [
  {
    id: 'wooden-fence',
    label: '木栅栏',
    categories: ['wooden-fence'],
    propName: '木栅栏',
    defaultSpacingMm: 1500,
    sizeMm: { width: 1500, depth: 200, height: 1050 },
    layer: 'object',
    angleOffsetDeg: 0,
    defaultJitterMm: 0,
    defaultAngleJitterDeg: 0,
  },
  {
    id: 'stone-wall',
    label: '石矮墙',
    categories: ['stone-bench'],
    propName: '石矮墙',
    defaultSpacingMm: 1400,
    sizeMm: { width: 1400, depth: 360, height: 850 },
    layer: 'object',
    angleOffsetDeg: 0,
    defaultJitterMm: 0,
    defaultAngleJitterDeg: 0,
  },
  {
    id: 'bookshelf-row',
    label: '书架列',
    categories: ['tool-rack'],
    propName: '书架',
    defaultSpacingMm: 1250,
    sizeMm: { width: 1250, depth: 450, height: 1880 },
    layer: 'object',
    angleOffsetDeg: 0,
    defaultJitterMm: 0,
    defaultAngleJitterDeg: 0,
  },
  {
    id: 'pillar-row',
    label: '石柱列',
    categories: ['column-base'],
    propName: '石柱',
    defaultSpacingMm: 2400,
    sizeMm: { width: 900, depth: 900, height: 2600 },
    layer: 'object',
    angleOffsetDeg: 0,
    defaultJitterMm: 0,
    defaultAngleJitterDeg: 0,
  },
  {
    id: 'crate-line',
    label: '货箱堆',
    categories: ['crate', 'barrel', 'grain-sack'],
    propName: '货箱堆',
    categoryNames: { crate: '货箱', barrel: '木桶', 'grain-sack': '麻袋' },
    defaultSpacingMm: 950,
    sizeMm: { width: 720, depth: 560, height: 560 },
    categorySizes: {
      crate: { width: 780, depth: 580, height: 580 },
      barrel: { width: 640, depth: 640, height: 860 },
      'grain-sack': { width: 560, depth: 460, height: 480 },
    },
    layer: 'object',
    angleOffsetDeg: 0,
    defaultJitterMm: 120,
    defaultAngleJitterDeg: 18,
  },
  {
    id: 'torch-row',
    label: '火把列',
    categories: ['brazier'],
    propName: '火盆火把',
    defaultSpacingMm: 3000,
    sizeMm: { width: 650, depth: 650, height: 920 },
    layer: 'object',
    angleOffsetDeg: 0,
    defaultJitterMm: 0,
    defaultAngleJitterDeg: 0,
    defaultGlow: { color: '#ffa45b', radiusMm: 3200, intensity: 1, flicker: 0.14 },
  },
  {
    id: 'stalagmites',
    label: '石笋岩簇',
    categories: ['boulder', 'rubble-pile'],
    propName: '洞穴石笋',
    defaultSpacingMm: 1300,
    sizeMm: { width: 1150, depth: 900, height: 1150 },
    categorySizes: {
      boulder: { width: 1150, depth: 900, height: 1150 },
      'rubble-pile': { width: 1050, depth: 780, height: 420 },
    },
    layer: 'object',
    angleOffsetDeg: 0,
    defaultJitterMm: 220,
    defaultAngleJitterDeg: 180,
    scaleRange: [0.7, 1.25],
  },
  {
    id: 'hedge-row',
    label: '灌木树篱',
    categories: ['shrub', 'fern', 'grass-tuft'],
    propName: '树篱灌木',
    defaultSpacingMm: 950,
    sizeMm: { width: 1100, depth: 900, height: 760 },
    categorySizes: {
      shrub: { width: 1100, depth: 900, height: 760 },
      fern: { width: 720, depth: 650, height: 460 },
      'grass-tuft': { width: 480, depth: 420, height: 280 },
    },
    layer: 'object',
    angleOffsetDeg: 0,
    defaultJitterMm: 150,
    defaultAngleJitterDeg: 180,
  },
] as const

export interface LinearPropPlacementOptions {
  floorId: Id
  spacingMm?: number
  jitter?: boolean
  seed?: number
  visibility?: Visibility
  layerId?: Id
  packId?: string
  elevationMm?: number
}

interface ArcSample {
  point: PointMm
  tangentX: number
  tangentY: number
  normalX: number
  normalY: number
  headingDeg: number
}

function createMulberry32(seed: number): () => number {
  let state = (Number.isFinite(seed) ? seed : 0) >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let bits = Math.imul(state ^ (state >>> 15), state | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

function normalizeAngleDeg(angleDeg: number): number {
  return ((Math.round(angleDeg * 1000) % 360000) + 360000) % 360000 / 1000
}

function cleanPolyline(pointsMm: readonly PointMm[]): PointMm[] {
  const out: PointMm[] = []
  for (const pt of pointsMm) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue
    const prev = out[out.length - 1]
    if (prev && prev.x === pt.x && prev.y === pt.y) continue
    out.push({ x: pt.x, y: pt.y })
  }
  return out
}

function samplePolylineArcLength(points: readonly PointMm[], spacingMm: number): ArcSample[] {
  if (!points.length) return []
  if (points.length === 1) {
    return [{ point: points[0], tangentX: 1, tangentY: 0, normalX: 0, normalY: 1, headingDeg: 0 }]
  }

  const segments: { start: PointMm; end: PointMm; len: number; cumStart: number; tx: number; ty: number }[] = []
  let totalLength = 0
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]
    const end = points[i + 1]
    const dx = end.x - start.x
    const dy = end.y - start.y
    const len = Math.hypot(dx, dy)
    if (len <= 1e-6) continue
    segments.push({ start, end, len, cumStart: totalLength, tx: dx / len, ty: dy / len })
    totalLength += len
  }
  if (!segments.length) {
    return [{ point: points[0], tangentX: 1, tangentY: 0, normalX: 0, normalY: 1, headingDeg: 0 }]
  }

  const distances: number[] = []
  if (totalLength < spacingMm) {
    distances.push(totalLength / 2)
  } else {
    for (let d = spacingMm / 2; d <= totalLength - 1e-6; d += spacingMm) {
      distances.push(d)
    }
  }

  const samples: ArcSample[] = []
  let segIndex = 0
  for (const dist of distances) {
    while (segIndex < segments.length - 1 && dist > segments[segIndex].cumStart + segments[segIndex].len + 1e-6) {
      segIndex++
    }
    const seg = segments[segIndex]
    const t = Math.max(0, Math.min(1, (dist - seg.cumStart) / seg.len))
    const point = { x: seg.start.x + (seg.end.x - seg.start.x) * t, y: seg.start.y + (seg.end.y - seg.start.y) * t }
    const headingDeg = Math.atan2(seg.ty, seg.tx) * 180 / Math.PI
    samples.push({ point, tangentX: seg.tx, tangentY: seg.ty, normalX: -seg.ty, normalY: seg.tx, headingDeg })
  }
  return samples
}

export function getLinearPropPreset(presetId: LinearPropPresetId): LinearPropPreset {
  const preset = LINEAR_PROP_PRESETS.find(item => item.id === presetId)
  if (!preset) throw new RangeError(`Unknown linear prop preset: ${presetId}`)
  return preset
}

/** Plan deterministic, tangent-aligned prop placements along a polyline stroke. */
export function planLinearPropPlacements(
  pointsMm: readonly PointMm[],
  presetId: LinearPropPresetId,
  options: LinearPropPlacementOptions,
): Omit<PropV2, 'id'>[] {
  const preset = getLinearPropPreset(presetId)
  const spacingMm = Math.max(100, Math.round(options.spacingMm ?? preset.defaultSpacingMm))
  const points = cleanPolyline(pointsMm)
  const samples = samplePolylineArcLength(points, spacingMm)
  if (!samples.length) return []

  const applyJitter = options.jitter !== false
  const rng = createMulberry32(options.seed ?? 1)
  const elevationMm = Math.round(options.elevationMm ?? 0) + 0
  const visibility: Visibility = options.visibility ?? 'public'

  return samples.map((sample, index) => {
    const category = preset.categories[index % preset.categories.length]
    const size = preset.categorySizes?.[category] ?? preset.sizeMm
    const lateralOffset = applyJitter && preset.defaultJitterMm > 0 ? (rng() * 2 - 1) * preset.defaultJitterMm : 0
    const alongOffset = applyJitter && preset.defaultJitterMm > 0 ? (rng() * 2 - 1) * preset.defaultJitterMm * 0.25 : 0
    const angleJitter = applyJitter && preset.defaultAngleJitterDeg > 0 ? (rng() * 2 - 1) * preset.defaultAngleJitterDeg : 0
    const scale = applyJitter && preset.scaleRange
      ? Math.round((preset.scaleRange[0] + rng() * (preset.scaleRange[1] - preset.scaleRange[0])) * 1000) / 1000
      : undefined

    const x = Math.round(sample.point.x + sample.normalX * lateralOffset + sample.tangentX * alongOffset) + 0
    const y = Math.round(sample.point.y + sample.normalY * lateralOffset + sample.tangentY * alongOffset) + 0
    const rotationDeg = normalizeAngleDeg(sample.headingDeg + preset.angleOffsetDeg + angleJitter)

    return {
      floorId: options.floorId,
      ...(options.layerId !== undefined && { layerId: options.layerId }),
      ...(options.packId !== undefined && { packId: options.packId }),
      name: preset.categoryNames?.[category] ?? preset.propName,
      nameOrigin: 'generated' as const,
      category,
      positionMm: { x, y },
      elevationMm,
      supportElevationMm: elevationMm,
      rotationDeg,
      sizeMm: { ...size },
      ...(scale !== undefined && { scale }),
      layer: preset.layer,
      visibility,
      ...(preset.defaultGlow && { glow: { ...preset.defaultGlow } }),
    }
  })
}
