import type { ArtStyle2D, MaterialCategory, PropCategory, TownRoofTone } from './world.js'
import type { SurfaceTones } from './theme-plan-appearance.js'

/**
 * Equal-tier 2D cartography visual styles.
 * All three flagship fantasy styles (pen-parchment, medieval-illustrated, cartoon-storybook)
 * share the same illustrated 2D rendering pipeline with distinct recipes; line-art stays
 * available as a clean print/drafting mode.
 */
export type CartographyStyleId =
  | 'pen-parchment'
  | 'medieval-illustrated'
  | 'cartoon-storybook'
  | 'line-art'

export type FlagshipMapStyleId = Exclude<CartographyStyleId, 'line-art'>
export type DetailMode2D = 'illustrated' | 'sketch'

export interface MapStylePreset {
  readonly id: FlagshipMapStyleId
  readonly label: string
  readonly shortLabel: string
  readonly description: string
  readonly packId: 'fantasy-medieval' | 'fairytale-riverside'
  readonly artStyle2D: ArtStyle2D
  readonly swatches: readonly [paper: string, accent: string, shadow: string]
}

export const MAP_STYLE_PRESETS: readonly MapStylePreset[] = [
  {
    id: 'pen-parchment',
    label: '钢笔羊皮纸',
    shortLabel: '钢笔',
    description: '温润羊皮纸纹、手绘钢笔排线、柔化海岸与冷蓝长影',
    packId: 'fantasy-medieval',
    artStyle2D: 'handDrawn',
    swatches: ['#e6dcc0', '#5b9290', '#2b4c6e'],
  },
  {
    id: 'medieval-illustrated',
    label: '中世纪绘本',
    shortLabel: '中世纪',
    description: '暖色水彩画纸、做旧石木肌理、自然林冠与琥珀暖灯',
    packId: 'fantasy-medieval',
    artStyle2D: 'original',
    swatches: ['#8ea162', '#a87444', '#223a5a'],
  },
  {
    id: 'cartoon-storybook',
    label: '童话卡通',
    shortLabel: '卡通',
    description: '清透童话色盘、圆润墨线轮廓、云团彩树与明快水岸',
    packId: 'fairytale-riverside',
    artStyle2D: 'original',
    swatches: ['#94c663', '#4982bd', '#d97e90'],
  },
] as const

