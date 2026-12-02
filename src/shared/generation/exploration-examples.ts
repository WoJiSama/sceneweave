import type { z } from 'zod'
import type { explorationRecipeSchema } from './exploration.js'

type Recipe = z.input<typeof explorationRecipeSchema>
type Point = { x: number; y: number }
const at = (x: number, y: number): Point => ({ x, y })

export const sewerExploration = {
  title: '灰渠城下水道', widthMm: 36000, heightMm: 28000,
  recipe: {
    kind: 'exploration', finish: 'ink',
    spaces: [
      { id: 'watch', name: '井盖与值班室', role: 'watch', at: at(5500, 4920), widthMm: 5800, depthMm: 4150, shape: 'cut', entry: 'ladder' },
      { id: 'tools', name: '检修工具间', role: 'workshop', at: at(6450, 9250), widthMm: 5200, depthMm: 3500 },
      { id: 'archive', name: '废弃档案室', role: 'archive', at: at(6450, 15100), widthMm: 6600, depthMm: 3900,
        clearSides: ['south'] },
      { id: 'hideout', name: '走私者藏身处', role: 'refuge', at: at(2900, 22200), widthMm: 3250, depthMm: 3600, visibility: 'gm' },
      { id: 'chapel', name: '积水祷告室', role: 'shrine', at: at(9600, 22750), widthMm: 7200, depthMm: 6500, shape: 'cave',
        pool: { side: 'south', radiusMm: 1500, depthMm: 700 } },
      { id: 'west-high', name: '北桥西侧检修走道', role: 'walkway', at: at(15400, 7520), widthMm: 3200, depthMm: 7240 },
      { id: 'west-low', name: '西侧旧渠沿', role: 'walkway', at: at(15550, 19900), widthMm: 2900, depthMm: 7300 },
      { id: 'east-high', name: '北桥东侧检修走道', role: 'walkway', at: at(20400, 8260), widthMm: 2800, depthMm: 8300 },
      { id: 'east-low', name: '南桥东侧渠沿', role: 'walkway', at: at(20300, 18700), widthMm: 2600, depthMm: 6240 },
      { id: 'pump', name: '抽水机房', role: 'pump', at: at(28800, 5830), widthMm: 7700, depthMm: 5500, shape: 'cut', facing: 'west' },
      { id: 'service', name: '维修出口', role: 'entry', at: at(31100, 11300), widthMm: 5500, depthMm: 3200, elevationMm: 1500, shape: 'open', entry: 'gate' },
      { id: 'settling', name: '圆形沉降池', role: 'junction', at: at(27200, 17300), widthMm: 5600, depthMm: 5600, shape: 'round' },
      { id: 'collapse', name: '旧支渠坍塌端', role: 'collapse', at: at(32500, 24600), widthMm: 4100, depthMm: 4450, shape: 'cave' },
    ],
    passages: [
      { id: 'watch-walk', from: 'watch', to: 'west-high', kind: 'corridor', widthMm: 1500 },
      { id: 'tools-walk', from: 'tools', to: 'west-high', kind: 'corridor', widthMm: 1350 },
      { id: 'tools-archive', from: 'tools', to: 'archive', kind: 'corridor', widthMm: 1350 },
      { id: 'archive-chapel', from: 'archive', to: 'chapel', kind: 'tunnel', widthMm: 1200, fromSide: 'south', toSide: 'north',
        tunnelProfile: 'natural' },
      { id: 'hidden-tunnel', from: 'archive', to: 'hideout', kind: 'tunnel', condition: 'secret', widthMm: 1000,
        fromSide: 'south', toSide: 'north', via: [at(4030, 19000)] },
      { id: 'chapel-walk', from: 'chapel', to: 'west-low', kind: 'tunnel', widthMm: 1250, fromSide: 'east', toSide: 'west', tunnelProfile: 'natural' },
      { id: 'west-bank', from: 'west-high', to: 'west-low', kind: 'tunnel', widthMm: 1580, condition: 'wet', tunnelProfile: 'natural' },
      { id: 'north-bridge', from: 'west-high', to: 'east-high', kind: 'bridge', widthMm: 1800, alignmentMm: 5200, condition: 'exposed' },
      { id: 'south-bridge', from: 'west-low', to: 'east-low', kind: 'bridge', widthMm: 1250, deck: 'timber', alignmentMm: 19100 },
      { id: 'east-bank', from: 'east-high', to: 'east-low', kind: 'corridor', widthMm: 1700 },
      { id: 'pump-walk', from: 'east-high', to: 'pump', kind: 'corridor', widthMm: 1650 },
      { id: 'service-stairs', from: 'east-high', to: 'service', kind: 'stairs', widthMm: 1350, fromSide: 'east', toSide: 'west', stairProfile: 'cut-stone' },
      { id: 'settling-walk', from: 'east-low', to: 'settling', kind: 'corridor', widthMm: 1650, fromSide: 'east', toSide: 'west' },
      { id: 'old-outflow', from: 'settling', to: 'collapse', kind: 'tunnel', widthMm: 1400, condition: 'collapsed', fromSide: 'south', toSide: 'west' },
    ],
    channels: [{ id: 'main-channel', widthMm: 2000, dropMm: 1250, points: [
      { ...at(18000, 770), widthMm: 1720 }, { ...at(18000, 2200), widthMm: 2810 }, at(18000, 3830),
      at(18000, 23700), { ...at(18230, 24900), widthMm: 3000 }, { ...at(17950, 25950), widthMm: 2560 },
      { ...at(17520, 27200), widthMm: 1830 },
    ] }],
  } satisfies Recipe,
}

export const mineExploration = {
  title: '断锤矿井', widthMm: 30000, heightMm: 23800,
  recipe: {
    kind: 'exploration', finish: 'lit',
    spaces: [
      { id: 'lift', name: '升降井值守处', role: 'watch', at: at(5000, 5200), widthMm: 4900, depthMm: 4650, entry: 'ladder' },
      { id: 'crossing', name: '挑高叉洞', role: 'gallery', at: at(14300, 5950), widthMm: 6200, depthMm: 6400, shape: 'cave' },
      { id: 'workshop', name: '修镐工房', role: 'workshop', at: at(24700, 6100), widthMm: 5850, depthMm: 3950, shape: 'cut' },
      { id: 'storage', name: '锁住的机件仓', role: 'storage', at: at(4800, 14500), widthMm: 4750, depthMm: 3750 },
      { id: 'descent', name: '下层转运台', role: 'gallery', at: at(14400, 17600), widthMm: 5700, depthMm: 5800, shape: 'open', elevationMm: -1750 },
      { id: 'shrine', name: '井下祭台', role: 'shrine', at: at(24400, 17300), widthMm: 6950, depthMm: 6350, shape: 'cave', elevationMm: -1750 },
    ],
    passages: [
      { id: 'lift-crossing', from: 'lift', to: 'crossing', kind: 'tunnel', widthMm: 1480, tunnelProfile: 'natural' },
      { id: 'crossing-work', from: 'crossing', to: 'workshop', kind: 'tunnel', widthMm: 1300, tunnelProfile: 'natural' },
      { id: 'locked-stores', from: 'lift', to: 'storage', kind: 'corridor', condition: 'barred', widthMm: 1200 },
      { id: 'descent-stairs', from: 'crossing', to: 'descent', kind: 'stairs', widthMm: 1650, stairProfile: 'cut-stone' },
      { id: 'lower-gallery', from: 'descent', to: 'shrine', kind: 'tunnel', widthMm: 1380, tunnelProfile: 'natural' },
    ],
  } satisfies Recipe,
}
