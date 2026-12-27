import {
  compileEnclosures, createEscarpmentProfile, escarpmentMeshStations, getFluidSurfaceElevationMm, isLayerHidden,
  pointInPolygonMm, pointInResolvedMask, propJointFootprintsMm, propRotationAxes, resolveBuildingProfile, resolveFluidSettings,
  type Audience, type AudienceSceneV2, type BoundsMm, type Id, type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import { prepareCavity } from './excavation.js'
import { advance, clamp01, mix, mixPoint } from './fluid-geometry.js'
import { compileGeology, geologyForView, slopeGroundSampler, type GeologyV2 } from './geology.js'
import { decodeHeightfieldRle } from './heightfield.js'
import { areaBiome } from './natural-contacts.js'
import { effectiveBridgeDeck, terrainPathSpans } from './provider.js'
import { contactFootprint, contactRaster, perimeterDistance, segmentDistance, segmentParameter, type ContactRaster } from './rock-contact-raster.js'
import { SLOPE_SEED, slopeRiseSquared } from './rock-mass-eligibility.js'
import type { RockMassPlanV3 } from './rock-mass-types.js'
import { rockActualCrownMm, rockActualToeMm, rockPhysicalSizeMm } from './rock-shape-contract.js'

export type RockContactLayerKind = 'toe' | 'pigment' | 'moisture' | 'shelter'

export interface RockContactElevationRangeMm {
  readonly minMm: number
  readonly spanMm: number
}

export interface RockContactOptionsV3 {
  readonly quality?: 'high' | 'balanced'
  readonly maxDimension?: number
  readonly maxBytes?: number
}

/**
 * Pure L1 audience-filtered elevation-conditioned rock contact & moisture raster.
 * Layer packing (RGBA8, non-mipmapped):
 *  - toe:      R=heightHi, G=heightLo, B=horizontalProximity, A=validity/coverage
 *  - pigment:  R=sedimentR, G=sedimentG, B=sedimentB, A=contactPressure
 *  - moisture: R=lowerElev, G=upperElev, B=peakElev, A=maxWetness
 *  - shelter:  R=lowerElev, G=upperElev, B=contactOcclusion, A=rainShelter
 */
export interface RockContactFieldV3 {
  readonly sourceId: Id
  readonly floorId: Id
  readonly audience: Audience
  readonly boundsMm: BoundsMm
  readonly width: number
  readonly height: number
  readonly layerOrder: readonly RockContactLayerKind[]
  readonly layerCount: number
  /** Concatenated RGBA8 bytes for all active layers in `layerOrder` order (width * height * 4 * layerCount). */
  readonly pixels: Uint8Array
  readonly byteLength: number
  readonly toeRangeMm: RockContactElevationRangeMm
  readonly moistureRangeMm: RockContactElevationRangeMm
  readonly shelterRangeMm: RockContactElevationRangeMm
  readonly hasToe: boolean
  readonly hasPigment: boolean
  readonly hasMoisture: boolean
  readonly hasShelter: boolean
  readonly signature: string
}

function visible(view: WorldViewV2, item: { layerId?: Id; visibility?: string }) {
  return !isLayerHidden(view.layers, item.layerId) && (view.audience !== 'player' || item.visibility !== 'gm')
}

function contactPrivacy(view: WorldViewV2, scene?: AudienceSceneV2) {
  if (view.audience !== 'player') return () => false
  const floors = scene ? [...scene.floors, view] : [view]
  const volumes = [...new Set([...(scene?.privacyVolumes ?? []), ...floors.flatMap(v => v.privacyVolumes ?? [])])]
  const masks = [...new Set(floors.flatMap(v => v.privacyMasks))]
  if (!volumes.length && !masks.length) return () => false
  const regions = [
    ...volumes.map(mask => ({ mask, top: mask.topElevationMm, bottom: mask.bottomElevationMm })),
    ...masks.map(mask => ({ mask, top: Infinity, bottom: -Infinity })),
  ].map(({ mask, top, bottom }) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const p of mask.outerMm) {
      minX = Math.min(minX, p.x)
      minY = Math.min(minY, p.y)
      maxX = Math.max(maxX, p.x)
      maxY = Math.max(maxY, p.y)
    }
    return { mask, minX, minY, maxX, maxY, top, bottom }
  })
  return (p: PointMm, low: number, high: number) => {
    for (const { mask, minX, minY, maxX, maxY, top, bottom } of regions) {
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY || low > top || high < bottom) continue
      if (pointInResolvedMask(mask, p)) return true
    }
    return false
  }
}

