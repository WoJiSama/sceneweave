import { pointInPolygonMm, pointInResolvedMask } from './audience.js'
import { boundsOfPointsMm } from './assembly-geometry.js'
import { resolveBuildingProfile } from './building-attributes.js'
import type {
  BoundsMm, BuildingAttachmentKind, BuildingAttachmentOverrideV2, BuildingFaceOverrideV2, BuildingV2,
  FacadeStyleKind, Id, OpeningV2, PointMm, RoofSpecV2, RoomV2, WallV2, WorldViewV2,
} from './world.js'

/** Keep paving at both sides and leave space for the planter along the entrance edge. */
export const TERRACE_GARDEN_MM = { side: 470, front: 1110, rear: 570 } as const

export interface BuildingFaceLayout {
  edgeIndex: number
  startMm: PointMm
  endMm: PointMm
  lengthMm: number
  /** Outward unit vector in the horizontal plane. */
  normal: PointMm
  style: FacadeStyleKind
  override?: BuildingFaceOverrideV2
  /** Only intervals remaining on the exterior after wall fusion, measured from startMm. */
  spans: { wallId: Id; fromMm: number; toMm: number }[]
  openings: { opening: OpeningV2; alongMm: number }[]
  /** Decorative bays on the first row, clear of authored doors and windows. */
  baysMm: number[]
  /** Decorative bays above that row, within exposed spans. */
  upperBaysMm: number[]
}

export interface BuildingDetailPlacement {
  id: Id
  kind: BuildingAttachmentKind
  edgeIndex: number
  alongRatio: number
  positionMm: PointMm
  offsetMm: number
  color?: string
  style?: string
  pinned: boolean
}

export function isRoofAttachment(kind: BuildingAttachmentKind): kind is 'chimney' | 'dormer' | 'pennant' {
  return kind === 'dormer' || kind === 'chimney' || kind === 'pennant'
}

type RoofPieceKind = 'chimney' | 'dormer'

const roofPieceSize = {
  chimney: { halfWidthMm: 335, frontMm: 335, backMm: 335, radiusMm: 465 },
  dormer: { halfWidthMm: 490, frontMm: 430, backMm: 515, radiusMm: 690 },
}

/** The footprint reserved under a roof component includes the eaves and support. */
export function buildingRoofPieceFootprint(kind: RoofPieceKind, point: PointMm, outward: PointMm): PointMm[] {
  const { halfWidthMm, frontMm, backMm } = roofPieceSize[kind]
  return [[-halfWidthMm, frontMm], [halfWidthMm, frontMm], [halfWidthMm, -backMm], [-halfWidthMm, -backMm]]
    .map(([u, v]) => ({
      x: Math.round(point.x + outward.y * u + outward.x * v),
      y: Math.round(point.y - outward.x * u + outward.y * v),
    }))
}

function distanceToSegment(point: PointMm, a: PointMm, b: PointMm): number {
  const dx = b.x - a.x, dy = b.y - a.y
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared ? Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared)) : 0
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy)
}

function roofEdges(ring: PointMm[]): PointMm[] {
  // Match the footprint used by the 3D roof frame, including when a wall was split along a straight line.
  const deduplicated = ring.filter((point, i) => i === 0 || point.x !== ring[i - 1].x || point.y !== ring[i - 1].y)
  const first = deduplicated[0], last = deduplicated.at(-1)
  if (last && first.x === last.x && first.y === last.y) deduplicated.pop()
  return deduplicated.filter((p, i) => {
    const a = deduplicated[(i + deduplicated.length - 1) % deduplicated.length]
    const b = deduplicated[(i + 1) % deduplicated.length]
    return (p.x - a.x) * (p.x - b.x) + (p.y - a.y) * (p.y - b.y) > 0 || distanceToSegment(p, a, b) > .001
  })
}

interface AttachmentRoofFacet { id: number; outward: PointMm }

