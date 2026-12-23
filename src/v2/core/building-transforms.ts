import { filterWorldForAudience, pointInPolygonMm } from './audience.js'
import {
  buildCirclePolygonMm,
  DEFAULT_ROUND_TOWER_SEGMENTS,
  MAX_BUILDING_ATTACHMENT_OVERRIDES,
  MAX_ROUND_TOWER_RADIUS_MM,
  MAX_ROUND_TOWER_SEGMENTS,
  MIN_ROUND_TOWER_RADIUS_MM,
  MIN_ROUND_TOWER_SEGMENTS,
  readBuildingRoomOverrides,
  resolveBuildingProfile,
  type BuildingAttachmentOverrideV2,
  type BuildingAttachmentsV2,
  type BuildingFaceOverrideV2,
  type BuildingProfileV2,
  type BuildingRoomOverridesV2,
  type BuildingStoreys,
  type RoofStyle,
} from './building-attributes.js'
import { isSimplePolygonMm, polygonAreaMm2, roundPointMm, translatePointMm } from './drawing.js'
import { getTokenFootprintMm } from './map-token.js'
import { getTacticalGrid } from './tactical-grid.js'
import {
  addRoomWithSharedWalls,
  DEFAULT_WALL_HEIGHT_MM,
  DEFAULT_WALL_STYLE,
  DEFAULT_WALL_THICKNESS_MM,
  distancePointToSegmentMm,
  resizeWallWithOpenings,
  transformRoomsWithSharedWalls,
} from './topology.js'
import type {
  BuildingV2,
  Id,
  MaterialCategory,
  PointMm,
  PropV2,
  RoomV2,
  RoofSpecV2,
  Visibility,
  WallStyleKind,
  WallV2,
  WorldDocumentV2,
} from './world.js'

const MIN_STRETCHED_ROOM_AREA_MM2 = 400_000
const DEFAULT_WALL_HUG_THRESHOLD_MM = 600
const SMART_SNAP_RADIUS_MM = 15_000
const DEFAULT_SNAP_STEP_DEG = 15
const DEFAULT_SNAP_THRESHOLD_DEG = 6

function roundIntMm(value: number): number {
  const rounded = Math.round(value) + 0
  if (!Number.isSafeInteger(rounded)) {
    throw new RangeError('Millimetre coordinate exceeds safe integer range')
  }
  return rounded
}

function normDeg(deg: number): number {
  const mod = ((deg % 360) + 360) % 360
  return Math.round(mod * 1000) % 360000 / 1000 + 0
}

function shortestAngleDiffDeg(a: number, b: number): number {
  let diff = ((a - b) % 180 + 180) % 180
  if (diff > 90) diff -= 180
  return diff
}

function signedAreaMm2(ring: readonly PointMm[]): number {
  let sum = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

function polygonBBox(points: readonly PointMm[]) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 }
}

function dominantEdgeAngleDeg(points: readonly PointMm[]): number | null {
  let bestLen = 0
  let bestAngle: number | null = null
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    if (len > bestLen) {
      bestLen = len
      bestAngle = (((Math.atan2(dy, dx) * 180) / Math.PI) % 180 + 180) % 180
    }
  }
  return bestAngle
}

function validateTowerParams(centerMm: PointMm, radiusMm: number, segments?: number): {
  centerMm: PointMm
  radiusMm: number
  segments: number
} | null {
  if (!Number.isFinite(centerMm?.x) || !Number.isFinite(centerMm?.y)) return null
  if (!Number.isFinite(radiusMm)) return null
  const roundedRadius = Math.round(radiusMm) + 0
  if (roundedRadius < MIN_ROUND_TOWER_RADIUS_MM || roundedRadius > MAX_ROUND_TOWER_RADIUS_MM) return null
  const rawSegs = segments ?? DEFAULT_ROUND_TOWER_SEGMENTS
  if (!Number.isFinite(rawSegs)) return null
  const roundedSegs = Math.round(rawSegs) + 0
  if (roundedSegs < MIN_ROUND_TOWER_SEGMENTS || roundedSegs > MAX_ROUND_TOWER_SEGMENTS) return null
  return {
    centerMm: roundPointMm(centerMm),
    radiusMm: roundedRadius,
    segments: roundedSegs,
  }
}

export interface AddRoundTowerInput {
  floorId: Id
  spaceId?: Id | null
  supportElevationMm?: number
  centerMm: PointMm
  radiusMm: number
  segments?: number
  name?: string
  layerId?: Id
  packId?: string
  wallStyle?: WallStyleKind
  wallHeightMm?: number
  wallThicknessMm?: number
  floorMaterial?: MaterialCategory
  elevationMm?: number
  storeys?: BuildingStoreys
  roofStyle?: RoofStyle
  visibility?: Visibility
}

export function applyAddRoundTower(
  doc: WorldDocumentV2,
  input: AddRoundTowerInput,
  reservedIds?: ReadonlySet<Id>,
): { doc: WorldDocumentV2; roomId: Id; buildingId: Id } | null {
  const tower = validateTowerParams(input.centerMm, input.radiusMm, input.segments)
  if (!tower) return null
  if (!doc.floors.some(floor => floor.id === input.floorId)) return null

  const polygonMm = buildCirclePolygonMm(tower.centerMm, tower.radiusMm, tower.segments)
  const created = addRoomWithSharedWalls(
    doc,
    {
      floorId: input.floorId,
      spaceId: input.spaceId,
      supportElevationMm: input.supportElevationMm,
      polygonMm,
      layerId: input.layerId,
      packId: input.packId,
      name: input.name ?? '圆塔',
      purpose: 'tower',
      wallStyle: input.wallStyle ?? DEFAULT_WALL_STYLE,
      wallHeightMm: input.wallHeightMm ?? DEFAULT_WALL_HEIGHT_MM,
      wallThicknessMm: input.wallThicknessMm ?? DEFAULT_WALL_THICKNESS_MM,
      floorMaterial: input.floorMaterial,
      elevationMm: input.elevationMm,
      visibility: input.visibility ?? 'public',
    },
    reservedIds,
  )

  const rooms = created.doc.rooms.map(room =>
    room.id === created.roomId
      ? {
          ...room,
          footprintKind: 'circle' as const,
          tower,
        }
      : room,
  )

  const buildings = created.doc.buildings.map(building => {
    if (building.id !== created.buildingId) return building
    const isStandaloneTower = building.roomIds.length === 1
    const nextRoofStyle: RoofStyle | undefined =
      input.roofStyle ?? (isStandaloneTower ? 'spire' : undefined)
    const nextStoreys: BuildingStoreys | undefined =
      input.storeys ?? (isStandaloneTower ? 2 : building.profile?.storeys)
    const nextProfile: BuildingProfileV2 = {
      ...building.profile,
      ...(nextStoreys !== undefined && { storeys: nextStoreys }),
      attachments: {
        ...building.profile?.attachments,
        towerPennant: building.profile?.attachments?.towerPennant ?? true,
      },
    }
    return {
      ...building,
      roof: nextRoofStyle ? { ...building.roof, style: nextRoofStyle } : building.roof,
      profile: nextProfile,
    }
  })

  return {
    doc: { ...created.doc, rooms, buildings },
    roomId: created.roomId,
    buildingId: created.buildingId,
  }
}