function toes(raster: ContactRaster, view: WorldViewV2, geology: GeologyV2, plan?: RockMassPlanV3) {
  const { floor: { id, heightfield: hf } } = view
  const valid = new Set<Id>([id])
  const biomes = new Map<Id, ReturnType<typeof areaBiome>>()
  for (const a of view.terrainAreas) {
    if (a.kind !== 'ground' || a.floorId !== id || !visible(view, a) || a.townSurface) continue
    valid.add(a.id)
    if (a.priority > 0 && !a.polygonMm.some(p => raster.masked(p, a.elevationMm, a.elevationMm))) biomes.set(a.id, areaBiome(a))
  }
  const intervals = (p: PointMm) => geology.terrainIntervalsAt(id, p, 'excavated')
  // Many adjoining rails, sculpted pillars and scree footprints overlap.
  // Query a given excavated column at most once per rasterization.
  const columns: ReturnType<typeof intervals>[] = []
  const column = (i: number, p: PointMm) => columns[i / 4] ??= intervals(p)
  const pad = Math.min(180, Math.max(raster.dx, raster.dy) * .55)
  // Find the actual lower support of this face. In a re-entrant column the
  // exterior top can be many metres above the bench beneath the overhang.
  function edge(a: PointMm, b: PointMm, za: number, zb: number, pressure: number, slope = false) {
    if (raster.masked(a, za, za + 350) || raster.masked(b, zb, zb + 350)) return
    const reach = 500 + 1500 * pressure
    raster.visit([a, b], reach + pad, (i, p) => {
      const t = segmentParameter(p, a, b), q = mixPoint(a, b, t)
      const distance = Math.hypot(p.x - q.x, p.y - q.y)
      if (!raster.toeProximity(i, distance, pressure)) return
      const z = mix(za, zb, t)
      if (raster.masked(q, z, z + 350)) return
      const support = column(i, p).find(s => Math.abs(s.topElevationMm - z) < 200 + distance * .72 &&
        (s.top === 'ground' || s.top === 'excavation-floor' || s.top === 'rock') && (s.topNormal?.z ?? 1) > .68)
      if (!support && (distance > pad || slope)) return
      // Padding fills the nearest boundary texel only. Keep true distances
      // so it cannot widen the 80–250 mm shadow on the exposed ground.
      raster.deposit(i, p, support?.topElevationMm ?? z, distance, pressure,
        support?.entityId ? biomes.get(support.entityId) : undefined)
    })
  }
  for (const cliff of view.escarpments ?? []) {
    if (!visible(view, cliff) || cliff.floorId !== id || !cliff.stations.length || cliff.guideMm.length < 2) continue
    valid.add(cliff.id)
    const profile = createEscarpmentProfile(cliff)
    const stations = escarpmentMeshStations(profile, cliff.stations)
    for (let j = 1; j < stations.length; j++) {
      const a = profile.at(stations[j - 1]), b = profile.at(stations[j])
      const start = advance(a.pointMm, a.outward, a.offsetMm), end = advance(b.pointMm, b.outward, b.offsetMm)
      const pressure = clamp01((a.topElevationMm - a.bottomElevationMm) / 12000)
      const steps = Math.max(1, Math.ceil((stations[j] - stations[j - 1]) / 700))
      for (let k = 0; k < steps; k++) {
        const t = (k + .5) / steps, base = mixPoint(start, end, t)
        const z = mix(a.bottomElevationMm, b.bottomElevationMm, t)
        const probe = advance(base, mixPoint(a.outward, b.outward, t), -180)
        // Don't trace a phantom foot across the mouth of an excavated gate.
        if (raster.masked(probe, z, z + 320) ||
          !intervals(probe).some(s => s.bottomElevationMm <= z + 320 && s.topElevationMm >= z + 320)) continue
        edge(mixPoint(start, end, k / steps), mixPoint(start, end, (k + 1) / steps),
          mix(a.bottomElevationMm, b.bottomElevationMm, k / steps), mix(a.bottomElevationMm, b.bottomElevationMm, (k + 1) / steps),
          Math.max(.28, pressure))
      }
    }
  }
  if (hf && view.floor.terrainDomain !== 'patches') {
    // Test downhill exits of the same two affine triangles as the planner.
    // A diagonal break can be steep even if neither grid edge alone is.
    const { cols, rows, cellSizeMm: step, originMm } = hf, z = decodeHeightfieldRle(hf)
    const threshold = (step * SLOPE_SEED) ** 2
    const point = (k: number) => ({ x: originMm.x + k % cols * step, y: originMm.y + Math.floor(k / cols) * step })
    const ground = slopeGroundSampler(geology, id)
    const exposed = (p: PointMm) => {
      const s = ground(p)
      if (s && (!s.entityId || valid.has(s.entityId))) return s
    }
    const exit = (a: number, b: number, fall: number) => {
      if (fall <= 0) return
      const start = point(a), end = point(b), mid = mixPoint(start, end, .5)
      const length = Math.hypot(end.x - start.x, end.y - start.y)
      const out = { x: (end.y - start.y) / length, y: (start.x - end.x) / length }
      const p = advance(mid, out, Math.min(30, step / 5))
      const bench = exposed(p)
      const n = bench?.topNormal
      if (!bench || !n || n.z < .84) return
      const face = exposed(advance(mid, out, -Math.min(30, step / 5)))
      if (!face || (face.topNormal?.z ?? 1) > .8) return
      const level = (q: PointMm) => bench.topElevationMm - ((q.x - p.x) * n.x + (q.y - p.y) * n.y) / n.z
      edge(start, end, level(start), level(end), .68, true)
    }
    for (let y = 0; y + 1 < rows; y++) for (let x = 0; x + 1 < cols; x++) {
      const a = x + y * cols, b = a + 1, c = a + cols, d = c + 1
      if (slopeRiseSquared(z[a], z[b], z[d]) >= threshold) {
        exit(a, b, z[d] - z[b])
        exit(b, d, z[a] - z[b])
        exit(d, a, 2 * z[b] - z[a] - z[d])
      }
      if (slopeRiseSquared(z[a], z[c], z[d]) >= threshold) {
        exit(a, d, 2 * z[c] - z[a] - z[d])
        exit(d, c, z[a] - z[c])
        exit(c, a, z[d] - z[c])
      }
    }
  }
  for (const rock of plan?.instances ?? []) {
    const { archetype, positionMm: p, rotationRad: [pitch, yaw, roll], scaleM: [w, d, h] } = rock
    const owner = rock.hostId.startsWith(id + '|') ? rock.hostId.slice(id.length + 1) : rock.hostId
    if (rock.floorId !== id || !valid.has(owner) || rock.hostKind === 'floating-island') continue
    const size = [w * 1000, d * 1000, h * 1000] as const
    const [width, depth, height] = rockPhysicalSizeMm(archetype, size)
    const low = p.elevationMm + rockActualToeMm(archetype, size, pitch, roll)
    const high = p.elevationMm + rockActualCrownMm(archetype, size, pitch, roll)
    if (raster.masked(p, low, high)) continue
    const sin = Math.sin(yaw), cos = Math.cos(yaw), tiltX = Math.sin(roll), tiltY = Math.sin(pitch)
    const pressure = Math.max(.035, clamp01(Math.min(width, depth) / 4300))
    const reach = 500 + 1500 * pressure
    const radius = Math.max(width, depth) * .5
    raster.visit([p], radius + reach, (i, q) => {
      const x = q.x - p.x, y = q.y - p.y
      const u = x * cos - y * sin, v = x * sin + y * cos
      const r = Math.hypot(u * 2 / width, v * 2 / depth)
      const length = Math.hypot(x, y)
      // Even the widest horizontal slice cannot improve the current
      // interval if its best possible proximity is already covered.
      if (!raster.toeProximity(i, r > 1 ? length * (1 - 1 / r) : 0, pressure)) return
      for (const s of column(i, q)) {
        const z = s.topElevationMm
        if (z < low - 45 || z > high - 20 || s.top !== 'ground' && s.top !== 'excavation-floor' ||
          (s.topNormal?.z ?? 1) < .58) continue
        // A horizontal slice through a tilted, half-buried stone. Narrow the
        // footprint near either extremum instead of projecting the proxy box.
        const dy = z - p.elevationMm - u * tiltX + v * tiltY
        const scale = Math.sqrt(Math.max(0, 1 - (2 * dy / height) ** 2))
        if (!scale && Math.abs(dy) > height / 2 + 45) continue
        const distance = r ? Math.max(0, length * (1 - scale / r)) : 0
        raster.deposit(i, q, z, distance, pressure, s.entityId ? biomes.get(s.entityId) : undefined)
      }
    })
  }
  return column
}

