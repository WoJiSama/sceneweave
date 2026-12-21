import { FANTASY_PROP_LABELS, getPackPropLabel, type PropCategory, type PropModuleKindV2 } from '@sceneweave/core'
import type { PropCatalogItem } from './studio-types.js'

export type PropCatalogGroup = PropCatalogItem['group']

export const PROP_GROUP_LABELS: Record<PropCatalogItem['group'], string> = {
  interior: '家具室内',
  nature: '自然植被',
  camp: '营地路桥',
  ruins: '遗迹仪式',
  lights: '灯光与火源',
}

export const PROP_MODULE_LABELS: Readonly<Record<PropModuleKindV2, string>> = {
  counter: '吧台', bookcase: '书架', shelf: '货架', table: '长桌', fence: '围栏', stall: '摊位',
  lamp: '两用路灯', sign: '挂招牌', flag: '挂旗', 'flower-box': '壁挂花箱',
}

const module = (moduleKind: PropModuleKindV2, width: number, depth: number, height: number, group: PropCatalogGroup = 'interior'): PropCatalogItem => ({
  category: 'generic', moduleKind, label: PROP_MODULE_LABELS[moduleKind], group, keywords: [moduleKind, '施工', '模块'],
  defaultSizeMm: { width, depth, height }, layer: 'object',
})

export const PROP_MODULE_PRESETS: readonly PropCatalogItem[] = [
  module('counter', 1500, 600, 1040), module('bookcase', 1150, 420, 1880), module('shelf', 1250, 530, 1580),
  module('table', 1750, 740, 760), module('fence', 1800, 175, 980, 'camp'), module('stall', 1800, 880, 2140),
  module('lamp', 510, 400, 2500, 'lights'), module('sign', 760, 140, 470, 'camp'), module('flag', 810, 185, 1050, 'camp'),
  module('flower-box', 940, 320, 390, 'nature'),
]

