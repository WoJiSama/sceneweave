import { CREATION_THEME_LABELS, type CreationThemeId } from './pack-registry.js'

export const showcaseGroups = ['精选', '经典', '主题对照', '街区建筑', '地形水域'] as const
export type ShowcaseGroup = typeof showcaseGroups[number]

export const showcases = [
  { key: 'sky-island', group: '精选', title: '云境浮空城', thumb: 'sky-island.webp', tags: ['镜湖飞瀑', '云上市集', '蓝顶城堡'] },
  { key: 'atlantis', group: '精选', title: '碧海亚特兰蒂斯', thumb: 'atlantis.webp', tags: ['海底穹顶', '樱花广场', '玻璃长廊'] },
  { key: 'cliff-fortress', group: '精选', title: '长夜海门 · 雾岭崖堡', thumb: 'cliff-fortress.webp', tags: ['海门灯火', '双层酒馆', '暗门密室'] },
  { key: 'canyon-city', group: '精选', title: '千仞崖城', thumb: 'canyon-city.webp', tags: ['赤岩绝壁', '悬空楼阁', '云上冠城'] },
  { key: 'fantasy', group: '经典', title: '余烬酒馆与旅舍', thumb: 'fantasy.webp', tags: ['奇幻室内', '暖光', '可剖切屋顶'] },
  { key: 'wilderness', group: '经典', title: '溪岸巡林补给站', thumb: 'wilderness.webp', tags: ['溪流木桥', '风动草甸', '体积雾'] },
  { key: 'ruins', group: '经典', title: '旧墓库', thumb: 'ruins.webp', tags: ['地下遗迹', '秘密藏室', '不透明遮罩'] },
  { key: 'terraced', group: '经典', title: '河畔街区', thumb: 'terraced.webp', tags: ['沿河小镇', '联排住宅', '86 间房'] },
  { key: 'riverside-inn', group: '街区建筑', title: '河畔旅店', thumb: 'riverside-inn.webp', tags: ['跟画成品', '参考底图', '室内陈设'] },
  { key: 'amber-street', group: '街区建筑', title: '琥珀街', thumb: 'amber-street.webp', tags: ['30 米样板', '临街商铺', '摊位'] },
  { key: 'amber-town', group: '街区建筑', title: '琥珀镇', thumb: 'amber-town.webp', tags: ['300 米长街', '40 间房', '441 件摆件'] },
  { key: 'riverside-medieval', group: '主题对照', title: `河湾街 · ${CREATION_THEME_LABELS['fantasy-medieval']}`, thumb: 'riverside-medieval.webp', tags: ['石巷', '木梁店铺', '余烬酒馆'] },
  { key: 'riverside-fairytale', group: '主题对照', title: `河湾街 · ${CREATION_THEME_LABELS['fairytale-riverside']}`, thumb: 'riverside-fairytale.webp', tags: ['蓝顶石塔', '彩树', '松果面包房'] },
  { key: 'riverside-modern', group: '主题对照', title: `河湾街 · ${CREATION_THEME_LABELS['modern-urban']}`, thumb: 'riverside-modern.webp', tags: ['滨水街区', '红湾桥', '转角书店'] },
  // Old bookmarks still open this scene without advertising it as a new-map template.
  { key: 'cyberpunk-hub', group: null, title: '冷媒转运枢纽', thumb: 'cyberpunk.webp', tags: ['赛博朋克', '冷却液渠', '雨夜霓虹'] },
  { key: 'pine-crossing', group: '地形水域', title: '松崖渡口', thumb: 'pine-crossing.webp', tags: ['林间营火', '峡谷', '木桥'] },
  { key: 'five-banks', group: '地形水域', title: '晴岚河 · 一河五岸', thumb: 'five-banks.webp', tags: ['河床', '五种岸线', '浅滩'] },
  { key: 'valley', group: '地形水域', title: '山脊与谷地', thumb: 'valley.webp', tags: ['地形练习', '山脊', '缓坡'] },
  { key: 'lava', group: '地形水域', title: '黑岩弯 · 熔岩', thumb: 'lava.webp', tags: ['熔岩河', '岩岸', '流动效果'] },
] as const satisfies readonly {
  key: string
  group: ShowcaseGroup | null
  title: string
  thumb: string
  tags: readonly string[]
}[]

export type StarterShowcaseKey = typeof showcases[number]['key']

export const showcaseCover = {
  scene: showcases[0],
  plan: { file: 'sky-island-plan.webp', alt: '云境浮空城的俯视地图' },
  view: { file: 'sky-island-view.webp', alt: '从镜湖望向飞瀑与云上的蓝顶城堡' },
}

export const riversideShowcaseThemes: Partial<Record<StarterShowcaseKey, CreationThemeId>> = {
  'riverside-medieval': 'fantasy-medieval',
  'riverside-fairytale': 'fairytale-riverside',
  'riverside-modern': 'modern-urban',
}

export function showcaseUrl(key: StarterShowcaseKey) {
  const compact = key === 'fantasy' || key === 'wilderness' || key === 'ruins'
  return `${import.meta.env.BASE_URL}assets/home-scenes/${compact ? 'web/' : ''}projects/${key}.sceneweave2.zip`
}

export interface ShowcaseProgress {
  name: string
  received: number
  total?: number
  complete?: boolean
}

export async function readShowcaseBytes(response: Response, maxBytes: number, name: string,
  report?: (progress: ShowcaseProgress) => void) {
  // Fetch decodes compressed HTTP bodies, but Content-Length counts encoded bytes.
  const encoding = response.headers.get('Content-Encoding')
  const length = Number(response.headers.get('Content-Length'))
  const total = (!encoding || encoding.toLowerCase() === 'identity') && Number.isSafeInteger(length) && length > 0
    ? length : undefined
  const tooLarge = () => new Error(`ZIP 工程包大小超出 ${maxBytes / 1024 / 1024} MiB。`)
  if (total && total > maxBytes) {
    await response.body?.cancel()
    throw tooLarge()
  }
  report?.({ name, received: 0, total })
  let received = 0
  let update: ReturnType<typeof setTimeout> | undefined
  const stream = response.body && typeof TransformStream !== 'undefined'
    ? response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          received += chunk.byteLength
          if (received > maxBytes) throw tooLarge()
          if (total && received > total) throw new Error('示范场景大小与下载信息不符，请重试。')
          // Coalesce packets, including the last burst before a network stall.
          if (report && update === undefined) {
            update = setTimeout(() => {
              update = undefined
              report({ name, received, total })
            }, 100)
          }
          controller.enqueue(chunk)
        },
      }))
    : null
  const buffer = await (stream ? new Response(stream) : response).arrayBuffer()
    .finally(() => clearTimeout(update))
  const bytes = new Uint8Array(buffer)
  if (bytes.length > maxBytes) throw tooLarge()
  if (!bytes.length || (total && bytes.length !== total)) throw new Error('示范场景下载不完整，请重试。')
  report?.({ name, received: bytes.length, total: bytes.length, complete: true })
  return bytes
}