export interface ResizeRoundTowerPatch {
  centerMm?: PointMm
  radiusMm?: number
  segments?: number
}

function towerPhaseDeg(room: RoomV2): number {
  if (room.tower?.phaseDeg !== undefined) return room.tower.phaseDeg
  if (!room.tower) return 0
  const { x, y } = room.tower.centerMm
  return normDeg(Math.atan2(room.polygonMm[0].y - y, room.polygonMm[0].x - x) * 180 / Math.PI)
}

function closestPolygonEdge(point: PointMm, ring: readonly PointMm[]) {
  let best = { index: 0, ratio: 0, distance: Infinity }
  for (const [index, start] of ring.entries()) {
    const end = ring[(index + 1) % ring.length]
    const { distMm, offsetMm } = distancePointToSegmentMm(point, start, end)
    if (distMm < best.distance) best = { index, ratio: offsetMm / Math.hypot(end.x - start.x, end.y - start.y), distance: distMm }
  }
  return best
}

function interpolateEdge(ring: readonly PointMm[], index: number, ratio: number): PointMm {
  const a = ring[index], b = ring[(index + 1) % ring.length]
  return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio }
}

export function applyResizeRoundTower(
  doc: WorldDocumentV2, roomId: Id, patch: ResizeRoundTowerPatch, reservedIds?: ReadonlySet<Id>,
): WorldDocumentV2 | null {
  const room = doc.rooms.find(item => item.id === roomId)
  if (!room || room.footprintKind !== 'circle' || !room.tower) return null
  const before = room.tower
  const tower = validateTowerParams(patch.centerMm ?? before.centerMm, patch.radiusMm ?? before.radiusMm,
    patch.segments ?? before.segments)
  if (!tower) return null
  const offset = { x: tower.centerMm.x - before.centerMm.x, y: tower.centerMm.y - before.centerMm.y }
  const rebuild = tower.radiusMm !== before.radiusMm || tower.segments !== (before.segments ?? DEFAULT_ROUND_TOWER_SEGMENTS)
  if (!rebuild) return offset.x || offset.y ? applyTranslateLinkedRooms(doc, roomId, offset, reservedIds) : doc

  const rooms = relatedStoreyRooms(doc, [roomId])
  if (!rooms || rooms.some(item => item.footprintKind !== 'circle' || !item.tower)) return null
  const replacements = new Map<Id, RoomV2>()
  const radialTransforms = new Map<Id, (point: PointMm) => PointMm>()
  for (const item of rooms) {
    const old = item.tower!
    const centerMm = translatePointMm(old.centerMm, offset)
    const phaseDeg = towerPhaseDeg(item)
    const radial = (point: PointMm) => roundPointMm({ x: centerMm.x + (point.x - old.centerMm.x) * tower.radiusMm / old.radiusMm,
      y: centerMm.y + (point.y - old.centerMm.y) * tower.radiusMm / old.radiusMm })
    const polygonMm = buildCirclePolygonMm(centerMm, tower.radiusMm, tower.segments, phaseDeg)
    replacements.set(item.id, { ...item, polygonMm, tower: { ...tower, centerMm, ...(phaseDeg && { phaseDeg }) },
      ...(item.frontage && { frontage: { ...item.frontage, roof: transformRoomRoof(item.frontage.roof, radial) } }) })
    radialTransforms.set(item.id, radial)
  }
  const movedEntities = transformRoomEntities(doc, rooms, point => translatePointMm(point, offset))
  for (const [index, prop] of doc.props.entries()) {
    const owner = transformOwner(doc, rooms, prop.floorId, prop.positionMm, prop.roomId)
    if (owner && !pointInPolygonMm(movedEntities.props[index].positionMm, replacements.get(owner.id)!.polygonMm)) return null
  }
  for (const [index, path] of doc.paths.entries()) {
    if (path.kind !== 'stairs' && path.kind !== 'ramp') continue
    const owner = interiorRoom(rooms, path.floorId, path.centerlineMm[0], path.stairConnection?.fromRoomId)
    if (owner && path.centerlineMm.every(point => pointInPolygonMm(point, owner.polygonMm))
      && movedEntities.paths[index].centerlineMm.some(point => !pointInPolygonMm(point, replacements.get(owner.id)!.polygonMm))) return null
  }

  const next = transformRoomsWithSharedWalls(doc, replacements, (wall, owner) => {
    const radial = radialTransforms.get(owner.id)!
    const ring = replacements.get(owner.id)!.polygonMm
    const oldRing = owner.polygonMm
    const center = { x: (wall.startMm.x + wall.endMm.x) / 2, y: (wall.startMm.y + wall.endMm.y) / 2 }
    const oldEdge = closestPolygonEdge(center, oldRing).index
    const newEdge = oldRing.length === ring.length ? oldEdge
      : closestPolygonEdge(radial(interpolateEdge(oldRing, oldEdge, 0.5)), ring).index
    const a = oldRing[oldEdge], b = oldRing[(oldEdge + 1) % oldRing.length]
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const point = (p: PointMm) => roundPointMm(interpolateEdge(ring, newEdge, distancePointToSegmentMm(p, a, b).offsetMm / length))
    return resizeWallWithOpenings(wall, point(wall.startMm), point(wall.endMm), 1)
  }, reservedIds)
  if (!next) return null

  const buildings = next.buildings.map(building => {
    let changed = building
    for (const id of building.roomIds) {
      const original = rooms.find(item => item.id === id)
      if (!original) continue
      const oldBuilding = doc.buildings.find(item => item.id === original.buildingId)
      const radial = radialTransforms.get(id)!
      const oldRing = original.polygonMm, ring = replacements.get(id)!.polygonMm
      const overrides = readBuildingRoomOverrides(oldBuilding, id)
      if (overrides) {
        const edge = (index: number) => index >= oldRing.length || oldRing.length === ring.length ? index
          : closestPolygonEdge(radial(interpolateEdge(oldRing, index, 0.5)), ring).index
        const movedOverrides = mapRoomOverrides(overrides, radial, edge)
        if (oldRing.length !== ring.length && movedOverrides.attachmentOverrides) {
          movedOverrides.attachmentOverrides = movedOverrides.attachmentOverrides.map((item, i) => {
            const old = overrides.attachmentOverrides![i]
            if (old.edgeIndex === undefined || old.alongRatio === undefined || old.edgeIndex >= oldRing.length) return item
            const mapped = closestPolygonEdge(radial(interpolateEdge(oldRing, old.edgeIndex, old.alongRatio)), ring)
            return { ...item, edgeIndex: mapped.index, alongRatio: mapped.ratio }
          })
        }
        changed = updateBuildingOverrides(changed, id, movedOverrides)
      }
      if (building.roomIds.length === 1 && oldBuilding) changed = { ...changed, roof: transformRoomRoof(oldBuilding.roof, radial) }
    }
    return changed
  })
  const lights = movedEntities.lights.map(light => {
    if (!light.roomId || !replacements.has(light.roomId) || pointInPolygonMm(light.positionMm, replacements.get(light.roomId)!.polygonMm)) return light
    return { ...light, roomId: undefined, visibility: rooms.find(item => item.id === light.roomId)?.visibility === 'gm' ? 'gm' as const : light.visibility }
  })
  return preserveTransformedPrivacy(doc, { ...next, ...movedEntities, buildings, lights })
}

