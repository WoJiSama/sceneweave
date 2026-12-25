import {
  buildingFacePoint, buildingRoofPieceFootprint, isRoofAttachment, layoutBuildingDetails, pointInResolvedMask,
  resolveBuildingProfile,
  type BuildingAttachmentKind, type BuildingDetailLayout, type BuildingDetailPlacement, type BuildingFaceLayout,
  type BuildingV2, type OpeningV2, type PointMm, type RelationStyle3D, type RoomV2, type WallV2, type WorldViewV2,
} from '@sceneweave/core'
import { Group, Object3D, Vector3, type MeshStandardMaterial } from 'three'
import {
  BuildingPieces, addArchedWindow, addAwning, addBalcony, addBayWindow, addChimney, addDormer, addFlowerbox, addIvy, addLantern,
  addShutters, addTimberBay, addWindow, buildDetailFinishes, type BuildingDetailMaterials,
} from './building-detail-meshes.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { RegisterBuildingDetail } from './building-lod.js'
import type { RegisterExteriorLight } from './architecture.js'
import { upperWindowRow } from './storey-windows.js'
import {
  addRelationAwning, addRelationBalcony, addRelationChimney, addRelationDormer, addRelationLantern, relationBuildingStyle,
} from './relation-building-details.js'

export interface RoofSurfaceSample {
  y: number
  normal: Vector3
}

/** Queries the room's remaining exterior roof in scene metres. */
export type SampleBuildingRoof = (x: number, z: number) => RoofSurfaceSample | undefined

export interface BuildingDetailContext {
  group: Group
  facadeGroup?: Group
  view: WorldViewV2
  room: RoomV2
  building: BuildingV2
  baseY: number
  eaveY: number
  groundTopY?: number
  /** Distance outward from the room boundary, in scene metres. */
  facadeDepth?: (face: BuildingFaceLayout, alongMm: number, y: number) => number | undefined
  sampleRoof: SampleBuildingRoof
  materials?: BuildingDetailMaterials | ((face?: BuildingFaceLayout) => BuildingDetailMaterials)
  tracker: ResourceTracker
  registerDetail?: RegisterBuildingDetail
  registerLight?: RegisterExteriorLight
  relationStyle?: RelationStyle3D
  themedRoofChimney?: boolean
}

export function addChimneyVent(parent: Object3D, x: number, y: number, z: number, buildingId: string, roomId?: string) {
  const source = new Object3D()
  source.name = 'chimney-vent'
  source.position.set(x, y, z)
  source.visible = false
  source.userData = { airSource: 'chimney', buildingId, roomId, exportExclude: true, viewportOnly: true }
  parent.add(source)
}

interface BuildingFacePick {
  kind: 'buildingFace'
  id: string
  roomId: string
  buildingId: string
  edgeIndex: number
}

interface BuildingAttachmentPick extends Omit<BuildingFacePick, 'kind'> {
  kind: 'buildingAttachment'
  attachmentKind: BuildingAttachmentKind
  positionMm: PointMm
  grabPositionMm: PointMm
  elevationMm: number
}

const layouts = new WeakMap<WorldViewV2, WeakMap<RoomV2, { building: BuildingV2; layout: BuildingDetailLayout }>>()
const wallsByView = new WeakMap<WorldViewV2, Map<string, WallV2>>()

function layoutFor(view: WorldViewV2, room: RoomV2, building: BuildingV2) {
  let rooms = layouts.get(view)
  if (!rooms) layouts.set(view, rooms = new WeakMap())
  const cached = rooms.get(room)
  if (cached?.building === building) return cached.layout
  const layout = layoutBuildingDetails(view, room, building)
  rooms.set(room, { building, layout })
  return layout
}

function wallsFor(view: WorldViewV2) {
  let walls = wallsByView.get(view)
  if (!walls) wallsByView.set(view, walls = new Map(view.walls.map(wall => [wall.id, wall])))
  return walls
}

function facePick(room: RoomV2, building: BuildingV2, edgeIndex: number): BuildingFacePick {
  return { kind: 'buildingFace', id: room.id, roomId: room.id, buildingId: building.id, edgeIndex }
}

