export type UsageRoleKey = 'prop' | 'token' | 'door' | 'window' | 'architecture' | 'surface'

export type SurfaceTargetKey = 'floor' | 'wall' | 'terrain' | 'path' | 'roof'

export interface RoleLabelMeta {
  readonly key: UsageRoleKey
  readonly label: string
  readonly description: string
}

export interface AssetSizeMm {
  readonly width: number
  readonly depth: number
  readonly height: number
}

export interface PackAssetFileMeta {
  readonly file: string
  readonly name: string
  readonly roles: readonly UsageRoleKey[]
  readonly tags: readonly string[]
  readonly sizeMm?: AssetSizeMm
}

export interface PackModelCategoryMeta {
  readonly category: string
  readonly label: string
  readonly roles: readonly UsageRoleKey[]
  readonly tags: readonly string[]
  readonly variants: Readonly<Record<string, PackAssetFileMeta>>
}

export interface PackArchSlotMeta {
  readonly slot: string
  readonly label: string
  readonly roles: readonly UsageRoleKey[]
  readonly tags: readonly string[]
  readonly defaultSizeMm?: AssetSizeMm
  readonly files: Readonly<Record<string, PackAssetFileMeta>>
}

export interface PackSurfaceMeta {
  readonly key: string
  readonly name: string
  readonly roles: readonly UsageRoleKey[]
  readonly targets: readonly SurfaceTargetKey[]
  readonly repeatMeters: readonly [number, number]
  readonly tags: readonly string[]
}

export interface BuiltinHeroModelMeta {
  readonly id: string
  readonly category: string
  readonly file: string
  readonly name: string
  readonly roles: readonly UsageRoleKey[]
  readonly tags: readonly string[]
  readonly defaultSizeMm: AssetSizeMm
}

export interface BuiltinOpeningPresetMeta {
  readonly id: string
  readonly kind: 'door' | 'window'
  readonly name: string
  readonly description: string
  readonly roles: readonly UsageRoleKey[]
  readonly tags: readonly string[]
  readonly defaultWidthMm: number
  readonly defaultHeightMm: number
  readonly defaultSillMm: number
}

/** Curated Chinese tag chips for asset browsing, filtering, and import tagging. */
export const PRESET_ASSET_TAGS = [
  '室内',
  '室外',
  '奇幻',
  '酒馆',
  '民居',
  '木质',
  '石材',
  '砖瓦',
  '金属',
  '植被',
  '自然',
  '家具',
  '货箱',
  '光源',
  '城防',
  '道路',
  '建筑',
  '角色',
  '现代',
  '科幻',
] as const

export const ROLE_LABELS: Readonly<Record<UsageRoleKey, RoleLabelMeta>> = {
  prop: { key: 'prop', label: '物件摆件', description: '可自由摆放到地图上的家具、道具与自然物' },
  token: { key: 'token', label: '棋子', description: '用于战斗与扮演的角色、NPC 或生物棋子' },
  door: { key: 'door', label: '门', description: '可附着在墙体开口上的门框与门扇样式' },
  window: { key: 'window', label: '窗', description: '可附着在墙体开口上的窗框与百叶窗样式' },
  architecture: { key: 'architecture', label: '建筑构件', description: '烟囱、阳台、藤蔓、托梁等立面装饰构件' },
  surface: { key: 'surface', label: '表面材质', description: '用于地面、墙面、屋顶与道路的平铺 PBR 贴图' },
}

const PROP_ROLES: readonly UsageRoleKey[] = ['prop']
const DOOR_ARCH_ROLES: readonly UsageRoleKey[] = ['door', 'architecture']
const WINDOW_ARCH_ROLES: readonly UsageRoleKey[] = ['window', 'architecture']
const ARCH_PROP_ROLES: readonly UsageRoleKey[] = ['architecture', 'prop']
const SURFACE_ROLES: readonly UsageRoleKey[] = ['surface']

function variantEntry(
  file: string,
  name: string,
  tags: readonly string[],
  roles: readonly UsageRoleKey[] = PROP_ROLES,
  sizeMm?: AssetSizeMm,
): PackAssetFileMeta {
  return sizeMm ? { file, name, roles, tags, sizeMm } : { file, name, roles, tags }
}

/**
 * Complete Chinese metadata for all 33 prop categories and 75 variant entries
 * in `public/assets/packs/fantasy-medieval/manifest.json`.
 */