/** Adopting a chimney for direct editing must not change a legacy roof's shape. */
export function usesBuildingRoofProfile(building: BuildingV2 | undefined, room?: RoomV2): boolean {
  const profile = building?.profile
  if (!profile) return false
  if (!Object.keys(profile).length) return true
  if (Object.keys(profile).some(key => key !== 'attachments' && key !== 'attachmentOverrides' && key !== 'roomOverrides')) return true
  if (Object.keys(profile.attachments ?? {}).some(key => key !== 'chimney' && key !== 'chimneyStyle')) return true
  const override = room ? profile.roomOverrides?.[room.id] : undefined
  if (override && Object.keys(override).some(key => key !== 'attachmentOverrides')) return true
  const attachments = room && building.roomIds[0] !== room.id ? [] : profile.attachmentOverrides ?? []
  return [...attachments, ...override?.attachmentOverrides ?? []].some(piece => piece.kind !== 'chimney')
}

function roofFacetPicker(room: RoomV2, building: BuildingV2, roof: RoofSpecV2) {
  const profile = resolveBuildingProfile(building, room)
  const ring = roofEdges(room.polygonMm)
  const mirrored = !!profile.mirroredX !== !!profile.mirroredY
  const roomAxis = usesBuildingRoofProfile(building, room) || roof.style === 'gambrel' || roof.style === 'saltbox' || roof.style === 'spire'
  const [a, b, c, d] = roomAxis && mirrored ? ring.toReversed() : ring
  const tx = b.x - a.x, ty = b.y - a.y
  const frontage = !!room.frontage || profile.storeys > 1
  const legacyRect = ring.length === 4 && (frontage || building.facade)
    && Math.hypot(c.x - b.x - d.x + a.x, c.y - b.y - d.y + a.y) <= 3
    && Math.abs((d.x - a.x) * tx + (d.y - a.y) * ty) / (Math.hypot(tx, ty) || 1) <= 3
  const dx = roomAxis || legacyRect ? tx : 1, dy = roomAxis || legacyRect ? ty : 0
  const distance = Math.hypot(dx, dy) || 1
  const xAxis = { x: dx / distance, y: dy / distance }
  const yAxis = { x: -xAxis.y, y: xAxis.x }
  const dot = (p: PointMm, normal: PointMm) => (p.x - (a?.x ?? 0)) * normal.x + (p.y - (a?.y ?? 0)) * normal.y
  const x = ring.map(p => dot(p, xAxis)), y = ring.map(p => dot(p, yAxis))
  const localAxis = roomAxis || Math.abs(dx) > Math.abs(dy) || (Math.abs(dx) === Math.abs(dy) && dx * dy > 0) ? 'x' : 'y'
  const alongX = roof.ridgeAxis === 'auto'
    ? Math.max(...x) - Math.min(...x) >= Math.max(...y) - Math.min(...y) : roof.ridgeAxis === localAxis
  const [axisU, axisV, us, vs] = alongX ? [xAxis, yAxis, x, y] : [yAxis, xAxis, y, x]
  const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs)
  const half = (v1 - v0) / 2, halfU = (u1 - u0) / 2
  const bias = roof.style === 'saltbox' ? profile.saltboxSide * (mirrored && !alongX ? -.24 : .24) : 0
  const ridge = v0 + half * (1 + bias)
  const pitch = roof.style === 'gambrel' ? Math.max(22, roof.pitchDeg + 22) : roof.pitchDeg
  const hip = roof.style === 'hip'
  const hipInset = room.frontage || profile.storeys > 1 ? halfU : Math.min(half, halfU)
  const sides: AttachmentRoofFacet[] = [
    { id: 0, outward: { x: -axisV.x, y: -axisV.y } }, { id: 1, outward: axisV },
    { id: 2, outward: { x: -axisU.x, y: -axisU.y } }, { id: 3, outward: axisU },
  ]
  return (point: PointMm, toward: PointMm): AttachmentRoofFacet | undefined => {
    if (roof.style === 'flat' || roof.style === 'terrace' || roof.style === 'battlement') {
      return { id: 0, outward: { x: 0, y: 0 } }
    }
    if (pitch < 8 || half < 1 || halfU < 1) return
    if (roof.style === 'spire') {
      const center = room.tower?.centerMm
      const u = center ? point.x - center.x : dot(point, axisU) - (u0 + u1) / 2
      const v = center ? point.y - center.y : dot(point, axisV) - (v0 + v1) / 2
      const radius = Math.hypot(u, v)
      if (radius < 670) return
      const outward = center ? { x: u / radius, y: v / radius }
        : { x: (axisU.x * u + axisV.x * v) / radius, y: (axisU.y * u + axisV.y * v) / radius }
      return { id: 0, outward }
    }
    const u = dot(point, axisU), v = dot(point, axisV)
    const low = v < ridge
    const crossRoof = low ? (v - v0) / Math.max(1, ridge - v0) : (v1 - v) / Math.max(1, v1 - ridge)
    if (hip) {
      const along = Math.min(u - u0, u1 - u) / Math.max(1, hipInset)
      if (along < crossRoof) return sides[u < (u0 + u1) / 2 ? 2 : 3]
    }
    const slope = sides[low ? 0 : 1]
    // When a footprint touches the ridge exactly, require it to stay on the intended side.
    if (Math.abs(v - ridge) < 3 && slope.outward.x * toward.x + slope.outward.y * toward.y < 0) return
    return slope
  }
}

