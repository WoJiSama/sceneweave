import clipping from 'polygon-clipping'
import { pointInPolygonMm } from '../audience.js'
import { effectiveFluidBridgeProfile, measureFluidBridgeDeckMm } from '../fluid-bridge.js'
import { distancePointToSegmentMm } from '../topology.js'
import { isTrustedPublicBackdropProp, measurePathDeckMm, type PointMm, type PropV2, type RoomV2, type WallV2, type WorldViewV2 } from '../world.js'
import { createGroundSamplerMm } from './ground.js'
import { along, compareId, difference, dot, isCovered, lineFrame, round, segmentsTouch } from './prop-relation-geometry.js'
import type { ResolvedPropV2 } from './prop-types.js'
import { clipWaterPolygon, indexWaterBounds, waterBounds, waterPolygons, type WaterBounds } from './water.js'
import { getFluidSurfaceElevationMm, pointInWaterPolygon, type WaterPolygonV2 } from './water-types.js'

const undergrowth = new Set<PropV2['category']>(['grass-tuft', 'flower-patch', 'fern', 'shrub'])
const trees = new Set<PropV2['category']>(['pine-tree', 'broadleaf-tree', 'willow-tree', 'dead-tree'])

/** Hide public scenery inside GM rooms even when vegetation adaptation is off. */
export function suppressGmHiddenBackdropProps(view: WorldViewV2): WorldViewV2 {
  if (view.audience !== 'gm' || !view.props.length) return view
  const hiddenRoom = (room: RoomV2) => room.floorId === view.floor.id && room.visibility !== 'public'
  if (!view.rooms.some(hiddenRoom) || !view.props.some(isTrustedPublicBackdropProp)) return view

  const near = indexWaterBounds(view.rooms.filter(hiddenRoom).map(room => ({ bounds: waterBounds(room.polygonMm), room })))
  const props = view.props.filter(prop => {
    if (prop.floorId !== view.floor.id || !isTrustedPublicBackdropProp(prop)) return true
    let inside = false
    near.atPoint(prop.positionMm, ({ room }) => { inside ||= pointInPolygonMm(prop.positionMm, room.polygonMm) })
    return !inside
  })
  return props.length === view.props.length ? view : { ...view, props }
}

export function canAdaptVegetation(prop: PropV2): boolean {
  return (undergrowth.has(prop.category) || trees.has(prop.category)) && !prop.roomId && !prop.moduleKind &&
    !prop.token && !prop.glow && !prop.sightlineSegmentsMm?.length && !prop.fluidContact && !prop.packAssetId &&
    !prop.modelAssetId && !prop.textureAssetId && !prop.sideTextureAssetId && prop.volumeKind !== 'flat'
}

/** Brush strokes and generated plantings may move. Keep authored gameplay objects intact. */
export function adaptsVegetation(prop: PropV2): boolean {
  return !prop.pinnedGrowth && canAdaptVegetation(prop) && (prop.autoVegetation ?? (prop.isDecoration !== false && (
    prop.isDecoration === true || prop.nameOrigin === 'generated' || prop.modelSeed !== undefined ||
    (undergrowth.has(prop.category) && prop.nameOrigin !== 'custom'))))
}

const polygon = (outerMm: PointMm[]): WaterPolygonV2 => ({ outerMm, holesMm: [] })
function footprint(position: PointMm, width: number, depth: number, angle = 0): PointMm[] {
  const s = Math.sin(angle), c = Math.cos(angle)
  const a = { x: width * c / 2, y: width * s / 2 }, b = { x: -depth * s / 2, y: depth * c / 2 }
  return [difference(difference(position, a), b), difference(along(position, a, 1), b),
    along(along(position, a, 1), b, 1), along(difference(position, a), b, 1)]
}

function intersects(rect: PointMm[], shape: WaterPolygonV2): boolean {
  if (rect.some(p => pointInWaterPolygon(p, shape)) || shape.outerMm.some(p => pointInPolygonMm(p, rect))) return true
  for (const ring of [shape.outerMm, ...shape.holesMm]) {
    for (let i = 0; i < ring.length; i++) for (let j = 0; j < 4; j++) {
      if (segmentsTouch(ring[i], ring[(i + 1) % ring.length], rect[j], rect[(j + 1) % 4])) return true
    }
  }
  return false
}

interface Obstacle {
  key: string
  shape: WaterPolygonV2
  bounds: WaterBounds
  bottom: number
  top: number
  wall?: WallV2
  column?: boolean
  water?: boolean
}