export function facadeFaceFinish(view: WorldViewV2, wall: WallV2, building: BuildingV2, room: RoomV2) {
  if (wall.roomIds.length !== 1 || wall.roomIds[0] !== room.id) return
  const face = layoutFor(view, room, building).faces.find(face => face.spans.some(span => span.wallId === wall.id))
  if (!face) return
  return {
    edgeIndex: face.edgeIndex, wallStyle: face.override?.wallStyle, tint: face.override?.tint,
    pickTarget: facePick(room, building, face.edgeIndex),
  }
}

export function usesBuildingFacadeStyle(building: BuildingV2, room: RoomV2, edgeIndex: number): boolean {
  const face = resolveBuildingProfile(building, room).faceOverrides?.[edgeIndex]
  return building.profile?.facadeStyle !== undefined || building.profile?.windowSpacingMm !== undefined
    || face?.facadeStyle !== undefined || face?.windowSpacingMm !== undefined
}

export function usesBuildingRoofChimney(building: BuildingV2, room: RoomV2): boolean {
  const preferences = building.profile?.attachments
  const overrides = resolveBuildingProfile(building, room).attachmentOverrides
  return preferences?.chimney !== undefined || preferences?.chimneyStyle !== undefined
    || Boolean(overrides?.some(piece => piece.id === 'auto:chimney')) || room.footprintKind === 'circle'
}

function attachmentPick(context: BuildingDetailContext, piece: BuildingDetailPlacement, y: number,
  grabPositionMm = piece.positionMm): BuildingAttachmentPick {
  return {
    ...facePick(context.room, context.building, piece.edgeIndex), kind: 'buildingAttachment', id: piece.id,
    attachmentKind: piece.kind, positionMm: piece.positionMm, grabPositionMm, elevationMm: Math.round(y * 1000),
  }
}

function pointVisible(view: WorldViewV2, point: PointMm) {
  return view.audience !== 'player' || !view.privacyMasks.some(mask => pointInResolvedMask(mask, point))
}

function faceXAxisSign(face: BuildingFaceLayout): number {
  const dx = face.endMm.x - face.startMm.x, dz = face.endMm.y - face.startMm.y
  return dx * face.normal.y - dz * face.normal.x >= 0 ? 1 : -1
}

function frameForFace(face: BuildingFaceLayout, context: BuildingDetailContext) {
  const group = new Group()
  group.position.set(face.startMm.x / 1000, context.baseY, face.startMm.y / 1000)
  group.rotation.y = Math.atan2(face.normal.x, face.normal.y)
  group.name = 'building-facade'
  Object.assign(group.userData, {
    buildingFacade: true, roomId: context.room.id, buildingId: context.building.id, edgeIndex: face.edgeIndex,
    exteriorOnly: context.room.purpose === 'district-exterior', normal: face.normal, centerMm: buildingFacePoint(face, .5),
    pickTarget: facePick(context.room, context.building, face.edgeIndex),
  })
  return group
}

function sourceMaterials(context: BuildingDetailContext, face: BuildingFaceLayout): BuildingDetailMaterials | undefined {
  return typeof context.materials === 'function' ? context.materials(face) : context.materials
}

function wallSupport(context: BuildingDetailContext, face: BuildingFaceLayout, alongMm: number) {
  const span = face.spans.find(({ fromMm, toMm }) => alongMm >= fromMm && alongMm <= toMm)
  const wall = span && wallsFor(context.view).get(span.wallId)
  const ground = wall ? wall.elevationMm / 1000 : context.baseY
  const wallTop = wall ? (wall.elevationMm + wall.heightMm) / 1000 : context.groundTopY ?? context.eaveY
  return { span, ground, wallTop, depth: (wall?.thicknessMm ?? 280) / 2000 }
}

function faceDepth(context: BuildingDetailContext, face: BuildingFaceLayout, alongMm: number, y: number, fallback: number) {
  return context.facadeDepth?.(face, alongMm, y) ?? fallback
}

