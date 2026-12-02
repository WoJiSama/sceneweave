import type { z } from 'zod'
import type { PointMm } from '../model/scene.js'
import { explorationRecipeSchema, type ExplorationBrief, type ExplorationDesign } from './exploration.js'

type RecipeInput = z.input<typeof explorationRecipeSchema>
type Space = RecipeInput['spaces'][number]
type Passage = NonNullable<RecipeInput['passages']>[number]
type Walk = ExplorationDesign['walkthroughs'][number]
type DesignLink = Passage & { optional?: 'alternate' | 'secret'; lockedWith?: string }
interface Setting {
  size: { widthMm: number; heightMm: number }
  activity: string
  spaces: Space[]
  links: DesignLink[]
  channels?: RecipeInput['channels']
  required: string[]
  walks: { route: Walk; alternate?: boolean; keyed?: boolean }[]
  compare: ExplorationDesign['compare']
}

const at = (x: number, y: number): PointMm => ({ x, y })
const space = (id: string, name: string, role: Space['role'], x: number, y: number, widthMm: number, depthMm: number,
  props: Partial<Pick<Space, 'shape' | 'entry' | 'elevationMm' | 'visibility' | 'clearSides' | 'pool' | 'facing' | 'outlineMm'>> = {}): Space =>
  ({ id, name, role, at: at(x, y), widthMm, depthMm, ...props })
const link = (id: string, from: string, to: string, reason: string, options: Omit<DesignLink, 'id' | 'from' | 'to' | 'reason' | 'kind'> & Pick<Partial<Passage>, 'kind'> = {}): DesignLink =>
  ({ id, from, to, reason, ...options, kind: options.kind ?? 'corridor' })
const walk = (id: string, name: string, from: string, passages: string[], widthMm = 1000, afterUnlock?: string[]): Walk =>
  ({ id, name, from, passages, widthMm, ...(afterUnlock && { afterUnlock }) })
const outline = (points: [number, number][]) => points.map(([x, y]) => at(x, y))

