import {
  isLayerHidden, type AudienceSceneV2, type Id, type PointMm, type SolidIntervalV2,
  type TerrainHeightfieldV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { advance, dot, mixPoint, pointBounds, spatialIndex, unit } from './fluid-geometry.js'
import { slopeGroundSampler, type GeologyV2 } from './geology.js'
import { decodeHeightfieldRle } from './heightfield.js'
import { hasSteepHeightfieldHost, SLOPE_RELIEF_MM, SLOPE_SEED, slopeRiseSquared } from './rock-mass-eligibility.js'
import type { RockMassProtectionIndex } from './rock-mass-protection.js'
import {
  ROCK_DEG, rockBeddingField, rockClamp, rockHash, rockNoise, rockProxyBox,
  type RockAttempt, type RockCandidate, type RockSeat, type RockSizeMm,
} from './rock-mass-shared.js'
import type { RockMassArchetype } from './rock-mass-types.js'
import { ROCK_SHAPE_CONTRACTS } from './rock-shape-contract.js'
import { finishTerrain } from './steps.js'

const grow = Math.tan(33 * ROCK_DEG)
const halfWindow = 7500
type Ground = (p: PointMm, normal?: boolean) =>
  Pick<SolidIntervalV2, 'topElevationMm' | 'bottomElevationMm' | 'topNormal' | 'entityId'> | undefined
interface Dip extends WorldPointMm {
  down: PointMm
  grade: number
  hostId: Id
}

function exposedGround(view: WorldViewV2, geology: GeologyV2): Ground {
  const id = view.floor.id
  const ground = new Set(view.terrainAreas.filter(a => a.floorId === id && a.kind === 'ground' && !a.townSurface
    && (view.audience !== 'player' || a.visibility === 'public') && !isLayerHidden(view.layers, a.layerId)).map(a => a.id))
  const sample = slopeGroundSampler(geology, id)
  return (p, normal) => {
    // The highest exposed span owns the surface, even in a column with
    // tunnels or an overhang. An escarpment apron can itself be 'ground'.
    const s = sample(p, normal)
    if (s && (s.entityId === undefined || ground.has(s.entityId))) return s
  }
}

function dipAt(ground: Ground, floorId: Id, p: PointMm): Dip | undefined {
  const s = ground(p)
  const n = s?.topNormal
  if (!s || !n || n.z <= 0) return
  const grade = Math.hypot(n.x, n.y) / n.z
  if (grade >= grow) return { x: p.x, y: p.y, elevationMm: s.topElevationMm,
    down: unit(n), grade, hostId: s.entityId ?? floorId }
}

// Flood from steep, exposed seeds only. A 33-degree shoulder can continue
// a run, but cannot start one or connect through a completely covered cell.
function* steepCells(hf: TerrainHeightfieldV2, floorId: Id, ground: Ground, sea: number) {
  const { cols, rows, originMm, cellSizeMm: cell } = hf
  const z = decodeHeightfieldRle(hf)
  const cells: (Dip | undefined)[] = new Array(z.length)
  const active = new Uint8Array(z.length)
  const queue: number[] = []
  const minRise = (grow * cell) ** 2
  let probes = 0
  for (let y = 0; y < rows - 1; y++) for (let x = 0; x < cols - 1; x++) {
    const i = y * cols + x, a = z[i], d = z[i + cols + 1]
    const upper = slopeRiseSquared(a, z[i + 1], d), lower = slopeRiseSquared(a, z[i + cols], d)
    if (Math.max(upper, lower) < minRise) continue
    if (++probes % 128 === 0) yield
    // Try the steeper triangle first. Its neighbour can still be exposed
    // when a cut, patch of water or authored cliff covers this side.
    for (const top of [upper >= lower, upper < lower]) {
      if ((top ? upper : lower) < minRise) continue
      const p = { x: originMm.x + cell * (x + (top ? 2 : 1) / 3), y: originMm.y + cell * (y + (top ? 1 : 2) / 3) }
      const dip = dipAt(ground, floorId, p)
      if (!dip || dip.elevationMm <= sea) continue
      if (!cells[i] || cells[i].grade < dip.grade) cells[i] = dip
      if (dip.grade >= SLOPE_SEED) {
        active[i] = 1
        queue.push(i)
        break
      }
    }
  }
  // The unused last column separates consecutive rows.
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head]
    for (const j of [i - 1, i + 1, i - cols, i + cols]) {
      if (!active[j] && cells[j]) {
        active[j] = 1
        queue.push(j)
      }
    }
  }
  return cells.filter((dip, i): dip is Dip => !!dip && !!active[i])
}