export interface SmartRotationSnapOptions {
  stepDeg?: number
  thresholdDeg?: number
  bypassSnap?: boolean
}

export interface SmartRotationSnapResult {
  deltaDeg: number
  snapped: boolean
  reason?: 'angle-step' | 'building-align' | 'building-perpendicular' | 'road-align'
}

export function computeSmartRotationSnapDeg(
  doc: WorldDocumentV2,
  roomIds: readonly Id[],
  rawDeltaDeg: number,
  options?: SmartRotationSnapOptions,
): SmartRotationSnapResult {
  if (options?.bypassSnap || !Number.isFinite(rawDeltaDeg)) {
    return { deltaDeg: rawDeltaDeg, snapped: false }
  }
  const stepDeg = options?.stepDeg && options.stepDeg > 0 ? options.stepDeg : DEFAULT_SNAP_STEP_DEG
  const thresholdDeg =
    options?.thresholdDeg !== undefined && options.thresholdDeg >= 0
      ? options.thresholdDeg
      : DEFAULT_SNAP_THRESHOLD_DEG

  const targetSet = new Set(roomIds)
  const targetRooms = doc.rooms.filter(r => targetSet.has(r.id))
  if (targetRooms.length > 0) {
    const floorId = targetRooms[0].floorId
    const allPoints = targetRooms.flatMap(r => r.polygonMm)
    const bbox = polygonBBox(allPoints)
    const targetCentroid: PointMm = { x: bbox.cx, y: bbox.cy }

    // Find the longest edge across target rooms as the dominant orientation.
    let baseAngle: number | null = null
    let bestLen = 0
    for (const room of targetRooms) {
      for (let i = 0; i < room.polygonMm.length; i++) {
        const a = room.polygonMm[i]
        const b = room.polygonMm[(i + 1) % room.polygonMm.length]
        const len = Math.hypot(b.x - a.x, b.y - a.y)
        if (len > bestLen) {
          bestLen = len
          baseAngle = (((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI) % 180 + 180) % 180
        }
      }
    }

    if (baseAngle !== null) {
      const candidateAngle = ((baseAngle + rawDeltaDeg) % 180 + 180) % 180

      // 1. Nearby floor rooms: align parallel or perpendicular.
      let bestBuildingSnap: { deltaDeg: number; absDiff: number; reason: 'building-align' | 'building-perpendicular' } | null = null
      for (const other of doc.rooms) {
        if (other.floorId !== floorId || targetSet.has(other.id)) continue
        const otherBox = polygonBBox(other.polygonMm)
        const dist = Math.hypot(otherBox.cx - targetCentroid.x, otherBox.cy - targetCentroid.y)
        if (dist > SMART_SNAP_RADIUS_MM) continue
        const otherAngle = dominantEdgeAngleDeg(other.polygonMm)
        if (otherAngle === null) continue

        const parDiff = shortestAngleDiffDeg(otherAngle, candidateAngle)
        if (Math.abs(parDiff) <= thresholdDeg) {
          if (!bestBuildingSnap || Math.abs(parDiff) < bestBuildingSnap.absDiff) {
            bestBuildingSnap = {
              deltaDeg: rawDeltaDeg + parDiff,
              absDiff: Math.abs(parDiff),
              reason: 'building-align',
            }
          }
        }

        const perpTarget = (otherAngle + 90) % 180
        const perpDiff = shortestAngleDiffDeg(perpTarget, candidateAngle)
        if (Math.abs(perpDiff) <= thresholdDeg) {
          if (!bestBuildingSnap || Math.abs(perpDiff) < bestBuildingSnap.absDiff) {
            bestBuildingSnap = {
              deltaDeg: rawDeltaDeg + perpDiff,
              absDiff: Math.abs(perpDiff),
              reason: 'building-perpendicular',
            }
          }
        }
      }
      if (bestBuildingSnap) {
        return {
          deltaDeg: Math.round(bestBuildingSnap.deltaDeg * 1000) / 1000 + 0,
          snapped: true,
          reason: bestBuildingSnap.reason,
        }
      }

      // 2. Nearby road segments: align parallel.
      let bestRoadSnap: { deltaDeg: number; absDiff: number } | null = null
      for (const path of doc.paths) {
        if (path.floorId !== floorId || path.kind !== 'road' || path.centerlineMm.length < 2) continue
        for (let i = 0; i < path.centerlineMm.length - 1; i++) {
          const a = path.centerlineMm[i]
          const b = path.centerlineMm[i + 1]
          const dx = b.x - a.x
          const dy = b.y - a.y
          if (dx === 0 && dy === 0) continue
          const { distMm } = distancePointToSegmentMm(targetCentroid, a, b)
          if (distMm > SMART_SNAP_RADIUS_MM) continue
          const roadAngle = (((Math.atan2(dy, dx) * 180) / Math.PI) % 180 + 180) % 180
          const diff = shortestAngleDiffDeg(roadAngle, candidateAngle)
          if (Math.abs(diff) <= thresholdDeg) {
            if (!bestRoadSnap || Math.abs(diff) < bestRoadSnap.absDiff) {
              bestRoadSnap = { deltaDeg: rawDeltaDeg + diff, absDiff: Math.abs(diff) }
            }
          }
        }
      }
      if (bestRoadSnap) {
        return {
          deltaDeg: Math.round(bestRoadSnap.deltaDeg * 1000) / 1000 + 0,
          snapped: true,
          reason: 'road-align',
        }
      }
    }
  }

  // 3. Fallback: angle step snapping.
  const stepped = Math.round(rawDeltaDeg / stepDeg) * stepDeg
  if (Math.abs(stepped - rawDeltaDeg) <= thresholdDeg) {
    return {
      deltaDeg: stepped + 0,
      snapped: true,
      reason: 'angle-step',
    }
  }
  return { deltaDeg: rawDeltaDeg, snapped: false }
}

function flipRingEdgeIndex(edgeIndex: number, vertexCount: number): number {
  return (vertexCount - 2 - edgeIndex + vertexCount) % vertexCount
}

function relatedStoreyRooms(doc: WorldDocumentV2, roomIds: readonly Id[]): RoomV2[] | undefined {
  const unique = new Set(roomIds)
  const selected = doc.rooms.filter(room => unique.has(room.id))
  if (!selected.length || selected.length !== unique.size || selected.some(room => room.floorId !== selected[0].floorId)) return
  const baseIds = new Set(selected.map(room => room.storeySection?.sourceRoomId ?? room.id))
  return doc.rooms.filter(room => baseIds.has(room.storeySection?.sourceRoomId ?? room.id))
}

function interiorRoom(rooms: readonly RoomV2[], floorId: Id, point: PointMm, roomId?: Id) {
  return roomId ? rooms.find(room => room.floorId === floorId && room.id === roomId)
    : rooms.find(room => room.floorId === floorId && pointInPolygonMm(point, room.polygonMm))
}

function transformOwner(doc: WorldDocumentV2, rooms: readonly RoomV2[], floorId: Id, point: PointMm, roomId?: Id) {
  const privateOwner = roomId === undefined ? doc.rooms.find(room => room.floorId === floorId && room.visibility === 'gm'
    && pointInPolygonMm(point, room.polygonMm)) : undefined
  return interiorRoom(rooms, floorId, point, roomId ?? privateOwner?.id)
}

function transformRoomRoof(roof: RoofSpecV2, point: (value: PointMm) => PointMm, factor = 1): RoofSpecV2 {
  if (!roof.chimneyPositionMm && factor === 1) return roof
  return { ...roof, ...(roof.chimneyPositionMm && { chimneyPositionMm: point(roof.chimneyPositionMm) }),
    overhangMm: roundIntMm(roof.overhangMm * factor) }
}

function updateBuildingOverrides(
  building: BuildingV2, roomId: Id, overrides: BuildingRoomOverridesV2 | undefined,
): BuildingV2 {
  const profile = { ...building.profile }
  const roomOverrides = { ...profile.roomOverrides }
  if (roomId === building.roomIds[0]) {
    delete profile.faceOverrides
    delete profile.attachmentOverrides
    delete roomOverrides[roomId]
    if (overrides) {
      if (overrides.faceOverrides) profile.faceOverrides = overrides.faceOverrides
      if (overrides.attachmentOverrides) profile.attachmentOverrides = overrides.attachmentOverrides
      const scoped = { ...overrides }
      delete scoped.faceOverrides
      delete scoped.attachmentOverrides
      if (Object.keys(scoped).length) roomOverrides[roomId] = scoped
    }
  } else if (overrides) roomOverrides[roomId] = overrides
  else delete roomOverrides[roomId]
  if (Object.keys(roomOverrides).length) profile.roomOverrides = roomOverrides
  else delete profile.roomOverrides
  return { ...building, profile }
}

function mapRoomOverrides(
  overrides: BuildingRoomOverridesV2, point: (value: PointMm) => PointMm,
  edge?: (index: number) => number, reverse = false, factor = 1,
): BuildingRoomOverridesV2 {
  const moved = { ...overrides }
  if (overrides.faceOverrides && edge) {
    moved.faceOverrides = Object.fromEntries(Object.entries(overrides.faceOverrides).map(([i, value]) => [String(edge(Number(i))), value]))
  }
  if (overrides.attachmentOverrides) moved.attachmentOverrides = overrides.attachmentOverrides.map(override => ({
    ...override,
    ...(override.positionMm && { positionMm: point(override.positionMm) }),
    ...(edge && override.edgeIndex !== undefined && { edgeIndex: edge(override.edgeIndex) }),
    ...(reverse && override.edgeIndex !== undefined && override.alongRatio !== undefined && { alongRatio: 1 - override.alongRatio }),
    ...(factor !== 1 && override.offsetMm !== undefined && { offsetMm: roundIntMm(override.offsetMm * factor) }),
  }))
  return moved
}

interface SelectedPlanEntities {
  floorId: Id
  propIds: ReadonlySet<Id>
  lightIds: ReadonlySet<Id>
  noteIds: ReadonlySet<Id>
}

interface PlanMovement {
  angle?: (value: number) => number
  axis?: 'x' | 'y'
  factor?: number
  selected?: SelectedPlanEntities
}

/** A moved entity retains its previous privacy when it crosses a room or mask boundary. */
export function preserveTransformedPrivacy(before: WorldDocumentV2, after: WorldDocumentV2): WorldDocumentV2 {
  if (!before.privacyMasks.length && !before.rooms.some(room => room.visibility !== 'public')) return after
  const collections = ['props', 'lights', 'notes', 'paths'] as const
  type PrivateCandidate = { id: Id; floorId: Id; visibility: Visibility } & ({ positionMm: PointMm } | { centerlineMm: PointMm[] })
  const pointChanged = (a: PointMm, b: PointMm) => a.x !== b.x || a.y !== b.y
  const moved = (a: PrivateCandidate, b: PrivateCandidate) => 'positionMm' in a && 'positionMm' in b
    ? pointChanged(a.positionMm, b.positionMm)
    : 'centerlineMm' in a && 'centerlineMm' in b && (a.centerlineMm.length !== b.centerlineMm.length
      || a.centerlineMm.some((p, index) => pointChanged(p, b.centerlineMm[index])))
  const candidates = { props: new Set<Id>(), lights: new Set<Id>(), notes: new Set<Id>(), paths: new Set<Id>() }
  const floorIds = new Set<Id>()
  for (const key of collections) {
    if (before[key] === after[key]) continue
    const original = new Map<Id, PrivateCandidate>(before[key].map(item => [item.id, item]))
    for (const item of after[key]) {
      const prior = original.get(item.id)
      if (!prior || item.visibility !== 'public' || !moved(prior, item)) continue
      candidates[key].add(item.id)
      floorIds.add(item.floorId)
    }
  }
  if (!floorIds.size) return after

  const visible = (doc: WorldDocumentV2) => {
    // The room and mask geometry must remain intact, including all floors referenced by a stair.
    // Restrict the audience pass to moving entities and skip unrelated media and derivation.
    const projection = { ...doc, buildings: [], walls: [], terrainAreas: [], assets: {}, extensions: undefined, relations: undefined,
      props: doc.props.filter(item => candidates.props.has(item.id)), lights: doc.lights.filter(item => candidates.lights.has(item.id)),
      notes: doc.notes.filter(item => candidates.notes.has(item.id)), paths: doc.paths.filter(item => candidates.paths.has(item.id)),
    }
    const ids = { props: new Set<Id>(), lights: new Set<Id>(), notes: new Set<Id>(), paths: new Set<Id>() }
    for (const floorId of floorIds) {
      if (!doc.floors.some(floor => floor.id === floorId)) continue
      const player = filterWorldForAudience(projection, 'player', floorId)
      for (const key of collections) for (const item of player[key]) ids[key].add(item.id)
    }
    return ids
  }
  const previous = visible(before), next = visible(after)
  function retainVisibility<T extends PrivateCandidate>(key: (typeof collections)[number], revised: T[]): T[] {
    if (!next[key].size) return revised
    const concealed = new Set([...next[key]].filter(id => !previous[key].has(id)))
    return concealed.size ? revised.map(item => concealed.has(item.id) ? { ...item, visibility: 'gm' as const } : item) : revised
  }
  return { ...after, props: retainVisibility('props', after.props), lights: retainVisibility('lights', after.lights),
    notes: retainVisibility('notes', after.notes), paths: retainVisibility('paths', after.paths) }
}

function transformRoomEntities(
  doc: WorldDocumentV2, originalRooms: readonly RoomV2[], point: (value: PointMm) => PointMm,
  { angle, axis, factor = 1, selected }: PlanMovement = {},
): Pick<WorldDocumentV2, 'props' | 'lights' | 'notes' | 'paths' | 'privacyMasks'> {
  const rooms = new Set(originalRooms.map(room => room.id))
  const position = <T extends { id: Id; floorId: Id; positionMm: PointMm; roomId?: Id; visibility: Visibility }>(item: T, ids?: ReadonlySet<Id>): T => {
    if (!(item.floorId === selected?.floorId && ids?.has(item.id)) && !transformOwner(doc, originalRooms, item.floorId, item.positionMm, item.roomId)) return item
    return { ...item, positionMm: point(item.positionMm) }
  }
  return {
    props: doc.props.map(prop => {
      const moved = position(prop, selected?.propIds)
      if (moved === prop) return prop
      if (prop.mountSource) {
        const free = prop.mountSource
        const original = point({ x: prop.positionMm.x + free.offsetMm.x, y: prop.positionMm.y + free.offsetMm.y })
        moved.mountSource = { ...free, offsetMm: { x: original.x - moved.positionMm.x, y: original.y - moved.positionMm.y },
          ...(axis && { mirrored: !free.mirrored, rotationOffsetDeg: -free.rotationOffsetDeg }),
          ...(factor !== 1 && { scale: (free.scale ?? 1) * factor }) }
      }
      return { ...moved,
        ...(angle && { rotationDeg: angle(prop.rotationDeg) }),
        ...(axis && { mirrored: prop.mirrored ? undefined : true }),
        ...(factor !== 1 && { scale: (prop.scale ?? 1) * factor,
          ...(prop.glow && { glow: { ...prop.glow, radiusMm: Math.max(0, roundIntMm(prop.glow.radiusMm * factor)) } }) }),
      }
    }),
    lights: doc.lights.map(light => {
      const moved = position(light, selected?.lightIds)
      if (factor === 1 || moved === light) return moved
      return { ...moved, radiusMm: Math.max(0, roundIntMm(light.radiusMm * factor)) }
    }),
    notes: doc.notes.map(item => position(item, selected?.noteIds)),
    paths: doc.paths.map(path => {
      if (path.kind !== 'stairs' && path.kind !== 'ramp') return path
      const follows = path.stairConnection
        ? rooms.has(path.stairConnection.fromRoomId) && rooms.has(path.stairConnection.toRoomId)
        : path.centerlineMm.every(p => interiorRoom(originalRooms, path.floorId, p))
      return follows ? { ...path, centerlineMm: path.centerlineMm.map(point), widthMm: Math.max(1, roundIntMm(path.widthMm * factor)) } : path
    }),
    privacyMasks: doc.privacyMasks.map(mask => {
      if (!mask.polygonMm.every(p => interiorRoom(originalRooms, mask.floorId, p))) return mask
      const polygonMm = mask.polygonMm.map(point)
      return { ...mask, polygonMm: axis ? polygonMm.reverse() : polygonMm }
    }),
  }
}

function applyRoomPlanTransform(
  doc: WorldDocumentV2, rooms: readonly RoomV2[], point: (value: PointMm) => PointMm,
  movement: PlanMovement, reservedIds?: ReadonlySet<Id>,
): WorldDocumentV2 | null {
  const { angle, axis, factor = 1 } = movement
  const replacements = new Map<Id, RoomV2>()
  for (const room of rooms) {
    const points = room.polygonMm.map(point)
    let polygonMm = axis ? points.reverse() : points
    if (!isSimplePolygonMm(polygonMm)) return null
    let tower = room.tower
    if (tower) {
      const phase = towerPhaseDeg(room)
      const first = polygonMm[0]
      const centerMm = point(tower.centerMm)
      const firstAngle = Math.atan2(first.y - centerMm.y, first.x - centerMm.x) * 180 / Math.PI
      const radiusMm = roundIntMm(tower.radiusMm * factor)
      if (radiusMm < MIN_ROUND_TOWER_RADIUS_MM || radiusMm > MAX_ROUND_TOWER_RADIUS_MM) return null
      const phaseDeg = axis ? normDeg(firstAngle) : angle ? angle(phase) : phase
      tower = { ...tower, centerMm, radiusMm, ...(phaseDeg !== 0 ? { phaseDeg } : { phaseDeg: undefined }) }
      if (factor !== 1) polygonMm = buildCirclePolygonMm(centerMm, radiusMm, tower.segments, phaseDeg)
    }
    replacements.set(room.id, { ...room, polygonMm, ...(tower && { tower }),
      ...(room.frontage && { frontage: { ...room.frontage, roof: transformRoomRoof(room.frontage.roof, point, factor) } }) })
  }
  const next = replacements.size ? transformRoomsWithSharedWalls(doc, replacements, (wall, owner) => {
    let startMm = point(wall.startMm), endMm = point(wall.endMm)
    if (factor !== 1 && owner.tower) {
      const ring = replacements.get(owner.id)!.polygonMm
      const center = closestPolygonEdge({ x: (startMm.x + endMm.x) / 2, y: (startMm.y + endMm.y) / 2 }, ring)
      const a = ring[center.index], b = ring[(center.index + 1) % ring.length]
      startMm = distancePointToSegmentMm(startMm, a, b).projectedMm
      endMm = distancePointToSegmentMm(endMm, a, b).projectedMm
    }
    const transformed = resizeWallWithOpenings(factor === 1 ? wall : {
      ...wall, thicknessMm: Math.max(1, roundIntMm(wall.thicknessMm * factor)),
    }, startMm, endMm, 1, factor)
    if (!transformed || !axis) return transformed
    return { ...transformed, openings: transformed.openings.map(opening => opening.hingeSide
      ? { ...opening, hingeSide: opening.hingeSide === 'left' ? 'right' : 'left' } : opening) }
  }, reservedIds) : doc
  if (!next) return null

  const prior = new Map(doc.buildings.map(building => [building.id, building]))
  const oldRoom = new Map(rooms.map(room => [room.id, room]))
  const buildings = next.buildings.map(building => {
    let changed = building
    const movesWholeBuilding = building.roomIds.every(id => replacements.has(id))
    for (const id of building.roomIds) {
      const previous = oldRoom.get(id)
      if (!previous) continue
      const original = previous.buildingId !== undefined ? prior.get(previous.buildingId) : undefined
      const overrides = readBuildingRoomOverrides(original, id)
      const count = previous.polygonMm.length
      const planned = replacements.get(id)!.polygonMm
      const actual = next.rooms.find(room => room.id === id)!.polygonMm
      const mapEdge = (index: number) => {
        if (index >= count) return index
        const nextIndex = axis ? flipRingEdgeIndex(index, count) : index
        return actual.length === planned.length ? nextIndex : closestPolygonEdge(interpolateEdge(planned, nextIndex, 0.5), actual).index
      }
      const moved = overrides ? mapRoomOverrides(overrides, point, mapEdge, Boolean(axis), factor) : undefined
      if (moved?.attachmentOverrides && actual.length !== planned.length) {
        moved.attachmentOverrides = moved.attachmentOverrides.map((item, index) => {
          const old = overrides!.attachmentOverrides![index]
          if (old.edgeIndex === undefined || old.edgeIndex >= count || old.alongRatio === undefined) return item
          const placement = closestPolygonEdge(point(interpolateEdge(previous.polygonMm, old.edgeIndex, old.alongRatio)), actual)
          return { ...item, edgeIndex: placement.index, alongRatio: placement.ratio }
        })
      }
      if (axis && (!movesWholeBuilding || overrides?.mirroredX !== undefined || overrides?.mirroredY !== undefined || overrides?.saltboxSide !== undefined)) {
        const profile = resolveBuildingProfile(original, previous)
        changed = updateBuildingOverrides(changed, id, { ...moved,
          mirroredX: axis === 'x' ? !profile.mirroredX : profile.mirroredX,
          mirroredY: axis === 'y' ? !profile.mirroredY : profile.mirroredY,
          saltboxSide: profile.saltboxSide === -1 ? 1 : -1,
        })
      } else if (moved) changed = updateBuildingOverrides(changed, id, moved)
    }
    if (!building.roomIds.length || !movesWholeBuilding) return changed
    const originalRoom = oldRoom.get(building.roomIds[0])
    const original = originalRoom?.buildingId !== undefined ? prior.get(originalRoom.buildingId) : undefined
    const roof = originalRoom?.frontage?.roof ?? original?.roof ?? building.roof
    const profile = changed.profile ?? {}
    return { ...changed, roof: transformRoomRoof(roof, point, factor), profile: axis ? {
      ...profile,
      ...(axis === 'x' ? { mirroredX: !profile.mirroredX } : { mirroredY: !profile.mirroredY }),
      saltboxSide: profile.saltboxSide === -1 ? 1 as const : -1 as const,
    } : profile }
  })
  return preserveTransformedPrivacy(doc, { ...next, buildings, ...transformRoomEntities(doc, rooms, point, movement) })
}

export function applyFlipRooms(
  doc: WorldDocumentV2, roomIds: readonly Id[], axis: 'x' | 'y', reservedIds?: ReadonlySet<Id>,
): WorldDocumentV2 | null {
  if (axis !== 'x' && axis !== 'y') return null
  const rooms = relatedStoreyRooms(doc, roomIds)
  if (!rooms) return null
  const bbox = polygonBBox(rooms.flatMap(room => room.polygonMm))
  const point = (p: PointMm): PointMm => axis === 'x' ? { x: roundIntMm(bbox.minX + (bbox.maxX - p.x)), y: p.y }
    : { x: p.x, y: roundIntMm(bbox.minY + (bbox.maxY - p.y)) }
  const angle = (value: number) => normDeg(axis === 'x' ? 180 - value : -value)
  return applyRoomPlanTransform(doc, rooms, point, { angle, axis }, reservedIds)
}

export function applyRotateRooms(
  doc: WorldDocumentV2, roomIds: readonly Id[], deltaDeg: number, pivotMm?: PointMm, reservedIds?: ReadonlySet<Id>,
): WorldDocumentV2 | null {
  if (!Number.isFinite(deltaDeg)) return null
  const rooms = relatedStoreyRooms(doc, roomIds)
  if (!rooms) return null
  const delta = normDeg(deltaDeg)
  if (delta === 0) return doc
  const bbox = polygonBBox(rooms.flatMap(room => room.polygonMm))
  const pivot = pivotMm ? roundPointMm(pivotMm) : { x: bbox.cx, y: bbox.cy }
  const rad = delta * Math.PI / 180
  const cos = delta % 90 ? Math.cos(rad) : Math.round(Math.cos(rad))
  const sin = delta % 90 ? Math.sin(rad) : Math.round(Math.sin(rad))
  const point = (p: PointMm): PointMm => {
    const dx = p.x - pivot.x, dy = p.y - pivot.y
    return { x: roundIntMm(pivot.x + dx * cos - dy * sin), y: roundIntMm(pivot.y + dx * sin + dy * cos) }
  }
  return applyRoomPlanTransform(doc, rooms, point, { angle: value => normDeg(value + delta) }, reservedIds)
}

export function applyTranslateLinkedRooms(doc: WorldDocumentV2, roomId: Id, offset: PointMm, reservedIds?: ReadonlySet<Id>) {
  const rooms = relatedStoreyRooms(doc, [roomId])
  return rooms ? applyRoomPlanTransform(doc, rooms, point => translatePointMm(point, offset), {}, reservedIds) : null
}

export interface PlanSelection {
  roomIds?: readonly Id[]
  propIds?: readonly Id[]
  lightIds?: readonly Id[]
  noteIds?: readonly Id[]
}

export type PlanSelectionTransform = { pivotMm?: PointMm } & (
  | { kind: 'rotate'; deltaDeg: number }
  | { kind: 'flip'; axis: 'x' | 'y' }
  | { kind: 'scale'; factor: number }
)

/** Transform the selection around one horizontal pivot. Building elevations and storey heights stay fixed. */
export function applyTransformPlanSelection(
  doc: WorldDocumentV2, floorId: Id, selection: PlanSelection, transform: PlanSelectionTransform, reservedIds?: ReadonlySet<Id>,
): WorldDocumentV2 | null {
  const roomIds = new Set(selection.roomIds)
  const selected: SelectedPlanEntities = {
    floorId, propIds: new Set(selection.propIds), lightIds: new Set(selection.lightIds), noteIds: new Set(selection.noteIds),
  }
  const onFloor = <T extends { id: Id; floorId: Id }>(entities: readonly T[], ids: ReadonlySet<Id>) =>
    entities.filter(entity => entity.floorId === floorId && ids.has(entity.id))
  const floorRooms = onFloor(doc.rooms, roomIds), props = onFloor(doc.props, selected.propIds)
  const lights = onFloor(doc.lights, selected.lightIds), notes = onFloor(doc.notes, selected.noteIds)
  if (floorRooms.length !== roomIds.size || props.length !== selected.propIds.size
    || lights.length !== selected.lightIds.size || notes.length !== selected.noteIds.size) return null
  if (!floorRooms.length && !props.length && !lights.length && !notes.length) return null
  const rooms = floorRooms.length ? relatedStoreyRooms(doc, [...roomIds]) : []
  if (!rooms) return null

  const bounds = polygonBBox([...floorRooms.flatMap(room => room.polygonMm),
    ...props.flatMap(prop => propFootprintOffsets(doc, prop).map(offset => ({ x: prop.positionMm.x + offset.x, y: prop.positionMm.y + offset.y }))),
    ...[...lights, ...notes].map(item => item.positionMm)])
  const pivot = transform.pivotMm ? roundPointMm(transform.pivotMm) : { x: bounds.cx, y: bounds.cy }
  if (transform.kind === 'flip') {
    const { axis } = transform
    if (axis !== 'x' && axis !== 'y') return null
    const point = (p: PointMm) => axis === 'x' ? { x: roundIntMm(pivot.x + (pivot.x - p.x)), y: p.y }
      : { x: p.x, y: roundIntMm(pivot.y + (pivot.y - p.y)) }
    return applyRoomPlanTransform(doc, rooms, point, { selected, axis, angle: value => normDeg(axis === 'x' ? 180 - value : -value) }, reservedIds)
  }
  if (transform.kind === 'scale') {
    const { factor } = transform
    if (!Number.isFinite(factor) || factor <= 0) return null
    if (factor === 1) return doc
    const point = (p: PointMm) => roundPointMm({ x: pivot.x + (p.x - pivot.x) * factor, y: pivot.y + (p.y - pivot.y) * factor })
    return applyRoomPlanTransform(doc, rooms, point, { selected, factor }, reservedIds)
  }
  const delta = normDeg(transform.deltaDeg)
  if (!Number.isFinite(delta)) return null
  if (delta === 0) return doc
  const radians = delta * Math.PI / 180
  const cos = delta % 90 ? Math.cos(radians) : Math.round(Math.cos(radians))
  const sin = delta % 90 ? Math.sin(radians) : Math.round(Math.sin(radians))
  const point = (p: PointMm) => {
    const x = p.x - pivot.x, y = p.y - pivot.y
    return roundPointMm({ x: pivot.x + x * cos - y * sin, y: pivot.y + x * sin + y * cos })
  }
  return applyRoomPlanTransform(doc, rooms, point, { selected, angle: value => normDeg(value + delta) }, reservedIds)
}

export interface StretchRoomEdgeOptions {
  moveWallProps?: boolean
  wallHugThresholdMm?: number
}

export type StretchRoomEdgeResult =
  | { doc: WorldDocumentV2; movedPropIds: Id[] }
  | { error: string }

function propFootprintOffsets(doc: WorldDocumentV2, prop: PropV2): PointMm[] {
  const size = prop.token ? getTokenFootprintMm(prop.token, getTacticalGrid(doc)) : prop.sizeMm
  const scale = (prop.scale ?? 1) / 2
  const angle = prop.rotationDeg * Math.PI / 180
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const halfWidth = size.width * scale, halfDepth = size.depth * scale
  return [[-halfWidth, -halfDepth], [halfWidth, -halfDepth], [halfWidth, halfDepth], [-halfWidth, halfDepth]]
    .map(([x, y]) => ({ x: x * cos - y * sin, y: x * sin + y * cos }))
}

export function applyStretchRoomEdge(
  doc: WorldDocumentV2,
  roomId: Id,
  edgeIndex: number,
  deltaNormalMm: number,
  options?: StretchRoomEdgeOptions,
  reservedIds?: ReadonlySet<Id>,
): StretchRoomEdgeResult {
  const room = doc.rooms.find(r => r.id === roomId)
  if (!room) return { error: '找不到指定的房间' }
  const ring = room.polygonMm
  const n = ring.length
  if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= n) {
    return { error: '墙边索引无效' }
  }
  if (!Number.isFinite(deltaNormalMm)) {
    return { error: '拉伸距离无效' }
  }
  if (Math.round(deltaNormalMm) === 0) {
    return { doc, movedPropIds: [] }
  }

  const a = ring[edgeIndex]
  const b = ring[(edgeIndex + 1) % n]
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (len <= 0) return { error: '墙边长度无效' }

  const areaSign = signedAreaMm2(ring) >= 0 ? 1 : -1
  // For CCW ring (areaSign = +1), outward normal of (dx, dy) is (dy/len, -dx/len).
  // For CW ring (areaSign = -1), outward normal is (-dy/len, dx/len).
  const nx = (areaSign * dy) / len
  const ny = (-areaSign * dx) / len
  const moveDelta: PointMm = {
    x: roundIntMm(nx * deltaNormalMm),
    y: roundIntMm(ny * deltaNormalMm),
  }
  if (moveDelta.x === 0 && moveDelta.y === 0) {
    return { doc, movedPropIds: [] }
  }

  const nextPolygon = ring.map((pt, idx) =>
    idx === edgeIndex || idx === (edgeIndex + 1) % n
      ? { x: roundIntMm(pt.x + moveDelta.x), y: roundIntMm(pt.y + moveDelta.y) }
      : pt,
  )

  if (!isSimplePolygonMm(nextPolygon) || signedAreaMm2(nextPolygon) * areaSign <= 0
    || polygonAreaMm2(nextPolygon) < MIN_STRETCHED_ROOM_AREA_MM2) {
    return { error: '房间缩小后空间不足，请先挪开室内物件' }
  }

  const moveWallProps = options?.moveWallProps !== false
  const wallHugThresholdMm = options?.wallHugThresholdMm ?? DEFAULT_WALL_HUG_THRESHOLD_MM

  const interiorProps = doc.props.filter(prop => transformOwner(doc, [room], prop.floorId, prop.positionMm, prop.roomId))

  const movedPositions = new Map<Id, PointMm>()
  for (const prop of interiorProps) {
    const footprint = propFootprintOffsets(doc, prop)
    const fits = (origin: PointMm, polygon: PointMm[]) => footprint.every(offset =>
      pointInPolygonMm({ x: origin.x + offset.x, y: origin.y + offset.y }, polygon))
    let position = prop.positionMm
    if (moveWallProps) {
      const { distMm } = distancePointToSegmentMm(prop.positionMm, a, b)
      const reach = Math.max(...footprint.map(offset => offset.x * nx + offset.y * ny))
      if (distMm <= wallHugThresholdMm + reach) {
        position = translatePointMm(prop.positionMm, moveDelta)
        movedPositions.set(prop.id, position)
      }
    }
    if (!pointInPolygonMm(position, nextPolygon) || (fits(prop.positionMm, ring) && !fits(position, nextPolygon))) {
      return { error: '房间缩小后空间不足，请先挪开室内物件' }
    }
  }

  const replacement = { ...room, polygonMm: nextPolygon,
    ...(room.footprintKind === 'circle' && { footprintKind: 'polygon' as const, tower: undefined }) }
  for (const path of doc.paths) {
    if (path.kind !== 'stairs' && path.kind !== 'ramp') continue
    const endpoint = path.stairConnection?.toRoomId === roomId ? path.centerlineMm.at(-1) : undefined
    if (endpoint && !pointInPolygonMm(endpoint, nextPolygon)) return { error: '拉伸会封闭已有楼梯的落点' }
    if (path.floorId === room.floorId && path.centerlineMm.every(point => pointInPolygonMm(point, ring))
      && path.centerlineMm.some(point => !pointInPolygonMm(point, nextPolygon))) return { error: '拉伸会封闭已有楼梯的落点' }
  }
  const reshaped = transformRoomsWithSharedWalls(doc, new Map([[roomId, replacement]]), wall => {
    const center = { x: (wall.startMm.x + wall.endMm.x) / 2, y: (wall.startMm.y + wall.endMm.y) / 2 }
    const i = closestPolygonEdge(center, ring).index
    const first = ring[i], last = ring[(i + 1) % n]
    const length = Math.hypot(last.x - first.x, last.y - first.y)
    const map = (point: PointMm) => roundPointMm(interpolateEdge(nextPolygon, i, distancePointToSegmentMm(point, first, last).offsetMm / length))
    const startMm = map(wall.startMm), endMm = map(wall.endMm)
    if (startMm.x === wall.startMm.x && startMm.y === wall.startMm.y && endMm.x === wall.endMm.x && endMm.y === wall.endMm.y) return wall
    return resizeWallWithOpenings(wall, startMm, endMm, 1)
  }, reservedIds)
  if (!reshaped) {
    return { error: '边界调整与相邻墙体或门窗冲突' }
  }

  const movedPropIds = [...movedPositions.keys()]
  const props = movedPropIds.length
    ? reshaped.props.map(prop => {
        const nextPos = movedPositions.get(prop.id)
        return nextPos ? { ...prop, positionMm: nextPos } : prop
      })
    : reshaped.props

  const buildings = reshaped.buildings.map(building => {
    const overrides = building.roomIds.includes(roomId) ? readBuildingRoomOverrides(building, roomId) : undefined
    if (!overrides?.attachmentOverrides) return building
    const attachmentOverrides = overrides.attachmentOverrides.map(item => {
      if (!item.positionMm || item.edgeIndex === undefined || item.edgeIndex >= n) return item
      const i = item.edgeIndex
      const original = interpolateEdge(ring, i, item.alongRatio ?? 0.5)
      const revised = interpolateEdge(nextPolygon, i, item.alongRatio ?? 0.5)
      return { ...item, positionMm: roundPointMm({ x: item.positionMm.x + revised.x - original.x, y: item.positionMm.y + revised.y - original.y }) }
    })
    return updateBuildingOverrides(building, roomId, { ...overrides, attachmentOverrides })
  })
  return { doc: preserveTransformedPrivacy(doc, { ...reshaped, buildings, props }), movedPropIds }
}

