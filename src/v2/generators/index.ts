import { createBlankWorld } from '../core/starter-scenes.js'
import { addRoomWithSharedWalls, clampOpeningOnWall, wallLengthMm } from '../core/topology.js'
import type { AddRoomInput } from '../core/topology.js'
import { parseWorldBlueprint } from '../core/validate.js'
import type {
  ArtStyle2D, MaterialCategory, PointMm, PropCategory, PropV2, RoomV2, TimeOfDay, WallV2, WeatherKind, WorldDocumentV2,
} from '../core/world.js'
import { createSeededRng } from './rng.js'
import { generateInterior } from './interior-generator.js'
import { generateDungeon } from './dungeon-generator.js'
import { generateWilderness } from './wilderness-generator.js'

export type GeneratorArchetype = 'interior' | 'dungeon' | 'wilderness'
export type GeneratorSize = 'small' | 'medium' | 'large'
export interface GeneratorOptions {
  archetype: GeneratorArchetype
  packId?: string
  size?: GeneratorSize
  seed?: number
  name?: string
  includeSecretRoom?: boolean
  timeOfDay?: TimeOfDay
  weather?: WeatherKind
  artStyle2D?: ArtStyle2D
}

export const GENERATOR_PRESETS = [
  { archetype: 'interior', title: '室内建筑', subtitle: '共墙厅堂、生活设施与可剖切屋顶', defaultName: '边境驿站', defaultSecretRoom: false },
  { archetype: 'dungeon', title: '探索地城', subtitle: '沿廊探索地下室群，寻找封存的密室', defaultName: '地下封存库', defaultSecretRoom: true },
  { archetype: 'wilderness', title: '林溪营地', subtitle: '穿过林地与浅溪，沿桥抵达营地', defaultName: '溪岸营地', defaultSecretRoom: false },
] as const

const profiles = {
  fantasy: {
    industrial: false, exterior: 'tavern-masonry', cabin: 'timber-cabin', floor: 'wood-floor',
    roofs: ['gable', 'hip'], shingles: ['terracotta', 'wood-shingle', 'slate'],
    colors: ['#ffb35c', '#ff8c3a'], table: 'trestle-table', seat: 'wooden-bench',
    rooms: ['主厅', '厨房', '客房', '储藏室', '随从房'],
  },
  cyber: {
    industrial: true, exterior: 'plaster-timber', cabin: 'plaster-timber', floor: 'basalt-floor',
    roofs: ['flat'], shingles: ['stone', 'slate'], colors: ['#39e6ff', '#ff9b3d', '#ff4fd8'],
    table: 'watch-table', seat: 'stool', rooms: ['控制大厅', '机房', '休眠舱', '货仓', '值班室'],
  },
} as const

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
} as const satisfies Partial<Record<PropCategory, Dimensions>>
export type GeneratedProp = keyof typeof dimensions

function rectangle(x: number, y: number, width: number, height: number): PointMm[] {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
}

/** One private, mutable construction context per call. Only the parsed document reaches the caller. */
class ScenePlan {
  readonly rng
  readonly theme
  readonly size
  readonly secret
  readonly floorId
  doc: WorldDocumentV2

  constructor(options: GeneratorOptions) {
    const preset = GENERATOR_PRESETS.find(item => item.archetype === options.archetype)
    if (!preset) throw new RangeError('Unknown generator archetype')
    const seed = options.seed ?? 1
    this.rng = createSeededRng(seed)
    this.size = options.size ?? 'medium'
    this.secret = options.includeSecretRoom ?? preset.defaultSecretRoom
    const packId = options.packId ?? 'fantasy-medieval'
    this.theme = packId === 'cyberpunk-industrial' ? profiles.cyber : profiles.fantasy
    const theme = this.theme.industrial ? 'cyberpunk' : options.archetype === 'wilderness' ? 'outdoor' : 'indoor'
    this.doc = createBlankWorld({ theme, name: options.name ?? preset.defaultName })
    this.doc.packId = packId
    this.doc.id = `generated-${packId}-${options.archetype}-${this.size}-${seed >>> 0}`
    this.floorId = this.doc.floors[0].id
    const env = this.doc.environment
    env.timeOfDay = options.timeOfDay ?? (options.archetype === 'dungeon' ? 'night' : env.timeOfDay)
    env.sunElevationDeg = { dawn: 12, noon: 50, dusk: 14, night: 5 }[env.timeOfDay]
    env.weather = options.weather ?? env.weather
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
    building.roof = { style: this.rng.pick(this.theme.roofs), material: this.rng.pick(this.theme.shingles),
      pitchDeg: this.theme.industrial ? 0 : 32, ridgeAxis: 'auto', overhangMm: 250,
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
    this.doc.lights.push({ id: `light-${this.doc.lights.length + 1}`, floorId: this.floorId, positionMm: prop.positionMm,
      elevationMm: prop.elevationMm + prop.sizeMm.height, radiusMm: 3400, intensity: 4.5, color,
      visibility: prop.visibility, ...(prop.roomId ? { roomId: prop.roomId } : {}) })
  }

  vault(x: number, y: number, width: number, depth: number) {
    const room = this.room(x, y, width, depth, this.theme.industrial ? '离线档案库' : '密藏室', 'vault',
      this.doc.buildings[0].wallStyle, 'stone-floor', true)
    const cache = this.prop('crate', x + 1000, y + 1000, room, this.theme.industrial ? '封存数据匣' : '封蜡宝箱')
    this.illuminate(this.prop('lantern', x + width - 650, y + 650, room))
    this.doc.notes.push({ id: 'vault-clue', floorId: this.floorId, positionMm: cache.positionMm, visibility: 'gm',
      kind: 'clue', title: '封印的来历', text: this.theme.industrial ? '数据匣保存着失踪运输队的最后坐标。' : '宝箱的蜡印与失踪信使的纹章相同。' })
    this.doc.privacyMasks.push({ id: 'vault-mask', floorId: this.floorId, polygonMm: room.polygonMm, preservePublicRooms: true })
  }
}

export type { ScenePlan }

export function generateProceduralWorld(options: GeneratorOptions): WorldDocumentV2 {
  const scene = new ScenePlan(options)
  const generate = { interior: generateInterior, dungeon: generateDungeon, wilderness: generateWilderness }
  generate[options.archetype](scene)
  return parseWorldBlueprint(scene.doc)
}