export interface CartographyStyleRecipe {
  readonly id: CartographyStyleId
  /** Base canvas & paper grain configuration. */
  readonly paper: {
    readonly base: string
    readonly agedBase: string
    readonly grainDark: string
    readonly grainLight: string
    readonly grainOpacity: number
    readonly blotchColor: string
    readonly blotchOpacity: number
    readonly vignetteColor: string
    readonly vignetteOpacity: number
    readonly unifiedGround: boolean
  }
  /** Primary & secondary ink strokes. */
  readonly ink: {
    readonly primary: string
    readonly soft: string
    readonly highlight: string
    readonly wobbleStrength: number
    readonly doublePassAlpha: number
  }
  /** Material surface color overrides (used directly in illustrated 2D mode). */
  readonly surfaces: Partial<Record<MaterialCategory, SurfaceTones>>
  /** Water shoreline & coastal feathering. */
  readonly water: {
    readonly deep: string
    readonly mid: string
    readonly shallow: string
    readonly shoreFeather: string
    readonly ripple: string
    readonly bankRock: string
    readonly lilyPad: string
    readonly lilyFlower: string
    readonly featherWidthMm: number
  }
  /** Hand-drawn roads & wagon ruts. */
  readonly road: {
    readonly fill: string
    readonly verge: string
    readonly rutColor: string
    readonly rutAlpha: number
    readonly pebbleColor: string
    readonly cobbleMortar: string
    readonly cobbleStone: string
    readonly cobbleHighlight: string
  }
  /** Cliffs & escarpments (rock face, radiating hachures, scree, drop shadow). */
  readonly cliff: {
    readonly faceLight: string
    readonly faceDark: string
    readonly hachure: string
    readonly rimInk: string
    readonly lipAccent: string
    readonly screeLight: string
    readonly screeDark: string
    readonly shadowColor: string
    readonly shadowAlpha: number
  }
  /** Unified height-driven directional cast shadows. */
  readonly shadow: {
    readonly color: string
    readonly opacity: number
    readonly structureOpacity: number
    readonly maxReachMm: number
    readonly softEdge: boolean
  }
  /** Time-of-day atmospheric color grading & warm interior/lamp glow. */
  readonly atmosphere: {
    readonly dawn: readonly [number, number, number, number]
    readonly noon: readonly [number, number, number, number]
    readonly dusk: readonly [number, number, number, number]
    readonly night: readonly [number, number, number, number]
    readonly windowGlowColor: string
    readonly windowGlowBoost: number
    readonly lampGlowBoost: number
  }
  /** Roof tones & shading behavior. */
  readonly roof: {
    readonly tones: Record<TownRoofTone, string>
    readonly ridgeBeam: string
    readonly hatchColor: string
    readonly litSlopeTint: string
    readonly litSlopeAlpha: number
    readonly shadeSlopeTint: string
    readonly shadeSlopeAlpha: number
    readonly chimneyStone: string
    readonly smokeColor: string
  }
  /** Botanical foliage tones [shadow, mid, highlight] per tree/plant category. */
  readonly foliage: Record<'broadleaf-tree' | 'pine-tree' | 'willow-tree' | 'shrub' | 'flower-patch' | 'dead-tree', readonly [string, string, string]>
  /** Furniture & prop material accents. */
  readonly prop: {
    readonly wood: string
    readonly lightWood: string
    readonly woodShadow: string
    readonly stone: string
    readonly stoneHighlight: string
    readonly metal: string
    readonly fabricPrimary: string
    readonly fabricSecondary: string
    readonly ember: string
    readonly paper: string
  }
}