const sewer: Setting = {
  size: { widthMm: 36000, heightMm: 28000 },
  activity: '值守工人巡视北闸，从工具库领用备件，经东岸检修抽水机，再到南侧沉砂室清淤。',
  spaces: [
    space('watch', '街井值守室', 'watch', 8200, 5190, 5640, 4420, { entry: 'ladder', clearSides: ['east', 'south'], outlineMm: outline([
      [5410,3370],[7580,3370],[7580,2780],[10100,2780],[10100,3420],[11050,3420],[11050,7000],[9400,7000],[9400,7200],[5410,7200],
    ]) }),
    space('tools', '检修工具库', 'storage', 8440, 9980, 5660, 3380, { clearSides: ['east'], outlineMm: outline([
      [6270,8370],[10700,8370],[10700,11220],[9780,11220],[9780,11750],[6270,11750],[6270,11450],[5040,11450],[5040,8730],[6270,8730],
    ]) }),
    space('archive', '旧闸册档案室', 'archive', 6600, 14700, 6350, 3820, { clearSides: ['north', 'south'], outlineMm: outline([
      [3360,12830],[8540,12830],[8540,13190],[9710,13190],[9710,16650],[3360,16650],
    ]) }),
    space('chapel', '沉水祷告室', 'shrine', 9460, 22780, 7150, 6900, { shape: 'cave', pool: { side: 'south', radiusMm: 1750, depthMm: 850 }, outlineMm: outline([
      [6570,19220],[9760,19220],[10320,19340],[10870,19790],[11110,20420],[11680,20660],[12440,20810],[12830,21380],
      [12830,24640],[12480,25030],[11990,25160],[10820,25930],[10140,26020],[9620,25880],[8680,26070],[7990,26120],
      [7400,25950],[6950,25590],[6810,25060],[6050,24510],[5810,24180],[5680,23650],[6000,22720],[6060,22240],
      [5880,21170],[6030,20620],[6140,20370],[6250,19610],
    ]) }),
    space('hideout', '走私者藏身处', 'refuge', 3020, 22150, 3240, 3440, { visibility: 'gm' }),
    space('west-high', '北闸西检修厅', 'walkway', 14470, 7250, 4335, 8510, { outlineMm: outline([
      [13620,3830],[14710,3830],[15900,4527],[15900,7069],[16046,9054],[16345,10449],[17085,12340],[13400,12340],
      [13190,11120],[12750,10700],[12750,4010],[13130,3890],
    ]) }),
    space('west-low', '南桥西卸泥台', 'walkway', 16280, 19540, 3770, 7359, { outlineMm: outline([
      [14180,16201],[17902,16201],[17950,17817],[17950,20282],[17643,21942],[16772,23447],[15300,23560],
      [15140,23400],[14600,23400],[14600,19520],[14220,18870],[14220,16870],
    ]) }),
    space('east-high', '北闸东检修厅', 'walkway', 19830, 8310, 4720, 10265, { outlineMm: outline([
      [18100,3673],[19750,3750],[20870,4100],[22820,4880],[22820,13938],[19965,13938],
      [19155,11620],[18395,9811],[18154,8766],[18100,7011],
    ]) }),
    space('east-low', '南桥东回流台', 'walkway', 21450, 18510, 2552, 5101, { outlineMm: outline([
      [20198,15999],[22750,15999],[22750,20690],[21840,21100],[21180,21100],[20250,20418],[20250,17783],
    ]) }),
    space('pump', '一级抽水机房', 'pump', 29350, 6800, 7560, 4970, { facing: 'west', clearSides: ['east', 'west'], outlineMm: outline([
      [25080,4970],[28070,4970],[28070,3850],[32640,3850],[32640,8140],[30230,8140],[30230,8820],[25080,8820],
    ]) }),
    space('service', '东街检修梯口', 'entry', 30040, 11450, 5000, 3450, { entry: 'gate', elevationMm: 1500, shape: 'open', outlineMm: outline([
      [27170,10120],[30500,10120],[31100,9750],[32170,9750],[32170,12450],[31420,12450],[30910,13200],[27170,13200],
    ]) }),
    space('settling', '回流沉砂室', 'junction', 27850, 16850, 6000, 5740, { shape: 'round', clearSides: ['south'], outlineMm: outline([
      [25410,15120],[25880,14510],[26420,13880],[26800,13470],[29190,13470],[29580,14020],[29910,14300],
      [30440,14870],[31410,15230],[31410,18010],[30300,18530],[29710,18910],[28870,18990],[28550,19390],
      [26260,19390],[25740,18990],[25410,18430],
    ]) }),
    space('collapse', '旧排水洞塌方', 'collapse', 31360, 24120, 4430, 4140, { outlineMm: outline([
      [30000,22560],[30390,22120],[31150,22320],[31730,22190],[32370,22270],[32990,22680],[33530,23950],
      [34130,24600],[34190,25140],[33920,25710],[32640,26210],[31960,25910],[31320,25860],[30140,26260],
      [29560,26020],[30010,25540],[29760,25150],[29760,22800],
    ]) }),
  ],
  links: [
    link('watch-walk', 'watch', 'west-high', '值守室正对北桥，短而开敞。', { condition: 'exposed', widthMm: 1500, alignmentMm: 5700 }),
    link('watch-tools', 'watch', 'tools', '轮值工人先到工具库领用备件。', { widthMm: 1200, fromSide: 'south', toSide: 'north', alignmentMm: 8070 }),
    link('tools-walk', 'tools', 'west-high', '工具库侧栅让有钥匙的人直接到北闸。', { lockedWith: 'tools', widthMm: 1350, alignmentMm: 9600 }),
    link('tools-archive', 'tools', 'archive', '旧检修廊还通向存放闸册的档案室。', { widthMm: 1350, fromSide: 'south', toSide: 'north', alignmentMm: 7400 }),
    link('archive-chapel', 'archive', 'chapel', '工人在旧祷告室留下避开值守室视线的路线。', { kind: 'tunnel', tunnelProfile: 'natural', widthMm: 1200, fromSide: 'south', toSide: 'north' }),
    link('chapel-walk', 'chapel', 'west-low', '旧祷告室的出口落在南侧卸泥台。', { kind: 'tunnel', tunnelProfile: 'natural', widthMm: 1250, alignmentMm: 22390 }),
    link('west-bank', 'west-high', 'west-low', '沿岸是捷径，夹在墙和渠水之间的铺面湿滑。', { kind: 'tunnel', condition: 'wet', widthMm: 1580,
      fromSide: 'south', toSide: 'north', via: [at(15490,13800), at(16100,14750)], outlineMm: outline([
        [14500,12340],[17085,12340],[17575,14462],[17902,16201],[15180,16201],[15050,15670],[14780,14850],[14490,13600],
      ]) }),
    link('east-bank', 'east-high', 'east-low', '东岸干燥步道连接检修梯和低处回流台。', { widthMm: 1720,
      fromSide: 'south', toSide: 'north', alignmentMm: 21465, outlineMm: outline([[19965,13938],[22820,13938],[22740,14950],[22750,15999],[20198,15999]]) }),
    link('north-bridge', 'west-high', 'east-high', '主要跨渠线较宽，并处在值守室的开阔轴线上。', { kind: 'bridge', widthMm: 1800, alignmentMm: 5700, condition: 'exposed' }),
    link('south-bridge', 'west-low', 'east-low', '卸泥工有一座窄石桥，桥面易湿。', { kind: 'bridge', widthMm: 1250, alignmentMm: 19200, condition: 'wet', optional: 'alternate' }),
    link('pump-walk', 'east-high', 'pump', '泵房靠渠的正门供检修人员快速进出。', { fromSide: 'east', toSide: 'west', widthMm: 1650, alignmentMm: 6580, lockedWith: 'tools' }),
    link('service-stairs', 'east-high', 'service', '地面检修入口经石阶下到东岸。', { kind: 'stairs', stairProfile: 'cut-stone', fromSide: 'east', toSide: 'west', widthMm: 1350, alignmentMm: 11510 }),
    link('settling-walk', 'east-low', 'settling', '清淤车从沉砂室将泥运到东岸回流台。', { fromSide: 'east', toSide: 'west', widthMm: 1650, alignmentMm: 17216 }),
    link('pump-gallery', 'pump', 'settling', '沿压力管检修，湿管廊可绕到泵房后方。', { fromSide: 'east', toSide: 'east',
      via: [at(33700,6610), at(34320,7270), at(34290,11570), at(34270,15310), at(33740,16610)], condition: 'wet', widthMm: 1200 }),
    link('old-outflow', 'settling', 'collapse', '弃用出水线被岩堆堵死，现用水路从沉砂室回主渠。', { kind: 'tunnel', fromSide: 'south', toSide: 'west',
      condition: 'collapsed', widthMm: 1400, via: [at(27380,21810), at(27780,22990)], outlineMm: outline([
        [26410,19390],[28390,19390],[28420,20240],[28610,21760],[29200,22670],[29760,22850],[29760,25040],
        [28910,25040],[28290,24790],[27590,24035],[27010,23420],[26620,22495],[26540,21860],[26425,20420],
      ]) }),
    link('hidden-tunnel', 'archive', 'hideout', '走私者通过旧闸册后方的暗门进出。', { kind: 'tunnel', condition: 'secret', optional: 'secret', fromSide: 'south', toSide: 'north', widthMm: 1000, via: [at(4030,19000)] }),
  ],
  channels: [{ id: 'main-channel', widthMm: 2000, dropMm: 1250, points: [
    [15560,1250,1740],[15720,2700,2450],[17000,4100,2200],[17000,7040,2200],[17100,8910,2120],
    [17370,10130,2140],[18120,11980,2190],[18770,14200,2440],[19050,16100,2300],[19100,17800,2300],
    [19100,20350,2300],[18870,22300,2520],[18000,24100,2780],[17050,25730,1930],[16850,26850,2040],
  ].map(([x, y, widthMm]) => ({ x, y, widthMm })) }],
  required: ['watch', 'tools', 'archive', 'chapel', 'west-high', 'west-low', 'east-high', 'east-low', 'service', 'pump', 'settling'],
  walks: [
    { route: walk('north-crossing', '街井经宽北桥到东岸', 'watch', ['watch-walk', 'north-bridge'], 1200) },
    { route: walk('north-to-return', '街井经北桥到南侧回流台', 'watch', ['watch-walk', 'north-bridge', 'east-bank'], 1300) },
    { route: walk('south-to-return', '街井经档案室和祷告室走窄南桥', 'watch',
      ['watch-tools', 'tools-archive', 'archive-chapel', 'chapel-walk', 'south-bridge']), alternate: true },
    { route: walk('service-to-pump', '东梯经沉砂室沿湿管廊到泵房', 'service',
      ['service-stairs', 'east-bank', 'settling-walk', 'pump-gallery']) },
    { route: walk('pump-shortcut', '拿到钥匙后从东梯走泵房正门', 'service', ['service-stairs', 'pump-walk'], 1150, ['pump-walk']), keyed: true },
  ],
  compare: [{ routes: ['north-to-return', 'south-to-return'], by: 'exposure' },
    { routes: ['north-to-return', 'south-to-return'], by: 'distance' },
    { routes: ['north-to-return', 'south-to-return'], by: 'width' },
    { routes: ['service-to-pump', 'pump-shortcut'], by: 'access' },
    { routes: ['service-to-pump', 'pump-shortcut'], by: 'distance' }],
}