interface RoofHost {
  room: RoomV2
  bounds: BoundsMm
  eaveMm: number
  upperMm: number
  overhangMm: number
}

const hostIndices = new WeakMap<WorldViewV2, Map<Id, RoofHost>>()

function roofHosts(view: WorldViewV2) {
  const cached = hostIndices.get(view)
  if (cached) return cached
  const buildings = new Map(view.buildings.flatMap(building => building.roomIds.map(id => [id, building] as const)))
  const wallTops = new Map<Id, number>()
  for (const wall of view.walls) {
    for (const id of wall.roomIds) {
      wallTops.set(id, Math.max(wallTops.get(id) ?? -Infinity, wall.elevationMm + wall.heightMm))
    }
  }
  const hosts = new Map<Id, RoofHost>()
  for (const room of view.rooms) {
    const building = buildings.get(room.id)
    const bounds = boundsOfPointsMm(room.polygonMm)
    if (!building || !bounds) continue
    const profile = resolveBuildingProfile(building, room)
    const roof = room.frontage?.roof ?? building.roof
    const hasRoof = roof.style !== 'none' && room.storeySection?.hasRoof !== false
    const eaveMm = (wallTops.get(room.id) ?? room.elevationMm + profile.storeyHeightMm)
      + (profile.storeys - 1) * profile.storeyHeightMm
    const overhangMm = hasRoof ? roof.overhangMm : 0
    const pitch = (roof.style === 'gambrel' ? Math.min(78, roof.pitchDeg + 22) : roof.pitchDeg) * Math.PI / 180
    const riseMm = roof.style === 'spire' ? 12_000
      : roof.style === 'flat' || roof.style === 'battlement' || roof.style === 'terrace' ? 550
        : Math.max(600, Math.tan(pitch) * Math.max(bounds.width, bounds.height) / 2)
    hosts.set(room.id, { room, bounds, eaveMm, upperMm: eaveMm + (hasRoof ? riseMm : 0), overhangMm })
  }
  hostIndices.set(view, hosts)
  return hosts
}

function nearBounds(point: PointMm, bounds: BoundsMm, padding: number) {
  return point.x >= bounds.x - padding && point.x <= bounds.x + bounds.width + padding
    && point.y >= bounds.y - padding && point.y <= bounds.y + bounds.height + padding
}

function roofNeighbours(view: WorldViewV2, room: RoomV2) {
  const hosts = roofHosts(view), owner = hosts.get(room.id)
  if (!owner) return []
  const { bounds: { x, y, width, height } } = owner
  return [...hosts.values()].filter(host => host !== owner && host.room.elevationMm <= owner.upperMm + 1150
    && host.upperMm >= owner.eaveMm - 140 && host.bounds.x - host.overhangMm < x + width
    && host.bounds.x + host.bounds.width + host.overhangMm > x && host.bounds.y - host.overhangMm < y + height
    && host.bounds.y + host.bounds.height + host.overhangMm > y)
}

