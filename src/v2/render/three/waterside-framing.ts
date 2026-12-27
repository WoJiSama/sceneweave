import * as THREE from 'three'
import {
  measureFluidCenterlineMm, pointInPolygonMm, pointInResolvedMask, projectFluidCenterlineMm, projectFluidCenterlineSegmentMm,
  type FluidCenterlineSegmentMm, type PathV2, type PointMm, type RoomV2, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { createTerrainProvider, getFluidSurfaceElevationMm, measureFluidBridgeDeckMm, type TerrainProviderV2 } from '@sceneweave/terrain'

interface Waterway {
  area: TerrainAreaV2
  edges: FluidCenterlineSegmentMm[]
  bounds: THREE.Box2
}

interface WatersideFocus {
  water: Waterway
  point: THREE.Vector2
  across: THREE.Vector2
  width: number
  bridge?: { path: PathV2; fraction: number }
}

const mm = (point: THREE.Vector2): PointMm => ({ x: point.x * 1000, y: point.y * 1000 })
const metres = ({ x, y }: PointMm) => new THREE.Vector2(x / 1000, y / 1000)
const normal = ({ x, y }: THREE.Vector2) => new THREE.Vector2(-y, x)
const position = (point: THREE.Vector2, elevation: number) => new THREE.Vector3(point.x, elevation, point.y)

function pointAlong(span: FluidCenterlineSegmentMm, distanceMm: number): PointMm {
  return { x: span.startMm.x + span.flow.x * distanceMm, y: span.startMm.y + span.flow.y * distanceMm }
}

function crossingCuts(span: FluidCenterlineSegmentMm, edges: FluidCenterlineSegmentMm[]): number[] {
  const cuts = [0, span.lengthMm]
  for (const edge of edges) {
    const denominator = span.flow.x * edge.flow.y - span.flow.y * edge.flow.x
    if (Math.abs(denominator) < 1e-8) continue
    const x = edge.startMm.x - span.startMm.x, y = edge.startMm.y - span.startMm.y
    const along = (x * edge.flow.y - y * edge.flow.x) / denominator
    const across = (x * span.flow.y - y * span.flow.x) / denominator
    if (along > 0 && along < span.lengthMm && across >= 0 && across <= edge.lengthMm) cuts.push(along)
  }
  return cuts.sort((a, b) => a - b)
}

function findFocus(view: WorldViewV2, waters: Waterway[], playable: THREE.Box2,
  exposed: (point: PointMm) => boolean): WatersideFocus | undefined {
  const mapCenter = playable.getCenter(new THREE.Vector2())
  let focus: WatersideFocus | undefined
  let best = -Infinity
  for (const path of view.paths) {
    if (path.kind !== 'bridge' || path.widthMm <= 0) continue
    const spans = measureFluidCenterlineMm(path.centerlineMm), last = spans.at(-1)
    if (!last) continue
    const lengthMm = last.distanceMm + last.lengthMm
    for (const span of spans) {
      const bounds = new THREE.Box2().setFromPoints([metres(span.startMm), metres(span.endMm)])
      for (const water of waters) {
        if (!water.bounds.intersectsBox(bounds)) continue
        const cuts = crossingCuts(span, water.edges)
        for (let i = 1; i < cuts.length; i++) {
          const middle = (cuts[i - 1] + cuts[i]) / 2
          const p = pointAlong(span, middle), point = metres(p)
          if (cuts[i] - cuts[i - 1] < 1 || !playable.containsPoint(point) || !exposed(p)
            || !pointInPolygonMm(p, water.area.polygonMm)) continue
          const width = (cuts[i] - cuts[i - 1]) / 1000
          const score = Math.min(width, 8) - point.distanceTo(mapCenter) * 0.06
          if (score <= best) continue
          best = score
          focus = { water, point, across: new THREE.Vector2(span.flow.x, span.flow.y), width,
            bridge: { path, fraction: (span.distanceMm + middle) / lengthMm } }
        }
      }
    }
  }
  if (focus) return focus

  for (const water of waters) for (const edge of water.edges) for (const fraction of [0.5, 0.25, 0.75]) {
    const shore = metres(pointAlong(edge, edge.lengthMm * fraction))
    const inward = new THREE.Vector2(-edge.flow.y, edge.flow.x)
    // Try both windings, placing the aim inside the liquid near a usable stretch of shore.
    for (const side of [1, -1]) {
      const width = Math.min(2, edge.lengthMm / 4000)
      const point = shore.clone().addScaledVector(inward, side * width / 2)
      const bank = shore.clone().addScaledVector(inward, -side * 0.15)
      const score = Math.min(edge.lengthMm / 1000, 10) - shore.distanceTo(mapCenter) * 0.14
      const p = mm(point)
      if (score <= best || !playable.containsPoint(bank) || !playable.containsPoint(point) || !exposed(p)
        || !pointInPolygonMm(p, water.area.polygonMm)) continue
      best = score
      focus = { water, point, across: inward.clone().multiplyScalar(side), width }
    }
  }
  return focus
}

function sampleBanks(view: WorldViewV2, focus: WatersideFocus, range: number, playable: THREE.Box2, rooms: RoomV2[],
  terrain: TerrainProviderV2, exposed: (point: PointMm) => boolean) {
  const { area } = focus.water
  const surface = getFluidSurfaceElevationMm(view, area) / 1000
  const guide = area.fluid?.centerlineMm ?? []
  const station = projectFluidCenterlineMm(guide, mm(focus.point))
  const spans = measureFluidCenterlineMm(guide)
  const downstream = station ? new THREE.Vector2(station.flow.x, station.flow.y) : normal(focus.across)
  const width = THREE.MathUtils.clamp(area.fluid?.widthMm ? area.fluid.widthMm / 1000 : focus.width, 0.4, 10)
  const liquid: THREE.Vector3[] = [], land: THREE.Vector3[] = []
  for (const reach of [-0.72, -0.45, -0.23, 0, 0.23, 0.45, 0.72]) {
    const stationMm = (station?.distanceMm ?? 0) + reach * range * 1000
    const span = spans.find(s => stationMm >= s.distanceMm && stationMm <= s.distanceMm + s.lengthMm)
    const center = span ? metres(pointAlong(span, stationMm - span.distanceMm)) : focus.point.clone().addScaledVector(downstream, reach * range)
    const cross = span ? new THREE.Vector2(-span.flow.y, span.flow.x) : focus.across
    for (const side of [-1, 1]) {
      const wet = center.clone().addScaledVector(cross, side * width * 0.23)
      const dry = center.clone().addScaledVector(cross, side * (width * 0.55 + 0.8))
      if (playable.containsPoint(wet) && exposed(mm(wet)) && pointInPolygonMm(mm(wet), area.polygonMm)) liquid.push(position(wet, surface))
      if (playable.containsPoint(dry) && exposed(mm(dry)) && terrain.getSurfaceType(dry.x, dry.y) !== 'water'
        && !rooms.some(room => pointInPolygonMm(mm(dry), room.polygonMm))) {
        land.push(position(dry, terrain.getGroundHeightAt(dry.x, dry.y) + 0.1))
      }
    }
  }
  return { downstream, surface, liquid: liquid.length ? liquid : [position(focus.point, surface)], land }
}

interface Obstacle {
  x: number
  z: number
  radius: number
  bottom: number
  top: number
}

function nearbyObstacles(view: WorldViewV2, focus: THREE.Vector2, range: number, terrain: TerrainProviderV2): Obstacle[] {
  return view.props.flatMap(prop => {
    const scale = prop.scale ?? 1
    const height = prop.sizeMm.height * scale / 1000
    const radius = Math.max(prop.sizeMm.width, prop.sizeMm.depth) * scale / 2300
    const { x, y: z } = metres(prop.positionMm)
    if (height < 1 || radius < 0.32 || Math.hypot(x - focus.x, z - focus.y) > range * 2.4 + radius) return []
    const bottom = terrain.getGroundHeightAt(x, z) + (prop.elevationMm - view.floor.elevationMm) / 1000
    return [{ x, z, radius, bottom, top: bottom + height }]
  })
}

function blocksSight(eye: THREE.Vector3, delta: THREE.Vector3, prop: Obstacle): boolean {
  const proportion = ((prop.x - eye.x) * delta.x + (prop.z - eye.z) * delta.z) / (delta.x ** 2 + delta.z ** 2)
  if (proportion < 0 || proportion > 0.97) return false
  const y = eye.y + delta.y * proportion
  return y >= prop.bottom && y <= prop.top &&
    Math.hypot(eye.x + delta.x * proportion - prop.x, eye.z + delta.z * proportion - prop.z) < prop.radius
}

interface CameraFraming {
  center: THREE.Vector3
  direction: THREE.Vector3
  distance: number
}

/** Frame a view already filtered for the current audience. */
export function frameWaterside(view: WorldViewV2, camera: THREE.PerspectiveCamera, suppliedTerrain?: TerrainProviderV2) {
  const waters = view.terrainAreas.flatMap(area => area.kind === 'water' && area.polygonMm.length >= 3 ? [{ area,
    edges: measureFluidCenterlineMm([...area.polygonMm, area.polygonMm[0]]),
    bounds: new THREE.Box2().setFromPoints(area.polygonMm.map(metres)),
  }] : [])
  if (!waters.length) return
  const { x, y, width, height } = view.boundsMm
  const playable = new THREE.Box2(metres({ x, y }), metres({ x: x + width, y: y + height }))
  const exposed = (point: PointMm) => view.audience !== 'player' || !view.privacyMasks.some(mask => pointInResolvedMask(mask, point))
  const focus = findFocus(view, waters, playable, exposed)
  if (!focus) return

  const terrain = suppliedTerrain ?? createTerrainProvider(view)
  const crossing = focus.bridge
  const groundHeight = terrain.getGroundHeightAt
  const bridge = crossing && measureFluidBridgeDeckMm(crossing.path,
    point => groundHeight(point.x / 1000, point.y / 1000) * 1000)
  const baseRange = THREE.MathUtils.clamp(Math.max(Math.min(width, height) / 2550, (bridge?.lengthMm ?? 0) / 620), 4.2, 14)
  const range = baseRange * (1 + THREE.MathUtils.clamp(1 - camera.aspect, 0, 0.55) * 0.65)
  const roomRadius = range * 2.6
  const rooms = view.rooms.flatMap(room => {
    const bounds = new THREE.Box2().setFromPoints(room.polygonMm.map(metres))
    return bounds.distanceToPoint(focus.point) <= roomRadius ? [{ room, bounds }] : []
  })
  const streetEdges = rooms.flatMap(({ room }) => room.frontage && room.polygonMm.length >= 3
    ? measureFluidCenterlineMm([...room.polygonMm, room.polygonMm[0]]) : [])
  const { downstream, surface, liquid, land } = sampleBanks(view, focus, range, playable, rooms.map(({ room }) => room), terrain, exposed)
  const bridgePoints = bridge && crossing ? [-1, 0, 1].flatMap(side => {
    const station = THREE.MathUtils.clamp(bridge.lengthMm * crossing.fraction + side * Math.min(bridge.lengthMm * 0.44, range * 420), 0, bridge.lengthMm)
    const point = bridge.pointAt(station)
    return exposed(point) ? [{ point: position(metres(point), point.elevationMm / 1000 + 0.4), weight: side === 0 ? 2.4 : 1 }] : []
  }) : []
  const bridgeWeight = bridgePoints.reduce((sum, point) => sum + point.weight, 0)
  const roomPoints = rooms.flatMap(({ room, bounds }) => {
    const point = bounds.getCenter(new THREE.Vector2())
    const distance = point.distanceTo(focus.point)
    if (distance > roomRadius || !exposed(mm(point))) return []
    const middleY = room.elevationMm / 1000 + 1.55 * (room.frontage?.storeys ?? 1)
    return [{ point: position(point, middleY), distance }]
  }).sort((a, b) => a.distance - b.distance).slice(0, 8)
  const obstacles = nearbyObstacles(view, focus.point, range, terrain)
  const tanY = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2))
  const tanX = tanY * camera.aspect
  const up = new THREE.Vector3(0, 1, 0), delta = new THREE.Vector3()
  let best: CameraFraming | undefined
  let bestScore = -Infinity

  const sideways = normal(downstream)
  const pivots = [0, -0.21, 0.21, -0.32, 0.32].map(pan => {
    const pivot = focus.point.clone().addScaledVector(focus.across, range * pan)
    const targetY = Math.max(surface, groundHeight(pivot.x, pivot.y)) + THREE.MathUtils.clamp(range * 0.1, 0.65, 1.4)
    return { pivot, targetY, center: position(pivot, targetY) }
  })
  const standOffs = camera.aspect < 1.2 ? [range, range * 0.76] : [range]
  for (const standOff of standOffs) for (const along of [1, -1]) for (const bearing of [0, -0.28, 0.28, -0.57, 0.57, -0.83, 0.83, -1.09, 1.09]) {
    const eyePlan = focus.point.clone().addScaledVector(downstream, along * standOff * Math.cos(bearing))
      .addScaledVector(sideways, standOff * Math.sin(bearing))
    const beyond = playable.distanceToPoint(eyePlan)
    const eyeMm = mm(eyePlan)
    if (!exposed(eyeMm) || rooms.some(({ room }) => pointInPolygonMm(eyeMm, room.polygonMm))) continue
    // An alley can fit the camera with a whole row of houses between it and
    // the bridge. Leave clearance for the projecting upper floors as well.
    if (streetEdges.length) {
      const [sight] = measureFluidCenterlineMm([eyeMm, mm(focus.point)])
      // The first and last cuts are always the endpoints of the sight line.
      if (crossingCuts(sight, streetEdges).length > 2 ||
        streetEdges.some(edge => projectFluidCenterlineSegmentMm(edge, eyeMm).separationMm < 500)) continue
    }
    const ground = Math.max(surface, groundHeight(eyePlan.x, eyePlan.y))
    // Lifting or turning the camera does not move the ground samples along
    // the line of sight. Only the ray height and screen coverage change.
    const sight = new Map<THREE.Vector3, [number, number]>()
    for (const lift of [0.26, 0.34]) for (const { pivot, targetY, center } of pivots) {
      // Keep the downward angle inside OrbitControls' polar limit.
      const eye = position(eyePlan, Math.max(ground + Math.max(2.25, range * lift), targetY + eyePlan.distanceTo(pivot) * 0.105))
      if (obstacles.some(prop => eye.y >= prop.bottom && eye.y <= prop.top && Math.hypot(eye.x - prop.x, eye.z - prop.z) < prop.radius)) continue
      const forward = center.clone().sub(eye).normalize()
      const right = new THREE.Vector3().crossVectors(forward, up).normalize()
      const screenUp = new THREE.Vector3().crossVectors(right, forward)

      const visibility = (point: THREE.Vector3, foreground = false) => {
        delta.subVectors(point, eye)
        const depth = delta.dot(forward)
        if (depth <= 0.15) return 0
        const horizontal = delta.dot(right) / (depth * tanX)
        const vertical = delta.dot(screenUp) / (depth * tanY)
        const edge = Math.max(Math.abs(horizontal), Math.abs(vertical))
        const fit = THREE.MathUtils.clamp((0.99 - edge) / 0.35, 0, 1)
        if (!fit || obstacles.some(prop => blocksSight(eye, delta, prop))) return 0
        let heights = sight.get(point)
        if (!heights) {
          heights = [groundHeight(eye.x + delta.x * 0.48, eye.z + delta.z * 0.48),
            groundHeight(eye.x + delta.x * 0.8, eye.z + delta.z * 0.8)]
          sight.set(point, heights)
        }
        if (heights[0] > eye.y + delta.y * 0.48 + 0.15 || heights[1] > eye.y + delta.y * 0.8 + 0.15) return 0
        return fit * (foreground ? 1 - Math.min(1, Math.abs(vertical + 0.51)) * 0.48 : 1)
      }

      const bestSamples = (points: THREE.Vector3[], count: number) =>
        points.map(point => visibility(point, true)).sort((a, b) => b - a).slice(0, count)
          .reduce((sum, value) => sum + value / Math.min(points.length, count), 0)
      const waterScore = bestSamples(liquid, 4), landScore = bestSamples(land, 4)
      const bridgeScore = bridgePoints.reduce((sum, { point, weight }) => sum + visibility(point) * weight / bridgeWeight, 0)
      const roomScore = Math.max(0, ...roomPoints.map(room => visibility(room.point) / (1 + room.distance / (range * 2.5))))
      const distance = eye.distanceTo(center)
      const score = 4.4 * bridgeScore + 3.4 * waterScore + 1.8 * landScore + 3.2 * roomScore
        - beyond / Math.max(2, range * 0.24) - (distance / range - 1) * 0.72 - (lift - 0.26) * 1.2
      if (score > bestScore) {
        bestScore = score
        best = { center, direction: forward.negate(), distance }
      }
    }
  }
  return best
}
