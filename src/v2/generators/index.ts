import {
  addRoomWithSharedWalls, clampOpeningOnWall, createBlankWorld, parseWorldBlueprint, wallLengthMm,
} from '@sceneweave/core'
import type {
  AddRoomInput, ArtStyle2D, LightV2, MaterialCategory, PointMm, PropCategory, PropV2, RoofMaterialKind, RoofStyle, RoomV2,
  TimeOfDay, WallV2, WeatherKind, WorldDocumentV2,
} from '@sceneweave/core'
import { createSeededRng } from './rng.js'
import { generateInterior } from './interior-generator.js'
import { generateDungeon } from './dungeon-generator.js'
import { generateWilderness } from './wilderness-generator.js'
import { generateStreet } from './street-generator.js'
import type { StreetOptions } from './street-planner.js'
import { wildernessTerrainProfile } from './wilderness-terrain.js'

export { fillElasticCavity } from './elastic-cavity-fill.js'
export { planStreet, type StreetLot, type StreetOptions } from './street-planner.js'
export { planDistrict, planDistrictWithStats, planPlantsFullReference, districtBounds, resizeDistrict, type DistrictPlanStats } from './district.js'
export { defaultFurnishPurposeForCarveKind, planRoomFurnishing, ROOM_FURNISH_PURPOSES, type RoomFurnishOptions, type RoomFurnishPurpose, type RoomFurnishResult } from './room-furnish.js'
export { HOUSE_CATALOG_SIZE, buildCatalogHouse, canPlaceCatalogHouse, type HouseCatalogPlacement } from './house-catalog.js'
export { MAX_WOODLAND_TREES, planWoodland, type WoodlandOptions } from './woodland-planner.js'
export { FILL_VARIANT_SEEDS, MAX_FILL_PROPS, planPropFill, planPropFillSteps, type FillItem, type FillOptions, type FillSource } from './prop-fill.js'
export { supportsWildernessTerrain, wildernessTerrainProfile, withWildernessTerrain } from './wilderness-terrain.js'

export type GeneratorArchetype = 'interior' | 'dungeon' | 'wilderness' | 'street'
export type GeneratorSize = 'small' | 'medium' | 'large'
export type GeneratorDepth = 'basic' | 'standard' | 'detailed'
export type GeneratorSecretRoomDisplay = 'conceal' | 'fog'
export interface GeneratorOptions {
  archetype: GeneratorArchetype
  packId?: string
  size?: GeneratorSize
  seed?: number
  /** Detail level for the riverside district. Defaults to the existing standard street scene. */
  depth?: GeneratorDepth
  /** Use a common road network when comparing districts across themes. */
  streetLayout?: StreetOptions['layout']
  name?: string
  includeSecretRoom?: boolean
  secretRoomDisplay?: GeneratorSecretRoomDisplay
  timeOfDay?: TimeOfDay
  weather?: WeatherKind
  artStyle2D?: ArtStyle2D
}

export const GENERATOR_PRESETS = [
  { archetype: 'interior', title: '室内建筑', subtitle: '共墙厅堂、生活设施与可剖切屋顶', defaultName: '边境驿站', defaultSecretRoom: false },
  { archetype: 'dungeon', title: '探索地城', subtitle: '沿廊探索地下室群，寻找封存的密室', defaultName: '地下封存库', defaultSecretRoom: true },
  { archetype: 'wilderness', title: '林溪营地', subtitle: '穿过林地与浅溪，沿桥抵达营地', defaultName: '溪岸营地', defaultSecretRoom: false },
  { archetype: 'street', title: '河畔街区', subtitle: '沿街商住、滨河绿地与跨河通路', defaultName: '河畔街区', defaultSecretRoom: false },
] as const

interface ServiceRoomProfile {
  purpose: string
  props: readonly [GeneratedProp, GeneratedProp]
}