export const CARTOGRAPHY_STYLES: Readonly<Record<CartographyStyleId, CartographyStyleRecipe>> = {
  'pen-parchment': {
    id: 'pen-parchment',
    paper: {
      base: '#e5dbc0',
      agedBase: '#dbc9a4',
      grainDark: '#7b6649',
      grainLight: '#f8f2e2',
      grainOpacity: 0.24,
      blotchColor: '#b79d73',
      blotchOpacity: 0.14,
      vignetteColor: 'rgba(92, 62, 30, 0.20)',
      vignetteOpacity: 1,
      unifiedGround: true,
    },
    ink: {
      primary: '#2c241d',
      soft: '#5c4d3c',
      highlight: '#f7f0dc',
      wobbleStrength: 1.0,
      doublePassAlpha: 0.36,
    },
    surfaces: {
      'ground-grass': ['#e5dbc0', '#cbb993', '#f2ead2'],
      'ground-moss': ['#ded5b6', '#bfb189', '#ece4cb'],
      'ground-loam': ['#ded0b0', '#baa57e', '#ece0c5'],
      'ground-gravel': ['#e2d7bc', '#c1b294', '#efe7d2'],
      'ground-rock': ['#d6ccb2', '#aba088', '#e8e0cc'],
      'wood-floor': ['#dfcfa8', '#a3895d', '#efe4c6'],
      'stone-floor': ['#dad1ba', '#9c927d', '#ece6d5'],
      'basalt-floor': ['#c8c0ac', '#88806f', '#ded7c5'],
      'dirt-floor': ['#dfd1b2', '#ae9973', '#eee3ca'],
      'path-gravel': ['#ddd0b0', '#b49e77', '#ece2c8'],
      'path-cobble': ['#d7ceb8', '#998e77', '#e9e2d0'],
      'bridge-timber': ['#dbc9a2', '#997e54', '#eee0be'],
      'water-stream': ['#5c9491', '#3b6d70', '#9ec2b8'],
    },
    water: {
      deep: '#4a8182',
      mid: '#659c98',
      shallow: '#92bab0',
      shoreFeather: '#c6d2bd',
      ripple: '#dff0e6',
      bankRock: '#7a7465',
      lilyPad: '#8ca17d',
      lilyFlower: '#f2e8cf',
      featherWidthMm: 1450,
    },
    road: {
      fill: '#dfd1b1',
      verge: '#cbb892',
      rutColor: '#756044',
      rutAlpha: 0.42,
      pebbleColor: '#8d7a5e',
      cobbleMortar: '#8f826a',
      cobbleStone: '#dbd2bc',
      cobbleHighlight: '#ede7d6',
    },
    cliff: {
      faceLight: '#cfc2a5',
      faceDark: '#877a64',
      hachure: '#3c3228',
      rimInk: '#2a221b',
      lipAccent: '#efe6cf',
      screeLight: '#d8ccb0',
      screeDark: '#83765f',
      shadowColor: '#294c6f',
      shadowAlpha: 0.36,
    },
    shadow: {
      color: '#254a6f',
      opacity: 0.35,
      structureOpacity: 0.38,
      maxReachMm: 3600,
      softEdge: false,
    },
    atmosphere: {
      dawn: [215, 146, 86, 0.14],
      noon: [240, 215, 175, 0],
      dusk: [218, 134, 60, 0.20],
      night: [22, 50, 92, 0.54],
      windowGlowColor: '#ffbf54',
      windowGlowBoost: 1.35,
      lampGlowBoost: 1.25,
    },
    roof: {
      tones: {
        clay: '#d6c6a5',
        ochre: '#dfd0ad',
        slate: '#c9c4b4',
        sage: '#d0ccb4',
        teal: '#c2cac0',
        plum: '#d2c2b2',
      },
      ridgeBeam: '#7e6a4f',
      hatchColor: '#4e4134',
      litSlopeTint: '#fcf5e3',
      litSlopeAlpha: 0.30,
      shadeSlopeTint: '#3b4e63',
      shadeSlopeAlpha: 0.22,
      chimneyStone: '#b7ab94',
      smokeColor: '#f5f0e6',
    },
    foliage: {
      'broadleaf-tree': ['#b9aa89', '#ddd1b2', '#f1e8cf'],
      'pine-tree': ['#a9a188', '#cfc5a7', '#e6dec5'],
      'willow-tree': ['#b8ae8d', '#dad1b2', '#eee7ce'],
      shrub: ['#b8aa8a', '#d7cba9', '#ebe2c7'],
      'flower-patch': ['#bcae8c', '#dfd4b6', '#f4ebd4'],
      'dead-tree': ['#7e6e58', '#a9977c', '#cfc1a5'],
    },
    prop: {
      wood: '#d4c19a',
      lightWood: '#e7dac0',
      woodShadow: '#9e8863',
      stone: '#c7beaa',
      stoneHighlight: '#e4dece',
      metal: '#7c766c',
      fabricPrimary: '#ccb594',
      fabricSecondary: '#e5d8bc',
      ember: '#e59a45',
      paper: '#f3ebd6',
    },
  },

  'medieval-illustrated': {
    id: 'medieval-illustrated',
    paper: {
      base: '#889c5f',
      agedBase: '#7c8f56',
      grainDark: '#3f492e',
      grainLight: '#f3ecd6',
      grainOpacity: 0.16,
      blotchColor: '#6b7e48',
      blotchOpacity: 0.14,
      vignetteColor: 'rgba(46, 36, 22, 0.15)',
      vignetteOpacity: 0.85,
      unifiedGround: false,
    },
    ink: {
      primary: '#2d231a',
      soft: '#594836',
      highlight: '#f5ebd6',
      wobbleStrength: 0.65,
      doublePassAlpha: 0.18,
    },
    surfaces: {
      'ground-grass': ['#7d9354', '#5c723d', '#a1b46a'],
      'ground-moss': ['#6d844c', '#4d6237', '#90a660'],
      'ground-loam': ['#9b7956', '#72573d', '#bc9b70'],
      'ground-gravel': ['#a8977c', '#7c6e59', '#c8b89b'],
      'ground-rock': ['#8a8579', '#625f57', '#ada799'],
      'wood-floor': ['#ac7f54', '#755133', '#cca170'],
      'stone-floor': ['#9c9382', '#6a6357', '#bfb6a2'],
      'basalt-floor': ['#727576', '#4c4f52', '#929494'],
      'dirt-floor': ['#a6845e', '#795d41', '#c3a479'],
      'path-gravel': ['#b9a07b', '#8b7456', '#d4be98'],
      'path-cobble': ['#9b9181', '#6e6659', '#c5baa5'],
      'bridge-timber': ['#ad8354', '#715133', '#d2a670'],
      'water-stream': ['#387687', '#204f61', '#7eb8b5'],
    },
    water: {
      deep: '#24586a',
      mid: '#3b7988',
      shallow: '#77afa8',
      shoreFeather: '#b5bfa0',
      ripple: '#d8ece6',
      bankRock: '#6b675b',
      lilyPad: '#5c8248',
      lilyFlower: '#f2e0b6',
      featherWidthMm: 1350,
    },
    road: {
      fill: '#b9a079',
      verge: '#96825d',
      rutColor: '#6f593e',
      rutAlpha: 0.36,
      pebbleColor: '#7f725e',
      cobbleMortar: '#645c50',
      cobbleStone: '#a29888',
      cobbleHighlight: '#cabfa9',
    },
    cliff: {
      faceLight: '#9c9383',
      faceDark: '#5b564d',
      hachure: '#342e27',
      rimInk: '#2a221b',
      lipAccent: '#8fa35e',
      screeLight: '#a99f8c',
      screeDark: '#645e53',
      shadowColor: '#1d3554',
      shadowAlpha: 0.32,
    },
    shadow: {
      color: '#1b314f',
      opacity: 0.30,
      structureOpacity: 0.33,
      maxReachMm: 3200,
      softEdge: true,
    },
    atmosphere: {
      dawn: [208, 138, 86, 0.14],
      noon: [232, 206, 170, 0],
      dusk: [184, 108, 66, 0.18],
      night: [18, 36, 74, 0.48],
      windowGlowColor: '#ffb248',
      windowGlowBoost: 1.30,
      lampGlowBoost: 1.25,
    },
    roof: {
      tones: {
        clay: '#a85a40',
        ochre: '#b8834a',
        slate: '#5d6b7a',
        sage: '#6e7e56',
        teal: '#4e706b',
        plum: '#7b5452',
      },
      ridgeBeam: '#5a412d',
      hatchColor: '#3d2d21',
      litSlopeTint: '#fff3d6',
      litSlopeAlpha: 0.24,
      shadeSlopeTint: '#1f2e45',
      shadeSlopeAlpha: 0.24,
      chimneyStone: '#8c8376',
      smokeColor: '#ede8de',
    },
    foliage: {
      'broadleaf-tree': ['#486637', '#6a8a49', '#99b363'],
      'pine-tree': ['#2f523a', '#456f4c', '#6c9163'],
      'willow-tree': ['#5a733e', '#7e9752', '#acc06c'],
      shrub: ['#4b6939', '#6f8e4d', '#9ab268'],
      'flower-patch': ['#688848', '#d9a452', '#e57b6a'],
      'dead-tree': ['#5b4b3c', '#7c6853', '#a28d73'],
    },
    prop: {
      wood: '#a57549',
      lightWood: '#cfa26d',
      woodShadow: '#6b492c',
      stone: '#938c7e',
      stoneHighlight: '#beb7a6',
      metal: '#5b6166',
      fabricPrimary: '#a64d3e',
      fabricSecondary: '#e5d4b3',
      ember: '#f08b36',
      paper: '#efe4cc',
    },
  },

  'cartoon-storybook': {
    id: 'cartoon-storybook',
    paper: {
      base: '#95c462',
      agedBase: '#89b759',
      grainDark: '#4f7a38',
      grainLight: '#fffbe8',
      grainOpacity: 0.11,
      blotchColor: '#aed478',
      blotchOpacity: 0.14,
      vignetteColor: 'rgba(48, 56, 86, 0.09)',
      vignetteOpacity: 0.7,
      unifiedGround: false,
    },
    ink: {
      primary: '#352734',
      soft: '#665468',
      highlight: '#fffdf5',
      wobbleStrength: 0.42,
      doublePassAlpha: 0.08,
    },
    surfaces: {
      'ground-grass': ['#8dc05c', '#639448', '#b5da7f'],
      'ground-moss': ['#77aa5e', '#52824b', '#a2cc78'],
      'ground-loam': ['#b58565', '#886151', '#d6a682'],
      'ground-gravel': ['#ccb694', '#a18c76', '#e8d7b6'],
      'ground-rock': ['#a9a1b5', '#7e758f', '#cbc4d6'],
      'wood-floor': ['#be8863', '#8c5c42', '#e2b184'],
      'stone-floor': ['#b6adc0', '#897f98', '#dcd4e4'],
      'basalt-floor': ['#83869a', '#5c5f74', '#a6a9bc'],
      'dirt-floor': ['#c69e74', '#977255', '#e3bf94'],
      'path-gravel': ['#dec398', '#b39573', '#f2dcb8'],
      'path-cobble': ['#b6abc0', '#8b809a', '#e0d6e8'],
      'bridge-timber': ['#c08966', '#8d5b42', '#e3b488'],
      'water-stream': ['#4597bc', '#2b6e94', '#8fe0d8'],
    },
    water: {
      deep: '#337ea6',
      mid: '#4fa2c4',
      shallow: '#89dad2',
      shoreFeather: '#cde8c9',
      ripple: '#f0fdfb',
      bankRock: '#9187a0',
      lilyPad: '#6cb562',
      lilyFlower: '#f6a8be',
      featherWidthMm: 1400,
    },
    road: {
      fill: '#e0c69c',
      verge: '#c4ab82',
      rutColor: '#9c7e5d',
      rutAlpha: 0.30,
      pebbleColor: '#9b8e9e',
      cobbleMortar: '#847892',
      cobbleStone: '#beb3c9',
      cobbleHighlight: '#e4dcf0',
    },
    cliff: {
      faceLight: '#b2a8be',
      faceDark: '#736a84',
      hachure: '#473e57',
      rimInk: '#352734',
      lipAccent: '#9fd169',
      screeLight: '#c4bbd0',
      screeDark: '#7f7690',
      shadowColor: '#2d467d',
      shadowAlpha: 0.28,
    },
    shadow: {
      color: '#2d467d',
      opacity: 0.26,
      structureOpacity: 0.28,
      maxReachMm: 2900,
      softEdge: false,
    },
    atmosphere: {
      dawn: [232, 162, 118, 0.11],
      noon: [255, 244, 214, 0],
      dusk: [210, 122, 112, 0.16],
      night: [34, 48, 96, 0.44],
      windowGlowColor: '#ffd466',
      windowGlowBoost: 1.35,
      lampGlowBoost: 1.25,
    },
    roof: {
      tones: {
        clay: '#d46b5e',
        ochre: '#d49a52',
        slate: '#4382c4',
        sage: '#6ca364',
        teal: '#3ea0a4',
        plum: '#9e628e',
      },
      ridgeBeam: '#6d4750',
      hatchColor: '#483444',
      litSlopeTint: '#fffce8',
      litSlopeAlpha: 0.28,
      shadeSlopeTint: '#2b3e6e',
      shadeSlopeAlpha: 0.18,
      chimneyStone: '#b2a7bc',
      smokeColor: '#fffaf2',
    },
    foliage: {
      'broadleaf-tree': ['#b85872', '#e08498', '#f6b3c0'],
      'pine-tree': ['#2d6b6d', '#459592', '#70bfb4'],
      'willow-tree': ['#a8823e', '#d6b058', '#f2d27a'],
      shrub: ['#5d8e52', '#82b665', '#b3d982'],
      'flower-patch': ['#f2ce68', '#e88ea8', '#a67cc4'],
      'dead-tree': ['#74595e', '#9c7c7e', '#c4a6a2'],
    },
    prop: {
      wood: '#b67d5e',
      lightWood: '#e0b388',
      woodShadow: '#7b4d3c',
      stone: '#aba2b8',
      stoneHighlight: '#d8d0e3',
      metal: '#5c6f85',
      fabricPrimary: '#d6685e',
      fabricSecondary: '#fff4dc',
      ember: '#ff9c42',
      paper: '#fff8e8',
    },
  },

  'line-art': {
    id: 'line-art',
    paper: {
      base: '#faf8f2',
      agedBase: '#f7f4ec',
      grainDark: '#8c8578',
      grainLight: '#ffffff',
      grainOpacity: 0.04,
      blotchColor: '#dcd7cc',
      blotchOpacity: 0,
      vignetteColor: 'rgba(0, 0, 0, 0)',
      vignetteOpacity: 0,
      unifiedGround: true,
    },
    ink: {
      primary: '#262421',
      soft: '#6a645a',
      highlight: '#ffffff',
      wobbleStrength: 0,
      doublePassAlpha: 0,
    },
    surfaces: {},
    water: {
      deep: '#edf1f0',
      mid: '#f4f7f6',
      shallow: '#fafbf9',
      shoreFeather: '#ffffff',
      ripple: '#7a756b',
      bankRock: '#7a756b',
      lilyPad: '#e2e6df',
      lilyFlower: '#ffffff',
      featherWidthMm: 600,
    },
    road: {
      fill: '#f7f4ec',
      verge: '#e8e4da',
      rutColor: '#7a746a',
      rutAlpha: 0.35,
      pebbleColor: '#7a746a',
      cobbleMortar: '#9b958b',
      cobbleStone: '#f7f4ec',
      cobbleHighlight: '#ffffff',
    },
    cliff: {
      faceLight: '#f4f1ea',
      faceDark: '#dad5ca',
      hachure: '#3c3934',
      rimInk: '#262421',
      lipAccent: '#ffffff',
      screeLight: '#f4f1ea',
      screeDark: '#a09a8f',
      shadowColor: '#4c4943',
      shadowAlpha: 0,
    },
    shadow: {
      color: '#4c4943',
      opacity: 0,
      structureOpacity: 0,
      maxReachMm: 0,
      softEdge: false,
    },
    atmosphere: {
      dawn: [0, 0, 0, 0],
      noon: [0, 0, 0, 0],
      dusk: [0, 0, 0, 0],
      night: [0, 0, 0, 0],
      windowGlowColor: '#ffffff',
      windowGlowBoost: 0,
      lampGlowBoost: 0,
    },
    roof: {
      tones: {
        clay: '#f3f0e8',
        ochre: '#f3f0e8',
        slate: '#ece9e1',
        sage: '#f3f0e8',
        teal: '#f3f0e8',
        plum: '#f3f0e8',
      },
      ridgeBeam: '#4c4842',
      hatchColor: '#7a746a',
      litSlopeTint: '#ffffff',
      litSlopeAlpha: 0,
      shadeSlopeTint: '#c8c3b8',
      shadeSlopeAlpha: 0.14,
      chimneyStone: '#dedad0',
      smokeColor: '#ffffff',
    },
    foliage: {
      'broadleaf-tree': ['#e8e5dc', '#f4f2eb', '#ffffff'],
      'pine-tree': ['#e4e1d8', '#f2f0e9', '#ffffff'],
      'willow-tree': ['#e8e5dc', '#f4f2eb', '#ffffff'],
      shrub: ['#eae7de', '#f6f4ee', '#ffffff'],
      'flower-patch': ['#eae7de', '#f6f4ee', '#ffffff'],
      'dead-tree': ['#d8d4ca', '#ece9e1', '#ffffff'],
    },
    prop: {
      wood: '#ece8df',
      lightWood: '#f7f4ed',
      woodShadow: '#b8b2a6',
      stone: '#e5e1d8',
      stoneHighlight: '#f7f5ef',
      metal: '#d6d2c9',
      fabricPrimary: '#ebe7de',
      fabricSecondary: '#faf8f2',
      ember: '#d6d2c9',
      paper: '#ffffff',
    },
  },
}

