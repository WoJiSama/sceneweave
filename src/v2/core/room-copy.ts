import { boundsOfPointsMm, ringsOverlap } from './assembly-geometry.js'
import { pointInPolygonMm } from './audience.js'
import { mapBuildingOverridePositions, readBuildingRoomOverrides, type BuildingProfileV2 } from './building-attributes.js'
import { roundPointMm, translatePointMm } from './drawing.js'
import { cloneJsonDocument } from './safe-json.js'
import { addRoomWithSharedWalls, clampOpeningOnWall, createWorldIdAllocator, WALL_SNAP_MM, wallLengthMm } from './topology.js'
import type { BuildingV2, Id, LightV2, OpeningV2, PointMm, PropV2, RoofSpecV2, RoomV2, WallV2, WorldDocumentV2 } from './world.js'

export interface DuplicateRoomOptions {
  /** Clone unlocked interior props and lights strictly inside the source room (default: true). */
  includeContents?: boolean
}

const DEFAULT_DUPLICATE_GAP_MM = 500
const MIN_ALIGNMENT = Math.cos(5 * Math.PI / 180)
const EPSILON_MM = 1e-6

function isLayerLockedLocal(doc: Pick<WorldDocumentV2, 'layers'>, layerId?: Id): boolean {
  return layerId !== undefined && !!doc.layers?.some(layer => layer.id === layerId && layer.locked)
}

function isBuildingLockedLocal(doc: WorldDocumentV2, building: BuildingV2): boolean {
  if (!doc.layers?.some(layer => layer.locked)) return false
  const members = new Set(building.roomIds)
  for (const room of doc.rooms) {
    if (room.buildingId === building.id || members.has(room.id)) {
      if (isLayerLockedLocal(doc, room.layerId)) return true
      members.add(room.id)
    }
  }
  return doc.walls.some(wall => isLayerLockedLocal(doc, wall.layerId)
    && (wall.buildingId === building.id || wall.roomIds.some(id => members.has(id))))
}

function cloneValue<T extends object>(value: T): T {
  return cloneJsonDocument(value)
}

function translateRoof(roof: RoofSpecV2, offset: PointMm): RoofSpecV2 {
  const cloned = cloneValue(roof)
  if (cloned.chimneyPositionMm) cloned.chimneyPositionMm = translatePointMm(cloned.chimneyPositionMm, offset)
  return cloned
}

interface WallFrame {
  startMm: PointMm
  endMm: PointMm
  length: number
  ux: number
  uy: number
}

function makeFrame(startMm: PointMm, endMm: PointMm): WallFrame {
  const length = wallLengthMm({ startMm, endMm })
  return {
    startMm,
    endMm,
    length,
    ux: length ? (endMm.x - startMm.x) / length : 0,
    uy: length ? (endMm.y - startMm.y) / length : 0,
  }
}

function alongFrame(frame: WallFrame, point: PointMm): number {
  return (point.x - frame.startMm.x) * frame.ux + (point.y - frame.startMm.y) * frame.uy
}

function perpDistFrame(frame: WallFrame, point: PointMm): number {
  return Math.abs((point.x - frame.startMm.x) * frame.uy - (point.y - frame.startMm.y) * frame.ux)
}

function samePoint(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

function nearPoint(a: PointMm, b: PointMm, toleranceMm = WALL_SNAP_MM): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= toleranceMm + EPSILON_MM
}

function matchWallOverlap(source: WallFrame, target: WallFrame): { exact: boolean; overlap: number; dot: number } | null {
  if (source.length < EPSILON_MM || target.length < EPSILON_MM) return null
  const dot = source.ux * target.ux + source.uy * target.uy
  if (Math.abs(dot) < MIN_ALIGNMENT) return null
  if (perpDistFrame(source, target.startMm) > WALL_SNAP_MM + EPSILON_MM
    || perpDistFrame(source, target.endMm) > WALL_SNAP_MM + EPSILON_MM) return null
  const a = alongFrame(source, target.startMm)
  const b = alongFrame(source, target.endMm)
  const overlap = Math.min(source.length, Math.max(a, b)) - Math.max(0, Math.min(a, b))
  if (overlap < EPSILON_MM) return null
  const exact = (samePoint(source.startMm, target.startMm) && samePoint(source.endMm, target.endMm))
    || (samePoint(source.startMm, target.endMm) && samePoint(source.endMm, target.startMm))
    || (nearPoint(source.startMm, target.startMm) && nearPoint(source.endMm, target.endMm))
    || (nearPoint(source.startMm, target.endMm) && nearPoint(source.endMm, target.startMm))
  return { exact, overlap, dot }
}