function waterfall(raster: ContactRaster, lip: PointMm[], top: number, bottom: number, offset = { x: 0, y: 0 }) {
  const drop = top - bottom
  const landing = (p: PointMm) => advance(p, offset, 1)
  if (drop <= 0 || lip.some(p => raster.masked(p, top - 100, top + 100)
    || raster.masked(landing(p), bottom - 100, bottom + 100))) return
  const speed = Math.hypot(offset.x, offset.y)
  // Invert the quadratic drop at each elevation and keep the actual
  // width of the translated lip. Reuse the offsets for every column.
  // Every slice of a vertical sheet has the same footprint. Its two
  // endpoints alone supply the full interval and the same maximum.
  const slices = Math.min(128, Math.max(1, Math.ceil(drop / 300), Math.ceil(speed / 200)))
  const trajectory = Array.from({ length: speed ? slices + 1 : 2 }, (_, k) => {
    const z = top - drop * (speed ? k : k * slices) / slices
    const tau = Math.sqrt(clamp01((top - z) / drop))
    return { z, dx: tau * offset.x, dy: tau * offset.y }
  })
  const spray = Math.min(1500, 650 + drop * .03)
  for (let j = 1; j < lip.length; j++) {
    const a = lip[j - 1], b = lip[j], endA = landing(a), endB = landing(b)
    const impact = Math.min(2500, 1000 + .045 * drop + .12 * Math.hypot(a.x - b.x, a.y - b.y))
    const pad = spray + 1e-5
    const left = Math.min(a.x, b.x) - pad, right = Math.max(a.x, b.x) + pad
    const front = Math.min(a.y, b.y) - pad, back = Math.max(a.y, b.y) + pad
    raster.visit([a, b, endA, endB], Math.max(2000, impact), (i, p) => {
      const lipWet = .98 * clamp01(1 - segmentDistance(p, a, b) / 2000)
      const splash = .94 * clamp01(1 - segmentDistance(p, endA, endB) / impact)
      let low = Infinity, high = -Infinity, peak = top, strength = 0
      for (const { z, dx, dy } of trajectory) {
        const x = p.x - dx, y = p.y - dy
        if (x < left || x > right || y < front || y > back) continue
        const amount = clamp01(1 - segmentDistance({ x, y }, a, b) / spray)
        if (!amount) continue
        low = Math.min(low, z)
        high = Math.max(high, z)
        if (amount > strength) { strength = amount; peak = z }
      }
      // At a vertical fall lip, sheet and impact occupy a single connected
      // interval. A stronger lip must not erase the entire suspended sheet.
      strength *= .85
      const atLip = high >= top - 330, atImpact = low <= bottom + 330
      if (atLip && atImpact) peak = (low + high) / 2
      if (strength) raster.wet(i, p, low - (atImpact ? 500 : 330), high + (atLip ? 700 : 330), peak,
        Math.max(strength, atLip ? lipWet : 0, atImpact ? splash : 0), true)
      if (!atLip && lipWet) raster.wet(i, p, top - 1550, top + 700, top, lipWet)
      if (!atImpact && splash) raster.wet(i, p, bottom - 500, bottom + 1350, bottom, splash)
    })
  }
}