export const FANTASY_PACK_MODEL_META: Readonly<Record<string, PackModelCategoryMeta>> = {
  'trestle-table': {
    category: 'trestle-table',
    label: '木架长桌',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    variants: {
      'models/props-table-large.glb': variantEntry('models/props-table-large.glb', '大号木长桌', ['奇幻', '酒馆', '民居', '木质', '家具']),
    },
  },
  'watch-table': {
    category: 'watch-table',
    label: '值勤桌',
    roles: PROP_ROLES,
    tags: ['奇幻', '民居', '木质', '家具'],
    variants: {
      'models/props-bookstand.glb': variantEntry('models/props-bookstand.glb', '木制读经架', ['奇幻', '民居', '木质', '家具']),
    },
  },
  'wooden-bench': {
    category: 'wooden-bench',
    label: '木长凳',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    variants: {
      'models/props-bench.glb': variantEntry('models/props-bench.glb', '长条木凳', ['奇幻', '酒馆', '民居', '木质', '家具']),
    },
  },
  stool: {
    category: 'stool',
    label: '圆木凳',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    variants: {
      'models/props-stool.glb': variantEntry('models/props-stool.glb', '圆木矮凳', ['奇幻', '酒馆', '民居', '木质', '家具']),
    },
  },
  bed: {
    category: 'bed',
    label: '旅店单人床',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    variants: {
      'models/props-bed-twin1.glb': variantEntry('models/props-bed-twin1.glb', '双人款单床 1', ['奇幻', '酒馆', '民居', '木质', '家具']),
      'models/props-bed-twin2.glb': variantEntry('models/props-bed-twin2.glb', '双人款单床 2', ['奇幻', '酒馆', '民居', '木质', '家具']),
    },
  },
  'counter-kitchen': {
    category: 'counter-kitchen',
    label: '厨房备餐台',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    variants: {
      'models/props-workbench-drawers.glb': variantEntry('models/props-workbench-drawers.glb', '带抽屉木工作台', ['奇幻', '酒馆', '民居', '木质', '家具']),
      'models/props-workbench.glb': variantEntry('models/props-workbench.glb', '简易木工作台', ['奇幻', '酒馆', '民居', '木质', '家具']),
    },
  },
  barrel: {
    category: 'barrel',
    label: '封口木桶',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '木质', '货箱'],
    variants: {
      'models/props-barrel.glb': variantEntry('models/props-barrel.glb', '封口酒桶', ['奇幻', '酒馆', '木质', '货箱']),
      'models/props-barrel-holder.glb': variantEntry('models/props-barrel-holder.glb', '木架酒桶', ['奇幻', '酒馆', '木质', '货箱']),
    },
  },
  'open-cask': {
    category: 'open-cask',
    label: '敞口木桶',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '货箱'],
    variants: {
      'models/props-barrel-apples.glb': variantEntry('models/props-barrel-apples.glb', '苹果木桶', ['奇幻', '酒馆', '民居', '木质', '货箱']),
      'models/props-bucket-wooden-1.glb': variantEntry('models/props-bucket-wooden-1.glb', '木水桶', ['奇幻', '酒馆', '民居', '木质', '货箱']),
    },
  },
  crate: {
    category: 'crate',
    label: '板条货箱',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '货箱'],
    variants: {
      'models/props-crate-wooden.glb': variantEntry('models/props-crate-wooden.glb', '木板箱', ['奇幻', '酒馆', '民居', '木质', '货箱']),
      'models/props-farmcrate-empty.glb': variantEntry('models/props-farmcrate-empty.glb', '空农用木箱', ['奇幻', '民居', '木质', '货箱']),
      'models/props-farmcrate-apple.glb': variantEntry('models/props-farmcrate-apple.glb', '苹果木箱', ['奇幻', '酒馆', '木质', '货箱']),
      'models/props-farmcrate-carrot.glb': variantEntry('models/props-farmcrate-carrot.glb', '胡萝卜木箱', ['奇幻', '酒馆', '木质', '货箱']),
      'models/village-prop-crate.glb': variantEntry('models/village-prop-crate.glb', '村落货箱', ['奇幻', '民居', '木质', '货箱']),
    },
  },
  'grain-sack': {
    category: 'grain-sack',
    label: '谷物麻袋',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '货箱'],
    variants: {
      'models/props-bag.glb': variantEntry('models/props-bag.glb', '鼓囊粮袋', ['奇幻', '酒馆', '民居', '货箱']),
      'models/props-pouch-large.glb': variantEntry('models/props-pouch-large.glb', '大号束口袋', ['奇幻', '酒馆', '民居', '货箱']),
    },
  },
  cauldron: {
    category: 'cauldron',
    label: '铸铁大锅',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '金属', '家具'],
    variants: {
      'models/props-cauldron.glb': variantEntry('models/props-cauldron.glb', '铸铁炖锅', ['奇幻', '酒馆', '金属', '家具']),
    },
  },
  'market-stall': {
    category: 'market-stall',
    label: '市集摊位',
    roles: PROP_ROLES,
    tags: ['奇幻', '民居', '木质', '货箱', '建筑'],
    variants: {
      'models/props-stall-empty.glb': variantEntry('models/props-stall-empty.glb', '空置市集货摊', ['奇幻', '民居', '木质', '货箱', '建筑']),
      'models/props-stall-cart-empty.glb': variantEntry('models/props-stall-cart-empty.glb', '空货摊推车', ['奇幻', '民居', '木质', '货箱', '道路']),
    },
  },
  anvil: {
    category: 'anvil',
    label: '铁匠铁砧',
    roles: PROP_ROLES,
    tags: ['奇幻', '金属', '木质', '城防'],
    variants: {
      'models/props-anvil-log.glb': variantEntry('models/props-anvil-log.glb', '木桩铁砧', ['奇幻', '金属', '木质']),
      'models/props-anvil.glb': variantEntry('models/props-anvil.glb', '锻造铁砧', ['奇幻', '金属']),
    },
  },
  'tool-rack': {
    category: 'tool-rack',
    label: '工具与武器架',
    roles: PROP_ROLES,
    tags: ['奇幻', '木质', '金属', '城防', '家具'],
    variants: {
      'models/props-weaponstand.glb': variantEntry('models/props-weaponstand.glb', '武器架', ['奇幻', '木质', '金属', '城防', '家具']),
      'models/props-peg-rack.glb': variantEntry('models/props-peg-rack.glb', '挂壁工具架', ['奇幻', '民居', '木质', '家具']),
    },
  },
  'candle-cluster': {
    category: 'candle-cluster',
    label: '烛台烛丛',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '金属', '光源'],
    variants: {
      'models/props-candlestick-triple.glb': variantEntry('models/props-candlestick-triple.glb', '三头烛台', ['奇幻', '酒馆', '民居', '金属', '光源']),
      'models/props-candlestick-stand.glb': variantEntry('models/props-candlestick-stand.glb', '落地烛台', ['奇幻', '酒馆', '民居', '金属', '光源']),
    },
  },
  'map-roll': {
    category: 'map-roll',
    label: '地图卷轴',
    roles: PROP_ROLES,
    tags: ['奇幻', '民居', '酒馆', '家具'],
    variants: {
      'models/props-scroll-1.glb': variantEntry('models/props-scroll-1.glb', '羊皮卷轴 1', ['奇幻', '民居', '酒馆']),
      'models/props-scroll-2.glb': variantEntry('models/props-scroll-2.glb', '羊皮卷轴 2', ['奇幻', '民居', '酒馆']),
    },
  },
  rucksack: {
    category: 'rucksack',
    label: '巡林行囊',
    roles: PROP_ROLES,
    tags: ['奇幻', '自然', '货箱'],
    variants: {
      'models/props-pouch-large.glb': variantEntry('models/props-pouch-large.glb', '旅人皮囊', ['奇幻', '自然', '货箱']),
    },
  },
  'burial-urn': {
    category: 'burial-urn',
    label: '陶罐骨瓮',
    roles: PROP_ROLES,
    tags: ['奇幻', '砖瓦', '石材'],
    variants: {
      'models/props-vase-2.glb': variantEntry('models/props-vase-2.glb', '窄口陶瓮', ['奇幻', '砖瓦', '民居']),
      'models/props-vase-4.glb': variantEntry('models/props-vase-4.glb', '宽腹陶罐', ['奇幻', '砖瓦', '民居']),
    },
  },
  'rubble-pile': {
    category: 'rubble-pile',
    label: '碎砖瓦砾堆',
    roles: PROP_ROLES,
    tags: ['奇幻', '石材', '砖瓦', '城防'],
    variants: {
      'models/props-vase-rubble-medium.glb': variantEntry('models/props-vase-rubble-medium.glb', '破陶碎砾堆', ['奇幻', '砖瓦', '石材']),
      'models/village-prop-brick4.glb': variantEntry('models/village-prop-brick4.glb', '散落砖块堆 4', ['奇幻', '砖瓦', '石材', '建筑']),
      'models/village-prop-brick3.glb': variantEntry('models/village-prop-brick3.glb', '散落砖块堆 3', ['奇幻', '砖瓦', '石材', '建筑']),
    },
  },
  'iron-cage': {
    category: 'iron-cage',
    label: '锻铁囚笼',
    roles: PROP_ROLES,
    tags: ['奇幻', '金属', '城防'],
    variants: {
      'models/props-cage-small.glb': variantEntry('models/props-cage-small.glb', '小型铁笼', ['奇幻', '金属', '城防']),
    },
  },
  'chain-ring': {
    category: 'chain-ring',
    label: '铁链盘卷',
    roles: PROP_ROLES,
    tags: ['奇幻', '金属', '城防'],
    variants: {
      'models/props-chain-coil.glb': variantEntry('models/props-chain-coil.glb', '盘卷铁链', ['奇幻', '金属', '城防']),
    },
  },
  handcart: {
    category: 'handcart',
    label: '木制手推车',
    roles: PROP_ROLES,
    tags: ['奇幻', '木质', '货箱', '道路'],
    variants: {
      'models/village-prop-wagon.glb': variantEntry('models/village-prop-wagon.glb', '木板手推车', ['奇幻', '木质', '货箱', '道路']),
      'models/props-stall-cart-empty.glb': variantEntry('models/props-stall-cart-empty.glb', '空货摊推车', ['奇幻', '民居', '木质', '货箱', '道路']),
    },
  },
  'wooden-fence': {
    category: 'wooden-fence',
    label: '粗木栅栏',
    roles: PROP_ROLES,
    tags: ['奇幻', '民居', '木质', '城防', '道路'],
    variants: {
      'models/village-prop-woodenfence-single.glb': variantEntry('models/village-prop-woodenfence-single.glb', '单段木栅栏', ['奇幻', '民居', '木质', '城防', '道路']),
      'models/village-prop-woodenfence-extension1.glb': variantEntry('models/village-prop-woodenfence-extension1.glb', '木栅栏延展段 1', ['奇幻', '民居', '木质', '城防', '道路']),
      'models/village-prop-woodenfence-extension2.glb': variantEntry('models/village-prop-woodenfence-extension2.glb', '木栅栏延展段 2', ['奇幻', '民居', '木质', '城防', '道路']),
    },
  },
  'pine-tree': {
    category: 'pine-tree',
    label: '针叶松树',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然', '木质'],
    variants: {
      'models/nature-pine-1.glb': variantEntry('models/nature-pine-1.glb', '松树 1', ['奇幻', '植被', '自然']),
      'models/nature-pine-2.glb': variantEntry('models/nature-pine-2.glb', '松树 2', ['奇幻', '植被', '自然']),
      'models/nature-pine-3.glb': variantEntry('models/nature-pine-3.glb', '松树 3', ['奇幻', '植被', '自然']),
      'models/nature-pine-4.glb': variantEntry('models/nature-pine-4.glb', '松树 4', ['奇幻', '植被', '自然']),
      'models/nature-pine-5.glb': variantEntry('models/nature-pine-5.glb', '松树 5', ['奇幻', '植被', '自然']),
    },
  },
  'broadleaf-tree': {
    category: 'broadleaf-tree',
    label: '阔叶乔木',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然', '木质'],
    variants: {
      'models/nature-commontree-1.glb': variantEntry('models/nature-commontree-1.glb', '阔叶树 1', ['奇幻', '植被', '自然']),
      'models/nature-commontree-2.glb': variantEntry('models/nature-commontree-2.glb', '阔叶树 2', ['奇幻', '植被', '自然']),
      'models/nature-commontree-3.glb': variantEntry('models/nature-commontree-3.glb', '阔叶树 3', ['奇幻', '植被', '自然']),
      'models/nature-commontree-4.glb': variantEntry('models/nature-commontree-4.glb', '阔叶树 4', ['奇幻', '植被', '自然']),
      'models/nature-commontree-5.glb': variantEntry('models/nature-commontree-5.glb', '阔叶树 5', ['奇幻', '植被', '自然']),
    },
  },
  'willow-tree': {
    category: 'willow-tree',
    label: '古扭老树',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然', '木质'],
    variants: {
      'models/nature-twistedtree-1.glb': variantEntry('models/nature-twistedtree-1.glb', '盘根古树 1', ['奇幻', '植被', '自然']),
      'models/nature-twistedtree-2.glb': variantEntry('models/nature-twistedtree-2.glb', '盘根古树 2', ['奇幻', '植被', '自然']),
      'models/nature-twistedtree-3.glb': variantEntry('models/nature-twistedtree-3.glb', '盘根古树 3', ['奇幻', '植被', '自然']),
    },
  },
  'dead-tree': {
    category: 'dead-tree',
    label: '枯立树',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然', '木质'],
    variants: {
      'models/nature-deadtree-1.glb': variantEntry('models/nature-deadtree-1.glb', '枯树 1', ['奇幻', '植被', '自然', '木质']),
      'models/nature-deadtree-2.glb': variantEntry('models/nature-deadtree-2.glb', '枯树 2', ['奇幻', '植被', '自然', '木质']),
      'models/nature-deadtree-3.glb': variantEntry('models/nature-deadtree-3.glb', '枯树 3', ['奇幻', '植被', '自然', '木质']),
    },
  },
  shrub: {
    category: 'shrub',
    label: '林间灌木',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然'],
    variants: {
      'models/nature-bush-common.glb': variantEntry('models/nature-bush-common.glb', '普通灌木丛', ['奇幻', '植被', '自然']),
      'models/nature-bush-common-flowers.glb': variantEntry('models/nature-bush-common-flowers.glb', '开花灌木丛', ['奇幻', '植被', '自然']),
    },
  },
  fern: {
    category: 'fern',
    label: '蕨类地被',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然'],
    variants: {
      'models/nature-fern-1.glb': variantEntry('models/nature-fern-1.glb', '林下蕨丛', ['奇幻', '植被', '自然']),
      'models/nature-plant-1.glb': variantEntry('models/nature-plant-1.glb', '阔叶草株 1', ['奇幻', '植被', '自然']),
      'models/nature-plant-7.glb': variantEntry('models/nature-plant-7.glb', '阔叶草株 7', ['奇幻', '植被', '自然']),
    },
  },
  'grass-tuft': {
    category: 'grass-tuft',
    label: '野草簇',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然'],
    variants: {
      'models/nature-grass-common-short.glb': variantEntry('models/nature-grass-common-short.glb', '矮簇青草', ['奇幻', '植被', '自然']),
      'models/nature-grass-common-tall.glb': variantEntry('models/nature-grass-common-tall.glb', '高簇青草', ['奇幻', '植被', '自然']),
      'models/nature-grass-wispy-short.glb': variantEntry('models/nature-grass-wispy-short.glb', '细叶矮草', ['奇幻', '植被', '自然']),
      'models/nature-grass-wispy-tall.glb': variantEntry('models/nature-grass-wispy-tall.glb', '细叶高草', ['奇幻', '植被', '自然']),
    },
  },
  'flower-patch': {
    category: 'flower-patch',
    label: '野花小簇',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然'],
    variants: {
      'models/nature-flower-3-group.glb': variantEntry('models/nature-flower-3-group.glb', '野花丛 3', ['奇幻', '植被', '自然']),
      'models/nature-flower-4-group.glb': variantEntry('models/nature-flower-4-group.glb', '野花丛 4', ['奇幻', '植被', '自然']),
      'models/nature-clover-1.glb': variantEntry('models/nature-clover-1.glb', '三叶草簇', ['奇幻', '植被', '自然']),
    },
  },
  boulder: {
    category: 'boulder',
    label: '林间岩石',
    roles: PROP_ROLES,
    tags: ['奇幻', '石材', '自然'],
    variants: {
      'models/nature-rock-medium-1.glb': variantEntry('models/nature-rock-medium-1.glb', '中型岩石 1', ['奇幻', '石材', '自然']),
      'models/nature-rock-medium-2.glb': variantEntry('models/nature-rock-medium-2.glb', '中型岩石 2', ['奇幻', '石材', '自然']),
      'models/nature-rock-medium-3.glb': variantEntry('models/nature-rock-medium-3.glb', '中型岩石 3', ['奇幻', '石材', '自然']),
    },
  },
  'fallen-log': {
    category: 'fallen-log',
    label: '林间倒木',
    roles: PROP_ROLES,
    tags: ['奇幻', '木质', '自然'],
    variants: {
      'models/village-roof-log.glb': variantEntry('models/village-roof-log.glb', '圆木横梁', ['奇幻', '木质', '自然', '建筑']),
    },
  },
}

