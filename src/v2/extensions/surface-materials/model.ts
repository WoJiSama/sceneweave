import { ARCHIVE_LIMITS, type CoreExtensionDescriptor } from '@sceneweave/core'
import { z } from 'zod'

export const SURFACE_MATERIALS_ID = 'surface-materials'
export const SURFACE_MATERIALS_VERSION = 1

export const ROAD_STYLES = ['auto', 'cobble', 'dirt', 'marble', 'dungeon', 'sandstone', 'planks'] as const
export const GRASS_STYLES = ['auto', 'meadow', 'wheat', 'snow', 'desert', 'volcanic', 'swamp'] as const
export const SURFACE_SLOTS = ['ground', 'road', 'wall', 'wood', 'roof'] as const

export type RoadStyle = typeof ROAD_STYLES[number]
export type GrassStyle = typeof GRASS_STYLES[number]
export type SurfaceSlot = typeof SURFACE_SLOTS[number]

type StyleRecipe = Readonly<{ label: string; tint?: string; roughness?: number }>

export const ROAD_STYLE_RECIPES: Readonly<Record<RoadStyle, StyleRecipe>> = {
  auto: { label: '默认' },
  cobble: { label: '石板路', tint: '#a8a298', roughness: 0.92 },
  dirt: { label: '泥土小径', tint: '#98704d', roughness: 0.96 },
  marble: { label: '大理石', tint: '#e5ded8', roughness: 0.26 },
  dungeon: { label: '地牢石砖', tint: '#696776', roughness: 0.87 },
  sandstone: { label: '荒漠砂岩', tint: '#cfad74', roughness: 0.85 },
  planks: { label: '木板栈道', tint: '#aa744b', roughness: 0.79 },
}

export const GRASS_STYLE_RECIPES: Readonly<Record<GrassStyle, StyleRecipe>> = {
  auto: { label: '默认' },
  meadow: { label: '翠绿草甸', tint: '#78ad54', roughness: 0.9 },
  wheat: { label: '金黄麦浪', tint: '#d6b75d', roughness: 0.93 },
  snow: { label: '凛冬积雪', tint: '#eaf1fb', roughness: 0.82 },
  desert: { label: '灼热黄沙', tint: '#dcaf69', roughness: 0.94 },
  volcanic: { label: '焦土火山', tint: '#4b4343', roughness: 0.98 },
  swamp: { label: '迷雾沼泽', tint: '#566849', roughness: 0.92 },
}

export const SURFACE_SLOT_LABELS: Readonly<Record<SurfaceSlot, string>> = {
  ground: '地表', road: '道路', wall: '墙体', wood: '木地板', roof: '屋顶',
}

const textureDataUrlSchema = z.string().refine(url => {
  const header = /^data:image\/(?:png|jpeg|webp);base64,/i.exec(url)
  if (!header) return false
  const length = url.length - header[0].length
  const padding = url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0
  return length > 0 && length % 4 === 0 && length * 3 / 4 - padding <= ARCHIVE_LIMITS.imageBytes
    && /^[A-Za-z0-9+/]+={0,2}$/.test(url.slice(header[0].length))
}, '贴图必须是 20 MiB 以内的内嵌 PNG、JPEG 或 WebP。')

const surfaceMaterialOverrideSchema = z.object({
  color: z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i)
    .transform(color => color.length === 4 ? '#' + [...color.slice(1)].map(digit => digit + digit).join('') : color)
    .optional(),
  textureDataUrl: textureDataUrlSchema.optional(),
  repeat: z.number().min(0.25).max(20).optional(),
  roughness: z.number().min(0).max(1).optional(),
})

export const surfaceMaterialsSchema = z.object({
  roadStyle: z.enum(ROAD_STYLES).default('auto'),
  grassStyle: z.enum(GRASS_STYLES).default('auto'),
  slots: z.partialRecord(z.enum(SURFACE_SLOTS), surfaceMaterialOverrideSchema).default(() => ({})),
})

export type SurfaceMaterialOverride = z.infer<typeof surfaceMaterialOverrideSchema>
export type SurfaceMaterialsState = z.infer<typeof surfaceMaterialsSchema>

export const surfaceMaterialsCore: CoreExtensionDescriptor<SurfaceMaterialsState> = {
  id: SURFACE_MATERIALS_ID,
  version: SURFACE_MATERIALS_VERSION,
  parse: raw => surfaceMaterialsSchema.parse(raw),
  // The registry passes parsed data. The schema keeps only the global surface settings and their allowed slot fields.
  filterForAudience: ({ roadStyle, grassStyle, slots }) => ({ roadStyle, grassStyle, slots }),
}
