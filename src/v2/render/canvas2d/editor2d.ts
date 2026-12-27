import {
  bridgeRailIds, buildCirclePolygonMm, cartographyHash, clampOpeningOnWall, constrainAnglePointMm, createUnmaskedAreaTest, diagnoseRoomBoundaryFailureMm, escarpmentTrace, expandedBoundsMm, generateScatterPointsMm, getTacticalGrid,
  MAX_ROUND_TOWER_RADIUS_MM, MIN_ROUND_TOWER_RADIUS_MM,
  getTokenFootprintMm, isFluidGuideInsideMm, isLayerLocked, MAX_BRUSH_STROKE_POINTS, MAX_FLUID_BANK_OVERRIDES, MAX_NATURAL_STROKE_POINTS,
  isSimplePolygonMm, measurePathDeckMm, pointInPolygonMm, polygonAreaMm2, polylineLengthMm, propJointSpanMm, propRotationAxes,
  resizeWallWithOpenings, resolveFluidSettings, sameJsonValue, simplifyAndSmoothPolygonMm, simplifyAndSmoothPolylineMm,
  strokeFluidFootprintMm, strokeFootprintMm, transformFluidSettingsMm, WALL_SNAP_MM,
} from '@sceneweave/core'
import type {
  AudienceSceneV2, BatchEntityRef, BoundsMm, DecalKind, DecalV2, EnvironmentStrokeV2, FluidSettingsV2, Id, LightV2, MapLetteringStyle, NaturalSurfaceStrokeV2, NotePinTone, NoteV2, PathV2, PointMm, PrivacyMaskV2, PropV2, RoomCarveKind, ScatterPlacementMm, StrokeFootprintMm,
  ResolvedMaskPolygonV2, ResolvedPlanViewSlice, ResolvedPropV2, TacticalGridV2, TerrainAreaV2, TerrainHeightfieldV2, TerrainLandformStampV2, Visuals3D, WallV2, WorldViewV2,
} from '@sceneweave/core'
import { beginTerrainStroke, inspectTerrain, isPlanPointOccluded, planUpperFootprints,
  type TerrainAnalysis, type TerrainSculptConfig, type TerrainStroke, type TerrainStrokePreview } from '@sceneweave/terrain'
import {
  type CameraRaster2D, computeSelectionHandles2D, createTextureCache2D, drawCameraMotion2D, hitTestHandle2D, maskedForPlayer, pointInPrivacyMask2D,
  propLayerOrder2D, queryDecals, queryLights, queryNotes, queryPaths, queryProps, queryRooms, queryTerrain, queryWalls,
  drawOpeningPlan, prepareEditorStage, renderWorldPositionPreview2D, renderWorldView2D, visibleLayerView2D,
} from './renderer2d.js'
import type { CanvasOverlayDrawerV2, PreviewOverlay2D, PropAppearance2D, Render2DOptions, SelectionHandle2D, SurfaceTheme2D, Viewport2D } from './renderer2d.js'
import { distance, integerPoint, projectToSegment, propSnap2D, samePoint, snapPointMm, snapToBoardMm, snapToleranceMm, structureSnap2D } from './snap2d.js'
import type { PropSnap2D, SnapGuide2D, SnapMode2D, StructureSnap2D } from './snap2d.js'
import type { OnionSkinConfig2D } from './onion-skin2d.js'
import { pointBounds } from './spatial-index2d.js'
import { previewBuildingPlan2D } from './building-appearance.js'
import { advanceFluidCanvasGesture, beginFluidCanvasGesture, drawFluidEditorOverlay2D, drawFluidStrokeGuide2D, fluidCanvasDraft,
  type FluidCanvasDraft, type FluidCanvasGesture, type FluidEditorOptions2D,
} from './fluid-edit2d.js'
import { districtEditHud, drawDistrictEdit2D, type DistrictEditOverlay } from './district-edit2d.js'
import { canvasFluidField } from './fluid-paint.js'
import { EnvironmentMotion2D, type PlanLayerCache2D } from './environment-motion.js'
import { clipOutsidePlanFootprints, matchingPlanSlice2D } from './plan-slice-paint.js'
import { blocksPlanArea, blocksPlanLine, blocksPlanPoint, planOcclusionMasks } from './plan-slice-input.js'
import { InkSweep2D, snapshot2D } from './stage-motion.js'

export { snapPointMm, snapToBoardMm } from './snap2d.js'
export type { SnapMode2D } from './snap2d.js'

export type EditorTool2D = 'select' | 'room' | 'wall' | 'door' | 'window' | 'terrain' | 'water' | PathV2['kind'] | 'prop' | 'light' | 'mask' | 'note'
export type Tool2D = EditorTool2D | 'terrain-sculpt' | 'prop-scatter' | 'prop-line' | 'nature-brush' | 'decal'
export type DrawShapeMode = 'rect' | 'polygon' | 'freehand' | 'brush' | 'circle'
export type WallDrawMode = 'single' | 'chain'
export type SnapStepMm = number

export interface PropScatterConfig2D {
  radiusMm: number
  spacingMm: number
  variantCount: number
  scaleMin?: number
  scaleMax?: number
  randomRotation?: boolean
  maxCount?: number
  previewStamps?: readonly PropStamp2D[]
}

export type HitResult2D = BatchEntityRef | { kind: 'opening'; id: Id; wallId: Id } | {
  kind: 'wall' | 'path' | 'room' | 'terrainArea' | 'privacyMask' | 'decal'
  id: Id
}

interface ScreenPoint { x: number; y: number }

function unproject(pt: ScreenPoint, viewport: Viewport2D): PointMm {
  const mmPerPixel = 1000 / viewport.zoomPxPerM
  return {
    x: viewport.centerMm.x + (pt.x - viewport.widthPx / 2) * mmPerPixel,
    y: viewport.centerMm.y + (pt.y - viewport.heightPx / 2) * mmPerPixel,
  }
}

function pinchFrame(a: ScreenPoint, b: ScreenPoint) {
  return { midPx: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distPx: distance(a, b) }
}

type PinchFrame = ReturnType<typeof pinchFrame>

function viewportFromPinch(start: Viewport2D, from: PinchFrame, to: PinchFrame, minZoom: number, maxZoom: number): Viewport2D {
  const ratio = from.distPx > 0 && to.distPx > 0 ? to.distPx / from.distPx : 1
  const zoomPxPerM = Math.min(maxZoom, Math.max(minZoom, start.zoomPxPerM * ratio))
  const anchorMm = unproject(from.midPx, start)
  return { ...start, zoomPxPerM, centerMm: {
    x: anchorMm.x - (to.midPx.x - start.widthPx / 2) * 1000 / zoomPxPerM,
    y: anchorMm.y - (to.midPx.y - start.heightPx / 2) * 1000 / zoomPxPerM,
  } }
}

export function computePinchViewport(startViewport: Viewport2D, startA: ScreenPoint, startB: ScreenPoint,
  nextA: ScreenPoint, nextB: ScreenPoint, minZoom: number, maxZoom: number): Viewport2D {
  return viewportFromPinch(startViewport, pinchFrame(startA, startB), pinchFrame(nextA, nextB), minZoom, maxZoom)
}

export function screenToWorldMm(ptPx: ScreenPoint, viewport: Viewport2D): PointMm {
  return integerPoint(unproject(ptPx, viewport))
}

export { worldMmToScreen } from './renderer2d.js'

function sameHeightfield(a: TerrainHeightfieldV2 | undefined, b: TerrainHeightfieldV2 | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && samePoint(a.originMm, b.originMm)
    && a.cellSizeMm === b.cellSizeMm && a.cols === b.cols && a.rows === b.rows
    && a.rleMm.length === b.rleMm.length && a.rleMm.every((value, i) => value === b.rleMm[i]))
}

type PropPlanTransform = Pick<PropV2, 'positionMm' | 'rotationDeg' | 'scale' | 'mirrored'>

function propLocalPoint(prop: PropPlanTransform, point: PointMm): PointMm {
  const { cos, sin } = propRotationAxes(prop.rotationDeg)
  const x = point.x - prop.positionMm.x, y = point.y - prop.positionMm.y
  const scale = prop.scale ?? 1
  return { x: (x * cos + y * sin) / scale, y: (y * cos - x * sin) / scale * (prop.mirrored ? -1 : 1) }
}

function propContains(prop: ResolvedPropV2, point: PointMm, tolerance: number, grid: TacticalGridV2): boolean {
  const local = propLocalPoint(prop, point)
  const scale = prop.scale ?? 1
  const x = Math.abs(local.x) * scale, y = Math.abs(local.y) * scale
  if (prop.joint) {
    const start = prop.joint.ends.start, end = prop.joint.ends.end
    const [left, right] = propJointSpanMm(prop)
    if (local.x * scale >= left - tolerance && local.x * scale <= right + tolerance && y <= prop.sizeMm.depth * scale / 2 + tolerance) return true
    return [start, end].some(joint => joint?.polygonMm && pointInPolygonMm(point, joint.polygonMm))
  }
  if (x <= prop.sizeMm.width * scale / 2 + tolerance && y <= prop.sizeMm.depth * scale / 2 + tolerance) return true
  if (!prop.token) return false
  const { width, depth } = getTokenFootprintMm(prop.token, grid)
  return x <= width / 2 + tolerance && y <= depth / 2 + tolerance
}

function decalContains(decal: DecalV2, point: PointMm, tolerance: number): boolean {
  const { cos, sin } = propRotationAxes(decal.rotationDeg)
  const dx = point.x - decal.positionMm.x
  const dy = point.y - decal.positionMm.y
  const x = Math.abs(dx * cos + dy * sin)
  const y = Math.abs(dy * cos - dx * sin)
  return x <= decal.widthMm / 2 + tolerance && y <= decal.depthMm / 2 + tolerance
}

function noteContains(note: NoteV2, point: PointMm, tolerance: number): boolean {
  if (distance(point, note.positionMm) <= tolerance + 105) return true
  const curve = note.curvePointsMm
  if (!curve || curve.length < 2) return false
  const hitRadius = tolerance + Math.max(180, 160 * (note.fontScale ?? 1))
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1]
    const b = curve[i]
    const projection = projectToSegment(point, a, b)
    if (distance(point, projection?.point ?? a) <= hitRadius) return true
  }
  return false
}

function isDecalVisibleToView(view: WorldViewV2, decal: DecalV2): boolean {
  if (view.audience === 'player' && decal.visibility === 'gm') return false
  return !maskedForPlayer(view, decal.positionMm)
}

function pathContains(path: PathV2, point: PointMm, tolerance: number): boolean {
  if (path.kind === 'stairs' || path.kind === 'ramp') {
    const deck = measurePathDeckMm(path)
    return deck?.corners.slice(1).some((end, i) => {
      const start = deck.corners[i]
      const quad = [start.left, end.left, end.right, start.right]
      return pointInPolygonMm(point, quad) || quad.some((a, j) => {
        const projection = projectToSegment(point, a, quad[(j + 1) % 4])
        return distance(point, projection?.point ?? a) <= tolerance
      })
    }) ?? false
  }
  return path.centerlineMm.slice(1).some((b, i) => {
    const a = path.centerlineMm[i]
    const projection = projectToSegment(point, a, b)
    if (projection && path.kind === 'bridge' && ((i === 0 && projection.along < -tolerance)
      || (i === path.centerlineMm.length - 2 && projection.along > projection.length + tolerance))) return false
    return distance(point, projection?.point ?? a) <= path.widthMm / 2 + tolerance
  })
}

const pathLayer: Record<PathV2['kind'], number> = { road: 0, bridge: 1, stairs: 2, ramp: 2 }

function sameHit(a: HitResult2D, b: HitResult2D): boolean {
  if (a.kind !== b.kind || a.id !== b.id) return false
  if (a.kind === 'opening' && b.kind === 'opening') return a.wallId === b.wallId
  return true
}

function pointInRoom2D(ptMm: PointMm, room: WorldViewV2['rooms'][number]): boolean {
  if (!pointInPolygonMm(ptMm, room.polygonMm)) return false
  if (room.holesMm?.length) {
    for (const hole of room.holesMm) {
      if (hole.length >= 3 && pointInPolygonMm(ptMm, hole)) return false
    }
  }
  return true
}

function hitKey(hit: HitResult2D): string {
  return hit.kind === 'opening' ? `${hit.kind}:${hit.wallId}:${hit.id}` : `${hit.kind}:${hit.id}`
}

/**
 * Returns every hit at `ptMm` ordered top-to-bottom:
 * openings -> props -> notes -> lights -> walls -> decals -> paths -> rooms -> water -> ground terrain -> privacyMasks.
 * Deduplicated by `(kind, id, wallId)`. Its `[0]` element matches `hitTestWorldView2D`.
 */
export function hitTestStackWorldView2D(source: WorldViewV2, ptMm: PointMm, toleranceMm = 120, planSlice?: ResolvedPlanViewSlice): HitResult2D[] {
  if (blocksPlanPoint(matchingPlanSlice2D(source, planSlice), ptMm)) return []
  const view = visibleLayerView2D(source)
  const tolerance = Number.isFinite(toleranceMm) ? Math.max(0, toleranceMm) : 120
  const bounds = pointBounds(ptMm)
  const matchingMasks = view.privacyMasks.filter(candidate => pointInPrivacyMask2D(candidate, ptMm))
  if (matchingMasks.length && view.audience === 'player') {
    return [{ kind: 'privacyMask', id: matchingMasks.at(-1)!.id }]
  }
  const hidden = (point: PointMm) => maskedForPlayer(view, point)

  const openingHits: { hit: HitResult2D; score: number; order: number }[] = []
  const wallHits: { hit: HitResult2D; score: number; order: number }[] = []
  let wallOrder = 0
  let openingOrder = 0
  for (const wall of queryWalls(view.walls, bounds, tolerance * Math.SQRT2)) {
    const order = wallOrder++
    const projection = projectToSegment(ptMm, wall.startMm, wall.endMm)
    if (!projection || Math.abs(projection.across) > wall.thicknessMm / 2 + tolerance) continue
    for (const opening of wall.openings) {
      const oOrder = openingOrder++
      const fromCenter = Math.abs(projection.along - opening.centerOffsetMm)
      if (fromCenter > opening.widthMm / 2 + tolerance) continue
      const score = Math.hypot(projection.across, Math.max(0, fromCenter - opening.widthMm / 2))
      openingHits.push({ hit: { kind: 'opening', id: opening.id, wallId: wall.id }, score, order: oOrder })
    }
    if (projection.along >= -tolerance && projection.along <= projection.length + tolerance) {
      wallHits.push({ hit: { kind: 'wall', id: wall.id }, score: distance(ptMm, projection.point), order })
    }
  }
  openingHits.sort((a, b) => a.score - b.score || a.order - b.order)
  wallHits.sort((a, b) => a.score - b.score || a.order - b.order)

  const propHits: { prop: PropV2; order: number }[] = []
  const grid = getTacticalGrid(view)
  let propOrder = 0
  for (const prop of queryProps(view.props, bounds, tolerance * Math.SQRT2, grid.sizeMm)) {
    const order = propOrder++
    if (!propContains(prop, ptMm, tolerance, grid) || hidden(prop.positionMm)) continue
    propHits.push({ prop, order })
  }
  propHits.sort((a, b) =>
    propLayerOrder2D[b.prop.layer] - propLayerOrder2D[a.prop.layer]
    || b.prop.elevationMm - a.prop.elevationMm
    || b.order - a.order)

  const noteHits = queryNotes(view.notes, bounds, tolerance + 300)
    .filter(note => noteContains(note, ptMm, tolerance) && !hidden(note.positionMm))
    .reverse()
  const lightHits = queryLights(view.lights, bounds, tolerance + 100)
    .filter(light => distance(ptMm, light.positionMm) <= tolerance + 100 && !hidden(light.positionMm))
    .reverse()
  const decalHits = view.decals?.length
    ? queryDecals(view.decals, bounds, tolerance)
      .filter(decal => isDecalVisibleToView(view, decal) && decalContains(decal, ptMm, tolerance))
      .reverse()
    : []

  const pathHits: { path: PathV2; order: number }[] = []
  let pathOrder = 0
  for (const path of queryPaths(view.paths, bounds, tolerance)) {
    const order = pathOrder++
    if (pathContains(path, ptMm, tolerance)) pathHits.push({ path, order })
  }
  pathHits.sort((a, b) =>
    pathLayer[b.path.kind] - pathLayer[a.path.kind]
    || b.path.elevationMm - a.path.elevationMm
    || b.order - a.order)

  const roomHits: { room: WorldViewV2['rooms'][number]; order: number }[] = []
  let roomOrder = 0
  for (const candidate of queryRooms(view.rooms, bounds)) {
    const order = roomOrder++
    if (pointInRoom2D(ptMm, candidate)) roomHits.push({ room: candidate, order })
  }
  roomHits.sort((a, b) => b.room.elevationMm - a.room.elevationMm || b.order - a.order)

  const terrainHits = queryTerrain(view.terrainAreas, bounds).filter(candidate => pointInPolygonMm(ptMm, candidate.polygonMm))
  const waterMatches = new Set(terrainHits.filter(area => area.kind === 'water'))
  const orderedWater = waterMatches.size
    ? canvasFluidField(view).areas.filter(area => waterMatches.has(area))
    : []
  const groundHits: { area: TerrainAreaV2; order: number }[] = []
  let terrainOrder = 0
  for (const candidate of terrainHits) {
    const order = terrainOrder++
    if (candidate.kind === 'ground') groundHits.push({ area: candidate, order })
  }
  groundHits.sort((a, b) => b.area.priority - a.area.priority || b.order - a.order)

  const result: HitResult2D[] = []
  const seen = new Set<string>()
  const push = (hit: HitResult2D) => {
    const key = hitKey(hit)
    if (seen.has(key)) return
    seen.add(key)
    result.push(hit)
  }

  for (const entry of openingHits) push(entry.hit)
  for (const entry of propHits) push({ kind: 'prop', id: entry.prop.id })
  for (const note of noteHits) push({ kind: 'note', id: note.id })
  for (const light of lightHits) push({ kind: 'light', id: light.id })
  for (const entry of wallHits) push(entry.hit)
  for (const decal of decalHits) push({ kind: 'decal', id: decal.id })
  for (const entry of pathHits) push({ kind: 'path', id: entry.path.id })
  for (const entry of roomHits) push({ kind: 'room', id: entry.room.id })
  for (const water of orderedWater) push({ kind: 'terrainArea', id: water.id })
  for (const entry of groundHits) push({ kind: 'terrainArea', id: entry.area.id })
  for (let i = matchingMasks.length - 1; i >= 0; i--) push({ kind: 'privacyMask', id: matchingMasks[i].id })
  return result
}

export function hitTestWorldView2D(source: WorldViewV2, ptMm: PointMm, toleranceMm = 120, planSlice?: ResolvedPlanViewSlice): HitResult2D | null {
  if (blocksPlanPoint(matchingPlanSlice2D(source, planSlice), ptMm)) return null
  const view = visibleLayerView2D(source)
  const tolerance = Number.isFinite(toleranceMm) ? Math.max(0, toleranceMm) : 120
  const bounds = pointBounds(ptMm)
  const mask = view.privacyMasks.findLast(candidate => pointInPrivacyMask2D(candidate, ptMm))
  if (mask && view.audience === 'player') return { kind: 'privacyMask', id: mask.id }
  const hidden = (point: PointMm) => maskedForPlayer(view, point)

  let openingHit: HitResult2D | null = null
  let openingDistance = Infinity
  let wallHit: HitResult2D | null = null
  let wallDistance = Infinity
  for (const wall of queryWalls(view.walls, bounds, tolerance * Math.SQRT2)) {
    const projection = projectToSegment(ptMm, wall.startMm, wall.endMm)
    if (!projection || Math.abs(projection.across) > wall.thicknessMm / 2 + tolerance) continue
    for (const opening of wall.openings) {
      const fromCenter = Math.abs(projection.along - opening.centerOffsetMm)
      if (fromCenter > opening.widthMm / 2 + tolerance) continue
      const score = Math.hypot(projection.across, Math.max(0, fromCenter - opening.widthMm / 2))
      if (score < openingDistance) {
        openingDistance = score
        openingHit = { kind: 'opening', id: opening.id, wallId: wall.id }
      }
    }
    if (projection.along >= -tolerance && projection.along <= projection.length + tolerance) {
      const score = distance(ptMm, projection.point)
      if (score < wallDistance) {
        wallDistance = score
        wallHit = { kind: 'wall', id: wall.id }
      }
    }
  }
  if (openingHit) return openingHit

  let topProp: PropV2 | undefined
  const grid = getTacticalGrid(view)
  for (const prop of queryProps(view.props, bounds, tolerance * Math.SQRT2, grid.sizeMm)) {
    if (!propContains(prop, ptMm, tolerance, grid) || hidden(prop.positionMm)) continue
    if (!topProp || propLayerOrder2D[prop.layer] > propLayerOrder2D[topProp.layer]
      || (prop.layer === topProp.layer && prop.elevationMm >= topProp.elevationMm)) topProp = prop
  }
  if (topProp) return { kind: 'prop', id: topProp.id }
  const note = queryNotes(view.notes, bounds, tolerance + 300)
    .findLast(note => noteContains(note, ptMm, tolerance) && !hidden(note.positionMm))
  if (note) return { kind: 'note', id: note.id }
  const light = queryLights(view.lights, bounds, tolerance + 100)
    .findLast(light => distance(ptMm, light.positionMm) <= tolerance + 100 && !hidden(light.positionMm))
  if (light) return { kind: 'light', id: light.id }
  if (wallHit) return wallHit
  if (view.decals?.length) {
    const decal = queryDecals(view.decals, bounds, tolerance)
      .findLast(candidate => isDecalVisibleToView(view, candidate) && decalContains(candidate, ptMm, tolerance))
    if (decal) return { kind: 'decal', id: decal.id }
  }

  let topPath: PathV2 | undefined
  for (const path of queryPaths(view.paths, bounds, tolerance)) {
    if (pathContains(path, ptMm, tolerance) && (!topPath || pathLayer[path.kind] > pathLayer[topPath.kind]
      || (pathLayer[path.kind] === pathLayer[topPath.kind] && path.elevationMm >= topPath.elevationMm))) topPath = path
  }
  if (topPath) return { kind: 'path', id: topPath.id }
  const room = queryRooms(view.rooms, bounds).reduce<WorldViewV2['rooms'][number] | undefined>((top, candidate) =>
    (!top || candidate.elevationMm >= top.elevationMm) && pointInRoom2D(ptMm, candidate) ? candidate : top, undefined)
  if (room) return { kind: 'room', id: room.id }
  const terrainHits = queryTerrain(view.terrainAreas, bounds).filter(candidate => pointInPolygonMm(ptMm, candidate.polygonMm))
  const waterHits = terrainHits.filter(area => area.kind === 'water')
  if (waterHits.length) {
    const matches = new Set(waterHits)
    const front = canvasFluidField(view).areas.find(area => matches.has(area))
    if (front) return { kind: 'terrainArea', id: front.id }
  }
  const area = terrainHits.reduce<TerrainAreaV2 | undefined>((top, candidate) =>
    candidate.kind === 'ground' && (!top || candidate.priority >= top.priority) ? candidate : top, undefined)
  if (area) return { kind: 'terrainArea', id: area.id }
  return mask ? { kind: 'privacyMask', id: mask.id } : null
}

function boundsBetween(a: PointMm, b: PointMm): BoundsMm {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

/** Clip the rotated footprint to the four marquee edges, retaining edge and point contacts. */
function clippedFootprint(prop: PropV2, box: BoundsMm, footprint?: { width: number; depth: number }): PointMm[] {
  const scale = (prop.scale ?? 1) / 2
  const w = footprint ? footprint.width / 2 : prop.sizeMm.width * scale
  const h = footprint ? footprint.depth / 2 : prop.sizeMm.depth * scale
  const { cos, sin } = propRotationAxes(prop.rotationDeg)
  let points = rectangle({ x: -w, y: -h }, { x: w, y: h }).map(({ x, y }) => ({
    x: prop.positionMm.x + x * cos - y * sin, y: prop.positionMm.y + x * sin + y * cos,
  }))
  for (const [axis, edge, sign] of [['x', box.x, 1], ['x', box.x + box.width, -1],
    ['y', box.y, 1], ['y', box.y + box.height, -1]] as const) {
    let a = points.at(-1)
    if (!a) break
    const clipped: PointMm[] = []
    for (const b of points) {
      const from = (a[axis] - edge) * sign
      const to = (b[axis] - edge) * sign
      if ((from < 0) !== (to < 0)) {
        const t = from / (from - to)
        clipped.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), [axis]: edge })
      }
      if (to >= 0) clipped.push(b)
      a = b
    }
    points = clipped
  }
  return points
}