/**
 * Complete Chinese metadata for all 12 architectural slots and 23 GLB files
 * in `public/assets/packs/fantasy-medieval/manifest.json`.
 */
export const FANTASY_PACK_ARCH_META: Readonly<Record<string, PackArchSlotMeta>> = {
  'door-frame': {
    slot: 'door-frame',
    label: '圆拱门框',
    roles: DOOR_ARCH_ROLES,
    tags: ['奇幻', '民居', '建筑'],
    defaultSizeMm: { width: 1200, depth: 320, height: 2250 },
    files: {
      'models/village-doorframe-round-wooddark.glb': variantEntry(
        'models/village-doorframe-round-wooddark.glb',
        '深木圆拱门框',
        ['奇幻', '民居', '木质', '建筑'],
        DOOR_ARCH_ROLES,
        { width: 1200, depth: 320, height: 2250 },
      ),
      'models/village-doorframe-round-brick.glb': variantEntry(
        'models/village-doorframe-round-brick.glb',
        '砖砌圆拱门框',
        ['奇幻', '民居', '砖瓦', '建筑'],
        DOOR_ARCH_ROLES,
        { width: 1200, depth: 320, height: 2250 },
      ),
    },
  },
  'door-leaf': {
    slot: 'door-leaf',
    label: '圆顶木门扇',
    roles: DOOR_ARCH_ROLES,
    tags: ['奇幻', '民居', '木质', '建筑'],
    defaultSizeMm: { width: 1000, depth: 120, height: 2100 },
    files: {
      'models/village-door-1-round.glb': variantEntry(
        'models/village-door-1-round.glb',
        '圆顶木门 1',
        ['奇幻', '民居', '木质', '建筑'],
        DOOR_ARCH_ROLES,
        { width: 1000, depth: 120, height: 2100 },
      ),
      'models/village-door-2-round.glb': variantEntry(
        'models/village-door-2-round.glb',
        '圆顶木门 2',
        ['奇幻', '民居', '木质', '建筑'],
        DOOR_ARCH_ROLES,
        { width: 1000, depth: 120, height: 2100 },
      ),
      'models/village-door-4-round.glb': variantEntry(
        'models/village-door-4-round.glb',
        '圆顶木门 3',
        ['奇幻', '民居', '木质', '建筑'],
        DOOR_ARCH_ROLES,
        { width: 1000, depth: 120, height: 2100 },
      ),
    },
  },
  'window-wide': {
    slot: 'window-wide',
    label: '宽幅木窗',
    roles: WINDOW_ARCH_ROLES,
    tags: ['奇幻', '民居', '木质', '建筑'],
    defaultSizeMm: { width: 1350, depth: 240, height: 1200 },
    files: {
      'models/village-window-wide-round1.glb': variantEntry(
        'models/village-window-wide-round1.glb',
        '宽幅圆拱窗',
        ['奇幻', '民居', '木质', '建筑'],
        WINDOW_ARCH_ROLES,
        { width: 1350, depth: 240, height: 1200 },
      ),
      'models/village-window-wide-flat1.glb': variantEntry(
        'models/village-window-wide-flat1.glb',
        '宽幅平顶窗',
        ['奇幻', '民居', '木质', '建筑'],
        WINDOW_ARCH_ROLES,
        { width: 1350, depth: 240, height: 1200 },
      ),
    },
  },
  'window-thin': {
    slot: 'window-thin',
    label: '窄幅木窗',
    roles: WINDOW_ARCH_ROLES,
    tags: ['奇幻', '民居', '木质', '建筑'],
    defaultSizeMm: { width: 820, depth: 240, height: 1200 },
    files: {
      'models/village-window-thin-round1.glb': variantEntry(
        'models/village-window-thin-round1.glb',
        '窄幅圆拱窗',
        ['奇幻', '民居', '木质', '建筑'],
        WINDOW_ARCH_ROLES,
        { width: 820, depth: 240, height: 1200 },
      ),
      'models/village-window-thin-flat1.glb': variantEntry(
        'models/village-window-thin-flat1.glb',
        '窄幅平顶窗',
        ['奇幻', '民居', '木质', '建筑'],
        WINDOW_ARCH_ROLES,
        { width: 820, depth: 240, height: 1200 },
      ),
    },
  },
  'shutters-wide': {
    slot: 'shutters-wide',
    label: '宽窗百叶扇',
    roles: WINDOW_ARCH_ROLES,
    tags: ['奇幻', '民居', '木质', '建筑'],
    defaultSizeMm: { width: 1550, depth: 180, height: 1200 },
    files: {
      'models/village-windowshutters-wide-round-open.glb': variantEntry(
        'models/village-windowshutters-wide-round-open.glb',
        '宽幅圆拱百叶窗（开启）',
        ['奇幻', '民居', '木质', '建筑'],
        WINDOW_ARCH_ROLES,
        { width: 1550, depth: 180, height: 1200 },
      ),
      'models/village-windowshutters-wide-flat-open.glb': variantEntry(
        'models/village-windowshutters-wide-flat-open.glb',
        '宽幅平顶百叶窗（开启）',
        ['奇幻', '民居', '木质', '建筑'],
        WINDOW_ARCH_ROLES,
        { width: 1550, depth: 180, height: 1200 },
      ),
    },
  },
  'shutters-thin': {
    slot: 'shutters-thin',
    label: '窄窗百叶扇',
    roles: WINDOW_ARCH_ROLES,
    tags: ['奇幻', '民居', '木质', '建筑'],
    defaultSizeMm: { width: 1050, depth: 180, height: 1200 },
    files: {
      'models/village-windowshutters-thin-round-open.glb': variantEntry(
        'models/village-windowshutters-thin-round-open.glb',
        '窄幅圆拱百叶窗（开启）',
        ['奇幻', '民居', '木质', '建筑'],
        WINDOW_ARCH_ROLES,
        { width: 1050, depth: 180, height: 1200 },
      ),
      'models/village-windowshutters-thin-flat-open.glb': variantEntry(
        'models/village-windowshutters-thin-flat-open.glb',
        '窄幅平顶百叶窗（开启）',
        ['奇幻', '民居', '木质', '建筑'],
        WINDOW_ARCH_ROLES,
        { width: 1050, depth: 180, height: 1200 },
      ),
    },
  },
  chimney: {
    slot: 'chimney',
    label: '砖石烟囱',
    roles: ARCH_PROP_ROLES,
    tags: ['奇幻', '民居', '砖瓦', '石材', '建筑'],
    defaultSizeMm: { width: 780, depth: 780, height: 1850 },
    files: {
      'models/village-prop-chimney.glb': variantEntry(
        'models/village-prop-chimney.glb',
        '砖石烟囱 1',
        ['奇幻', '民居', '砖瓦', '石材', '建筑'],
        ARCH_PROP_ROLES,
        { width: 780, depth: 780, height: 1850 },
      ),
      'models/village-prop-chimney2.glb': variantEntry(
        'models/village-prop-chimney2.glb',
        '砖石烟囱 2',
        ['奇幻', '民居', '砖瓦', '石材', '建筑'],
        ARCH_PROP_ROLES,
        { width: 820, depth: 820, height: 2100 },
      ),
    },
  },
  dormer: {
    slot: 'dormer',
    label: '屋顶老虎窗',
    roles: ARCH_PROP_ROLES,
    tags: ['奇幻', '民居', '砖瓦', '木质', '建筑'],
    defaultSizeMm: { width: 1400, depth: 1200, height: 1550 },
    files: {
      'models/village-roof-dormer-roundtile.glb': variantEntry(
        'models/village-roof-dormer-roundtile.glb',
        '圆瓦老虎窗',
        ['奇幻', '民居', '砖瓦', '木质', '建筑'],
        ARCH_PROP_ROLES,
        { width: 1400, depth: 1200, height: 1550 },
      ),
    },
  },
  balcony: {
    slot: 'balcony',
    label: '木质阳台',
    roles: ARCH_PROP_ROLES,
    tags: ['奇幻', '民居', '酒馆', '木质', '建筑'],
    defaultSizeMm: { width: 2200, depth: 900, height: 1050 },
    files: {
      'models/village-balcony-cross-straight.glb': variantEntry(
        'models/village-balcony-cross-straight.glb',
        '交叉护栏直阳台',
        ['奇幻', '民居', '酒馆', '木质', '建筑'],
        ARCH_PROP_ROLES,
        { width: 2200, depth: 900, height: 1050 },
      ),
      'models/village-balcony-simple-straight.glb': variantEntry(
        'models/village-balcony-simple-straight.glb',
        '简约护栏直阳台',
        ['奇幻', '民居', '酒馆', '木质', '建筑'],
        ARCH_PROP_ROLES,
        { width: 2200, depth: 900, height: 1050 },
      ),
    },
  },
  vine: {
    slot: 'vine',
    label: '攀墙藤蔓',
    roles: ARCH_PROP_ROLES,
    tags: ['奇幻', '植被', '自然', '建筑'],
    defaultSizeMm: { width: 1100, depth: 220, height: 1900 },
    files: {
      'models/village-prop-vine1.glb': variantEntry(
        'models/village-prop-vine1.glb',
        '攀墙藤蔓 1',
        ['奇幻', '植被', '自然', '建筑'],
        ARCH_PROP_ROLES,
        { width: 1100, depth: 220, height: 1900 },
      ),
      'models/village-prop-vine2.glb': variantEntry(
        'models/village-prop-vine2.glb',
        '攀墙藤蔓 2',
        ['奇幻', '植被', '自然', '建筑'],
        ARCH_PROP_ROLES,
        { width: 1200, depth: 220, height: 1650 },
      ),
      'models/village-prop-vine4.glb': variantEntry(
        'models/village-prop-vine4.glb',
        '攀墙藤蔓 3',
        ['奇幻', '植被', '自然', '建筑'],
        ARCH_PROP_ROLES,
        { width: 1050, depth: 220, height: 2100 },
      ),
    },
  },
  corbel: {
    slot: 'corbel',
    label: '木质牛腿托架',
    roles: ARCH_PROP_ROLES,
    tags: ['奇幻', '民居', '木质', '建筑'],
    defaultSizeMm: { width: 280, depth: 460, height: 680 },
    files: {
      'models/village-prop-support.glb': variantEntry(
        'models/village-prop-support.glb',
        '斜撑木托架',
        ['奇幻', '民居', '木质', '建筑'],
        ARCH_PROP_ROLES,
        { width: 280, depth: 460, height: 680 },
      ),
    },
  },
  'gable-supports': {
    slot: 'gable-supports',
    label: '山墙木支架',
    roles: ARCH_PROP_ROLES,
    tags: ['奇幻', '民居', '木质', '建筑'],
    defaultSizeMm: { width: 2400, depth: 420, height: 1450 },
    files: {
      'models/village-roof-frontsupports.glb': variantEntry(
        'models/village-roof-frontsupports.glb',
        '山墙前檐木撑',
        ['奇幻', '民居', '木质', '建筑'],
        ARCH_PROP_ROLES,
        { width: 2400, depth: 420, height: 1450 },
      ),
    },
  },
}