function clearanceFromNeighbours(neighbours: RoofHost[], point: PointMm) {
  return !neighbours.some(({ room, bounds, overhangMm }) => {
    if (!nearBounds(point, bounds, overhangMm)) return false
    return pointInPolygonMm(point, room.polygonMm) || room.polygonMm.some((a, i, ring) =>
      distanceToSegment(point, a, ring[(i + 1) % ring.length]) <= overhangMm)
  })
}

export function buildingFacePoint(face: BuildingFaceLayout, ratio: number, insetMm = 0): PointMm {
  return {
    x: Math.round(face.startMm.x + (face.endMm.x - face.startMm.x) * ratio - face.normal.x * insetMm),
    y: Math.round(face.startMm.y + (face.endMm.y - face.startMm.y) * ratio - face.normal.y * insetMm),
  }
}

export function projectToBuildingFace(face: BuildingFaceLayout, point: PointMm): number {
  const dx = face.endMm.x - face.startMm.x
  const dy = face.endMm.y - face.startMm.y
  return ((point.x - face.startMm.x) * dx + (point.y - face.startMm.y) * dy) / (dx * dx + dy * dy)
}

// Views are immutable. A plan and a 3D pass can reuse the same filtered wall index.
const exteriorIndices = new WeakMap<WorldViewV2, Map<Id, WallV2[]>>()

function exteriorWalls(view: WorldViewV2, roomId: Id) {
  let index = exteriorIndices.get(view)
  if (!index) {
    index = new Map()
    for (const wall of view.walls) {
      if (wall.roomIds.length !== 1) continue
      const id = wall.roomIds[0]
      const list = index.get(id)
      if (list) list.push(wall)
      else index.set(id, [wall])
    }
    exteriorIndices.set(view, index)
  }
  return index.get(roomId) ?? []
}

function fillVisibleSpans(face: BuildingFaceLayout, walls: WallV2[]) {
  const { startMm, normal, lengthMm } = face
  const onLine = (p: PointMm) => Math.abs((p.x - startMm.x) * normal.x + (p.y - startMm.y) * normal.y) < 2
  for (const wall of walls) {
    if (!onLine(wall.startMm) || !onLine(wall.endMm)) continue
    const a = Math.round(projectToBuildingFace(face, wall.startMm) * lengthMm)
    const b = Math.round(projectToBuildingFace(face, wall.endMm) * lengthMm)
    const fromMm = Math.max(0, Math.min(a, b))
    const toMm = Math.min(lengthMm, Math.max(a, b))
    if (toMm - fromMm <= 1) continue
    face.spans.push({ wallId: wall.id, fromMm, toMm })
    for (const opening of wall.openings) {
      const alongMm = a + Math.sign(b - a) * opening.centerOffsetMm
      if (alongMm >= fromMm && alongMm <= toMm) face.openings.push({ opening, alongMm })
    }
  }
  face.spans.sort((a, b) => a.fromMm - b.fromMm)
  face.openings.sort((a, b) => a.alongMm - b.alongMm || (a.opening.id < b.opening.id ? -1 : 1))
}

function exposed(face: BuildingFaceLayout, alongMm: number, marginMm: number) {
  return face.spans.some(span => alongMm >= span.fromMm + marginMm && alongMm <= span.toMm - marginMm)
}

function inOpening(face: BuildingFaceLayout, alongMm: number, marginMm: number) {
  return face.openings.some(({ opening, alongMm: center }) => Math.abs(alongMm - center) < opening.widthMm / 2 + marginMm)
}

