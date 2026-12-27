import { z } from 'zod'
import { assertSafeJsonKeys, freezeSnapshot } from './safe-json.js'

const detailLevel = z.enum(['off', 'reduced', 'full'])
const postFxSchema = z.strictObject({
  ao: z.boolean(),
  volumetrics: z.boolean(),
  bloom: z.boolean(),
  dof: z.boolean(),
  colorGrading: z.boolean(),
})
const detailSchema = z.strictObject({
  surfaceShader: z.boolean(),
  roofTiles: detailLevel,
  grass: detailLevel,
  edgeFoliage: z.boolean(),
  treeOverview: z.enum(['aggressive', 'standard', 'off']),
  waterDecorations: detailLevel,
  rockDetail: z.enum(['basic', 'standard', 'full']),
  resolutionCap: z.union([z.literal(0.75), z.literal(1), z.literal(1.5), z.literal(2)]),
})
const featureSchema = z.strictObject({
  motion: detailLevel,
  shadows: z.enum(['off', 'low', 'high']),
  localLights: z.enum(['off', 'low', 'full']),
  waterOptics: z.enum(['flat', 'refraction', 'full']),
  worldMedium: z.enum(['off', 'simple', 'full']),
  postFx: postFxSchema,
  detail: detailSchema,
})
const presetSchema = z.enum(['clay', 'draft', 'balanced', 'high'])
const overridesSchema = featureSchema.partial().extend({
  postFx: postFxSchema.partial().optional(),
  detail: detailSchema.partial().optional(),
})
const profileSchema = z.strictObject({
  preset: presetSchema,
  adaptiveFallback: z.boolean().optional(),
  overrides: overridesSchema.optional(),
})

export type RenderPresetId = z.infer<typeof presetSchema>
type FeatureValues = z.infer<typeof featureSchema>
export type RenderFeatures = Readonly<Omit<FeatureValues, 'postFx' | 'detail'> & {
  clay: boolean
  /** Derived from the preset. Explicitly assigned models always take priority. */
  automaticPropModels: boolean
  postFx: Readonly<FeatureValues['postFx']>
  detail: Readonly<FeatureValues['detail']>
}>
export type RenderFeatureOverrides = z.infer<typeof overridesSchema>
export type RenderProfilePreference = z.infer<typeof profileSchema>

const postFxOff = { ao: false, volumetrics: false, bloom: false, dof: false, colorGrading: false }
const draft: RenderFeatures = {
  clay: false,
  automaticPropModels: false,
  motion: 'off',
  shadows: 'off',
  localLights: 'off',
  waterOptics: 'flat',
  worldMedium: 'simple',
  postFx: postFxOff,
  detail: {
    surfaceShader: false,
    roofTiles: 'off',
    grass: 'off',
    edgeFoliage: false,
    treeOverview: 'aggressive',
    waterDecorations: 'off',
    rockDetail: 'basic',
    resolutionCap: 1,
  },
}

export const RENDER_PRESETS: Readonly<Record<RenderPresetId, RenderFeatures>> = freezeSnapshot({
  clay: {
    ...draft,
    clay: true,
    shadows: 'low',
    worldMedium: 'off',
    detail: { ...draft.detail, treeOverview: 'standard' },
  },
  draft,
  balanced: {
    ...draft,
    automaticPropModels: true,
    motion: 'reduced',
    shadows: 'low',
    localLights: 'low',
    detail: {
      surfaceShader: true,
      roofTiles: 'reduced',
      grass: 'reduced',
      edgeFoliage: true,
      treeOverview: 'standard',
      waterDecorations: 'reduced',
      rockDetail: 'standard',
      resolutionCap: 1,
    },
  },
  high: {
    clay: false,
    automaticPropModels: true,
    motion: 'full',
    shadows: 'high',
    localLights: 'full',
    waterOptics: 'full',
    worldMedium: 'full',
    postFx: { ao: true, volumetrics: true, bloom: true, dof: true, colorGrading: true },
    detail: {
      surfaceShader: true,
      roofTiles: 'full',
      grass: 'full',
      edgeFoliage: true,
      treeOverview: 'standard',
      waterDecorations: 'full',
      rockDetail: 'full',
      resolutionCap: 2,
    },
  },
})

export function parseRenderProfile(input: unknown): RenderProfilePreference | undefined {
  try {
    assertSafeJsonKeys(input)
  } catch {
    return undefined
  }
  const result = profileSchema.safeParse(input)
  if (!result.success) return undefined
  return { ...result.data, adaptiveFallback: result.data.adaptiveFallback ?? false }
}

function mergeDefined<T extends object>(base: T, overrides?: Partial<T>): T {
  const result = { ...base }
  for (const key of Object.keys(base) as (keyof T)[]) {
    const value = overrides?.[key]
    if (value !== undefined) result[key] = value
  }
  return result
}

export function resolveRenderFeatures(profile: RenderProfilePreference): RenderFeatures {
  const parsed = parseRenderProfile(profile)
  const base = RENDER_PRESETS[parsed?.preset ?? 'balanced']
  if (!parsed?.overrides) return base
  const { shadows, postFx, detail, ...overrides } = parsed.overrides
  const effectiveShadows = shadows ?? base.shadows
  if (base.clay) {
    return freezeSnapshot({
      ...base,
      shadows: effectiveShadows,
      detail: { ...base.detail, resolutionCap: detail?.resolutionCap ?? base.detail.resolutionCap },
    })
  }
  return freezeSnapshot({
    ...mergeDefined(base, overrides),
    shadows: effectiveShadows,
    postFx: mergeDefined(base.postFx, postFx),
    detail: mergeDefined(base.detail, detail),
  })
}

function diffFields<T extends object>(base: T, features: T): Partial<T> {
  const result: Partial<T> = {}
  for (const key of Object.keys(base) as (keyof T)[]) {
    if (base[key] !== features[key]) result[key] = features[key]
  }
  return result
}

export function diffRenderOverrides(preset: RenderPresetId, features: RenderFeatures): RenderFeatureOverrides {
  const { clay: _baseClay, automaticPropModels: _baseModels, detail: baseDetail, postFx: basePostFx, ...base } = RENDER_PRESETS[preset]
  const { clay: _clay, automaticPropModels: _models, detail, postFx, ...values } = features
  if (preset === 'clay') {
    return {
      ...(base.shadows !== values.shadows && { shadows: values.shadows }),
      ...(baseDetail.resolutionCap !== detail.resolutionCap && { detail: { resolutionCap: detail.resolutionCap } }),
    }
  }
  const detailDiff = diffFields(baseDetail, detail)
  const postFxDiff = diffFields(basePostFx, postFx)
  return {
    ...diffFields(base, values),
    ...(Object.keys(detailDiff).length && { detail: detailDiff }),
    ...(Object.keys(postFxDiff).length && { postFx: postFxDiff }),
  }
}

export function createExportRenderFeatures(): RenderFeatures {
  return exportRenderFeatures
}

const exportRenderFeatures: RenderFeatures = freezeSnapshot({ ...RENDER_PRESETS.high, motion: 'off' })
