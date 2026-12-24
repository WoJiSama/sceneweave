import {
  getFluidSurfaceElevationMm, isLayerHidden, layoutBuildingDetails, pointInPolygonMm, propJointFootprintsMm,
  propRotationAxes, resolveBuildingProfile, resolveFluidSettings,
  type AudienceSceneV2, type Id, type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import { advance, difference, dot, mix, mixPoint, spatialIndex } from './fluid-geometry.js'
import { compileGeology, geologyForView, type GeologyV2 } from './geology.js'
import { prepareSpatialScene } from './spatial-query.js'
import { effectiveBridgeDeck, terrainPathSpans } from './provider.js'
import { roadEndSectionsMm, roadEdgeWidthMm, roadLandingsMm, projectRoadEndsMm } from './road-ends.js'
import type { RockMassBoxProxyMm as Box, RockMassProtectionVolumeV3 as Volume } from './rock-mass-types.js'

type Add = (kind: Volume['kind'], id: Id, footprint: readonly PointMm[], bottom: number, top: number, margin: number) => void
const visible = (view: WorldViewV2, item: { layerId?: Id }) => !isLayerHidden(view.layers, item.layerId)
const round = ({ x, y }: PointMm) => ({ x: Math.round(x), y: Math.round(y) })

/** Never combine a floor with data from a different audience or document. */
export function rockScene(view: WorldViewV2, scene?: AudienceSceneV2) {
  if (scene && scene.audience === view.audience && scene.sourceId === view.sourceId
    && scene.floors.every(v => v.sourceId === view.sourceId && v.audience === view.audience)
    && scene.floors.some(v => v.floor.id === view.floor.id)) return prepareSpatialScene(scene)
}

function rectangle(p: PointMm, axis: PointMm, w: number, d: number) {
  return [[-w, -d], [w, -d], [w, d], [-w, d]].map(([x, y]) => ({
    x: p.x + x * axis.x - y * axis.y, y: p.y + x * axis.y + y * axis.x,
  }))
}

function architecture(view: WorldViewV2, geology: GeologyV2, add: Add) {
  const heights = new Map<Id, number>()
  for (const wall of view.walls) {
    if (!visible(view, wall)) continue
    for (const id of wall.roomIds) heights.set(id, Math.max(heights.get(id) ?? 0, wall.heightMm))
    const { startMm: a, endMm: b, elevationMm: z } = wall
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!length) continue
    const dir = { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
    const half = wall.thicknessMm / 2
    add('building', wall.id, rectangle(mixPoint(a, b, .5), dir, length / 2, half), z - 150, z + wall.heightMm + 200, 150)
    // Sample the foundation skirt along both possible exterior faces.
    // A slope can expose several metres of masonry below the room floor.
    if (view.floor.terrainDomain !== 'none' || view.floor.surfaceHostFloorId) {
      const normal = { x: -dir.y, y: dir.x }
      const reach = half + (wall.roomIds.length ? 500 : 0)
      const step = Math.min(250, (view.floor.heightfield?.cellSizeMm ?? 1000) / 2)
      const count = Math.min(2048, Math.ceil(length / step))
      let low = z
      for (let i = 0; i <= count; i++) {
        const p = mixPoint(a, b, i / count)
        for (const offset of [-reach, 0, reach]) {
          low = Math.min(low, geology.groundAt(view.floor.id, advance(p, normal, offset), wall.spaceId, wall.supportElevationMm) ?? z)
        }
      }
      if (low < z) add('building', wall.id, [a, b], low - 150, z, half + 180)
    }
    for (const opening of wall.openings) {
      if (view.audience === 'player' && opening.secret && !opening.revealed) continue
      const sill = z + opening.sillMm, door = opening.kind === 'door'
      const center = advance(a, dir, opening.centerOffsetMm)
      const approach = door ? Math.max(1600, opening.widthMm) : 950
      add('opening', opening.id, rectangle(center, dir, opening.widthMm / 2, half + approach),
        sill - 200, sill + Math.max(door ? 2200 : 0, opening.heightMm) + 200, 250)
    }
  }
  const buildings = new Map(view.buildings.map(b => [b.id, b]))
  const byRoom = new Map(view.buildings.flatMap(b => b.roomIds.map(id => [id, b] as const)))
  for (const room of view.rooms) {
    if (!visible(view, room)) continue
    const building = buildings.get(room.buildingId ?? '') ?? byRoom.get(room.id)
    const profile = resolveBuildingProfile(building, room)
    const roof = room.frontage?.roof ?? building?.roof
    const base = room.elevationMm
    const eaves = base + Math.max(heights.get(room.id) ?? 0, profile.storeys * profile.storeyHeightMm)
    let top = eaves
    add('building', room.id, room.polygonMm, base - 350, eaves + 200, 320)
    if (roof && roof.style !== 'none') {
      const { minX, minY, maxX, maxY } = bounds(room.polygonMm)
      const run = (roof.ridgeAxis === 'x' ? maxY - minY : roof.ridgeAxis === 'y' ? maxX - minX
        : Math.min(maxX - minX, maxY - minY)) / 2 + roof.overhangMm
      const rise = Math.tan(roof.pitchDeg * Math.PI / 180) * run
      top += ['flat', 'terrace', 'battlement'].includes(roof.style) ? 1800
        : Math.max(roof.style === 'spire' ? run * 2.5 : 1000, rise) + 650
      add('building', room.id, room.polygonMm, eaves - 500, top, 2 * roof.overhangMm + 400)
    }
    if (!building) continue
    for (const part of layoutBuildingDetails(view, room, building).attachments) {
      const radius = part.kind === 'balcony' || part.kind === 'awning' ? 1750 : 850
      add('decoration', part.id, [part.positionMm], base - 200, top + 1800, radius)
    }
  }
  for (const foundation of view.derivedRelations?.foundations ?? []) {
    for (const s of foundation.segments) add('building', foundation.id, [s.startMm, s.endMm],
      s.bottomElevationMm - 150, s.topElevationMm + 200, 300)
  }
  const cavities = new Set(view.excavations?.map(c => c.id))
  // Collision solids omit decorative parts. Their complete visual footprint,
  // including a rotated or joined cantilever, still needs rock clearance.
  for (const prop of view.props) {
    if (!visible(view, prop)) continue
    const { positionMm: p, sizeMm, scale = 1 } = prop
    const z = prop.roomId || prop.mount || prop.pinnedMount || prop.growth || (prop.spaceId && cavities.has(prop.spaceId))
      ? prop.elevationMm : (geology.groundAt(view.floor.id, p, prop.spaceId, prop.supportElevationMm) ?? view.floor.elevationMm)
        + prop.elevationMm - view.floor.elevationMm
    const { cos, sin } = propRotationAxes(prop.rotationDeg)
    const rings = prop.joint ? propJointFootprintsMm(prop)
      : [rectangle(p, { x: cos, y: sin }, sizeMm.width * scale / 2, sizeMm.depth * scale / 2)]
    for (const ring of rings) add('decoration', prop.id, ring, z - 160, z + sizeMm.height * scale + 180, 200)
  }
}

function paths(view: WorldViewV2, geology: GeologyV2, add: Add) {
  const landings = roadLandingsMm(view)
  const pierBase = view.terrainAreas.reduce((low, area) => area.kind === 'water' && visible(view, area)
    ? Math.min(low, area.elevationMm, getFluidSurfaceElevationMm(view, area) - resolveFluidSettings(area).depthMm)
    : low, view.floor.elevationMm - 800)
  for (const path of view.paths) {
    if (!visible(view, path) || path.centerlineMm.length < 2) continue
    const ground = (p: PointMm) => geology.groundAt(view.floor.id, p, path.spaceId, path.supportElevationMm)
    const bridge = effectiveBridgeDeck(view, path, ground)
    const road = path.kind === 'road'
    const kind = path.kind === 'bridge' ? 'bridge' : 'road'
    const spans = terrainPathSpans(path, bridge)
    for (const { start, end, startHeightMm: a, endHeightMm: b, sideHeightsMm } of spans) {
      // Respect mitres, stair treads, camber and the varying height of a
      // hillside road. Do not reserve the entire vertical rise at each end.
      const length = end.distanceMm - start.distanceMm
      const count = Math.min(512, Math.max(1, Math.ceil(Math.abs(a - b) / 450), road ? Math.ceil(length / 900) : 1))
      const section = (t: number) => [mixPoint(start.left, end.left, t), mixPoint(start.center, end.center, t),
        mixPoint(start.right, end.right, t)]
      let previous = section(0)
      for (let i = 1; i <= count; i++) {
        const next = section(i / count)
        const points = [...previous, ...next.toReversed()]
        const levels = [mix(a, b, (i - 1) / count), mix(a, b, i / count), ...sideHeightsMm ?? []]
        const groundLevels = road || kind === 'bridge' ? points.map(ground).filter((v): v is number => v !== undefined) : []
        if (road) levels.push(...groundLevels)
        const base = Math.min(...levels) - (kind === 'bridge' ? 950 : 750)
        const foot = kind === 'bridge' ? Math.min(base, pierBase - 150, ...groundLevels) : base
        add(kind, path.id, points, foot, Math.max(...levels) + 2400, 430)
        previous = next
      }
    }
    // A capsule centred on the first or last station extends past the
    // flat deck end. Cover both the turning area and the adjoining step.
    for (const start of [true, false]) {
      const span = start ? spans[0] : spans.at(-1)
      if (!span) continue
      const p = (start ? span.start : span.end).center
      const z = road ? ground(p) ?? path.elevationMm : start ? span.startHeightMm : span.endHeightMm
      add(kind, path.id, [p], z - 750, z + 2400, Math.max(500, path.widthMm / 2))
    }
    if (!road) continue
    for (const end of projectRoadEndsMm(path, landings) ?? []) {
      const halfWidthMm = path.widthMm / 2 + roadEdgeWidthMm
      const sections = [{ ...end, halfWidthMm }, ...roadEndSectionsMm(end, halfWidthMm, 220)]
      const edge = (side: number) => sections.map(s => advance(s.centerMm, s.across, s.halfWidthMm * side))
      const z = ground(end.centerMm) ?? path.elevationMm
      add('road', path.id, [...edge(1), ...edge(-1).reverse()], z - 300, z + 2400, 320)
    }
  }
  for (const j of view.derivedRelations?.junctions ?? []) add('road', j.id, j.polygonMm, j.elevationMm - 350, j.elevationMm + 2400, 320)
}

function waterfalls(view: WorldViewV2, add: Add) {
  for (const spill of view.spills ?? []) {
    const { edgeMm, sourceElevationMm: top, landingElevationMm: bottom, landingOffsetMm: offset } = spill
    // Time is linear in horizontal travel and quadratic in drop. The full
    // translated lip sweeps a parallelogram during each time interval.
    const steps = offset ? Math.min(48, Math.max(2, Math.ceil(Math.hypot(offset.x, offset.y) / 650))) : 1
    const at = (p: PointMm, t: number) => offset ? advance(p, offset, t) : p
    const z = (t: number) => mix(top, bottom, t * t)
    for (let j = 1; j < edgeMm.length; j++) {
      const a = edgeMm[j - 1], b = edgeMm[j]
      for (let i = 0; i < steps; i++) {
        const u = i / steps, v = (i + 1) / steps
        add('waterfall', spill.sourceAreaId, [at(a, u), at(b, u), at(b, v), at(a, v)], z(v) - 400, z(u) + 400, 650)
      }
      add('waterfall', spill.sourceAreaId, [at(a, 1), at(b, 1)], bottom - 650, bottom + 1000, 1500)
    }
  }
  for (const fall of view.derivedRelations?.falls ?? []) {
    const { bottomElevationMm: low, topElevationMm: high, pointsMm: points } = fall
    for (let i = 1; i < points.length; i++) add('waterfall', fall.id, [points[i - 1], points[i]], low - 500,
      high + 450, Math.max(700, fall.foamWidthMm))
    for (const foam of fall.foamPolygons) add('waterfall', fall.id, foam.outerMm, low - 550, low + 950, 450)
  }
}

function bounds(points: readonly PointMm[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of points) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y)
  }
  return { minX, minY, maxX, maxY }
}