function exposedFootprint(points: PointMm[], masks: readonly ResolvedMaskPolygonV2[], hidden: (point: PointMm) => boolean,
  hasUnmaskedArea?: (points: PointMm[]) => boolean): boolean {
  if (!points.length) return false
  if (!hasUnmaskedArea || points.some(point => !hidden(point))) return true
  const first = points[0]
  const axis = points.every(p => p.y === first.y) ? 'x' : points.every(p => p.x === first.x) ? 'y' : null
  if (!axis) return hasUnmaskedArea(points)

  // A zero-area contact can cross a gap between masks. Test each interval between mask edges.
  const across = axis === 'x' ? 'y' : 'x'
  const min = Math.min(...points.map(p => p[axis]))
  const max = Math.max(...points.map(p => p[axis]))
  if (min === max) return false
  const cuts = [min, max]
  for (const mask of masks) for (const ring of [mask.outerMm, ...mask.holesMm]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      if (a[across] === first[across] && a[axis] > min && a[axis] < max) cuts.push(a[axis])
      if ((a[across] > first[across]) === (b[across] > first[across])) continue
      const t = (first[across] - a[across]) / (b[across] - a[across])
      const cut = a[axis] + t * (b[axis] - a[axis])
      if (cut > min && cut < max) cuts.push(cut)
    }
  }
  cuts.sort((a, b) => a - b)
  return cuts.some((cut, i) => i > 0 && cut > cuts[i - 1] && !hidden({ ...first, [axis]: (cuts[i - 1] + cut) / 2 }))
}

export function hitTestRectWorldView2D(source: WorldViewV2, rectMm: BoundsMm, slice?: ResolvedPlanViewSlice): HitResult2D[] {
  const view = visibleLayerView2D(source)
  const planSlice = matchingPlanSlice2D(view, slice)
  if (planSlice?.readOnly) return []
  const box = boundsBetween(rectMm, { x: rectMm.x + rectMm.width, y: rectMm.y + rectMm.height })
  const contains = (p: PointMm) => p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height
  const upper = planOcclusionMasks(planSlice)
  const masks = view.audience === 'player' ? [...view.privacyMasks, ...upper] : upper
  const hasUnmaskedArea = masks.length ? createUnmaskedAreaTest(masks) : undefined
  const hidden = (point: PointMm) => maskedForPlayer(view, point) || isPlanPointOccluded(planSlice, point)
  const grid = getTacticalGrid(view)
  const hits: HitResult2D[] = []
  // Only a fully enclosed room joins a plan group. A marquee drawn inside
  // a furnished room keeps selecting furniture without grabbing the room.
  if (view.audience === 'gm') for (const room of view.rooms) {
    if (room.polygonMm.every(contains) && (!hasUnmaskedArea || hasUnmaskedArea(room.polygonMm))) hits.push({ kind: 'room', id: room.id })
  }
  for (const prop of queryProps(view.props, box, 0, grid.sizeMm)) {
    if (maskedForPlayer(view, prop.positionMm)) continue
    const hit = contains(prop.positionMm) && !hidden(prop.positionMm)
      || exposedFootprint(clippedFootprint(prop, box), masks, hidden, hasUnmaskedArea)
      || (prop.token && exposedFootprint(clippedFootprint(prop, box, getTokenFootprintMm(prop.token, grid)), masks, hidden, hasUnmaskedArea))
    if (hit) hits.push({ kind: 'prop', id: prop.id })
  }
  for (const [kind, entities] of [['light', queryLights(view.lights, box)], ['note', queryNotes(view.notes, box)]] as const) {
    for (const entity of entities) {
      if (contains(entity.positionMm) && !hidden(entity.positionMm)) hits.push({ kind, id: entity.id })
    }
  }
  if (view.decals?.length) {
    for (const decal of queryDecals(view.decals, box)) {
      if (contains(decal.positionMm) && isDecalVisibleToView(view, decal)) hits.push({ kind: 'decal', id: decal.id })
    }
  }
  return hits
}

export interface WallSnap2D {
  wallId: Id
  centerOffsetMm: number
  pointMm: PointMm
  angleRad: number
}

function wallSnap(wall: WallV2, projection: NonNullable<ReturnType<typeof projectToSegment>>): WallSnap2D {
  return { wallId: wall.id, centerOffsetMm: projection.offset, pointMm: integerPoint(projection.point),
    angleRad: Math.atan2(wall.endMm.y - wall.startMm.y, wall.endMm.x - wall.startMm.x) }
}

export function findClosestWallSnap(source: WorldViewV2, ptMm: PointMm, maxDistMm = 450): WallSnap2D | null {
  const view = visibleLayerView2D(source)
  if (!(maxDistMm >= 0)) return null
  const masks = view.audience === 'player' ? view.privacyMasks : []
  if (masks.some(mask => pointInPrivacyMask2D(mask, ptMm))) return null
  let closest: WallSnap2D | null = null
  let minDistance = maxDistMm
  for (const wall of Number.isFinite(maxDistMm) ? queryWalls(view.walls, pointBounds(ptMm), maxDistMm) : view.walls) {
    const projection = projectToSegment(ptMm, wall.startMm, wall.endMm)
    if (!projection) continue
    const separation = distance(ptMm, projection.point)
    if (separation > minDistance || (closest && separation === minDistance)) continue
    if (masks.some(mask => pointInPrivacyMask2D(mask, projection.point))) continue
    minDistance = separation
    closest = wallSnap(wall, projection)
  }
  return closest
}

export type PropStamp2D = Pick<PropV2, 'category' | 'sizeMm'> & Partial<Omit<PropV2, 'id' | 'floorId' | 'positionMm' | 'category' | 'sizeMm'>>

export interface RoomCarveConfig2D {
  carveKind: RoomCarveKind
  operation: 'add' | 'erase'
  brushWidthMm: number
  mergeExplicit?: boolean
}

export interface PropLineConfig2D {
  spacingMm: number
  stamp: PropAppearance2D
  jitterMm?: number
  angleJitterDeg?: number
  seed?: number
}

/** Sample evenly spaced, tangent-aligned prop ghost stamps along a polyline. */
export function samplePropLineStamps2D(pointsMm: readonly PointMm[], config: PropLineConfig2D): PropAppearance2D[] {
  if (pointsMm.length < 2) return []
  const spacing = Math.max(50, Number.isFinite(config.spacingMm) ? config.spacingMm : 1000)
  const jitter = Math.max(0, config.jitterMm ?? 0)
  const angleJitter = Math.max(0, config.angleJitterDeg ?? 0)
  const seed = config.seed ?? 1
  const out: PropAppearance2D[] = []
  let carry = 0
  let stampIndex = 0
  for (let i = 1; i < pointsMm.length; i++) {
    const a = pointsMm[i - 1]
    const b = pointsMm[i]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const segLen = Math.hypot(dx, dy)
    if (segLen < 1) continue
    const tx = dx / segLen
    const ty = dy / segLen
    const nx = -ty
    const ny = tx
    const baseDeg = Math.atan2(ty, tx) * 180 / Math.PI
    let s = carry
    while (s <= segLen) {
      const h1 = cartographyHash(`prop-line:${seed}:${stampIndex}:1`) / 4294967296 - 0.5
      const h2 = cartographyHash(`prop-line:${seed}:${stampIndex}:2`) / 4294967296 - 0.5
      const h3 = cartographyHash(`prop-line:${seed}:${stampIndex}:3`) / 4294967296 - 0.5
      const px = a.x + tx * s + (jitter > 0 ? nx * h1 * 2 * jitter + tx * h2 * jitter : 0)
      const py = a.y + ty * s + (jitter > 0 ? ny * h1 * 2 * jitter + ty * h2 * jitter : 0)
      const rot = baseDeg + (angleJitter > 0 ? h3 * 2 * angleJitter : 0)
      out.push({
        ...config.stamp,
        positionMm: integerPoint({ x: px, y: py }),
        rotationDeg: ((rot % 360) + 360) % 360,
      })
      stampIndex++
      s += spacing
    }
    carry = s - segLen
  }
  return out
}

export interface EditorToolConfig2D {
  shapeMode?: DrawShapeMode
  brushWidthMm?: number
  riverStroke?: boolean
  wallMode?: WallDrawMode
  scatter?: PropScatterConfig2D
  roomCarve?: RoomCarveConfig2D
  propLine?: PropLineConfig2D
  snapMode?: SnapMode2D
  /** Editing step in millimetres. Zero disables rounding to the editing grid. */
  snapMm?: SnapStepMm
  followGrid?: boolean
  snapToEndpoints?: boolean
  snapToEdges?: boolean
  /** Legacy edge control. Prefer snapToEdges. */
  snapToRoomEdges?: boolean
  wallThicknessMm?: number
  openingWidthMm?: number
  pathWidthMm?: number
  /** Let a host with configurable shortcuts control the prop angle. */
  externalStampRotation?: boolean
  prop?: PropStamp2D
  propGroup?: readonly (PropStamp2D & { offsetMm: PointMm; rotationDeg: number })[]
  lightRadiusMm?: number
  naturalBrush?: NaturalBrushConfig2D
  environmentBrush?: Omit<EnvironmentStrokeV2, 'pointsMm'>
  decalStamp?: { kind: DecalKind; widthMm: number; depthMm: number; rotationDeg: number; opacity: number; tint?: string; seed: number }
  noteConfig?: { mode: 'pin' | 'curved-label' | 'note'; pinNumber?: number; pinTone?: NotePinTone; labelStyle?: MapLetteringStyle; labelText?: string; fontScale?: number }
}

export type NaturalBrushConfig2D<Stroke extends NaturalSurfaceStrokeV2 = NaturalSurfaceStrokeV2> =
  Stroke extends NaturalSurfaceStrokeV2 ? Omit<Stroke, 'pointsMm'> : never

export type { TerrainSculptConfig }

export type EditorDraft2D =
  | { tool: 'room' | 'terrain' | 'water' | 'mask'; polygonMm: PointMm[]; riverStroke?: { centerlineMm: PointMm[]; widthMm: number }; tower?: { centerMm: PointMm; radiusMm: number } }
  | { kind: 'room-carve'; operation: 'add' | 'erase'; polygonMm: PointMm[]; mode: 'brush' | 'rect' | 'polygon' }
  | { kind: 'prop-line'; pointsMm: PointMm[] }
  | { tool: 'wall'; startMm: PointMm; endMm: PointMm; thicknessMm: number }
  | { tool: 'door' | 'window'; wallId: Id; centerOffsetMm: number; widthMm: number }
  | { tool: 'road' | 'bridge'; centerlineMm: PointMm[]; widthMm: number }
  | { tool: 'stairs' | 'ramp'; kind: 'path'; pathKind: 'stairs' | 'ramp'; centerlineMm: PointMm[]; widthMm: number }
  | ({ tool: 'prop'; positionMm: PointMm; rotationDeg: number } & PropStamp2D)
  | { tool: 'light'; positionMm: PointMm; radiusMm: number }
  | { tool: 'note'; positionMm: PointMm }
  | { tool: 'decal'; positionMm: PointMm }
  | { tool: 'note-curve'; positionMm: PointMm; curvePointsMm: PointMm[] }

export interface PointDraftState2D {
  pointCount: number
  canFinish: boolean
  canRedo: boolean
  extendingPathId?: Id
}

export interface PointDraftSnapshot2D {
  sourceId: Id
  floorId: Id
  tool: Tool2D
  /** When extending a path, the first point is the original endpoint. */
  pointsMm: readonly PointMm[]
  /** Last entry is the next point to redo. */
  redoPointsMm: readonly PointMm[]
  extendingPathId?: Id
}

export interface Editor2DCallbacks {
  /** The host may lock a visible category without changing the document layers. */
  isSelectionLocked?(item: HitResult2D): boolean
  onCreateWallChain?: (input: { pointsMm: PointMm[]; thicknessMm: number }) => void
  onPointDraftChange?: (state: PointDraftState2D | null) => void
  onDrawingError?: (message: string) => void
  onReshapeRoom?: (roomId: Id, polygonMm: PointMm[]) => void
  onMoveRoom?: (roomId: Id, deltaMm: PointMm) => void
  onUpdateWallGeometry?: (wallId: Id, patch: { startMm?: PointMm; endMm?: PointMm }) => void
  onMoveWall?: (wallId: Id, deltaMm: PointMm) => void
  onUpdateOpeningGeometry?: (wallId: Id, openingId: Id, patch: { centerOffsetMm?: number; widthMm?: number }) => void
  onUpdateTerrainPolygon?: (id: Id, polygonMm: PointMm[]) => void
  /** In resizable patches, dragging the midpoint moves the edge. Shift keeps vertex insertion. */
  resizeTerrainEdge?: (id: Id) => boolean
  onMoveTerrainArea?: (id: Id, deltaMm: PointMm) => void
  onDistrictPointer?: (phase: 'start' | 'move' | 'end' | 'cancel', point: PointMm) => void
  onEditFluid?: (id: Id, patch: Partial<FluidSettingsV2>) => void
  /** Returning false preserves a path extension draft when the edit is rejected. */
  onUpdatePathPoints?: (id: Id, centerlineMm: PointMm[]) => unknown
  onMovePath?: (id: Id, deltaMm: PointMm) => void
  onUpdatePrivacyMaskPolygon?: (id: Id, polygonMm: PointMm[]) => void
  onMovePrivacyMask?: (id: Id, deltaMm: PointMm) => void
  onTransformProp?: (id: Id, patch: { rotationDeg?: number; scale?: number }) => void
  onScatterProps?: (placements: ScatterPlacementMm[]) => void
  onSelect?(hit: HitResult2D | null): void
  onSelectEscarpment?(id: Id): void
  onSelectionChange?(items: HitResult2D[]): void
  onBatchMove?(items: HitResult2D[], deltaMm: PointMm): void
  onContextMenu?(info: { clientX: number; clientY: number; worldMm: PointMm; hit: HitResult2D | null; hits: HitResult2D[] }): void
  onOverlapCycle?(info: { hit: HitResult2D; index: number; total: number }): void
  onEyedropperHover?(info: { worldMm: PointMm; clientX: number; clientY: number; hit: HitResult2D | null } | null): void
  onEyedropperPick?(info: { worldMm: PointMm; hit: HitResult2D | null }): void
  onEyedropperCancel?(): void
  onCreate?(draft: EditorDraft2D): void
  onCheckPlacement?(draft: EditorDraft2D): string | undefined
  onCheckMove?(items: readonly HitResult2D[], deltaMm: PointMm): string | undefined
  onMoveProp?(id: Id, newPosMm: PointMm): void
  onMoveDecals?: (ids: Id[], deltaMm: PointMm) => void
  onAddPropSightline?(propId: Id, segmentLocalMm: [PointMm, PointMm]): void
  onCommitHeightfield?: (heightfield: TerrainHeightfieldV2, landform?: TerrainLandformStampV2) => void
  onTerrainPreview?: (preview?: TerrainStrokePreview) => void
  onTerrainReading?: (reading?: ReturnType<typeof inspectTerrain>) => void
  /** Return true when a new world is being published so its preview can stay live until then. */
  onCommitEnvironmentStroke?: (floorId: Id, stroke: EnvironmentStrokeV2) => boolean | void
  onPreviewEnvironmentStroke?: (stroke?: EnvironmentStrokeV2) => void
  onCommitNaturalStroke?: (floorId: Id, stroke: NaturalSurfaceStrokeV2) => void
}

export interface Canvas2DEditorOptions extends Editor2DCallbacks {
  view?: WorldViewV2
  /** The host sizes the canvas with CSS independently of the backing bitmap. */
  cssSized?: boolean
  renderOptions?: Render2DOptions
  surfaceTheme?: SurfaceTheme2D
  /** The workspace owns this cache for one map, floor and audience. */
  planLayers?: PlanLayerCache2D
  /** The host's drawing commands expand the floor bounds to include the committed geometry. */
  autoExpandBounds?: boolean
}

type RectTool = 'room' | 'terrain' | 'water' | 'mask'
type PathTool = PathV2['kind']
type OpeningPreview2D = (PreviewOverlay2D & { kind: 'wallSnap' } & WallSnap2D) | (PreviewOverlay2D & { kind?: 'overlay' })
type PointSnapConfig2D = {
  angleFrom?: PointMm
  structure?: StructureSnap2D
  prop?: PropSnap2D
  ignoredProps?: { has(id: Id): boolean }
  defaultStepMm?: number
}
type TerrainSculptGesture = {
  kind: 'sculpt'; pointerId: number; config: TerrainSculptConfig; stroke: TerrainStroke
}
type NaturalBrushGesture = {
  kind: 'nature'; pointerId: number; floorId: Id; stroke: NaturalSurfaceStrokeV2 | EnvironmentStrokeV2; pointSpacingMm: number
}
type GeometryChange =
  | { kind: 'vertices'; points: PointMm[]; valid: boolean; boundary?: readonly PointMm[] }
  | { kind: 'translation'; delta: PointMm; boundary?: readonly PointMm[] }
  | { kind: 'endpoint'; patch: { startMm?: PointMm; endMm?: PointMm } }
  | { kind: 'opening'; patch: { centerOffsetMm: number; widthMm?: number } }
  | { kind: 'transform'; patch: { rotationDeg?: number; scale?: number } }

type GeometryGesture = {
  kind: 'geometry'; pointerId: number; selection: HitResult2D; handle?: SelectionHandle2D
  startMm: PointMm; startPx: ScreenPoint; clickHit?: HitResult2D; change?: GeometryChange; hud?: string; guide?: SnapGuide2D; invalidReason?: string
}
type BrushStroke = { widthMm: number; river: boolean; result?: StrokeFootprintMm & { centerlineMm?: PointMm[] } }
type StrokeGesture = {
  kind: 'stroke'; pointerId: number; points: PointMm[]; seed: number; placements: ScatterPlacementMm[]; brush?: BrushStroke
}
type Gesture =
  | GeometryGesture | StrokeGesture | FluidCanvasGesture
  | TerrainSculptGesture | NaturalBrushGesture
  | { kind: 'pan'; pointerId: number; startPx: ScreenPoint; centerMm: PointMm; moved?: boolean; click?: HitResult2D[]; place?: boolean; context?: boolean; lockedWarning?: boolean }
  | { kind: 'district'; pointerId: number; pointMm: PointMm }
  | { kind: 'draw'; pointerId: number; startPx: ScreenPoint; startMm: PointMm; straightPath: boolean }
  | { kind: 'noteCurve'; pointerId: number; startPx: ScreenPoint; points: PointMm[] }
  | { kind: 'sightline'; pointerId: number; startMm: PointMm; propId: Id; transform: PropPlanTransform }
  | { kind: 'marquee'; pointerId: number; startPx: ScreenPoint; startMm: PointMm; hit: HitResult2D | null; additive: boolean; bounds?: BoundsMm }
  | { kind: 'move'; pointerId: number; startPx: ScreenPoint; startMm: PointMm; anchorMm: PointMm; deltaMm: PointMm;
      items: MovableHit[]; origins: Map<Id, PointMm>; clickSelection?: HitResult2D[]; anchorId: Id; moved: boolean; guide?: SnapGuide2D }

type MovableHit = BatchEntityRef | { kind: 'decal'; id: Id }

function isMovable(hit: HitResult2D | null): hit is MovableHit {
  return hit?.kind === 'prop' || hit?.kind === 'light' || hit?.kind === 'note' || hit?.kind === 'decal'
}

function supportsPlanGroup(hit: HitResult2D) {
  return hit.kind === 'room' || isMovable(hit)
}

export function togglePlanSelection(items: readonly HitResult2D[], hit: HitResult2D | null): HitResult2D[] {
  if (!hit) return [...items]
  if (!supportsPlanGroup(hit)) return [hit]
  const group = items.filter(supportsPlanGroup)
  const index = group.findIndex(item => item.kind === hit.kind && item.id === hit.id)
  return index < 0 ? [...group, hit] : group.toSpliced(index, 1)
}

function uniqueHits(items: readonly HitResult2D[]): HitResult2D[] {
  return [...new Map(items.map(item => [`${item.kind}:${item.id}`, item])).values()]
}

function indexMovables(view: WorldViewV2) {
  type Movable = { positionMm: PointMm; locked: boolean } & (
    { kind: 'prop'; entity: PropV2 } | { kind: 'light'; entity: LightV2 } | { kind: 'note'; entity: NoteV2 } | { kind: 'decal'; entity: DecalV2 }
  )
  const index = new Map<Id, Movable>()
  for (const [kind, entities] of [['prop', view.props], ['light', view.lights], ['note', view.notes], ['decal', view.decals ?? []]] as const) {
    for (const entity of entities) {
      const { id, positionMm, layerId } = entity
      if (kind === 'decal' && !isDecalVisibleToView(view, entity as DecalV2)) continue
      if (kind !== 'decal' && maskedForPlayer(view, positionMm)) continue
      index.set(id, { kind, positionMm, locked: isLayerLocked(view, layerId), entity } as Movable)
    }
  }
  return index
}

// Painting and navigating a whole forest need no per-item edit records.
// Bind to this snapshot since setView validates a live drag before swapping views.
function movableLookup(view: WorldViewV2) {
  let index: ReturnType<typeof indexMovables> | undefined
  return { get: (id: Id) => (index ??= indexMovables(view)).get(id) }
}

const defaultStamp: PropStamp2D = { category: 'crate', sizeMm: { width: 750, depth: 650, height: 620 } }
const defaultPanZoom = 50
const DEFAULT_MIN_ZOOM = 8
const MAX_ZOOM = 260
const TAP_PX = 5
const MIN_POLYGON_AREA_MM2 = 10_000
const OPENING_MARGIN_MM = 50

const brushIssues = {
  hole: '笔划围成孔洞，可分段绘制',
  complex: '笔划过于复杂，可分段绘制',
  invalid: '此笔划无法生成轮廓',
}

function fittedZoom(viewport: Viewport2D, bounds: BoundsMm): number {
  const { widthPx, heightPx } = viewport
  const padding = Math.min(28, widthPx * 0.12, heightPx * 0.12)
  return Math.min(MAX_ZOOM, (widthPx - 2 * padding) * 1000 / bounds.width, (heightPx - 2 * padding) * 1000 / bounds.height)
}

function isRectTool(tool: Tool2D): tool is RectTool {
  return tool === 'room' || tool === 'terrain' || tool === 'water' || tool === 'mask'
}

function isPathTool(tool: Tool2D): tool is PathTool {
  return tool === 'road' || tool === 'bridge' || tool === 'stairs' || tool === 'ramp'
}

function isTerrainPaintTool(tool: Tool2D): tool is 'terrain' | 'water' {
  return tool === 'terrain' || tool === 'water'
}

function positiveMm(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.round(value) : fallback
}

/** Shared by the plan's drag and the sandbox's two-point construction. */
export function roundTowerDraft(centerMm: PointMm, rim: PointMm) {
  const radiusMm = Math.min(MAX_ROUND_TOWER_RADIUS_MM, Math.max(MIN_ROUND_TOWER_RADIUS_MM, Math.round(distance(centerMm, rim))))
  return { tool: 'room' as const, tower: { centerMm, radiusMm }, polygonMm: buildCirclePolygonMm(centerMm, radiusMm) }
}

function rectangle(a: PointMm, b: PointMm): PointMm[] {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const right = Math.max(a.x, b.x)
  const bottom = Math.max(a.y, b.y)
  return [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }]
}

function fitOpening(wall: WallV2, snap: WallSnap2D, width: number): (WallSnap2D & { widthMm: number }) | null {
  const length = distance(wall.startMm, wall.endMm)
  // Natural cavern walls are composed of shorter organic rock facets: adapt wider presets cleanly down to the facet span.
  const maxOrganicFit = wall.style === 'cavern-rock' ? Math.floor(length - 2 * OPENING_MARGIN_MM) : 0
  const targetWidth = wall.style === 'cavern-rock' && width > maxOrganicFit && maxOrganicFit >= 500
    ? maxOrganicFit
    : width
  const half = targetWidth / 2
  if (targetWidth > length) return null
  const offset = Math.max(half, Math.min(length - half, snap.centerOffsetMm))
  if (wall.openings.some(opening => Math.abs(opening.centerOffsetMm - offset) < (opening.widthMm + targetWidth) / 2)) return null
  const fit = clampOpeningOnWall(wall, offset, targetWidth)
  if (!fit || fit.widthMm !== targetWidth) return null
  return {
    ...snap,
    widthMm: fit.widthMm,
    centerOffsetMm: fit.centerOffsetMm,
    pointMm: integerPoint({ x: wall.startMm.x + Math.cos(snap.angleRad) * fit.centerOffsetMm,
      y: wall.startMm.y + Math.sin(snap.angleRad) * fit.centerOffsetMm }),
  }
}

function maskSourceId(id: Id): Id {
  // GM resolved components use the source mask ID followed by their component index.
  return id.replace(/:\d+$/, '')
}

function entityPoints(view: WorldViewV2, selection: HitResult2D, masks?: readonly PrivacyMaskV2[]): PointMm[] | undefined {
  const { id, kind } = selection
  switch (kind) {
    case 'room': return view.rooms.find(room => room.id === id)?.polygonMm
    case 'terrainArea': return view.terrainAreas.find(area => area.id === id)?.polygonMm
    case 'privacyMask': return masks?.find(mask => mask.id === maskSourceId(id))?.polygonMm
      ?? view.privacyMasks.find(mask => mask.id === id)?.outerMm
    case 'path': return view.paths.find(path => path.id === id)?.centerlineMm
  }
}

function translated(point: PointMm, delta: PointMm): PointMm {
  return { x: point.x + delta.x, y: point.y + delta.y }
}

function lengthLabel(mm: number): string { return `${(mm / 1000).toFixed(2)} m` }

function smoothStrokePoints(points: readonly PointMm[], closed: boolean): PointMm[] {
  return closed ? simplifyAndSmoothPolygonMm(points) : simplifyAndSmoothPolylineMm(points)
}

function areaLabel(points: readonly PointMm[]): string {
  return `${(polygonAreaMm2(points) / 1e6).toFixed(2)} m²`
}

