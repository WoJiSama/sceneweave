import type * as Three from 'three'
import type { FacadeStyle3D, ThemePack3D, WallStyleKind } from '@sceneweave/core'
import { getFantasyAtmosphere } from './atmosphere.js'
import { fantasyTreeOverviewModels } from './overview-trees.js'
import { builtinMaterialMultiplier } from './seeded-palette.js'
import { createFantasyPropTextures } from './prop-textures.js'
import { buildFantasyProp, canShareFantasyProp } from './props.js'
import { createQuaterniusSurfaces } from './quaternius-surfaces.js'
import { createFantasyTextures } from './textures.js'
import { createTownTextures } from './town-textures.js'

// Leave flame/ember recipes (campfire, lantern, brazier, stove-masonry, forge, street-lamp) in charge of
// their procedural light positions and flicker. `candle-cluster` is enabled so synced candlestick GLBs load;
// luminous glow/light overlays remain handled by prop-adapter.
const staticModels = new Set([
  'trestle-table', 'watch-table', 'wooden-bench', 'stool', 'bed', 'counter-kitchen', 'barrel', 'open-cask',
  'crate', 'grain-sack', 'cauldron', 'market-stall', 'anvil', 'tool-rack', 'candle-cluster', 'map-roll', 'rucksack',
  'burial-urn', 'rubble-pile', 'iron-cage', 'chain-ring', 'handcart', 'wooden-fence',
  'pine-tree', 'broadleaf-tree', 'willow-tree', 'dead-tree', 'shrub', 'fern', 'grass-tuft', 'flower-patch',
  'boulder', 'fallen-log', 'tent', 'sarcophagus', 'stone-altar',
])

export function allowsExternalPackModel(category: string): boolean {
  return staticModels.has(category)
}

const facadeStyles: Record<WallStyleKind, FacadeStyle3D> = {
  'tavern-masonry': {
    corner: { kind: 'quoins', color: '#9a856a', widthMm: 300, reliefMm: 55 },
    baseWeathering: { stainColor: '#75624e', mossColor: '#626749', patchesPerMeter: 0.5 },
  },
  'plaster-timber': {
    corner: { kind: 'post', color: '#51372a', widthMm: 190, reliefMm: 56 },
    baseWeathering: { stainColor: '#8e7963', mossColor: '#77734e', patchesPerMeter: 0.38 },
  },
  'timber-cabin': {
    corner: { kind: 'post', color: '#624630', widthMm: 230, reliefMm: 64 },
    baseWeathering: { stainColor: '#604e3b', mossColor: '#626745', patchesPerMeter: 0.42 },
  },
  'ruins-stone': {
    corner: { kind: 'quoins', color: '#858172', widthMm: 280, reliefMm: 57 },
    baseWeathering: { stainColor: '#686459', mossColor: '#676c49', patchesPerMeter: 0.6 },
  },
}

export function createFantasyMedievalPack(): ThemePack3D<typeof Three, Three.Object3D, Three.Texture> {
  const quaternius = createQuaterniusSurfaces()
  const textures = createFantasyTextures(quaternius)
  const townTextures = createTownTextures(quaternius)
  const propTextures = createFantasyPropTextures()
  return {
    id: 'fantasy-medieval',
    name: 'Fantasy Medieval',
    description: 'Handcrafted taverns, wooded trails, and weathered ruins with warm miniature materials and lighting.',
    getAtmosphere: getFantasyAtmosphere,
    fluidStyle: {
      shallow: '#418576', deep: '#16596a', foam: '#c9efef',
      stone: ['#a8977e', '#847c6b', '#8e7961', '#736e66', '#c3ae8a', '#697065'],
      foliage: ['#648245', '#7b9443', '#96a34e', '#b5a75a'],
    },
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    getFacadeStyle: style => facadeStyles[style],
    getTownFrontageStyle: () => ({
      windowStyle: 'medieval-mullion', storeyTrim: 'timber-beam', cornerStyle: 'timber-post',
      terraceRailing: 'timber-post-rail', stairhouseStyle: 'pitched-timber',
      groundDadoHeightMm: 860, roofTrimColor: '#3d291c',
      minRoofPitchDeg: 44, extraRoofOverhangMm: 140, upperJettyMm: 115,
    }),
    getBridgeStyle: () => ({
      railingStyle: 'heavy-timber', stoneAbutments: true, abutmentColor: '#a59a86', plankToneSpread: 0.24,
    }),
    getTownMaterials: townTextures.get,
    getTownGroundMaterial: townTextures.getGround,
    overviewModels: fantasyTreeOverviewModels,
    canShareSeededModel: canShareFantasyProp,
    builtinMaterialMultiplier,
    canUseCachedModel: prop => allowsExternalPackModel(prop.category),
    buildProp: (three, prop, context) => buildFantasyProp(three, prop, context, propTextures),
    disposeTextures() {
      quaternius.disposeAll()
      propTextures.disposeAll()
      townTextures.disposeAll()
      textures.disposeAll()
    },
  }
}
