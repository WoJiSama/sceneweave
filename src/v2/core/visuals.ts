import { z } from 'zod'
import type { EnvironmentV2 } from './world.js'

// Percentages are relative to the map's own lights, weather and per-surface settings.
// Angles are offsets, so switching time of day never overwrites a manual adjustment.
export const visualRanges = {
  focus: { blur: [0, 100], distance: [35, 180], width: [2, 65] },
  color: { exposure: [35, 200], warmth: [-100, 100], saturation: [0, 200], contrast: [50, 150], glow: [0, 100] },
  light: { minute: [-1, 1439], sun: [0, 250], fill: [0, 200], shadow: [0, 100], canopy: [0, 100], azimuth: [-180, 180], elevation: [-75, 75], lamps: [0, 300] },
  surface: { roughness: [10, 160], relief: [0, 200], wet: [0, 100], drying: [0, 100] },
  air: { haze: [0, 250], mist: [0, 160], shafts: [0, 100], clouds: [0, 100], drift: [0, 200] },
  wind: { strength: [0, 200], angle: [-180, 180], sway: [0, 100], motes: [0, 100] },
  motion: { water: [0, 200], props: [0, 200] },
} as const

export type VisualModule = keyof typeof visualRanges
type Values = { [K in VisualModule]: { -readonly [P in keyof typeof visualRanges[K]]: number } }
export type Visuals3D = { [K in VisualModule]?: Partial<Values[K]> & { enabled?: boolean } }

function moduleSchema(ranges: Record<string, readonly [number, number]>) {
  return z.strictObject({
    enabled: z.boolean().optional(),
    ...Object.fromEntries(Object.entries(ranges).map(([key, [min, max]]) => [key, z.int().min(min).max(max).optional()])),
  }).optional()
}

export const visualsSchema: z.ZodType<Visuals3D> = z.strictObject(Object.fromEntries(
  Object.entries(visualRanges).map(([key, ranges]) => [key, moduleSchema(ranges)]),
))

/** Only authored overrides are serialized. Resolve all modules from one snapshot. */
export function resolveVisuals(environment: Pick<EnvironmentV2, 'weather' | 'visuals3D'>, includeDisabled = false): Values {
  const { visuals3D: edits, weather } = environment
  function values<K extends VisualModule>(key: K, base: Values[K]): Values[K] {
    const patch = edits?.[key]
    if (!patch || (!includeDisabled && patch.enabled === false)) return base
    const parameters: Partial<Values[K]> = patch
    for (const field in base) base[field] = parameters[field] ?? base[field]
    return base
  }
  return {
    focus: values('focus', { blur: 0, distance: 100, width: 14 }),
    color: values('color', { exposure: 100, warmth: 0, saturation: 100, contrast: 100, glow: 0 }),
    light: values('light', { minute: -1, sun: 100, fill: 100, shadow: 100, canopy: 100, azimuth: 0, elevation: 0, lamps: 100 }),
    surface: values('surface', { roughness: 100, relief: 100, wet: 0, drying: 100 }),
    air: values('air', { haze: 100, mist: weather === 'fog' ? 100 : 0, shafts: 0, clouds: 0, drift: 100 }),
    wind: values('wind', { strength: 100, angle: 0, sway: 0, motes: 0 }),
    motion: values('motion', { water: 100, props: 100 }),
  }
}

/** An explicit reset removes just this module, including its bypass state. */
export function patchVisualModule<K extends VisualModule>(current: Visuals3D | undefined, key: K, patch: Visuals3D[K] | null): Visuals3D | undefined {
  const next = { ...current }
  if (patch) next[key] = { ...current?.[key], ...patch }
  else delete next[key]
  return Object.keys(next).length ? next : undefined
}
