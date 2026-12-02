import { z } from 'zod'
import type { MapMood } from './map-mood.js'

export const explorationRoles = {
  entry: '出入口', watch: '值班室', storage: '储藏室', workshop: '工房', pump: '泵房',
  shrine: '祭室', archive: '档案室', junction: '交汇处', refuge: '藏身处', crypt: '墓室',
  gallery: '大厅', collapse: '塌方端', walkway: '步道', transfer: '转运台', 'mine-face': '采掘面',
} as const
export const explorationShapes = { stone: '砌石', cut: '切角砌石', round: '圆形砌体', cave: '天然洞室', open: '无墙平台' } as const
export const explorationPassages = { corridor: '砌石通廊', tunnel: '洞道', bridge: '桥', stairs: '台阶' } as const
export const explorationConditions = { open: '畅通', exposed: '暴露', wet: '湿滑', barred: '栅门', secret: '秘密入口', collapsed: '塌方阻断' } as const
export const explorationDirections = { north: '北', east: '东', south: '南', west: '西' } as const
export const explorationFinishes = { ink: '羊皮纸墨线', lit: '彩色与局部照明' } as const
export const explorationArtStyles = { original: '原画', handDrawn: '手绘', tea: '茶绘', lineArt: '线稿' } as const
export const explorationMoods = { auto: '按场景自动选择', damp: '冷湿', worked: '仍在使用', abandoned: '废弃' } as const
export const explorationSettings = { sewer: '下水道', mine: '矿井', dungeon: '地城' } as const
export const explorationAtmosphere = { damp: 'damp', worked: 'warm-lit', abandoned: 'abandoned' } as const satisfies
  Record<Exclude<keyof typeof explorationMoods, 'auto'>, MapMood>
export const EXPLORATION_LIMITS = Object.freeze({ spaces: 24, passages: 40, channels: 8, routePoints: 8, channelPoints: 24, outlinePoints: 256 })

