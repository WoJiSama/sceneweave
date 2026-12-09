import type * as THREE from 'three'
import type { ThemePack3D } from '../../core/pack.js'
import { getOceanArchipelagoAtmosphere } from './atmosphere.js'
import { buildOceanArchipelagoProp } from './props.js'
import { createOceanArchipelagoTextures } from './textures.js'

export function createOceanArchipelagoPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createOceanArchipelagoTextures()
  return {
    id: 'ocean-archipelago',
    name: '远洋海岛',
    description: 'Sun-drenched coral lagoons, white sand beaches, weathered ship timber decks, coastal lighthouses, and tropical palms.',
    getAtmosphere: (timeOfDay, weather) => getOceanArchipelagoAtmosphere({ timeOfDay, weather }),
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    buildProp: buildOceanArchipelagoProp,
    disposeTextures: textures.disposeAll,
  }
}