export function applyUpdateBuildingProfile(
  doc: WorldDocumentV2,
  buildingId: Id,
  patch: Partial<BuildingProfileV2>,
): WorldDocumentV2 | null {
  const index = doc.buildings.findIndex(b => b.id === buildingId)
  if (index < 0) return null
  const before = doc.buildings[index]
  const members = new Set(before.roomIds)
  const converted = doc.rooms.filter(room => room.storeySection?.sourceRoomId && members.has(room.storeySection.sourceRoomId))
  if (patch.storeyHeightMm !== undefined && converted.some(room => room.storeySection!.heightMm !== patch.storeyHeightMm)) return null
  if (patch.storeys !== undefined && converted.some(room => room.storeySection!.storeyNumber > patch.storeys!)) return null
  const prevProfile = before.profile ?? {}
  const nextAttachments: BuildingAttachmentsV2 | undefined =
    patch.attachments !== undefined
      ? { ...prevProfile.attachments, ...patch.attachments }
      : prevProfile.attachments

  const nextProfile: BuildingProfileV2 = {
    ...prevProfile,
    ...patch,
    ...(nextAttachments !== undefined && { attachments: nextAttachments }),
  }

  const nextRoof =
    patch.attachments?.chimney !== undefined
      ? { ...before.roof, hasChimney: patch.attachments.chimney }
      : before.roof

  const buildings = doc.buildings.with(index, {
    ...before,
    roof: nextRoof,
    profile: nextProfile,
  })

  const rooms = doc.rooms.map(room => {
    let next = room
    if (members.has(room.id) && room.frontage) {
      const frontage = { ...room.frontage, ...(patch.storeys !== undefined && { storeys: patch.storeys }),
        ...(patch.attachments?.chimney !== undefined && { roof: { ...room.frontage.roof, hasChimney: patch.attachments.chimney } }) }
      next = { ...next, frontage }
    }
    if (patch.storeys !== undefined && room.storeySection?.hasRoof && (members.has(room.id)
      || (room.storeySection.sourceRoomId && members.has(room.storeySection.sourceRoomId)))) {
      if (patch.storeys < room.storeySection.storeyNumber) return next
      next = { ...next, storeySection: { ...room.storeySection, storeys: (patch.storeys - room.storeySection.storeyNumber + 1) as BuildingStoreys } }
    }
    return next
  })
  const height = patch.storeyHeightMm
  const walls = height === undefined ? doc.walls : doc.walls.map(wall => {
    if (!wall.roomIds.some(id => members.has(id))) return wall
    if (wall.openings.some(opening => opening.sillMm + opening.heightMm > height)) return null
    if (wall.roomIds.some(id => !members.has(id)) && wall.heightMm !== height) return null
    return { ...wall, heightMm: height }
  })
  if (walls.some(wall => wall === null)) return null
  return { ...doc, buildings, rooms, walls: walls as WallV2[] }
}