function openingAt(face: BuildingFaceLayout, kind: OpeningV2['kind'], alongMm: number, distance: number) {
  let result: BuildingFaceLayout['openings'][number] | undefined
  for (const candidate of face.openings) {
    if (candidate.opening.kind !== kind) continue
    const delta = Math.abs(candidate.alongMm - alongMm)
    if (delta > distance) continue
    result = candidate
    distance = delta
  }
  return result
}

function availableWidth(face: BuildingFaceLayout, along: number, max: number) {
  const span = face.spans.find(({ fromMm, toMm }) => along >= fromMm && along <= toMm)
  return span ? Math.max(0, Math.min(max, (along - span.fromMm) / 500 - .06, (span.toMm - along) / 500 - .06)) : 0
}

function windowClearance(face: BuildingFaceLayout, along: number, max: number, openingId?: string) {
  let width = max
  for (const { opening, alongMm } of face.openings) {
    if (opening.id === openingId) continue
    width = Math.min(width, (Math.abs(alongMm - along) - opening.widthMm / 2) / 500 - .11)
  }
  return availableWidth(face, along, width)
}

function addFaceWindows(context: BuildingDetailContext, layout: BuildingDetailLayout, face: BuildingFaceLayout, group: Group) {
  if (!usesBuildingFacadeStyle(context.building, context.room, face.edgeIndex)) return
  const { style } = face
  const handedness = faceXAxisSign(face)
  const finishes = buildDetailFinishes(context.tracker, sourceMaterials(context, face), face.override?.tint)
  const pieces = new BuildingPieces(context.tracker, context.registerDetail)
  // Ground windows hosted by a real opening retain their own pane, hinges, and interactable pick target.
  for (const { opening, alongMm } of face.openings) {
    if (opening.kind !== 'window' || opening.assetRef) continue
    const support = wallSupport(context, face, alongMm)
    const [w, h] = [opening.widthMm / 1000, opening.heightMm / 1000]
    const y = support.ground + opening.sillMm / 1000
    const z = faceDepth(context, face, alongMm, y, support.depth)
    if (style === 'arched-stone' && opening.style !== 'arched') {
      if (y + h + w / 2 + .14 > support.wallTop || windowClearance(face, alongMm, w + .28, opening.id) < w + .2) continue
      addArchedWindow(pieces, finishes, alongMm / 1000, y - context.baseY, z, w, h + w / 2 + .035, true)
    }
    if (style === 'shuttered' && opening.style !== 'shuttered') {
      addShutters(pieces, finishes, alongMm / 1000, y - context.baseY, z, w, h,
        windowClearance(face, alongMm, w + .75, opening.id))
    }
  }
  // The round tower meshes own the true upper window holes.
  const count = context.room.tower ? 1 : layout.profile.storeys
  const upperStart = context.groundTopY ?? (context.eaveY - (count - 1) * layout.profile.storeyHeightMm / 1000)
  const upperHeight = (context.eaveY - upperStart) / Math.max(1, count - 1)
  for (let level = 0; level < count; level++) {
    const baysMm = level ? face.upperBaysMm : face.baysMm
    // A chosen facade keeps its authored bay centres and window spacing.
    const row = upperWindowRow(context.room.frontage?.facadeSeed ?? context.building.facade?.seed ?? 0,
      face.edgeIndex, level ? (context.room.storeySection?.storeyNumber ?? 1) + level : 1)
    for (const [index, along] of baysMm.entries()) {
      if (!pointVisible(context.view, buildingFacePoint(face, along / face.lengthMm, -200))) continue
      const support = wallSupport(context, face, along)
      const low = level ? upperStart + (level - 1) * upperHeight : support.ground
      const storeyHeight = level ? upperHeight : support.wallTop - low
      if (storeyHeight < 1.25) continue
      const left = along - (baysMm[index - 1] ?? -Infinity)
      const right = (baysMm[index + 1] ?? Infinity) - along
      const spacing = Math.min(left / 1000, right / 1000, 1.8)
      const space = level ? availableWidth(face, along, spacing) : windowClearance(face, along, spacing)
      const fit = Math.min(style === 'shopfront' ? 1.25 : .93, space * (style === 'shuttered' ? .62 : .77))
      if (fit < .38) continue
      const width = Math.max(.38, fit * Math.min(1, row.width))
      const x = along / 1000
      const bottom = low + storeyHeight * (style === 'shopfront' && !level ? .22 : .32)
      const y = bottom - context.baseY
      const z = faceDepth(context, face, along, bottom, level ? 0 : support.depth)
      const height = Math.min(1.28, storeyHeight * .44) * row.height
      let emitter: readonly [number, number, number]
      if (style === 'arched-stone') emitter = addArchedWindow(pieces, finishes, x, y, z, width, height)
      else if (style === 'bay-balcony') emitter = addBayWindow(pieces, finishes, x, y, z, width, height)
      else {
        emitter = addWindow(pieces, finishes, x, y, z, width, height, style === 'shopfront' && !level)
        if (style === 'shuttered') addShutters(pieces, finishes, x, y, z, width, height, space)
      }
      context.registerLight?.(`facade:${face.edgeIndex}:${level}:${Math.round(along)}`,
        group.localToWorld(new Vector3(emitter[0] * handedness, emitter[1], emitter[2])), 'window', width)
    }
    if (style !== 'half-timber') continue
    for (const span of face.spans) {
      const along = (span.fromMm + span.toMm) / 2
      const support = wallSupport(context, face, along)
      const low = level ? upperStart + (level - 1) * upperHeight : support.ground
      const storeyHeight = level ? upperHeight : support.wallTop - low
      if (storeyHeight < 1.25) continue
      const z = faceDepth(context, face, along, low + storeyHeight * .5, level ? 0 : support.depth)
      const gaps = baysMm.map(x => [x / 1000 - .52, x / 1000 + .52] as const)
      if (!level) gaps.push(...face.openings.map(({ opening, alongMm }) =>
        [(alongMm - opening.widthMm / 2 - 90) / 1000, (alongMm + opening.widthMm / 2 + 90) / 1000] as const))
      addTimberBay(pieces, finishes, span.fromMm / 1000, span.toMm / 1000, low - context.baseY, storeyHeight, z, gaps)
    }
  }
  pieces.mount(group, handedness < 0)
}