const mine: Setting = {
  size: { widthMm: 33800, heightMm: 26400 },
  activity: '矿工从升降井集散，在工房检修工具。矿车在下层往返采掘面与转运台，矿工走宽石阶把装袋的矿料送回井口。',
  spaces: [
    space('lift', '升降井值守处', 'watch', 5560, 5480, 4900, 4650, { entry: 'ladder' }),
    space('crossing', '挑高分岔大厅', 'gallery', 14600, 6300, 8100, 6800, { shape: 'cave', outlineMm: outline([
      [11800,3850],[12510,3180],[15140,2820],[16800,3300],[17630,4070],[18500,4750],[18500,8140],
      [17500,9160],[17200,9780],[11400,9780],[10950,8690],[10800,7680],[10800,5050],
    ]) }),
    space('workshop', '矿车与工具工房', 'workshop', 24850, 6600, 5800, 4050),
    space('storage', '支护料库', 'storage', 5600, 14750, 4900, 4000),
    space('descent', '下层转运台', 'transfer', 14700, 18320, 5980, 5750, { elevationMm: -1750, outlineMm: outline([
      [12900,15445],[17270,15445],[17270,20280],[16240,20280],[16240,21190],[11770,21190],[11770,16300],[12900,16300],
    ]) }),
    space('face', '东侧采掘面', 'mine-face', 25400, 19360, 6900, 6250, { elevationMm: -1750 }),
    space('collapse', '尽头塌方旧采面', 'collapse', 31800, 19850, 2650, 4570, { elevationMm: -1750 }),
    space('hideout', '封在石壁内的检修间', 'refuge', 23950, 1460, 3480, 1840, { visibility: 'gm' }),
  ],
  links: [
    link('lift-crossing', 'lift', 'crossing', '井口卸下工具后进入宽分岔大厅。', { kind: 'tunnel', tunnelProfile: 'natural', widthMm: 1650 }),
    link('crossing-work', 'crossing', 'workshop', '工房靠近上层主路，可以送工具到采掘面。', { kind: 'tunnel', tunnelProfile: 'natural', widthMm: 1480 }),
    link('lift-storage', 'lift', 'storage', '升降井旁堆放支护材料和备件。', { widthMm: 1500 }),
    link('main-descent', 'crossing', 'descent', '宽石阶供工人搬运装袋的矿料，直接落到转运台。', { kind: 'stairs', stairProfile: 'cut-stone', widthMm: 1800, fromSide: 'south', toSide: 'north', alignmentMm: 15400 }),
    link('haul', 'descent', 'face', '在平缓的下层运输巷把矿料运回转运台。', { kind: 'tunnel', tunnelProfile: 'natural', fromSide: 'east', toSide: 'west', widthMm: 1450 }),
    link('service-descent', 'workshop', 'face', '工房有窄的维修石阶，快到采面但湿滑，重载适合走转运台。', { kind: 'stairs', stairProfile: 'cut-stone', widthMm: 1120, condition: 'wet', fromSide: 'south', toSide: 'north', optional: 'alternate' }),
    link('stores-cut', 'storage', 'crossing', '拿到支护料库的钥匙后，可以打开通向大厅的安全栅。', { lockedWith: 'storage', fromSide: 'east', toSide: 'south', via: [at(10600, 14100), at(12500, 13100)], widthMm: 1200 }),
    link('abandoned-cut', 'face', 'collapse', '塌方截断废弃采面，保留现用的东侧工作面。', { kind: 'tunnel', condition: 'collapsed', fromSide: 'east', toSide: 'west', widthMm: 1080, alignmentMm: 19850 }),
    link('hidden-work', 'workshop', 'hideout', '采掘班留下的检修间只从工房西北侧的暗门进入。', { condition: 'secret', optional: 'secret',
      fromSide: 'north', toSide: 'south', alignmentMm: 23400, widthMm: 850 }),
  ],
  required: ['lift', 'crossing', 'workshop', 'storage', 'descent', 'face'],
  walks: [
    { route: walk('haul-road', '从升降井经转运台到采掘面', 'lift', ['lift-crossing', 'main-descent', 'haul'], 1250) },
    { route: walk('wet-service', '从升降井经工房走窄湿维修梯到采掘面', 'lift', ['lift-crossing', 'crossing-work', 'service-descent']), alternate: true },
    { route: walk('store-key', '领取料库钥匙后直达分岔大厅', 'lift', ['lift-storage', 'stores-cut'], 1050, ['stores-cut']), keyed: true },
  ],
  compare: [{ routes: ['haul-road', 'wet-service'], by: 'width' }, { routes: ['haul-road', 'wet-service'], by: 'movement' }],
}