function boundaryGuide(guide: SnapGuide2D, boundary: readonly PointMm[]): SnapGuide2D {
  let nearest: PointMm | undefined
  let separation = WALL_SNAP_MM + 1
  for (const point of boundary) {
    const gap = distance(guide.pointMm, point)
    if (gap < separation) {
      nearest = point
      separation = gap
    }
  }
  return nearest && separation > 0 ? { ...guide, kind: guide.kind === 'close' ? 'close' : 'shared', pointMm: nearest } : guide
}

function previewOpeningDrag(gesture: GeometryGesture, wall: WallV2, raw: PointMm, midpointTolerance = 0): void {
  const { startMm, handle, selection: { id } } = gesture
  const opening = wall.openings.find(o => o.id === id)
  const projection = projectToSegment(raw, wall.startMm, wall.endMm)
  const grab = projectToSegment(startMm, wall.startMm, wall.endMm)
  if (!opening || !projection || !grab) return
  const displacement = projection.along - grab.along
  const otherOpenings = wall.openings.filter(o => o.id !== id)
  let width = opening.widthMm, center = opening.centerOffsetMm + displacement
  let atMidpoint = false
  if (handle) {
    const side = handle.index === 0 ? -1 : 1
    const fixed = opening.centerOffsetMm - side * width / 2
    const boundary = side > 0
      ? Math.min(projection.length, ...otherOpenings.filter(o => o.centerOffsetMm > fixed).map(o => o.centerOffsetMm - o.widthMm / 2))
      : Math.max(0, ...otherOpenings.filter(o => o.centerOffsetMm < fixed).map(o => o.centerOffsetMm + o.widthMm / 2))
    width = Math.min(Math.floor(Math.abs(boundary - fixed)), Math.max(400, Math.round(width + side * displacement)))
    center = fixed + side * width / 2
  } else {
    let first = width / 2, last = projection.length - width / 2
    for (const other of otherOpenings) {
      const gap = (width + other.widthMm) / 2
      if (other.centerOffsetMm < opening.centerOffsetMm) first = Math.max(first, other.centerOffsetMm + gap)
      else last = Math.min(last, other.centerOffsetMm - gap)
    }
    center = Math.max(first, Math.min(last, center))
    const midpoint = projection.length / 2
    atMidpoint = midpointTolerance > 0 && Math.abs(center - midpoint) <= midpointTolerance && midpoint >= first && midpoint <= last
    if (atMidpoint) center = midpoint
  }
  const fit = clampOpeningOnWall(wall, center, width, id)
  if (fit && (!handle || fit.widthMm >= 400)) {
    gesture.change = { kind: 'opening', patch: handle ? fit : { centerOffsetMm: fit.centerOffsetMm } }
    const offset = fit.centerOffsetMm + (handle ? (handle.index === 0 ? -1 : 1) * fit.widthMm / 2 : 0)
    const t = offset / projection.length
    gesture.guide = { kind: atMidpoint ? 'midpoint' : 'wall', fromMm: raw,
      pointMm: { x: wall.startMm.x + (wall.endMm.x - wall.startMm.x) * t, y: wall.startMm.y + (wall.endMm.y - wall.startMm.y) * t },
      segments: [[wall.startMm, wall.endMm]] }
    gesture.hud = handle ? `宽 ${lengthLabel(fit.widthMm)}`
      : `距近端 ${lengthLabel(Math.min(fit.centerOffsetMm, projection.length - fit.centerOffsetMm))}`
  }
}

function previewPropTransform(gesture: GeometryGesture, prop: PropV2, raw: PointMm, handle: SelectionHandle2D, shift: boolean): void {
  const center = prop.positionMm
  if (handle.kind === 'rotation') {
    const angle = (p: PointMm) => Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI
    const value = prop.rotationDeg + angle(raw) - angle(gesture.startMm)
    const step = shift ? 15 : 1
    const rotationDeg = ((Math.round(value / step) * step) % 360 + 360) % 360
    gesture.change = { kind: 'transform', patch: { rotationDeg } }
    gesture.hud = `${rotationDeg}°`
  } else {
    const ratio = distance(raw, center) / Math.max(1, distance(gesture.startMm, center))
    const scale = Math.max(0.25, Math.min(4, Math.round((prop.scale ?? 1) * ratio * 100) / 100))
    gesture.change = { kind: 'transform', patch: { scale } }
    gesture.hud = `${scale.toFixed(2)}×`
  }
}

function geometryView(view: WorldViewV2, selection: HitResult2D, change: GeometryChange): WorldViewV2 {
  const { id, kind } = selection
  if (change.kind === 'transform') return { ...view, props: view.props.map(p => p.id === id ? { ...p, ...change.patch } : p) }
  if (selection.kind === 'opening' && change.kind === 'opening') return { ...view, walls: view.walls.map(w => w.id !== selection.wallId ? w : {
    ...w, openings: w.openings.map(o => o.id === id ? { ...o, ...change.patch } : o),
  }) }
  if (kind === 'wall') return { ...view, walls: view.walls.map(w => {
    if (w.id !== id) return w
    if (change.kind === 'endpoint') return resizeWallWithOpenings(w, change.patch.startMm ?? w.startMm, change.patch.endMm ?? w.endMm) ?? w
    return change.kind === 'translation' ? { ...w, startMm: translated(w.startMm, change.delta), endMm: translated(w.endMm, change.delta) } : w
  }) }
  if (change.kind !== 'translation' && change.kind !== 'vertices') return view
  if (change.kind === 'vertices' && !change.valid) return view
  const points = (original: PointMm[]) => change.boundary ? [...change.boundary]
    : change.kind === 'vertices' ? change.points : original.map(p => translated(p, change.delta))
  switch (kind) {
    case 'room': {
      const room = view.rooms.find(item => item.id === id)
      if (!room) return view
      const polygonMm = points(room.polygonMm)
      return room.tower || room.purpose === 'district-exterior' || view.buildings.some(item => item.profile && item.roomIds.includes(id))
        ? previewBuildingPlan2D(view, room, polygonMm, change.kind === 'translation' ? change.delta : undefined)
        : { ...view, rooms: view.rooms.map(item => item.id === id ? { ...item, polygonMm } : item) }
    }
    case 'path': {
      const ids = change.kind === 'translation' ? bridgeRailIds(view.paths, view.props, id) : undefined
      const props = ids?.size && change.kind === 'translation' ? view.props.map(p =>
        ids.has(p.id) ? { ...p, positionMm: translated(p.positionMm, change.delta) } : p) : view.props
      return { ...view, props, paths: view.paths.map(p => p.id === id ? { ...p, centerlineMm: points(p.centerlineMm) } : p) }
    }
    case 'terrainArea': return { ...view, terrainAreas: view.terrainAreas.map(a => {
      if (a.id !== id) return a
      const fluid = a.fluid && change.kind === 'translation' ? transformFluidSettingsMm(a.fluid, point => translated(point, change.delta)) : a.fluid
      return { ...a, polygonMm: points(a.polygonMm), fluid }
    }) }
    case 'privacyMask': return { ...view, privacyMasks: view.privacyMasks.map(m =>
      (change.kind === 'translation' ? maskSourceId(m.id) === maskSourceId(id) : m.id === id) ? { ...m, outerMm: points(m.outerMm) } : m) }
    default: return view
  }
}

export class SceneweaveCanvas2DEditor {
  private readonly ctx: CanvasRenderingContext2D
  private readonly host: Window | null
  private readonly motion?: EnvironmentMotion2D
  private placementMotion?: (now: number) => EnvironmentMotion2D['placement']
  private cameraRaster?: CameraRaster2D
  private stagePaint?: ReturnType<typeof prepareEditorStage>
  private sweep?: InkSweep2D
  private readonly observer: ResizeObserver | undefined
  private planStart?: number
  private opening?: Generator<void, HTMLCanvasElement>
  private repaintAfterOpening = false
  private assetReady = () => {
    // A completed background fill requests its own repaint. Let it publish
    // any arriving textures or section too, without cancelling the fill to
    // draw the same coarse ground a second time.
    this.cameraRaster = undefined
    this.motion?.cache.slices.clear()
    if (this.planStart !== undefined && this.motion?.fillingGround && !this.hasActiveGesture() && this.wheelEnd === undefined) return
    if (this.opening) this.repaintAfterOpening = true
    else this.requestRender()
  }
  private readonly textures = createTextureCache2D(this.assetReady)
  private readonly controller = new AbortController()
  private readonly originalTouchAction: string
  private readonly originalCursor: string
  private readonly originalWidth: string
  private readonly originalHeight: string
  private readonly addedTabIndex: boolean
  private managedCursor?: string
  private managedWidth?: string
  private managedHeight?: string
  private pendingBitmap?: { width: number; height: number }
  private view?: WorldViewV2
  private planSlice?: ResolvedPlanViewSlice
  private onionSkin: OnionSkinConfig2D | null = null
  private eyedropperActive = false
  private lastPointerWorldMm: PointMm | null = null
  private districtEdit?: DistrictEditOverlay
  private movables: ReturnType<typeof movableLookup> = new Map()
  private viewport: Viewport2D = { centerMm: { x: 0, y: 0 }, zoomPxPerM: defaultPanZoom, widthPx: 1, heightPx: 1 }
  private options: Render2DOptions
  private surfaceTheme: SurfaceTheme2D
  private traceOverlay = false
  private tool: Tool2D = 'select'
  private toolConfig: EditorToolConfig2D = {}
  private terrainSculptConfig: TerrainSculptConfig = { mode: 'raise', radiusMm: 2000, strengthMm: 500 }
  private terrainAnalysis: TerrainAnalysis = 'contours'
  private terrainPreview?: TerrainStrokePreview
  private fluidEditor: FluidEditorOptions2D | null = null
  private sightlineEditPropId: Id | null = null
  private cursor: ScreenPoint | null = null
  private editPointerMm?: PointMm
  private hoveredId: Id | null = null
  private gesture: Gesture | null = null
  private readonly touches = new Map<number, ScreenPoint>()
  private pinch: { ids: [number, number]; frame: PinchFrame; viewport: Viewport2D } | 'await-release' | null = null
  private shift = false
  private alt = false
  private strokeNumber = 0
  private focusedVertex?: { selection: HitResult2D; index: number }
  private floorProps: readonly PropV2[] = []
  private floorPropPositions?: PointMm[]
  private floorWalls: readonly WallV2[] = []
  private sourceMasks?: readonly PrivacyMaskV2[]
  private draftPoints: PointMm[] = []
  private draftRedoPoints: PointMm[] = []
  private extendingPathId?: Id
  private draftBoundary: readonly PointMm[] | null = null
  private draftClick?: SnapGuide2D
  private pointDraft: PointDraftState2D | null = null
  private drawingError?: NonNullable<PreviewOverlay2D['hud']>
  private rotationDeg = 0
  private space = false
  private frame: number | undefined
  private openingQueued = false
  private awaitingSize = false
  private wheelEnd?: number
  private fitOnResize = false
  private disposed = false

  constructor(private readonly canvas: HTMLCanvasElement, private readonly callbacks: Canvas2DEditorOptions = {}) {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas2D is unavailable')
    this.ctx = ctx
    this.host = canvas.ownerDocument.defaultView
    if (this.host?.requestAnimationFrame) {
      this.motion = new EnvironmentMotion2D(this.host, this.assetReady, callbacks.planLayers)
      canvas.ownerDocument.addEventListener('visibilitychange', () => {
        if (canvas.ownerDocument.hidden) {
          this.cancelOpening()
          this.motion?.cancel()
        } else this.invalidate()
      }, { signal: this.controller.signal })
    }
    const { surfaceTheme, ...renderOptions } = callbacks.renderOptions ?? {}
    this.options = renderOptions
    this.onionSkin = renderOptions.onionSkin ?? null
    this.surfaceTheme = callbacks.surfaceTheme ?? surfaceTheme ?? 'dark'
    this.originalTouchAction = canvas.style.touchAction
    this.originalCursor = canvas.style.cursor ?? ''
    this.originalWidth = canvas.style.width
    this.originalHeight = canvas.style.height
    this.addedTabIndex = !canvas.hasAttribute('tabindex')
    canvas.style.touchAction = 'none'
    if (this.addedTabIndex) canvas.tabIndex = 0

    const { signal } = this.controller
    canvas.addEventListener('pointerdown', this.onPointerDown, { signal })
    canvas.addEventListener('pointermove', this.onPointerMove, { signal })
    canvas.addEventListener('pointerup', this.onPointerUp, { signal })
    canvas.addEventListener('pointercancel', this.onPointerCancel, { signal })
    canvas.addEventListener('lostpointercapture', this.onPointerCancel, { signal })
    canvas.addEventListener('pointerleave', this.onPointerLeave, { signal })
    canvas.addEventListener('click', this.onClick, { signal })
    canvas.addEventListener('wheel', this.onWheel, { passive: false, signal })
    canvas.addEventListener('contextmenu', this.onContextMenu, { signal })
    this.host?.addEventListener('keydown', this.onKeyDown, { signal, capture: true })
    this.host?.addEventListener('keyup', this.onKeyUp, { signal, capture: true })
    this.host?.addEventListener('blur', this.onBlur, { signal })
    this.host?.addEventListener('resize', this.resize, { signal })
    if (typeof ResizeObserver !== 'undefined') {
      // Defer the first measurement until layout. A synchronous read here
      // would force the browser to lay out the entire newly mounted editor.
      this.awaitingSize = !!callbacks.cssSized
      this.observer = new ResizeObserver(this.resize)
      this.observer.observe(canvas)
    }
    if (!this.awaitingSize) this.resize()
    if (callbacks.view) this.setView(callbacks.view, undefined, undefined, renderOptions.planSlice)
  }

  hasActiveGesture(): boolean {
    return this.gesture !== null || this.pinch !== null
  }

  /** GM callers can supply source rings for masks whose public-room cutouts split the visible outline. */
  setView(source: WorldViewV2, sourceMasks?: readonly PrivacyMaskV2[], scene?: AudienceSceneV2, planSlice?: ResolvedPlanViewSlice): void {
    const view = visibleLayerView2D(source)
    const nextSlice = matchingPlanSlice2D(view, planSlice)
    const sliceChanged = nextSlice?.elevationMm !== this.planSlice?.elevationMm || nextSlice?.readOnly !== this.planSlice?.readOnly
      || nextSlice?.hasUpperSolids !== this.planSlice?.hasUpperSolids
    this.planSlice = nextSlice
    const fit = !this.view || view.sourceId !== this.view.sourceId || view.floor.id !== this.view.floor.id
    const scopeChanged = this.view && (fit || this.view.audience !== view.audience)
    if (this.motion && (!this.view || scopeChanged)) {
      this.planStart = this.host!.performance.now()
      this.canvas.removeAttribute('data-first-plan-ms')
      this.canvas.removeAttribute('data-complete-plan-ms')
      this.canvas.toggleAttribute('data-refining', true)
    }
    if (scopeChanged || view.audience !== 'gm' || view.environment.artStyle2D === 'lineArt') this.finishTransition()
    else if (this.view && this.view.environment.artStyle2D !== 'lineArt' && this.canAnimate()
      && (this.view.packId !== view.packId || this.view.environment.artStyle2D !== view.environment.artStyle2D)) {
      this.finishTransition()
      this.sweep = new InkSweep2D(snapshot2D(this.canvas))
    }
    // A remounted editor can inherit a GM bitmap. Clear it before yielding
    // any part of the first player drawing to the browser.
    if (view.audience === 'player' && (!this.view || scopeChanged)) {
      this.ctx.save()
      this.ctx.setTransform(1, 0, 0, 1, 0, 0)
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
      this.ctx.restore()
    }
    if (this.motion) {
      this.motion.cancel(!!scopeChanged)
      this.motion.preview = null
    }
    if (scopeChanged) {
      this.placementMotion = undefined
      this.textures.clear()
      this.traceOverlay = false
      this.terrainPreview = undefined
    }
    const selection = this.selectedItems
    this.floorProps = source.audience === 'gm' ? source.props : []
    this.floorPropPositions = undefined
    this.floorWalls = source.audience === 'gm' ? source.walls : []
    this.sourceMasks = view.audience === 'gm' ? sourceMasks?.filter(mask => mask.floorId === view.floor.id) : undefined
    this.focusedVertex = undefined
    this.movables = movableLookup(view)
    const gesture = this.gesture
    if (sliceChanged && !this.pinch && (gesture?.kind !== 'pan' || gesture.click || gesture.place)) {
      this.terrainPreview = undefined
      this.cancelDraft(false)
    }
    if (!scopeChanged && gesture?.kind === 'stroke' && this.tool === 'prop-scatter') this.refreshScatter(gesture)
    const target = this.editableSightlineProp(view)
    if (scopeChanged) this.sightlineEditPropId = null
    const sightlineChanged = gesture?.kind === 'sightline' && (!target || target.rotationDeg !== gesture.transform.rotationDeg
      || !!target.mirrored !== !!gesture.transform.mirrored
      || (target.scale ?? 1) !== (gesture.transform.scale ?? 1) || !samePoint(target.positionMm, gesture.transform.positionMm))
    const heightfieldChanged = gesture?.kind === 'sculpt' && !sameHeightfield(this.view?.floor.heightfield, view.floor.heightfield)
    const fluidChanged = gesture?.kind === 'fluid' && (this.fluidArea(view) !== gesture.area || isLayerLocked(view, gesture.area.layerId))
    const natureChanged = gesture?.kind === 'nature' && !sameJsonValue(this.view?.floor.nature, view.floor.nature)
    if (scopeChanged) {
      this.fluidEditor = null
      this.districtEdit = undefined
    }
    if (scopeChanged || gesture?.kind === 'geometry' || sightlineChanged || heightfieldChanged || fluidChanged || natureChanged || (gesture?.kind === 'move' && gesture.items.some(item => {
      const current = this.movables.get(item.id)
      return current?.kind !== item.kind || current.locked || this.callbacks.isSelectionLocked?.(item)
        || !samePoint(current.positionMm, gesture.origins.get(item.id)!)
    }))) this.cancelDraft(false)
    this.view = view
    const groundView = nextSlice?.layers.find(layer => layer.floorId === nextSlice.displayFloorId)?.view ?? view
    this.motion?.ground.prepare(groundView, nextSlice?.scene ?? scene, this.canvas.ownerDocument, drewWhilePending => {
      // A result arriving before the staged drawing reaches the coast and
      // sky is consumed in that same drawing. No second sheet is needed.
      if (!this.opening || drewWhilePending) this.assetReady()
    }, nextSlice)
    this.reportPointDraft()
    const remaining = scopeChanged ? [] : selection.filter(item => !isMovable(item) || this.movables.get(item.id)?.kind === item.kind)
    if (remaining.length !== selection.length || (scopeChanged && this.options.selectedId)) {
      this.setSelectedItems(remaining)
      this.callbacks.onSelectionChange?.([...remaining])
    }
    if (fit) this.fitToView()
    this.refreshHover()
    this.invalidate()
  }

  setTool(tool: Tool2D, toolConfig: EditorToolConfig2D = {}): void {
    const defaultShape = isPathTool(tool) ? 'polygon' : 'rect'
    const drawingModeChanged = tool === 'wall' ? (this.toolConfig.wallMode ?? 'single') !== (toolConfig.wallMode ?? 'single')
      : (isRectTool(tool) || isPathTool(tool)) && (this.toolConfig.shapeMode ?? defaultShape) !== (toolConfig.shapeMode ?? defaultShape)
    const carveChanged = tool === 'room' && (
      this.toolConfig.roomCarve?.operation !== toolConfig.roomCarve?.operation
      || this.toolConfig.roomCarve?.carveKind !== toolConfig.roomCarve?.carveKind
    )
    if (tool !== this.tool || drawingModeChanged || carveChanged || !!toolConfig.riverStroke !== !!this.toolConfig.riverStroke
      || (this.gesture?.kind === 'nature' && (toolConfig.naturalBrush !== this.toolConfig.naturalBrush || toolConfig.environmentBrush !== this.toolConfig.environmentBrush))) this.cancelDraft()
    if (tool !== this.tool) {
      this.sightlineEditPropId = null
      this.terrainPreview = undefined
    }
    this.tool = tool
    this.toolConfig = toolConfig
    this.rotationDeg = toolConfig.prop?.rotationDeg ?? 0
    this.refreshHover()
    this.invalidate()
  }

  setTerrainSculptConfig(config: TerrainSculptConfig, analysis: TerrainAnalysis = 'contours'): void {
    const { radiusMm, strengthMm, targetElevationMm } = config
    if (!Number.isFinite(radiusMm) || radiusMm < 0 || !Number.isFinite(strengthMm) || strengthMm < 0
      || (targetElevationMm !== undefined && !Number.isFinite(targetElevationMm))) {
      throw new RangeError('Invalid terrain sculpt config')
    }
    if (this.gesture?.kind === 'sculpt' && !sameJsonValue(config, this.terrainSculptConfig)) this.cancelDraft()
    this.terrainSculptConfig = { ...config }
    this.terrainAnalysis = analysis
    this.invalidate()
  }

  setTerrainPreview(preview?: TerrainStrokePreview): void {
    if (preview === this.terrainPreview || this.view?.audience !== 'gm' || this.tool !== 'terrain-sculpt') return
    this.terrainPreview = preview
    this.invalidate()
  }

  setDistrictEdit(edit?: DistrictEditOverlay | null): void {
    const active = this.view?.audience === 'gm' ? edit ?? undefined : undefined
    if (active?.mode !== this.districtEdit?.mode && (active || this.gesture?.kind === 'district')) this.cancelDraft()
    this.districtEdit = active
    this.refreshHover()
    this.invalidate()
  }

  setFluidEditor(options: FluidEditorOptions2D | null): void {
    if (this.gesture?.kind === 'fluid' && (this.fluidEditor?.areaId !== options?.areaId || this.fluidEditor?.mode !== options?.mode
      || this.fluidEditor?.bankPatch !== options?.bankPatch || this.fluidEditor?.bankRadiusMm !== options?.bankRadiusMm)) this.cancelDraft()
    this.fluidEditor = options
    this.refreshHover()
    this.invalidate()
  }

  private fluidArea(view = this.view): TerrainAreaV2 | undefined {
    if (this.fluidEditor && view?.audience === 'gm') return view.terrainAreas.find(area => area.kind === 'water' && area.id === this.fluidEditor?.areaId)
  }

  setSightlineEditPropId(propId: Id | null): void {
    if (propId === this.sightlineEditPropId) return
    this.cancelDraft()
    this.sightlineEditPropId = propId
    this.refreshHover()
    this.invalidate()
  }

  private editableSightlineProp(view = this.view): PropV2 | undefined {
    if (this.sightlineEditPropId === null || view?.audience !== 'gm') return
    const prop = view.props.find(prop => prop.id === this.sightlineEditPropId)
    if (prop && !isLayerLocked(view, prop.layerId)) return prop
  }

  setSelectedId(id: Id | null): void {
    this.setOptions({ selectedId: id, selectedItem: null, selectedItems: undefined })
  }

  private selectionById(id: Id): HitResult2D | null {
    const movable = this.movables.get(id)
    if (movable) return { kind: movable.kind, id }
    const view = this.view
    if (!view) return null
    for (const [kind, entities] of [['room', view.rooms], ['path', view.paths], ['wall', view.walls],
      ['terrainArea', view.terrainAreas], ['privacyMask', view.privacyMasks]] as const) {
      if (entities.some(entity => entity.id === id)) return { kind, id }
    }
    const wall = view.walls.find(w => w.openings.some(o => o.id === id))
    return wall ? { kind: 'opening', id, wallId: wall.id } : null
  }

  private get selectedItems(): readonly HitResult2D[] {
    const items = this.options.selectedItems ?? []
    const id = this.options.selectedId
    const primary = this.options.selectedItem ?? (id ? this.selectionById(id) : null)
    return primary && !items.some(item => item.id === primary.id && item.kind === primary.kind) ? [...items, primary] : items
  }

  setSelectedItems(items: HitResult2D[]): void {
    const selectedItems = uniqueHits(items)
    const selectedItem = selectedItems.at(-1) ?? null
    this.setOptions({ selectedItems, selectedItem, selectedId: selectedItem?.id ?? null })
  }

  setSelected(item: HitResult2D | null): void {
    this.setSelectedItems(item ? [item] : [])
  }

  private selectItems(items: HitResult2D[]): void {
    const previous = this.selectedItems
    this.setSelectedItems(items)
    const next = [...this.selectedItems]
    this.callbacks.onSelect?.(next.at(-1) ?? null)
    if (previous.length !== next.length || previous.some((item, i) => item.kind !== next[i].kind || item.id !== next[i].id)) {
      this.callbacks.onSelectionChange?.(next)
    }
  }

  setSurfaceTheme(theme: SurfaceTheme2D): void {
    if (theme === this.surfaceTheme) return
    this.surfaceTheme = theme
    this.invalidate()
  }

  setOptions({ surfaceTheme, ...opts }: Render2DOptions): void {
    if (surfaceTheme !== undefined) this.surfaceTheme = surfaceTheme
    if ('onionSkin' in opts) this.onionSkin = opts.onionSkin ?? null
    if (opts.selectedId !== undefined && opts.selectedId !== this.options.selectedId
      && opts.selectedItem === undefined && opts.selectedItems === undefined) {
      this.options = { ...this.options, selectedItem: undefined, selectedItems: undefined }
    }
    this.options = { ...this.options, ...opts }
    const target = this.gesture?.kind === 'geometry' ? this.gesture.selection : this.focusedVertex?.selection
    if (target) {
      const selected = this.selectedItems
      if (selected.length !== 1 || selected[0].kind !== target.kind || selected[0].id !== target.id) {
        this.focusedVertex = undefined
        if (this.gesture?.kind === 'geometry') this.endGesture()
      }
    }
    this.invalidate()
  }

