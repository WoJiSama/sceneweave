import type * as THREE from 'three'
import type { FacadeStyle3D, PropCategory, ThemePack3D, WallStyleKind } from '@sceneweave/core'
import { getCyberpunkAtmosphere } from './atmosphere.js'
import { buildCyberpunkProp } from './props.js'
import { createCyberpunkTextures } from './textures.js'

const litProps: ReadonlySet<PropCategory> = new Set([
  'trestle-table', 'watch-table', 'counter-kitchen', 'stone-altar', 'barrel', 'open-cask', 'cauldron', 'burial-urn', 'ceremony-basin',
  'lantern', 'brazier', 'campfire', 'candle-cluster', 'sarcophagus', 'grave-slab', 'stove-masonry', 'forge', 'market-stall', 'trail-sign',
  'street-lamp', 'notice-board',
])

const facadeStyles: Record<WallStyleKind, FacadeStyle3D> = {
  'tavern-masonry': {
    corner: { kind: 'post', color: '#52616a', widthMm: 225, reliefMm: 55 },
    baseWeathering: { stainColor: '#523f37', mossColor: '#3d605e', patchesPerMeter: 0.57 },
  },
  'plaster-timber': {
    corner: { kind: 'post', color: '#344f5d', widthMm: 168, reliefMm: 44 },
    baseWeathering: { stainColor: '#39454a', mossColor: '#537570', patchesPerMeter: 0.52 },
  },
  'ruins-stone': {
    corner: { kind: 'post', color: '#535451', widthMm: 272, reliefMm: 66 },
    baseWeathering: { stainColor: '#684b3b', mossColor: '#4d574c', patchesPerMeter: 0.66 },
  },
  'timber-cabin': {
    corner: { kind: 'post', color: '#58594f', widthMm: 196, reliefMm: 52 },
    baseWeathering: { stainColor: '#6e4a3c', mossColor: '#4a5d54', patchesPerMeter: 0.6 },
  },
}

export function createCyberpunkIndustrialPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createCyberpunkTextures()
  return {
    id: 'cyberpunk-industrial',
    name: '工业赛博朋克',
    description: 'Rain-slicked dockyards with riveted steel, cyan coolant, and sodium-amber work lights.',
    getAtmosphere: getCyberpunkAtmosphere,
    fluidStyle: {
      shallow: '#438c91', deep: '#1c405c', foam: '#9ddcfc',
      stone: ['#6f757b', '#73727a', '#58525c', '#9b8b82', '#474758'],
      foliage: ['#486952', '#67925e', '#76704a'],
    },
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    getFacadeStyle: style => facadeStyles[style],
    getTownFrontageStyle: () => ({
      windowStyle: 'modern-panel', storeyTrim: 'metal-band', cornerStyle: 'flat-pilaster',
      terraceRailing: 'iron-bar', stairhouseStyle: 'flat-box',
    }),
    getBridgeStyle: () => ({ railingStyle: 'metal', stoneAbutments: false }),
    canShareSeededModel: prop => prop.category !== 'generic' && !litProps.has(prop.category),
    buildProp: buildCyberpunkProp,
    disposeTextures: textures.disposeAll,
  }
}