const dungeon: Setting = {
  size: { widthMm: 30000, heightMm: 24000 },
  activity: '地城由上层值守和补给空间维护，旧礼堂经石阶下接墓室，外侧岩洞曾供绕行。',
  spaces: [
    space('entry', '门房与岗哨', 'watch', 5780, 5350, 5000, 4300, { entry: 'gate' }),
    space('hall', '旧礼堂', 'gallery', 13900, 5550, 6400, 4840),
    space('stores', '守卫储藏间', 'storage', 5600, 12500, 5200, 3600),
    space('landing', '下层门厅', 'walkway', 14200, 15400, 5900, 4650, { elevationMm: -1500 }),
    space('crypt', '墓室', 'crypt', 23500, 15400, 6600, 5200, { elevationMm: -1500, clearSides: ['south'] }),
    space('cave', '外侧岩洞', 'gallery', 23200, 5350, 6050, 5400, { shape: 'cave' }),
    space('hideout', '封壁密室', 'refuge', 23800, 21500, 3650, 3300, { elevationMm: -1500, visibility: 'gm' }),
  ],
  links: [
    link('guard-hall', 'entry', 'hall', '由岗哨经开敞主廊到旧礼堂。', { condition: 'exposed', widthMm: 1650 }),
    link('supplies', 'entry', 'stores', '岗哨补给在靠近入口的守卫储藏间。', { widthMm: 1250 }),
    link('lower-hall', 'hall', 'landing', '礼堂下行的宽梯通往下层门厅。', { kind: 'stairs', stairProfile: 'cut-stone', widthMm: 1550 }),
    link('crypt-door', 'landing', 'crypt', '从下层门厅直接进入墓室。', { widthMm: 1450, lockedWith: 'stores' }),
    link('cave-access', 'hall', 'cave', '旧礼堂旁留有人工墙体接入天然岩洞的通路。', { kind: 'tunnel', tunnelProfile: 'natural', widthMm: 1200 }),
    link('cave-stair', 'cave', 'crypt', '湿石阶从岩洞接近墓室侧门，可绕过门厅。', { kind: 'stairs', stairProfile: 'cut-stone', widthMm: 1100, condition: 'wet', optional: 'alternate' }),
    link('sealed-crypt', 'crypt', 'hideout', '墓室壁后留有主持人可见的封壁密室。', { condition: 'secret', optional: 'secret', widthMm: 980 }),
  ],
  required: ['entry', 'hall', 'stores', 'landing', 'crypt', 'cave'],
  walks: [
    { route: walk('hall-walk', '从岗哨到下层门厅', 'entry', ['guard-hall', 'lower-hall'], 1200) },
    { route: walk('cave-walk', '从岗哨经湿岩洞进入墓室', 'entry', ['guard-hall', 'cave-access', 'cave-stair']), alternate: true },
    { route: walk('crypt-shortcut', '取钥匙后走墓室正门', 'entry', ['guard-hall', 'lower-hall', 'crypt-door'], 1150, ['crypt-door']), keyed: true },
  ],
  compare: [{ routes: ['cave-walk', 'crypt-shortcut'], by: 'access' }, { routes: ['cave-walk', 'crypt-shortcut'], by: 'width' }],
}

