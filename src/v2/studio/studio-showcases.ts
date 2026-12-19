export const showcaseGroups = ['精选', '街区建筑', '地形水域'] as const
export type ShowcaseGroup = typeof showcaseGroups[number]

export const showcases = [
  { key: 'fantasy', group: '精选', title: '余烬酒馆与旅舍', thumb: 'fantasy.webp', tags: ['奇幻室内', '暖光', '可剖切屋顶'] },
  { key: 'wilderness', group: '精选', title: '溪岸巡林补给站', thumb: 'wilderness.webp', tags: ['溪流木桥', '风动草甸', '体积雾'] },
  { key: 'ruins', group: '精选', title: '旧墓库', thumb: 'ruins.webp', tags: ['地下遗迹', '秘密藏室', '不透明遮罩'] },
  { key: 'cyberpunk-hub', group: '精选', title: '冷媒转运枢纽', thumb: 'cyberpunk.webp', tags: ['赛博朋克', '冷却液渠', '雨夜霓虹'] },
  { key: 'riverside-inn', group: '街区建筑', title: '河畔旅店', thumb: 'riverside-inn.webp', tags: ['跟画成品', '参考底图', '室内陈设'] },
  { key: 'amber-street', group: '街区建筑', title: '琥珀街', thumb: 'amber-street.webp', tags: ['30 米样板', '临街商铺', '摊位'] },
  { key: 'terraced', group: '街区建筑', title: '河畔街区', thumb: 'terraced.webp', tags: ['联排住宅', '86 间房', '沿河步道'] },
  { key: 'amber-town', group: '街区建筑', title: '琥珀镇', thumb: 'amber-town.webp', tags: ['300 米长街', '40 间房', '441 件摆件'] },
  { key: 'pine-crossing', group: '地形水域', title: '松崖渡口', thumb: 'pine-crossing.webp', tags: ['林间营火', '峡谷', '木桥'] },
  { key: 'five-banks', group: '地形水域', title: '晴岚河 · 一河五岸', thumb: 'five-banks.webp', tags: ['河床', '五种岸线', '浅滩'] },
  { key: 'valley', group: '地形水域', title: '山脊与谷地', thumb: 'valley.webp', tags: ['地形练习', '山脊', '缓坡'] },
  { key: 'lava', group: '地形水域', title: '黑岩弯 · 熔岩', thumb: 'lava.webp', tags: ['熔岩河', '岩岸', '流动效果'] },
] as const satisfies readonly {
  key: string
  group: ShowcaseGroup
  title: string
  thumb: string
  tags: readonly string[]
}[]

export type StarterShowcaseKey = typeof showcases[number]['key']

export function showcaseUrl(key: string) {
  return `${import.meta.env.BASE_URL}assets/home-scenes/projects/${key}.sceneweave2.zip`
}