interface GeneratorProfile {
  industrial: boolean
  exterior: WallV2['style']
  cabin: WallV2['style']
  floor: MaterialCategory
  roofs: readonly RoofStyle[]
  shingles: readonly RoofMaterialKind[]
  colors: readonly string[]
  table: GeneratedProp
  seat: GeneratedProp
  rooms: readonly [string, string, string, string, string]
  vault: {
    name: string
    cacheName: string
    clueTitle: string
    text: string
    cacheCategory?: GeneratedProp
    floor?: MaterialCategory
  }
  environment?: { timeOfDay: TimeOfDay; weather: WeatherKind }
  interior?: {
    ground: MaterialCategory
    serviceRooms: readonly [ServiceRoomProfile, ServiceRoomProfile, ServiceRoomProfile, ServiceRoomProfile]
  }
  dungeon?: {
    galleryName: string
    galleryProp: GeneratedProp
    wallStyle: WallV2['style']
    floor: MaterialCategory
    chambers: readonly { name: string; prop: GeneratedProp }[]
    chamberLight: GeneratedProp
  }
  wilderness?: {
    ground: MaterialCategory
    road: MaterialCategory
    shelterName: string
    tentName: string
    campLight: GeneratedProp
    coastal?: boolean
  }
}

const profiles = {
  'fantasy-medieval': {
    industrial: false, exterior: 'tavern-masonry', cabin: 'timber-cabin', floor: 'wood-floor',
    roofs: ['gable', 'hip'], shingles: ['terracotta', 'wood-shingle', 'slate'],
    colors: ['#ffb35c', '#ff8c3a'], table: 'trestle-table', seat: 'wooden-bench',
    rooms: ['主厅', '厨房', '客房', '储藏室', '随从房'],
    vault: { name: '密藏室', cacheName: '封蜡宝箱', clueTitle: '封印的来历', text: '宝箱的蜡印与失踪信使的纹章相同。' },
  },
  'fairytale-riverside': {
    industrial: false, exterior: 'plaster-timber', cabin: 'timber-cabin', floor: 'wood-floor',
    roofs: ['gable', 'hip'], shingles: ['terracotta', 'slate'], colors: ['#ffc778', '#ffac89', '#c7a0ed'],
    table: 'trestle-table', seat: 'wooden-bench', rooms: ['手工坊', '果酱厨房', '阁楼客房', '储物间', '溪岸门厅'],
    environment: { timeOfDay: 'noon', weather: 'clear' },
    vault: { name: '树根密室', cacheName: '彩漆宝匣', clueTitle: '不长在树上的果实', text: '只有溪桥的倒影能照出这颗种子的果实。' },
    wilderness: {
      ground: 'ground-grass', road: 'path-gravel', shelterName: '果木溪小屋', tentName: '花坡营帐', campLight: 'campfire',
    },
  },
  'cyberpunk-industrial': {
    industrial: true, exterior: 'plaster-timber', cabin: 'plaster-timber', floor: 'basalt-floor',
    roofs: ['flat'], shingles: ['stone', 'slate'], colors: ['#39e6ff', '#ff9b3d', '#ff4fd8'],
    table: 'watch-table', seat: 'stool', rooms: ['控制大厅', '机房', '休眠舱', '货仓', '值班室'],
    vault: { name: '离线档案库', cacheName: '封存数据匣', clueTitle: '封印的来历', text: '数据匣保存着失踪运输队的最后坐标。' },
  },
  'cthulhu-investigation': {
    industrial: false, exterior: 'tavern-masonry', cabin: 'plaster-timber', floor: 'wood-floor',
    roofs: ['gable', 'hip'], shingles: ['slate'], colors: ['#e8b86d', '#7eb894', '#c9935b'],
    table: 'watch-table', seat: 'wooden-bench', rooms: ['书房大厅', '密档室', '起居室', '地下储藏室', '玄关'],
    environment: { timeOfDay: 'dusk', weather: 'fog' },
    vault: {
      name: '禁忌档案室', cacheName: '神秘卷宗箱', clueTitle: '明晚的借阅记录',
      text: '卷宗的借阅记录写着调查员的名字，日期却是明晚。煤气灯泛绿时，墙里便传来翻页声。',
    },
    interior: { ground: 'ground-loam', serviceRooms: [
      { purpose: 'archive', props: ['tool-rack', 'watch-table'] },
      { purpose: 'living', props: ['trestle-table', 'wooden-bench'] },
      { purpose: 'stores', props: ['crate', 'barrel'] },
      { purpose: 'foyer', props: ['wooden-bench', 'tool-rack'] },
    ] },
    dungeon: {
      galleryName: '地下接待厅与档案走廊', galleryProp: 'watch-table',
      wallStyle: 'ruins-stone', floor: 'stone-floor', chamberLight: 'candle-cluster', chambers: [
        { name: '抄录室', prop: 'watch-table' }, { name: '封存库', prop: 'crate' },
        { name: '仪式间', prop: 'stone-altar' }, { name: '标本室', prop: 'tool-rack' },
      ],
    },
    wilderness: {
      ground: 'ground-loam', road: 'path-gravel', shelterName: '旧园丁小屋', tentName: '调查营帐', campLight: 'brazier',
    },
  },
  'modern-urban': {
    industrial: false, exterior: 'plaster-timber', cabin: 'plaster-timber', floor: 'basalt-floor',
    roofs: ['flat'], shingles: ['stone', 'slate'], colors: ['#f4f7ff', '#ffdca8', '#78c5ff'],
    table: 'watch-table', seat: 'stool', rooms: ['开放办公区', '茶水间', '会议室', '设备间', '接待处'],
    environment: { timeOfDay: 'noon', weather: 'clear' },
    vault: {
      name: '机密资料室', cacheName: '加密文件柜', cacheCategory: 'tool-rack', clueTitle: '凌晨三点的门禁记录',
      text: '一张已注销的工牌在凌晨三点刷开了机房。调出当时的监控，只能看到前一晚的录像。',
    },
    interior: { ground: 'ground-gravel', serviceRooms: [
      { purpose: 'kitchen', props: ['counter-kitchen', 'stool'] },
      { purpose: 'meeting', props: ['watch-table', 'wooden-bench'] },
      { purpose: 'equipment', props: ['tool-rack', 'crate'] },
      { purpose: 'reception', props: ['counter-kitchen', 'stool'] },
    ] },
    dungeon: {
      galleryName: '门禁前厅与设备走廊', galleryProp: 'watch-table',
      wallStyle: 'plaster-timber', floor: 'basalt-floor', chamberLight: 'lantern', chambers: [
        { name: '监控室', prop: 'watch-table' }, { name: '配电室', prop: 'tool-rack' },
        { name: '库房', prop: 'crate' }, { name: '值班室', prop: 'wooden-bench' },
      ],
    },
    wilderness: {
      ground: 'ground-gravel', road: 'path-cobble', shelterName: '河岸巡查站', tentName: '应急帐篷', campLight: 'lantern',
    },
  },
  'ocean-archipelago': {
    industrial: false, exterior: 'timber-cabin', cabin: 'timber-cabin', floor: 'wood-floor',
    roofs: ['hip', 'gable'], shingles: ['wood-shingle', 'terracotta'], colors: ['#ffc96b', '#ff9b42', '#7be3d4'],
    table: 'trestle-table', seat: 'wooden-bench', rooms: ['港务大厅', '补给库', '船长室', '观测室', '栈桥小屋'],
    environment: { timeOfDay: 'dawn', weather: 'clear' },
    vault: {
      name: '海盗暗舱', cacheName: '防水铁箱', clueTitle: '无灯礁的潮汐表', floor: 'wood-floor',
      text: '铁箱里的潮汐表圈出了无灯礁。退潮后，礁石上的三道凿痕会指向沉船的货舱。',
    },
    interior: { ground: 'ground-loam', serviceRooms: [
      { purpose: 'stores', props: ['crate', 'barrel'] },
      { purpose: 'quarters', props: ['watch-table', 'wooden-bench'] },
      { purpose: 'lookout', props: ['watch-table', 'tool-rack'] },
      { purpose: 'shelter', props: ['wooden-bench', 'crate'] },
    ] },
    dungeon: {
      galleryName: '码头入口与下层舱道', galleryProp: 'watch-table',
      wallStyle: 'timber-cabin', floor: 'wood-floor', chamberLight: 'lantern', chambers: [
        { name: '湿货舱', prop: 'barrel' }, { name: '索具库', prop: 'tool-rack' },
        { name: '走私货仓', prop: 'crate' }, { name: '海图室', prop: 'watch-table' },
      ],
    },
    wilderness: {
      ground: 'ground-loam', road: 'path-gravel', shelterName: '潮滩守望屋', tentName: '海滩营帐', campLight: 'campfire', coastal: true,
    },
  },
} as const satisfies Record<string, GeneratorProfile>

