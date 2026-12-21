import type { MaterialCategory, PropCategory, TownRoofTone } from './world.js'

interface ThemePlanAppearance {
  roof: Record<TownRoofTone, string>
  terraceGarden?: string
  wood: string
  lightWood: string
  stone: string
  metal: string
  water: string
  cargo: string
  rope: string
  lamp: string
  industrial: boolean
  canopy: boolean
  neon: boolean
  surfaces?: Partial<Record<MaterialCategory, SurfaceTones>>
  foliage?: Partial<Record<PropCategory, readonly [string, string, string]>>
  propShapes?: Partial<Record<PropCategory, PropPlanShape>>
  bridgeRails?: string
}

type PropPlanShape = {
  kind: 'compact-car'
  body: string
  glass: string
  tire: string
  headlight: string
  tailLight: string
}

export type SurfaceTones = readonly [base: string, shadow: string, highlight: string]
const themePlanAppearances: Record<string, ThemePlanAppearance> = {
  'fantasy-medieval': {
    terraceGarden: '#778357',
    roof: { clay: '#9d533c', ochre: '#a87444', slate: '#596471', sage: '#6d7550', teal: '#516863', plum: '#74504c' },
    wood: '#9b7049', lightWood: '#c49a65', stone: '#8d8a7b', metal: '#535550', water: '#203e56',
    cargo: '#bd914b', rope: '#6b5032', lamp: '#ffd079', industrial: false, canopy: true, neon: false,
  },
  'fairytale-riverside': {
    roof: { clay: '#c15e53', ochre: '#bc874c', slate: '#3d72b0', sage: '#617b57', teal: '#38888d', plum: '#8c547d' },
    wood: '#a47057', lightWood: '#d3a87c', stone: '#a29baf', metal: '#546577', water: '#316a8b',
    cargo: '#dda262', rope: '#775033', lamp: '#ffe39d', industrial: false, canopy: true, neon: false,
    surfaces: {
      'ground-grass': ['#86a858', '#5f864c', '#b0c57b'],
      'ground-moss': ['#729758', '#507a4d', '#9eb971'],
      'ground-loam': ['#9e765d', '#765b52', '#c19470'],
      'ground-gravel': ['#b7a185', '#8e7c71', '#d8c7a4'],
      'path-gravel': ['#d2b78e', '#a88e79', '#e7cfaa'],
      'path-cobble': ['#a89db0', '#837991', '#dbbbc1'],
      'stone-floor': ['#aa9fad', '#7f768d', '#d5c0c2'],
      'bridge-timber': ['#b27e62', '#83533f', '#d6a77c'],
    },
    foliage: {
      'pine-tree': ['#2d6667', '#428c8b', '#64aaa2'],
      'broadleaf-tree': ['#ad5269', '#d97e90', '#e9a4b0'],
      'willow-tree': ['#9d793c', '#cba653', '#e6c46f'],
      shrub: ['#618754', '#9c789b', '#cf9bbb'],
      'flower-patch': ['#edc667', '#d98da7', '#9371a8'],
    },
    bridgeRails: '#996147',
  },
  'modern-urban': {
    terraceGarden: '#5f783e',
    roof: { clay: '#7b7775', ochre: '#8c8980', slate: '#626e7a', sage: '#73807b', teal: '#607b80', plum: '#756f7c' },
    wood: '#7c8790', lightWood: '#b7c1c9', stone: '#a3abb0', metal: '#8998a5', water: '#24546c',
    cargo: '#b69b70', rope: '#596574', lamp: '#e3edf5', industrial: true, canopy: false, neon: false,
    bridgeRails: '#a94f44',
    propShapes: {
      'fallen-log': { kind: 'compact-car', body: '#bd5140', glass: '#344c59', tire: '#282e32',
        headlight: '#f0eee4', tailLight: '#9b3037' },
    },
    surfaces: {
      'stone-floor': ['#dad9d4', '#969a97', '#fbfaf1'],
      'path-gravel': ['#666d75', '#454d57', '#838891'],
      'path-cobble': ['#a2a6a5', '#7c8383', '#d1d4d0'],
      'ground-gravel': ['#a8adab', '#838986', '#c5c9c5'],
    },
  },
  'cyberpunk-industrial': {
    roof: { clay: '#665c62', ochre: '#746b59', slate: '#3f4d5e', sage: '#495e57', teal: '#365c63', plum: '#615067' },
    wood: '#526674', lightWood: '#8fa9b8', stone: '#5f717d', metal: '#3a505d', water: '#163846',
    cargo: '#637d94', rope: '#afc2cc', lamp: '#5ce7ed', industrial: true, canopy: false, neon: true,
  },
  'cthulhu-investigation': {
    roof: { clay: '#6e5145', ochre: '#766749', slate: '#454f4e', sage: '#465b45', teal: '#35584e', plum: '#5b454b' },
    wood: '#596349', lightWood: '#8c9067', stone: '#697665', metal: '#34473e', water: '#1c3c46',
    cargo: '#898052', rope: '#484b33', lamp: '#c5d18e', industrial: false, canopy: false, neon: false,
  },
  'ocean-archipelago': {
    roof: { clay: '#b87661', ochre: '#bb935d', slate: '#75838b', sage: '#8c996b', teal: '#5c8983', plum: '#a37578' },
    wood: '#ac794b', lightWood: '#d6ad75', stone: '#c49b8b', metal: '#697a76', water: '#24546e',
    cargo: '#cea45b', rope: '#775731', lamp: '#ffda94', industrial: false, canopy: true, neon: false,
  },
}

export function themePlanAppearance(packId: string): ThemePlanAppearance {
  return Object.hasOwn(themePlanAppearances, packId) ? themePlanAppearances[packId] : themePlanAppearances['fantasy-medieval']
}