// Traverse the actual affine pieces along the fall line, stopping at the
// first bench, reversal, change of owner or waterline. Include exact grid
// crossings so a 3 m face still measures 3 m with a coarse brush.
function profile(dip: Dip, hf: TerrainHeightfieldV2, ground: Ground, floorId: Id, sea: number) {
  const { originMm, cellSizeMm: cell } = hf
  function trace(sign: number) {
    const points: WorldPointMm[] = []
    const dx = sign * dip.down.x, dy = sign * dip.down.y
    function crossing(x: number, v: number) {
      if (Math.abs(v) < 1e-8) return Infinity
      const next = v > 0 ? Math.floor(x / cell + 1e-7) + 1 : Math.ceil(x / cell - 1e-7) - 1
      return (next * cell - x) / v
    }
    let last: WorldPointMm = dip
    let distance = 0
    while (distance < halfWindow) {
      const x = last.x - originMm.x, y = last.y - originMm.y
      // The A-D diagonals are exactly the lines x - y = k * cell.
      const step = Math.min(crossing(x, dx), crossing(y, dy), crossing(x - y, dx - dy), halfWindow - distance)
      const p = advance(dip, dip.down, sign * (distance + step))
      const s = ground(p, false)
      if (!s || (s.entityId ?? floorId) !== dip.hostId) break
      const drop = (last.elevationMm - s.topElevationMm) * sign
      if (drop < grow * step - 1e-5) break
      if (s.topElevationMm <= sea) {
        points.push({ ...mixPoint(last, p, (last.elevationMm - sea) / drop), elevationMm: sea })
        break
      }
      last = { ...p, elevationMm: s.topElevationMm }
      points.push(last)
      distance += step
    }
    return points
  }

  const line = [...trace(1).reverse(), dip, ...trace(-1)]
  const foot = line[0], relief = line.at(-1)!.elevationMm - foot.elevationMm
  if (relief < SLOPE_RELIEF_MM - 1e-5) return
  function at(fraction: number) {
    const level = foot.elevationMm + relief * fraction
    const i = line.findIndex(p => p.elevationMm >= level)
    const a = line[i - 1], b = line[i]
    return { ...mixPoint(a, b, (level - a.elevationMm) / (b.elevationMm - a.elevationMm)), elevationMm: level }
  }
  return { dip, foot, relief, center: at(.5), at }
}

type Profile = NonNullable<ReturnType<typeof profile>>

function* stations(hf: TerrainHeightfieldV2, floorId: Id, ground: Ground, sea: number, scale: number) {
  // Reduce dense brush grids to local representatives before tracing.
  const samples = new Map<string, Dip>()
  const bin = 1200 * scale
  for (const dip of yield* steepCells(hf, floorId, ground, sea)) {
    const key = Math.floor(dip.x / bin) + ':' + Math.floor(dip.y / bin)
    const previous = samples.get(key)
    if (!previous || dip.grade > previous.grade) samples.set(key, dip)
  }
  type Station = Profile & { spacing: number; score: number }
  const runs: Station[] = []
  let profiles = 0
  for (const dip of samples.values()) {
    if (++profiles % 32 === 0) yield
    const run = profile(dip, hf, ground, floorId, sea)
    if (!run) continue
    const spacing = rockClamp(4200 + .08 * run.relief, 4500, 6600) * scale
    // Phase the joints along the dominant strike axis, in world space.
    // A component's bounding box would change on every extension.
    const strike = Math.abs(dip.down.y) > Math.abs(dip.down.x) ? run.center.x : run.center.y
    const phase = Math.cos(2 * Math.PI * strike / spacing)
    const score = Math.atan(dip.grade) + .5 * Math.min(1, run.relief / 14000) + .2 * phase
    runs.push({ ...run, spacing, score })
  }

  // Select local maxima in bounded rounds. Sequential greedy placement
  // would allow one edit to shift every subsequent bay on a long ridge.
  const selected: Station[] = []
  let pending = runs
  for (let pass = 0; pass < 3 && pending.length; pass++) {
    yield
    const index = spatialIndex(pending, r => pointBounds(r.center))
    const best = pending.filter(a => !index.search(pointBounds(a.center, 6600 * scale), b => {
      if (a === b || !near(a, b)) return false
      return b.score > a.score || b.score === a.score && (b.dip.x < a.dip.x || b.dip.x === a.dip.x && b.dip.y < a.dip.y)
    }))
    selected.push(...best)
    const taken = spatialIndex(best, r => pointBounds(r.center))
    pending = pending.filter(a => !taken.search(pointBounds(a.center, 6600 * scale), b => near(a, b)))
  }
  return selected

  function near(a: Station, b: Station) {
    // Adjacent facets can wrap a convex prow more tightly than a planar wall.
    const alignment = dot(a.dip.down, b.dip.down)
    const radius = Math.min(a.spacing, b.spacing) * (alignment > .77 ? .81 : alignment > -.2 ? .54 : .29)
    return Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y) < radius
  }
}

