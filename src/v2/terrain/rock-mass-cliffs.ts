import {
  escarpmentMeshStations, isLayerHidden, measureFluidCenterlineMm,
  type AudienceSceneV2, type EscarpmentV2, type TerrainExcavationV2, type WorldViewV2,
} from '@sceneweave/core'
import { prepareCavity } from './excavation.js'
import { advance, difference, dot, mix } from './fluid-geometry.js'
import type { GeologyV2 } from './geology.js'
import { cliffRail, fitCourse, fitPanels, railPoint, rise, visibleMouthAccent, type CliffBay, type CliffCourse, type CliffWindow } from './rock-mass-fit.js'
import type { RockMassProtectionIndex } from './rock-mass-protection.js'
import {
  ROCK_DEG, rockBeddingField, rockClamp, rockHash, rockNoise, rockShallowDip, type RockCandidate, type RockSizeMm,
} from './rock-mass-shared.js'
import type { RockMassArchetype } from './rock-mass-types.js'
import { rockNominalHeightForPhysicalRatio } from './rock-shape-contract.js'

function cliffSpacing(h: number) {
  if (h < 8000) return 2800 + h * .15
  if (h < 18000) return 4000 + (h - 8000) * .22
  return Math.min(8200, 6200 + (h - 18000) * .055)
}

type Rail = ReturnType<typeof cliffRail>
interface Brow extends CliffWindow {
  part: string
  allowChip: boolean
  shoulder: CliffWindow
}

// Locate the original exterior in this column. The actual seeded face
// can be hundreds of millimetres either side of the authored rail.
function exteriorAt(cliff: EscarpmentV2, geology: GeologyV2, row: ReturnType<Rail['at']>, z: number,
  cavity: ReturnType<typeof prepareCavity>) {
  const p = railPoint(row, z)
  const at = (d: number) => advance(p, row.outward, d)
  const host = (d: number) => geology.terrainIntervalsAt(cliff.floorId, at(d), 'host')
    .find(span => span.bottomElevationMm < z && z < span.topElevationMm)
  let rear = -1200, front = 1200
  const solid = host(rear)
  if (!solid || (solid.topCliffId !== cliff.id && solid.bottomCliffId !== cliff.id) || host(front)) return false
  while (front - rear > 2) {
    const mid = (front + rear) / 2
    if (host(mid)) rear = mid
    else front = mid
  }
  return cavity.ring.contains(at(rear)) && cavity.ring.contains(at(front)) &&
    !geology.terrainIntervalsAt(cliff.floorId, at(rear), 'excavated')
      .some(span => span.bottomElevationMm < z && z < span.topElevationMm)
}

