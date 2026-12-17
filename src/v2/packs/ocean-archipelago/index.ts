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
}

export function createOceanArchipelagoPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createOceanArchipelagoTextures()
  return {
    id: 'ocean-archipelago',
    name: '远洋海岛',
    description: 'Sun-drenched coral lagoons, white sand beaches, weathered ship timber decks, coastal lighthouses, and tropical palms.',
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
      terraceRailing: 'timber-post-rail', stairhouseStyle: 'pitched-timber',
    }),
    getBridgeStyle: () => ({ railingStyle: 'heavy-timber', stoneAbutments: false }),
    canShareSeededModel: prop => !litProps.has(prop.category),
    buildProp: buildOceanArchipelagoProp,
    disposeTextures: textures.disposeAll,
  }
}