function obstacles(view: WorldViewV2, ground: (p: PointMm) => number) {
  const all: Obstacle[] = []
  const hidden = new Set(view.layers?.filter(layer => !layer.visible).map(layer => layer.id))
  const visible = (item: { floorId: string; layerId?: string }) =>
    item.floorId === view.floor.id && (!item.layerId || !hidden.has(item.layerId))
  // Clip obstacles too: the centre of a public plant can be outside a
  // privacy mask while some of its footprint falls on a covered obstacle.
  const masks = view.audience === 'player' && view.privacyMasks.length
    ? indexWaterBounds(view.privacyMasks.map(mask => ({ bounds: waterBounds(mask.outerMm), shape: clipWaterPolygon(mask) }))) : undefined
  const add = (key: string, shape: WaterPolygonV2, bottom: number, top: number, detail?: Partial<Obstacle>) => {
    const bounds = waterBounds(shape.outerMm)
    const nearby = masks?.(bounds)
    if (!nearby?.length) {
      all.push({ key, shape, bounds, bottom, top, ...detail })
      return
    }
    const cut = clipping.difference(clipWaterPolygon(shape), nearby.map(mask => mask.shape))
    for (const part of waterPolygons(cut)) {
      all.push({ key, shape: part, bounds: waterBounds(part.outerMm), bottom, top, ...detail })
    }
  }
  const column = (key: string, center: PointMm, width: number, top: number) =>
    add(key, polygon(footprint(center, width, width)), -Infinity, top, { column: true })
  const heights = new Map<string, number>()
  for (const wall of view.walls) {
    if (!visible(wall)) continue
    const a = wall.startMm, b = wall.endMm, frame = lineFrame(a, b)
    if (!frame) continue
    const half = wall.thicknessMm / 2, n = frame.normal
    for (const id of wall.roomIds) heights.set(id, Math.max(heights.get(id) ?? 0, wall.heightMm))
    add(wall.id, polygon([along(a, n, half), along(b, n, half), along(b, n, -half), along(a, n, -half)]),
      wall.elevationMm - 60, wall.elevationMm + wall.heightMm, { wall })
  }
  for (const room of view.rooms) if (visible(room)) add(room.id, polygon(room.polygonMm),
    room.elevationMm - 140, room.elevationMm + (heights.get(room.id) ?? 2800))
  const derived = view.derivedRelations
  if (derived?.waterRegions) {
    for (const region of derived.waterRegions) for (const shape of region.polygons) {
      add(region.id, shape, -Infinity, region.surfaceElevationMm, { water: true })
    }
  } else {
    for (const area of view.terrainAreas) if (area.kind === 'water' && visible(area)) {
      add(area.id, polygon(area.polygonMm), -Infinity, getFluidSurfaceElevationMm(view, area), { water: true })
    }
  }
  for (const front of derived?.waterfronts ?? []) {
    for (const platform of front.platforms) add(front.id, platform, front.elevationMm - 180, front.elevationMm + 80)
    for (const step of front.steps ?? []) add(front.id, step.polygon, step.elevationMm - 180, step.elevationMm + 80)
    for (const [i, pier] of front.supports.entries()) column(front.id + '/' + i, pier.positionMm, pier.sizeMm, front.elevationMm - 170)
  }
  for (const path of view.paths) {
    if (!visible(path)) continue
    const profile = effectiveFluidBridgeProfile(view, path)
    if (profile) {
      const bridge = measureFluidBridgeDeckMm(path, ground, profile === 'jetty')
      if (!bridge) continue
      for (const [i, pier] of bridge.piers.entries()) column(path.id + '/' + i, pier.centerMm, pier.widthMm, pier.topMm)
      const divisions = Math.max(8, Math.min(384, Math.ceil(bridge.lengthMm / 500)))
      const edge = (i: number) => {
        const station = i * bridge.lengthMm / divisions, offset = bridge.widthAt(station) / 2
        return [bridge.pointAt(station, offset), bridge.pointAt(station, -offset)]
      }
      let [a, b] = edge(0)
      for (let i = 1; i <= divisions; i++) {
        const [c, d] = edge(i)
        const heights = [a.elevationMm, b.elevationMm, c.elevationMm, d.elevationMm]
        add(path.id, polygon([a, c, d, b]), Math.min(...heights) - 140, Math.max(...heights) + 80)
        a = c
        b = d
      }
      continue
    }
    const deck = measurePathDeckMm(path)
    if (!deck) continue
    for (let i = 1; i < deck.corners.length; i++) {
      const a = deck.corners[i - 1], b = deck.corners[i]
      const slope = (deck.toElevationMm - deck.fromElevationMm) / deck.lengthMm
      const from = deck.fromElevationMm + a.distanceMm * slope, to = deck.fromElevationMm + b.distanceMm * slope
      const road = path.kind === 'road'
      add(path.id, polygon([a.left, b.left, b.right, a.right]), road ? -Infinity : Math.min(from, to) - 160,
        road ? Infinity : Math.max(from, to) + 80)
    }
  }
  for (const junction of derived?.junctions ?? []) add(junction.id, polygon(junction.polygonMm), -Infinity, Infinity)
  return all
}