// Intersect the exterior rail with the actual cut polygon. A tunnel behind
// the wall or an authored portal must never attract a second entrance.
function caveBrows(cliff: EscarpmentV2, rail: Rail, geology: GeologyV2, protection: RockMassProtectionIndex,
  cuts: readonly TerrainExcavationV2[]) {
  const brows: Brow[] = []
  const stations = escarpmentMeshStations(rail.profile, cliff.stations)
  for (const cut of cuts) {
    if (cut.terrainFloorId !== cliff.floorId || cut.visibility !== 'public' ||
      cut.entranceFrame && cut.entranceFrame !== 'none') continue
    const volume = protection.volumes.find(v => v.kind === 'cave' && v.sourceId === cut.id)
    if (!volume) continue
    const cavity = prepareCavity(cut)
    const z = cut.bottomElevationMm + cut.clearHeightMm * .72
    const mouths: { left: number; right: number }[] = []
    for (let j = 1; j < stations.length; j++) {
      const a = stations[j - 1], b = stations[j]
      const [span] = measureFluidCenterlineMm([railPoint(rail.at(a), z), railPoint(rail.at(b), z)])
      if (!span) continue
      const edges = [0, span.lengthMm]
      cavity.ring.cuts(span, d => { if (d > 0 && d < span.lengthMm) edges.push(d) })
      edges.sort((u, v) => u - v)
      for (let k = 1; k < edges.length; k++) {
        const left = mix(a, b, edges[k - 1] / span.lengthMm), right = mix(a, b, edges[k] / span.lengthMm)
        const row = rail.at((left + right) / 2), p = railPoint(row, z)
        if (z <= row.bottomElevationMm || z >= row.topElevationMm || !cavity.ring.contains(p)) continue
        if (!exteriorAt(cliff, geology, row, z, cavity)) continue
        const previous = mouths.at(-1)
        if (previous && left - previous.right < 1) previous.right = right
        else mouths.push({ left, right })
      }
    }
    for (const { left, right } of mouths) {
      const span = right - left
      if (span < 1200) continue
      const box = volume.boxMm, low = box.maxElevationMm
      const key = rockHash(cliff.seed!, Math.round(left), Math.round(right), low)
      // Leave the apex broken. Follow the relative spring-to-crown rise
      // on each shoulder while staying above the full protected arch.
      const split = .38 + .22 * rockNoise(key, 0)
      const windows = span < 5400 ? [[left, right]] :
        [[left, left + span * (split - .06)], [left + span * (split + .06), right]]
      for (const [i, [l, r]] of windows.entries()) {
        const row = rail.at((l + r) / 2)
        const spring = cut.bottomElevationMm + cut.clearHeightMm
        const arch = cavity.top(railPoint(row, low)) - spring
        const height = rockClamp((r - l) * (.43 + .25 * rockNoise(key, i + 1)) + .32 * arch, 1200, 4600)
        const high = Math.min(row.topElevationMm, low + height)
        // When a roof or another cave closes the space above a shoulder,
        // try a short return beyond the protected jamb on that side.
        const edge = i ? right : left, axis = rail.strike(edge)
        const offsets = [box.minX, box.maxX].flatMap(x => [box.minY, box.maxY].map(y =>
          dot(difference({ x, y }, railPoint(rail.at(edge), spring)), axis)))
        const side = edge + (i ? Math.max(...offsets) : Math.min(...offsets))
        const width = Math.min(3600, span * .32)
        const shoulder = { left: i ? side : side - width, right: i ? side + width : side,
          low: spring - Math.min(2400, .40 * cut.clearHeightMm), high: Math.min(row.topElevationMm, spring + arch + 900) }
        const part = ':mouth:' + Math.round(l) + ':' + low
        if (!brows.some(b => b.part === part)) brows.push({ left: l, right: r, low, high, part,
          allowChip: i === key % windows.length, shoulder })
      }
    }
  }
  return brows
}

