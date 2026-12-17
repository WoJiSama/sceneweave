import type * as THREE from 'three'
import type { FacadeStyle3D, PropCategory, ThemePack3D, WallStyleKind } from '@sceneweave/core'
import { getCthulhuAtmosphere } from './atmosphere.js'
import { buildCthulhuProp } from './props.js'
import { createCthulhuTextures } from './textures.js'

const litProps: ReadonlySet<PropCategory> = new Set([
  'trestle-table', 'watch-table', 'stove-masonry', 'forge', 'lantern', 'campfire', 'brazier', 'candle-cluster', 'street-lamp',
])

const facadeStyles: Record<WallStyleKind, FacadeStyle3D> = {
  'tavern-masonry': {
    corner: { kind: 'quoins', color: '#8c8371', widthMm: 268, reliefMm: 51 },
    baseWeathering: { stainColor: '#5e574b', mossColor: '#555c44', patchesPerMeter: 0.58 },
  },
  'plaster-timber': {
    corner: { kind: 'post', color: '#574336', widthMm: 179, reliefMm: 47 },
    baseWeathering: { stainColor: '#7c7464', mossColor: '#66684d', patchesPerMeter: 0.43 },
  },
  'ruins-stone': {
    corner: { kind: 'quoins', color: '#6e7265', widthMm: 305, reliefMm: 67 },
    baseWeathering: { stainColor: '#52574f', mossColor: '#4d5a3c', patchesPerMeter: 0.76 },
  },
  'timber-cabin': {
    corner: { kind: 'post', color: '#565447', widthMm: 206, reliefMm: 50 },
    baseWeathering: { stainColor: '#59574d', mossColor: '#576046', patchesPerMeter: 0.55 },
  },
}

export function createCthulhuInvestigationPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createCthulhuTextures()
  return {
    id: 'cthulhu-investigation',
    name: '克苏鲁调查',
    description: '1920s Arkham and New England gaslight studies, fog-shrouded manors, antique walnut paneling, mossy cobblestones, and eldritch relics.',
    getAtmosphere: (timeOfDay, weather) => getCthulhuAtmosphere({ timeOfDay, weather }),
    fluidStyle: {
      shallow: '#527468', deep: '#253943', foam: '#b7cbc6',
      stone: ['#89877d', '#857460', '#645d51', '#515957', '#484a3f'],
      foliage: ['#525f39', '#736f46', '#71754c'],
    },
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    getFacadeStyle: style => facadeStyles[style],
    getTownFrontageStyle: () => ({
      windowStyle: 'tall-sash', storeyTrim: 'stone-belt', cornerStyle: 'stone-quoin',
      terraceRailing: 'stone-parapet', stairhouseStyle: 'flat-box',
    }),
    getBridgeStyle: () => ({ railingStyle: 'standard', stoneAbutments: true, abutmentColor: '#6f6c61' }),
    canShareSeededModel: prop => !litProps.has(prop.category),
    buildProp: buildCthulhuProp,
    disposeTextures: textures.disposeAll,
  }
}