function attachment(prop: PropV2, face: Obstacle, floor: number, waterLine: number, view: WorldViewV2) {
  const wall = face.wall
  if (wall && wall.style !== 'tavern-masonry' && wall.style !== 'ruins-stone') return
  if (wall && Number.isFinite(waterLine)) return
  const ring = face.shape.outerMm
  const center = prop.positionMm
  const edges = wall ? [[wall.startMm, wall.endMm]] : ring.map((a, i) => [a, ring[(i + 1) % ring.length]])
  const width = prop.sizeMm.width * (prop.scale ?? 1)
  const vine = prop.category === 'fern' || prop.category === 'shrub'
  const elevationMm = Math.round(Math.max(floor, face.bottom + 60, waterLine + 20))
  const height = Math.round(Math.min(face.top - elevationMm - 28, vine ? 1080 : 135, Math.max(90, prop.sizeMm.height * (vine ? 1.65 : .45))))
  if (height < 60 || elevationMm > floor + 260 && !face.column) return
  const choices = edges.map(([a, b]) => ({ a, b, ...distancePointToSegmentMm(center, a, b) }))
    .sort((a, b) => a.distMm - b.distMm)
  for (const { a, b, distMm, offsetMm, projectedMm } of choices) {
    const frame = lineFrame(a, b)
    const separation = distMm - (wall?.thicknessMm ?? 0) / 2
    if (!frame || separation > 240 || separation < -120) continue
    const w = Math.round(Math.min(840, Math.max(150, width), frame.length - 12))
    if (w < 90) continue
    const station = Math.min(frame.length - w / 2, Math.max(w / 2, offsetMm))
    if (wall?.openings.some(o => Math.abs(o.centerOffsetMm - station) < (o.widthMm + w) / 2 + 60 &&
      wall.elevationMm + o.sillMm < elevationMm + height + 30)) continue
    const sign = !wall || dot(difference(center, projectedMm), frame.normal) < 0 ? -1 : 1
    const d = vine ? 90 : 124
    const normal = frame.normal
    const positionMm = round(along(along(a, frame.direction, station), normal, sign * ((wall?.thicknessMm ?? 0) / 2 + d / 2 + 2)))
    const angle = Math.atan2(sign * frame.direction.y, sign * frame.direction.x)
    const rect = footprint(positionMm, w, d, angle)
    if (isCovered(view, rect) || isCovered(view, [center, positionMm]) || isCovered(view, [projectedMm, positionMm])) continue
    const result: ResolvedPropV2 = { ...prop, positionMm, elevationMm, growth: vine ? 'vine' : 'moss',
      rotationDeg: (angle * 180 / Math.PI + 360) % 360, mirrored: false, scale: 1, sizeMm: { width: w, height, depth: d } }
    return { result, rect, key: face.key, distance: Math.abs(separation) }
  }
}

/** Resolve the already-filtered floor. No exclusions or host IDs are persisted. */
export function resolveVegetation(view: WorldViewV2): ResolvedPropV2[] {
  const applies = (prop: PropV2) => prop.floorId === view.floor.id && adaptsVegetation(prop)
  if (!view.props.some(applies)) return view.props
  const ground = createGroundSamplerMm(view)
  const all = obstacles(view, ground)
  if (!all.length) return view.props
  const near = indexWaterBounds(all)
  const result: ResolvedPropV2[] = []
  for (const prop of view.props) {
    if (!applies(prop)) { result.push(prop); continue }
    const tree = trees.has(prop.category)
    const scale = prop.scale ?? 1, root = tree ? scale * .22 : scale
    const { x, y } = prop.positionMm
    const width = prop.sizeMm.width * root, depth = prop.sizeMm.depth * root
    const reach = Math.max(250, Math.hypot(width, depth) / 2)
    const candidates = near({ minX: x - reach, minY: y - reach, maxX: x + reach, maxY: y + reach })
    if (!candidates.length) { result.push(prop); continue }
    const rect = footprint(prop.positionMm, width, depth, prop.rotationDeg * Math.PI / 180)
    const offset = prop.elevationMm - view.floor.elevationMm
    const floor = ground(prop.positionMm) + offset, top = floor + prop.sizeMm.height * scale
    let blocked = false, waterLine = -Infinity
    const faces: Obstacle[] = []
    for (const item of candidates) {
      if (item.water) {
        if (offset <= 80 && intersects(rect, item.shape)) waterLine = Math.max(waterLine, item.top)
        continue
      }
      if (top < item.bottom || floor > item.top) continue
      if (!tree && (item.wall || item.column)) faces.push(item)
      if (intersects(rect, item.shape)) blocked = true
    }
    const growth = faces.map(face => attachment(prop, face, floor, waterLine, view)).filter(value => !!value)
      .sort((a, b) => a.distance - b.distance || compareId(a.key, b.key)).find(({ result: plant, rect }) => {
        const extent = plant.elevationMm + plant.sizeMm.height
        return !near(waterBounds(rect)).some(item => !item.water && extent >= item.bottom && plant.elevationMm <= item.top &&
          intersects(rect, item.shape))
      })
    if (growth) result.push(growth.result)
    else if (!blocked && waterLine === -Infinity) result.push(prop)
  }
  return result
}