function moisture(raster: ContactRaster, view: WorldViewV2, floors: readonly WorldViewV2[], scene?: AudienceSceneV2) {
  const ocean = view.environment.globalWaterLevelMm
  if (ocean !== undefined) {
    const low = ocean - 850, high = ocean + 850
    const enclosures = (scene?.enclosures ?? view.enclosures ?? []).filter(e => {
      // Every contact ray spans the same waterline band. Omit chambers
      // wholly above or below it once, before sampling thousands of pixels.
      if (!e.sealMedium || e.baseElevationMm > high || e.baseElevationMm + e.shape.heightMm < low) return false
      const source = scene ? floors.find(f => f.floor.id === e.floorId) : view
      return source && visible(source, e) &&
        !raster.masked(e.centerMm, e.baseElevationMm, e.baseElevationMm + e.shape.heightMm)
    })
    const field = compileEnclosures(enclosures, ocean)
    const { x, y, width, height } = view.boundsMm
    raster.visit([{ x, y }, { x: x + width, y: y + height }], 0, (i, p) => {
      if (enclosures.length && (field.mediumAt({ ...p, elevationMm: ocean - 1 }) !== 'water' ||
        field.mediumIntervals({ ...p, elevationMm: low }, { ...p, elevationMm: high })
          .some(part => part.medium === 'sealed-air'))) return
      raster.wet(i, p, low, high, ocean, .82)
    })
  }
  function shore(ring: PointMm[], holes: PointMm[][], level: number) {
    if (ring.length < 3 || ring.some(p => raster.masked(p, level, level))) return
    const distance = contactFootprint(ring, 1500)
    raster.visit(ring, 1500, (i, p) => {
      const hole = holes.find(h => pointInPolygonMm(p, h))
      const d = hole ? perimeterDistance(p, hole, 1500) : distance(p)
      if (d < 1500) raster.wet(i, p, level - 620, level + 760, level, 1 - d / 1500)
    })
  }
  for (const floor of floors) {
    const local = floor.floor.id === view.floor.id
    const sources = new Map(floor.terrainAreas.filter(a => {
      if (a.kind !== 'water' || a.floorId !== floor.floor.id || !visible(floor, a) ||
        resolveFluidSettings(a).liquid !== 'water') return false
      const level = getFluidSurfaceElevationMm(floor, a)
      return !a.polygonMm.some(p => raster.masked(p, level, level))
    }).map(a => [a.id, a]))
    if (local) {
      const regions = floor.derivedRelations?.waterRegions
      if (regions) {
        for (const region of regions) {
          if (region.liquid !== 'water' || !region.sourceIds.length || !region.sourceIds.every(id => sources.has(id))) continue
          for (const polygon of region.polygons) shore(polygon.outerMm, polygon.holesMm, region.surfaceElevationMm)
        }
      } else for (const area of sources.values()) shore(area.polygonMm, [], getFluidSurfaceElevationMm(floor, area))
      for (const fall of floor.derivedRelations?.falls ?? []) {
        if (fall.floorId !== floor.floor.id || fall.liquid !== 'water' || !sources.has(fall.highSourceId) ||
          !sources.has(fall.lowSourceId) || fall.pointsMm.some(p => raster.masked(p, fall.bottomElevationMm, fall.topElevationMm))) continue
        for (const polygon of fall.foamPolygons) shore(polygon.outerMm, polygon.holesMm, fall.bottomElevationMm)
        waterfall(raster, fall.pointsMm, fall.topElevationMm, fall.bottomElevationMm)
      }
    }
    for (const spill of floor.spills ?? []) {
      if (spill.sourceFloorId !== floor.floor.id || !sources.has(spill.sourceAreaId) ||
        !local && spill.landingFloorId !== view.floor.id ||
        spill.landingFloorId && scene && !floors.some(f => f.floor.id === spill.landingFloorId)) continue
      waterfall(raster, spill.edgeMm, spill.sourceElevationMm, spill.landingElevationMm, spill.landingOffsetMm)
    }
  }
}

