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
  'dungeon-stone': {
    corner: { kind: 'quoins', color: '#45484f', widthMm: 270, reliefMm: 48 },
    baseWeathering: { stainColor: '#2a2d33', mossColor: '#3f4f38', patchesPerMeter: 0.72 },
  },
  'cavern-rock': {
    baseWeathering: { stainColor: '#332e29', mossColor: '#415037', patchesPerMeter: 0.68 },
  },
}

export function createCyberpunkIndustrialPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createCyberpunkTextures()
  return {
    id: 'cyberpunk-industrial',
    name: '工业赛博朋克',
    description: 'Rain-slicked dockyards with riveted steel, cyan coolant, and sodium-amber work lights.',
    getRelationStyle: () => ({
      architecture: 'utility', bridge: 'grating', gate: 'airlock', pier: 'steel', fitting: 'conduit',
      frame: '#3a515e', panel: '#617986', accent: '#f6a741', trim: '#263845', light: '#ffb865', foliage: '#519384', foam: '#b2efff',
    }),
    renderRecipe: {
      roof: { widthMm: 590, courseMm: 410, archMm: 27, tintSpread: .065, profile: 'plate' },
      surface: {
        wall: { relief: .62, staining: .57, moss: .12, importedWeight: .19 },
        stone: { relief: .62, staining: .49, moss: .26, importedWeight: .18 },
        wood: { relief: .31, staining: .34, moss: .16, importedWeight: .18 },
        roof: { relief: .51, staining: .51, moss: .1, importedWeight: .24 },
        terrain: { relief: .59, staining: .46, moss: .27, importedWeight: .24 },
      },
      light: { warmTint: '#ffaa65', halo: .62 },
      water: { reflection: .82, ripple: .29 },
      air: { plumeTint: '#bcdfe2', moteTint: '#68ded9', moteDensity: .31, plume: 'steam', motes: 'dust' },
      canopy: { leafTint: '#679c81', density: .57 },
      grade: { coolAmbient: '#8cbee4', warmSun: '#eeaf7b', ambientOcclusion: .57 },
    },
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
      terraceRailing: 'pipe-rail', stairhouseStyle: 'flat-box',
    }),
    getBridgeStyle: () => ({ railingStyle: 'metal', stoneAbutments: false }),
    canShareSeededModel: prop => prop.category !== 'generic' && !litProps.has(prop.category),
    buildProp: buildCyberpunkProp,
    disposeTextures: textures.disposeAll,
  }
}
