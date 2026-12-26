import type * as THREE from 'three'
import { themePlanAppearance, type FacadeStyle3D, type PropCategory, type ThemePack3D, type WallStyleKind } from '@sceneweave/core'
import { getModernUrbanAtmosphere } from './atmosphere.js'
import { buildModernUrbanProp } from './props.js'
import { createModernUrbanTextures } from './textures.js'

const litProps: ReadonlySet<PropCategory> = new Set(['lantern', 'street-lamp', 'campfire', 'brazier', 'candle-cluster'])
const plan = themePlanAppearance('modern-urban')
const cladding = ['#c3c7c8', '#9fadb8', '#ded6c8', '#b7babc'] as const

const facadeStyles: Record<WallStyleKind, FacadeStyle3D> = {
  'tavern-masonry': {
    corner: { kind: 'post', color: '#4b5b64', widthMm: 135, reliefMm: 26 },
    baseWeathering: { stainColor: '#666c6e', mossColor: '#626f6a', patchesPerMeter: 0.2 },
  },
  'plaster-timber': {
    corner: { kind: 'post', color: '#b5bdb8', widthMm: 166, reliefMm: 31 },
    baseWeathering: { stainColor: '#9b9f97', mossColor: '#81897c', patchesPerMeter: 0.31 },
  },
  'ruins-stone': {
    corner: { kind: 'post', color: '#777f7c', widthMm: 232, reliefMm: 47 },
    baseWeathering: { stainColor: '#717876', mossColor: '#667469', patchesPerMeter: 0.36 },
  },
  'timber-cabin': {
    corner: { kind: 'post', color: '#5d5148', widthMm: 171, reliefMm: 33 },
    baseWeathering: { stainColor: '#605951', mossColor: '#686858', patchesPerMeter: 0.29 },
  },
  'dungeon-stone': {
    corner: { kind: 'quoins', color: '#474a50', widthMm: 265, reliefMm: 46 },
    baseWeathering: { stainColor: '#2d3036', mossColor: '#43523b', patchesPerMeter: 0.68 },
  },
  'cavern-rock': {
    baseWeathering: { stainColor: '#36302b', mossColor: '#465239', patchesPerMeter: 0.66 },
  },
}

export function createModernUrbanPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createModernUrbanTextures()
  return {
    id: 'modern-urban',
    name: '现代都市',
    description: 'Contemporary city blocks with asphalt streets, tiled offices, concrete apartments, streetlights, and urban furnishings.',
    getRelationStyle: () => ({
      architecture: 'modern', bridge: 'concrete', gate: 'portal', pier: 'glass', fitting: 'aluminium',
      frame: '#5e7080', panel: '#bbc0ba', accent: '#92aab3', trim: '#3e505c', light: '#ffddb1', foliage: '#7ea463', foam: '#d6ede9',
    }),
    renderRecipe: {
      roof: { widthMm: 670, courseMm: 460, archMm: 12, tintSpread: .034, profile: 'plate' },
      surface: {
        wall: { relief: .34, staining: .14, moss: .05, importedWeight: .16 },
        stone: { relief: .48, staining: .29, moss: .2, importedWeight: .19 },
        wood: { relief: .34, staining: .25, moss: .12, importedWeight: .16 },
        roof: { relief: .22, staining: .10, moss: .04, importedWeight: .16 },
        terrain: { relief: .45, staining: .36, moss: .3, importedWeight: .21 },
      },
      light: { warmTint: '#ffdab2', halo: .29 },
      water: { reflection: .73, ripple: .24 },
      air: { plumeTint: '#c6d4d8', moteTint: '#dde3bc', moteDensity: .15, plume: 'steam', motes: 'dust' },
      canopy: { leafTint: '#85ac66', density: .53 },
      grade: { coolAmbient: '#b9d6f0', warmSun: '#fff0d2', ambientOcclusion: .34 },
    },
    getAtmosphere: getModernUrbanAtmosphere,
    fluidStyle: {
      shallow: '#6eb4b8', deep: '#337996', foam: '#e2f5f7',
      stone: ['#9e9486', '#c3bba9', '#737778', '#8d8573', '#626261'],
      foliage: ['#689548', '#7e9851', '#929754'],
    },
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getTownGroundMaterial: (three, category) => {
      if (category === 'path-gravel' || category === 'path-cobble') return textures.getStreetMaterial(three, category)
      if (category === 'ground-grass') return textures.getSurfaceMaterial(three, category)
      const color = plan.surfaces?.[category]?.[0]
      return color ? { color, roughness: .88, metalness: 0 } : undefined
    },
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    getFacadeStyle: style => facadeStyles[style],
    getTownFrontageStyle: () => ({
      windowStyle: 'modern-panel', storeyTrim: 'metal-band', cornerStyle: 'flat-pilaster',
      terraceRailing: 'glass-panel', stairhouseStyle: 'flat-box',
    }),
    getTownMaterials: (three, style, tone, context) => ({
      wall: textures.getWallMaterials(three, style).exterior,
      upperWall: { color: cladding[(context?.variant ?? 0) % cladding.length], roughness: .7, metalness: .08 },
      roof: { color: plan.roof[tone], roughness: .8, metalness: .11 },
      terrace: { color: plan.roof[tone], roughness: .84, metalness: 0 },
      trimColor: '#4f6475', sillColor: '#b9bfc3', doorColor: '#57778a', glassColor: '#91bbcf', ironColor: '#495e70',
    }),
    getBridgeStyle: () => ({
      railingStyle: 'metal', railingColor: plan.bridgeRails, archRiseMm: 1250, deckStyle: 'solid', stoneAbutments: false,
    }),
    // The utility enclosure has a separate line mesh for its chain-link fence.
    canShareSeededModel: prop => prop.category !== 'iron-cage' && !litProps.has(prop.category),
    buildProp: buildModernUrbanProp,
    disposeTextures: textures.disposeAll,
  }
}