/**
 * Complete Chinese metadata for all 11 Quaternius PBR surface sets
 * in `public/assets/packs/fantasy-medieval/manifest.json`.
 */
export const FANTASY_PACK_SURFACE_META: Readonly<Record<string, PackSurfaceMeta>> = {
  plaster: {
    key: 'plaster',
    name: '灰泥抹面',
    roles: SURFACE_ROLES,
    targets: ['wall', 'floor'],
    repeatMeters: [2.8, 2.8],
    tags: ['奇幻', '民居', '建筑', '石材'],
  },
  brick: {
    key: 'brick',
    name: '青灰砖墙',
    roles: SURFACE_ROLES,
    targets: ['wall', 'floor', 'path'],
    repeatMeters: [2.4, 2.4],
    tags: ['奇幻', '民居', '砖瓦', '城防', '建筑'],
  },
  'red-brick': {
    key: 'red-brick',
    name: '红砖砌面',
    roles: SURFACE_ROLES,
    targets: ['wall', 'floor', 'path'],
    repeatMeters: [2.4, 2.4],
    tags: ['奇幻', '民居', '砖瓦', '建筑'],
  },
  'uneven-stone': {
    key: 'uneven-stone',
    name: '粗砌乱石',
    roles: SURFACE_ROLES,
    targets: ['wall', 'floor', 'path', 'terrain'],
    repeatMeters: [2.5, 2.5],
    tags: ['奇幻', '石材', '城防', '建筑'],
  },
  cobble: {
    key: 'cobble',
    name: '鹅卵石路面',
    roles: SURFACE_ROLES,
    targets: ['path', 'floor', 'terrain'],
    repeatMeters: [2.2, 2.2],
    tags: ['奇幻', '石材', '道路', '民居'],
  },
  'round-tiles': {
    key: 'round-tiles',
    name: '暖棕圆瓦',
    roles: SURFACE_ROLES,
    targets: ['roof', 'wall'],
    repeatMeters: [2.2, 2.2],
    tags: ['奇幻', '砖瓦', '民居', '建筑'],
  },
  'round-tiles-neutral': {
    key: 'round-tiles-neutral',
    name: '素灰圆瓦',
    roles: SURFACE_ROLES,
    targets: ['roof', 'wall'],
    repeatMeters: [2.2, 2.2],
    tags: ['奇幻', '砖瓦', '城防', '建筑'],
  },
  'wood-light': {
    key: 'wood-light',
    name: '浅色木板',
    roles: SURFACE_ROLES,
    targets: ['floor', 'wall', 'path'],
    repeatMeters: [2.6, 2.2],
    tags: ['奇幻', '木质', '酒馆', '民居'],
  },
  'wood-dark': {
    key: 'wood-dark',
    name: '深色橡木',
    roles: SURFACE_ROLES,
    targets: ['wall', 'floor', 'roof'],
    repeatMeters: [2.6, 2.2],
    tags: ['奇幻', '木质', '酒馆', '建筑'],
  },
  grass: {
    key: 'grass',
    name: '奇幻草地',
    roles: SURFACE_ROLES,
    targets: ['terrain', 'floor'],
    repeatMeters: [5.5, 5.5],
    tags: ['奇幻', '植被', '自然'],
  },
  gravel: {
    key: 'gravel',
    name: '砾石小径',
    roles: SURFACE_ROLES,
    targets: ['path', 'terrain', 'floor'],
    repeatMeters: [3.6, 3.6],
    tags: ['奇幻', '石材', '道路', '自然'],
  },
}