function collect(view: WorldViewV2, scene?: AudienceSceneV2) {
  const floors = scene?.floors ?? [view]
  const geology = scene ? compileGeology(scene) : geologyForView(view)
  const result: Volume[] = []
  const add: Add = (kind, sourceId, points, low, high, margin) => {
    if (!points.length) return
    const polygonMm = points.map(round)
    const { minX, minY, maxX, maxY } = bounds(polygonMm)
    const m = Math.ceil(margin)
    const boxMm = { minX: minX - m, minY: minY - m, maxX: maxX + m, maxY: maxY + m,
      minElevationMm: Math.floor(Math.min(low, high)), maxElevationMm: Math.ceil(Math.max(low, high)) }
    result.push({ kind, sourceId, boxMm, ...(points.length > 1 && { polygonMm }) })
  }
  for (const floor of floors) {
    architecture(floor, geology, add)
    paths(floor, geology, add)
    waterfalls(floor, add)
    // Only suspended patch footprints have an underside. A continuous
    // ground paint must never claim the whole talus strip as headroom.
    if (floor.floor.terrainDomain !== 'patches') continue
    const shells = geology.patchShells(floor.floor.id)
    // A coast may face an internal shaft on a narrow neck. Keep its
    // entire aperture free, including where several paints form the rim.
    for (const [, ...holes] of geology.patchOutlines(floor.floor.id)) for (const hole of holes) {
      const rim = hole.flatMap(p => geology.terrainIntervalsAt(floor.floor.id, p, 'host'))
        .find(span => span.bottom === 'floating-rock')
      if (!rim) continue
      const support = floor.terrainAreas.find(a => a.id === rim.bottomEntityId)?.groundSupport
      if (support && (support.mode === 'flat' || support.mode === 'grounded' || support.shell === 'legacy')) continue
      add('island-clearance', rim.bottomEntityId ?? floor.floor.id, hole,
        rim.topElevationMm - (support?.depthMm ?? 16000), rim.topElevationMm + 2200, 150)
    }
    for (const area of floor.terrainAreas) {
      if (shells.get(area.id) !== 'contour') continue
      for (const lower of floors) {
        const level = lower.floor.elevationMm
        if (lower.floor.terrainDomain !== 'continuous' || level >= floor.floor.elevationMm) continue
        add('island-clearance', area.id, area.polygonMm, level, level + 2200, 100)
      }
      for (const band of floor.environment.sky?.lowClouds ?? []) {
        const top = band.baseElevationMm + band.thicknessMm
        if (top < area.elevationMm) add('island-clearance', area.id, area.polygonMm, band.baseElevationMm, top + 300, 100)
      }
    }
  }
  const layers = new Map(floors.map(v => [v.floor.id, v.layers]))
  for (const cave of scene?.excavations ?? view.excavations ?? []) {
    if (isLayerHidden(layers.get(cave.floorId), cave.layerId) || view.audience === 'player' && cave.visibility !== 'public') continue
    const rise = cave.ceiling?.kind === 'arch' ? cave.ceiling.riseMm : 0
    add('cave', cave.id, cave.polygonMm, cave.bottomElevationMm - 300,
      cave.bottomElevationMm + cave.clearHeightMm + rise + 350, 1350)
  }
  for (const e of scene?.enclosures ?? view.enclosures ?? []) {
    if (isLayerHidden(layers.get(e.floorId), e.layerId) || view.audience === 'player' && e.visibility !== 'public') continue
    const { shape, centerMm: p } = e
    const { cos, sin } = propRotationAxes(e.rotationDeg)
    const footprint = shape.kind === 'dome' ? Array.from({ length: 24 }, (_, i) => {
      const angle = i * Math.PI / 12, radius = shape.radiusMm / Math.cos(Math.PI / 24)
      return { x: p.x + radius * Math.cos(angle), y: p.y + radius * Math.sin(angle) }
    }) : rectangle(p, { x: cos, y: sin }, shape.widthMm / 2, (shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) / 2)
    add('building', e.id, footprint, e.baseElevationMm - 300, e.baseElevationMm + shape.heightMm + 350, 350)
  }
  if (view.audience === 'player') {
    const masks = scene?.privacyVolumes ?? view.privacyVolumes ?? []
    for (const mask of masks) add('mask', mask.id, mask.outerMm, mask.bottomElevationMm - 450, mask.topElevationMm + 450, 400)
    // The 2D and 3D projections use different, anonymised identifiers.
    // A single resolved volume can cast 2D masks onto several floors.
    if (!masks.length) for (const floor of floors) {
      for (const mask of floor.privacyMasks) {
        add('mask', mask.id, mask.outerMm, -1_000_000, 1_000_000, 400)
      }
    }
  }
  for (const camera of scene?.cameraViewpoints ?? []) {
    if (view.audience === 'player' && camera.visibility !== 'public') continue
    const eye = camera.positionMm
    add('arrival', camera.id, [eye], eye.elevationMm - 550, eye.elevationMm + 550, 750)
    const p = camera.arrivalFeetMm ?? camera.positionMm
    const dx = camera.targetMm.x - p.x, dy = camera.targetMm.y - p.y
    const reach = Math.min(1, 1700 / (Math.hypot(dx, dy) || 1))
    add('arrival', camera.id, [p, advance(p, { x: dx, y: dy }, reach)], p.elevationMm - 500, p.elevationMm + 2500, 1100)
  }
  return result
}

