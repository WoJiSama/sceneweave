import type {
  Audience, BoundsMm, EnvironmentV2, Id, PointMm, ResolvedMaskPolygonV2, RoofMode, SurfaceAssetRefV2, Visibility, WorldViewV2,
} from '../world.js'

export type FloorCompositionV2 = 'single' | 'xray' | 'world'
export type TerrainDomainV2 = 'continuous' | 'patches' | 'none'
export type FloatingRockShellV2 = 'legacy' | 'contour'

/** Horizontal map coordinates and absolute world elevation, in millimetres. */
export interface WorldPointMm extends PointMm {
  elevationMm: number
}

export interface SpaceMembershipV2 {
  spaceId?: Id
  supportElevationMm?: number
}

export interface SpatialEntityV2 extends SpaceMembershipV2 {
  id: Id
  floorId: Id
  layerId?: Id
  visibility: Visibility
}

export type GroundSupportV2 =
  | { mode: 'grounded' }
  | { mode: 'auto' | 'floating'; depthMm?: number; profile?: 'terraced' | 'rugged' | 'weathered'; shell?: FloatingRockShellV2; rootDensity?: number; seed?: number }
  | { mode: 'flat'; depthMm?: number }

export interface EscarpmentStationV2 {
  distanceMm: number
  bottomElevationMm: number
  topElevationMm: number
  offsetMm?: number
  overhangMm?: number
  recessMm?: number
}

export interface EscarpmentV2 extends SpatialEntityV2 {
  guideMm: PointMm[]
  closed?: boolean
  highSide: 'left' | 'right'
  stations: EscarpmentStationV2[]
  seed?: number
  surfaceAssetRef?: SurfaceAssetRefV2
}

export type ExcavationCeilingV2 =
  | { kind: 'natural' | 'flat' }
  | { kind: 'arch'; axisDeg: number; riseMm: number }

export type ExcavationFrameV2 = 'none' | 'rock' | 'masonry' | 'timber'

/** The editing floor and geological host may be the same. */
export interface TerrainExcavationV2 extends SpatialEntityV2 {
  terrainFloorId: Id
  polygonMm: PointMm[]
  bottomElevationMm: number
  clearHeightMm: number
  ceiling?: ExcavationCeilingV2
  entranceFrame?: ExcavationFrameV2
  cutColor?: string
  seed?: number
}

export type EnclosureShapeV2 =
  | { kind: 'dome'; radiusMm: number; heightMm: number }
  | { kind: 'vault'; widthMm: number; lengthMm: number; heightMm: number }
  | { kind: 'glass-pavilion'; widthMm: number; depthMm: number; heightMm: number }

export type EnclosureFrameV2 = 'minimal' | 'radial' | 'geodesic' | 'ribbed'

export interface EnclosureV2 extends SpatialEntityV2 {
  centerMm: PointMm
  baseElevationMm: number
  rotationDeg: number
  shape: EnclosureShapeV2
  frame: EnclosureFrameV2
  frameColor?: string
  glassColor?: string
  glassOpacity?: number
  ribSpacingMm?: number
  sealMedium: boolean
}

export const MAX_ENCLOSURES = 32
export const MAX_SEALED_ENCLOSURES = 8
export const MAX_TERRAIN_EXCAVATIONS = 256
export const MAX_HOST_EXCAVATIONS = 64
export const MAX_EXCAVATION_INTERVALS = 8
export const MAX_CAMERA_VIEWPOINTS = 32

export interface UnderwaterV2 {
  shallowColor?: string
  deepColor?: string
  visibilityMm?: number
  depthFadeMm?: number
  caustics?: number
  sunShafts?: number
  bubbles?: number
  waveStrength?: number
}

export interface HorizonMistV2 {
  nearMm: number
  farMm: number
  opacity?: number
  color?: string
}

export interface LowCloudBandV2 {
  baseElevationMm: number
  thicknessMm: number
  coverage?: number
  opacity?: number
  scaleMm?: number
  seed?: number
}

export interface SkyV2 {
  cloudShape?: 'soft' | 'layered' | 'wispy'
  lowClouds?: LowCloudBandV2[]
  horizonMist?: HorizonMistV2
  sunVisible?: boolean
  moon?: {
    visible: boolean
    angularDiameterDeg?: number
    azimuthDeg?: number
    elevationDeg?: number
    color?: string
  }
  stars?: number
  aurora?: number
}

export interface LandscapeV2 {
  baseFloorId: Id
  extentMm?: number
  horizon?: 'auto' | 'meadow' | 'ocean' | 'mountains'
  reliefStrength?: number
  reliefDecayMm?: number
  seed?: number
}

export interface CameraViewpointV2 extends SpaceMembershipV2 {
  id: Id
  name: string
  floorId: Id
  positionMm: WorldPointMm
  targetMm: WorldPointMm
  verticalFovDeg: number
  composition: FloorCompositionV2
  roofMode: RoofMode
  visibility: Visibility
  arrivalFeetMm?: WorldPointMm
}

export type Opening3DV2 =
  | { kind: 'viewpoint'; viewpointId: Id }
  | { kind: 'composition'; floorId: Id; composition: FloorCompositionV2 }