const id = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,47}$/u, '编号在 1–48 字之间，可用字母、数字、下划线和连字符。')
const mm = z.number().int()
const point = z.object({ x: mm.min(0).max(120000), y: mm.min(0).max(120000) }).strict()
const idsOf = <T extends Record<string, string>>(choices: T) => Object.keys(choices) as (keyof T & string)[]
const side = z.enum(idsOf(explorationDirections))
const finish = z.enum(idsOf(explorationFinishes)).default('ink')
const style = z.enum(idsOf(explorationArtStyles))
const mood = z.enum(idsOf(explorationMoods)).default('auto')
const explanation = z.string().trim().min(1).max(160)
const outline = z.array(point).min(3).max(EXPLORATION_LIMITS.outlinePoints)
// Coordinate and collection limits also bound the number of native geometry and render records.
const sizes = { widthMm: mm.min(1800).max(32000).optional(), depthMm: mm.min(1800).max(32000).optional() }
export const explorationSpaceSchema = z.object({
  id, name: z.string().trim().min(1).max(100), role: z.enum(idsOf(explorationRoles)), at: point, ...sizes,
  shape: z.enum(idsOf(explorationShapes)).optional(), outlineMm: outline.optional(),
  elevationMm: mm.min(-12000).max(12000).default(0),
  clearSides: z.array(side).max(4).default([]),
  visibility: z.enum(['public', 'gm']).default('public'), pool: z.object({
    side, radiusMm: mm.min(300).max(7000), depthMm: mm.min(200).max(3000).default(600),
  }).strict().optional(),
  facing: side.optional(),
  entry: z.enum(['ladder', 'gate']).optional(),
}).strict()
export const explorationPassageSchema = z.object({
  id, from: id, to: id, kind: z.enum(idsOf(explorationPassages)), condition: z.enum(idsOf(explorationConditions)).default('open'),
  widthMm: mm.min(650).max(5200).optional(), fromSide: side.optional(), toSide: side.optional(),
  alignmentMm: mm.min(0).max(120000).optional(), deck: z.enum(['stone', 'timber']).default('stone'),
  outlineMm: outline.optional(), reason: explanation.optional(), keyAt: id.optional(),
  tunnelProfile: z.literal('natural').optional(),
  stairProfile: z.literal('cut-stone').optional(),
  via: z.array(point).max(EXPLORATION_LIMITS.routePoints).default([]),
}).strict()
const channelWidth = mm.min(650).max(12000)
export const explorationChannelSchema = z.object({
  id, points: z.array(point.extend({ widthMm: channelWidth.optional() })).min(2).max(EXPLORATION_LIMITS.channelPoints), widthMm: channelWidth,
  dropMm: mm.min(200).max(12000).default(1100),
}).strict()
const walkthrough = z.object({ id, name: z.string().trim().min(1).max(100), from: id, passages: z.array(id).min(1).max(EXPLORATION_LIMITS.passages),
  widthMm: mm.min(650).max(5200).default(1000), afterUnlock: z.array(id).min(1).max(EXPLORATION_LIMITS.passages).optional(),
}).strict()
const design = z.object({
  activity: explanation,
  requiredSpaces: z.array(id).min(1).max(EXPLORATION_LIMITS.spaces),
  walkthroughs: z.array(walkthrough).min(1).max(8),
  compare: z.array(z.object({ routes: z.tuple([id, id]), by: z.enum(['distance', 'width', 'movement', 'exposure', 'access']) }).strict()).max(6).default([]),
}).strict()
export const explorationRecipeSchema = z.object({
  kind: z.literal('exploration'), finish, mood, style: style.optional(),
  spaces: z.array(explorationSpaceSchema).min(1).max(EXPLORATION_LIMITS.spaces),
  passages: z.array(explorationPassageSchema).max(EXPLORATION_LIMITS.passages).default([]),
  channels: z.array(explorationChannelSchema).max(EXPLORATION_LIMITS.channels).default([]),
  design: design.optional(),
}).strict().superRefine((recipe, ctx) => {
  const reject = (path: (number | string)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  const spaces = new Map(recipe.spaces.map(row => [row.id, row]))
  const ids = [...recipe.spaces, ...recipe.passages, ...recipe.channels].map(row => row.id)
  if (ids.length !== new Set(ids).size) reject(['spaces'], '空间、通路和水道需要使用不同编号。')
  if (!recipe.spaces.some(row => row.visibility === 'public')) reject(['spaces'], '至少留出一个公开空间。')
  for (const [i, space] of recipe.spaces.entries()) {
    if (space.pool && !['cave', 'open'].includes(explorationSpaceShape(space))) {
      reject(['spaces', i, 'pool'], '下沉积水需要天然洞室或无墙地面。')
    }
  }
  for (const [i, passage] of recipe.passages.entries()) {
    const a = spaces.get(passage.from), b = spaces.get(passage.to), path = ['passages', i]
    if (!a || !b || a === b) { reject(path, '通路需要两个不同的有效空间。'); continue }
    if ((passage.kind === 'stairs') !== (a.elevationMm !== b.elevationMm)) reject(path, '两端高程不同时请使用台阶；台阶需要实际高差。')
    if (a.visibility !== b.visibility && passage.condition !== 'secret') reject(path, '公开空间接入秘密空间须选秘密入口。')
    if (passage.alignmentMm !== undefined && passage.via.length) reject(path, '直通对齐与弯路途经点只能选择一种。')
    if ((passage.kind === 'stairs' || passage.kind === 'bridge') && (passage.via.length || !['open', 'exposed', 'wet'].includes(passage.condition))) {
      reject(path, '桥和台阶使用直达通路；栅门、秘密入口和塌方可以放在接续的廊道或洞道。')
    }
    if (passage.outlineMm && (passage.kind === 'stairs' || passage.kind === 'bridge')) reject(path, '自定边界用于通廊和洞道。')
    if (passage.kind !== 'bridge' && passage.deck !== 'stone') reject(path, '桥面材料仅用于桥。')
    if (passage.kind !== 'tunnel' && passage.tunnelProfile) reject(path, '自然收放轮廓仅用于洞道。')
    if (passage.kind !== 'stairs' && passage.stairProfile) reject(path, '石阶铺装仅用于台阶。')
    if (passage.keyAt && (!recipe.design || passage.condition !== 'barred' || a.visibility !== 'public' || b.visibility !== 'public'
      || spaces.get(passage.keyAt)?.visibility !== 'public')) reject(path, '钥匙需放在公开空间，并对应设计中的一条公开锁闭通路。')
  }
  if (!recipe.design) return
  const links = new Map(recipe.passages.filter(link => link.condition !== 'secret' && spaces.get(link.from)?.visibility === 'public'
    && spaces.get(link.to)?.visibility === 'public').map(link => [link.id, link]))
  if (new Set(recipe.design.requiredSpaces).size !== recipe.design.requiredSpaces.length
    || recipe.design.requiredSpaces.some(key => spaces.get(key)?.visibility !== 'public')) reject(['design', 'requiredSpaces'], '必达空间须是不同的公开空间。')
  const endpoints = new Map<string, string>()
  for (const [i, route] of recipe.design.walkthroughs.entries()) {
    const path = ['design', 'walkthroughs', i], start = spaces.get(route.from), allowedLocks = new Set(route.afterUnlock ?? [])
    if (!start?.entry || start.visibility !== 'public') reject(path, '走查须从公开入口开始。')
    if (endpoints.has(route.id)) reject(path, '走查编号不能重复。')
    if (allowedLocks.size !== (route.afterUnlock?.length ?? 0) || [...allowedLocks].some(key => !links.get(key)?.keyAt || !route.passages.includes(key))) {
      reject(path, '走查只能打开该路线经过且有钥匙的公开栅门。')
    }
    let at = route.from
    const visited = new Set([at])
    for (const key of route.passages) {
      const link = links.get(key)
      const next = link?.from === at ? link.to : link?.to === at ? link.from : undefined
      if (!link || !next || visited.has(next) || link.condition === 'collapsed' || link.condition === 'barred' && !allowedLocks.has(key)) {
        reject(path, '走查须沿连续且可通行的公开空间展开，并避免折返。')
        break
      }
      visited.add(next)
      at = next
    }
    endpoints.set(route.id, `${route.from}/${at}`)
  }
  for (const [i, { routes: [a, b] }] of recipe.design.compare.entries()) {
    const first = recipe.design.walkthroughs.find(row => row.id === a), second = recipe.design.walkthroughs.find(row => row.id === b)
    if (!first || !second || endpoints.get(a) !== endpoints.get(b) || first.passages.join('/') === second.passages.join('/')) {
      reject(['design', 'compare', i], '对比须使用同起终点的两条不同路线。')
    }
  }
})
export const explorationBriefSchema = z.object({
  kind: z.literal('exploration-brief'), version: z.literal(1).default(1), setting: z.enum(idsOf(explorationSettings)),
  finish, mood, style: style.default('handDrawn'),
  alternateRoute: z.boolean().default(true), keyedShortcut: z.boolean().default(true), secretRoom: z.boolean().default(false),
  activity: explanation.optional(),
}).strict()
export type ExplorationBrief = z.infer<typeof explorationBriefSchema>
export type ExplorationRecipe = z.infer<typeof explorationRecipeSchema>
export type ExplorationDesign = NonNullable<ExplorationRecipe['design']>
export type ExplorationSpace = z.infer<typeof explorationSpaceSchema>
export type ExplorationPassage = z.infer<typeof explorationPassageSchema>
export type ExplorationDirection = z.infer<typeof side>
export type ExplorationPurpose = keyof typeof explorationRoles

export const explorationSpaceShape = (space: ExplorationSpace) => space.shape
  ?? (space.role === 'walkway' || space.role === 'transfer' ? 'open' : space.role === 'collapse' || space.role === 'mine-face' ? 'cave' : 'stone')

export function explorationMood(recipe: ExplorationRecipe) {
  if (recipe.mood !== 'auto') return recipe.mood
  if (recipe.channels.length || recipe.spaces.some(row => row.role === 'pump' || row.pool) || recipe.passages.some(row => row.condition === 'wet')) return 'damp'
  return recipe.spaces.some(row => row.shape === 'cave' || row.role === 'crypt' || row.role === 'collapse') ? 'abandoned' : 'worked'
}
