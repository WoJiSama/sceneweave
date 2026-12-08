import type * as THREE from 'three'
import type { ThemePack3D } from '../../core/pack.js'
import { getCyberpunkAtmosphere } from './atmosphere.js'
import { buildCyberpunkProp } from './props.js'
import { createCyberpunkTextures } from './textures.js'

export function createCyberpunkIndustrialPack(): ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture> {
  const textures = createCyberpunkTextures()
  return {
    id: 'cyberpunk-industrial',
    name: '工业赛博朋克',
    description: 'Rain-slicked dockyards with riveted steel, cyan coolant, and sodium-amber work lights.',
    getAtmosphere: getCyberpunkAtmosphere,
    getSurfaceMaterial: textures.getSurfaceMaterial,
    getRoofMaterial: textures.getRoofMaterial,
    getWallMaterials: textures.getWallMaterials,
    buildProp: buildCyberpunkProp,
    disposeTextures: textures.disposeAll,
  }
}
