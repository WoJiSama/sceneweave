import type * as THREE from 'three'
import type { FacadeStyle3D, PropCategory, ThemePack3D, WallStyleKind } from '@sceneweave/core'
import { getOceanArchipelagoAtmosphere } from './atmosphere.js'
import { buildOceanArchipelagoProp } from './props.js'
import { createOceanArchipelagoTextures } from './textures.js'

const litProps: ReadonlySet<PropCategory> = new Set(['stove-masonry', 'forge', 'trail-sign', 'lantern', 'street-lamp', 'campfire', 'brazier', 'candle-cluster'])

const facadeStyles: Record<WallStyleKind, FacadeStyle3D> = {
  'tavern-masonry': {
    corner: { kind: 'quoins', color: '#ccb798', widthMm: 265, reliefMm: 42 },
    baseWeathering: { stainColor: '#c9c1ab', mossColor: '#879270', patchesPerMeter: 0.4 },
  },
  'plaster-timber': {
    corner: { kind: 'post', color: '#286b8a', widthMm: 180, reliefMm: 37 },
    baseWeathering: { stainColor: '#c9c0a5', mossColor: '#7a957f', patchesPerMeter: 0.36 },
  },
  'ruins-stone': {
    corner: { kind: 'quoins', color: '#ab9473', widthMm: 306, reliefMm: 52 },
    baseWeathering: { stainColor: '#a29678', mossColor: '#6c8771', patchesPerMeter: 0.54 },
  },
  'timber-cabin': {
    corner: { kind: 'post', color: '#8e836f', widthMm: 213, reliefMm: 49 },
    baseWeathering: { stainColor: '#908775', mossColor: '#758773', patchesPerMeter: 0.42 },
  },
  'dungeon-stone': {
    corner: { kind: 'quoins', color: '#454950', widthMm: 270, reliefMm: 48 },
    baseWeathering: { stainColor: '#292d34', mossColor: '#3f5140', patchesPerMeter: 0.72 },
  },
  'cavern-rock': {
    baseWeathering: { stainColor: '#342f2a', mossColor: '#42533e', patchesPerMeter: 0.68 },
  },
}

export function createOceanArchipelagoPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createOceanArchipelagoTextures()
  return {
    id: 'ocean-archipelago',
    name: '远洋海岛',
    description: 'Sun-drenched coral lagoons, white sand beaches, weathered ship timber decks, coastal lighthouses, and tropical palms.',
    getRelationStyle: () => ({
      architecture: 'tropical', bridge: 'suspension', gate: 'carved', pier: 'bamboo', fitting: 'rope',
      frame: '#9b7345', panel: '#c9ae79', accent: '#427c84', trim: '#65563b', light: '#ffcf86', foliage: '#85a957', foam: '#d5fff4',
    }),
    renderRecipe: {
      roof: { widthMm: 334, courseMm: 302, archMm: 40, tintSpread: .12, profile: 'thatch' },
      surface: {
        wall: { relief: .51, staining: .36, moss: .27, importedWeight: .22 },
        stone: { relief: .68, staining: .53, moss: .33, importedWeight: .24 },
        wood: { relief: .63, staining: .39, moss: .19, importedWeight: .21 },
        roof: { relief: .56, staining: .33, moss: .19, importedWeight: .22 },
        terrain: { relief: .62, staining: .39, moss: .3, importedWeight: .23 },
      },
      light: { warmTint: '#ffd08a', halo: .42 },
      water: { reflection: .69, ripple: .54 },
      air: { plumeTint: '#e6dbc7', moteTint: '#fff2a5', moteDensity: .47, plume: 'smoke', motes: 'firefly' },
      canopy: { leafTint: '#a1c65a', density: .81 },
      grade: { coolAmbient: '#91c8d8', warmSun: '#ffe0a1', ambientOcclusion: .46 },
    },
    getAtmosphere: (timeOfDay, weather) => getOceanArchipelagoAtmosphere({ timeOfDay, weather }),
    fluidStyle: {
      shallow: '#53baad', deep: '#195586', foam: '#cefffa',
      stone: ['#aa977b', '#a8987d', '#d8c29f', '#857c70', '#746a57'],
      foliage: ['#79ac64', '#9daf56', '#588a46'],
    },
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    getFacadeStyle: style => facadeStyles[style],
    getTownFrontageStyle: () => ({
      windowStyle: 'medieval-mullion', storeyTrim: 'timber-beam', cornerStyle: 'timber-post',
      terraceRailing: 'rope-rail', stairhouseStyle: 'pitched-timber',
      roofTrimColor: '#796242', extraRoofOverhangMm: 190,
    }),
    getBridgeStyle: () => ({ railingStyle: 'heavy-timber', stoneAbutments: false }),
    canShareSeededModel: prop => !litProps.has(prop.category),
    buildProp: buildOceanArchipelagoProp,
    disposeTextures: textures.disposeAll,
  }
}
