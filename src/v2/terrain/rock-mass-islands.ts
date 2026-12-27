import {
  isLayerHidden, type AudienceSceneV2, type PointMm, type SolidIntervalV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { terrainRange } from './analysis.js'
import { islandContacts } from './excavation.js'
import { advance, difference, fluidRing, unit, type FluidRing } from './fluid-geometry.js'
import { clearanceCeiling, type GeologyV2 } from './geology.js'
import { islandMorphology, type IslandRoot } from './island-morphology.js'
import type { RockMassProtectionIndex } from './rock-mass-protection.js'
import {
  ROCK_DEG, rockBeddingField, rockClamp, rockHash, rockNoise, rockProxyBox, rockShallowDip,
  type RockAttempt, type RockCandidate, type RockFitHint, type RockRotationRad, type RockSizeMm,
} from './rock-mass-shared.js'
import type { RockMassArchetype, RockMassBoxProxyMm, RockMassInstanceV3 } from './rock-mass-types.js'
import {
  ROCK_SHAPE_CONTRACTS, rockActualCrownMm, rockActualToeMm, rockNominalHeightForPhysicalRatio, rockPhysicalSizeMm,
} from './rock-shape-contract.js'

type Morphology = ReturnType<typeof islandMorphology>
type Zone = 'rim' | 'lip' | 'shelf' | 'bed' | 'buttress' | 'keel' | 'repair' | 'shaft'
type Contact = Pick<SolidIntervalV2, 'topElevationMm' | 'bottomElevationMm'>
type Sample = (p: PointMm) => Contact | undefined
type Interval = { low: number; high: number }

// Width/height retries revisit the same seat and crest. Cache misses too.
// The cell hash selects a slot only. Fractions are compared at full precision.
function stationSamples(at: Sample): Sample {
  const slots: { x: number; y: number; span?: Contact }[] = []
  return p => {
    const i = (Math.imul(p.x, 73856093) ^ Math.imul(p.y, 19349663)) & 1023
    const old = slots[i]
    if (old && old.x === p.x && old.y === p.y) return old.span
    const span = at(p)
    slots[i] = { x: p.x, y: p.y, span }
    return span
  }
}

const round = (p: PointMm) => ({ x: Math.round(p.x), y: Math.round(p.y) })
const separation = (p: PointMm, q: PointMm) => Math.hypot(p.x - q.x, p.y - q.y)
const nominal = (rock: RockMassInstanceV3): RockSizeMm =>
  [rock.scaleM[0] * 1000, rock.scaleM[1] * 1000, rock.scaleM[2] * 1000]

// A summit need not be under the centre of the rock. Only query the
// lower triangulation if its high-water mark could affect this footprint.
function clearance(view: WorldViewV2, scene: AudienceSceneV2 | undefined, geology: GeologyV2) {
  const lower = (scene?.floors ?? []).filter(v =>
    v.floor.terrainDomain !== 'none' && v.floor.elevationMm < view.floor.elevationMm).map(v => {
    let high = v.floor.elevationMm + Math.max(0, terrainRange(v.floor.heightfield).max)
    for (const room of v.rooms) high = Math.max(high, room.elevationMm)
    for (const area of v.terrainAreas) high = Math.max(high, area.elevationMm)
    for (const cliff of v.escarpments ?? []) for (const row of cliff.stations) high = Math.max(high, row.topElevationMm)
    return { id: v.floor.id, high }
  })
  return (top: number, depth: number, box: RockMassBoxProxyMm) => {
    let minimum = Math.ceil(top - depth)
    for (const band of view.environment.sky?.lowClouds ?? []) {
      const level = band.baseElevationMm + band.thicknessMm
      if (level < top) minimum = Math.max(minimum, Math.ceil(level + rockClamp(depth * .05, 300, 1000)))
    }
    for (const floor of lower) {
      if (floor.high + 2200 <= minimum) continue
      const bounds = { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY }
      minimum = clearanceCeiling(geology, floor.id, bounds, minimum - 2200) + 2200
    }
    return minimum
  }
}

// Intersect vertical intervals for pairs of actual solid contacts. The
// rotation and the integer centre are identical to the planner's final YXZ
// transform. A corner of the conservative box cannot support a sculpture.
function contacts(at: Sample, p: PointMm, shape: RockMassArchetype, [w, d, h]: RockSizeMm,
  [pitch, yaw, roll]: RockRotationRad) {
  const c = Math.cos(yaw), s = Math.sin(yaw), u = Math.cos(roll), v = Math.sin(roll)
  const co = Math.cos(pitch), si = Math.sin(pitch)
  const bands: Interval[] = []
  for (const [x, y, z] of ROCK_SHAPE_CONTRACTS[shape].rootContacts) {
    const strike = u * w * x - v * h * y, rise = v * w * x + u * h * y
    const outward = co * d * z + si * rise, dz = co * rise - si * d * z
    const span = at({ x: p.x + c * strike + s * outward, y: p.y - s * strike + c * outward })
    if (span) bands.push({ low: Math.ceil(span.bottomElevationMm - dz + 20), high: Math.floor(span.topElevationMm - dz - 20) })
  }
  return bands
}

function fitLevel(box: RockMassBoxProxyMm, protection: RockMassProtectionIndex, contacts: () => Interval[],
  minimum: number, maximum: number, target: number, pad: number) {
  const half = box.maxElevationMm
  if (minimum + 2 * half > maximum) return
  let best: number | undefined
  let bands: Interval[] | undefined
  function gap(bottom: number, top: number) {
    if (bottom + 2 * half > top) return
    // A shaft, landing or waterfall may already occupy the whole vertical
    // interval. Probe the fitted shell only for a gap that can hold a stone.
    bands ??= contacts()
    for (let i = 1; i < bands.length; i++) for (let j = 0; j < i; j++) {
      const low = Math.max(bottom + half, bands[i].low, bands[j].low)
      const high = Math.min(top - half, bands[i].high, bands[j].high)
      if (low > high) continue
      const z = rockClamp(Math.round(target), low, high)
      if (best === undefined || Math.abs(z - target) < Math.abs(best - target)) best = z
    }
  }
  let start = minimum
  for (const cut of protection.cuts({ ...box, minElevationMm: minimum, maxElevationMm: maximum })) {
    gap(start, cut.minElevationMm - pad)
    start = Math.max(start, cut.maxElevationMm + 1)
    if (start > maximum) break
  }
  gap(start, maximum)
  return best
}

interface Station {
  anchor: PointMm
  outward: PointMm
  zone: Zone
  root?: IslandRoot
}

function stations([outer, ...holes]: FluidRing[], field: Morphology, spacing: number, scale: number, shallow: number,
  add: (s: Station) => void) {
  const { radius, inradius, roots, contains, nearest } = field
  const small = radius <= 10000
  for (const root of roots) {
    const outward = unit(difference(nearest(root.point)!.pointMm, root.point))
    add({ anchor: root.point, outward, zone: 'keel', root })
  }
  // Walk arc length. Splitting an authored edge adds no stations. The
  // outer strip has its own anchors and quota, independent of full slabs.
  const count = Math.ceil(outer.lengthMm / spacing)
  const pitch = outer.lengthMm / count
  let edge = 0
  for (let j = 0; j < count * 2; j++) {
    const s = (j + .5) * pitch / 2
    while (edge + 1 < outer.edges.length && outer.edges[edge + 1].distanceMm <= s) edge++
    const { startMm, distanceMm, flow, outward } = outer.edges[edge]
    const coast = advance(startMm, flow, s - distanceMm)
    if (j % 2 === 0) {
      add({ zone: 'rim', anchor: coast, outward })
    } else {
      const anchor = advance(coast, outward, -Math.min(.235 * inradius, spacing * .84))
      if (contains(anchor)) add({ zone: 'shelf', anchor, outward })
    }
    add({ zone: 'lip', anchor: coast, outward })
  }
  // Face into the void, with the contacts on its landward side. Keep
  // both the sculpture and its full collision box out of the aperture.
  for (const ring of holes) for (const edge of ring.edges) {
    const count = Math.ceil(edge.lengthMm / (scale * 1450))
    const outward = { x: -edge.outward.x, y: -edge.outward.y }
    for (let i = 0; i < count; i++) {
      const p = advance(edge.startMm, edge.flow, count > 1 ? i * edge.lengthMm / (count - 1) : edge.lengthMm / 2)
      add({ zone: 'shaft', anchor: advance(p, outward, -1270), outward })
    }
  }
  const { x, y, width, height } = outer.bounds
  const spacingMm = rockClamp(inradius * .235, small ? 2490 : 2850, 4900)
  const step = Math.max((spacingMm + (2000 - spacingMm) * shallow) * scale, Math.sqrt(width * height / 500))
  const dy = step * .86
  for (let j = -Math.floor(height / (2 * dy)); j <= height / (2 * dy); j++) {
    for (let i = -Math.ceil(width / (2 * step)); i <= width / (2 * step); i++) {
      const anchor = { x: x + width / 2 + (i + (j & 1) * .5) * step, y: y + height / 2 + j * dy }
      if (!contains(anchor)) continue
      const edge = nearest(anchor)!
      if (edge.separationMm < Math.min(.21 * inradius, step * 1.2)) continue
      const near = roots.some(r => separation(anchor, r.point) < step * 1.65)
      add({ anchor, outward: unit(difference(edge.pointMm, anchor)), zone: near ? 'buttress' : 'bed' })
    }
  }
}

function dimensions(zone: Zone, shape: RockMassArchetype, rand: (channel: number) => number,
  radius: number, depth: number, spacing: number, scale: number, primary: boolean): RockSizeMm {
  const k = Math.min(1, depth / 4500, radius / 5200)
  if (zone === 'rim') {
    return [spacing * (1.55 + .32 * rand(1)) * k, rockClamp(spacing * (1.46 + .24 * rand(2)), 3800, 8400) * k,
      Math.min(3650, depth * (.161 + .042 * rand(3))) * k]
  }
  if (zone === 'lip') {
    return [Math.min(6800, spacing * (1.28 + .35 * rand(1))) * k, 2150 + 650 * rand(2),
      Math.min(shape === 'overhang-brow' ? 960 : 1650, depth * .15) * (.85 + .15 * rand(3))]
  }
  if (zone === 'keel') {
    const w = Math.min(depth * .76, primary ? rockClamp(radius * .56, 5900, 11900) : rockClamp(radius * .4, 7100, 9400)) * k
    return [w, w * (.91 + .1 * rand(2)), depth * (primary ? .61 : .445) * k]
  }
  if (zone === 'shaft') return [3400 * scale, 2200, Math.min(.31 * depth, 3100)]
  const small = radius <= 10000, shelf = zone === 'shelf'
  const width = shelf ? spacing * (1.25 + .36 * rand(1))
    : rockClamp(radius * (.38 + .13 * rand(1)), small ? 4600 : 7000, 13000) * scale
  const w = Math.min(width * k, depth * (shelf ? .48 : .68))
  const d = shelf ? w * (.74 + .18 * rand(2)) : Math.max(small ? 3650 : 6200, w * (.8 + .14 * rand(2)))
  const h = rockNominalHeightForPhysicalRatio(shape, w, (shelf ? .56 : .63) + .21 * rand(3))
  return [w, Math.min(d, w * 1.1), h]
}

// Preserve the whole shoulder under an obstruction before narrowing it.
// Interior retries keep the vertical cleavage tall even on a short chord.
function placeStation({ zone }: Station, [w, d, h]: RockSizeMm, attempt: RockAttempt) {
  const lip = zone === 'lip', rim = zone === 'rim', root = zone === 'keel'
  const shifts = lip ? [0, 420, -420, 880, -880] : [0, w * .14, -w * .14, w * .27, -w * .27]
  for (const scale of lip ? [1, .78, .53, .34, .21, .155] : [1, .82, .64, .46]) {
    const width = w * scale, depth = lip ? Math.max(1600, d * scale) : rim ? d : d * scale
    for (const slide of shifts) {
      const size: RockSizeMm = [width, depth, h * (root || rim || lip ? Math.sqrt(scale) : scale)]
      const rock = attempt(size, { slide })
      if (rock) return rock
      if (lip) {
        const strip = attempt([width, 1600, size[2] * .85], { slide, wrapMm: 620 })
        if (strip) return strip
      } else if (rim) {
        const slab = attempt([width, depth, size[2] * .76], { slide, wrapMm: 550 })
        if (slab) return slab
      } else if (root) {
        const shorter = attempt([width, depth, size[2] * .75], { slide })
        if (shorter) return shorter
      } else {
        const inset = attempt([width * .81, depth * .76, size[2]], {
          slide, insetMm: Math.min(depth * .24, 1100), lift: -320, archetype: 'fissured-block',
        })
        if (inset) return inset
      }
    }
  }
  // Under a protected crest keep the shoulder and try a shorter block
  // directly under the skirt. Move behind a spill if the edge is blocked.
  if (lip) {
    for (const wrapMm of [975, 620, -950, -1800]) for (const width of [w * .86, w * .61, w * .4, w * .23]) {
      const height = Math.min(1250, width * .48)
      for (const depth of [2400, 1900, 1600, 3300]) {
        const flank = attempt([width, depth, height], { part: ':flank', wrapMm })
        if (flank) return flank
      }
    }
  }
}

// For the inexpensive coverage search use a smaller solid core in the
// rotated physical span. The planner's collision box overestimates cover,
// particularly at a spine's toe and on the outside of a split block.
function covers(rock: RockMassInstanceV3, p: WorldPointMm) {
  const b = rock.proxyMm
  if (p.x < b.minX || p.x > b.maxX || p.y < b.minY || p.y > b.maxY || p.elevationMm < b.minElevationMm) return false
  const [pitch, yaw, roll] = rock.rotationRad
  const [w, d, h] = rockPhysicalSizeMm(rock.archetype, nominal(rock))
  const x = p.x - rock.positionMm.x, y = p.y - rock.positionMm.y, z = p.elevationMm - rock.positionMm.elevationMm
  const strike = x * Math.cos(yaw) - y * Math.sin(yaw), outward = x * Math.sin(yaw) + y * Math.cos(yaw)
  const rise = z * Math.cos(pitch) + outward * Math.sin(pitch)
  const a = (strike * Math.cos(roll) + rise * Math.sin(roll)) / w
  const f = (outward * Math.cos(pitch) - z * Math.sin(pitch)) / d
  const t = (rise * Math.cos(roll) - strike * Math.sin(roll)) / h
  const limit = rock.archetype === 'island-spine' ? .28 : .39
  return Math.abs(a) < limit && Math.abs(f) < limit && t > -.37 && t < .45
}

// Reserve one local repair per patch *before* fitting. At placement time
// flood-fill the clear holes left by the accepted rocks. A protection edit
// cannot consume a repair elsewhere on a capped floor.
function repairStations(outer: FluidRing, field: Morphology, scale: number, at: Sample,
  protection: RockMassProtectionIndex, placed: RockMassInstanceV3[], add: (s: Station, repair: () => PointMm | undefined) => void) {
  const { x, y, width, height } = outer.bounds
  const step = Math.max(field.radius <= 10000 ? 400 : 700, Math.max(width, height) / 90) * scale
  const size = 10 * step
  for (let j = y; j < y + height; j += size) for (let i = x; i < x + width; i += size) {
    const anchor = { x: i + size / 2, y: j + size / 2 }
    if (!field.contains(anchor) && field.distance(anchor) > size * Math.SQRT1_2) continue
    const uncovered = () => {
      const cells = new Map<number, WorldPointMm>()
      // Snapshot only after earlier repairs have been seated. One footprint
      // cull serves all 100 columns without changing their flood-fill order.
      const nearby = placed.filter(({ proxyMm: box }) => box.maxX >= i && box.minX <= i + size &&
        box.maxY >= j && box.minY <= j + size)
      for (let row = 0; row < 10; row++) for (let col = 0; col < 10; col++) {
        const p = { x: i + (col + .5) * step, y: j + (row + .5) * step }
        if (!field.contains(p) || field.distance(p) < field.inradius * .2) continue
        const span = at(p)
        if (!span) continue
        const elevationMm = span.bottomElevationMm, q = { ...p, elevationMm }
        if (!nearby.some(rock => covers(rock, q)) && !protection.intersects({
          minX: p.x, maxX: p.x, minY: p.y, maxY: p.y, minElevationMm: elevationMm, maxElevationMm: elevationMm,
        })) cells.set(row * 11 + col, q)
      }
      let largest: PointMm[] = []
      for (const [key, start] of cells) {
        cells.delete(key)
        const stack = [key], patch = [start]
        while (stack.length) {
          const id = stack.pop()!
          for (const n of [id + 1, id - 1, id + 11, id - 11]) {
            const p = cells.get(n)
            if (!p) continue
            cells.delete(n)
            stack.push(n)
            patch.push(p)
          }
        }
        if (patch.length > largest.length) largest = patch
      }
      if (largest.length < 2) return
      const centre = { x: 0, y: 0 }
      for (const p of largest) { centre.x += p.x / largest.length; centre.y += p.y / largest.length }
      return largest.reduce((a, b) => separation(a, centre) <= separation(b, centre) ? a : b)
    }
    add({ zone: 'repair', anchor, outward: { x: 0, y: 1 } }, uncovered)
  }
}

/** The caller owns the global budget and validates every returned placement. */
export function collectIslandRockCandidates(
  view: WorldViewV2, geology: GeologyV2, out: RockCandidate[], scale: number,
  protection: RockMassProtectionIndex, scene?: AudienceSceneV2,
): void {
  if (view.floor.terrainDomain !== 'patches') return
  const floorId = view.floor.id, shells = geology.patchShells(floorId)
  const areas = new Map(view.terrainAreas.filter(a => shells.get(a.id) === 'contour' && !isLayerHidden(view.layers, a.layerId)
    && (view.audience !== 'player' || a.visibility === 'public')).map(a => [a.id, a]))
  const minimumAt = clearance(view, scene, geology)
  const contact = islandContacts.get(geology)?.get(floorId)
  const host = contact ?? ((p: PointMm) => geology.terrainIntervalsAt(floorId, p, 'host').find(s => s.bottom === 'floating-rock'))
  for (const outline of geology.patchOutlines(floorId)) {
    const rings = outline.map(fluidRing), [outer, ...holes] = rings
    const inside = (p: PointMm) => outer.contains(p) && !holes.some(h => h.contains(p))
    let first
    for (const edge of outer.edges) {
      const mid = advance(edge.startMm, edge.flow, edge.lengthMm / 2)
      const p = advance(mid, edge.outward, -25)
      if (inside(p) && (first = host(p))) break
    }
    if (!first) continue
    const owner = first.bottomEntityId, hostId = owner ?? floorId
    const area = owner ? areas.get(owner) : undefined
    if (owner ? !area : geology.sculptedShell(floorId) !== 'contour') continue
    const support = area?.groundSupport
    if (support && support.mode !== 'auto' && support.mode !== 'floating') continue
    const seed = support?.seed ?? 0
    const field = islandMorphology(rings, seed)
    const { radius } = field
    const authored = support?.depthMm ?? rockClamp(radius * .65, 2500, 16000)
    if (Math.min(authored / 4500, radius / 5200) < .12) continue
    const spacing = Math.max(rockClamp(radius * .225, 3100, 6100) * scale, outer.lengthMm / 130)
    const sample: Sample = p => {
      if (!field.contains(p)) return
      const span = host(p)
      if (span?.bottomEntityId === owner) return span
    }
    const sameHost = stationSamples(sample)
    const solid: Sample = contact ? sample : p => field.contains(p) ? geology.terrainIntervalsAt(floorId, p, 'excavated')
      .find(s => s.bottom === 'floating-rock' && s.bottomEntityId === owner) : undefined
    // The shell preserves its legacy deepest safe station. A broad paint
    // perforated by a shaft can have much less bearing rock than its area
    // suggests. Use that same support to scale the local massif.
    const summit = field.roots.length && sameHost(field.roots[0].point)
    const depth = summit ? Math.min(authored, (summit.topElevationMm - summit.bottomElevationMm) / .76) : authored
    const shallow = field.shallowness(authored)
    const placed: RockMassInstanceV3[] = []
    let primary: { tip: number; available: number } | undefined

    function add(station: Station, repair?: () => PointMm | undefined) {
      const { zone, root } = station
      let { anchor, outward } = station
      const { x, y } = round(anchor)
      const key = rockHash(seed, x, y, zone), rand = (i: number) => rockNoise(key, i)
      const bedding = rockBeddingField(anchor, seed, true)
      const rim = zone === 'rim', lip = zone === 'lip', coast = rim || lip
      const dominant = !!root && root.fraction > .9
      // Match the sculpted crown's high side to the bedding direction.
      // The full shoulder can stay well buried beneath the outer collar.
      let shape: RockMassArchetype = 'fissured-block'
      if (root) shape = 'island-spine'
      else if (rim) shape = rand(4) < .52 ? 'weathered-shoulder' : rand(5) < .65 ? 'overhang-brow' : 'fault-ledge'
      else if (lip && bedding.roll > 0) shape = 'overhang-brow'
      const size = dimensions(zone, shape, rand, radius, depth, spacing, scale, dominant)
      const pitch = (coast ? -.6 : root || zone === 'shaft' ? 0 : -5 - rand(7) * 8) * ROCK_DEG
      const roll = coast || zone === 'shaft' ? Math.sign(bedding.roll) * (2.03 + .44 * rand(6)) * ROCK_DEG
        : root ? rockShallowDip(bedding.roll) : bedding.roll
      const id = 'rock:' + floorId + ':island:' + hostId + ':' + x + ':' + y + ':' + zone
      const defaultWrap = lip ? 570 + 300 * rand(9) : 770 + 330 * rand(9)
      const crownOffset = 70 + 15 * rand(11)
      const turn = coast || zone === 'shaft' ? 0 : (rand(8) - .5) * .24

      function seat(dimensions: RockSizeMm, fit: RockFitHint) {
        const { slide = 0, lift = 0, insetMm = 0, archetype = shape } = fit
        const wrap = fit.wrapMm ?? defaultWrap
        const inset = coast ? Math.max(50, dimensions[1] * ROCK_SHAPE_CONTRACTS[archetype].frontZ - wrap) : insetMm
        const strike = { x: outward.y, y: -outward.x }
        const p = round(advance(advance(anchor, strike, slide), outward, -inset))
        const span = sameHost(p)
        if (!span || span.topElevationMm - span.bottomElevationMm < 140) return
        const yaw = Math.atan2(outward.x, outward.y) + turn
        const rotation: RockRotationRad = [pitch, yaw, roll]
        const box = rockProxyBox({ ...p, elevationMm: 0 }, dimensions, rotation)
        const top = span.topElevationMm
        const crest = lip && !fit.part ? sameHost(advance(p, outward, inset - 25))?.topElevationMm : top
        if (crest === undefined) return
        const maximum = Math.floor(top + 1e-6) - (lip ? 5 : 60)
        const half = box.maxElevationMm
        const shallowest = Math.ceil(top - depth)
        if (shallowest + 2 * half > maximum) return
        const crown = coast ? rockActualCrownMm(archetype, dimensions, pitch, roll) : 0
        const contactLimit = fit.part ? 2050 : 110
        if (lip) {
          const high = maximum - half
          if (Math.max(top, crest) - high - crown > contactLimit) return
          // Any seat still touching the lip must cover this common core.
          // Widen the allowed range by one millimetre for rounding. Reject a
          // protected core before fitting the underside or sampling lower decks.
          const low = Math.max(shallowest + half, Math.floor(Math.max(top, crest) - crown - contactLimit) - 1)
          if (high - half <= low + half && protection.intersects({ ...box,
            minElevationMm: high - half, maxElevationMm: low + half })) return
        }
        const minimum = Math.max(shallowest, minimumAt(top, authored, box))
        if (minimum + 2 * half > maximum) return
        const available = top - minimum
        const toe = coast ? 0 : rockActualToeMm(archetype, dimensions, pitch, roll)
        let target: number
        if (coast) {
          target = Math.min(top, crest) - crownOffset - crown
        } else if (root) {
          if (!dominant && !primary) return
          target = (dominant ? top - available * root.fraction :
            primary!.tip + primary!.available * (.985 - root.fraction)) - toe
        } else {
          const { fraction, inward } = field.sample(p)
          // Keep a step between the entire flank and the dominant tip,
          // even on a hill whose summit raises the primary's clearance.
          const limit = primary ? primary.tip + primary.available * .16 : -Infinity
          const drop = Math.min(.77, fraction + shallow * Math.min(.045, inward * .12))
          target = Math.max(limit, top - available * drop + lift) - toe
        }
        if (root && (target - (maximum - half) > available * .028 || minimum + half - target > available * .028)) return
        if (!coast && !root && (maximum - half < target - available * .04 ||
          minimum + half + toe > span.bottomElevationMm - 35)) return
        const elevationMm = fitLevel(box, protection, () => contacts(solid, p, archetype, dimensions, rotation),
          minimum, maximum, target, rim ? 80 : 1)
        if (elevationMm === undefined) return
        if (lip && Math.max(top, crest) - elevationMm - crown > contactLimit) return
        if (root && Math.abs(elevationMm - target) > available * .028) return
        if (!coast && !root && (elevationMm < target - available * .04 || elevationMm + toe > span.bottomElevationMm - 35)) return
        return { point: { ...p, elevationMm }, pitch, yaw, roll, maximum, minimum }
      }

      out.push({
        id, bay: hostId, hostKind: 'floating-island', hostId, floorId, field: bedding, archetype: shape, size,
        seed: key, priority: repair ? 1 : 0, seat,
        placeCustom(attempt) {
          if (repair) {
            const p = repair()
            if (!p) return []
            anchor = p
            outward = unit(difference(field.nearest(p)!.pointMm, p))
          }
          const rock = placeStation(station, size, attempt)
          if (!rock) return []
          if (dominant && !primary) {
            const span = sameHost(rock.positionMm)!
            const tip = rock.positionMm.elevationMm + rockActualToeMm(shape, nominal(rock), pitch, roll)
            primary = { tip, available: Math.min(depth, span.topElevationMm - minimumAt(span.topElevationMm, authored, rock.proxyMm)) }
          }
          placed.push(rock)
          return [rock]
        },
      })
    }
    stations(rings, field, spacing, scale, shallow, add)
    repairStations(outer, field, scale, sameHost, protection, placed, add)
  }
}