// Transform the contract's *interior* samples with the same YXZ rotation
// as the sculpture. A proxy touching terrain at one corner is insufficient.
function anchored(ground: Ground, host: Id, floorId: Id, seat: RockSeat, roll: number,
  archetype: RockMassArchetype, size: RockSizeMm) {
  const { point, yaw, pitch } = seat
  const [w, d, h] = size
  const shape = ROCK_SHAPE_CONTRACTS[archetype]
  const c = Math.cos(yaw), s = Math.sin(yaw), u = Math.cos(roll), v = Math.sin(roll)
  const co = Math.cos(pitch), si = Math.sin(pitch)
  function depth(x: number, y: number, z: number) {
    const strike = u * w * x - v * h * y, rise = v * w * x + u * h * y
    const outward = co * d * z + si * rise
    const sample = ground({ x: point.x + c * strike + s * outward, y: point.y - s * strike + c * outward }, false)
    const level = point.elevationMm + co * rise - si * d * z
    if (!sample || (sample.entityId ?? floorId) !== host || level <= sample.bottomElevationMm) return NaN
    return sample.topElevationMm - level
  }
  if (!shape.rootContacts.every(([x, y, z]) => depth(x, y, z) >= 25)) return false
  if (archetype === 'talus-boulder') return depth(0, shape.crownY * .7, 0) < -80
  // Check the upper rear at full depth for narrow ridges, and the rear
  // perimeter near the bevels for daylight around a convex spur.
  return depth(0, 0, 0) > 0 && depth(0, 0, shape.frontZ * .75) < -80
    && depth(0, 0, shape.rearZ) > 0 && depth(0, .45 * shape.span[1], shape.rearZ) > 0
    && [0, -.44, .44].every(x => [0, .45, -.45].every(y => depth(x, shape.span[1] * y, shape.rearZ * .88) > 0))
}

function fitRib(size: RockSizeMm, attempt: RockAttempt, liftMm: number) {
  const [w, d, h] = size
  // Keep the course tall when the clear strip beside a flight is narrow.
  for (const scale of [1, .78, .55, .49, .37, .28]) {
    const slim: RockSizeMm = [w * scale, d * scale * (scale >= .55 ? 1 : .7), h * (.18 + .82 * scale)]
    const shift = Math.min(1200, w * (.34 - scale * .13))
    for (const slide of [0, shift / 2, -shift / 2, shift, -shift]) for (const lift of [0, liftMm]) {
      for (const inset of [.11, .22, .04]) {
        const rock = attempt(slim, { slide, lift, insetMm: inset * slim[1] })
        if (rock) return [rock]
      }
    }
  }
  return []
}