  setOnionSkin(config: OnionSkinConfig2D | null): void {
    if (this.disposed) return
    this.onionSkin = config
    this.invalidate()
  }

  getLastPointerWorldMm(): PointMm | null {
    return this.lastPointerWorldMm ? { ...this.lastPointerWorldMm } : null
  }

  setEyedropperActive(active: boolean): void {
    if (this.disposed || this.eyedropperActive === active) return
    this.eyedropperActive = active
    if (active) {
      this.canvas.style.cursor = this.managedCursor = 'crosshair'
    } else {
      if (this.canvas.style.cursor === this.managedCursor) this.canvas.style.cursor = this.originalCursor
      this.managedCursor = undefined
      this.callbacks.onEyedropperHover?.(null)
    }
    this.refreshHover()
    this.invalidate()
  }

  private guides?: CanvasOverlayDrawerV2

  setEditorGuides(guides?: CanvasOverlayDrawerV2): void {
    this.guides = guides
    this.invalidate()
  }

  setOverlayDrawers(drawers: readonly CanvasOverlayDrawerV2[]): void {
    if (!this.disposed) this.setOptions({ overlayDrawers: [...drawers] })
  }

  private canAnimate() {
    return this.motion?.enabled && !this.options.tacticalContrast && this.options.backdropMode !== 'transparent-overlay'
      && !this.host?.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  }

  private finishTransition() {
    this.stagePaint = undefined
    this.placementMotion = undefined
    this.sweep = undefined
    if (this.motion) this.motion.placement = undefined
  }

  private interruptTransition() {
    if (!this.placementMotion && !this.sweep) return
    this.finishTransition()
    this.invalidate()
  }

  setPlacementMotion(sample?: (now: number) => EnvironmentMotion2D['placement']): void {
    if (!this.motion || this.disposed || this.placementMotion === sample) return
    this.stagePaint = undefined
    if (sample) this.sweep = undefined
    this.placementMotion = sample
    this.invalidate()
  }

  setEnvironmentPlayback(enabled: boolean, waterPaused = false, clock?: EnvironmentMotion2D['clock']): void {
    if (!this.motion || this.disposed) return
    if (this.motion.enabled === enabled && this.motion.waterPaused === waterPaused && this.motion.clock === clock) return
    if (!enabled) this.finishTransition()
    this.motion.enabled = enabled
    this.motion.waterPaused = waterPaused
    this.motion.clock = clock
    this.motion.cancel()
    this.invalidate()
  }

  previewVisuals(settings: Visuals3D | undefined | null): void {
    if (!this.motion || this.disposed || this.view?.audience !== 'gm') return
    this.motion.preview = settings
    this.invalidate()
  }

  setTraceOverlay(active: boolean): void {
    const visible = active && this.view?.audience === 'gm'
    if (this.disposed || this.traceOverlay === visible) return
    this.traceOverlay = visible
    this.invalidate()
  }

  getViewport(): Viewport2D {
    return { ...this.viewport, centerMm: { ...this.viewport.centerMm } }
  }

  private readonly viewportObservers = new Set<() => void>()

  observeViewport(listener: () => void): () => void {
    this.viewportObservers.add(listener)
    return () => { this.viewportObservers.delete(listener) }
  }

  /** Whether the viewport follows the floor bounds when the canvas changes size. */
  isViewFitted(): boolean {
    return this.fitOnResize
  }

  restoreViewport({ centerMm, zoomPxPerM }: Pick<Viewport2D, 'centerMm' | 'zoomPxPerM'>): boolean {
    if (this.disposed || !this.view || ![centerMm.x, centerMm.y, zoomPxPerM].every(Number.isFinite)
      || zoomPxPerM <= 0 || zoomPxPerM > MAX_ZOOM) return false
    this.fitOnResize = false
    this.viewport = { ...this.viewport, centerMm: { ...centerMm }, zoomPxPerM }
    this.refreshHover()
    this.invalidate()
    return true
  }

  centerOn(pointMm: PointMm): void {
    if (![pointMm.x, pointMm.y].every(Number.isFinite)) return
    this.interruptTransition()
    this.fitOnResize = false
    this.viewport = { ...this.viewport, centerMm: integerPoint(pointMm) }
    this.refreshHover()
    this.invalidate()
  }

  private get minimumZoom(): number {
    if (!this.view) return DEFAULT_MIN_ZOOM
    const overview = fittedZoom(this.viewport, this.view.boundsMm) / 2
    // An overview leaves room to extend a large map from any edge.
    // Keep the current zoom available if the floor shrinks or the canvas grows.
    return Math.min(DEFAULT_MIN_ZOOM, overview, this.viewport.zoomPxPerM)
  }

  panByPixels(x: number, y: number): void {
    if (this.disposed || !this.view || this.gesture || this.pinch) return
    this.interruptTransition()
    const { centerMm, zoomPxPerM } = this.viewport
    this.fitOnResize = false
    this.viewport.centerMm = { x: centerMm.x + x * 1000 / zoomPxPerM, y: centerMm.y + y * 1000 / zoomPxPerM }
    this.refreshHover()
    this.requestRender()
  }

  fitToView(): void {
    if (!this.view) return
    this.interruptTransition()
    const { x, y, width, height } = this.view.boundsMm
    this.viewport = {
      ...this.viewport,
      centerMm: { x: x + width / 2, y: y + height / 2 },
      zoomPxPerM: fittedZoom(this.viewport, this.view.boundsMm),
    }
    this.fitOnResize = true
    this.refreshHover()
    this.invalidate()
  }

  zoomBy(factor: number): void {
    this.interruptTransition()
    this.applyZoom(factor, { x: this.viewport.widthPx / 2, y: this.viewport.heightPx / 2 })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.finishTransition()
    this.cancelOpening()
    this.cameraRaster = undefined
    if (this.motion) {
      this.canvas.removeAttribute('data-refining')
      this.canvas.removeAttribute('data-first-plan-ms')
      this.canvas.removeAttribute('data-complete-plan-ms')
    }
    this.textures.clear()
    this.options = { ...this.options, overlayDrawers: undefined }
    this.controller.abort()
    this.observer?.disconnect()
    this.motion?.cancel(!this.callbacks.planLayers)
    this.motion?.ground.cancel()
    if (this.frame !== undefined) this.host?.cancelAnimationFrame(this.frame)
    if (this.wheelEnd !== undefined) this.host?.clearTimeout(this.wheelEnd)
    this.cancelDraft()
    this.clearTouches()
    if (this.canvas.style.touchAction === 'none') this.canvas.style.touchAction = this.originalTouchAction
    if (this.managedCursor && this.canvas.style.cursor === this.managedCursor) this.canvas.style.cursor = this.originalCursor
    if (this.managedWidth && this.canvas.style.width === this.managedWidth) this.canvas.style.width = this.originalWidth
    if (this.managedHeight && this.canvas.style.height === this.managedHeight) this.canvas.style.height = this.originalHeight
    if (this.addedTabIndex && this.canvas.tabIndex === 0) this.canvas.removeAttribute('tabindex')
  }

  private resize = (): void => {
    if (this.disposed) return
    this.awaitingSize = false
    const rect = this.canvas.getBoundingClientRect()
    const width = rect.width || this.viewport.widthPx
    const height = rect.height || this.viewport.heightPx
    const ratio = this.host?.devicePixelRatio || 1
    const bitmapWidth = Math.max(1, Math.round(width * ratio))
    const bitmapHeight = Math.max(1, Math.round(height * ratio))
    const resetBitmap = rect.width > 0 && rect.height > 0 && (this.canvas.width !== bitmapWidth || this.canvas.height !== bitmapHeight)
    this.pendingBitmap = resetBitmap ? { width: bitmapWidth, height: bitmapHeight } : undefined
    // The initial ResizeObserver notification often repeats the synchronous
    // measurement. Avoid fitting and painting a large plan twice in a row.
    if (!resetBitmap && width === this.viewport.widthPx && height === this.viewport.heightPx) return
    this.finishTransition()
    this.viewport = { ...this.viewport, widthPx: width, heightPx: height }
    // Hit tests need the new viewport now. Keep the previous pixels until
    // the scheduled repaint so opening a panel can finish in this frame.
    if (!this.view) this.resizeBitmap()
    if (this.fitOnResize && rect.width && rect.height) this.fitToView()
    else {
      this.refreshHover()
      this.invalidate()
    }
  }

  private resizeBitmap() {
    if (!this.pendingBitmap) return
    const { widthPx, heightPx } = this.viewport
    const { width, height } = this.pendingBitmap
    this.pendingBitmap = undefined
    if (this.canvas.width !== width) this.canvas.width = width
    if (this.canvas.height !== height) this.canvas.height = height
    if (this.callbacks.cssSized) return
    // Keep an intrinsically sized canvas from growing with each DPR update.
    const resized = this.canvas.getBoundingClientRect()
    if (Math.abs(resized.width - widthPx) > 0.5) this.canvas.style.width = this.managedWidth = `${widthPx}px`
    if (Math.abs(resized.height - heightPx) > 0.5) this.canvas.style.height = this.managedHeight = `${heightPx}px`
  }

  private invalidate(): void {
    this.cameraRaster = undefined
    this.requestRender()
  }

  private requestRender(): void {
    if (this.disposed || this.awaitingSize || this.frame !== undefined || this.openingQueued) return
    this.cancelOpening()
    // ResizeObserver already ran after layout and this frame's rAF callbacks.
    // Start the first drawing in the next task without forcing a second layout.
    if (this.callbacks.cssSized && this.planStart !== undefined && !this.canvas.hasAttribute('data-first-plan-ms')) {
      const scheduler = (this.host as Window & { scheduler?: {
        postTask(callback: () => void, options: { priority: 'user-blocking' }): Promise<void>
      } }).scheduler
      if (scheduler?.postTask) {
        this.openingQueued = true
        void scheduler.postTask(() => {
          this.openingQueued = false
          if (!this.disposed && !this.canvas.ownerDocument.hidden) this.render()
        }, { priority: 'user-blocking' })
        return
      }
    }
    if (this.host?.requestAnimationFrame) this.frame = this.host.requestAnimationFrame(this.render)
    else this.render()
  }

  private cancelOpening() {
    if (!this.opening) return
    this.opening.return(undefined as never)
    this.opening = undefined
    this.motion?.cancel()
    this.motion?.cache.relief.clear()
  }

  private publishPlan(redraw = false) {
    if (!this.motion) return
    const preview = this.planStart !== undefined && (this.hasActiveGesture() || this.wheelEnd !== undefined || !!this.motion.placement)
    const refining = redraw || this.motion.refining || this.textures.pending || preview
    this.canvas.toggleAttribute('data-refining', refining)
    if (this.planStart !== undefined) {
      const elapsed = (this.host!.performance.now() - this.planStart).toFixed(2)
      if (!this.canvas.hasAttribute('data-first-plan-ms')) this.canvas.setAttribute('data-first-plan-ms', elapsed)
      if (!refining) {
        this.canvas.setAttribute('data-complete-plan-ms', elapsed)
        this.planStart = undefined
      }
    }
    if (redraw) this.requestRender()
  }

  private paintOpening(steps: Generator<void, HTMLCanvasElement>) {
    const host = this.host!
    const scheduler = (host as Window & { scheduler?: { postTask(callback: () => void): Promise<void> } }).scheduler
    this.opening = steps
    this.repaintAfterOpening = false
    this.canvas.toggleAttribute('data-refining', true)
    const advance = () => {
      if (steps !== this.opening) return
      const deadline = host.performance.now() + 4
      do {
        const step = steps.next()
        if (step.done) {
          this.ctx.setTransform(1, 0, 0, 1, 0, 0)
          this.motion!.finish(this.ctx, step.value)
          this.opening = undefined
          this.publishPlan(this.repaintAfterOpening && !this.motion!.fillingGround)
          return
        }
      } while (host.performance.now() < deadline)
      if (scheduler?.postTask) void scheduler.postTask(advance)
      else host.setTimeout(advance, 0)
    }
    advance()
  }

