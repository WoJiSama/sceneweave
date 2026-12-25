import {
  filterSceneForAudience, isLayerHidden, isLayerLocked, sameJsonValue,
  type Audience, type Id, type LightV2, type PropV2, type SpatialSurfaceHitV2, type SupportEditPolicy, type WorldDocumentV2,
} from '@sceneweave/core'
import { stagedSupportIndex, supportIndex, type SupportEntity } from './support-plane.js'

export const NO_SUPPORT_PLANE = '此处无支撑平面。请移至地面、楼板或台面，或为道具与灯光勾选「允许悬空」。'
type PointEntity = PropV2 | LightV2

const geometryKeys = ['floors', 'rooms', 'walls', 'paths', 'terrainAreas', 'escarpments', 'excavations',
  'buildings', 'relations'] as const

function pointEntity(doc: WorldDocumentV2, kind: 'prop' | 'light', id: Id) {
  return (kind === 'prop' ? doc.props : doc.lights).find(item => item.id === id)
}

function replacePoints(doc: WorldDocumentV2, placed: ReadonlyMap<Id, PointEntity>): WorldDocumentV2 {
  if (!placed.size) return doc
  const props = doc.props.map(prop => (placed.get(prop.id) as PropV2 | undefined) ?? prop)
  const lights = doc.lights.map(light => (placed.get(light.id) as LightV2 | undefined) ?? light)
  return { ...doc, props, lights }
}

function changeOfPlacement(previous: SupportEntity | undefined, next: SupportEntity, previousDoc: WorldDocumentV2) {
  if (!previous || previous.floorId !== next.floorId ||
      previous.supportElevationMm !== next.supportElevationMm || previous.elevationMm !== next.elevationMm) return true
  if (previous.spaceId !== next.spaceId && (!previous.spaceId || next.spaceId ||
      previousDoc.excavations?.some(cut => cut.id === previous.spaceId && cut.floorId !== previous.floorId))) return true
  if ('positionMm' in previous && 'positionMm' in next) return previous.airborne !== next.airborne
    || !sameJsonValue(previous.fixtureOffsetMm, next.fixtureOffsetMm)
    || 'sizeMm' in previous && 'sizeMm' in next && previous.waterDraftMm !== next.waterDraftMm
    || !sameJsonValue(previous.positionMm, next.positionMm)
  if ('polygonMm' in previous && 'polygonMm' in next) return !sameJsonValue(previous.polygonMm, next.polygonMm)
  if ('startMm' in previous && 'startMm' in next) return !sameJsonValue(previous.startMm, next.startMm)
    || !sameJsonValue(previous.endMm, next.endMm)
  if ('centerlineMm' in previous && 'centerlineMm' in next) return previous.kind !== next.kind ||
    previous.fromElevationMm !== next.fromElevationMm || previous.toElevationMm !== next.toElevationMm ||
    !sameJsonValue(previous.centerlineMm, next.centerlineMm)
  return false
}

function* documentEntities(doc: WorldDocumentV2): Generator<SupportEntity> {
  yield* doc.rooms
  for (const wall of doc.walls) if (!wall.roomIds.length) yield wall
  yield* doc.paths
  yield* doc.props
  yield* doc.lights
}

function restingBase(item: PointEntity, plane: SpatialSurfaceHitV2) {
  return plane.pointMm.elevationMm - (plane.kind === 'water' && 'sizeMm' in item ? item.waterDraftMm ?? 0 : 0)
}

function restOn(
  item: PointEntity, plane: SpatialSurfaceHitV2, lightOffset: number, index: ReturnType<typeof supportIndex>,
): PointEntity {
  if (plane.kind === 'wall' || plane.normal.z <= 0) return item
  const level = plane.pointMm.elevationMm
  const entity = { ...item, supportElevationMm: level, elevationMm: restingBase(item, plane) + lightOffset }
  delete entity.airborne
  delete entity.fixtureOffsetMm
  if (entity.roomId) {
    const room = index.entities.get(entity.roomId)
    if (!room || !('polygonMm' in room) || level < room.elevationMm - 2) delete entity.roomId
  }
  return entity
}

