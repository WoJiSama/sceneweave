import { ARCHIVE_LIMITS, NATURAL_SEASONS, pointInPolygonMm, type CoreExtensionDescriptor, type WorldViewV2 } from '@sceneweave/core'
import { z } from 'zod'

const seasonSchema = z.enum(NATURAL_SEASONS)
const skyEffectSchema = z.enum(['auto', 'aurora', 'galaxy', 'bloodmoon', 'storm'])
const propMotionSchema = z.enum(['none', 'spin', 'float', 'sway', 'patrol', 'pulse'])
const propIdSchema = z.string().min(1).refine(id => !['__proto__', 'constructor', 'prototype'].includes(id))

export const weatherConfigSchema = z.object({
  enabled: z.boolean(),
  type: z.enum(['rain', 'snow', 'embers', 'spores']),
  color: z.string().trim().min(1),
  density: z.number().min(0).max(3),
  speed: z.number().min(-3).max(3),
  size: z.number().min(0.4).max(3),
  windX: z.number(),
  windZ: z.number(),
  opacity: z.number().min(0).max(1),
  fogDensity: z.number().min(0).max(0.08),
  fogColor: z.string().trim().min(1),
})

export const panoramaDataUrlSchema = z.string().refine(url => {
  const prefix = /^data:image\/(?:png|jpeg|webp);base64,/i.exec(url)
  if (!prefix) return false
  const payload = url.slice(prefix[0].length)
  const padding = payload.endsWith('==') ? 2 : Number(payload.endsWith('='))
  const remainder = payload.length % 4
  return payload.length > 0 && remainder !== 1 && (!padding || remainder === 0)
    && Math.floor(payload.length * 3 / 4) - padding <= ARCHIVE_LIMITS.imageBytes
    && /^[A-Za-z0-9+/]+={0,2}$/.test(payload)
}, 'Expected a base64 PNG, JPEG, or WebP panorama of up to 20 MiB')

export const atmospherePlusSchema = z.object({
  season: seasonSchema.default('spring'),
  skyEffect: skyEffectSchema.default('auto'),
  skyTextureDataUrl: panoramaDataUrlSchema.optional(),
  skyTextureAssetId: z.string().min(1).optional(),
  weatherConfig: weatherConfigSchema.optional(),
  propMotions: z.record(propIdSchema, propMotionSchema).default({}),
  propClips: z.record(propIdSchema, z.string().trim().min(1)).default({}),
})

export type AtmospherePlusState = z.infer<typeof atmospherePlusSchema>
export type WeatherConfig = z.infer<typeof weatherConfigSchema>
export type Season = AtmospherePlusState['season']
export type SkyEffect = AtmospherePlusState['skyEffect']
export type PropMotion = z.infer<typeof propMotionSchema>

export const SEASON_LABELS: Readonly<Record<Season, string>> = { spring: '春', summer: '夏', autumn: '秋', winter: '冬', blight: '枯萎' }

export function activeFloorSeason(view: WorldViewV2): Season | undefined {
  const nature = view.floor.nature
  if (nature && nature.enabled !== false) return nature.season
}
export const SKY_EFFECT_LABELS: Readonly<Record<SkyEffect, string>> = {
  auto: '自动', aurora: '极光', galaxy: '银河', bloodmoon: '血月', storm: '风暴',
}
export const PROP_MOTION_LABELS: Readonly<Record<PropMotion, string>> = {
  none: '无', spin: '自转', float: '悬浮', sway: '摇曳', patrol: '巡逻', pulse: '脉冲',
}

export const DEFAULT_WEATHER_CONFIG: Readonly<WeatherConfig> = {
  enabled: true, type: 'rain', color: '#abc9e5', density: 1, speed: 1, size: 1,
  windX: 0.5, windZ: 0, opacity: 0.65, fogDensity: 0, fogColor: '#b7c3c9',
}

export const WEATHER_PRESETS = {
  bloodRain: {
    enabled: true, type: 'rain', color: '#e2384c', density: 2.1, speed: 1.6, size: 1.2,
    windX: 1.3, windZ: 0.35, opacity: 0.8, fogDensity: 0.024, fogColor: '#672a39',
  },
  reverseSnow: {
    enabled: true, type: 'snow', color: '#e5f4ff', density: 1.5, speed: -0.65, size: 1.15,
    windX: 0.25, windZ: -0.15, opacity: 0.85, fogDensity: 0.012, fogColor: '#b5cbdc',
  },
  ashEmbers: {
    enabled: true, type: 'embers', color: '#ff914a', density: 0.8, speed: -0.35, size: 0.85,
    windX: 0.65, windZ: 0.45, opacity: 0.75, fogDensity: 0.018, fogColor: '#6c594f',
  },
  toxicSpores: {
    enabled: true, type: 'spores', color: '#bce568', density: 1.15, speed: -0.2, size: 1.4,
    windX: -0.2, windZ: 0.3, opacity: 0.68, fogDensity: 0.035, fogColor: '#60794d',
  },
} as const satisfies Record<string, Readonly<WeatherConfig>>

export const atmospherePlusCore = {
  id: 'atmosphere-plus',
  version: 1,
  parse: (raw: unknown) => atmospherePlusSchema.parse(raw),
  publishedImageIds: state => state.skyTextureAssetId ? [state.skyTextureAssetId] : [],
  filterForAudience(state, { audience, doc, imageDataUrl }) {
    if (audience === 'gm') return state

    const { season, skyEffect, skyTextureDataUrl, skyTextureAssetId, weatherConfig, propMotions, propClips } = state
    const privateRooms = doc.rooms.filter(room => room.visibility !== 'public')
    const privateRoomIds = new Set(privateRooms.map(room => room.id))
    const motions: AtmospherePlusState['propMotions'] = {}
    const clips: AtmospherePlusState['propClips'] = {}
    for (const prop of doc.props) {
      if (prop.visibility !== 'public') continue
      const hasMotion = Object.hasOwn(propMotions, prop.id)
      const hasClip = Object.hasOwn(propClips, prop.id)
      if (!hasMotion && !hasClip) continue
      if (prop.roomId !== undefined && privateRoomIds.has(prop.roomId)) continue
      if (privateRooms.some(room => room.floorId === prop.floorId && pointInPolygonMm(prop.positionMm, room.polygonMm))) continue
      if (hasMotion) motions[prop.id] = propMotions[prop.id]
      if (hasClip) clips[prop.id] = propClips[prop.id]
    }

    // A panorama explicitly publishes its image even when no visible entity references the same asset.
    const asset = skyTextureAssetId !== undefined && Object.hasOwn(doc.assets, skyTextureAssetId)
      ? doc.assets[skyTextureAssetId] : undefined
    const embeddedPanorama = !skyTextureDataUrl && skyTextureAssetId && asset?.mimeType !== 'model/gltf-binary'
      ? panoramaDataUrlSchema.safeParse(asset?.dataUrl ?? imageDataUrl?.(skyTextureAssetId)) : undefined
    const panorama = skyTextureDataUrl ?? (embeddedPanorama?.success ? embeddedPanorama.data : undefined)
    return {
      season, skyEffect,
      ...(panorama !== undefined && { skyTextureDataUrl: panorama }),
      ...(skyTextureAssetId !== undefined && { skyTextureAssetId }),
      ...(weatherConfig !== undefined && { weatherConfig }),
      propMotions: motions, propClips: clips,
    }
  },
} satisfies CoreExtensionDescriptor<AtmospherePlusState>