/**
 * Complete Chinese metadata for all 16 built-in MIT hero GLBs
 * in `public/assets/models/manifest.json`.
 */
export const BUILTIN_HERO_MODEL_META: Readonly<Record<string, BuiltinHeroModelMeta>> = {
  'hero-trestle-table': {
    id: 'hero-trestle-table',
    category: 'trestle-table',
    file: 'trestle-table.glb',
    name: '木架长桌（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    defaultSizeMm: { width: 1800, depth: 850, height: 760 },
  },
  'hero-wooden-bench': {
    id: 'hero-wooden-bench',
    category: 'wooden-bench',
    file: 'wooden-bench.glb',
    name: '木长凳（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    defaultSizeMm: { width: 1500, depth: 380, height: 450 },
  },
  'hero-stool': {
    id: 'hero-stool',
    category: 'stool',
    file: 'stool.glb',
    name: '圆木凳（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    defaultSizeMm: { width: 400, depth: 400, height: 460 },
  },
  'hero-bed': {
    id: 'hero-bed',
    category: 'bed',
    file: 'bed.glb',
    name: '旅店单人床（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    defaultSizeMm: { width: 950, depth: 2050, height: 800 },
  },
  'hero-counter-kitchen': {
    id: 'hero-counter-kitchen',
    category: 'counter-kitchen',
    file: 'counter-kitchen.glb',
    name: '厨房备餐台（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '民居', '木质', '家具'],
    defaultSizeMm: { width: 1800, depth: 650, height: 900 },
  },
  'hero-stove-masonry': {
    id: 'hero-stove-masonry',
    category: 'stove-masonry',
    file: 'stove-masonry.glb',
    name: '砖石炉灶（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '酒馆', '砖瓦', '石材', '光源', '家具'],
    defaultSizeMm: { width: 1200, depth: 850, height: 1100 },
  },
  'hero-barrel': {
    id: 'hero-barrel',
    category: 'barrel',
    file: 'barrel.glb',
    name: '封口木桶（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '科幻', '酒馆', '木质', '货箱'],
    defaultSizeMm: { width: 650, depth: 650, height: 900 },
  },
  'hero-crate': {
    id: 'hero-crate',
    category: 'crate',
    file: 'crate.glb',
    name: '板条货箱（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '科幻', '木质', '货箱'],
    defaultSizeMm: { width: 850, depth: 650, height: 620 },
  },
  'hero-lantern': {
    id: 'hero-lantern',
    category: 'lantern',
    file: 'lantern.glb',
    name: '暖光提灯（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '科幻', '酒馆', '金属', '光源'],
    defaultSizeMm: { width: 270, depth: 270, height: 470 },
  },
  'hero-pine-tree': {
    id: 'hero-pine-tree',
    category: 'pine-tree',
    file: 'pine-tree.glb',
    name: '针叶松树（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然'],
    defaultSizeMm: { width: 2300, depth: 2200, height: 5200 },
  },
  'hero-broadleaf-tree': {
    id: 'hero-broadleaf-tree',
    category: 'broadleaf-tree',
    file: 'broadleaf-tree.glb',
    name: '阔叶乔木（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '植被', '自然'],
    defaultSizeMm: { width: 3500, depth: 3200, height: 5600 },
  },
  'hero-tent': {
    id: 'hero-tent',
    category: 'tent',
    file: 'tent.glb',
    name: '双人帆布帐篷（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '自然', '建筑'],
    defaultSizeMm: { width: 2200, depth: 1700, height: 1450 },
  },
  'hero-campfire': {
    id: 'hero-campfire',
    category: 'campfire',
    file: 'campfire.glb',
    name: '围石篝火（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '自然', '石材', '光源'],
    defaultSizeMm: { width: 1050, depth: 1000, height: 660 },
  },
  'hero-sarcophagus': {
    id: 'hero-sarcophagus',
    category: 'sarcophagus',
    file: 'sarcophagus.glb',
    name: '雕纹石棺（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '石材', '家具'],
    defaultSizeMm: { width: 970, depth: 2180, height: 870 },
  },
  'hero-stone-altar': {
    id: 'hero-stone-altar',
    category: 'stone-altar',
    file: 'stone-altar.glb',
    name: '仪式石祭坛（内置）',
    roles: PROP_ROLES,
    tags: ['奇幻', '石材', '建筑'],
    defaultSizeMm: { width: 1450, depth: 880, height: 1050 },
  },
  'hero-watch-table': {
    id: 'hero-watch-table',
    category: 'watch-table',
    file: 'watch-table.glb',
    name: '监控控制台（内置）',
    roles: PROP_ROLES,
    tags: ['科幻', '现代', '金属', '家具'],
    defaultSizeMm: { width: 1340, depth: 720, height: 1220 },
  },
}