/** Resolve the equal-tier 2D cartography visual style from packId + artStyle2D. */
export function resolveCartographyStyleId(packId: string, artStyle2D: ArtStyle2D): CartographyStyleId {
  if (artStyle2D === 'lineArt') return 'line-art'
  if (artStyle2D === 'handDrawn' || artStyle2D === 'tea') return 'pen-parchment'
  if (packId === 'fairytale-riverside') return 'cartoon-storybook'
  return 'medieval-illustrated'
}

export function getCartographyStyle(packId: string, artStyle2D: ArtStyle2D): CartographyStyleRecipe {
  return CARTOGRAPHY_STYLES[resolveCartographyStyleId(packId, artStyle2D)]
}

/** Resolve which of the 3 equal-tier flagship presets matches a document (or undefined for print lineArt / legacy packs). */
export function resolveMapStylePresetId(packId: string, artStyle2D: ArtStyle2D): FlagshipMapStyleId | undefined {
  if (artStyle2D === 'lineArt') return undefined
  if (artStyle2D === 'handDrawn' || artStyle2D === 'tea') return 'pen-parchment'
  if (packId === 'fairytale-riverside') return 'cartoon-storybook'
  if (packId === 'fantasy-medieval') return 'medieval-illustrated'
  return undefined
}

export function getMapStylePreset(id: FlagshipMapStyleId): MapStylePreset {
  return MAP_STYLE_PRESETS.find(preset => preset.id === id) ?? MAP_STYLE_PRESETS[0]
}

/** Deterministic integer hash for seeded procedural 2D illustration details (no Math.random). */
export function cartographyHash(seed: number | string): number {
  let h = typeof seed === 'number' ? (seed | 0) : 2166136261
  if (typeof seed === 'string') {
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

export const HERO_SPRITE_CATEGORIES: ReadonlySet<PropCategory> = new Set([
  'broadleaf-tree',
  'pine-tree',
  'willow-tree',
  'shrub',
  'fern',
  'grass-tuft',
  'flower-patch',
  'dead-tree',
  'boulder',
  'rubble-pile',
  'trestle-table',
  'watch-table',
  'counter-kitchen',
  'wooden-bench',
  'stone-bench',
  'stool',
  'bed',
  'bedroll',
  'tent',
  'barrel',
  'open-cask',
  'crate',
  'grain-sack',
  'stove-masonry',
  'forge',
  'market-stall',
  'stone-well',
  'handcart',
  'campfire',
  'street-lamp',
  'lantern',
  'brazier',
  'wooden-fence',
  'bridge-rail',
  'hay-bale',
  'fallen-log',
  'tableware',
  'cauldron',
  'anvil',
  'tool-rack',
  'notice-board',
  'trail-sign',
])