export type GeneratorPackId = keyof typeof profiles

type Dimensions = readonly [width: number, depth: number, height: number]
const dimensions = {
  'trestle-table': [1800, 850, 760], 'watch-table': [1600, 800, 950], 'wooden-bench': [1500, 400, 450],
  stool: [440, 440, 480], 'counter-kitchen': [1600, 750, 950], 'stove-masonry': [850, 850, 1600],
  'tool-rack': [1100, 500, 1750], bed: [1050, 2100, 550], crate: [850, 800, 800], barrel: [650, 650, 950],
  lantern: [320, 320, 1650], 'iron-cage': [1200, 1100, 1750], sarcophagus: [1050, 2100, 950],
  'stone-altar': [1350, 800, 1000], brazier: [650, 650, 800], 'column-base': [650, 650, 2300],
  'candle-cluster': [450, 350, 500], 'rubble-pile': [1100, 850, 550], 'pine-tree': [1700, 1700, 4500],
  'dead-tree': [1200, 1200, 3200], 'broadleaf-tree': [2100, 2000, 3800], shrub: [950, 800, 850], fern: [650, 550, 500], boulder: [1100, 900, 850],
  tent: [2200, 1900, 1600], campfire: [850, 850, 450], 'fallen-log': [1700, 500, 450], rucksack: [450, 400, 600],
  'bridge-rail': [2200, 180, 950],
  'street-lamp': [520, 520, 2750], 'stone-well': [1350, 1350, 2150], 'handcart': [1750, 1050, 980],
  'notice-board': [1350, 360, 2050], 'wooden-fence': [2000, 200, 1050], 'hay-bale': [1100, 820, 740],
} as const satisfies Partial<Record<PropCategory, Dimensions>>
export type GeneratedProp = keyof typeof dimensions

