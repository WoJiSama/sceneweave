import type * as Three from 'three'
import type { ThemePack3D } from '../../core/pack.js'
import { getFantasyAtmosphere } from './atmosphere.js'
import { buildFantasyProp } from './props.js'
import { createFantasyTextures } from './textures.js'

export function createFantasyMedievalPack(): ThemePack3D<typeof Three, Three.Object3D, Three.Texture> {
  const textures = createFantasyTextures()
  return {
    id: 'fantasy-medieval',
    name: 'Fantasy Medieval',
    description: 'Handcrafted taverns, wooded trails, and weathered ruins with warm miniature materials and lighting.',
    getAtmosphere: getFantasyAtmosphere,
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    buildProp: buildFantasyProp,
    disposeTextures: textures.disposeAll,
  }
}
