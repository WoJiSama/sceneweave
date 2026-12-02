import { canvasGroundId } from '../model/canvas-ground.js'
import type { PointMm } from '../model/scene.js'
import { explorationBedrock, explorationMaterialId } from '../visual/exploration-art.js'
import { exposedEdgeSegments } from './bridge-entrances.js'
import type { Projection } from './types.js'

export function excavationFloor(projection: Pick<Projection, 'floorId' | 'terrain'>, floorId = projection.floorId) {
  const bedrock = floorId && projection.terrain.find(area => area.id === canvasGroundId(floorId))
  const paint = bedrock && bedrock.style?.base
  const rock = paint && explorationBedrock(paint.materialRef)
  if (!paint || !rock) return
  const surfaces = projection.terrain.filter(area => area.style?.base.materialRef.id !== paint.materialRef.id && !area.bridgeSupport)
  return { paint, ...rock, surfaces }
}
export function excavationBoundary({ finish, surfaces }: NonNullable<ReturnType<typeof excavationFloor>>, lighting = false): [PointMm, PointMm][] {
  const cuts = surfaces.map(area => ({ outerMm: area.points, holesMm: [] }))
  const water = explorationMaterialId(finish, 'water')
  return surfaces.flatMap((area, index) => lighting && area.style?.base.materialRef.id === water ? [] : exposedEdgeSegments(
    area.points.map((point, i) => [point, area.points[(i + 1) % area.points.length]]), cuts.filter((_, i) => i !== index)))
}