export function compileRockMassProtection(view: WorldViewV2, scene?: AudienceSceneV2): readonly Volume[] {
  return collect(view, rockScene(view, scene))
}

function horizontal(box: Box) {
  return { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY }
}

// Clip each edge against the padded query rectangle. Expanding the query
// instead of moving vertices out from a centroid preserves concavities and
// works even for degenerate vertical falls (a line segment in plan).
export function protectionIntersectsBox(box: Box, { boxMm: b, polygonMm: polygon }: Volume, padding?: number) {
  if (box.maxElevationMm < b.minElevationMm || box.minElevationMm > b.maxElevationMm ||
      box.maxX < b.minX || box.minX > b.maxX || box.maxY < b.minY || box.minY > b.maxY) return false
  if (!polygon?.length) return true
  // Compilation stores the uniform safety margin in the outer box.
  const margin = padding ?? bounds(polygon).minX - b.minX
  const left = box.minX - margin, right = box.maxX + margin, top = box.minY - margin, bottom = box.maxY + margin
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], c = polygon[(i + 1) % polygon.length]
    if (Math.max(a.x, c.x) < left || Math.min(a.x, c.x) > right || Math.max(a.y, c.y) < top || Math.min(a.y, c.y) > bottom) continue
    if (c.x === a.x || c.y === a.y) return true
    const x0 = (left - a.x) / (c.x - a.x), x1 = (right - a.x) / (c.x - a.x)
    const y0 = (top - a.y) / (c.y - a.y), y1 = (bottom - a.y) / (c.y - a.y)
    if (Math.max(0, Math.min(x0, x1), Math.min(y0, y1)) <= Math.min(1, Math.max(x0, x1), Math.max(y0, y1))) return true
  }
  return polygon.length > 2 && pointInPolygonMm({ x: left, y: top }, polygon as PointMm[])
}