/** The caller must supply the room and building from the same audience-filtered view. */
export function layoutBuildingDetails(view: WorldViewV2, room: RoomV2, building: BuildingV2) {
  const profile = resolveBuildingProfile(building, room)
  const roof = room.frontage?.roof ?? building.roof
  const ring = room.polygonMm
  const n = ring.length
  const winding = Math.sign(ring.reduce((a, p, i) => {
    const q = ring[(i + 1) % n]
    return a + p.x * q.y - p.y * q.x
  }, 0)) || 1
  const mirrored = !!profile.mirroredX !== !!profile.mirroredY
  const walls = exteriorWalls(view, room.id)
  const faces = ring.map((startMm, edgeIndex): BuildingFaceLayout => {
    const endMm = ring[(edgeIndex + 1) % n]
    const dx = endMm.x - startMm.x
    const dy = endMm.y - startMm.y
    const length = Math.hypot(dx, dy) || 1
    const normal = { x: winding * dy / length, y: -winding * dx / length }
    const override = profile.faceOverrides?.[edgeIndex]
    const face: BuildingFaceLayout = {
      edgeIndex, startMm, endMm, lengthMm: Math.round(length), normal, override,
      style: override?.facadeStyle ?? profile.facadeStyle, spans: [], openings: [], baysMm: [], upperBaysMm: [],
    }
    fillVisibleSpans(face, walls)
    const spacing = override?.windowSpacingMm ?? profile.windowSpacingMm
    const count = Math.min(24, Math.max(1, Math.floor(length / spacing)))
    for (let i = 0; i < count; i++) {
      const along = Math.round(length * (i + .5) / count)
      if (!exposed(face, along, 575)) continue
      face.upperBaysMm.push(along)
      if (!inOpening(face, along, 570)) face.baysMm.push(along)
    }
    return face
  })
  const attachments: BuildingDetailPlacement[] = []
  const preferences = profile.attachments
  const overrides = new Map(profile.attachmentOverrides?.map(item => [item.id, item]))
  const hasRoof = roof.style !== 'none' && room.storeySection?.hasRoof !== false
  const roofSlope = hasRoof && roof.style !== 'flat' && roof.style !== 'terrace' && roof.style !== 'battlement'
  const canonical = (face: BuildingFaceLayout) => mirrored ? (n - 2 - face.edgeIndex + n) % n : face.edgeIndex
  const visible = (p: PointMm) => view.audience !== 'player' || !view.privacyMasks.some(mask => pointInResolvedMask(mask, p))
  const hasChimney = (room.frontage?.roof.hasChimney ?? preferences?.chimney ?? roof.hasChimney) === true
  const hasDormers = roofSlope && preferences?.dormers !== undefined && preferences.dormers !== 'none'
  const checkAutomaticRoof = hasRoof && (hasChimney || hasDormers)
  const nearby = checkAutomaticRoof ? roofNeighbours(view, room) : []
  const facetAt = checkAutomaticRoof ? roofFacetPicker(room, building, roof) : undefined
  const occupied: { point: PointMm; radius: number }[] = []
  const ordered = [...faces].sort((a, b) => canonical(a) - canonical(b))
  const primary = ordered.reduce<BuildingFaceLayout | undefined>((best, face) =>
    !best || face.lengthMm > best.lengthMm ? face : best, undefined)

  function fitAutomaticRoofPiece(kind: RoofPieceKind, initialFace: BuildingFaceLayout, ratio: number) {
    const otherFaces = ordered.filter(face => face !== initialFace && face.spans.length)
      .sort((a, b) => b.lengthMm - a.lengthMm)
    const candidates = kind === 'chimney' ? [initialFace, ...otherFaces] : [initialFace]
    const insets = kind === 'chimney' ? [1050, 1400, 800, 1850, 650] : [610, 790, 525, 970]
    const direction = mirrored ? -1 : 1
    for (const face of candidates) {
      const maxShift = kind === 'chimney' ? 1250 : 510
      const shifts = [0, 235, -235, 475, -475, maxShift, -maxShift]
      for (const shift of shifts) {
        const along = ratio * face.lengthMm + shift * direction
        if (!exposed(face, along, roofPieceSize[kind].halfWidthMm + 75)) continue
        const fraction = along / face.lengthMm
        for (const inset of insets) {
          const point = buildingFacePoint(face, fraction, inset)
          const center = facetAt?.(point, face.normal)
          if (!center || (kind === 'dormer' && center.outward.x * face.normal.x + center.outward.y * face.normal.y < .36)) continue
          const footprint = buildingRoofPieceFootprint(kind, point, face.normal)
          if (![point, ...footprint].every(p => pointInPolygonMm(p, ring) && visible(p) && clearanceFromNeighbours(nearby, p))) continue
          if (footprint.some(p => facetAt?.(p, face.normal)?.id !== center.id)) continue
          if (occupied.some(({ point: used, radius }) => Math.hypot(point.x - used.x, point.y - used.y)
            < radius + roofPieceSize[kind].radiusMm)) continue
          return { face, fraction, point }
        }
      }
    }
  }

  function place(id: string, kind: BuildingAttachmentKind, baseFace: BuildingFaceLayout, ratio: number, anchor?: PointMm) {
    const override = overrides.get(id)
    overrides.delete(id)
    if (override?.deleted || (isRoofAttachment(kind) && !hasRoof)) return
    let face = faces[override?.edgeIndex ?? baseFace.edgeIndex]
    if (!face) return
    let alongRatio = Math.max(0, Math.min(1, override?.alongRatio ?? ratio))
    const alongMm = face.lengthMm * alongRatio
    const onRoof = isRoofAttachment(kind)
    if (!onRoof && !exposed(face, alongMm, Math.min(160, face.lengthMm / 4))) return
    if ((kind === 'ivy' || kind === 'door-lantern') && inOpening(face, alongMm, 65)) return
    const inset = kind === 'chimney' ? 1050 : kind === 'dormer' ? 580 : 0
    const explicit = override?.positionMm ?? (override?.alongRatio == null && override?.edgeIndex == null ? anchor : undefined)
    const roofPiece = kind === 'dormer' || kind === 'chimney'
    const placedByAuthor = explicit || override?.edgeIndex !== undefined || override?.alongRatio !== undefined || override?.pinned
    const automaticRoofPiece = roofPiece && id.startsWith('auto:') && !placedByAuthor
    const fitted = automaticRoofPiece ? fitAutomaticRoofPiece(kind, face, alongRatio) : undefined
    if (automaticRoofPiece && !fitted) return
    let positionMm = onRoof && explicit ? explicit : buildingFacePoint(face, alongRatio, inset)
    if (fitted) {
      face = fitted.face
      alongRatio = fitted.fraction
      positionMm = fitted.point
    }
    if (onRoof && !pointInPolygonMm(positionMm, ring)) {
      positionMm = buildingFacePoint(face, alongRatio, Math.min(250, inset))
      if (!pointInPolygonMm(positionMm, ring)) return
    }
    if (!visible(positionMm)) return
    if (roofPiece) occupied.push({ point: positionMm, radius: roofPieceSize[kind].radiusMm })
    attachments.push({
      id, kind, edgeIndex: face.edgeIndex, alongRatio, positionMm,
      pinned: override?.pinned ?? false, offsetMm: override?.offsetMm ?? 0,
      color: override?.color ?? (kind === 'pennant' ? preferences?.pennantColor : undefined),
      style: override?.style ?? (kind === 'chimney' ? preferences?.chimneyStyle : kind === 'flowerbox' ? preferences?.flowerTone : undefined),
    })
  }

  // Keep the source edge and slot identity through either mirror operation.
  if (primary && hasChimney) {
    place('auto:chimney', 'chimney', primary, mirrored ? .32 : .68, roof.chimneyPositionMm)
  }
  if (primary && room.tower && preferences?.towerPennant) {
    place('auto:pennant', 'pennant', primary, .5, room.tower.centerMm)
  }
  for (const face of ordered) {
    if (!face.spans.length) continue
    const faceOverride = face.override
    const slot = (kind: BuildingAttachmentKind, name: string, fraction: number) =>
      place('auto:' + kind + ':' + canonical(face) + ':' + name, kind, face, fraction)
    const relative = (ratio: number) => mirrored ? 1 - ratio : ratio
    const ivy = faceOverride?.ivy ?? preferences?.ivy
    if (ivy === 'light' || ivy === 'lush') {
      slot('ivy', 'left', relative(.14))
      if (ivy === 'lush' && face.lengthMm > 1600) slot('ivy', 'right', relative(.86))
    }
    if (faceOverride?.awning ?? preferences?.awning ?? (face.style === 'shopfront')) slot('awning', 'front', .5)
    if (faceOverride?.balcony ?? preferences?.balcony ?? (face.style === 'bay-balcony')) slot('balcony', 'front', .5)
    if (faceOverride?.flowerboxes ?? preferences?.flowerboxes) {
      for (const { opening, alongMm } of face.openings) {
        if (opening.kind === 'window') slot('flowerbox', 'window-' + opening.id, alongMm / face.lengthMm)
      }
      const bays = mirrored ? face.baysMm.slice().reverse() : face.baysMm
      bays.forEach((along, i) => slot('flowerbox', 'bay-' + i, along / face.lengthMm))
    }
    if (preferences?.doorLantern) {
      for (const { opening, alongMm } of face.openings) {
        if (opening.kind !== 'door') continue
        const delta = (opening.widthMm / 2 + 220) * (mirrored ? -1 : 1)
        const along = exposed(face, alongMm + delta, 135) ? alongMm + delta : alongMm - delta
        slot('door-lantern', opening.id, along / face.lengthMm)
      }
    }
    if (hasDormers && face.lengthMm >= 2350) {
      const count = Math.min(6, Math.max(1, Math.floor(face.lengthMm / (preferences.dormers === 'dense' ? 1850 : 3400))))
      for (let i = 0; i < count; i++) {
        const fraction = relative((i + .5) / count)
        slot('dormer', String(i), fraction)
      }
    }
  }
  // Added pieces have their own IDs. An inactive automatic slot stays dormant until its source returns.
  for (const item of overrides.values()) {
    if (item.id.startsWith('auto:') || item.deleted) continue
    const face = faces[item.edgeIndex ?? primary?.edgeIndex ?? 0]
    if (face) place(item.id, item.kind, face, item.alongRatio ?? .5)
  }
  return { profile, roof, faces, attachments, packId: room.packId ?? building.packId ?? view.packId }
}