function rectangle(x: number, y: number, width: number, height: number): PointMm[] {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
}

/** One private, mutable construction context per call. Only the parsed document reaches the caller. */
class ScenePlan {
  readonly rng
  readonly seed
  readonly theme: GeneratorProfile
  readonly size
  readonly depth
  readonly streetLayout
  readonly secret
  readonly reserveVaultSpace
  readonly secretRoomDisplay
  readonly floorId
  doc: WorldDocumentV2

  constructor(options: GeneratorOptions) {
    const preset = GENERATOR_PRESETS.find(item => item.archetype === options.archetype)
    if (!preset) throw new RangeError('Unknown generator archetype')
    const seed = options.seed ?? 1
    this.rng = createSeededRng(seed)
    this.seed = seed >>> 0
    this.size = options.size ?? 'medium'
    this.depth = options.depth ?? 'standard'
    this.secret = options.includeSecretRoom ?? preset.defaultSecretRoom
    // A preview with an explicit display mode keeps the public layout when the vault is toggled.
    this.reserveVaultSpace = this.secret || options.secretRoomDisplay !== undefined
    this.secretRoomDisplay = options.secretRoomDisplay ?? 'fog'
    const packId = options.packId ?? 'fantasy-medieval'
    this.streetLayout = options.streetLayout ?? (packId === 'fantasy-medieval' || packId === 'fairytale-riverside' ? 'terraced' : 'detached')
    this.theme = Object.hasOwn(profiles, packId) ? profiles[packId as GeneratorPackId] : profiles['fantasy-medieval']
    const outdoor = options.archetype === 'wilderness' || options.archetype === 'street'
    const theme = this.theme.industrial ? 'cyberpunk' : outdoor ? 'outdoor' : 'indoor'
    this.doc = createBlankWorld({ theme, name: options.name ?? preset.defaultName })
    this.doc.packId = packId
    this.doc.id = `generated-${packId}-${options.archetype}-${this.size}-${this.seed}`
    this.floorId = this.doc.floors[0].id
    const env = this.doc.environment
    const defaults = this.theme.environment
    env.timeOfDay = options.timeOfDay ?? (options.archetype === 'dungeon' ? 'night' : defaults?.timeOfDay ?? env.timeOfDay)
    env.sunElevationDeg = { dawn: 12, noon: 50, dusk: 14, night: 5 }[env.timeOfDay]
    const wildernessWeather = options.archetype === 'wilderness' ? wildernessTerrainProfile(packId)?.weather : undefined
    env.weather = options.weather ?? wildernessWeather ?? defaults?.weather ?? env.weather
    env.artStyle2D = options.artStyle2D ?? env.artStyle2D
  }

  ground(width: number, height: number, material: MaterialCategory) {
    this.doc.floors[0].boundsMm = { x: 0, y: 0, width, height }
    Object.assign(this.doc.terrainAreas[0], { polygonMm: rectangle(0, 0, width, height), material })
  }

  room(x: number, y: number, width: number, depth: number, name: string, purpose: string,
    style: WallV2['style'] = this.theme.exterior, material: MaterialCategory = this.theme.floor, hidden = false): RoomV2 {
    return this.polygonRoom({ polygonMm: rectangle(x, y, width, depth), name, purpose, wallStyle: style,
      floorMaterial: material, visibility: hidden ? 'gm' : 'public' })
  }