function cliffCandidates(cliff: EscarpmentV2, geology: GeologyV2, out: RockCandidate[], scale: number,
  protection: RockMassProtectionIndex, cuts: readonly TerrainExcavationV2[]) {
  if (cliff.seed === undefined || !cliff.stations.length || cliff.guideMm.length < 2) return
  const rail = cliffRail(cliff, geology)
  const { length, at } = rail
  const { id: hostId, floorId, seed } = cliff
  const brows = caveBrows(cliff, rail, geology, protection, cuts)
  const stepAt = (s: number) => Math.max(cliffSpacing(rise(at(s))) * scale, length / 160)
  for (let start = 0, column = 0; start < length; column++) {
    const spacing = stepAt(start + stepAt(start) / 2)
    const end = length - start < spacing * 1.35 ? length : start + spacing
    const mid = (start + end) / 2, span = end - start
    const sample = at(mid), h = rise(sample)
    const terminal = !cliff.closed && (start === 0 || end === length)
    const coverage: CliffBay = { left: start, right: end, filled: [] }
    const localBrows = brows.filter(b => (b.left + b.right) / 2 >= start && (b.left + b.right) / 2 < end)
    start = end
    if (h < 950 || span < 300) continue
    const x = Math.round(sample.pointMm.x), y = Math.round(sample.pointMm.y)
    const key = rockHash(seed, x, y)
    const rand = (channel: number) => rockNoise(key, channel)
    const bay = 'rock:' + floorId + ':cliff:' + hostId + ':' + x + ':' + y + ':'
    const field = rockBeddingField(sample.pointMm, seed)
    const k = Math.min(1, h / 17500)
    // A single fracture family spans several columns. Alternate exposed
    // and recessed courses within it, with a stronger break at the fault.
    const family = rockHash(seed, Math.floor((column + (seed & 1)) / 3))
    const dip = (rockNoise(family, 0) - .5) * 7
    const fault = (column + seed) % 3 === 0
    const width = (channel: number) => Math.max(spacing, span) * (1.57 + .23 * rand(channel))
    const tiers = rockClamp(Math.ceil(h / 13000), 1, 3)
    const projecting = fault || sample.overhangMm > 550 || tiers < 3
    let browAllocated = false
    function slot(n: number, archetype: RockMassArchetype, priority: RockCandidate['priority'],
      level: number, stagger: number, size: RockSizeMm, run = 0) {
      const station = mid + stagger * span
      const variant = rockHash(key, n)
      const row = at(station), local = rise(row)
      const slip = field.throwMm * Math.min(.38, local / 42000)
      const elevation = rockClamp(row.bottomElevationMm + level * local + slip,
        row.bottomElevationMm + Math.min(.49 * local, size[2] * .45), row.topElevationMm - size[2] * .40)
      const recessed = (column + n + (seed & 1)) % 3 === 1
      const course: CliffCourse = {
        station, elevation, size, archetype,
        roll: terminal ? rockShallowDip(field.roll) : field.roll,
        turn: (dip + (rockNoise(variant, 6) - .5) * (fault ? 4 : 2)) * ROCK_DEG * (terminal ? .25 : 1),
        relief: (recessed ? -.14 : fault ? .10 : .015) + .05 * (rockNoise(variant, 5) - .5),
      }
      const base = { id: bay + n, bay, hostId, floorId, seed: variant, field, archetype, size, priority }
      if (run) {
        out.push({ ...base, hostKind: 'talus',
          seat(dimensions, { slide = 0 }) {
            const s = station + slide
            if (!cliff.closed && (s < 0 || s > length)) return
            const { pointMm: origin, outward, offsetMm, bottomElevationMm: foot } = at(s)
            const p = advance(origin, outward, offsetMm + run)
            const yaw = Math.atan2(outward.x, outward.y) + (rockNoise(variant, 3) - .5) * 1.2
            const pitch = 6 * ROCK_DEG
            if (rail.terminalShift(s, p, dimensions, [pitch, yaw, field.roll], archetype)) return
            const ground = geology.terrainIntervalsAt(floorId, p, 'excavated').find(span =>
              span.topElevationMm <= foot + Math.max(900, run * 1.5) && span.topElevationMm >= foot - 2000)
            if (!ground) return
            return { point: { ...p, elevationMm: ground.topElevationMm + dimensions[2] * .17 }, yaw, pitch }
          },
        })
        return
      }
      const mouthSlot = priority === 1 && !browAllocated && (!projecting || archetype === 'overhang-brow')
      if (mouthSlot) browAllocated = true
      out.push({ ...base, hostKind: 'escarpment',
        seat: (dimensions, fit) => rail.seat(course, dimensions, fit),
        placeCustom(attempt) {
          // A mouth uses the bay's existing secondary slot. Adding a cut
          // cannot add a budget request or change the station spacing.
          if (mouthSlot && localBrows.length) {
            const pieces = localBrows.flatMap(b => {
              const window = (box: CliffWindow) => ({ ...box, left: box.left - station, right: box.right - station })
              const brow = fitPanels(rail, { ...course, archetype: 'overhang-brow' }, protection, attempt,
                window(b), b.part, { allowChip: b.allowChip })
              if (brow.length) return brow
              return fitPanels(rail, { ...course, archetype: 'weathered-shoulder' }, protection, attempt, window(b.shoulder), b.part)
            })
            // Filter after selection. Even [] is a final result, never a request for a replacement course.
            if (pieces.length) return pieces.filter(visibleMouthAccent)
          }
          const pieces = fitCourse(rail, course, protection, attempt, coverage)
          // The first result owns a reserved slot. Additional pieces
          // compete for spare capacity and cannot promise coverage.
          if (priority === 0 && pieces.length) coverage.filled.push(pieces[0])
          return pieces
        },
      })
    }

    for (let j = 0; j < tiers; j++) {
      const stagger = (tiers === 1 ? 0 : j % 2 ? .23 : -.23) + .06 * (rand(j) - .5)
      const type = (column + j + seed) % 2 ? 'sedimentary-pillar' : 'fissured-block'
      // At a cap the inset course grows inward to keep the stagger and
      // still cover the end. Both widths are clipped by the same plane.
      const inset = tiers > 1 && (end === length ? !(j % 2) : j % 2)
      const w = terminal ? spacing * (inset ? 2.43 : 1.57) : width(10 + j)
      slot(j, type, 0, (j + .5) / tiers, stagger,
        [w, (3800 + 2150 * rand(15 + j)) * k, h / tiers * (1.25 + .10 * rand(20 + j))])
    }
    slot(3, 'weathered-shoulder', 0, .978, .12, [width(23), (4300 + 1800 * rand(24)) * k, Math.min(h * .24, 3900 + 1750 * rand(25))])
    // Keep the *physical* thickness through every shortening and retry.
    for (let j = 0; h >= 4200 && j < tiers; j++) {
      if ((column + j) % (fault ? 2 : 3)) continue
      const ratio = .32 + .085 * rand(36 + j)
      const w = Math.min(width(30 + j), h * .27 / rockNominalHeightForPhysicalRatio('fault-ledge', 1, ratio))
      slot(4 + j, 'fault-ledge', 1, (.68 + j * .78) / tiers, j % 2 ? -.11 : .21,
        [w, Math.min(w * .60, k * (4700 + 1250 * rand(33 + j))), Math.ceil(rockNominalHeightForPhysicalRatio('fault-ledge', w, ratio))])
    }
    if (projecting) slot(7, 'overhang-brow', 1, .76 + .08 * rand(40), -.16,
      [width(41) * (fault ? 1 : .74), k * (fault || sample.overhangMm > 550 ? 6100 : 3400), k * (3500 + 1550 * rand(43))])

    // Coarse fall at the toe grades out to two broken fans of loose scree.
    const stones = Math.min(5, Math.ceil(span / (scale * 2650)))
    for (let j = 0; j < stones; j++) {
      const shift = (j + .5) / stones - .5
      const r = (n: number) => rockNoise(rockHash(key, j), 50 + n)
      const block = Math.min(1, h / 9500)
      slot(10 + j * 2, 'talus-boulder', 2, 0, shift, [block * (2300 + 1550 * r(0)), block * (1850 + 1300 * r(1)),
        block * (1800 + 1900 * r(2))], 1150 + 1100 * r(3))
      if (h > 12500) slot(11 + j * 2, 'talus-boulder', 2, 0, shift + (r(4) - .5) * .25,
        [1350 + 1200 * r(5), 1100 + 1050 * r(6), 1100 + 1150 * r(7)], 2720 + 1280 * r(8))
    }
    const chips = Math.min(10, Math.ceil(span / (scale * 1050)))
    for (let j = 0; j < chips; j++) for (let band = 0; band < (h > 12500 ? 2 : 1); band++) {
      const n = 100 + j * 2 + band
      const r = (i: number) => rockNoise(rockHash(key, n), i)
      slot(n, 'talus-scree', 3, 0, (j + .2 + .6 * r(0)) / chips - .5,
        [590 + 390 * r(1), 510 + 390 * r(2), 360 + 420 * r(3)], 2080 + 1740 * band + 1720 * r(4))
    }
  }
}

export function collectCliffRockCandidates(view: WorldViewV2, geology: GeologyV2, out: RockCandidate[], scale: number,
  protection: RockMassProtectionIndex, scene?: AudienceSceneV2) {
  for (const cliff of view.escarpments ?? []) {
    if (cliff.floorId !== view.floor.id || isLayerHidden(view.layers, cliff.layerId)
      || view.audience === 'player' && cliff.visibility !== 'public') continue
    if (view.floor.terrainDomain === 'patches' && !view.terrainAreas.some(a =>
      a.kind === 'ground' && a.id === cliff.spaceId && !isLayerHidden(view.layers, a.layerId))) continue
    cliffCandidates(cliff, geology, out, scale, protection, scene?.excavations ?? view.excavations ?? [])
  }
}