/** Built-in procedural door and window style presets. */
export const BUILTIN_OPENING_PRESETS: readonly BuiltinOpeningPresetMeta[] = [
  {
    id: 'single',
    kind: 'door',
    name: '标准单开门',
    description: '适用于酒馆包厢、民居卧室与一般室内通道',
    roles: ['door'],
    tags: ['奇幻', '酒馆', '民居', '木质', '建筑'],
    defaultWidthMm: 950,
    defaultHeightMm: 2100,
    defaultSillMm: 0,
  },
  {
    id: 'double',
    kind: 'door',
    name: '双开大门',
    description: '气派的双扇对开门，适合大厅、礼堂与旅店正门',
    roles: ['door'],
    tags: ['奇幻', '酒馆', '民居', '木质', '建筑'],
    defaultWidthMm: 1650,
    defaultHeightMm: 2300,
    defaultSillMm: 0,
  },
  {
    id: 'archway',
    kind: 'door',
    name: '开放拱门',
    description: '无门扇的圆拱洞口，连接廊道与庭院',
    roles: ['door', 'architecture'],
    tags: ['奇幻', '石材', '砖瓦', '城防', '建筑'],
    defaultWidthMm: 1300,
    defaultHeightMm: 2400,
    defaultSillMm: 0,
  },
  {
    id: 'cavern-mouth',
    kind: 'door',
    name: '山洞敞口',
    description: '无门扇的自然岩壁洞口，向野外草林或地城自由打通',
    roles: ['door', 'architecture'],
    tags: ['自然', '石材', '奇幻', '建筑'],
    defaultWidthMm: 1800,
    defaultHeightMm: 2500,
    defaultSillMm: 0,
  },
  {
    id: 'gate',
    kind: 'door',
    name: '城门/铁门',
    description: '包铁加固的厚重闸门，适合要塞、仓库与城防关口',
    roles: ['door'],
    tags: ['奇幻', '金属', '木质', '城防', '建筑'],
    defaultWidthMm: 2000,
    defaultHeightMm: 2800,
    defaultSillMm: 0,
  },
  {
    id: 'iron-bars',
    kind: 'door',
    name: '铁栅栏门',
    description: '透光透视的锻铁栅门，常用于牢房与地下室隔断',
    roles: ['door'],
    tags: ['奇幻', '金属', '城防', '建筑'],
    defaultWidthMm: 1000,
    defaultHeightMm: 2150,
    defaultSillMm: 0,
  },
  {
    id: 'sliding',
    kind: 'door',
    name: '推拉门',
    description: '沿墙面滑移开启的平门，节省室内空间',
    roles: ['door'],
    tags: ['现代', '科幻', '民居', '建筑'],
    defaultWidthMm: 1200,
    defaultHeightMm: 2150,
    defaultSillMm: 0,
  },
  {
    id: 'glass',
    kind: 'door',
    name: '玻璃门',
    description: '通透采光的现代或商铺玻璃门',
    roles: ['door'],
    tags: ['现代', '科幻', '金属', '建筑'],
    defaultWidthMm: 1100,
    defaultHeightMm: 2200,
    defaultSillMm: 0,
  },
  {
    id: 'mullion',
    kind: 'window',
    name: '格棂窗',
    description: '十字或菱格木棂的经典中世纪采光窗',
    roles: ['window'],
    tags: ['奇幻', '酒馆', '民居', '木质', '建筑'],
    defaultWidthMm: 1200,
    defaultHeightMm: 1150,
    defaultSillMm: 900,
  },
  {
    id: 'arched',
    kind: 'window',
    name: '拱顶窗',
    description: '带石砌或木制圆拱过梁的高挑采光窗',
    roles: ['window'],
    tags: ['奇幻', '石材', '砖瓦', '建筑'],
    defaultWidthMm: 1000,
    defaultHeightMm: 1450,
    defaultSillMm: 850,
  },
  {
    id: 'shuttered',
    kind: 'window',
    name: '百叶窗',
    description: '外侧配双开木百叶的街边民居窗',
    roles: ['window'],
    tags: ['奇幻', '民居', '木质', '建筑'],
    defaultWidthMm: 1250,
    defaultHeightMm: 1150,
    defaultSillMm: 900,
  },
  {
    id: 'barred',
    kind: 'window',
    name: '铁栏窗',
    description: '加装防护铁条的地下室、仓库与牢房小窗',
    roles: ['window'],
    tags: ['奇幻', '金属', '石材', '城防', '建筑'],
    defaultWidthMm: 900,
    defaultHeightMm: 750,
    defaultSillMm: 1350,
  },
  {
    id: 'modern',
    kind: 'window',
    name: '现代玻璃窗',
    description: '宽幅低窗台的大面积金属框玻璃窗',
    roles: ['window'],
    tags: ['现代', '科幻', '金属', '建筑'],
    defaultWidthMm: 1600,
    defaultHeightMm: 1300,
    defaultSillMm: 850,
  },
]

export function getFantasyModelMeta(category: string, file?: string): PackAssetFileMeta | PackModelCategoryMeta | undefined {
  const cat = FANTASY_PACK_MODEL_META[category]
  if (!cat) return undefined
  if (!file) return cat
  return cat.variants[file]
}

export function getFantasyArchMeta(slot: string, file?: string): PackAssetFileMeta | PackArchSlotMeta | undefined {
  const entry = FANTASY_PACK_ARCH_META[slot]
  if (!entry) return undefined
  if (!file) return entry
  return entry.files[file]
}