function dress(run: Profile & { spacing: number }, view: WorldViewV2, ground: Ground,
  protection: RockMassProtectionIndex, out: RockCandidate[]) {
  const { dip, center, relief, spacing } = run
  const { hostId } = dip, floorId = view.floor.id
  const x = Math.round(center.x), y = Math.round(center.y)
  const bay = 'rock:' + floorId + ':slope:' + hostId + ':' + x + ':' + y
  const bedding = rockHash(view.environment.landscape?.seed ?? 0, floorId, hostId)
  const field = rockBeddingField(center, bedding)
  const key = rockHash(bedding, x, y)
  const tiers = relief >= 14500 ? 3 : relief >= 7500 ? 2 : 1
  const sea = view.environment.globalWaterLevelMm ?? -Infinity

  function slot(anchor: PointMm, archetype: RockMassArchetype, size: RockSizeMm, tier: number, seed: number) {
    const toe = archetype === 'talus-boulder'
    const slope = dipAt(ground, floorId, anchor)
    if (!toe && (!slope || slope.hostId !== hostId || dot(dip.down, slope.down) < .5)) return
    const down = slope?.down ?? dip.down, across = { x: down.y, y: -down.x }
    // Many retries differ only in burial or dimensions. Reuse only the
    // sampled face, never the previous rock's root or protection result.
    const faces = new Map<string, Dip | undefined>()
    function displaced(slide: number, lift: number) {
      if (!lift && !slide) return slope
      const key = slide + ':' + lift
      if (!faces.has(key)) {
        const fraction = (tier + .5) / tiers + lift / relief
        if (fraction <= 0 || fraction >= 1) return
        const start = lift ? run.at(fraction) : anchor
        faces.set(key, dipAt(ground, floorId, advance(start, across, slide)))
      }
      return faces.get(key)
    }
    out.push({
      id: bay + ':' + tier, bay, hostId, floorId, hostKind: toe ? 'talus' : 'heightfield',
      seed, field, archetype, size, priority: toe ? 2 : 0,
      seat(dimensions, { slide = 0, lift = 0, insetMm = dimensions[1] * .11 }) {
        let seat: RockSeat
        let face: Dip | undefined
        if (toe) {
          const p = advance(anchor, across, slide)
          const s = ground(p)
          if (!s || (s.entityId ?? floorId) !== hostId || !s.topNormal || s.topNormal.z < .96
            || s.topElevationMm <= sea || Math.abs(s.topElevationMm - run.foot.elevationMm) > 450) return
          seat = { point: { x: Math.round(p.x), y: Math.round(p.y), elevationMm: Math.round(s.topElevationMm + .05 * dimensions[2]) },
            pitch: 0, yaw: Math.atan2(down.x, down.y) }
        } else {
          face = displaced(slide, lift)
          if (!slope || !face || face.hostId !== hostId || dot(face.down, down) < .7 || face.elevationMm <= sea
            || Math.abs(face.elevationMm - slope.elevationMm) > relief / tiers * .42) return
          const yaw = Math.atan2(face.down.x, face.down.y)
          const pitch = rockClamp(Math.atan(face.grade) - Math.PI / 2, -55 * ROCK_DEG, -5 * ROCK_DEG)
          // Inset along -Z of the tilted frame to bury the back without
          // sliding the visible face toward the crest or foot.
          const root = advance(face, face.down, -insetMm * Math.cos(pitch))
          const point = { x: Math.round(root.x), y: Math.round(root.y),
            elevationMm: Math.round(face.elevationMm + insetMm * Math.sin(pitch)) }
          seat = { point, pitch, yaw }
        }
        if (protection.intersects(rockProxyBox(seat.point, dimensions, [seat.pitch, seat.yaw, field.roll]))) return
        if (!anchored(ground, hostId, floorId, seat, field.roll, archetype, dimensions)) return
        if (face && !profile(face, view.floor.heightfield!, ground, floorId, sea)) return
        return seat
      },
      placeCustom(attempt) {
        if (!toe) return fitRib(size, attempt, relief / tiers * (tier >= tiers / 2 ? -.37 : .37))
        const stone = attempt(size)
        return stone ? [stone] : []
      },
    })
  }

  for (let j = 0; j < tiers; j++) {
    const seed = rockHash(key, j)
    const anchor = run.at((j + .5 + (rockNoise(seed, 1) - .5) * .08) / tiers)
    const form = rockNoise(seed, 2)
    const kind = form < .16 ? 'sedimentary-pillar' : form < .46 ? 'weathered-shoulder' : 'fissured-block'
    const width = spacing * (1.02 + .22 * rockNoise(seed, 3))
    const depth = Math.min(width * .55, 1750 + .11 * relief)
    const height = relief / tiers * (1.2 + .13 * rockNoise(seed, 4)) / Math.sin(Math.atan(dip.grade))
    slot(anchor, kind, [width, depth, height / ROCK_SHAPE_CONTRACTS[kind].span[1]], j, seed)
  }
  if (rockNoise(key, 5) < .28) {
    const p = advance(run.foot, dip.down, 1300)
    const w = 1400 + 1100 * rockNoise(key, 6)
    slot(p, 'talus-boulder', [w, w * .8, w * .74], -1, rockHash(key, 'toe'))
  }
}

/** Collect structural outcrops on exposed continuous terrain, before the shared floor budget is allocated. */
export function collectSlopeRockCandidates(...args: Parameters<typeof slopeRockSteps>) {
  finishTerrain(slopeRockSteps(...args))
}

export function* slopeRockSteps(
  view: WorldViewV2,
  geology: GeologyV2,
  out: RockCandidate[],
  scale: number,
  protection: RockMassProtectionIndex,
  _scene?: AudienceSceneV2,
): Generator<void> {
  if (!hasSteepHeightfieldHost(view)) return
  if (geology.audience !== undefined && geology.audience !== view.audience
    || geology.sourceId !== undefined && geology.sourceId !== view.sourceId) return
  const ground = exposedGround(view, geology)
  const sea = view.environment.globalWaterLevelMm ?? -Infinity
  for (const run of yield* stations(view.floor.heightfield!, view.floor.id, ground, sea, scale)) {
    dress(run, view, ground, protection, out)
  }
}
