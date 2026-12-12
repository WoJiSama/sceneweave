import type { TokenBaseProfile, TokenKit } from '@sceneweave/core'
import { form, node, oval, relief, tip } from './sculpt.js'

type BasePreset = Omit<TokenBaseProfile, 'footprintMm'> & { id: string; name: string }
export const miniatureBasePresets: readonly BasePreset[] = [
  { id: 'blue-paving', name: '青石砖台', shape: 'round',
    finish: { kind: 'worn', intensity: 38 },
    style: { thicknessMm: 125, pattern: 'paving', topColor: '#596972', edgeColor: '#273339', accentColor: '#b29765',
      patternColor: '#34454c', rim: true, repeat: 1, bearingDeg: 15 } },
  { id: 'inn-floor', name: '旧栈木台', shape: 'square',
    finish: { kind: 'worn', intensity: 52 },
    style: { thicknessMm: 110, pattern: 'planks', topColor: '#846548', edgeColor: '#44352b', accentColor: '#ab8357',
      patternColor: '#403329', rim: true, repeat: 1, bearingDeg: 0 } },
  { id: 'summoning', name: '铜环法阵', shape: 'hex',
    finish: { kind: 'worn', intensity: 32 },
    style: { thicknessMm: 168, pattern: 'runes', topColor: '#3a4958', edgeColor: '#25303e', accentColor: '#b88c53',
      patternColor: '#d5b674', rim: true, repeat: 1, bearingDeg: 0 } },
  { id: 'gravel-bed', name: '荒原砂砾', shape: 'round',
    finish: { kind: 'dusty', intensity: 46 },
    style: { thicknessMm: 88, pattern: 'gravel', topColor: '#937359', edgeColor: '#55463e', accentColor: '#ae9074',
      patternColor: '#c3a280', rim: false, repeat: 1, bearingDeg: 0 } },
]

const wall = node('base-stonework', null, '矮墙残段', 'scenery', [0, 0, 0], [
  form('box', 'stone', [0, 50, 0], [147, 50, 52]),
  form('box', 'stone', [-80, 135, 2], [65, 36, 47], [0, -3, -6]),
  form('box', 'metal', [43, 127, -6], [63, 28, 43], [4, 8, 1]),
  form('box', 'stone', [-105, 199, -7], [37, 31, 39], [0, 13, -8]),
  form('box', 'stone', [149, 14, 33], [37, 16, 26], [3, 15, -6]),
])
const crystals = node('base-crystals', null, '矿晶簇', 'scenery', [0, 0, 0], [
  relief('stone', [0, 12, 0], [106, 76, 20], [[-95,-22],[-65,-65],[37,-87],[90,-45],[99,24],[45,79],[-48,64]], [90, 0, 0]),
  form('cuboid', 'metal', [0, 102, 0], [39, 102, 38], [-6, 40, 9]),
  form('cuboid', 'warpaint', [-5, 195, -4], [33, 30, 31], [12, 41, 8]),
  form('cuboid', 'warpaint', [45, 54, 11], [26, 67, 21], [14, 39, -24]),
  form('cuboid', 'metal', [-56, 48, 24], [22, 54, 22], [6, 32, 21]),
])
const tuft = node('base-tuft', null, '苔草与碎石', 'scenery', [0, 0, 0], [
  oval('stone', [-40, 13, -10], [71, 23, 54], [0, 15, 4]),
  oval('shell', [31, 8, 18], [51, 15, 57]),
  ...[[-63, -11, 92], [-30, 7, 117], [6, 23, 87], [34, 10, 74], [60, 37, 64]]
    .map(([x, z, h], i) => tip(i % 2 ? 'cloth' : 'warpaint', [x, Math.floor(h / 2), z], [9 + i % 2 * 3, Math.round(h / 2), 9],
      [-8 + i * 5, 0, 14 - i * 8], .35)),
])
export const miniatureBaseDecorations: readonly TokenKit[] = [wall, crystals, tuft].map(part => ({ name: part.name, parts: [part] }))