export function createSupportEditPolicy(getAudience?: () => Audience | undefined, pickedGround?: () => boolean): SupportEditPolicy {
  const projections = new WeakMap<WorldDocumentV2, ReturnType<typeof filterSceneForAudience>>()
  return (before, next, request) => {
    if (getAudience && getAudience() !== 'gm') return request ? { error: '请切回主持人视图再调整对象支撑。' } : next
    const physicalEnvironmentChanged = before.environment.globalWaterLevelMm !== next.environment.globalWaterLevelMm ||
      !sameJsonValue(before.environment.landscape, next.environment.landscape)
    const changedGeometry = physicalEnvironmentChanged || geometryKeys.some(key => !sameJsonValue(before[key], next[key]))
    if (!request && !changedGeometry && sameJsonValue(before.props, next.props) && sameJsonValue(before.lights, next.lights)) return next
    const sceneOf = (doc: WorldDocumentV2) => {
      const cached = projections.get(doc)
      if (cached) return cached
      const scene = filterSceneForAudience(doc, 'gm')
      projections.set(doc, scene)
      return scene
    }
    const initial = next
    const placed = new Map<Id, PointEntity>()
    const prior = new Map([...documentEntities(before)].map(item => [item.id, item]))
    const changed = [...documentEntities(initial)].filter(item => changeOfPlacement(prior.get(item.id), item, before))
    const nextProps = new Map(initial.props.map(prop => [prop.id, prop]))
    const lostPropSupport = before.props !== initial.props && before.props.some(prop => {
      const replacement = nextProps.get(prop.id)
      return !replacement || changeOfPlacement(prop, replacement, before) || prop.scale !== replacement.scale ||
        !sameJsonValue(prop.sizeMm, replacement.sizeMm) || prop.rotationDeg !== replacement.rotationDeg ||
        prop.visibility !== replacement.visibility || prop.layerId !== replacement.layerId
    })

    if (request) {
      const item = pointEntity(initial, request.kind, request.id)
      const previous = pointEntity(before, request.kind, request.id)
      if (!item || !previous) return { error: NO_SUPPORT_PLANE }
      const index = supportIndex(sceneOf(before))
      const pose = (index.entities.get(previous.id) ?? previous) as PointEntity
      if (request.action === 'enable-airborne') {
        const floating = { ...item, positionMm: pose.positionMm, elevationMm: index.baseAt(pose) }
        delete floating.supportElevationMm
        delete floating.fixtureOffsetMm
        placed.set(item.id, floating)
      } else {
        const plane = index.placement(pose, true)
        if (!plane) return { error: NO_SUPPORT_PLANE }
        const offset = 'sizeMm' in pose ? 0 : Math.max(0, pose.elevationMm - (pose.supportElevationMm ?? pose.elevationMm))
        placed.set(item.id, restOn(item, plane, offset, index))
      }
    }

    if (!changed.length && !changedGeometry && !lostPropSupport) return replacePoints(initial, placed)
    const index = stagedSupportIndex(sceneOf(initial), placed)
    for (const item of changed.sort((a, b) => a.elevationMm - b.elevationMm)) {
      if (item.id === request?.id || isLayerHidden(initial.layers, item.layerId)) continue
      const previous = prior.get(item.id)
      if (!('positionMm' in item)) {
        // Interior stairs already validate their two actual room landings in
        // the core schema. Detached stairs use the same external checks as bridges.
        if ('centerlineMm' in item && item.stairConnection) continue
        if (!index.status(index.projected(item)).supported) return { error: NO_SUPPORT_PLANE }
        continue
      }
      if (item.airborne) continue
      const projected = (index.entities.get(item.id) ?? item) as PointEntity
      const plane = index.placement(projected, false, !previous && pickedGround?.())
      if (!plane) return { error: NO_SUPPORT_PLANE }
      if (plane.kind === 'wall' || plane.normal.z <= 0) continue
      // A light's source can sit above its base. Preserve the authored fixture height.
      const datum = initial.floors.find(floor => floor.id === item.floorId)?.elevationMm ?? 0
      const room = initial.rooms.find(r => r.id === item.roomId)
      const previousSupport = previous && 'positionMm' in previous ? previous.supportElevationMm : undefined
      const offset = 'sizeMm' in item ? 0 : Math.max(0, item.elevationMm -
        (item.supportElevationMm ?? previousSupport ?? room?.elevationMm ?? datum))
      const groundedAt = restingBase(item, plane)
      // Don't accept a manual height change only to silently snap it back.
      if ('sizeMm' in item && previous && 'sizeMm' in previous && !previous.airborne &&
          previous.elevationMm !== item.elevationMm && previous.floorId === item.floorId &&
          sameJsonValue(previous.positionMm, item.positionMm) && previous.supportElevationMm === item.supportElevationMm &&
          Math.abs(index.baseAt(projected) - groundedAt) > 2) {
        return { error: '该高度没有支撑平面。若要将物件抬离表面，请先勾选「允许悬空」。' }
      }
      if (item.supportElevationMm === undefined && (room?.elevationMm === groundedAt || plane.kind === 'ground' && plane.floorId === item.floorId)
          && ('sizeMm' in item ? index.baseAt(projected) === groundedAt : projected.elevationMm === groundedAt + offset)) continue
      const settled = restOn(item, plane, offset, index)
      if (!sameJsonValue(item, settled)) placed.set(item.id, settled)
    }

    if (!changedGeometry && !lostPropSupport) return replacePoints(initial, placed)
    const oldIndex = supportIndex(sceneOf(before))
    const moved = new Set(changed.map(item => item.id))
    if (request) moved.add(request.id)
    const carried = [...initial.props, ...initial.lights]
      .flatMap(item => {
        const previous = prior.get(item.id)
        if (!previous || !('positionMm' in previous) || item.airborne || moved.has(item.id) ||
            isLayerLocked(initial, item.layerId) || isLayerHidden(initial.layers, item.layerId)) return []
        const beforePose = (oldIndex.entities.get(item.id) ?? previous) as PointEntity
        return [{ item, beforePose, base: oldIndex.baseAt(beforePose) }]
      })
      .sort((a, b) => a.base - b.base)
    for (const { item, beforePose } of carried) {
      const previousSupport = oldIndex.status(beforePose).plane
      if (!previousSupport) continue
      if (previousSupport.kind === 'water' && 'sizeMm' in item) {
        const water = index.waterline(item)
        if (water && (water.pointMm.elevationMm !== previousSupport.pointMm.elevationMm ||
            water.entityId !== previousSupport.entityId)) {
          placed.set(item.id, restOn(item, water, 0, index))
          continue
        }
      }
      const after = index.status(index.projected(item))
      const formerHeight = restingBase(beforePose, previousSupport)
      if (after.plane && after.plane.pointMm.elevationMm >= formerHeight - 2) continue
      const probe = { ...item, elevationMm: formerHeight, supportElevationMm: formerHeight }
      const plane = index.placement(probe, true)
      if (!plane) continue
      const offset = 'sizeMm' in item ? 0 : Math.max(0, beforePose.elevationMm - formerHeight)
      const settled = restOn(item, plane, offset, index)
      if (!sameJsonValue(item, settled)) placed.set(item.id, settled)
    }
    return replacePoints(initial, placed)
  }
}