export const PROP_CATALOG: readonly PropCatalogItem[] = [
  {
    category: 'trestle-table', label: '木架长桌', group: 'interior', keywords: ['餐桌', '宴席', '酒馆'],
    defaultSizeMm: { width: 1800, depth: 800, height: 760 }, layer: 'object',
  },
  {
    category: 'watch-table', label: '值勤桌', group: 'interior', keywords: ['岗哨', '书桌', '守卫'],
    defaultSizeMm: { width: 1100, depth: 650, height: 780 }, layer: 'object',
  },
  {
    category: 'wooden-bench', label: '木长凳', group: 'interior', keywords: ['座椅', '长椅', '酒馆'],
    defaultSizeMm: { width: 1500, depth: 380, height: 450 }, layer: 'object',
  },
  {
    category: 'stool', label: '圆木凳', group: 'interior', keywords: ['座椅', '吧凳', '圆凳'],
    defaultSizeMm: { width: 400, depth: 400, height: 460 }, layer: 'object',
  },
  {
    category: 'counter-kitchen', label: '厨房备餐台', group: 'interior', keywords: ['柜台', '吧台', '料理台'],
    defaultSizeMm: { width: 1800, depth: 650, height: 900 }, layer: 'object',
  },
  {
    category: 'stove-masonry', label: '砖石炉灶', group: 'interior', keywords: ['厨房', '灶台', '壁炉'],
    defaultSizeMm: { width: 1200, depth: 850, height: 1100 }, layer: 'object',
  },
  {
    category: 'bed', label: '旅店单人床', group: 'interior', keywords: ['卧室', '床铺', '旅舍'],
    defaultSizeMm: { width: 950, depth: 2050, height: 800 }, layer: 'object',
  },
  {
    category: 'barrel', label: '封口木桶', group: 'interior', keywords: ['酒桶', '储物', '仓库'],
    defaultSizeMm: { width: 650, depth: 650, height: 900 }, layer: 'object',
  },
  {
    category: 'open-cask', label: '敞口木桶', group: 'interior', keywords: ['水桶', '开盖', '储物'],
    defaultSizeMm: { width: 680, depth: 680, height: 720 }, layer: 'object',
  },
  {
    category: 'crate', label: '板条货箱', group: 'interior', keywords: ['木箱', '货物', '仓库'],
    defaultSizeMm: { width: 850, depth: 650, height: 620 }, layer: 'object',
  },
  {
    category: 'grain-sack', label: '谷物麻袋', group: 'interior', keywords: ['粮食', '面粉', '补给'],
    defaultSizeMm: { width: 630, depth: 450, height: 470 }, layer: 'object',
  },
  {
    category: 'cauldron', label: '铸铁大锅', group: 'interior', keywords: ['汤锅', '坩埚', '厨房'],
    defaultSizeMm: { width: 650, depth: 650, height: 530 }, layer: 'object',
  },
  {
    category: 'market-stall', label: '布篷市集摊位', group: 'interior', keywords: ['集市', '商铺', '货摊'],
    defaultSizeMm: { width: 2000, depth: 1300, height: 2300 }, layer: 'object',
  },
  {
    category: 'anvil', label: '铁匠铁砧', group: 'interior', keywords: ['锻打', '铁匠铺', '工坊'],
    defaultSizeMm: { width: 730, depth: 470, height: 850 }, layer: 'object',
  },
  {
    category: 'forge', label: '铁匠锻炉', group: 'interior', keywords: ['熔炉', '锻造', '工坊'],
    defaultSizeMm: { width: 1350, depth: 950, height: 1500 }, layer: 'object',
  },
  {
    category: 'tool-rack', label: '木制工具架', group: 'interior', keywords: ['置物架', '器械', '工坊'],
    defaultSizeMm: { width: 1000, depth: 380, height: 1600 }, layer: 'object',
  },
  {
    category: 'tableware', label: '杯盘餐具', group: 'interior', keywords: ['碗碟', '餐盘', '酒杯'],
    defaultSizeMm: { width: 420, depth: 300, height: 140 }, layer: 'object',
  },
  {
    category: 'generic', label: '通用方形摆件', group: 'interior', keywords: ['自定义', '占位', '方块'],
    defaultSizeMm: { width: 600, depth: 600, height: 600 }, layer: 'object',
  },
  {
    category: 'pine-tree', label: '针叶松树', group: 'nature', keywords: ['松林', '常绿', '树冠'],
    defaultSizeMm: { width: 2300, depth: 2200, height: 5200 }, layer: 'canopy',
  },
  {
    category: 'broadleaf-tree', label: '阔叶乔木', group: 'nature', keywords: ['树木', '橡树', '树荫'],
    defaultSizeMm: { width: 3500, depth: 3200, height: 5600 }, layer: 'canopy',
  },
  {
    category: 'willow-tree', label: '溪边垂柳', group: 'nature', keywords: ['柳树', '河岸', '树冠'],
    defaultSizeMm: { width: 3600, depth: 3400, height: 4800 }, layer: 'canopy',
  },
  {
    category: 'dead-tree', label: '枯立树', group: 'nature', keywords: ['枯树', '枯枝', '荒野'],
    defaultSizeMm: { width: 1900, depth: 1500, height: 3800 }, layer: 'canopy',
  },
  {
    category: 'shrub', label: '林间灌木丛', group: 'nature', keywords: ['灌木', '矮树', '绿篱'],
    defaultSizeMm: { width: 1200, depth: 950, height: 770 }, layer: 'object',
  },
  {
    category: 'fern', label: '林下蕨丛', group: 'nature', keywords: ['蕨类', '地被', '林下'],
    defaultSizeMm: { width: 700, depth: 650, height: 460 }, layer: 'ground',
  },
  {
    category: 'grass-tuft', label: '野草簇', group: 'nature', keywords: ['草丛', '地被', '草地'],
    defaultSizeMm: { width: 440, depth: 380, height: 260 }, layer: 'ground',
  },
  {
    category: 'flower-patch', label: '野花小簇', group: 'nature', keywords: ['花丛', '地被', '山花'],
    defaultSizeMm: { width: 620, depth: 480, height: 310 }, layer: 'ground',
  },
  {
    category: 'boulder', label: '苔痕巨石', group: 'nature', keywords: ['岩石', '石块', '障碍物'],
    defaultSizeMm: { width: 1450, depth: 1050, height: 900 }, layer: 'object',
  },
  {
    category: 'fallen-log', label: '林间倒木', group: 'nature', keywords: ['树干', '原木', '倒树'],
    defaultSizeMm: { width: 2250, depth: 530, height: 480 }, layer: 'object',
  },
  {
    category: 'tent', label: '双人帆布帐篷', group: 'camp', keywords: ['露营', '营帐', '营地'],
    defaultSizeMm: { width: 2200, depth: 1700, height: 1450 }, layer: 'object',
  },
  {
    category: 'bedroll', label: '铺开的行军睡卷', group: 'camp', keywords: ['睡袋', '铺盖', '露营'],
    defaultSizeMm: { width: 720, depth: 1850, height: 160 }, layer: 'ground',
  },
  {
    category: 'trail-sign', label: '木桩指路牌', group: 'camp', keywords: ['路标', '指示牌', '岔路'],
    defaultSizeMm: { width: 740, depth: 240, height: 1700 }, layer: 'object',
  },
  {
    category: 'rucksack', label: '巡林行囊', group: 'camp', keywords: ['背包', '补给', '旅人'],
    defaultSizeMm: { width: 470, depth: 330, height: 520 }, layer: 'object',
  },
  {
    category: 'map-roll', label: '卷起的行路图', group: 'camp', keywords: ['地图', '卷轴', '导航'],
    defaultSizeMm: { width: 400, depth: 180, height: 110 }, layer: 'object',
  },
  {
    category: 'bridge-rail', label: '木桥护栏', group: 'camp', keywords: ['栏杆', '栈桥', '围栏'],
    defaultSizeMm: { width: 1600, depth: 160, height: 950 }, layer: 'object',
  },
  {
    category: 'sarcophagus', label: '雕纹石棺', group: 'ruins', keywords: ['棺椁', '墓室', '墓葬'],
    defaultSizeMm: { width: 970, depth: 2180, height: 870 }, layer: 'object',
  },
  {
    category: 'grave-slab', label: '墓铭石板', group: 'ruins', keywords: ['墓碑', '铭文', '墓地'],
    defaultSizeMm: { width: 850, depth: 1700, height: 140 }, layer: 'ground',
  },
  {
    category: 'broken-statue', label: '残破石像', group: 'ruins', keywords: ['雕塑', '守护像', '遗迹'],
    defaultSizeMm: { width: 950, depth: 780, height: 1550 }, layer: 'object',
  },
  {
    category: 'stone-altar', label: '仪式石祭坛', group: 'ruins', keywords: ['祭台', '供桌', '神殿'],
    defaultSizeMm: { width: 1450, depth: 880, height: 1050 }, layer: 'object',
  },
  {
    category: 'burial-urn', label: '墓葬陶瓮', group: 'ruins', keywords: ['骨灰罐', '陪葬', '陶罐'],
    defaultSizeMm: { width: 390, depth: 390, height: 650 }, layer: 'object',
  },
  {
    category: 'ceremony-basin', label: '仪式石盆', group: 'ruins', keywords: ['祭仪', '净手池', '水盆'],
    defaultSizeMm: { width: 790, depth: 790, height: 830 }, layer: 'object',
  },
  {
    category: 'column-base', label: '断柱基座', group: 'ruins', keywords: ['柱础', '石柱', '废墟'],
    defaultSizeMm: { width: 900, depth: 900, height: 680 }, layer: 'object',
  },
  {
    category: 'fallen-column', label: '倒塌石柱', group: 'ruins', keywords: ['断柱', '石柱', '废墟'],
    defaultSizeMm: { width: 2400, depth: 820, height: 740 }, layer: 'object',
  },
  {
    category: 'stone-bench', label: '石制长椅', group: 'ruins', keywords: ['石凳', '座椅', '神殿'],
    defaultSizeMm: { width: 1400, depth: 470, height: 530 }, layer: 'object',
  },
  {
    category: 'rubble-pile', label: '碎石瓦砾堆', group: 'ruins', keywords: ['废墟', '石块', '坍塌'],
    defaultSizeMm: { width: 1200, depth: 850, height: 410 }, layer: 'ground',
  },
  {
    category: 'iron-cage', label: '锻铁囚笼', group: 'ruins', keywords: ['铁笼', '地牢', '监牢'],
    defaultSizeMm: { width: 1120, depth: 1080, height: 1950 }, layer: 'object',
  },
  {
    category: 'chain-ring', label: '锈铁锁链环', group: 'ruins', keywords: ['锁链', '铁环', '地牢'],
    defaultSizeMm: { width: 420, depth: 300, height: 110 }, layer: 'ground',
  },
  {
    category: 'lantern', label: '暖光提灯', group: 'lights', keywords: ['灯笼', '油灯', '灯光'],
    defaultSizeMm: { width: 270, depth: 270, height: 470 }, layer: 'object',
    defaultGlow: { color: '#ffba73', radiusMm: 2600, intensity: 0.9, flicker: 0.05 },
  },
  {
    category: 'campfire', label: '围石篝火', group: 'lights', keywords: ['营火', '取暖', '营地'],
    defaultSizeMm: { width: 1050, depth: 1000, height: 660 }, layer: 'object',
    defaultGlow: { color: '#ff914d', radiusMm: 3900, intensity: 1.2, flicker: 0.19 },
  },
  {
    category: 'brazier', label: '三足炭火盆', group: 'lights', keywords: ['火盆', '火炉', '祭坛'],
    defaultSizeMm: { width: 690, depth: 690, height: 920 }, layer: 'object',
    defaultGlow: { color: '#ffa45b', radiusMm: 3000, intensity: 1, flicker: 0.13 },
  },
  {
    category: 'candle-cluster', label: '滴蜡烛丛', group: 'lights', keywords: ['蜡烛', '烛火', '仪式'],
    defaultSizeMm: { width: 360, depth: 290, height: 270 }, layer: 'object',
    defaultGlow: { color: '#ffd28a', radiusMm: 1500, intensity: 0.55, flicker: 0.09 },
  },
  {
    category: 'street-lamp', label: '高脚铁街灯', group: 'lights', keywords: ['街灯', '路灯', '街道', '照明'],
    defaultSizeMm: { width: 520, depth: 520, height: 2750 }, layer: 'object',
    defaultGlow: { color: '#ffba73', radiusMm: 4200, intensity: 1, flicker: 0.05 },
  },
  {
    category: 'stone-well', label: '石砌水井', group: 'camp', keywords: ['水井', '井口', '水源', '村庄'],
    defaultSizeMm: { width: 1350, depth: 1350, height: 2150 }, layer: 'object',
  },
  {
    category: 'handcart', label: '木制手推车', group: 'interior', keywords: ['推车', '货运', '集市', '货物'],
    defaultSizeMm: { width: 1750, depth: 1050, height: 980 }, layer: 'object',
  },
  {
    category: 'notice-board', label: '木棚告示栏', group: 'camp', keywords: ['告示', '公告', '任务', '街道'],
    defaultSizeMm: { width: 1350, depth: 360, height: 2050 }, layer: 'object',
  },
  {
    category: 'wooden-fence', label: '粗木栅栏', group: 'camp', keywords: ['围栏', '栅栏', '牧场', '边界'],
    defaultSizeMm: { width: 2000, depth: 200, height: 1050 }, layer: 'object',
  },
  {
    category: 'hay-bale', label: '捆扎干草垛', group: 'interior', keywords: ['干草', '草垛', '农场', '马厩'],
    defaultSizeMm: { width: 1100, depth: 820, height: 740 }, layer: 'object',
  },
]

