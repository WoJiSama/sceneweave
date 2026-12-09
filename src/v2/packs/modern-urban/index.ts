import type * as THREE from 'three'
import type { ThemePack3D } from '../../core/pack.js'
import { getModernUrbanAtmosphere } from './atmosphere.js'
import { buildModernUrbanProp } from './props.js'
import { createModernUrbanTextures } from './textures.js'

export function createModernUrbanPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createModernUrbanTextures()
  return {
    id: 'modern-urban',
    name: '现代都市',
    description: 'Contemporary city blocks with asphalt streets, tiled offices, concrete apartments, streetlights, and urban furnishings.',
    getAtmosphere: getModernUrbanAtmosphere,
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    buildProp: buildModernUrbanProp,
    disposeTextures: textures.disposeAll,
  }
}