export type BuildingDetailLayout = ReturnType<typeof layoutBuildingDetails>

/** Drag a fitted piece on its own facade, or move a roof piece inside the footprint. */
export function moveBuildingDetail(
  room: RoomV2, layout: BuildingDetailLayout, detail: BuildingDetailPlacement, pointMm: PointMm,
): BuildingAttachmentOverrideV2 | null {
  const previous = layout.profile.attachmentOverrides?.find(item => item.id === detail.id)
  const moved: BuildingAttachmentOverrideV2 = {
    ...previous, id: detail.id, kind: detail.kind, pinned: true, edgeIndex: detail.edgeIndex,
  }
  if (isRoofAttachment(detail.kind)) {
    const positionMm = { x: Math.round(pointMm.x), y: Math.round(pointMm.y) }
    const face = layout.faces[detail.edgeIndex]
    const points = detail.kind === 'pennant' ? [positionMm] : [positionMm, ...buildingRoofPieceFootprint(detail.kind, positionMm, face.normal)]
    return points.every(point => pointInPolygonMm(point, room.polygonMm)) ? { ...moved, positionMm } : null
  }
  const face = layout.faces[detail.edgeIndex]
  const ratio = Math.min(.98, Math.max(.02, projectToBuildingFace(face, pointMm)))
  const alongMm = ratio * face.lengthMm
  if (!exposed(face, alongMm, Math.min(160, face.lengthMm / 4))) return null
  if ((detail.kind === 'ivy' || detail.kind === 'door-lantern') && inOpening(face, alongMm, 65)) return null
  return { ...moved, alongRatio: ratio }
}