function cloneOpeningForWall(opening: OpeningV2, id: Id, wallId: Id, centerOffsetMm: number, reversed: boolean): OpeningV2 {
  const hingeSide = reversed && opening.hingeSide
    ? (opening.hingeSide === 'left' ? 'right' as const : 'left' as const)
    : opening.hingeSide
  const cloned: OpeningV2 = {
    id,
    wallId,
    kind: opening.kind,
    centerOffsetMm,
    widthMm: opening.widthMm,
    sillMm: opening.sillMm,
    heightMm: opening.heightMm,
    state: opening.state,
    locked: opening.locked,
    secret: opening.secret,
    revealed: opening.revealed,
    ...(opening.name !== undefined && { name: opening.name }),
    ...(opening.style !== undefined && { style: opening.style }),
    ...(opening.packId !== undefined && { packId: opening.packId }),
    ...(opening.assetRef !== undefined && { assetRef: opening.assetRef === null ? null : cloneValue(opening.assetRef) }),
    ...(hingeSide !== undefined && { hingeSide }),
    ...(opening.swingDirection !== undefined && { swingDirection: opening.swingDirection }),
    ...(opening.blocksSight !== undefined && { blocksSight: opening.blocksSight }),
    ...(opening.blocksMovement !== undefined && { blocksMovement: opening.blocksMovement }),
    ...(opening.gmNote !== undefined && { gmNote: opening.gmNote }),
  }
  return cloned
}

function clonePropIntoRoom(
  source: PropV2,
  id: Id,
  targetRoom: RoomV2,
  offset: PointMm,
): PropV2 {
  const copy = cloneValue(source)
  copy.id = id
  copy.positionMm = translatePointMm(source.positionMm, offset)
  copy.roomId = targetRoom.id
  if (targetRoom.visibility === 'gm') copy.visibility = 'gm'
  delete copy.publicBackdrop
  return copy
}

function cloneLightIntoRoom(
  source: LightV2,
  id: Id,
  targetRoom: RoomV2,
  offset: PointMm,
): LightV2 {
  const copy = cloneValue(source)
  copy.id = id
  copy.positionMm = translatePointMm(source.positionMm, offset)
  copy.roomId = targetRoom.id
  if (targetRoom.visibility === 'gm') copy.visibility = 'gm'
  return copy
}

export function resolveDuplicateRoomOffsetMm(sourceRoom: Pick<RoomV2, 'polygonMm'>, deltaMm?: PointMm): PointMm | null {
  if (deltaMm !== undefined) {
    try {
      const offset = roundPointMm(deltaMm)
      return offset.x === 0 && offset.y === 0 ? null : offset
    } catch {
      return null
    }
  }
  const bounds = boundsOfPointsMm(sourceRoom.polygonMm)
  if (!bounds) return null
  const dx = bounds.width + DEFAULT_DUPLICATE_GAP_MM
  if (!Number.isSafeInteger(dx) || dx <= 0) return null
  return { x: dx, y: 0 }
}