function addFacadeAttachment(context: BuildingDetailContext, layout: BuildingDetailLayout,
  face: BuildingFaceLayout, placement: BuildingDetailPlacement, parent: Group) {
  const along = placement.alongRatio * face.lengthMm
  const support = wallSupport(context, face, along)
  const { ground, wallTop } = support
  const height = Math.max(0, wallTop - ground)
  if (height < .25) return
  const some = openingAt(face, placement.kind === 'door-lantern' || placement.kind === 'awning' ? 'door' : 'window',
    along, placement.kind === 'flowerbox' ? 440 : 1300)
  const host = some && wallSupport(context, face, some.alongMm)
  const sill = some && host ? host.ground + some.opening.sillMm / 1000 : undefined
  const head = some && sill !== undefined ? sill + some.opening.heightMm / 1000 : undefined
  const offset = placement.offsetMm / 1000
  const spanWidth = availableWidth(face, along, 3.2)
  if (spanWidth < .22) return
  let y: number, grabY: number, projection: number, width: number | undefined
  switch (placement.kind) {
    case 'flowerbox':
      y = (sill ?? ground + height * .32) - .16
      grabY = y + .17
      projection = .24
      width = Math.min(spanWidth, .98, (some?.opening.widthMm ?? 760) / 1000)
      break
    case 'ivy':
      y = ground + .04
      grabY = y + Math.min(1.2, height * .44)
      projection = .13
      break
    case 'awning':
      y = Math.max(ground + height * .69, (head ?? ground + height * .67) + .21)
      grabY = y - .16
      projection = .59
      width = spanWidth
      break
    case 'balcony':
      y = layout.profile.storeys > 1 ? (context.groundTopY ?? wallTop) + .19 : ground + height * .30
      grabY = y + .54
      projection = .64
      width = Math.min(spanWidth, 2.15)
      break
    case 'door-lantern':
      y = (head ?? ground + height * .73) - .26
      grabY = y
      projection = .22
      break
    default:
      return
  }
  const handedness = faceXAxisSign(face)
  const x = along * handedness / 1000
  const z = faceDepth(context, face, along, y + offset, support.depth)
  const grabPoint = buildingFacePoint(face, placement.alongRatio, -1000 * (z + projection))
  if (!pointVisible(context.view, grabPoint)) return
  const group = new Group()
  group.name = 'building-attachment-' + placement.kind
  group.position.set(x, y + offset - context.baseY, z)
  group.userData.pickTarget = attachmentPick(context, placement, grabY + offset, grabPoint)
  const finishes = buildDetailFinishes(context.tracker, sourceMaterials(context, face), face.override?.tint)
  const theme = context.relationStyle
  const variant = relationBuildingStyle(theme)
  const themed = !placement.style && variant && theme
  const material = (role: MeshStandardMaterial) => finishes.tint(role, placement.color)
  const pieces = new BuildingPieces(context.tracker, context.registerDetail)
  let emitter: readonly [number, number, number] | undefined
  if (placement.kind === 'flowerbox') addFlowerbox(pieces, finishes, width!, placement.style, placement.color)
  else if (placement.kind === 'ivy') {
    const lush = (placement.style ?? face.override?.ivy ?? layout.profile.attachments?.ivy) === 'lush'
    const clearAboveRoot = face.openings.flatMap(({ opening, alongMm }) => {
      if (Math.abs(alongMm - along) >= 900 + opening.widthMm / 2) return []
      const delta = wallSupport(context, face, alongMm).ground - y - offset
      return [{ x: (alongMm - along) / 1000, width: opening.widthMm / 1000,
        low: opening.sillMm / 1000 + delta, high: (opening.heightMm + opening.sillMm) / 1000 + delta }]
    })
    if (usesBuildingFacadeStyle(context.building, context.room, face.edgeIndex)) {
      for (const bay of face.baysMm) {
        if (Math.abs(bay - along) > 1450) continue
        const delta = wallSupport(context, face, bay).ground - y - offset
        const low = delta + height * (face.style === 'shopfront' ? .22 : .32)
        clearAboveRoot.push({ x: (bay - along) / 1000, width: face.style === 'shopfront' ? 1.25 : 1.02,
          low, high: low + Math.min(1.28, height * .44) })
      }
    }
    addIvy(pieces, finishes, Math.min(height - .08, lush ? 3.15 : 2.35), Math.min(spanWidth, lush ? 1.4 : .97),
      lush, placement.alongRatio > .5 ? -1 : 1, placement.color ?? (variant ? theme?.foliage : undefined), clearAboveRoot)
  } else if (placement.kind === 'awning') {
    if (themed && variant !== 'weathered') addRelationAwning(pieces, finishes, themed, width!, placement.color)
    else addAwning(pieces, finishes, width!, material(finishes.fabric), placement.style)
  } else if (placement.kind === 'balcony') {
    if (themed && variant !== 'weathered') addRelationBalcony(pieces, finishes, themed, width!, context.tracker, placement.color)
    else addBalcony(pieces, finishes, width!, material(finishes.timber), placement.style)
  } else {
    emitter = themed ? addRelationLantern(pieces, finishes, themed, finishes.tint(finishes.lanternGlass, themed.light), placement.color)
      : addLantern(pieces, finishes, material(finishes.iron), placement.style)
  }
  if (pieces.mount(group, handedness < 0)) {
    parent.add(group)
    if (emitter) context.registerLight?.(`lantern:${placement.id}`, group.localToWorld(new Vector3(...emitter)), 'lantern', undefined,
      themed ? themed.light : undefined)
  }
}