export interface ResolvedMaskVolumeV2 extends ResolvedMaskPolygonV2 {
  bottomElevationMm: number
  topElevationMm: number
}

export interface AudienceSceneV2 {
  readonly sourceId: Id
  readonly audience: Audience
  readonly environment: EnvironmentV2
  readonly floors: readonly WorldViewV2[]
  readonly escarpments?: readonly EscarpmentV2[]
  readonly excavations: readonly TerrainExcavationV2[]
  readonly enclosures: readonly EnclosureV2[]
  readonly cameraViewpoints: readonly CameraViewpointV2[]
  readonly privacyVolumes: readonly ResolvedMaskVolumeV2[]
  readonly opening3D?: Opening3DV2
}

export interface DerivedSpillV2 {
  sourceAreaId: Id
  sourceFloorId: Id
  edgeMm: PointMm[]
  sourceElevationMm: number
  landingElevationMm: number
  /** Horizontal displacement from the lip to the first impact. Derived for this audience only. */
  landingOffsetMm?: PointMm
  landingFloorId?: Id
  landingKind: 'water' | 'ocean' | 'ground' | 'rock' | 'deck'
}

export type SpatialMediumV2 = 'air' | 'sealed-air' | 'water' | 'solid'
export type SpatialSurfaceKindV2 = 'ground' | 'rock' | 'excavation-floor' | 'excavation-ceiling' | 'floating-rock'
  | 'floor' | 'roof' | 'wall' | 'bridge' | 'stairs' | 'ramp' | 'water' | 'ocean' | 'glass' | 'privacy-mask' | 'prop'

/** z is the vertical component. Convert to (x,z,y) at the Three boundary. */
export interface SpatialNormalV2 { x: number; y: number; z: number }

export interface SpatialSurfaceHitV2 {
  pointMm: WorldPointMm
  normal: SpatialNormalV2
  kind: SpatialSurfaceKindV2
  floorId?: Id
  entityId?: Id
  spaceId?: Id
  supportElevationMm?: number
}

export interface SolidIntervalV2 {
  bottomElevationMm: number
  topElevationMm: number
  bottomNormal?: SpatialNormalV2
  topNormal?: SpatialNormalV2
  bottomCliffId?: Id
  topCliffId?: Id
  bottom: SpatialSurfaceKindV2
  top: SpatialSurfaceKindV2
  floorId?: Id
  /** Owners may differ across the slab between two stacked excavations. */
  bottomEntityId?: Id
  entityId?: Id
}

export interface MediumIntervalV2 {
  tEnter: number
  tExit: number
  medium: Exclude<SpatialMediumV2, 'solid'>
  lengthMm: number
}

export interface SpatialTraceHitV2 extends SpatialSurfaceHitV2 {
  t: number
  distanceMm: number
}

export interface SpatialQueryOptionsV2 {
  floorId?: Id
  spaceId?: Id
  excludeEntityId?: Id
  /** Cutaway sight lines only. Movement and physical light still see the roof. */
  ignoreRoofs?: boolean
}

export type TracePurposeV2 = 'movement' | 'sight' | 'camera' | 'light' | 'spill' | 'pick'
export interface CapsuleMmV2 { radiusMm: number; heightMm: number }
export interface EnvironmentExposureV2 { sealed: boolean; precipitation: number; wind: number; outdoorFog: number }
export interface SpatialScopeV2 { activeFloorId: Id; composition: FloorCompositionV2 }

export interface SpatialQueryV2 {
  readonly audience: Audience
  readonly boundsMm: BoundsMm
  solidIntervalsAt(pointMm: PointMm, options?: SpatialQueryOptionsV2): readonly SolidIntervalV2[]
  terrainIntervalsAt(terrainFloorId: Id, pointMm: PointMm, stage: 'host' | 'excavated'): readonly SolidIntervalV2[]
  terrainSurfaceAt(terrainFloorId: Id, pointMm: PointMm): SpatialSurfaceHitV2 | undefined
  supportBelow(pointMm: WorldPointMm, options?: SpatialQueryOptionsV2 & { maxDropMm?: number; maxRiseMm?: number }): SpatialSurfaceHitV2 | undefined
  ceilingAbove(pointMm: WorldPointMm, options?: SpatialQueryOptionsV2): SpatialSurfaceHitV2 | undefined
  mediumAt(pointMm: WorldPointMm): SpatialMediumV2
  mediumIntervals(fromMm: WorldPointMm, toMm: WorldPointMm): readonly MediumIntervalV2[]
  traceSegment(fromMm: WorldPointMm, toMm: WorldPointMm, purpose: TracePurposeV2, options?: SpatialQueryOptionsV2): SpatialTraceHitV2 | undefined
  sweepCapsule(fromFeetMm: WorldPointMm, toFeetMm: WorldPointMm, capsule: CapsuleMmV2, options?: SpatialQueryOptionsV2): SpatialTraceHitV2 | undefined
  intersectsCapsule(feetMm: WorldPointMm, capsule: CapsuleMmV2, options?: SpatialQueryOptionsV2): boolean
  isSheltered(pointMm: WorldPointMm): boolean
  exposureAt(pointMm: WorldPointMm): EnvironmentExposureV2
}