export function createRockMassProtectionIndex(volumes: readonly Volume[]) {
  const index = spatialIndex(volumes.map(volume => ({
    volume, margin: volume.polygonMm?.length ? bounds(volume.polygonMm).minX - volume.boxMm.minX : 0,
  })), item => horizontal(item.volume.boxMm))
  return {
    volumes,
    intersects: (box: Box) => index.search(horizontal(box), v => protectionIntersectsBox(box, v.volume, v.margin)),
    // Intersect each padded footprint with a band along the local rail.
    // Clip long oblique roads to the band before measuring their strike.
    // These cuts guide the search. The whole proxy still has to clear the
    // original polygon and its exact world-axis margin in intersects().
    projectedCuts(origin: PointMm, strike: PointMm, halfWidth: number, halfDepth: number, low: number, high: number) {
      const cuts: { left: number; right: number; low: number; high: number }[] = []
      const normal = { x: -strike.y, y: strike.x }
      const dx = Math.abs(strike.x) * halfWidth + Math.abs(strike.y) * halfDepth
      const dy = Math.abs(strike.y) * halfWidth + Math.abs(strike.x) * halfDepth
      index.search({ x: origin.x - dx, y: origin.y - dy, width: 2 * dx, height: 2 * dy }, ({ volume: { boxMm: b, polygonMm }, margin }) => {
        if (b.minElevationMm > high || b.maxElevationMm < low) return
        const ring = polygonMm ?? [
          { x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY },
        ]
        const pad = margin * (Math.abs(strike.x) + Math.abs(strike.y))
        const reach = halfDepth + pad
        let left = Infinity, right = -Infinity
        let a = difference(ring.at(-1)!, origin)
        for (const p of ring) {
          const end = difference(p, origin)
          const u = dot(a, normal), v = dot(end, normal)
          if (Math.min(u, v) <= reach && Math.max(u, v) >= -reach) {
            const x = dot(a, strike), y = dot(end, strike)
            const lo = u === v ? 0 : (-reach - u) / (v - u), hi = u === v ? 1 : (reach - u) / (v - u)
            const first = mix(x, y, Math.max(0, Math.min(lo, hi)))
            const last = mix(x, y, Math.min(1, Math.max(lo, hi)))
            left = Math.min(left, first, last)
            right = Math.max(right, first, last)
          }
          a = end
        }
        if (left - pad <= halfWidth && right + pad >= -halfWidth) {
          cuts.push({ left: left - pad, right: right + pad, low: b.minElevationMm, high: b.maxElevationMm })
        }
      })
      return cuts
    },
    // An exact list of vertical cuts for a proposed strip of cladding.
    // Use the same padded polygons as the final whole-box check.
    cuts(box: Box) {
      const cuts: Box[] = []
      index.search(horizontal(box), v => {
        if (protectionIntersectsBox(box, v.volume, v.margin)) cuts.push(v.volume.boxMm)
      })
      return cuts.sort((a, b) => a.minElevationMm - b.minElevationMm)
    },
  }
}

export type RockMassProtectionIndex = ReturnType<typeof createRockMassProtectionIndex>
const byScene = new WeakMap<AudienceSceneV2, RockMassProtectionIndex>()

/** The supported audience projection is immutable and shared by host floors. */
export function rockProtectionIndex(view: WorldViewV2, scene?: AudienceSceneV2) {
  const projection = rockScene(view, scene)
  const cached = projection && byScene.get(projection)
  if (cached) return cached
  const index = createRockMassProtectionIndex(collect(view, projection))
  if (projection) byScene.set(projection, index)
  return index
}