  private render = (): void => {
    this.frame = undefined
    this.motion?.cancel()
    if (!this.view || this.disposed) return
    this.resizeBitmap()
    for (const listener of this.viewportObservers) listener()
    const gesture = this.gesture
    let view = this.view
    if (gesture?.kind === 'geometry' && gesture.change) {
      view = geometryView(view, gesture.selection, gesture.change)
    }
    const editing = view.audience === 'gm' && !this.planSlice?.readOnly
    const cursorMm = this.cursor ? screenToWorldMm(this.cursor, this.viewport) : undefined
    const cursorAvailable = !cursorMm || !blocksPlanPoint(this.planSlice, cursorMm)
    const districtEdit = editing ? this.districtEdit : undefined
    const districtCursor = districtEdit && cursorAvailable && !this.pinch && gesture?.kind !== 'pan' ? cursorMm : undefined
    const sculpting = editing && cursorAvailable && !districtEdit && this.tool === 'terrain-sculpt'
    const terrainDraft = sculpting ? this.terrainPreview?.draft ?? (gesture?.kind === 'sculpt' ? gesture.stroke.draft : undefined) : undefined
    if (sculpting && !this.terrainPreview && this.cursor && !this.pinch) {
      const point = screenToWorldMm(this.cursor, this.viewport)
      const { x, y, width, height } = view.floor.boundsMm
      const inside = point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height
      this.callbacks.onTerrainReading?.(inside ? inspectTerrain(terrainDraft ?? view.floor.heightfield, point) : undefined)
      if (gesture?.kind === 'sculpt') this.callbacks.onTerrainPreview?.({
        draft: gesture.stroke.draft, pointMm: point, startMm: gesture.stroke.startMm,
      })
    }
    if (this.motion) {
      if (!this.motion.enabled || !editing || gesture || this.pinch || this.wheelEnd !== undefined) {
        this.placementMotion = undefined
      }
      if (view.audience !== 'gm' || gesture || this.pinch || this.wheelEnd !== undefined
        || view.environment.artStyle2D === 'lineArt' || !this.canAnimate()) this.finishTransition()
      if (this.sweep?.started) {
        if (this.sweep.draw(this.ctx, view, this.host!.performance.now())) return this.requestRender()
        this.sweep = undefined
      }
      this.motion.placement = this.placementMotion?.(this.host!.performance.now())
      if (!this.motion.placement) {
        this.placementMotion = undefined
        this.stagePaint = undefined
      }
      if (this.stagePaint) {
        this.stagePaint(this.ctx)
        return this.requestRender()
      }
      this.motion.coarseGround = !!this.pinch || this.wheelEnd !== undefined ||
        (gesture?.kind === 'geometry' && !!gesture.change && gesture.selection.kind === 'path')
      this.motion.shelterOverlay = this.toolConfig.environmentBrush?.channel === 'shelter'
      this.motion.draft = gesture?.kind === 'nature' && 'channel' in gesture.stroke ? gesture.stroke : undefined
      if (this.motion.draft) this.callbacks.onPreviewEnvironmentStroke?.(this.motion.draft)
    }
    const sourceFluid = editing && this.fluidEditor?.draft && this.fluidArea(view)
    if (sourceFluid) {
      const fluid = { ...(sourceFluid.fluid ?? { liquid: 'water', mode: 'still', bank: 'auto' }), ...this.fluidEditor?.draft } satisfies FluidSettingsV2
      view = { ...view, terrainAreas: view.terrainAreas.map(area => area === sourceFluid ? { ...area, fluid } : area) }
    }
    const fluidDraft = gesture?.kind === 'fluid' ? fluidCanvasDraft(gesture) : undefined
    const preview = !editing ? undefined : districtEdit
      ? (this.pinch ? undefined : districtEditHud(districtEdit, districtCursor))
      : cursorAvailable ? this.editorOverlay(view, fluidDraft) : { handles: this.selectionHandles(view) }
    const overlayDrawers = [...(this.options.overlayDrawers ?? [])]
    if (this.guides) overlayDrawers.push(this.guides)
    if (districtEdit && !this.pinch) {
      overlayDrawers.push(({ ctx, view: overlayView }) => drawDistrictEdit2D(ctx, this.viewport, overlayView, districtEdit, districtCursor))
    }
    const options = {
      ...this.options,
      planSlice: this.planSlice,
      surfaceTheme: this.surfaceTheme,
      onionSkin: this.onionSkin,
      overlayDrawers,
      traceOverlay: this.traceOverlay,
      terrainAnalysis: sculpting ? this.terrainAnalysis : this.options.terrainAnalysis,
      showSightlines: this.options.showSightlines || !!this.editableSightlineProp(),
      hoveredId: this.cursor ? this.hoveredId : this.options.hoveredId,
      marqueeMm: gesture?.kind === 'marquee' ? gesture.bounds : this.options.marqueeMm,
      previewOverlay: terrainDraft ? { ...preview, terrainDraft } : preview,
      showNaturalProtection: this.tool === 'nature-brush'
        && (this.toolConfig.naturalBrush?.kind === 'lock' || this.toolConfig.naturalBrush?.kind === 'unlock'),
    }
    const navigating = gesture?.kind === 'pan' || !!this.pinch || (!gesture && this.wheelEnd !== undefined)
    if (this.planStart !== undefined && this.motion && !this.motion.placement && !navigating && !gesture && !this.fluidEditor &&
      !options.previewOverlay && options.backdropMode !== 'transparent-overlay' && !options.transparentBackground &&
      (this.motion.ground.pending || view.floor.nature || view.props.length >= 256 || view.walls.length >= 128 ||
        (view.floor.heightfield && view.floor.heightfield.cols * view.floor.heightfield.rows >= 4096)) &&
      this.canvas.width * this.canvas.height <= 4_000_000) {
      return this.paintOpening(drawOpeningPlan(this.ctx, view, this.viewport, options, this.textures, this.motion))
    }
    this.ctx.setTransform(this.canvas.width / this.viewport.widthPx, 0, 0, this.canvas.height / this.viewport.heightPx, 0, 0)
    if (this.motion?.placement?.stage) {
      this.stagePaint = prepareEditorStage(this.canvas, view, this.viewport, options, this.textures, this.motion.placement.stage)
      this.motion.placement.stage.ready?.(this.host!.performance.now())
      this.stagePaint(this.ctx)
      return this.requestRender()
    }
    if (navigating && this.motion && !options.previewOverlay && !options.overlayDrawers?.length && options.backdropMode !== 'transparent-overlay' && !options.transparentBackground
      && !this.fluidEditor && (view.props.length >= 256 || view.walls.length >= 128 || view.floor.nature)
      && (view.audience === 'gm' || !view.privacyMasks.length)) {
      this.cameraRaster = drawCameraMotion2D(this.ctx, view, this.viewport, options, this.textures, this.motion, this.cameraRaster)
    } else if (gesture?.kind === 'move' && gesture.moved) {
      const props = new Map<PropV2, PropV2>()
      const lights = new Map<LightV2, LightV2>()
      const notes = new Map<NoteV2, NoteV2>()
      const decals = new Map<DecalV2, DecalV2>()
      for (const [id, origin] of gesture.origins) {
        const original = this.movables.get(id)
        if (!original) continue
        const positionMm = translated(origin, gesture.deltaMm)
        if (original.kind === 'prop') props.set(original.entity, { ...original.entity, positionMm })
        else if (original.kind === 'light') lights.set(original.entity, { ...original.entity, positionMm })
        else if (original.kind === 'note') notes.set(original.entity, { ...original.entity, positionMm })
        else decals.set(original.entity, { ...original.entity, positionMm })
      }
      renderWorldPositionPreview2D(this.ctx, view, this.viewport, options, this.textures, { props, lights, notes, decals }, this.motion)
    } else renderWorldView2D(this.ctx, view, this.viewport, options, this.textures, this.motion,
      !!gesture || !!terrainDraft || !!this.pinch || this.wheelEnd !== undefined || !!this.motion?.placement || !!this.sweep)
    const fluid = editing && !districtEdit ? this.fluidArea(view) : undefined
    const river = gesture?.kind === 'stroke' && gesture.brush?.river ? this.brushResult(gesture, gesture.brush).centerlineMm : undefined
    if (editing && !this.pinch && (fluid || river)) {
      this.ctx.save()
      try {
        if (this.planSlice?.hasUpperSolids) {
          const { widthPx, heightPx, centerMm, zoomPxPerM } = this.viewport
          const pixel = 1000 / zoomPxPerM
          const transform = this.ctx.getTransform()
          this.ctx.translate(widthPx / 2, heightPx / 2)
          this.ctx.scale(1 / pixel, 1 / pixel)
          this.ctx.translate(-centerMm.x, -centerMm.y)
          clipOutsidePlanFootprints(this.ctx, { x: centerMm.x - widthPx * pixel / 2, y: centerMm.y - heightPx * pixel / 2,
            width: widthPx * pixel, height: heightPx * pixel }, planUpperFootprints(this.planSlice))
          this.ctx.setTransform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f)
        }
        if (fluid && this.fluidEditor) {
          const config = this.fluidEditor
          const profile = config.mode === 'bank' || config.diagnostic && config.diagnostic !== 'surface' ? canvasFluidField(view).profile(fluid) : undefined
          drawFluidEditorOverlay2D(this.ctx, this.viewport, fluid, resolveFluidSettings(fluid), config, profile, fluidDraft,
            cursorAvailable && !gesture ? cursorMm : undefined)
        }
        if (river) drawFluidStrokeGuide2D(this.ctx, this.viewport, river)
      } finally { this.ctx.restore() }
    }
    if (this.sweep) {
      if (this.sweep.draw(this.ctx, view, this.host!.performance.now())) return this.requestRender()
      this.sweep = undefined
    }
    if (this.motion?.placement) this.requestRender()
    else this.motion?.finish(this.ctx)
    this.publishPlan()
  }

  private screenPoint(event: MouseEvent): ScreenPoint {
    const rect = this.canvas.getBoundingClientRect()
    // A panel may have changed size since the last ResizeObserver delivery.
    if (rect.width && rect.height && (rect.width !== this.viewport.widthPx || rect.height !== this.viewport.heightPx)) this.resize()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  private pick(point: ScreenPoint): HitResult2D | null {
    return this.view ? hitTestWorldView2D(this.view, screenToWorldMm(point, this.viewport),
      Math.min(420, 6500 / this.viewport.zoomPxPerM), this.planSlice) : null
  }

  private pickStack(point: ScreenPoint): HitResult2D[] {
    return this.view ? hitTestStackWorldView2D(this.view, screenToWorldMm(point, this.viewport),
      Math.min(420, 6500 / this.viewport.zoomPxPerM), this.planSlice) : []
  }

  private refreshHover(): void {
    this.hoveredId = !this.districtEdit && this.tool === 'select' && !this.fluidEditor?.mode && this.sightlineEditPropId === null && !this.gesture && this.cursor
      ? this.pick(this.cursor)?.id ?? null : null
  }

  private applyZoom(factor: number, anchor: ScreenPoint): void {
    this.interruptTransition()
    if (!Number.isFinite(factor) || factor <= 0) return
    const zoomPxPerM = Math.max(this.minimumZoom, Math.min(MAX_ZOOM, this.viewport.zoomPxPerM * factor))
    if (zoomPxPerM === this.viewport.zoomPxPerM) return
    const world = unproject(anchor, this.viewport)
    this.fitOnResize = false
    this.viewport = { ...this.viewport, zoomPxPerM }
    const after = unproject(anchor, this.viewport)
    this.viewport.centerMm.x += world.x - after.x
    this.viewport.centerMm.y += world.y - after.y
    this.refreshHover()
    this.requestRender()
  }

  private get snapMode(): SnapMode2D {
    return this.alt ? 'free' : this.toolConfig.snapMode ?? 'smart'
  }

  private get snapToEdges(): boolean {
    const { snapToEdges, snapToRoomEdges, snapMode, snapMm } = this.toolConfig
    return snapToEdges ?? snapToRoomEdges ?? (snapMode !== undefined || snapMm !== 0)
  }

  private editingStep(defaultStepMm = 250): number {
    if (this.snapMode === 'free') return 0
    if (this.toolConfig.followGrid) {
      const grid = this.options.grid ?? getTacticalGrid(this.view ?? {})
      return grid.kind === 'none' ? 0 : grid.sizeMm
    }
    return this.toolConfig.snapMm ?? defaultStepMm
  }

  private pointSnap(raw: PointMm, config: PointSnapConfig2D = {}): SnapGuide2D {
    const angleAnchor = this.shift ? config.angleFrom : undefined
    const anglePoint = angleAnchor ? constrainAnglePointMm(angleAnchor, raw, 45) : raw
    const view = this.view
    const grid = this.options.grid ?? getTacticalGrid(view ?? {})
    const step = this.editingStep(config.defaultStepMm)
    const gridPoint = step && this.toolConfig.followGrid && !angleAnchor
      ? snapToBoardMm(anglePoint, grid, config.prop?.token?.footprint)
      : snapPointMm(anglePoint, step, angleAnchor ?? grid.originMm)
    if (view && this.snapMode === 'smart') {
      const zoomPxPerM = this.viewport.zoomPxPerM
      const tolerance = snapToleranceMm(zoomPxPerM)
      if (config.structure) {
        const legacyFreeStep = this.toolConfig.snapMode === undefined && this.toolConfig.snapMm === 0
        const endpoints = this.toolConfig.snapToEndpoints ?? (!legacyFreeStep || config.structure.kind === 'wall')
        if (endpoints || this.snapToEdges) {
          const direction = angleAnchor ? { from: angleAnchor, toward: anglePoint } : undefined
          const refSkin = this.onionSkin && (view.audience === 'gm' || this.onionSkin.view.audience === 'player') ? this.onionSkin : null
          const target = structureSnap2D(view, raw, gridPoint, config.structure, tolerance, endpoints, this.snapToEdges, direction, refSkin)
          if (target) return { ...target, fromMm: raw }
        }
      }
      if (config.prop) {
        const target = propSnap2D(view, raw, config.prop, zoomPxPerM, tolerance, config.ignoredProps)
        if (target) return { ...target, fromMm: raw }
      }
    }
    return { pointMm: gridPoint, fromMm: raw, kind: angleAnchor ? 'angle' : step > 0 ? 'grid' : undefined }
  }

  private drawingPoint(screen: ScreenPoint, anchor?: PointMm): SnapGuide2D {
    const tool = this.tool
    return this.pointSnap(unproject(screen, this.viewport), {
      angleFrom: tool === 'wall' || this.drawsClicks ? anchor : undefined,
      structure: tool === 'wall' || tool === 'room' ? { kind: tool, rectangularRoom: tool === 'room' && !this.drawsClicks } : undefined,
      prop: tool === 'prop' ? { ...(this.toolConfig.prop ?? defaultStamp), rotationDeg: this.rotationDeg } : undefined,
    })
  }

  private get drawsClicks(): boolean {
    if (isPathTool(this.tool)) return this.toolConfig.shapeMode !== 'freehand'
    if (this.tool === 'wall') return this.toolConfig.wallMode === 'chain'
    return isRectTool(this.tool) && this.toolConfig.shapeMode === 'polygon'
  }

  private get isRoadOrBridgeDraft(): boolean {
    return (this.tool === 'road' || this.tool === 'bridge') && this.drawsClicks
  }

  private get canDragStraightPath(): boolean {
    return !this.draftPoints.length && isPathTool(this.tool) && this.drawsClicks
  }

  private formatStepLabel(): string {
    const step = this.editingStep()
    if (step <= 0) return '自由'
    if (step >= 1000 && step % 1000 === 0) return `${step / 1000} m`
    if (step >= 100) return `${(step / 1000).toFixed(step % 100 === 0 ? 1 : 2)} m`
    return `${step} mm`
  }

  private diagnoseAreaFailure(tool: RectTool, points: readonly PointMm[], roomId?: Id): string {
    if (tool === 'room' && !this.usesExplicitRoomCarve) {
      const diagnosis = diagnoseRoomBoundaryFailureMm(points, this.floorWalls, {
        editingRoomId: roomId,
        minAreaMm2: MIN_POLYGON_AREA_MM2,
      })
      if (!diagnosis.boundary) return diagnosis.reason
    }
    if (points.length < 3) return '绘制轮廓过短（至少需要 3 个顶点），请拖出更大范围后重试。'
    if (polygonAreaMm2(points) < MIN_POLYGON_AREA_MM2) return '绘制范围过小（面积小于 0.01 m²），请拖大一些后重试。'
    if (!isSimplePolygonMm(points)) return '轮廓存在自交或重叠边，请重新绘制不交叉的闭合区域。'
    return '轮廓无法闭合，请调整顶点位置后重试。'
  }

  private diagnoseDraftFinishFailure(): string {
    const tool = this.tool
    const closed = isRectTool(tool)
    const minPoints = closed ? 3 : this.extendingPathId ? 1 : 2
    const count = this.extendingPathId ? this.draftPoints.length - 1 : this.draftPoints.length
    if (count < minPoints) return `还需至少 ${minPoints - count} 个顶点才能完成`
    if (closed) {
      if (tool === 'room' && !this.draftBoundary) return this.diagnoseAreaFailure('room', this.draftPoints)
      if (polygonAreaMm2(this.draftPoints) < MIN_POLYGON_AREA_MM2 || !isSimplePolygonMm(this.draftPoints)) {
        return '轮廓自交或面积小于 0.01 m²'
      }
    }
    return '当前轮廓无法完成，请检查顶点后重试。'
  }

  private diagnoseWallResizeFailure(startMm: PointMm, endMm: PointMm): { hud: string; toast: string } {
    if (distance(startMm, endMm) < 200) {
      return { hud: '墙长不能小于 0.2 米', toast: '墙长不能小于 0.2 米。' }
    }
    return { hud: '墙体过短，放不下已有门窗', toast: '墙体过短，无法容纳已有门窗，请保留足够长度或先移除门窗。' }
  }

  private escarpmentAt(point: PointMm) {
    const tolerance = 8 * 1000 / this.viewport.zoomPxPerM
    return visibleLayerView2D(this.view!).escarpments?.findLast(cliff => Object.values(escarpmentTrace(cliff)).some(line =>
      line.some((end, i) => {
        if (!i) return false
        const edge = projectToSegment(point, line[i - 1], end)
        return !!edge && edge.along >= 0 && edge.along <= edge.length && Math.abs(edge.across) < tolerance
      })))?.id
  }

  private isHitLocked(view: WorldViewV2, hit: HitResult2D): boolean {
    if (this.callbacks.isSelectionLocked?.(hit)) return true
    switch (hit.kind) {
      case 'prop':
      case 'light':
      case 'note':
      case 'decal':
        return !!this.movables.get(hit.id)?.locked
      case 'wall': {
        const wall = view.walls.find(item => item.id === hit.id)
        return !!wall && isLayerLocked(view, wall.layerId)
      }
      case 'opening': {
        const wall = view.walls.find(item => item.id === hit.wallId)
        return !!wall && isLayerLocked(view, wall.layerId)
      }
      case 'room': {
        const room = view.rooms.find(item => item.id === hit.id)
        return !!room && isLayerLocked(view, room.layerId)
      }
      case 'path': {
        const path = view.paths.find(item => item.id === hit.id)
        return !!path && isLayerLocked(view, path.layerId)
      }
      case 'terrainArea': {
        const area = view.terrainAreas.find(item => item.id === hit.id)
        return !!area && isLayerLocked(view, area.layerId)
      }
      case 'privacyMask': {
        const mask = this.sourceMasks?.find(item => item.id === maskSourceId(hit.id))
        return !!mask && isLayerLocked(view, mask.layerId)
      }
    }
  }

  private pointDraftGuide(screen: ScreenPoint): SnapGuide2D {
    const guide = this.drawingPoint(screen, this.draftPoints.at(-1))
    if (!isRectTool(this.tool) || this.draftPoints.length < 2) return guide
    const start = this.draftPoints[0]
    const first = this.draftBoundary ? boundaryGuide({ pointMm: start }, this.draftBoundary).pointMm : start
    const raw = unproject(screen, this.viewport)
    const tolerance = snapToleranceMm(this.viewport.zoomPxPerM)
    const separation = distance(first, raw)
    if (this.draftPoints.length >= 3 && separation <= tolerance && (!guide.kind || guide.kind === 'grid' || guide.kind === 'angle'
      || samePoint(first, guide.pointMm) || separation <= distance(raw, guide.pointMm) + tolerance * 0.35)) {
      return { kind: 'close', pointMm: first, fromMm: raw, invalid: !this.pointDraft?.canFinish }
    }
    return samePoint(guide.pointMm, start) || samePoint(guide.pointMm, first) ? { ...guide, invalid: true } : guide
  }

  private updateStroke(g: StrokeGesture, point: ScreenPoint, final = false): void {
    const raw = screenToWorldMm(point, this.viewport)
    const last = g.points.at(-1)
    const brush = g.brush
    const spacing = brush ? Math.min(120, brush.widthMm * 0.06) : final ? 0 : 60
    if (last && (samePoint(last, raw) || distance(last, raw) < spacing)) return
    if (brush && g.points.length >= MAX_BRUSH_STROKE_POINTS) {
      brush.result = { reason: 'complex' }
      return
    }
    g.points.push(raw)
    if (brush) brush.result = undefined
    if (this.tool === 'prop-scatter') this.refreshScatter(g)
  }

  private get isRoomCarveBrush(): boolean {
    if (this.tool !== 'room') return false
    const shape = this.toolConfig.shapeMode
    if (shape === 'brush') return true
    if (this.toolConfig.roomCarve?.operation === 'erase' && shape !== 'rect' && shape !== 'polygon' && shape !== 'freehand' && shape !== 'circle') {
      return true
    }
    return false
  }

  private get usesExplicitRoomCarve(): boolean {
    const carve = this.toolConfig.roomCarve
    if (!carve || this.tool !== 'room') return false
    return carve.operation === 'erase' || !!carve.mergeExplicit || carve.carveKind !== 'room'
  }

  private roomCarveOperation(mode: 'brush' | 'rect' | 'polygon'): 'add' | 'erase' {
    const base = this.toolConfig.roomCarve?.operation ?? 'add'
    if (mode === 'brush' && this.alt) return 'erase'
    return base
  }

  private get brushWidthMm(): number {
    if (this.tool === 'room' && this.toolConfig.roomCarve?.brushWidthMm !== undefined) {
      return Math.max(250, Math.min(6000, positiveMm(this.toolConfig.roomCarve.brushWidthMm, 1500)))
    }
    return Math.max(250, Math.min(6000, positiveMm(this.toolConfig.brushWidthMm, 1500)))
  }

  private brushResult(stroke: StrokeGesture, brush: BrushStroke): NonNullable<BrushStroke['result']> {
    return brush.result ??= brush.river ? strokeFluidFootprintMm(stroke.points, brush.widthMm) : strokeFootprintMm(stroke.points, brush.widthMm)
  }

  private refreshScatter(g: StrokeGesture): void {
    const scatter = this.toolConfig.scatter
    if (scatter) g.placements = generateScatterPointsMm(g.points, { ...scatter, seed: g.seed,
      minClearanceMm: Math.max(1, scatter.spacingMm * 0.75), existingPointsMm: this.floorPropPositions ??= this.floorProps.map(p => p.positionMm) })
  }

  private commitStroke(g: StrokeGesture): void {
    if (this.view?.audience !== 'gm') return
    if (g.brush && this.isRoomCarveBrush) {
      const result = this.brushResult(g, g.brush)
      if ('polygonMm' in result) {
        this.create({
          kind: 'room-carve',
          operation: this.roomCarveOperation('brush'),
          polygonMm: result.polygonMm,
          mode: 'brush',
        })
      } else {
        const text = brushIssues[result.reason]
        this.drawingError = { pointMm: g.points.at(-1)!, text }
        this.callbacks.onDrawingError?.(text)
      }
      return
    }
    if (g.brush && isTerrainPaintTool(this.tool)) {
      const result = this.brushResult(g, g.brush)
      if ('polygonMm' in result) this.create({ tool: this.tool, polygonMm: result.polygonMm,
        ...(result.centerlineMm ? { riverStroke: { centerlineMm: result.centerlineMm, widthMm: g.brush.widthMm } } : {}), })
      else {
        const text = brushIssues[result.reason]
        this.drawingError = { pointMm: g.points.at(-1)!, text }
        this.callbacks.onDrawingError?.(text)
      }
      return
    }
    if (this.tool === 'prop-line') {
      const smoothed = simplifyAndSmoothPolylineMm(g.points)
      const pointsMm = smoothed.length >= 2 ? smoothed : g.points.filter((p, i) => i === 0 || !samePoint(p, g.points[i - 1]))
      if (pointsMm.length < 2) {
        this.callbacks.onDrawingError?.('绘制路径过短，请拖出更长线段后再松手。')
      } else {
        this.create({ kind: 'prop-line', pointsMm })
      }
      return
    }
    if (this.tool === 'prop-scatter' && this.toolConfig.scatter) {
      const placements = g.placements.filter(placement => !blocksPlanPoint(this.planSlice, placement.positionMm))
      if (placements.length) this.callbacks.onScatterProps?.(placements)
    }
    else if (isRectTool(this.tool)) {
      const polygonMm = smoothStrokePoints(g.points, true)
      if (this.areaBoundary(this.tool, polygonMm)) this.create({ tool: this.tool, polygonMm })
      else this.callbacks.onDrawingError?.(this.diagnoseAreaFailure(this.tool, polygonMm))
    } else if (isPathTool(this.tool)) {
      const smoothed = smoothStrokePoints(g.points, false)
      if (smoothed.length < 2) this.callbacks.onDrawingError?.('绘制路径过短，请拖出更长线段后再松手。')
      else this.createPath(this.tool, smoothed)
    }
  }

  private openingPreviewAt(screen: ScreenPoint, kind: 'door' | 'window'): { preview: OpeningPreview2D; error?: string } | null {
    if (!this.view) return null
    const widthMm = positiveMm(this.toolConfig.openingWidthMm, kind === 'door' ? 900 : 1000)
    const point = unproject(screen, this.viewport)
    const max = Math.min(900, 13000 / this.viewport.zoomPxPerM)
    const midpointTolerance = this.snapMode === 'smart' && this.snapToEdges ? snapToleranceMm(this.viewport.zoomPxPerM) : 0
    let best: { separation: number; preview: OpeningPreview2D } | undefined
    let blocked: { separation: number; preview: OpeningPreview2D; error: string } | undefined
    for (const wall of queryWalls(this.view.walls, pointBounds(point), max)) {
      const projection = projectToSegment(point, wall.startMm, wall.endMm)
      if (!projection) continue
      const separation = distance(point, projection.point)
      if (separation > max) continue
      const segments = [[wall.startMm, wall.endMm]] as const
      const locked = isLayerLocked(this.view, wall.layerId)
      const snap = wallSnap(wall, projection)
      const offset = projection.length / 2
      const midpoint = !locked && midpointTolerance > 0 && Math.abs(projection.offset - offset) <= midpointTolerance
        ? fitOpening(wall, { ...snap, centerOffsetMm: offset }, widthMm) : null
      const atMidpoint = !!midpoint && Math.abs(midpoint.centerOffsetMm - offset) < 1 && distance(point, midpoint.pointMm) <= midpointTolerance
      const fit = locked ? null : atMidpoint ? midpoint : fitOpening(wall, snap, widthMm)
      if (!fit) {
        if (!blocked || separation < blocked.separation) {
          const tooShort = !locked && projection.length < widthMm + 2 * OPENING_MARGIN_MM
          const hudText = locked ? '墙体已锁定' : tooShort ? '墙体过短，放不下门窗' : '此处与已有门窗重叠'
          const error = locked
            ? '所在墙体或图层已锁定，解锁后才能添加门窗。'
            : tooShort
              ? '该段墙体过短，无法放下当前宽度的门窗（两端各需留 5 cm 墙垛）。'
              : '此处与已有门窗重叠，请挪到墙体空余位置。'
          blocked = {
            separation,
            error,
            preview: {
              guide: { pointMm: snap.pointMm, fromMm: point, segments, invalid: true },
              hud: { pointMm: snap.pointMm, text: hudText },
            },
          }
        }
        continue
      }
      const landingDistance = distance(point, fit.pointMm)
      const fittedWidthMm = fit.widthMm
      if (!best || landingDistance < best.separation) best = { separation: landingDistance, preview: {
        kind: 'wallSnap', ...fit, widthMm: fittedWidthMm, opening: kind,
        guide: { kind: atMidpoint ? 'midpoint' : 'wall', pointMm: fit.pointMm, fromMm: point, segments },
        hud: { pointMm: fit.pointMm, text: `宽 ${lengthLabel(fittedWidthMm)} · 距近端 ${lengthLabel(Math.min(fit.centerOffsetMm, projection.length - fit.centerOffsetMm))}` },
      } }
    }
    if (best) return { preview: best.preview }
    if (blocked) return { preview: blocked.preview, error: blocked.error }
    return null
  }

  private openingAt(screen: ScreenPoint, kind: 'door' | 'window'): OpeningPreview2D | null {
    return this.openingPreviewAt(screen, kind)?.preview ?? null
  }

  private pathWidth(): number {
    return positiveMm(this.toolConfig.pathWidthMm, this.tool === 'bridge' ? 2100 : 1550)
  }

  private editorOverlay(view: WorldViewV2, fluidDraft?: FluidCanvasDraft): PreviewOverlay2D | null | undefined {
    const preview = this.checkedPreview(view) ?? this.options.previewOverlay
    const handles = this.selectionHandles(view)
    if (this.fluidEditor?.mode && this.fluidArea(view)) {
      return fluidDraft?.invalid && this.cursor ? { hud: { pointMm: screenToWorldMm(this.cursor, this.viewport), text: fluidDraft.invalid } } : null
    }
    return handles.length ? { ...preview, handles } : preview
  }

  private checkedPreview(view: WorldViewV2): PreviewOverlay2D | null {
    const preview = this.preview(view)
    if (!preview || preview.guide?.invalid || preview.sketch?.invalid) return preview
    const { tool, gesture } = this
    const anchor = preview.guide?.pointMm ?? preview.hud?.pointMm
    if (!anchor) return preview
    const block = (text: string, points: readonly PointMm[] = [anchor], sizeMm?: { width: number; depth: number }) => {
      const min = 16_000 / this.viewport.zoomPxPerM
      const x = Math.min(...points.map(p => p.x)), y = Math.min(...points.map(p => p.y))
      const width = Math.max(...points.map(p => p.x)) - x
      const height = Math.max(...points.map(p => p.y)) - y
      const marginX = (sizeMm?.width ?? min) / 2
      const marginY = (sizeMm?.depth ?? min) / 2
      const label = text.startsWith('此处无支撑平面') ? '此处无支撑平面'
        : text.startsWith('桥梁两端都需要有效的支撑平面') ? '桥梁两端需要支撑' : text
      return { ...preview, expansion: undefined, guide: { ...preview.guide, pointMm: anchor, invalid: true },
        forbiddenMm: { x: x - marginX, y: y - marginY, width: width + marginX * 2, height: height + marginY * 2 },
        hud: { pointMm: anchor, text: label } }
    }
    if (gesture?.kind === 'move' && gesture.moved) {
      const error = this.callbacks.onCheckMove?.(gesture.items, gesture.deltaMm)
      if (error) return block(error, [anchor], this.draggedFootprint(gesture.anchorId))
    }
    if (gesture?.kind === 'geometry' && gesture.change?.kind === 'translation') {
      const error = this.callbacks.onCheckMove?.([gesture.selection], gesture.change.delta)
      if (error) return block(error, entityPoints(view, gesture.selection, this.sourceMasks) ?? [anchor])
    }
    const check = this.callbacks.onCheckPlacement
    if (!check) return preview
    if (tool === 'prop' && preview.kind === 'prop') {
      const error = check({ ...(this.toolConfig.prop ?? defaultStamp), tool, positionMm: anchor, rotationDeg: this.rotationDeg })
      if (error) return block(error, [anchor], preview.prop.sizeMm)
    }
    if (tool === 'light' && preview.kind === 'light') {
      const error = check({ tool, positionMm: preview.pointMm, radiusMm: preview.radiusMm })
      if (error) return block(error)
    }
    if (tool === 'room') {
      const polygon = preview.kind === 'rect' ? rectangle(preview.startMm, preview.endMm)
        : preview.kind === 'polygon' ? preview.pointsMm : preview.sketch?.pointsMm
      if (polygon && polygon.length >= 3 && isSimplePolygonMm(polygon)) {
        const error = check({ tool, polygonMm: [...polygon] })
        if (error) return block(error, polygon)
      }
    }
    if (tool === 'wall' && preview.kind === 'line' && !samePoint(preview.startMm, preview.endMm)) {
      const error = check({ tool, startMm: preview.startMm, endMm: preview.endMm, thicknessMm: preview.widthMm ?? 240 })
      if (error) return block(error, [preview.startMm, preview.endMm])
    }
    if ((tool === 'road' || tool === 'bridge') && (preview.kind === 'pathDraft' || preview.kind === 'polyline')) {
      const centerlineMm = preview.kind === 'pathDraft' && preview.pendingSegmentMm
        ? [...preview.pointsMm, ...preview.pendingSegmentMm.filter(point => !preview.pointsMm.some(p => samePoint(p, point)))]
        : [...preview.pointsMm]
      if (centerlineMm.length >= 2) {
        const error = check({ tool, centerlineMm, widthMm: preview.widthMm ?? this.pathWidth() })
        if (error) return block(error, centerlineMm)
      }
    }
    return preview
  }

  private draggedFootprint(id: Id): { width: number; depth: number } | undefined {
    const movable = this.movables.get(id)
    if (movable?.kind !== 'prop') return undefined
    const { sizeMm, scale = 1, rotationDeg } = movable.entity
    const { cos, sin } = propRotationAxes(rotationDeg)
    return { width: scale * (Math.abs(cos) * sizeMm.width + Math.abs(sin) * sizeMm.depth),
      depth: scale * (Math.abs(sin) * sizeMm.width + Math.abs(cos) * sizeMm.depth) }
  }

  private create(draft: EditorDraft2D): void {
    if (this.planSlice?.readOnly) return
    if (this.planSlice?.hasUpperSolids) {
      let covered = false
      if ('polygonMm' in draft) covered = blocksPlanArea(this.planSlice, draft.polygonMm)
      else if ('centerlineMm' in draft) covered = this.coveredStroke(draft.centerlineMm, draft.widthMm)
      else if ('kind' in draft) covered = blocksPlanLine(this.planSlice, draft.pointsMm)
      else if (draft.tool === 'wall') covered = this.coveredStroke([draft.startMm, draft.endMm], draft.thicknessMm)
      else if ('positionMm' in draft) {
        covered = blocksPlanPoint(this.planSlice, draft.positionMm)
        if (draft.tool === 'prop') {
          const { positionMm: p, sizeMm: { width, depth }, scale = 1, rotationDeg } = draft
          const { cos, sin } = propRotationAxes(rotationDeg)
          const w = width * scale / 2, h = depth * scale / 2
          covered ||= blocksPlanArea(this.planSlice, rectangle({ x: -w, y: -h }, { x: w, y: h }).map(({ x, y }) =>
            ({ x: p.x + x * cos - y * sin, y: p.y + x * sin + y * cos })))
        }
      } else if ('wallId' in draft) {
        const wall = this.view?.walls.find(wall => wall.id === draft.wallId)
        if (wall) {
          const length = distance(wall.startMm, wall.endMm)
          const points = [-1, 1].map(side => {
            const fraction = (draft.centerOffsetMm + side * draft.widthMm / 2) / length
            return { x: wall.startMm.x + (wall.endMm.x - wall.startMm.x) * fraction,
              y: wall.startMm.y + (wall.endMm.y - wall.startMm.y) * fraction }
          })
          covered = this.coveredStroke(points, wall.thicknessMm)
        }
      }
      if (covered) {
        this.callbacks.onDrawingError?.('此处被上方楼层遮挡')
        return
      }
    }
    const error = this.callbacks.onCheckPlacement?.(draft)
    if (error) this.callbacks.onDrawingError?.(error)
    else this.callbacks.onCreate?.(draft)
  }

  private coveredStroke(points: readonly PointMm[], widthMm: number) {
    if (blocksPlanLine(this.planSlice, points)) return true
    if (!this.planSlice?.hasUpperSolids || widthMm <= 0) return false
    const outline = points.length === 1 && widthMm >= 4
      ? buildCirclePolygonMm(points[0], Math.round(widthMm / 2), 16) : undefined
    if (outline) return blocksPlanArea(this.planSlice, outline)
    if (points.length < 2) return false
    const stroke = strokeFootprintMm(points.map(integerPoint), Math.round(widthMm))
    return 'polygonMm' in stroke && blocksPlanArea(this.planSlice, stroke.polygonMm)
  }

  private areaBoundary(tool: RectTool, points: readonly PointMm[], roomId?: Id): readonly PointMm[] | null {
    if (tool === 'room' && !this.usesExplicitRoomCarve) {
      return diagnoseRoomBoundaryFailureMm(points, this.floorWalls, {
        editingRoomId: roomId,
        minAreaMm2: MIN_POLYGON_AREA_MM2,
      }).boundary
    }
    if (!isSimplePolygonMm(points)) return null
    return points
  }

  private expansionFor(points: readonly PointMm[], pointMm: PointMm): PreviewOverlay2D['expansion'] {
    if (!this.callbacks.autoExpandBounds || !this.view) return
    const original = this.view.boundsMm
    const boundsMm = expandedBoundsMm(original, points)
    if (boundsMm !== original) return { boundsMm, pointMm }
  }

  private previewPathDraft(screen: ScreenPoint | null): PreviewOverlay2D | null {
    const pointsMm = this.draftPoints
    const last = pointsMm.at(-1)
    const anchor = screen ? screenToWorldMm(screen, this.viewport) : last
    if (!anchor) return null
    const gesture = this.gesture
    const canDrag = this.canDragStraightPath && (!gesture || (gesture.kind === 'draw' && gesture.straightPath))
    const dragStart = canDrag && gesture?.kind === 'draw' && screen && distance(gesture.startPx, screen) > TAP_PX
      ? gesture.startMm : undefined
    const from = dragStart ?? last
    const guide = screen ? this.drawingPoint(screen, from) : undefined
    const end = guide?.pointMm
    const pendingSegmentMm: readonly [PointMm, PointMm] | undefined = from && end && !samePoint(from, end) ? [from, end] : undefined
    let previewPoints: readonly PointMm[] = pointsMm
    if (pendingSegmentMm) previewPoints = dragStart ? pendingSegmentMm : [...pointsMm, pendingSegmentMm[1]]
    const expansion = previewPoints.length >= 2 ? this.expansionFor(previewPoints, anchor) : undefined
    let hint: string | undefined
    if (screen) {
      if (dragStart) hint = pendingSegmentMm ? '松开确定终点' : '继续拖动确定终点'
      else if (pointsMm.length >= 2) hint = pendingSegmentMm ? '可完成 · 点击继续加点' : '可完成 · 双击终点或按 Enter'
      else if (this.extendingPathId) hint = '点击添加续画节点'
      else if (last) hint = '点击添加节点'
      else hint = canDrag ? '点击定起点 · 拖动可画直线' : '点击定起点'
    }
    const segment = pendingSegmentMm ?? previewPoints.slice(-2)
    const measure = segment.length >= 2
      ? `${lengthLabel(distance(segment[0], segment[1]))} · 累计 ${lengthLabel(polylineLengthMm(previewPoints))}` : undefined
    const error = this.drawingError
    const hud = error ?? (measure ? { pointMm: anchor, text: measure, hint } : hint ? { pointMm: anchor, text: hint } : undefined)
    const path = this.extendingPathId ? this.pathExtensionSource(this.extendingPathId) : undefined
    return { kind: 'pathDraft', pointsMm, pendingSegmentMm, widthMm: path?.widthMm ?? this.pathWidth(), hud, expansion: error ? undefined : expansion,
      guide: error ? { pointMm: error.pointMm, invalid: true } : guide }
  }

  private preview(view: WorldViewV2): PreviewOverlay2D | null {
    if (this.view?.audience !== 'gm' || this.gesture?.kind === 'pan' || this.pinch) return null
    const screen = this.cursor
    if (this.sightlineEditPropId !== null) {
      return this.gesture?.kind === 'sightline' && screen
        ? { kind: 'sightline', startMm: this.gesture.startMm, endMm: screenToWorldMm(screen, this.viewport) } : null
    }
    const tool = this.tool
    const gesture = this.gesture
    const cursorMm = screen ? screenToWorldMm(screen, this.viewport) : undefined
    if (this.isRoomCarveBrush || (isTerrainPaintTool(tool) && this.toolConfig.shapeMode === 'brush')) {
      const error = this.drawingError
      const guide = error ? { pointMm: error.pointMm, invalid: true } : undefined
      if (!cursorMm) return error ? { hud: error, guide } : null
      const brush = gesture?.kind === 'stroke' ? gesture.brush : undefined
      const footprint = gesture?.kind === 'stroke' && brush
        ? this.brushResult(gesture, brush) : strokeFootprintMm([cursorMm], this.brushWidthMm)
      const isRoomBrush = this.isRoomCarveBrush
      const op = isRoomBrush ? this.roomCarveOperation('brush') : undefined
      const variant = isRoomBrush ? (op === 'erase' ? 'carve-erase' : 'carve-add') : undefined
      const hudLabel = isRoomBrush
        ? `${op === 'erase' ? '擦除洞室' : '雕琢洞室'} · 直径 ${lengthLabel(brush?.widthMm ?? this.brushWidthMm)}`
        : `直径 ${lengthLabel(brush?.widthMm ?? this.brushWidthMm)}`
      if ('polygonMm' in footprint) return { kind: 'polygon', pointsMm: footprint.polygonMm, freehand: true, variant,
        guide, hud: error ?? { pointMm: cursorMm, text: hudLabel },
        expansion: brush && op !== 'erase' ? this.expansionFor(footprint.polygonMm, cursorMm) : undefined }
      return { sketch: { pointsMm: gesture?.kind === 'stroke' ? gesture.points : [cursorMm], freehand: true, invalid: true },
        hud: { pointMm: cursorMm, text: brushIssues[footprint.reason] } }
    }
    if (tool === 'prop-line') {
      if (gesture?.kind === 'stroke' && cursorMm) {
        const last = gesture.points.at(-1)
        const samples = last && samePoint(last, cursorMm) ? gesture.points : [...gesture.points, cursorMm]
        const smoothed = simplifyAndSmoothPolylineMm(samples)
        const previewLine = smoothed.length >= 2 ? smoothed : samples
        const stamps = this.toolConfig.propLine ? samplePropLineStamps2D(previewLine, this.toolConfig.propLine) : []
        return { kind: 'propLine', pointsMm: previewLine, stamps,
          hud: { pointMm: cursorMm, text: `${stamps.length} 个 · ${lengthLabel(polylineLengthMm(previewLine))}` } }
      }
      return screen ? { guide: this.drawingPoint(screen) } : null
    }
    if (tool === 'prop-scatter' && cursorMm && this.toolConfig.scatter && !this.pinch) {
      const { radiusMm, previewStamps } = this.toolConfig.scatter
      const placements = gesture?.kind === 'stroke' ? gesture.placements : []
      return { scatter: { centerMm: cursorMm, radiusMm, pointsMm: placements.map(p => p.positionMm), stamps: placements.map(p => ({
        ...(previewStamps?.[p.variantIndex] ?? this.toolConfig.prop ?? defaultStamp), positionMm: p.positionMm,
        rotationDeg: p.rotationDeg, scale: p.scale,
      })) } }
    }
    if (gesture?.kind === 'geometry' && cursorMm) {
      const { selection, change } = gesture
      let points: readonly PointMm[] | undefined
      if (this.callbacks.autoExpandBounds && change && (change.kind !== 'vertices' || change.valid)) {
        if (selection.kind === 'wall') {
          const wall = view.walls.find(item => item.id === selection.id)
          if (wall) points = [wall.startMm, wall.endMm]
        } else if (selection.kind === 'room' || selection.kind === 'terrainArea' || selection.kind === 'path') {
          points = entityPoints(view, selection)
        }
      }
      return { expansion: points ? this.expansionFor(points, cursorMm) : undefined,
        hud: gesture.hud ? { text: gesture.hud, pointMm: gesture.guide?.pointMm ?? cursorMm } : undefined,
        guide: gesture.guide,
        sketch: change?.kind === 'vertices' && !change.valid ? { pointsMm: change.points,
          closed: selection.kind !== 'path', invalid: true } : undefined }
    }
    if (gesture?.kind === 'move' && gesture.moved) return { guide: gesture.guide }
    if (gesture?.kind === 'stroke' && cursorMm) {
      const closed = isRectTool(tool)
      const last = gesture.points.at(-1)
      const samples = last && samePoint(last, cursorMm) ? gesture.points : [...gesture.points, cursorMm]
      const smoothed = smoothStrokePoints(samples, closed)
      const boundary = closed ? this.areaBoundary(tool, smoothed) : smoothed.length >= 2 ? smoothed : null
      if (boundary) {
        const hud = { pointMm: cursorMm, text: closed ? areaLabel(boundary) : lengthLabel(polylineLengthMm(boundary)) }
        const expansion = tool === 'mask' ? undefined : this.expansionFor(boundary, cursorMm)
        return closed ? { kind: 'polygon', pointsMm: boundary, hud, expansion, freehand: true }
          : { kind: 'polyline', pointsMm: boundary, widthMm: this.pathWidth(), hud, expansion, freehand: true }
      }
      const invalid = closed && samples.length >= 3
      const hudText = invalid
        ? tool === 'room'
          ? this.diagnoseAreaFailure('room', smoothed)
          : polygonAreaMm2(smoothed) < MIN_POLYGON_AREA_MM2 ? '面积小于 0.01 m²，请拖大一些'
            : !isSimplePolygonMm(smoothed) ? '轮廓存在自交，请避免交叉'
              : '与现有墙体或门窗冲突'
        : !closed && samples.length >= 2 ? '绘制路径过短，请继续拖动' : undefined
      return {
        sketch: { pointsMm: samples, freehand: true, invalid },
        hud: hudText ? { pointMm: cursorMm, text: hudText } : undefined,
      }
    }
    if (this.drawsClicks) {
      if (isPathTool(tool)) return this.previewPathDraft(screen)
      const points = this.draftPoints
      if (!points.length) return screen ? { guide: this.drawingPoint(screen) } : null
      const last = points.at(-1)!
      const target = screen ? this.pointDraftGuide(screen) : undefined
      const closeHover = target?.kind === 'close'
      const end = closeHover || target?.invalid ? undefined : target?.pointMm
      const pointsMm = end && !samePoint(last, end) ? [...points, end] : points
      const closed = isRectTool(tool)
      const boundary = closed ? pointsMm === points ? this.draftBoundary : this.areaBoundary(tool, pointsMm)
        : pointsMm.length >= 2 ? pointsMm : null
      const invalid = !!target?.invalid || (closed && pointsMm.length >= 3 && !boundary)
      const guide = target && tool === 'room' && boundary ? boundaryGuide(target, boundary) : target
      const pointMm = guide?.pointMm ?? last
      const expansion = tool !== 'mask' && boundary && !invalid ? this.expansionFor(boundary, pointMm) : undefined
      const from = samePoint(target?.pointMm ?? last, last) ? points.at(-2) ?? last : last
      const measureFrom = tool === 'room' && boundary ? boundaryGuide({ pointMm: from }, boundary).pointMm : from
      const segment = lengthLabel(distance(measureFrom, pointMm))
      const text = invalid
        ? tool === 'room' && pointsMm.length >= 3 && !boundary
          ? this.diagnoseAreaFailure('room', pointsMm)
          : '轮廓无法闭合'
        : closed ? boundary ? `${segment} · ${areaLabel(boundary)}` : segment
          : `${segment} · 累计 ${lengthLabel(polylineLengthMm(pointsMm))}`
      const hud = cursorMm ? { pointMm, text } : undefined
      return { sketch: { pointsMm: boundary ?? points, cursorMm: boundary ? undefined : end, closed,
        placedPointsMm: points.map((p, index) => {
          const ring = index === 0 ? this.draftBoundary ?? boundary : boundary
          return ring && tool === 'room' ? boundaryGuide({ pointMm: p }, ring).pointMm : p
        }),
        invalid }, hud, expansion, guide }
    }
    if (tool === 'terrain-sculpt') {
      const pointMm = this.terrainPreview?.pointMm ?? cursorMm
      if (!pointMm) return null
      const config = gesture?.kind === 'sculpt' ? gesture.config : this.terrainSculptConfig
      const startMm = this.terrainPreview?.startMm ?? (gesture?.kind === 'sculpt' ? gesture.stroke.startMm : undefined)
      return { kind: 'terrainBrush', pointMm, ...config, startMm: config.mode === 'slope' ? startMm : undefined }
    }
    if (!screen) return null
    if (tool === 'nature-brush') {
      const brush = gesture?.kind === 'nature' ? gesture.stroke : this.toolConfig.environmentBrush ?? this.toolConfig.naturalBrush
      const pointMm = screenToWorldMm(screen, this.viewport)
      if (!brush || (!('channel' in brush) && (!view.floor.nature || view.floor.nature.enabled === false))) return null
      return { kind: 'naturalBrush', pointMm, radiusMm: brush.radiusMm,
        mode: 'channel' in brush ? brush.erase ? 'erase' : brush.channel === 'shelter' ? 'grass' : 'wetness' : brush.kind,
        pointsMm: gesture?.kind === 'nature' ? gesture.stroke.pointsMm : [] }
    }
    if (tool === 'door' || tool === 'window') {
      return this.openingAt(screen, tool)
    }
    if (tool === 'select' || tool === 'prop-scatter' || this.toolConfig.shapeMode === 'freehand' && (isPathTool(tool) || isRectTool(tool))) return null
    const guide = this.drawingPoint(screen, gesture?.kind === 'draw' ? gesture.startMm : undefined)
    const endMm = guide.pointMm
    if (gesture?.kind === 'draw') {
      const { startMm } = gesture
      if (tool === 'room' && this.toolConfig.shapeMode === 'circle') {
        const draft = roundTowerDraft(startMm, endMm)
        return { kind: 'polygon', pointsMm: draft.polygonMm, guide,
          expansion: this.expansionFor(draft.polygonMm, endMm),
          hud: { pointMm: endMm, text: `圆塔 · 半径 ${lengthLabel(draft.tower.radiusMm)}` } }
      }
      if (isRectTool(tool)) {
        const polygon = rectangle(startMm, endMm)
        const validSize = startMm.x !== endMm.x && startMm.y !== endMm.y
        const dragged = distance(gesture.startPx, screen) > TAP_PX
        if (!validSize && dragged) {
          return {
            sketch: { pointsMm: polygon, closed: true, invalid: true },
            guide: { ...guide, invalid: true },
            hud: { pointMm: endMm, text: `宽或高被吸附为 0（当前步长 ${this.formatStepLabel()}）` },
          }
        }
        const boundary = validSize ? this.resolveRectangle(tool, polygon) : null
        if (validSize && !boundary) return { sketch: { pointsMm: polygon, closed: true, invalid: true },
          guide: { ...guide, invalid: true },
          hud: { pointMm: endMm, text: tool === 'room' ? this.diagnoseAreaFailure('room', polygon) : '轮廓无法闭合' } }
        if (boundary && (boundary.length !== polygon.length || boundary.some((point, i) => !samePoint(point, polygon[i])))) {
          const resolvedGuide = boundaryGuide(guide, boundary)
          const xs = boundary.map(point => point.x), ys = boundary.map(point => point.y)
          const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys)
          return { kind: 'polygon', pointsMm: boundary, guide: resolvedGuide,
            expansion: this.expansionFor(boundary, resolvedGuide.pointMm),
            hud: { pointMm: resolvedGuide.pointMm, text: `${(w / 1000).toFixed(2)} × ${(h / 1000).toFixed(2)} m · ${areaLabel(boundary)}` } }
        }
        const w = Math.abs(startMm.x - endMm.x) / 1000, h = Math.abs(startMm.y - endMm.y) / 1000
        const carveVariant = tool === 'room' && this.usesExplicitRoomCarve
          ? (this.roomCarveOperation('rect') === 'erase' ? 'carve-erase' : 'carve-add')
          : undefined
        const expansion = tool !== 'mask' && carveVariant !== 'carve-erase' && boundary ? this.expansionFor(boundary, endMm) : undefined
        return { kind: 'rect', startMm, endMm, variant: carveVariant, expansion, guide,
          hud: { pointMm: endMm, text: `${w.toFixed(2)} × ${h.toFixed(2)} m · ${(w * h).toFixed(2)} m²` } }
      }
      if (tool === 'wall') {
        return { kind: 'line', startMm, endMm, widthMm: positiveMm(this.toolConfig.wallThicknessMm, 240), guide,
          expansion: samePoint(startMm, endMm) ? undefined : this.expansionFor([startMm, endMm], endMm),
          hud: { pointMm: endMm, text: lengthLabel(distance(startMm, endMm)) } }
      }
    }
    if (tool === 'prop') {
      const prop = { ...(this.toolConfig.prop ?? defaultStamp), positionMm: endMm, rotationDeg: this.rotationDeg }
      const { cos, sin } = propRotationAxes(this.rotationDeg)
      const group = this.toolConfig.propGroup?.map(({ offsetMm, rotationDeg, ...stamp }) => ({ ...stamp,
        positionMm: integerPoint({ x: endMm.x + offsetMm.x * cos - offsetMm.y * sin,
          y: endMm.y + offsetMm.x * sin + offsetMm.y * cos }),
        rotationDeg: ((this.rotationDeg + rotationDeg) % 360 + 360) % 360,
      }))
      const footprint = prop.token?.footprint
      const appearanceSize = prop.scale ?? 1
      const hud = footprint && !group?.length ? { pointMm: endMm,
        hint: `战术占地 ${footprint.mode === 'cells' ? `${footprint.columns} × ${footprint.rows} 格`
          : `${lengthLabel(footprint.widthMm)} × ${lengthLabel(footprint.depthMm)}`}`,
        text: `外观范围 ${lengthLabel(prop.sizeMm.width * appearanceSize)} × ${lengthLabel(prop.sizeMm.depth * appearanceSize)}`,
      } : undefined
      return { kind: 'prop', guide, prop, hud, group: group?.length ? group : undefined }
    }
    if (gesture?.kind === 'noteCurve' && tool === 'note') {
      const noteConfig = this.toolConfig.noteConfig
      const labelStyle: MapLetteringStyle = noteConfig?.labelStyle ?? 'river'
      const text = noteConfig?.labelText?.trim() || '地名标注'
      const pts = cursorMm && (!gesture.points.at(-1) || distance(gesture.points.at(-1)!, cursorMm) >= 50)
        ? [...gesture.points, cursorMm]
        : gesture.points
      return {
        curvedLabelDraft: { pointsMm: pts, text, labelStyle, fontScale: noteConfig?.fontScale },
        hud: cursorMm ? { pointMm: cursorMm, text: `曲线标注 · ${pts.length} 点` } : undefined,
      }
    }
    if (tool === 'light') return { kind: 'light', guide, pointMm: endMm, radiusMm: positiveMm(this.toolConfig.lightRadiusMm, 2700) }
    if (tool === 'decal') {
      const stamp = this.toolConfig.decalStamp
      if (!stamp) return { guide }
      return { guide, decalStamp: { ...stamp, positionMm: endMm } }
    }
    if (tool === 'note') {
      if (this.toolConfig.noteConfig?.mode === 'curved-label') {
        return { kind: 'note', guide, pointMm: endMm, hud: { pointMm: endMm, text: '拖动绘制曲线标注 / 轻点放置' } }
      }
      return { kind: 'note', guide, pointMm: endMm }
    }
    return { guide }
  }

  private commitDrawing(gesture: Extract<Gesture, { kind: 'draw' }>, point: ScreenPoint): void {
    if (this.view?.audience !== 'gm') return
    const tool = this.tool
    if (this.drawsClicks) {
      if (distance(gesture.startPx, point) <= TAP_PX) {
        if (this.cursor) this.draftClick = this.pointDraftGuide(point)
      } else if (isPathTool(tool) && gesture.straightPath && this.canDragStraightPath) {
        const endMm = this.drawingPoint(point, gesture.startMm).pointMm
        if (!samePoint(gesture.startMm, endMm)) {
          this.clearPointDraft()
          this.createPath(tool, [gesture.startMm, endMm])
        } else {
          this.callbacks.onDrawingError?.('线段过短，起终点被吸附到同一位置。请拖长一些或按住 Alt 自由绘制。')
        }
      } else {
        this.callbacks.onDrawingError?.('点击时鼠标移动过大未落点，请原地轻点放置。')
      }
      return
    }
    if (tool === 'door' || tool === 'window') {
      if (distance(gesture.startPx, point) > TAP_PX) {
        this.callbacks.onDrawingError?.('点击时鼠标移动过大，请原地轻点墙体放置门窗。')
        return
      }
      const result = this.openingPreviewAt(point, tool)
      if (!result) {
        this.callbacks.onDrawingError?.('请点击在墙体上放置门窗。')
        return
      }
      if (result.preview.kind === 'wallSnap') {
        this.create({ tool, wallId: result.preview.wallId, centerOffsetMm: result.preview.centerOffsetMm, widthMm: result.preview.widthMm })
      } else if (result.error) {
        this.callbacks.onDrawingError?.(result.error)
      }
      return
    }
    const endMm = this.drawingPoint(point, gesture.startMm).pointMm
    if (isRectTool(tool)) {
      const dragPx = distance(gesture.startPx, point)
      if (tool === 'room' && this.toolConfig.shapeMode === 'circle') {
        if (dragPx <= TAP_PX || samePoint(gesture.startMm, endMm)) this.callbacks.onDrawingError?.('请从塔心拖到塔身边缘')
        else this.create(roundTowerDraft(gesture.startMm, endMm))
        return
      }
      if (dragPx <= TAP_PX) {
        this.callbacks.onDrawingError?.('请按住拖动拉出矩形范围')
        return
      }
      if (gesture.startMm.x === endMm.x || gesture.startMm.y === endMm.y) {
        this.callbacks.onDrawingError?.(`矩形太小，宽或高被当前吸附步长（${this.formatStepLabel()}）归零。请拖大一些，或按住 Alt 临时关闭吸附自由绘制。`)
        return
      }
      const polygonMm = rectangle(gesture.startMm, endMm)
      if (!this.resolveRectangle(tool, polygonMm)) {
        this.callbacks.onDrawingError?.(this.diagnoseAreaFailure(tool, polygonMm))
        return
      }
      if (tool === 'room' && this.usesExplicitRoomCarve) {
        this.create({ kind: 'room-carve', operation: this.roomCarveOperation('rect'), polygonMm, mode: 'rect' })
      } else {
        this.create({ tool, polygonMm })
      }
      return
    }
    if (tool === 'wall') {
      if (!samePoint(gesture.startMm, endMm)) this.create({
        tool, startMm: gesture.startMm, endMm, thicknessMm: positiveMm(this.toolConfig.wallThicknessMm, 240),
      })
      else if (distance(gesture.startPx, point) <= TAP_PX) this.callbacks.onDrawingError?.('请按住拖动绘制墙体线段。')
      else this.callbacks.onDrawingError?.('线段过短，起终点被吸附到同一位置。请拖长一些或按住 Alt 自由绘制。')
      return
    }
    if (distance(gesture.startPx, point) > TAP_PX) {
      if (tool === 'light' || tool === 'note' || tool === 'decal') {
        this.callbacks.onDrawingError?.('点击时鼠标移动过大未落点，请原地轻点放置。')
      }
      return
    }
    if (tool === 'prop') {
      this.create({ ...(this.toolConfig.prop ?? defaultStamp), tool, positionMm: endMm, rotationDeg: this.rotationDeg })
    } else if (tool === 'light') {
      this.create({ tool, positionMm: endMm, radiusMm: positiveMm(this.toolConfig.lightRadiusMm, 2700) })
    } else if (tool === 'note') this.create({ tool, positionMm: endMm })
    else if (tool === 'decal') this.create({ tool: 'decal', positionMm: endMm })
  }

  private resolveRectangle(tool: RectTool, polygon: PointMm[]): readonly PointMm[] | null {
    return tool === 'room' && !this.usesExplicitRoomCarve
      ? diagnoseRoomBoundaryFailureMm(polygon, this.floorWalls, { minAreaMm2: MIN_POLYGON_AREA_MM2 }).boundary
      : polygon
  }

  private pathExtensionSource(id: Id): PathV2 | undefined {
    const view = this.view
    if (view?.audience !== 'gm') return
    return view.paths.find(path => path.id === id && path.floorId === view.floor.id && path.kind === this.tool)
  }

  beginPathExtension(id: Id): boolean {
    const view = this.view
    if (this.disposed || !view || !this.isRoadOrBridgeDraft || !this.callbacks.onUpdatePathPoints
      || this.pointDraft || this.gesture || this.pinch || this.draftClick) return false
    const path = this.pathExtensionSource(id)
    const endpoint = path?.centerlineMm.at(-1)
    if (!path || !endpoint || path.centerlineMm.length < 2 || isLayerLocked(view, path.layerId) || blocksPlanPoint(this.planSlice, endpoint)) return false
    this.extendingPathId = id
    this.draftPoints = [{ ...endpoint }]
    this.drawingError = undefined
    this.reportPointDraft()
    this.invalidate()
    return true
  }

  private reportPointDraft(): void {
    const tool = this.tool
    const extendingPathId = this.extendingPathId
    const pointCount = extendingPathId ? this.draftPoints.length - 1 : this.draftPoints.length
    const canRedo = this.draftRedoPoints.length > 0
    const closed = isRectTool(tool)
    this.draftBoundary = closed && pointCount >= 3 ? this.areaBoundary(tool, this.draftPoints) : null
    const canFinish = closed ? this.draftBoundary !== null : pointCount >= (extendingPathId ? 1 : 2)
    if (pointCount === (this.pointDraft?.pointCount ?? 0) && canFinish === (this.pointDraft?.canFinish ?? false)
      && canRedo === (this.pointDraft?.canRedo ?? false) && extendingPathId === this.pointDraft?.extendingPathId) return
    this.pointDraft = pointCount || canRedo || extendingPathId
      ? { pointCount, canFinish, canRedo, ...(extendingPathId ? { extendingPathId } : {}) } : null
    this.callbacks.onPointDraftChange?.(this.pointDraft)
  }

  private clearPointDraft(): void {
    this.draftPoints = []
    this.draftRedoPoints = []
    this.extendingPathId = undefined
    this.draftClick = undefined
    this.drawingError = undefined
    this.reportPointDraft()
  }

  getDraftSnapshot(): PointDraftSnapshot2D | null {
    const view = this.view
    if (this.disposed || view?.audience !== 'gm' || !this.drawsClicks || !this.pointDraft) return null
    const extendingPathId = this.extendingPathId
    return { sourceId: view.sourceId, floorId: view.floor.id, tool: this.tool,
      pointsMm: this.draftPoints.map(point => ({ ...point })), redoPointsMm: this.draftRedoPoints.map(point => ({ ...point })),
      ...(extendingPathId ? { extendingPathId } : {}) }
  }

  restoreDraft(snapshot: PointDraftSnapshot2D): boolean {
    const view = this.view
    if (this.disposed || view?.audience !== 'gm' || this.planSlice?.readOnly || !this.drawsClicks || this.gesture || this.pinch
      || view.sourceId !== snapshot.sourceId || view.floor.id !== snapshot.floorId || this.tool !== snapshot.tool
      || !(snapshot.pointsMm.length || snapshot.redoPointsMm.length)
      || (snapshot.extendingPathId && (!this.isRoadOrBridgeDraft || !snapshot.pointsMm.length || !this.callbacks.onUpdatePathPoints))) return false
    const isIntegerPoint = ({ x, y }: PointMm) => Number.isSafeInteger(x) && Number.isSafeInteger(y)
    if (!snapshot.pointsMm.every(isIntegerPoint) || !snapshot.redoPointsMm.every(isIntegerPoint)) return false
    if (blocksPlanLine(this.planSlice, snapshot.pointsMm)) return false
    this.draftPoints = snapshot.pointsMm.map(point => ({ ...point }))
    this.draftRedoPoints = snapshot.redoPointsMm.map(point => ({ ...point }))
    this.extendingPathId = snapshot.extendingPathId
    this.draftClick = undefined
    this.drawingError = undefined
    this.reportPointDraft()
    this.invalidate()
    return true
  }

  private pathExtensionError(text: string): false {
    this.drawingError = { pointMm: this.draftPoints.at(-1)!, text }
    this.callbacks.onDrawingError?.(text)
    this.invalidate()
    return false
  }

  private finishPathExtension(view: WorldViewV2, id: Id): boolean {
    const path = this.pathExtensionSource(id)
    const update = this.callbacks.onUpdatePathPoints
    const endpoint = path?.centerlineMm.at(-1)
    if (!path || !endpoint || path.centerlineMm.length < 2 || isLayerLocked(view, path.layerId) || !update) {
      return this.pathExtensionError('原路径已移除或无法编辑，无法完成续画')
    }
    if (!samePoint(endpoint, this.draftPoints[0])) return this.pathExtensionError('原路径末端已移动，无法完成续画')
    const centerlineMm = [...path.centerlineMm, ...this.draftPoints.slice(1)]
    if (update(id, centerlineMm) === false) return this.pathExtensionError('未能保存续画，请检查原路径后再试')
    this.clearPointDraft()
    this.invalidate()
    return true
  }

  finishDraft(): boolean {
    const view = this.view
    if (!this.drawsClicks || view?.audience !== 'gm' || this.planSlice?.readOnly) return false
    if (!this.pointDraft?.canFinish) {
      if (this.draftPoints.length) this.callbacks.onDrawingError?.(this.diagnoseDraftFinishFailure())
      return false
    }
    const draftWidth = isPathTool(this.tool) ? this.pathWidth() : positiveMm(this.toolConfig.wallThicknessMm, 240)
    if (isRectTool(this.tool)
      ? blocksPlanArea(this.planSlice, this.draftBoundary ?? this.draftPoints)
      : this.coveredStroke(this.draftPoints, draftWidth)) {
      return this.pathExtensionError('部分绘制区域被上方楼层遮挡')
    }
    if (this.extendingPathId) return this.finishPathExtension(view, this.extendingPathId)
    const tool = this.tool
    const points = this.draftPoints
    this.clearPointDraft()
    if (isRectTool(tool)) {
      if (tool === 'room' && this.usesExplicitRoomCarve) {
        this.create({ kind: 'room-carve', operation: this.roomCarveOperation('polygon'), polygonMm: points, mode: 'polygon' })
      } else {
        this.create({ tool, polygonMm: points })
      }
    }
    else if (tool === 'wall') {
      const thicknessMm = positiveMm(this.toolConfig.wallThicknessMm, 240)
      if (this.callbacks.onCreateWallChain) this.callbacks.onCreateWallChain({ pointsMm: points, thicknessMm })
      else points.slice(1).forEach((endMm, i) => this.create({ tool, startMm: points[i], endMm, thicknessMm }))
    } else if (isPathTool(tool)) this.createPath(tool, points)
    this.invalidate()
    return true
  }

  undoDraftPoint(): boolean {
    if (this.extendingPathId && this.draftPoints.length === 1) return false
    const point = this.draftPoints.pop()
    if (!point) return false
    this.draftRedoPoints.push(point)
    this.draftClick = undefined
    this.reportPointDraft()
    this.invalidate()
    return true
  }

  redoDraftPoint(): boolean {
    const point = this.draftRedoPoints.at(-1)
    const last = this.draftPoints.at(-1)
    if (!point || blocksPlanLine(this.planSlice, last ? [last, point] : [point])) return false
    this.draftRedoPoints.pop()
    this.draftPoints.push(point)
    this.draftClick = undefined
    this.reportPointDraft()
    this.invalidate()
    return true
  }

  private createPath(tool: PathTool, centerlineMm: PointMm[]): void {
    if (centerlineMm.length < 2) return
    const geometry = { centerlineMm, widthMm: this.pathWidth() }
    this.create(tool === 'stairs' || tool === 'ramp'
      ? { ...geometry, tool, kind: 'path', pathKind: tool } : { ...geometry, tool })
  }

  private movePreview(gesture: Extract<Gesture, { kind: 'move' }>, point: ScreenPoint): void {
    if (!gesture.moved && distance(gesture.startPx, point) <= TAP_PX) return
    const raw = unproject(point, this.viewport)
    const anchor = this.movables.get(gesture.anchorId)
    const prop = anchor?.kind === 'prop' ? anchor.entity : undefined
    const guide = this.pointSnap({
      x: gesture.anchorMm.x + raw.x - gesture.startMm.x,
      y: gesture.anchorMm.y + raw.y - gesture.startMm.y,
    }, { prop, ignoredProps: gesture.origins, defaultStepMm: this.toolConfig.snapMode === undefined ? 0 : 250 })
    gesture.guide = guide
    gesture.deltaMm = { x: guide.pointMm.x - gesture.anchorMm.x, y: guide.pointMm.y - gesture.anchorMm.y }
    gesture.moved = true
  }

  private marqueePreview(gesture: Extract<Gesture, { kind: 'marquee' }>, point: ScreenPoint): void {
    if (gesture.bounds || distance(gesture.startPx, point) > TAP_PX) {
      gesture.bounds = boundsBetween(gesture.startMm, screenToWorldMm(point, this.viewport))
    }
  }

  private selectionHandles(view = this.view): SelectionHandle2D[] {
    const items = this.selectedItems
    if (this.planSlice?.readOnly || this.tool !== 'select' || this.fluidEditor?.mode || this.sightlineEditPropId !== null || view?.audience !== 'gm' || items.length !== 1) return []
    const selection = items[0]
    if (this.callbacks.isSelectionLocked?.(selection)) return []
    if (selection.kind === 'terrainArea' && view.terrainAreas.some(area => area.id === selection.id && area.fluid?.footprint === 'stroke')) return []
    if (selection.kind === 'privacyMask' && this.sourceMasks) {
      const points = entityPoints(view, selection, this.sourceMasks)
      if (points) {
        const change = this.gesture?.kind === 'geometry' ? this.gesture.change : undefined
        const outerMm = change?.kind === 'vertices' ? change.points : change?.kind === 'translation'
          ? points.map(p => translated(p, change.delta)) : points
        view = { ...view, privacyMasks: view.privacyMasks.map(m => m.id === selection.id ? { ...m, outerMm } : m) }
      }
    }
    return computeSelectionHandles2D(view, selection, this.viewport).filter(handle => !blocksPlanPoint(this.planSlice, handle.pointMm))
  }

  private vertexCallback(kind: HitResult2D['kind']) {
    switch (kind) {
      case 'room': return this.callbacks.onReshapeRoom
      case 'terrainArea': return this.callbacks.onUpdateTerrainPolygon
      case 'privacyMask': return this.callbacks.onUpdatePrivacyMaskPolygon
      case 'path': return this.callbacks.onUpdatePathPoints
    }
  }

  private translationCallback(kind: HitResult2D['kind']) {
    switch (kind) {
      case 'room': return this.callbacks.onMoveRoom
      case 'terrainArea': return this.callbacks.onMoveTerrainArea
      case 'privacyMask': return this.callbacks.onMovePrivacyMask
      case 'path': return this.callbacks.onMovePath
      case 'wall': return this.callbacks.onMoveWall
    }
  }

  private editVertices(selection: HitResult2D, points: PointMm[]): void {
    const { kind, id } = selection
    this.vertexCallback(kind)?.(kind === 'privacyMask' ? maskSourceId(id) : id, points)
  }

  private removeVertex(selection: HitResult2D, index: number): void {
    const points = this.view && entityPoints(this.view, selection, this.sourceMasks)
    if (!points || !points[index]) return
    const minPoints = selection.kind === 'path' ? 2 : 3
    if (points.length <= minPoints) {
      this.callbacks.onDrawingError?.(selection.kind === 'path'
        ? '路径至少需要保留 2 个顶点，无法继续删除。'
        : '多边形至少需要保留 3 个顶点，无法继续删除。')
      return
    }
    const next = points.filter((_, i) => i !== index)
    if (selection.kind !== 'path') {
      if (polygonAreaMm2(next) < MIN_POLYGON_AREA_MM2) {
        this.callbacks.onDrawingError?.('删除该顶点后面积小于 0.01 m²，无法删除。')
        return
      }
      if (!isSimplePolygonMm(next)) {
        this.callbacks.onDrawingError?.('删除该顶点会导致轮廓自交，无法删除。')
        return
      }
    }
    const guide = selection.kind === 'terrainArea' ? this.view?.terrainAreas.find(area => area.id === selection.id)?.fluid?.centerlineMm : undefined
    if (guide?.length && !isFluidGuideInsideMm(guide, next)) return this.callbacks.onDrawingError?.('调整后须保留水域内的引导线')
    this.focusedVertex = undefined
    this.editVertices(selection, next)
  }

  private geometryPreview(g: GeometryGesture, point: ScreenPoint): void {
    const view = this.view
    if (!view || distance(g.startPx, point) < 2) {
      g.change = undefined
      g.hud = undefined
      g.guide = undefined
      g.invalidReason = undefined
      return
    }
    const { selection, handle, startMm } = g
    const raw = screenToWorldMm(point, this.viewport)
    const { id, kind } = selection
    g.change = undefined
    g.hud = undefined
    g.guide = undefined
    g.invalidReason = undefined
    if (selection.kind === 'opening') {
      const wall = view.walls.find(w => w.id === selection.wallId)
      const tolerance = this.snapMode === 'smart' && this.snapToEdges ? snapToleranceMm(this.viewport.zoomPxPerM) : 0
      if (wall) previewOpeningDrag(g, wall, raw, tolerance)
    } else if (!handle) {
      const delta = snapPointMm({ x: raw.x - startMm.x, y: raw.y - startMm.y }, this.editingStep())
      if (!delta.x && !delta.y) return
      if (kind === 'room') {
        const points = entityPoints(view, selection)?.map(p => translated(p, delta))
        if (!points) return
        const boundary = this.areaBoundary(kind, points, id)
        if (boundary) g.change = { kind: 'translation', delta, boundary }
        else {
          const reason = this.diagnoseAreaFailure(kind, points, id)
          g.change = { kind: 'vertices', points, valid: false }
          g.hud = reason
          g.invalidReason = reason
        }
      } else g.change = { kind: 'translation', delta }
    } else if (kind === 'prop') {
      const prop = view.props.find(p => p.id === id)
      if (!prop) return
      previewPropTransform(g, prop, raw, handle, this.shift)
    } else if (kind === 'wall') {
      const wall = view.walls.find(w => w.id === id)
      if (!wall) return
      const start = handle.kind === 'start'
      const anchor = start ? wall.endMm : wall.startMm
      const guide = this.pointSnap(raw, { structure: { kind: 'wall', ignoreWallId: id }, angleFrom: anchor })
      const end = guide.pointMm
      const nextStart = start ? end : anchor
      const nextEnd = start ? anchor : end
      if (!resizeWallWithOpenings(wall, nextStart, nextEnd)) {
        const diag = this.diagnoseWallResizeFailure(nextStart, nextEnd)
        g.hud = diag.hud
        g.guide = { ...guide, invalid: true }
        g.invalidReason = diag.toast
        return
      }
      g.change = { kind: 'endpoint', patch: start ? { startMm: end } : { endMm: end } }
      g.hud = lengthLabel(distance(anchor, end))
      g.guide = guide
    } else {
      const original = entityPoints(view, selection, this.sourceMasks)
      if (!original) return
      const insert = handle.kind === 'midpoint'
      const index = handle.index + (insert ? 1 : 0)
      const anchor = !index && kind === 'path' ? original[1] : original[(index + original.length - 1) % original.length]
      const guide = this.pointSnap(raw, { angleFrom: anchor, structure: kind === 'room' ? { kind, ignoreRoomId: id } : undefined })
      const end = guide.pointMm
      if (kind === 'terrainArea' && insert && !this.shift && this.callbacks.resizeTerrainEdge?.(id)) {
        const next = index % original.length
        const edgeEnd = original[next]
        const dx = edgeEnd.x - anchor.x, dy = edgeEnd.y - anchor.y
        const length = Math.hypot(dx, dy)
        if (!length) return
        const distance = ((end.y - anchor.y) * dx - (end.x - anchor.x) * dy) / length
        const delta = { x: Math.round(-dy * distance / length), y: Math.round(dx * distance / length) }
        const points = original.map((p, i) => i === handle.index || i === next ? translated(p, delta) : p)
        const valid = isSimplePolygonMm(points)
        g.change = { kind: 'vertices', points, valid }
        g.guide = { ...guide, invalid: !valid, pointMm: translated(handle.pointMm, delta) }
        g.hud = valid ? '移动边界 ' + lengthLabel(Math.abs(distance)) : '轮廓无法闭合'
        if (!valid) g.invalidReason = this.diagnoseAreaFailure('terrain', points)
        return
      }
      const points = original.toSpliced(index, insert ? 0 : 1, end)
      const distinct = !points.some((p, i) => i > 0 && samePoint(p, points[i - 1]))
      const boundary = kind === 'room' && distinct ? this.areaBoundary(kind, points, id) : undefined
      const centerline = kind === 'terrainArea' ? view.terrainAreas.find(area => area.id === id)?.fluid?.centerlineMm : undefined
      const containsGuide = !centerline?.length || isFluidGuideInsideMm(centerline, points)
      const valid = distinct && containsGuide && (kind === 'path' || (!samePoint(points[0], points.at(-1)!) && (kind === 'room' ? !!boundary : isSimplePolygonMm(points))))
      g.change = { kind: 'vertices', points, valid, boundary: boundary ?? undefined }
      g.guide = valid ? boundary ? boundaryGuide(guide, boundary) : guide : { ...guide, invalid: true }
      if (!valid) {
        g.invalidReason = !containsGuide
          ? '调整后须保留水域内的引导线'
          : !distinct
            ? '与相邻顶点重合，无法应用修改。'
            : kind === 'room'
              ? this.diagnoseAreaFailure('room', points, id)
              : kind === 'terrainArea'
                ? this.diagnoseAreaFailure('terrain', points)
                : kind === 'privacyMask'
                  ? this.diagnoseAreaFailure('mask', points)
                  : '当前轮廓无效，无法应用修改。'
      }
      g.hud = valid
        ? lengthLabel(distance(anchor, g.guide.pointMm))
        : containsGuide && kind === 'room' && g.invalidReason
          ? g.invalidReason
          : containsGuide ? '轮廓无法闭合' : '调整后须保留水域内的引导线'
    }
  }

  private commitGeometry(g: GeometryGesture): void {
    const { selection, change } = g
    const view = this.view
    if (view?.audience !== 'gm' || this.planSlice?.readOnly) return
    if (!change) {
      if (g.invalidReason) this.callbacks.onDrawingError?.(g.invalidReason)
      return
    }
    const { id, kind } = selection
    if (this.planSlice?.hasUpperSolids) {
      const points = entityPoints(view, selection, this.sourceMasks)
      const wall = kind === 'wall' ? view.walls.find(wall => wall.id === id) : undefined
      const translatedPoints = points ?? (wall ? [wall.startMm, wall.endMm] : [])
      const covered = g.guide && blocksPlanPoint(this.planSlice, g.guide.pointMm)
        || change.kind === 'translation' && (translatedPoints.some(point => blocksPlanLine(this.planSlice, [point, translated(point, change.delta)]))
          || (points && kind !== 'path' && blocksPlanArea(this.planSlice, points.map(point => translated(point, change.delta)))))
        || change.kind === 'vertices' && points && change.points.some((point, i) =>
          !samePoint(point, points[i] ?? point) && blocksPlanPoint(this.planSlice, point))
      if (covered) {
        this.callbacks.onDrawingError?.('编辑位置被上方楼层遮挡')
        return
      }
    }
    switch (change.kind) {
      case 'vertices':
        if (change.valid) this.editVertices(selection, change.points)
        else this.callbacks.onDrawingError?.(g.invalidReason ?? '当前轮廓无效，已恢复原形状。')
        break
      case 'opening': if (selection.kind === 'opening') this.callbacks.onUpdateOpeningGeometry?.(selection.wallId, id, change.patch); break
      case 'endpoint': this.callbacks.onUpdateWallGeometry?.(id, change.patch); break
      case 'transform': this.callbacks.onTransformProp?.(id, change.patch); break
      case 'translation': {
        const error = this.callbacks.onCheckMove?.([selection], change.delta)
        if (error) {
          this.callbacks.onDrawingError?.(error)
          break
        }
        this.translationCallback(kind)?.(kind === 'privacyMask' ? maskSourceId(id) : id, change.delta)
        break
      }
    }
  }

  private suppressContext = false

  private beginSelection(point: ScreenPoint, event: PointerEvent): Gesture | null {
    const hit = this.pick(point)
    const { pointerId, shiftKey } = event
    const handles = this.selectionHandles()
    const selection = this.selectedItems[0]
    const view = this.view
    const strokeArea = view?.audience === 'gm' && selection?.kind === 'terrainArea' && !this.callbacks.isSelectionLocked?.(selection) && view.terrainAreas.some(area =>
      area.id === selection.id && area.fluid?.footprint === 'stroke' && !isLayerLocked(view, area.layerId))
    this.focusedVertex = undefined
    if (event.ctrlKey || event.metaKey) {
      return { kind: 'marquee', pointerId, startPx: point, startMm: screenToWorldMm(point, this.viewport), hit, additive: shiftKey }
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const hits = this.pickStack(point)
      if (hits.length > 0) {
        const current = this.selectedItems.length === 1 ? this.selectedItems[0] : null
        const currentIndex = current ? hits.findIndex(item => sameHit(item, current)) : -1
        const nextIndex = currentIndex >= 0 ? (currentIndex + 1) % hits.length : 0
        const next = hits[nextIndex]
        this.selectItems([next])
        this.callbacks.onOverlapCycle?.({ hit: next, index: nextIndex, total: hits.length })
      } else {
        this.selectItems([])
      }
      return null
    }
    if (selection && (handles.length || strokeArea)) {
      const { kind, id } = selection
      const startMm = screenToWorldMm(point, this.viewport)
      let handle = hitTestHandle2D(handles, point) ?? undefined
      // At low zoom the two grips can overlap the center. Keep a body grab target between them.
      if (handle?.kind === 'scale' || handle?.kind === 'opening-edge') {
        const oppositeIndex = handle.kind === 'scale' ? (handle.index + 2) % 4 : 1 - handle.index
        const opposite = handles.find(h => h.kind === handle?.kind && h.index === oppositeIndex)
        if (opposite) {
          const center = { x: (opposite.screenPx.x + handle.screenPx.x) / 2, y: (opposite.screenPx.y + handle.screenPx.y) / 2 }
          if (distance(center, point) < distance(handle.screenPx, point)) handle = undefined
        }
      }
      const canReshape = kind === 'wall' ? this.callbacks.onUpdateWallGeometry : kind === 'opening' ? this.callbacks.onUpdateOpeningGeometry
        : kind === 'prop' ? this.callbacks.onTransformProp : this.vertexCallback(kind)
      if (handle && canReshape) {
        if (handle.kind === 'vertex') this.focusedVertex = { selection, index: handle.index }
        return { kind: 'geometry', pointerId, startMm, startPx: point, selection, handle }
      }
      const canMove = kind === 'opening' ? this.callbacks.onUpdateOpeningGeometry : this.translationCallback(kind)
      if (!shiftKey && canMove && hit) {
        if (hit.kind === kind && hit.id === id) {
          return { kind: 'geometry', pointerId, startMm, startPx: point, selection, clickHit: hit }
        }
      }
    }
    const selected = this.selectedItems.filter(isMovable)
    const member = hit && selected.some(item => item.kind === hit.kind && item.id === hit.id)
    const anchor = hit && this.movables.get(hit.id)
    if (!isMovable(hit) || !member || shiftKey || !anchor || anchor.locked || view?.audience !== 'gm'
      || selected.length !== this.selectedItems.length
      || selected.some(item => this.callbacks.isSelectionLocked?.(item))
      || blocksPlanPoint(this.planSlice, anchor.positionMm)) {
      const click = shiftKey && (view?.audience === 'gm' || isMovable(hit))
        ? togglePlanSelection(this.selectedItems, hit)
        : hit ? [hit] : shiftKey ? [...this.selectedItems] : []
      const lockedWarning = !shiftKey && view?.audience === 'gm' && !!hit && this.isHitLocked(view, hit)
      return { kind: 'pan', pointerId, startPx: point, centerMm: { ...this.viewport.centerMm }, click, lockedWarning }
    }
    const clickSelection = selected.length > 1 ? [hit] : undefined
    this.callbacks.onSelect?.(hit)
    const anchorMm = anchor.positionMm
    const items = this.selectedItems.filter(isMovable).filter(item => {
      const movable = this.movables.get(item.id)
      return movable?.kind === item.kind && !movable.locked && !blocksPlanPoint(this.planSlice, movable.positionMm)
    })
    const origins = new Map(items.map(item => [item.id, this.movables.get(item.id)!.positionMm]))
    return { kind: 'move', pointerId, startPx: point, startMm: unproject(point, this.viewport), anchorMm, anchorId: hit.id,
      items, origins, deltaMm: { x: 0, y: 0 }, moved: false, clickSelection }
  }

  private finishMove(gesture: Extract<Gesture, { kind: 'move' }>, point: ScreenPoint): void {
    if (this.view?.audience !== 'gm' || this.planSlice?.readOnly) return
    this.movePreview(gesture, point)
    if (!gesture.moved) {
      if (gesture.clickSelection) this.selectItems(gesture.clickSelection)
      return
    }
    const { deltaMm, items } = gesture
    if (!items.length || (!deltaMm.x && !deltaMm.y)) return
    if (this.planSlice?.hasUpperSolids && [...gesture.origins.values()].some(origin =>
      blocksPlanLine(this.planSlice, [origin, translated(origin, deltaMm)]))) {
      this.callbacks.onDrawingError?.('移动位置被上方楼层遮挡')
      return
    }
    const error = this.callbacks.onCheckMove?.(items, deltaMm)
    if (error) return this.callbacks.onDrawingError?.(error)
    const decalIds = items.filter(item => item.kind === 'decal').map(item => item.id)
    const batchItems = items.filter((item): item is BatchEntityRef => item.kind !== 'decal')
    if (decalIds.length) this.callbacks.onMoveDecals?.(decalIds, deltaMm)
    if (batchItems.length === 1 && batchItems[0].kind === 'prop' && !decalIds.length && this.callbacks.onMoveProp) {
      this.callbacks.onMoveProp(batchItems[0].id, { x: gesture.anchorMm.x + deltaMm.x, y: gesture.anchorMm.y + deltaMm.y })
    } else if (batchItems.length) this.callbacks.onBatchMove?.(batchItems, deltaMm)
  }

  private beginSculpt(view: WorldViewV2, pointerId: number, point: ScreenPoint): TerrainSculptGesture | null {
    const centerMm = screenToWorldMm(point, this.viewport)
    const bounds = view.floor.boundsMm
    if (centerMm.x < bounds.x || centerMm.x > bounds.x + bounds.width
      || centerMm.y < bounds.y || centerMm.y > bounds.y + bounds.height) {
      this.callbacks.onDrawingError?.('请从地图范围内的地面起笔雕塑地形。')
      return null
    }
    const config = this.terrainSculptConfig
    try {
      return { kind: 'sculpt', pointerId, config, stroke: beginTerrainStroke(view.floor, centerMm, config) }
    } catch (error) {
      this.callbacks.onDrawingError?.(error instanceof Error ? error.message : '无法创建高度场。')
      return null
    }
  }

  private beginNaturalStroke(view: WorldViewV2, pointerId: number, point: ScreenPoint): NaturalBrushGesture | null {
    const brush = this.toolConfig.environmentBrush ?? this.toolConfig.naturalBrush
    const nature = view.floor.nature
    const center = screenToWorldMm(point, this.viewport)
    const bounds = view.boundsMm
    if (!brush || (!('channel' in brush) && (!nature || nature.enabled === false))) return null
    if (center.x < bounds.x || center.x > bounds.x + bounds.width
      || center.y < bounds.y || center.y > bounds.y + bounds.height) {
      this.callbacks.onDrawingError?.('请从地图范围内的地面起笔绘制。')
      return null
    }
    return { kind: 'nature', pointerId, floorId: view.floor.id, stroke: { ...brush, pointsMm: [center] },
      pointSpacingMm: Math.max(20, 1800 / this.viewport.zoomPxPerM) }
  }

  private advanceNaturalStroke(gesture: NaturalBrushGesture, point: ScreenPoint, final = false): void {
    const center = screenToWorldMm(point, this.viewport)
    const points = gesture.stroke.pointsMm
    const last = points.at(-1)!
    if (samePoint(center, last) || (!final && distance(last, center) < gesture.pointSpacingMm)) return
    if (points.length === MAX_NATURAL_STROKE_POINTS) {
      // Preserve both ends and bound the wire size even on a long stylus drag.
      gesture.stroke.pointsMm = points.filter((_, i) => i % 2 === 0 || i === points.length - 1)
      gesture.pointSpacingMm *= 2
    }
    gesture.stroke.pointsMm.push(center)
  }

  private panPreview(gesture: Extract<Gesture, { kind: 'pan' }>, point: ScreenPoint): void {
    if (!gesture.moved && distance(gesture.startPx, point) <= TAP_PX) return
    gesture.moved = true
    if (gesture.context && this.options.controlPreset !== 'classic') return
    if (gesture.lockedWarning) {
      gesture.lockedWarning = false
      this.callbacks.onDrawingError?.('所选对象所在图层或类别已锁定，无法移动或改形。')
    }
    const delta = 1000 / this.viewport.zoomPxPerM
    this.fitOnResize = false
    this.viewport.centerMm = {
      x: gesture.centerMm.x - (point.x - gesture.startPx.x) * delta,
      y: gesture.centerMm.y - (point.y - gesture.startPx.y) * delta,
    }
  }

  private endGesture(committing = false): void {
    const gesture = this.gesture
    this.gesture = null
    this.editPointerMm = undefined
    if (gesture?.kind === 'district' && !committing && this.view?.audience === 'gm') this.callbacks.onDistrictPointer?.('cancel', gesture.pointMm)
    if (gesture?.kind === 'sculpt') this.callbacks.onTerrainPreview?.()
    if (!committing && gesture?.kind === 'nature' && 'channel' in gesture.stroke) this.callbacks.onPreviewEnvironmentStroke?.()
    // Touch capture belongs to the contact, including the transition from a draft to a pinch.
    if (gesture && !this.touches.has(gesture.pointerId) && this.canvas.hasPointerCapture(gesture.pointerId)) {
      this.canvas.releasePointerCapture(gesture.pointerId)
    }
  }

  cancelDraft(render = true): boolean {
    const active = !!(this.gesture || this.draftClick || this.draftPoints.length || this.draftRedoPoints.length)
    this.endGesture()
    this.focusedVertex = undefined
    if (this.pinch) this.pinch = 'await-release'
    this.clearPointDraft()
    if (render) this.invalidate()
    return active
  }

  private clearTouches(): void {
    this.pinch = null
    for (const id of this.touches.keys()) {
      if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id)
    }
    this.touches.clear()
  }

  private finishTouch(event: PointerEvent): boolean {
    if (!this.touches.delete(event.pointerId)) return false
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId)
    if (!this.pinch) return false
    if (!this.touches.size) this.pinch = null
    else if (this.pinch !== 'await-release' && this.pinch.ids.includes(event.pointerId)) this.pinch = 'await-release'
    return true
  }

  private onPointerDown = (event: PointerEvent): void => {
    this.interruptTransition()
    if (!this.view) return
    if (event.pointerType === 'touch') {
      if (this.gesture && !this.touches.size) return
      const point = this.screenPoint(event)
      this.touches.set(event.pointerId, point)
      this.canvas.setPointerCapture(event.pointerId)
      if (this.touches.size >= 2) {
        event.preventDefault()
        if (!this.pinch) {
          this.endGesture()
          this.draftClick = undefined
          const [first, second] = this.touches.entries()
          this.pinch = { ids: [first[0], second[0]], frame: pinchFrame(first[1], second[1]), viewport: this.getViewport() }
          this.cursor = null
          this.refreshHover()
          this.invalidate()
        }
        return
      }
    } else if (this.touches.size) return
    if (this.gesture) return
    const readOnly = !!this.planSlice?.readOnly
    const pan = event.button === 1 || event.button === 2 || event.button === 0 && (this.space || readOnly)
    if (!pan && event.button !== 0) return
    event.preventDefault()
    this.canvas.focus({ preventScroll: true })
    const point = this.screenPoint(event)
    this.cursor = point
    this.draftClick = undefined
    if (!pan) this.drawingError = undefined
    this.shift = event.shiftKey
    this.alt = event.altKey
    const pointerId = event.pointerId
    this.suppressContext = false
    if (this.eyedropperActive) {
      if (event.button === 2) {
        this.suppressContext = true
        this.setEyedropperActive(false)
        this.callbacks.onEyedropperCancel?.()
        return
      }
      if (event.button === 0 && !this.space) {
        const worldMm = screenToWorldMm(point, this.viewport)
        this.lastPointerWorldMm = worldMm
        this.callbacks.onEyedropperPick?.({ worldMm, hit: this.pick(point) })
        return
      }
    }
    this.editPointerMm = pan ? undefined : screenToWorldMm(point, this.viewport)
    if (this.editPointerMm && blocksPlanPoint(this.planSlice, this.editPointerMm)) {
      this.editPointerMm = undefined
      this.refreshHover()
      this.invalidate()
      return
    }
    if (!pan && this.districtEdit && this.view.audience === 'gm') {
      const pointMm = screenToWorldMm(point, this.viewport)
      this.gesture = { kind: 'district', pointerId, pointMm }
      this.callbacks.onDistrictPointer?.('start', pointMm)
    } else if (pan || this.tool === 'prop') this.gesture = {
      kind: 'pan', pointerId, startPx: point, centerMm: { ...this.viewport.centerMm },
      context: event.button === 2 && !readOnly, place: !pan && this.view.audience === 'gm',
    }
    else if (this.sightlineEditPropId !== null && this.view.audience === 'gm') {
      const prop = this.editableSightlineProp()
      if (prop) this.gesture = {
        kind: 'sightline', pointerId, startMm: screenToWorldMm(point, this.viewport), propId: prop.id,
        transform: { positionMm: { ...prop.positionMm }, rotationDeg: prop.rotationDeg, scale: prop.scale, mirrored: prop.mirrored },
      }
    } else if (this.tool === 'select' && this.fluidEditor?.mode && this.view.audience === 'gm') {
      const area = this.fluidArea()
      if (area && !isLayerLocked(this.view, area.layerId)) {
        const mode = this.fluidEditor.mode
        const profile = mode === 'bank' ? canvasFluidField(this.view).profile(area) : undefined
        this.gesture = beginFluidCanvasGesture(area, resolveFluidSettings(area), this.fluidEditor, screenToWorldMm(point, this.viewport),
          pointerId, this.viewport.zoomPxPerM, profile, message => this.callbacks.onDrawingError?.(message))
      }
    } else if (this.tool === 'select') this.gesture = this.beginSelection(point, event)
    else if (this.view.audience === 'gm') {
      if (this.tool === 'terrain-sculpt') this.gesture = this.beginSculpt(this.view, pointerId, point)
      else if (this.tool === 'nature-brush') this.gesture = this.beginNaturalStroke(this.view, pointerId, point)
      else if (this.tool === 'prop-scatter' || this.tool === 'prop-line' || (this.toolConfig.shapeMode === 'freehand' && (isPathTool(this.tool) || isRectTool(this.tool)))
        || this.isRoomCarveBrush
        || (isTerrainPaintTool(this.tool) && this.toolConfig.shapeMode === 'brush')) {
        const brush = this.isRoomCarveBrush
          ? { widthMm: this.brushWidthMm, river: false }
          : isTerrainPaintTool(this.tool) && this.toolConfig.shapeMode === 'brush'
            ? { widthMm: this.brushWidthMm, river: this.tool === 'water' && !!this.toolConfig.riverStroke } : undefined
        const stroke: StrokeGesture = { kind: 'stroke', pointerId, points: [], seed: ++this.strokeNumber, placements: [], brush }
        this.updateStroke(stroke, point)
        this.gesture = stroke
      } else if (this.tool === 'note' && this.toolConfig.noteConfig?.mode === 'curved-label') {
        const startMm = this.drawingPoint(point).pointMm
        this.gesture = { kind: 'noteCurve', pointerId, startPx: point, points: [startMm] }
      } else this.gesture = {
        kind: 'draw', pointerId, startPx: point, startMm: this.drawingPoint(point).pointMm, straightPath: this.canDragStraightPath,
      }
    }
    if (this.gesture && event.pointerType !== 'touch') this.canvas.setPointerCapture(pointerId)
    this.refreshHover()
    this.invalidate()
  }

  private onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      if (!this.touches.has(event.pointerId)) return
      this.touches.set(event.pointerId, this.screenPoint(event))
    }
    const pinch = this.pinch
    if (pinch) {
      if (pinch !== 'await-release' && pinch.ids.includes(event.pointerId)) {
        const [a, b] = pinch.ids
        const frame = pinchFrame(this.touches.get(a)!, this.touches.get(b)!)
        this.fitOnResize = false
        this.viewport = viewportFromPinch(pinch.viewport, pinch.frame, frame, this.minimumZoom, MAX_ZOOM)
        pinch.frame = frame
        pinch.viewport = this.viewport
        this.requestRender()
      }
      return
    }
    const gesture = this.gesture
    if (gesture && gesture.pointerId !== event.pointerId) return
    const point = this.screenPoint(event)
    const previousHover = this.cursor ? this.hoveredId : this.options.hoveredId ?? null
    this.cursor = point
    this.lastPointerWorldMm = screenToWorldMm(point, this.viewport)
    this.shift = event.shiftKey
    this.alt = event.altKey
    const pointMm = screenToWorldMm(point, this.viewport)
    if (gesture && this.cancelCoveredGesture(gesture, pointMm, event)) return
    if (this.eyedropperActive && !gesture) {
      this.callbacks.onEyedropperHover?.({
        worldMm: { ...pointMm },
        clientX: event.clientX,
        clientY: event.clientY,
        hit: this.pick(point),
      })
      return
    }
    if (this.districtEdit && this.view?.audience === 'gm' && (!gesture || gesture.kind === 'district') && !blocksPlanPoint(this.planSlice, pointMm)) {
      if (gesture) gesture.pointMm = pointMm
      this.callbacks.onDistrictPointer?.('move', pointMm)
    }
    if (gesture?.kind === 'geometry') this.geometryPreview(gesture, point)
    if (gesture?.kind === 'fluid') {
      for (const sample of event.getCoalescedEvents?.() ?? []) advanceFluidCanvasGesture(gesture, screenToWorldMm(this.screenPoint(sample), this.viewport))
      advanceFluidCanvasGesture(gesture, screenToWorldMm(point, this.viewport))
    }
    if (gesture?.kind === 'stroke') {
      if (this.tool !== 'prop-scatter') for (const sample of event.getCoalescedEvents?.() ?? []) {
        this.updateStroke(gesture, this.screenPoint(sample))
      }
      this.updateStroke(gesture, point)
    }
    if (gesture?.kind === 'nature') {
      for (const sample of event.getCoalescedEvents?.() ?? []) this.advanceNaturalStroke(gesture, this.screenPoint(sample))
      this.advanceNaturalStroke(gesture, point)
    }
    if (gesture?.kind === 'pan') this.panPreview(gesture, point)
    if (gesture?.kind === 'move') this.movePreview(gesture, point)
    if (gesture?.kind === 'noteCurve') {
      for (const sample of event.getCoalescedEvents?.() ?? []) {
        const nextMm = screenToWorldMm(this.screenPoint(sample), this.viewport)
        const last = gesture.points.at(-1)
        if (!last || distance(last, nextMm) >= 200) gesture.points.push(nextMm)
      }
      const nextMm = screenToWorldMm(point, this.viewport)
      const last = gesture.points.at(-1)
      if (!last || distance(last, nextMm) >= 200) gesture.points.push(nextMm)
    }
    if (gesture?.kind === 'draw') { /* live preview reads cursor */ }
    if (gesture?.kind === 'marquee') this.marqueePreview(gesture, point)
    if (gesture?.kind === 'sculpt') gesture.stroke.advance(screenToWorldMm(point, this.viewport))
    this.refreshHover()
    if (!gesture && this.tool === 'select' && !this.districtEdit && !this.fluidEditor && !this.guides && !this.options.overlayDrawers?.length) {
      if (previousHover === this.hoveredId) return
      // Crossing a symbol during opening must not throw away the partial
      // drawing. Gestures and document changes still interrupt immediately.
      if (this.opening) {
        this.repaintAfterOpening = true
        return
      }
    }
    if (gesture?.kind === 'pan') this.requestRender()
    else this.invalidate()
  }

  private onPointerUp = (event: PointerEvent): void => {
    if (this.finishTouch(event)) return
    const gesture = this.gesture
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const point = this.screenPoint(event)
    this.cursor = point.x >= 0 && point.x <= this.viewport.widthPx && point.y >= 0 && point.y <= this.viewport.heightPx ? point : null
    this.shift = event.shiftKey
    this.alt = event.altKey
    if (this.cancelCoveredGesture(gesture, screenToWorldMm(point, this.viewport), event)) return
    this.endGesture(true)
    if (gesture.kind === 'district' && this.districtEdit && this.view?.audience === 'gm') {
      this.callbacks.onDistrictPointer?.('end', screenToWorldMm(point, this.viewport))
    }
    if (gesture.kind === 'geometry') {
      this.geometryPreview(gesture, point)
      if (gesture.clickHit && distance(gesture.startPx, point) < 2) this.selectItems([gesture.clickHit])
      else this.commitGeometry(gesture)
    }
    if (gesture.kind === 'stroke') {
      this.updateStroke(gesture, point, true)
      this.commitStroke(gesture)
    }
    if (gesture.kind === 'fluid' && this.view?.audience === 'gm' && this.fluidArea() === gesture.area && !isLayerLocked(this.view, gesture.area.layerId)) {
      advanceFluidCanvasGesture(gesture, screenToWorldMm(point, this.viewport), true)
      const { patch, invalid } = fluidCanvasDraft(gesture, true)
      if (invalid) this.callbacks.onDrawingError?.(invalid)
      else if (patch?.bankOverrides && patch.bankOverrides.length > MAX_FLUID_BANK_OVERRIDES) this.callbacks.onDrawingError?.('水域局部覆盖已满，可先恢复全部岸线')
      else if (patch) this.callbacks.onEditFluid?.(gesture.area.id, patch)
    }
    if (gesture.kind === 'pan') {
      this.panPreview(gesture, point)
      if (gesture.context) {
        this.suppressContext = true
        if (!gesture.moved) this.openContext(event)
      } else if (!gesture.moved && gesture.click && !blocksPlanPoint(this.planSlice, screenToWorldMm(point, this.viewport))) {
        const hit = gesture.click.at(-1)
        const cliff = (!hit || hit.kind === 'terrainArea') && this.view?.audience === 'gm' && this.callbacks.onSelectEscarpment
          ? this.escarpmentAt(screenToWorldMm(point, this.viewport)) : undefined
        if (cliff) {
          this.selectItems([])
          this.callbacks.onSelectEscarpment?.(cliff)
        } else this.selectItems(gesture.click)
      }
      else if (!gesture.moved && gesture.place && this.tool === 'prop') {
        this.commitDrawing({ kind: 'draw', pointerId: gesture.pointerId, startPx: point,
          startMm: this.drawingPoint(point).pointMm, straightPath: false }, point)
      }
    }
    if (gesture.kind === 'sightline' && this.editableSightlineProp()?.id === gesture.propId) {
      const a = integerPoint(propLocalPoint(gesture.transform, gesture.startMm))
      const b = integerPoint(propLocalPoint(gesture.transform, screenToWorldMm(point, this.viewport)))
      if (!samePoint(a, b)) this.callbacks.onAddPropSightline?.(gesture.propId, [a, b])
    }
    if (gesture.kind === 'noteCurve') {
      const endMm = screenToWorldMm(point, this.viewport)
      if (distance(gesture.startPx, point) > 12) {
        const last = gesture.points.at(-1)
        const raw = !last || distance(last, endMm) >= 50 ? [...gesture.points, endMm] : gesture.points
        const smoothed = simplifyAndSmoothPolylineMm(raw)
        const curvePointsMm = smoothed.length >= 2 ? smoothed : raw
        if (curvePointsMm.length >= 2) {
          const mid = curvePointsMm[Math.floor(curvePointsMm.length / 2)]
          this.create({ tool: 'note-curve', positionMm: integerPoint(mid), curvePointsMm })
        }
      } else {
        this.create({ tool: 'note', positionMm: this.drawingPoint(point).pointMm })
      }
    }
    if (gesture.kind === 'draw') this.commitDrawing(gesture, point)
    if (gesture.kind === 'move') this.finishMove(gesture, point)
    if (gesture.kind === 'sculpt') {
      const end = screenToWorldMm(point, this.viewport)
      if (this.coveredStroke([gesture.stroke.startMm, end], gesture.config.radiusMm * 2)) return this.invalidate()
      const result = gesture.stroke.advance(end, true)
      if (result !== gesture.stroke.base) {
        const mark = gesture.stroke.landform
        if (mark) this.callbacks.onCommitHeightfield?.(result, mark)
        else this.callbacks.onCommitHeightfield?.(result)
      }
      else if (gesture.config.mode === 'slope' || gesture.config.mode === 'cliff') {
        this.callbacks.onDrawingError?.('斜坡与悬崖笔刷需要按住拖出起止方向。')
      }
    }
    if (gesture.kind === 'nature') {
      this.advanceNaturalStroke(gesture, point, true)
      if (this.coveredStroke(gesture.stroke.pointsMm, gesture.stroke.radiusMm * 2)) return this.invalidate()
      if ('channel' in gesture.stroke) {
        if (!this.callbacks.onCommitEnvironmentStroke?.(gesture.floorId, gesture.stroke)) this.callbacks.onPreviewEnvironmentStroke?.()
      } else this.callbacks.onCommitNaturalStroke?.(gesture.floorId, gesture.stroke)
    }
    if (gesture.kind === 'marquee' && this.view) {
      this.marqueePreview(gesture, point)
      if (gesture.bounds) {
        const hits = hitTestRectWorldView2D(this.view, gesture.bounds, this.planSlice)
        const previous = this.selectedItems.filter(item => {
          if (!supportsPlanGroup(item)) return false
          const movable = this.movables.get(item.id)
          return !movable || !blocksPlanPoint(this.planSlice, movable.positionMm)
        })
        this.selectItems(gesture.additive || event.shiftKey ? [...previous, ...hits] : hits)
      } else if (!gesture.additive && !event.shiftKey) this.selectItems(gesture.hit ? [gesture.hit] : [])
    }
    this.refreshHover()
    this.invalidate()
  }

  private onPointerCancel = (event: PointerEvent): void => {
    if (this.finishTouch(event)) return
    if (this.gesture?.pointerId !== event.pointerId) return
    this.endGesture()
    this.refreshHover()
    this.invalidate()
  }

  private onPointerLeave = (): void => {
    if (this.tool === 'terrain-sculpt') this.callbacks.onTerrainReading?.()
    if (this.eyedropperActive) this.callbacks.onEyedropperHover?.(null)
    if (this.gesture) return
    this.cursor = null
    this.refreshHover()
    this.invalidate()
  }

  private onClick = (event: MouseEvent): void => {
    const guide = this.draftClick
    this.draftClick = undefined
    if (!guide || !this.drawsClicks || this.view?.audience !== 'gm') return
    const last = this.draftPoints.at(-1)
    if (blocksPlanLine(this.planSlice, last ? [last, guide.pointMm] : [guide.pointMm])) return
    const sameAsLast = !!last && samePoint(last, guide.pointMm)
    if (guide.kind === 'close') {
      if (guide.invalid) this.callbacks.onDrawingError?.(this.diagnoseDraftFinishFailure())
      else this.finishDraft()
    } else if (guide.invalid) {
      this.callbacks.onDrawingError?.('与上一点位置重合，请移动光标到新位置或按住 Alt 关闭吸附。')
    } else if (event.detail === 2 && sameAsLast) {
      this.finishDraft()
    } else if (sameAsLast) {
      this.callbacks.onDrawingError?.('与上一点位置重合，请移动光标到新位置或按住 Alt 关闭吸附。')
    } else {
      this.draftPoints.push(guide.pointMm)
      this.draftRedoPoints = []
      this.reportPointDraft()
    }
    this.invalidate()
  }

  private onWheel = (event: WheelEvent): void => {
    this.interruptTransition()
    if (!this.view || this.gesture || this.pinch) return
    event.preventDefault()
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.viewport.heightPx : 1
    this.cursor = this.screenPoint(event)
    this.alt = event.altKey
    const delta = Math.max(-1500, Math.min(1500, event.deltaY * units))
    // Coalesce successive wheel events. Only the settled zoom needs the
    // finest natural tiles and a new set of animated layer buffers.
    if (this.motion && this.host?.setTimeout) {
      if (this.wheelEnd !== undefined) this.host.clearTimeout(this.wheelEnd)
      this.wheelEnd = this.host.setTimeout(() => {
        this.wheelEnd = undefined
        this.invalidate()
      }, 135)
    }
    this.applyZoom(Math.exp(-0.0018 * delta), this.cursor)
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || (event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable], [role="dialog"], dialog')) return
    // The toolbar can still have focus after a click. Track Space for a subsequent
    // canvas drag without swallowing native keyboard activation of the focused control.
    if (event.code === 'Space') this.space = true
    if (this.canvas.ownerDocument.activeElement !== this.canvas) {
      const target = event.target as Element | null
      if (!this.cursor || target?.closest?.('input, textarea, select, button, [contenteditable]')) return
    }
    if (this.planSlice?.readOnly) {
      if (event.code === 'Space') event.preventDefault()
      return
    }
    if (event.key === 'Shift') {
      this.shift = true
      this.refreshConstraintPreview()
    } else if (event.key === 'Alt') {
      event.preventDefault()
      this.alt = true
      this.refreshConstraintPreview()
    } else if (event.code === 'Space') {
      event.preventDefault()
    } else if (event.key === 'Escape') {
      // Exit eyedropper first, otherwise consume an active drawing or drag.
      if (this.eyedropperActive) {
        event.preventDefault()
        this.setEyedropperActive(false)
        this.callbacks.onEyedropperCancel?.()
      } else if (this.cancelDraft()) event.preventDefault()
    } else if (event.key === 'Backspace' && this.drawsClicks && this.draftPoints.length) {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.undoDraftPoint()
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && this.focusedVertex && !this.gesture) {
      const { selection, index } = this.focusedVertex
      if (this.selectedItems.length === 1 && this.selectedItems[0].id === selection.id && this.selectedItems[0].kind === selection.kind
        && this.selectionHandles().some(h => h.kind === 'vertex' && h.index === index)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        this.removeVertex(selection, index)
        this.invalidate()
      }
    } else if (event.key === 'Enter' && this.drawsClicks) {
      event.preventDefault()
      this.finishDraft()
    } else if (!this.toolConfig.externalStampRotation && event.key.toLowerCase() === 'r' && this.tool === 'prop' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      this.rotationDeg = (this.rotationDeg + 45) % 360
      this.invalidate()
    }
  }

  private refreshConstraintPreview(): void {
    if (this.cursor && this.gesture?.kind === 'geometry') this.geometryPreview(this.gesture, this.cursor)
    if (this.cursor && this.gesture?.kind === 'move') this.movePreview(this.gesture, this.cursor)
    this.invalidate()
  }

  private onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === 'Shift') {
      this.shift = false
      this.refreshConstraintPreview()
    }
    if (event.key === 'Alt') {
      this.alt = false
      this.refreshConstraintPreview()
    }
    if (event.code === 'Space') this.space = false
  }

  private onBlur = (): void => {
    this.shift = false
    this.alt = false
    this.space = false
    this.traceOverlay = false
    this.cursor = null
    this.draftClick = undefined
    this.endGesture()
    this.clearTouches()
    this.refreshHover()
    this.invalidate()
  }

  private onContextMenu = (event: MouseEvent): void => {
    event.preventDefault()
    if (this.eyedropperActive) {
      this.setEyedropperActive(false)
      this.callbacks.onEyedropperCancel?.()
      return
    }
    if (this.gesture?.kind === 'pan' || this.suppressContext) {
      this.suppressContext = false
      return
    }
    this.openContext(event)
  }

  private openContext(event: MouseEvent): void {
    if (!this.view || this.pinch || this.fluidEditor?.mode || this.districtEdit) return
    const point = this.screenPoint(event)
    if (blocksPlanPoint(this.planSlice, screenToWorldMm(point, this.viewport))) return
    if (this.drawsClicks && this.draftPoints.length) {
      this.undoDraftPoint()
      return
    }
    const handle = hitTestHandle2D(this.selectionHandles(), point)
    if (handle?.kind === 'vertex' && this.vertexCallback(this.selectedItems[0].kind)) {
      this.removeVertex(this.selectedItems[0], handle.index)
      this.invalidate()
      return
    }
    const hits = this.pickStack(point)
    this.callbacks.onContextMenu?.({ clientX: event.clientX, clientY: event.clientY,
      worldMm: screenToWorldMm(point, this.viewport), hit: hits[0] ?? null, hits })
  }

  private cancelCoveredGesture(gesture: Gesture, point: PointMm, event: PointerEvent) {
    if (gesture.kind === 'pan' || gesture.kind === 'marquee' || !this.planSlice?.hasUpperSolids) return false
    const points = (event.getCoalescedEvents?.() ?? []).map(sample => screenToWorldMm(this.screenPoint(sample), this.viewport))
    if (this.editPointerMm) points.unshift(this.editPointerMm)
    points.push(point)
    this.editPointerMm = point
    if (!blocksPlanLine(this.planSlice, points)) return false
    this.endGesture()
    this.refreshHover()
    this.invalidate()
    return true
  }
}