function architecture(raster: ContactRaster, floor: WorldViewV2, geology: GeologyV2) {
  const buildings = new Map(floor.buildings.filter(b => visible(floor, b)).map(b => [b.id, b]))
  const owner = new Map(floor.buildings.flatMap(b => b.roomIds.map(id => [id,b.id] as const)))
  const rooms = new Set<Id>()
  function panel(polygon: PointMm[], low: number, high: number, roof: number, eaves = 0) {
    if (polygon.length < 3 || polygon.some(p => raster.masked(p, low, high))) return
    const distance = contactFootprint(polygon, Math.max(430, 520 + eaves) + 1)
    raster.visit(polygon, 520 + eaves, (i, p) => {
      const d = distance(p)
      const occlusion = .78 * clamp01(1 - d / 430)
      const cover = roof * clamp01(1 - (d - eaves) / 520)
      if (cover || occlusion) raster.shade(i, p, low, high, occlusion, cover)
    })
  }
  for (const room of floor.rooms) {
    const buildingId = room.buildingId ?? owner.get(room.id)
    if (!visible(floor, room) || buildingId && !buildings.has(buildingId)) continue
    const building = buildings.get(buildingId ?? '')
    const profile = resolveBuildingProfile(building, room)
    const roof = room.frontage?.roof ?? building?.roof
    const top = room.elevationMm + profile.storeys * profile.storeyHeightMm + 160
    if (room.polygonMm.some(p => raster.masked(p, room.elevationMm - 400, top))) continue
    rooms.add(room.id)
    panel(room.polygonMm, room.elevationMm - 400, top,
      roof?.style === 'none' ? .22 : .94, roof?.overhangMm)
  }
  for (const foundation of floor.derivedRelations?.foundations ?? []) {
    if (!rooms.has(foundation.roomId)) continue
    for (const { startMm: a, endMm: b, bottomElevationMm: low, topElevationMm: high } of foundation.segments) {
      if (raster.masked(a, low, high) || raster.masked(b, low, high)) continue
      raster.visit([a, b], 350, (i, p) => {
        const weight = clamp01(1 - segmentDistance(p, a, b) / 350)
        if (weight) raster.shade(i, p, low - 80, high + 80, .86 * weight, .27 * weight)
      })
    }
  }
  for (const wall of floor.walls) {
    if (!visible(floor, wall) || wall.roomIds.length && wall.roomIds.every(id => !rooms.has(id))) continue
    const { startMm: a, endMm: b, elevationMm: z, thicknessMm, heightMm } = wall
    if (raster.masked(a, z, z + heightMm) || raster.masked(b, z, z + heightMm)) continue
    const length = Math.hypot(a.x - b.x, a.y - b.y)
    raster.visit([a, b], 480 + thicknessMm / 2, (i, p) => {
      const t = segmentParameter(p, a, b)
      const d = Math.max(0, segmentDistance(p, a, b, t) - thicknessMm / 2)
      if (d >= 480) return
      const along = t * length
      const gap = wall.openings.find(o => (!o.secret || o.revealed || floor.audience === 'gm') &&
        Math.abs(along - o.centerOffsetMm) < o.widthMm / 2)
      const low = gap ? z + gap.sillMm + gap.heightMm : z - 150
      if (low < z + heightMm) raster.shade(i, p, low, z + heightMm + 100, 1 - d / 480, .34 * (1 - d / 480))
    })
  }
  for (const prop of floor.props) {
    if (!visible(floor, prop) || prop.roomId && !rooms.has(prop.roomId) || prop.growth) continue
    const { positionMm: p, sizeMm, scale = 1 } = prop
    const w = sizeMm.width * scale / 2, d = sizeMm.depth * scale / 2
    const height = sizeMm.height * scale
    if (Math.max(w, d, height) < 320) continue
    const z = prop.roomId || prop.mount || prop.pinnedMount || prop.spaceId ? prop.elevationMm :
      (geology.groundAt(floor.floor.id, p, prop.spaceId, prop.supportElevationMm) ?? floor.floor.elevationMm)
      + prop.elevationMm - floor.floor.elevationMm
    if (raster.masked(p, z, z + height)) continue
    const { cos, sin } = propRotationAxes(prop.rotationDeg)
    const rings = prop.joint ? propJointFootprintsMm(prop) : [[[-w, -d], [w, -d], [w, d], [-w, d]].map(([x, y]) =>
      ({ x: p.x + x * cos - y * sin, y: p.y + x * sin + y * cos }))]
    for (const ring of rings) panel(ring, z - Math.min(1200, Math.max(w, d) * .46), z + height + 120, .78)
  }
  for (const path of floor.paths) {
    if (!visible(floor, path) || path.kind === 'road' || path.centerlineMm.length < 2) continue
    const ground = (p: PointMm) => geology.groundAt(floor.floor.id, p, path.spaceId, path.supportElevationMm)
    const bridge = effectiveBridgeDeck(floor, path, ground)
    for (const { centerMm: p, topMm: top, widthMm } of bridge?.piers ?? []) {
      const bottom = ground(p)
      if (bottom === undefined || bottom >= top || raster.masked(p, bottom, top)) continue
      raster.visit([p], widthMm / 2 + 300, (i, q) => {
        const w = clamp01(1 - (Math.hypot(q.x - p.x, q.y - p.y) - widthMm / 2) / 300)
        if (w) raster.shade(i, q, bottom - 80, top + 80, w, .44 * w)
      })
    }
    for (const span of terrainPathSpans(path, bridge)) {
      const { start, end, startHeightMm: a, endHeightMm: b } = span
      const points = [start.left, start.right, end.right, end.left]
      if (points.some(p => raster.masked(p, Math.min(a, b), Math.max(a, b)))) continue
      raster.visit(points, 400, (i, p) => {
        const d = pointInPolygonMm(p, points) ? 0 : perimeterDistance(p, points, 400)
        const deck = mix(a, b, segmentParameter(p, start.center, end.center))
        if (d < 400) raster.shade(i, p, deck - 900, deck + 160, .71 * (1 - d / 400), 1 - d / 400)
      })
    }
  }
}