export function applySetBuildingStoreys(
  doc: WorldDocumentV2,
  buildingId: Id,
  storeys: BuildingStoreys,
): WorldDocumentV2 | null {
  return applyUpdateBuildingProfile(doc, buildingId, { storeys })
}

export function applySetBuildingFaceOverride(
  doc: WorldDocumentV2,
  buildingId: Id,
  edgeIndex: number,
  patch: BuildingFaceOverrideV2 | null,
  roomId?: Id,
): WorldDocumentV2 | null {
  if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex > 9999) return null
  const index = doc.buildings.findIndex(b => b.id === buildingId)
  if (index < 0) return null
  const before = doc.buildings[index]
  const owner = roomId ?? before.roomIds[0]
  if (!before.roomIds.includes(owner)) return null
  const room = doc.rooms.find(item => item.id === owner)
  if (!room || edgeIndex >= room.polygonMm.length) return null
  const previous = readBuildingRoomOverrides(before, owner) ?? {}
  const key = String(edgeIndex)
  const faceOverrides: Record<string, BuildingFaceOverrideV2> = { ...previous.faceOverrides }
  if (patch === null) {
    delete faceOverrides[key]
  } else {
    faceOverrides[key] = { ...faceOverrides[key], ...patch }
  }
  const overrides = { ...previous }
  if (Object.keys(faceOverrides).length > 0) overrides.faceOverrides = faceOverrides
  else delete overrides.faceOverrides
  return { ...doc, buildings: doc.buildings.with(index, updateBuildingOverrides(before, owner, overrides)) }
}