export function themedCatalogItem(item: PropCatalogItem, packId?: string): PropCatalogItem {
  if (!packId || item.moduleKind) return item
  const label = getPackPropLabel(packId, item.category)
  if (packId === 'modern-urban' && item.category === 'fallen-log') {
    return { ...item, label, group: 'camp', keywords: ['汽车', '轿车', '车辆', '交通', '街道', 'car'],
      defaultSizeMm: { width: 3700, depth: 1600, height: 1360 } }
  }
  return { ...item, label }
}

export function filterPropCatalog(query: string, group: PropCatalogGroup | 'all' = 'all', packId?: string): PropCatalogItem[] {
  const terms = query.normalize('NFKC').toLowerCase().split(/[\s_-]+/).filter(Boolean)
  return PROP_CATALOG.flatMap(base => {
    const item = themedCatalogItem(base, packId)
    if (group !== 'all' && item.group !== group) return []
    const searchable = [item.label, FANTASY_PROP_LABELS[item.category], item.category,
      PROP_GROUP_LABELS[item.group], ...item.keywords].join(' ').normalize('NFKC').toLowerCase()
    return terms.every(term => searchable.includes(term)) ? [item] : []
  })
}

export function getPropCatalogItem(category: PropCategory, packId?: string): PropCatalogItem | undefined {
  const item = PROP_CATALOG.find(item => item.category === category)
  return item && themedCatalogItem(item, packId)
}
