import type * as THREE from 'three'
import type { ThemePack3D } from '../../core/pack.js'
import { getCthulhuAtmosphere } from './atmosphere.js'
import { buildCthulhuProp } from './props.js'
import { createCthulhuTextures } from './textures.js'

export function createCthulhuInvestigationPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createCthulhuTextures()
  return {
    id: 'cthulhu-investigation',
    name: '克苏鲁调查',
    description: '1920s Arkham and New England gaslight studies, fog-shrouded manors, antique walnut paneling, mossy cobblestones, and eldritch relics.',
    getAtmosphere: (timeOfDay, weather) => getCthulhuAtmosphere({ timeOfDay, weather }),
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    buildProp: buildCthulhuProp,
    disposeTextures: textures.disposeAll,
  }
}
