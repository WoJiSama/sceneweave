export {
  applyTerrainBrush, createEmptyHeightfield, decodeHeightfieldRle, encodeHeightfieldRle, hasNonZeroHeightfield,
  heightfieldFromGrayscale, sampleHeightfieldMm, sampleHeightfieldNormal, type TerrainBrushMode, type TerrainBrushStroke,
} from './heightfield.js'
export { createTerrainProvider, terrainAreaOrder, type TerrainBoundsM, type TerrainProviderV2, type TerrainSurfaceType } from './provider.js'
export { compileColliders, type WorldKitColliderV2 } from './colliders.js'
export { createRoofShelter, type RoofDeck, type RoofShelter } from './roof-shelter.js'
export { projectRoadEndsMm, roadEdgeWidthMm, roadEndFootprintsMm, roadEndSectionsMm, roadLandingsMm, type RoadJoinMm } from './road-ends.js'
export { resolveFluidSettings } from '@sceneweave/core'
export { createFluidField, createFluidProfile, getFluidSurfaceElevationMm, type EffectiveFluidBank,
  type FluidBoundaryKind, type FluidBoundarySegment, type FluidField, type FluidFieldOptions, type FluidProfile, type FluidSample } from './fluid.js'
export { fluidBankOverrideSegments, paintFluidBankOverride } from './fluid-bank.js'
export { measureFluidBridgeDeckMm, type FluidBridgeGroundSampler, type FluidBridgePier } from './fluid-bridge.js'
export { naturalChanges, sameGroundFloor, treeRootShade, usesNaturalSurfaceColor } from './natural-contacts.js'
export { createNaturalField, type NaturalField, type NaturalSample } from './natural-field.js'
export { localEnvironment, paintTileCells, type LocalEnvironment } from './local-environment.js'
export { lightReach } from './light-reach.js'
export { daylightTime, mapClock, timeAnchors, windowLights } from './clock.js'
export { cloudDensity, cloudOffset, cloudSize, cloudSpanMm, mapLight } from './sky.js'
export { rainField, remainingFilm } from './rain-film.js'
export { naturalNoise } from './natural-noise.js'
export { grassBend, grassPhase, grassWave, groundRain, groundWind, isWindTree, treeBend } from './ground-environment.js'
export { createNaturalRelief } from './natural-relief.js'