export function compileRockContacts(
  view: WorldViewV2,
  scene?: AudienceSceneV2,
  geology?: GeologyV2,
  plan?: RockMassPlanV3,
  options: RockContactOptionsV3 = {},
): RockContactFieldV3 | undefined {
  const { sourceId, audience, floor: { id } } = view
  const matches = (item: { sourceId?: Id; audience?: Audience }) => item.sourceId === sourceId && item.audience === audience
  if (scene && (!matches(scene) || !scene.floors.every(matches) || !scene.floors.some(v => v.floor.id === id)) ||
    geology && !matches(geology) || plan && (plan.audience !== audience || plan.floorId !== id ||
      'sourceId' in plan && plan.sourceId !== sourceId)) throw new Error('岩面接触数据与工程、楼层或受众不符。')
  if (audience === 'player' && view.floor.visibility === 'gm') return
  const floors = (scene?.floors ?? [view]).map(v => v.floor.id === id ? view : v)
    .filter(v => audience !== 'player' || v.floor.visibility !== 'gm')
  const raster = contactRaster(view, options, contactPrivacy(view, scene))
  if (!raster) return
  const field = geology ?? (scene ? compileGeology(scene) : geologyForView(view))
  const column = toes(raster, view, field, plan)
  moisture(raster, view, floors, scene)
  for (const floor of floors) architecture(raster, floor, field)
  for (const cut of scene?.excavations ?? view.excavations ?? []) {
    const source = scene ? floors.find(f => f.floor.id === cut.floorId) : view
    if (!source || cut.terrainFloorId !== id || !visible(source, cut)) continue
    const cavity = prepareCavity(cut)
    const low = cut.bottomElevationMm
    if (cut.polygonMm.some(p => raster.masked(p, low, cavity.top(p)))) continue
    raster.visit(cut.polygonMm, 280, (i, p) => {
      const inside = cavity.ring.contains(p), depth = perimeterDistance(p, cut.polygonMm)
      if (!inside && depth >= 280) return
      const high = cavity.top(p)
      const spans = column(i, p)
      const roof = spans.some(s => s.bottomEntityId === cut.id)
      const floor = spans.some(s => s.entityId === cut.id && s.top === 'excavation-floor')
      if (!roof && !floor) return
      if (floor) raster.deposit(i, p, low, depth, .39)
      const shelter = (inside ? .42 + .58 * clamp01(depth / 2400) : .42 * (1 - depth / 280)) * (roof ? 1 : .4)
      raster.shade(i, p, low - 120, high + 120, .78 * shelter, shelter)
    })
  }
  return raster.finish()
}
