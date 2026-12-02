import { bridgeDeckIds } from '../path-assembly/contracts.js'
import { sampleConnectionRoute } from '../geometry/connection-route.js'
import { createSupportQuery } from '../geometry/support-sample.js'
import { checkConnectionOnValidScene, checkRouteOnValidScene, type TerrainTravelResult } from '../geometry/terrain-travel.js'
import type { PointMm, SceneDocument, SurfaceRef } from '../model/scene.js'
import { visualBase } from '../visual/base.js'
import type { NaturalTransformScope } from './domain-adapters.js'
import { placedObjectIds } from './placement-relations.js'

/** Re-anchor ordinary routes to the same terrain surfaces. The stationary
 * landing, route IDs and all appearance records retain their original values. */
export function planNaturalReconnections(scene: SceneDocument, scope: NaturalTransformScope) {
  const moving = new Set(scope.seedRefs.map(row => row.id))
  const moves = (ref: SurfaceRef) => ref.kind === 'terrainArea' && moving.has(ref.id)
  const spans = (refs: SurfaceRef[]) => refs.every(ref => ref.kind === 'terrainArea') && refs.some(moves) && refs.some(ref => !moves(ref))
  const dependencies = scope.readDependencies.filter(ref => ref.kind !== 'floor')
  const owned = new Set(scope.members.map(ref => ref.id))
  const groupOwned = new Set(Object.values(scene.aggregateCoordinates!.groups).flatMap(row => row.members.map(ref => ref.id)))
  const boundaries = Object.values(visualBase(scene)!.boundaries)
  const pathAttachments = Object.values(scene.pathAttachments ?? {})
  const linkedRoads = new Set(Object.values(scene.paths).flatMap(row =>
    [row.assembly?.bridge?.roadLinks?.start, row.assembly?.bridge?.roadLinks?.end].flatMap(link => link?.pathId ?? [])))
  const ground = createSupportQuery(scene, scene.aggregateCoordinates!.groups[scope.rootIds[0]].floorId, bridgeDeckIds(scene), false)
  const surfaces: SurfaceRef[] = []
  const roads = dependencies.flatMap(ref => {
    if (ref.kind !== 'path') return []
    const path = scene.paths[ref.id]
    if (groupOwned.has(ref.id) || !spans(path.supportRefs) || path.assembly || path.automaticRoute || path.roadSurface || path.staircase || path.widthSections?.length
      || path.surfaceStyle?.overlays.length || pathAttachments.some(row => row.pathId === path.id) || linkedRoads.has(path.id)
      || boundaries.some(row => row.binding.kind === 'path' && row.binding.pathId === path.id)) return []
    const movePoint = path.centerlineMm.map(point => {
      const support = ground.rootAt(point)
      return support && path.supportRefs.some(ref => ref.kind === support.kind && ref.id === support.id) ? moves(support) : undefined
    })
    if (!movePoint.some(value => value === true) || !movePoint.some(value => value === false) || movePoint.includes(undefined)) return []
    surfaces.push(...path.supportRefs)
    return [{ path, movePoint }]
  })
  const connections = dependencies.flatMap(ref => {
    if (ref.kind !== 'terrainConnection') return []
    const connection = scene.terrainConnections[ref.id], { route } = connection
    const straight = !route || connection.kind === 'stairs' && route.kind === 'polyline' && route.segments.length === 1
    const supports = [connection.from.surfaceRef, connection.to.surfaceRef]
    if (groupOwned.has(ref.id) || !spans(supports) || !straight || connection.carvedStrip || connection.terrainInlay
      || connection.staircase || connection.openingId || connection.blocksMovement || connection.surfaceStyle?.overlays.length) return []
    surfaces.push(...supports)
    return [connection]
  })
  const ids = [...roads.map(({ path }) => path.id), ...connections.map(connection => connection.id)]
  const resolved = new Set(ids)
  const stationarySurfaces = new Set(surfaces.filter(ref => !moves(ref)).map(ref => ref.id))
  const notes = new Set(placedObjectIds(scene, ids))
  const unresolvedOwned = scope.members.find(ref => ref.kind === 'path' && spans(scene.paths[ref.id].supportRefs)
    || ref.kind === 'terrainConnection' && spans([scene.terrainConnections[ref.id].from.surfaceRef, scene.terrainConnections[ref.id].to.surfaceRef]))
  const follower = [...notes].find(id => owned.has(id) || !scene.notes[id])
  const unsupported = unresolvedOwned?.id ?? follower ?? dependencies.find(ref => !resolved.has(ref.id)
    && !(ref.kind === 'terrainArea' && stationarySurfaces.has(ref.id)) && !(ref.kind === 'note' && notes.has(ref.id)))?.id
  if (unsupported) throw new Error(`「${unsupported}」须保持共同支撑。请预览相连自然组联动，或先编辑该连接。`)
  return {
    ids,
    apply(next: SceneDocument, transform: (point: PointMm) => PointMm) {
      for (const { path, movePoint } of roads) {
        next.paths[path.id].centerlineMm = path.centerlineMm.map((point, i) => movePoint[i] ? transform(point) : { ...point })
      }
      for (const { id } of connections) {
        const connection = next.terrainConnections[id]
        for (const end of [connection.from, connection.to]) {
          if (moves(end.surfaceRef)) end.positionMm = transform(end.positionMm)
        }
        if (connection.route) {
          const { route, from: { positionMm: start }, to: { positionMm: end } } = connection
          const segments = [{ ...route.segments[0], start, end, control1: start, control2: end }]
          connection.route = { ...route, segments, centerlineMm: sampleConnectionRoute({ ...route, segments }) }
        }
      }
    },
    check(next: SceneDocument) {
      const requireClear = (id: string, result: TerrainTravelResult) => {
        if (!result.ok) throw new Error(`「${id}」重接后须通过完整净宽检查。 ${result.issues[0]?.message ?? ''}`)
      }
      for (const { path: { id } } of roads) {
        const { floorId, widthMm, centerlineMm: pointsMm } = next.paths[id]
        requireClear(id, checkRouteOnValidScene(next, { floorId, widthMm, pointsMm }))
      }
      for (const { id } of connections) requireClear(id, checkConnectionOnValidScene(next, next.terrainConnections[id]))
    },
  }
}