export function applyUpsertBuildingAttachmentOverride(
  doc: WorldDocumentV2,
  buildingId: Id,
  override: BuildingAttachmentOverrideV2,
  roomId?: Id,
): WorldDocumentV2 | null {
  const index = doc.buildings.findIndex(b => b.id === buildingId)
  if (index < 0) return null
  const before = doc.buildings[index]
  const owner = roomId ?? before.roomIds[0]
  if (!before.roomIds.includes(owner)) return null
  const room = doc.rooms.find(item => item.id === owner)
  if (!room || (override.edgeIndex !== undefined && override.edgeIndex >= room.polygonMm.length)) return null
  const previous = readBuildingRoomOverrides(before, owner) ?? {}
  const list = previous.attachmentOverrides?.slice() ?? []
  const existingIdx = list.findIndex(item => item.id === override.id)
  if (existingIdx >= 0) {
    if (list[existingIdx].kind !== override.kind) return null
    list[existingIdx] = { ...list[existingIdx], ...override }
  } else {
    if (list.length >= MAX_BUILDING_ATTACHMENT_OVERRIDES) return null
    list.push(override)
  }
  return { ...doc, buildings: doc.buildings.with(index, updateBuildingOverrides(before, owner, { ...previous, attachmentOverrides: list })) }
}

export function applyDeleteBuildingAttachmentOverride(
  doc: WorldDocumentV2,
  buildingId: Id,
  overrideId: Id,
  roomId?: Id,
): WorldDocumentV2 | null {
  const index = doc.buildings.findIndex(b => b.id === buildingId)
  if (index < 0) return null
  const before = doc.buildings[index]
  const owner = roomId ?? before.roomIds[0]
  if (!before.roomIds.includes(owner)) return null
  const previous = readBuildingRoomOverrides(before, owner) ?? {}
  const list = previous.attachmentOverrides ?? []
  const filtered = list.filter(item => item.id !== overrideId)
  if (filtered.length === list.length) return null
  const overrides = { ...previous }
  if (filtered.length > 0) overrides.attachmentOverrides = filtered
  else delete overrides.attachmentOverrides
  return { ...doc, buildings: doc.buildings.with(index, updateBuildingOverrides(before, owner, overrides)) }
}

export { applyPromoteStoreyToInteriorFloor, type PromoteStoreyResult } from './building-storeys.js'