/** Plan an atomic room duplication with wall finishes, openings, roof/building metadata and optional interior contents. */
export function planDuplicateRoom(
  doc: WorldDocumentV2,
  roomId: Id,
  deltaMm?: PointMm,
  options?: DuplicateRoomOptions,
  reservedIds?: ReadonlySet<Id>,
): { doc: WorldDocumentV2; roomId: Id } | null {
  const sourceRoom = doc.rooms.find(room => room.id === roomId)
  if (!sourceRoom || !doc.floors.some(floor => floor.id === sourceRoom.floorId)) return null
  if (isLayerLockedLocal(doc, sourceRoom.layerId)) return null
  const sourceBuilding = sourceRoom.buildingId
    ? doc.buildings.find(building => building.id === sourceRoom.buildingId)
    : doc.buildings.find(building => building.floorId === sourceRoom.floorId && building.roomIds.includes(sourceRoom.id))
  if (sourceBuilding && isBuildingLockedLocal(doc, sourceBuilding)) return null

  const offset = resolveDuplicateRoomOffsetMm(sourceRoom, deltaMm)
  if (!offset) return null

  let translatedPolygon: PointMm[]
  let translatedTower: RoomV2['tower']
  let translatedFrontage: RoomV2['frontage']
  try {
    translatedPolygon = sourceRoom.polygonMm.map(point => translatePointMm(point, offset))
    if (sourceRoom.tower) {
      translatedTower = { ...cloneValue(sourceRoom.tower), centerMm: translatePointMm(sourceRoom.tower.centerMm, offset) }
    }
    if (sourceRoom.frontage) {
      translatedFrontage = { ...cloneValue(sourceRoom.frontage), roof: translateRoof(sourceRoom.frontage.roof, offset) }
    }
  } catch {
    return null
  }

  // Reject any positive-area overlap with existing rooms on the same floor (edge-touching shared walls remain allowed).
  for (const other of doc.rooms) {
    if (other.floorId !== sourceRoom.floorId) continue
    if (ringsOverlap(translatedPolygon, other.polygonMm)) return null
  }

  const sourceWalls = doc.walls.filter(wall => wall.floorId === sourceRoom.floorId && wall.roomIds.includes(sourceRoom.id))
  const exclusiveSourceWalls = sourceWalls.filter(wall => wall.roomIds.length === 1)
  const referenceWall = exclusiveSourceWalls.find(wall => wall.style === sourceBuilding?.wallStyle)
    ?? exclusiveSourceWalls[0]
    ?? sourceWalls[0]

  let inserted: ReturnType<typeof addRoomWithSharedWalls>
  try {
    inserted = addRoomWithSharedWalls(doc, {
      floorId: sourceRoom.floorId,
      spaceId: sourceRoom.spaceId,
      polygonMm: translatedPolygon,
      supportElevationMm: sourceRoom.supportElevationMm,
      layerId: sourceRoom.layerId,
      packId: sourceRoom.packId,
      name: sourceRoom.name,
      purpose: sourceRoom.purpose,
      elevationMm: sourceRoom.elevationMm,
      floorMaterial: sourceRoom.floorMaterial,
      floorTextureAssetId: sourceRoom.floorTextureAssetId,
      visibility: sourceRoom.visibility,
      wallStyle: referenceWall?.style ?? sourceBuilding?.wallStyle,
      wallThicknessMm: referenceWall?.thicknessMm,
      wallHeightMm: referenceWall?.heightMm,
    }, reservedIds)
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }

  let nextDoc = inserted.doc
  const newRoomId = inserted.roomId
  const newBuildingId = inserted.buildingId
  const allocate = createWorldIdAllocator(nextDoc, reservedIds)

  // Copy remaining RoomV2 metadata while excluding source-bound links (storeySection, bakedWaterGroup, pinnedAutoDoor).
  const roomIndex = nextDoc.rooms.findIndex(room => room.id === newRoomId)
  if (roomIndex < 0) return null
  const copiedRoom: RoomV2 = {
    ...nextDoc.rooms[roomIndex],
    ...(sourceRoom.mapLabel !== undefined && { mapLabel: cloneValue(sourceRoom.mapLabel) }),
    ...(sourceRoom.surfaceAssetRef !== undefined && {
      surfaceAssetRef: sourceRoom.surfaceAssetRef === null ? null : cloneValue(sourceRoom.surfaceAssetRef),
    }),
    ...(sourceRoom.footprintKind !== undefined && { footprintKind: sourceRoom.footprintKind }),
    ...(translatedTower !== undefined && { tower: translatedTower }),
    ...(translatedFrontage !== undefined && { frontage: translatedFrontage }),
    ...(sourceRoom.fusionMode !== undefined && { fusionMode: sourceRoom.fusionMode }),
    ...(sourceRoom.autoDoor !== undefined && { autoDoor: sourceRoom.autoDoor }),
    ...(sourceRoom.autoWaterfront !== undefined && { autoWaterfront: sourceRoom.autoWaterfront }),
    ...(sourceRoom.autoDoorIntent !== undefined && { autoDoorIntent: cloneValue(sourceRoom.autoDoorIntent) }),
  }
  const rooms = nextDoc.rooms.with(roomIndex, copiedRoom)

  // Preserve building roof/wallStyle/profile on a newly created standalone building.
  let buildings = nextDoc.buildings
  if (sourceBuilding) {
    const buildingIndex = nextDoc.buildings.findIndex(building => building.id === newBuildingId)
    const targetBuilding = buildingIndex >= 0 ? nextDoc.buildings[buildingIndex] : undefined
    if (targetBuilding && targetBuilding.roomIds.length === 1 && targetBuilding.roomIds[0] === newRoomId) {
      let nextBuilding: BuildingV2 = {
        ...targetBuilding,
        roof: translateRoof(sourceBuilding.roof, offset),
        wallStyle: sourceBuilding.wallStyle,
        visibility: sourceRoom.visibility,
      }
      if (sourceBuilding.packId !== undefined) nextBuilding.packId = sourceBuilding.packId
      else delete nextBuilding.packId
      if (sourceBuilding.profile) {
        const mappedProfile = mapBuildingOverridePositions(cloneValue(sourceBuilding.profile), point => translatePointMm(point, offset))
        const { faceOverrides: _f, attachmentOverrides: _a, roomOverrides: _r, ...sharedProfile } = mappedProfile
        const roomOverride = readBuildingRoomOverrides(
          { ...sourceBuilding, profile: mappedProfile },
          sourceRoom.id,
        )
        const nextProfile: BuildingProfileV2 = { ...sharedProfile }
        if (roomOverride) nextProfile.roomOverrides = { [newRoomId]: roomOverride }
        if (Object.keys(nextProfile).length) nextBuilding.profile = nextProfile
      }
      buildings = nextDoc.buildings.with(buildingIndex, nextBuilding)
    }
  }

  // Match translated source walls against the copied room's walls to copy finishes and openings.
  const translatedSources = sourceWalls.map(wall => ({
    wall,
    frame: makeFrame(translatePointMm(wall.startMm, offset), translatePointMm(wall.endMm, offset)),
  }))
  const walls = nextDoc.walls.slice()
  const targetWallIndices: { index: number; frame: WallFrame }[] = []
  for (let i = 0; i < walls.length; i++) {
    const wall = walls[i]
    if (wall.floorId !== sourceRoom.floorId || !wall.roomIds.includes(newRoomId)) continue
    targetWallIndices.push({ index: i, frame: makeFrame(wall.startMm, wall.endMm) })
  }

  // 1) Copy exterior wall appearance only onto exclusive walls of the duplicated room.
  for (const target of targetWallIndices) {
    const wall = walls[target.index]
    if (wall.roomIds.length !== 1) continue
    let best: { source: WallV2; exact: boolean; overlap: number } | undefined
    for (const candidate of translatedSources) {
      const match = matchWallOverlap(candidate.frame, target.frame)
      if (!match) continue
      if (!best || (match.exact && !best.exact) || (match.exact === best.exact && match.overlap > best.overlap)) {
        best = { source: candidate.wall, exact: match.exact, overlap: match.overlap }
      }
    }
    if (!best) continue
    const nextWall: WallV2 = {
      ...wall,
      style: best.source.style,
      thicknessMm: best.source.thicknessMm,
      heightMm: best.source.heightMm,
      elevationMm: best.source.elevationMm,
      blocksSight: best.source.blocksSight,
      blocksMovement: best.source.blocksMovement,
    }
    if (best.source.surfaceAssetRef !== undefined) {
      nextWall.surfaceAssetRef = best.source.surfaceAssetRef === null ? null : cloneValue(best.source.surfaceAssetRef)
    } else {
      delete nextWall.surfaceAssetRef
    }
    if (best.source.packId !== undefined) nextWall.packId = best.source.packId
    else delete nextWall.packId
    if (best.source.layerId !== undefined && !isLayerLockedLocal(doc, best.source.layerId)) {
      nextWall.layerId = best.source.layerId
    }
    walls[target.index] = nextWall
  }

  // 2) Clone openings onto their matching target wall edges.
  for (const { wall: srcWall, frame: srcFrame } of translatedSources) {
    if (!srcWall.openings.length || srcFrame.length < EPSILON_MM) continue
    for (const opening of srcWall.openings) {
      const ratio = opening.centerOffsetMm / srcFrame.length
      const center: PointMm = {
        x: srcFrame.startMm.x + (srcFrame.endMm.x - srcFrame.startMm.x) * ratio,
        y: srcFrame.startMm.y + (srcFrame.endMm.y - srcFrame.startMm.y) * ratio,
      }
      let best: { index: number; offset: number; dot: number; dist: number } | undefined
      for (const target of targetWallIndices) {
        const targetWall = walls[target.index]
        if (isLayerLockedLocal(doc, targetWall.layerId)) continue
        const match = matchWallOverlap(srcFrame, target.frame)
        if (!match) continue
        const proj = alongFrame(target.frame, center)
        if (proj < -WALL_SNAP_MM || proj > target.frame.length + WALL_SNAP_MM) continue
        const placement = clampOpeningOnWall(targetWall, proj, opening.widthMm)
        if (!placement || placement.widthMm !== opening.widthMm) continue
        // Avoid pushing a cloned door sideways across a shared wall's existing opening.
        if (targetWall.roomIds.length >= 2 && Math.abs(placement.centerOffsetMm - proj) > WALL_SNAP_MM) continue
        const dist = Math.hypot(
          center.x - (target.frame.startMm.x + target.frame.ux * placement.centerOffsetMm),
          center.y - (target.frame.startMm.y + target.frame.uy * placement.centerOffsetMm),
        )
        if (!best || dist < best.dist) {
          best = { index: target.index, offset: placement.centerOffsetMm, dot: match.dot, dist }
        }
      }
      if (!best) continue
      const targetWall = walls[best.index]
      const cloned = cloneOpeningForWall(opening, allocate('opening'), targetWall.id, best.offset, best.dot < 0)
      walls[best.index] = { ...targetWall, openings: [...targetWall.openings, cloned] }
    }
  }

  nextDoc = { ...nextDoc, buildings, rooms, walls }

  // 3) Clone unlocked interior props and lights strictly inside the source room.
  if (options?.includeContents !== false) {
    const newProps: PropV2[] = []
    const joinGroups = new Map<Id, PropV2[]>()
    for (const prop of doc.props) {
      if (prop.floorId !== sourceRoom.floorId) continue
      if (isLayerLockedLocal(doc, prop.layerId)) continue
      if (!pointInPolygonMm(prop.positionMm, sourceRoom.polygonMm)) continue
      try {
        const copy = clonePropIntoRoom(prop, allocate('prop'), copiedRoom, offset)
        if (copy.bakedJoinGroup) {
          const group = joinGroups.get(copy.bakedJoinGroup) ?? []
          group.push(copy)
          joinGroups.set(copy.bakedJoinGroup, group)
        }
        newProps.push(copy)
      } catch {
        return null
      }
    }
    for (const group of joinGroups.values()) {
      if (group.length < 2) delete group[0].bakedJoinGroup
      else {
        const groupId = allocate('relation-group')
        for (const prop of group) prop.bakedJoinGroup = groupId
      }
    }

    const newLights: LightV2[] = []
    for (const light of doc.lights) {
      if (light.floorId !== sourceRoom.floorId) continue
      if (isLayerLockedLocal(doc, light.layerId)) continue
      if (!pointInPolygonMm(light.positionMm, sourceRoom.polygonMm)) continue
      try {
        newLights.push(cloneLightIntoRoom(light, allocate('light'), copiedRoom, offset))
      } catch {
        return null
      }
    }

    if (newProps.length || newLights.length) {
      nextDoc = {
        ...nextDoc,
        ...(newProps.length && { props: [...nextDoc.props, ...newProps] }),
        ...(newLights.length && { lights: [...nextDoc.lights, ...newLights] }),
      }
    }
  }

  return { doc: nextDoc, roomId: newRoomId }
}
