import type { DerivedFallV2, DerivedWaterfrontV2, DerivedWaterRegionV2 } from './water-types.js'
import type {
  Id,
  MaterialCategory,
  OpeningAssetRefV2,
  OpeningStyleKind,
  PointMm,
  SurfaceAssetRefV2,
  WallStyleKind,
} from '../world.js'

export const DEFAULT_LOW_FENCE_HEIGHT_MM = 1300
export const DEFAULT_BRIDGE_WIDTH_DELTA_MM = 300
export const DEFAULT_STAIR_SLOPE_THRESHOLD = 0.18

export type RoomFusionModeV2 = 'open-merge' | 'party-door' | 'exterior-only'

export interface WorldRelationsConfigV2 {
  enabled: boolean
  /** Capability guard for readers with a strict pre-spatial relations schema. */
  spatialVersion?: 1 | 2
  /** Preserve an explicit opt-out when a spatial compatibility guard also sets enabled=false. */
  districtCrossings?: false
  autoBridge?: boolean
  autoArchway?: boolean
  autoRoadDoor?: boolean
  autoSlopeStairs?: boolean
  autoRoomFusion?: boolean
  autoWallClip?: boolean
  autoRoadMerge?: boolean
  autoSlopeFoundation?: boolean
  autoPropJoin?: boolean
  autoMount?: boolean
  autoWaterMerge?: boolean
  autoWaterfront?: boolean
  autoVegetation?: boolean
}

export interface AutoDoorIntentV2 {
  style?: OpeningStyleKind
  packId?: string
  assetRef?: OpeningAssetRefV2 | null
  widthMm?: number
  heightMm?: number
  sillMm?: number
  hingeSide?: 'left' | 'right'
  swingDirection?: 'inward' | 'outward'
}

export interface AutoArchIntentV2 {
  style?: OpeningStyleKind
  packId?: string
  assetRef?: OpeningAssetRefV2 | null
  widthMm?: number
  heightMm?: number
  /** Walls strictly shorter than this height (mm) morph into low fences. Default 1300. */
  lowFenceHeightMm?: number
}

export interface AutoBridgeIntentV2 {
  material?: MaterialCategory
  surfaceAssetRef?: SurfaceAssetRefV2 | null
  packId?: string
  railing?: boolean
  /** Extra bridge width relative to source road width (mm). Default 300. */
  widthDeltaMm?: number
}

export interface AutoStairIntentV2 {
  material?: MaterialCategory
  surfaceAssetRef?: SurfaceAssetRefV2 | null
  packId?: string
  railing?: boolean
  /** Minimum grade |dz/ds| to trigger automatic slope stairs. Default 0.18. */
  slopeThreshold?: number
}

export type DerivedRelationKindV2 =
  | 'path-water-bridge'
  | 'path-water-jetty'
  | 'path-wall-archway'
  | 'wall-low-fence'
  | 'room-road-door'
  | 'path-slope-stairs'
  | 'room-room-fusion'
  | 'wall-room-clip'
  | 'path-path-junction'
  | 'slope-foundation'
  | 'prop-joint'
  | 'wall-mount'
  | 'bridge-mount'
  | 'water-merge'
  | 'waterfall'
  | 'waterfront-pier'

export interface DerivedRelationRecordV2 {
  key: string
  kind: DerivedRelationKindV2
  entityId: Id
  wallId?: Id
  sourceIds: Id[]
  intentOwner: { kind: 'room' | 'wall' | 'path' | 'prop' | 'terrain'; id: Id }
  mode?: string
}

export interface DerivedJunctionV2 {
  id: Id
  floorId: Id
  polygonMm: PointMm[]
  elevationMm: number
  material: MaterialCategory
  surfaceAssetRef?: SurfaceAssetRefV2 | null
  packId?: string
  sourcePathIds: Id[]
}

export interface DerivedFoundationSegmentV2 {
  startMm: PointMm
  endMm: PointMm
  topElevationMm: number
  bottomElevationMm: number
}

export interface DerivedFoundationV2 {
  id: Id
  roomId: Id
  segments: DerivedFoundationSegmentV2[]
  style: WallStyleKind
  packId?: string
}

export interface DerivedRelationsViewV2 {
  records: DerivedRelationRecordV2[]
  byEntityId: Record<Id, DerivedRelationRecordV2>
  fenceWallIds: Id[]
  junctions: DerivedJunctionV2[]
  foundations: DerivedFoundationV2[]
  waterRegions?: DerivedWaterRegionV2[]
  falls?: DerivedFallV2[]
  waterfronts?: DerivedWaterfrontV2[]
}

export interface ResolvedRelationsConfigV2 {
  enabled: boolean
  autoBridge: boolean
  autoArchway: boolean
  autoRoadDoor: boolean
  autoSlopeStairs: boolean
  autoRoomFusion: boolean
  autoWallClip: boolean
  autoRoadMerge: boolean
  autoSlopeFoundation: boolean
  autoPropJoin: boolean
  autoMount: boolean
  autoWaterMerge: boolean
  autoWaterfront: boolean
  autoVegetation: boolean
}

export function resolveRelationsConfig(config?: WorldRelationsConfigV2): ResolvedRelationsConfigV2 {
  if (!config?.enabled) {
    return {
      enabled: false,
      autoBridge: false,
      autoArchway: false,
      autoRoadDoor: false,
      autoSlopeStairs: false,
      autoRoomFusion: false,
      autoWallClip: false,
      autoRoadMerge: false,
      autoSlopeFoundation: false,
      autoPropJoin: false,
      autoMount: false,
      autoWaterMerge: false,
      autoWaterfront: false,
      autoVegetation: false,
    }
  }
  return {
    enabled: true,
    autoBridge: config.autoBridge ?? true,
    autoArchway: config.autoArchway ?? true,
    autoRoadDoor: config.autoRoadDoor ?? true,
    autoSlopeStairs: config.autoSlopeStairs ?? true,
    autoRoomFusion: config.autoRoomFusion ?? true,
    autoWallClip: config.autoWallClip ?? true,
    autoRoadMerge: config.autoRoadMerge ?? true,
    autoSlopeFoundation: config.autoSlopeFoundation ?? true,
    autoPropJoin: config.autoPropJoin ?? true,
    autoMount: config.autoMount ?? true,
    autoWaterMerge: config.autoWaterMerge ?? true,
    autoWaterfront: config.autoWaterfront ?? true,
    autoVegetation: config.autoVegetation ?? true,
  }
}
