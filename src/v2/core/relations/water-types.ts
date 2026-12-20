import { pointInPolygonMm } from '../audience.js'
import { hasNonZeroHeightfield, type FloorV2, type FluidLiquidV2, type Id, type PointMm, type TerrainAreaV2 } from '../world.js'

export interface WaterPolygonV2 {
  outerMm: PointMm[]
  holesMm: PointMm[][]
}

export interface DerivedWaterFragmentV2 {
  sourceId: Id
  packId?: string
  polygons: WaterPolygonV2[]
}

export interface WaterEdgeV2 {
  startMm: PointMm
  endMm: PointMm
}

export const WATERFRONT_DECK_THICKNESS_MM = 140

export interface DerivedWaterRegionV2 {
  id: Id
  floorId: Id
  liquid: FluidLiquidV2
  surfaceElevationMm: number
  sourceIds: Id[]
  polygons: WaterPolygonV2[]
  fragments: DerivedWaterFragmentV2[]
  shores: (WaterEdgeV2 & { sourceId: Id })[]
}

export interface DerivedFallV2 {
  id: Id
  floorId: Id
  liquid: FluidLiquidV2
  highRegionId: Id
  lowRegionId: Id
  highSourceId: Id
  lowSourceId: Id
  topElevationMm: number
  bottomElevationMm: number
  /** Polyline oriented with the higher water on its left. */
  pointsMm: PointMm[]
  downstreamUnit: PointMm
  foamWidthMm: number
  foamPolygons: WaterPolygonV2[]
  packId?: string
}

export interface DerivedWaterfrontV2 {
  id: Id
  floorId: Id
  roomId: Id
  sourceIds: Id[]
  packId?: string
  elevationMm: number
  platforms: WaterPolygonV2[]
  supports: { positionMm: PointMm; waterSourceId: Id; sizeMm: number }[]
  rails: WaterEdgeV2[]
  entrances: WaterEdgeV2[]
  steps?: { polygon: WaterPolygonV2; elevationMm: number }[]
}

export function pointInWaterPolygon(point: PointMm, polygon: WaterPolygonV2): boolean {
  return pointInPolygonMm(point, polygon.outerMm) && !polygon.holesMm.some(ring => pointInPolygonMm(point, ring))
}

export function getFluidSurfaceElevationMm(
  view: { floor: FloorV2 }, area: TerrainAreaV2, sculpted = hasNonZeroHeightfield(view.floor.heightfield),
): number {
  const { floor } = view
  const useBed = floor.implicitWaterLevel === undefined ? sculpted : floor.implicitWaterLevel === 'bed'
  return area.fluid?.surfaceElevationMm ?? (useBed ? area.elevationMm : Math.min(area.elevationMm + 160, floor.elevationMm - 20))
}
