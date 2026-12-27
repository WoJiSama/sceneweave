export * from './a4-types.js'
export * from './sky-visibility.js'
export * from './portal-apertures.js'
export * from './geology.js'
export { bytesPerFacet, packTile, restoreTile, tileTransferBudget, type PackedTile } from './geology-transfer.js'
export { createGroundTransfer, restoreGroundRuns, type GroundRuns } from './ground-transfer.js'
export * from './rock-mass-types.js'
export * from './rock-shape-contract.js'
export * from './rock-contacts.js'
export * from './edge-ecology-types.js'
export { planEdgeEcology } from './edge-ecology.js'
export { hasRockMassHosts, hasSteepHeightfieldHost } from './rock-mass-eligibility.js'
export { compileRockMassPlan, compileRockMassPlanSteps } from './rock-mass.js'
export { migrateFloatingShells } from './floating-shell-migration.js'
export * from './spatial-query.js'
export { rockVertexIndex, rockEdgeIndex, unpairedRockEdges } from './excavation-weld.js'
export { resolveWalkArrival } from './walk-arrival.js'
export * from './spills.js'
export { excavationWallSegments } from './excavation-section.js'
export * from './plan-section.js'
export {
  applyTerrainBrush, createEmptyHeightfield, decodeHeightfieldRle, encodeHeightfieldRle, hasNonZeroHeightfield,
  heightfieldFromGrayscale, sampleHeightfieldMm, sampleHeightfieldNormal, type TerrainBrushMode, type TerrainBrushStroke,
} from './heightfield.js'
export { createTerrainProvider, terrainAreaOrder, type TerrainBoundsM, type TerrainProviderV2, type TerrainSurfaceType } from './provider.js'
export { compileColliders, type WorldKitColliderV2 } from './colliders.js'
export { createRoofShelter, type RoofDeck, type RoofShelter } from './roof-shelter.js'
export { projectRoadEndsMm, roadEdgeWidthMm, roadEndFootprintsMm, roadEndSectionsMm, roadLandingsMm, type RoadJoinMm } from './road-ends.js'
export { townPavingMm } from './town-paving.js'
export { resolveFluidSettings } from '@sceneweave/core'
export { createFluidField, createFluidProfile, fluidContactMarginMm, getFluidSurfaceElevationMm, type EffectiveFluidBank,
  type FluidBoundaryKind, type FluidBoundarySegment, type FluidField, type FluidFieldOptions, type FluidProfile, type FluidSample } from './fluid.js'
export { fluidBankOverrideSegments, paintFluidBankOverride } from './fluid-bank.js'
export { fluidHeightSampler, type FluidHeightSampler } from './fluid-bed.js'
export { measureFluidBridgeDeckMm, type FluidBridgeGroundSampler, type FluidBridgePier } from './fluid-bridge.js'
export { naturalChanges, propContactChanges, reliefChanges, reliefTouchesWater, sameGroundFloor, treeRootShade, usesNaturalSurfaceColor } from './natural-contacts.js'
export { createNaturalField, type NaturalField, type NaturalSample } from './natural-field.js'
export { localEnvironment, paintTileCells, type LocalEnvironment } from './local-environment.js'
export { lightReach } from './light-reach.js'
export { daylightTime, mapClock, timeAnchors, windowLights } from './clock.js'
export { collectSupportDiagnostics, evaluateEntitySupport, resolveSupportPlacement, resolveSupportPlane, supportDiagnosticSteps,
  type SupportDiagnostic, type SupportEntity, type SupportEvaluation, type SupportPlaneOptions } from './support-plane.js'
export { createPlacementSupport, createSupportEditPolicy, editorSupportScene, NO_SUPPORT_PLANE } from './support-edit.js'
export { cloudDensity, cloudOffset, cloudSize, cloudSpanMm, mapLight } from './sky.js'
export { rainField, rainFieldSteps, remainingFilm, sameRainField } from './rain-film.js'
export { naturalNoise } from './natural-noise.js'
export { grassBend, grassPhase, grassWave, groundRain, groundWind, isWindTree, treeBend } from './ground-environment.js'
export { createNaturalRelief, reliefBounds } from './natural-relief.js'
export { beginTerrainStroke, isLandform, terrainGrid, type TerrainAnalysis, type TerrainSculptConfig, type TerrainStroke, type TerrainStrokePreview } from './sculpt.js'
export { beginTerrainLandformEdit, type TerrainLandformChange } from './landforms.js'
export { gradeRoad, gradeTerrain, type GradeSettings } from './earthworks.js'
export { floodLowlands } from './sea-level.js'
export { inspectTerrain, slopeBreaks, terrainBandRaster, terrainColor, terrainPalettes, terrainRange } from './analysis.js'
export {
  samplePathCrossSectionSupportMm, solveDpStairFlightMm, solvePathSlopeStairsMm,
  type SlopeStairFlightMm, type SlopeStairOptions, type SlopeStairStepMm,
} from './slope-stairs.js'
export {
  computeSlopedFoundationsMm, gradeWorldTerrainReactiveMm,
  type ReactiveFoundationPlanMm, type ReactiveFoundationSegmentMm, type ReactiveGradingOptions,
  type ReactiveGradingResult, type RoomPlinthClusterMm,
} from './reactive-grading.js'
export { analyzeRegionHydrology, type RegionHydrology } from './region-hydrology.js'