  polygonRoom(input: Omit<AddRoomInput, 'floorId'>): RoomV2 {
    const added = addRoomWithSharedWalls(this.doc, { ...input, floorId: this.floorId })
    this.doc = added.doc
    return this.doc.rooms[this.doc.rooms.length - 1]
  }

  roof(chimney?: PointMm) {
    const building = this.doc.buildings[0]
    building.name = this.doc.name
    const style = this.rng.pick(this.theme.roofs)
    building.roof = { style, material: this.rng.pick(this.theme.shingles),
      pitchDeg: style === 'flat' ? 0 : 32, ridgeAxis: 'auto', overhangMm: 250,
      ...(chimney ? { hasChimney: true, chimneyPositionMm: chimney } : {}) }
  }

  opening(wall: WallV2, kind: 'door' | 'window', secret = false) {
    const fit = clampOpeningOnWall(wall, wallLengthMm(wall) / 2, kind === 'door' ? 1150 : 1400)
    if (!fit) throw new Error(`Cannot fit ${kind} on ${wall.id}`)
    wall.openings.push({ ...fit, id: `${wall.id}-${kind}`, wallId: wall.id, kind, secret, revealed: false,
      sillMm: kind === 'door' ? 0 : 950, heightMm: kind === 'door' ? 2150 : 1100,
      state: kind === 'door' && !secret ? 'open' : 'closed', locked: secret })
  }

  sharedDoors() {
    const hidden = new Set(this.doc.rooms.filter(room => room.visibility === 'gm').map(room => room.id))
    for (const wall of this.doc.walls) {
      if (wall.roomIds.length === 2) this.opening(wall, 'door', wall.roomIds.some(id => hidden.has(id)))
    }
  }

  radius(category: GeneratedProp) {
    const [width, depth] = dimensions[category]
    return Math.hypot(width, depth) / 2
  }

  prop(category: GeneratedProp, x: number, y: number, room?: RoomV2, name: string = category): PropV2 {
    const [width, depth, height] = dimensions[category]
    const prop: PropV2 = { id: `prop-${this.doc.props.length + 1}`, floorId: this.floorId, category, name,
      positionMm: { x, y }, sizeMm: { width, depth, height }, elevationMm: 0, rotationDeg: 0,
      layer: category.endsWith('-tree') ? 'canopy' : 'object', visibility: room?.visibility ?? 'public',
      ...(room ? { roomId: room.id } : {}) }
    this.doc.props.push(prop)
    return prop
  }

  illuminate(prop: PropV2, color = this.rng.pick(this.theme.colors)) {
    prop.glow = { color, intensity: 0.75, radiusMm: 1600 }
    const light: LightV2 = { id: `light-${this.doc.lights.length + 1}`, floorId: this.floorId, positionMm: prop.positionMm,
      elevationMm: prop.elevationMm + prop.sizeMm.height, radiusMm: 3400, intensity: 4.5, color,
      visibility: prop.visibility, ...(prop.roomId ? { roomId: prop.roomId } : {}) }
    this.doc.lights.push(light)
    return light
  }

  vault(x: number, y: number, width: number, depth: number, lightColor?: string) {
    const vault = this.theme.vault
    const room = this.room(x, y, width, depth, vault.name, 'vault',
      this.doc.buildings[0].wallStyle, vault.floor ?? 'stone-floor', true)
    const cache = this.prop(vault.cacheCategory ?? 'crate', x + 1000, y + 1000, room, vault.cacheName)
    this.illuminate(this.prop('lantern', x + width - 650, y + 650, room), lightColor)
    this.doc.notes.push({ id: 'vault-clue', floorId: this.floorId, positionMm: cache.positionMm, visibility: 'gm',
      kind: 'clue', title: vault.clueTitle, text: vault.text })
    if (this.secretRoomDisplay === 'fog') {
      this.doc.privacyMasks.push({ id: 'vault-mask', floorId: this.floorId, polygonMm: room.polygonMm, preservePublicRooms: true })
    }
  }
}

export type { ScenePlan }

export function generateProceduralWorld(options: GeneratorOptions): WorldDocumentV2 {
  const scene = new ScenePlan(options)
  const generate = { interior: generateInterior, dungeon: generateDungeon, wilderness: generateWilderness, street: generateStreet }
  generate[options.archetype](scene)
  return parseWorldBlueprint(scene.doc)
}