function addRoofAttachment(context: BuildingDetailContext, face: BuildingFaceLayout, placement: BuildingDetailPlacement, roofChimney: boolean) {
  const { kind } = placement
  if (kind !== 'chimney' && kind !== 'dormer') return
  const isChimney = kind === 'chimney'
  if (isChimney && placement.id === 'auto:chimney' && !roofChimney) return
  const ax = placement.positionMm.x / 1000, az = placement.positionMm.y / 1000
  const surface = context.sampleRoof(ax, az)
  if (!surface) return
  const { x: nx, y: nz } = face.normal
  const frontDepth = .33
  const footprint = buildingRoofPieceFootprint(kind, placement.positionMm, face.normal)
  const corners = footprint.map(point => context.sampleRoof(point.x / 1000, point.y / 1000))
  const surfaceYs = corners.flatMap(corner => corner ? [corner.y] : [])
  if (surfaceYs.length !== corners.length) return
  const minY = Math.min(...surfaceYs), maxY = Math.max(...surfaceYs)
  const roofGradient = surface.normal.x * nx + surface.normal.z * nz
  if (!isChimney && placement.id.startsWith('auto:') && !placement.pinned
    && (roofGradient < .14 || corners[3]!.y < corners[0]!.y - .05 || corners[2]!.y < corners[1]!.y - .05)) return
  const group = new Group()
  group.name = 'building-attachment-' + placement.kind
  group.position.set(ax, surface.y + placement.offsetMm / 1000, az)
  group.rotation.y = Math.atan2(nx, nz)
  const y = isChimney ? maxY - surface.y : Math.max(corners[0]!.y, corners[1]!.y) - surface.y
  const grabY = group.position.y + y + (isChimney ? .49 : .43)
  const grabPoint = isChimney ? placement.positionMm
    : { x: Math.round((ax + nx * frontDepth) * 1000), y: Math.round((az + nz * frontDepth) * 1000) }
  group.userData.pickTarget = attachmentPick(context, placement, grabY, grabPoint)
  const finishes = buildDetailFinishes(context.tracker, sourceMaterials(context, face), face.override?.tint)
  const pieces = new BuildingPieces(context.tracker, context.registerDetail)
  const bottom = minY - surface.y - Math.max(0, placement.offsetMm / 1000) - .13
  const theme = context.relationStyle
  const themed = !placement.style && relationBuildingStyle(theme) && theme
  let outlet: [number, number, number] | undefined
  if (isChimney) outlet = themed ? addRelationChimney(pieces, finishes, themed, bottom, y, placement.color)
    : [0, addChimney(pieces, finishes, bottom, y, placement.style, placement.color), 0]
  else if (themed) addRelationDormer(pieces, finishes, themed, bottom, y, maxY - surface.y, placement.color)
  else addDormer(pieces, finishes, bottom, y, maxY - surface.y, placement.color)
  if (pieces.mount(group)) {
    if (outlet) addChimneyVent(group, ...outlet, context.building.id, context.room.id)
    context.group.add(group)
  }
}

export function* addBuildingDetails(context: BuildingDetailContext) {
  const { view, room, building } = context
  if (!building.profile && room.footprintKind !== 'circle' && !context.themedRoofChimney) return
  const layout = layoutFor(view, room, building)
  const facade = new Map<number, BuildingDetailPlacement[]>()
  const roofChimney = usesBuildingRoofChimney(building, room) || context.themedRoofChimney === true
  for (const piece of layout.attachments) {
    if (isRoofAttachment(piece.kind)) {
      addRoofAttachment(context, layout.faces[piece.edgeIndex], piece, roofChimney)
      yield
    } else {
      let group = facade.get(piece.edgeIndex)
      if (!group) facade.set(piece.edgeIndex, group = [])
      group.push(piece)
    }
  }
  for (const face of layout.faces) {
    const attachments = facade.get(face.edgeIndex)
    if (!face.spans.length || (!attachments && !usesBuildingFacadeStyle(building, room, face.edgeIndex))) continue
    const group = frameForFace(face, context)
    addFaceWindows(context, layout, face, group)
    for (const piece of attachments ?? []) addFacadeAttachment(context, layout, face, piece, group)
    if (group.children.length) (context.facadeGroup ?? context.group).add(group)
    yield
  }
}