const settings: Record<ExplorationBrief['setting'], Setting> = { sewer, mine, dungeon }
export const explorationBriefSize = (setting: ExplorationBrief['setting']) => settings[setting].size

export function resolveExplorationBrief(brief: ExplorationBrief, { widthMm, heightMm }: Setting['size']) {
  const setting = settings[brief.setting]
  // Centre the plan in a larger frame while keeping the exact bank, bridge and landing joins.
  const dx = Math.floor((widthMm - setting.size.widthMm) / 2), dy = Math.floor((heightMm - setting.size.heightMm) / 2)
  const position = ({ x, y }: PointMm) => at(x + dx, y + dy)
  const spaces = setting.spaces.filter(row => row.visibility !== 'gm' || brief.secretRoom).map(row => ({ ...row,
    at: position(row.at), outlineMm: row.outlineMm?.map(position) }))
  const passages = setting.links.filter(row => row.optional === 'alternate' ? brief.alternateRoute : row.optional !== 'secret' || brief.secretRoom)
    .map(({ optional: _optional, lockedWith, ...row }) => {
      const keyAt = brief.keyedShortcut ? lockedWith : undefined
      const vertical = row.fromSide === 'north' || row.fromSide === 'south'
      const alignmentMm = row.alignmentMm === undefined ? undefined : row.alignmentMm + (vertical ? dx : dy)
      return { ...row, condition: keyAt ? 'barred' as const : row.condition, keyAt, alignmentMm, via: row.via?.map(position), outlineMm: row.outlineMm?.map(position) }
    })
  const channels = setting.channels?.map(row => ({ ...row, points: row.points.map(p => ({ ...p, ...position(p) })) }))
  const walkthroughs = setting.walks.filter(row => (!row.alternate || brief.alternateRoute) && (!row.keyed || brief.keyedShortcut)).map(row => row.route)
  // A keyed route can be the only entrance if the author chooses to omit an alternate.
  if (brief.setting === 'dungeon' && !brief.keyedShortcut) {
    walkthroughs.push(walk('crypt-direct', '经下层门厅到墓室', 'entry', ['guard-hall', 'lower-hall', 'crypt-door'], 1150))
  }
  return explorationRecipeSchema.parse({ kind: 'exploration', finish: brief.finish, mood: brief.mood, style: brief.style, spaces, passages, channels,
    design: { activity: brief.activity ?? setting.activity, requiredSpaces: setting.required, walkthroughs,
      compare: setting.compare.filter(row => row.routes.every(id => walkthroughs.some(route => route.id === id))) } })
}
