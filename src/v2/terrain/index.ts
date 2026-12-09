export {
  applyTerrainBrush, createEmptyHeightfield, decodeHeightfieldRle, encodeHeightfieldRle, hasNonZeroHeightfield,
  heightfieldFromGrayscale, sampleHeightfieldMm, sampleHeightfieldNormal, type TerrainBrushMode, type TerrainBrushStroke,
} from './heightfield.js'
export { createTerrainProvider, type TerrainBoundsM, type TerrainProviderV2, type TerrainSurfaceType } from './provider.js'
export { compileColliders, type WorldKitColliderV2 } from './colliders.js'
