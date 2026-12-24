import {
  createEscarpmentProfile, isLayerHidden, pointInPolygonMm,
  type PointMm, type SolidIntervalV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { terrainRange } from './analysis.js'
import { edgeBiome, type EdgeSite } from './edge-ecology-biome.js'
import { edgeSurfaces } from './edge-ecology-drape.js'
import type {
  EdgeCascadeBranchV3, EdgeCascadeV3, EdgeCushionSectionV3, EdgeEcologyClass, EdgeEcologyInputV3, EdgeEcologyPlanV3,
  EdgePocketV3, EdgeRunoffV3, EdgeShrubV3,
} from './edge-ecology-types.js'
import { advance, clamp01, difference, dot, fluidRing, mix, modulo } from './fluid-geometry.js'
import { compileGeology, geologyForView, type GeologyV2 } from './geology.js'
import { naturalNoise } from './natural-noise.js'
import { terrainAreaOrder } from './provider.js'
import { railPoint } from './rock-mass-fit.js'
import { protectionIntersectsBox, rockProtectionIndex, rockScene, type RockMassProtectionIndex } from './rock-mass-protection.js'
import { rockHash, rockNoise } from './rock-mass-shared.js'
import type { RockMassBoxProxyMm as Box } from './rock-mass-types.js'
import { sourceFloor } from './terrain-projection.js'

type Biome = ReturnType<typeof edgeBiome>
type Surfaces = ReturnType<typeof edgeSurfaces>
type Site = EdgeSite & { tangent: PointMm; seed: number; hostId: string }
type Evidence = NonNullable<ReturnType<Biome['sample']>>
interface Rail {
  length: number
  closed: boolean
  kind: EdgePocketV3['hostKind']
  at(arc: number): Site | undefined
}

const budgets = {
  lush: { width: [1500, 4500], height: [650, 1250], cover: [.50, .65], spacing: 180 },
  dry: { width: [450, 1500], height: [180, 650], cover: [.04, .12], spacing: 500 },
  coastal: { width: [800, 2600], height: [200, 750], cover: [.12, .25], spacing: 340 },
} as const

const round = (p: PointMm) => ({ x: Math.round(p.x), y: Math.round(p.y) })
const center = <T>(a: readonly T[]) => a[Math.floor(a.length / 2)]

function bounds() {
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity,
    minElevationMm: Infinity, maxElevationMm: -Infinity }
  return {
    box,
    add(p: WorldPointMm, dx: number, dy: number, down: number, up: number) {
      box.minX = Math.min(box.minX, Math.floor(p.x - dx))
      box.maxX = Math.max(box.maxX, Math.ceil(p.x + dx))
      box.minY = Math.min(box.minY, Math.floor(p.y - dy))
      box.maxY = Math.max(box.maxY, Math.ceil(p.y + dy))
      box.minElevationMm = Math.min(box.minElevationMm, Math.floor(p.elevationMm - down))
      box.maxElevationMm = Math.max(box.maxElevationMm, Math.ceil(p.elevationMm + up))
      return box
    },
  }
}

// Excavation may leave the original ground intact over a gallery. A lower
// floor of that gallery, or another slab in the column, is not the lip.
export function connectedLip(host: readonly SolidIntervalV2[], visible: readonly SolidIntervalV2[], owner?: string) {
  const patch = host.findLast(s => s.bottom === 'floating-rock' && s.bottomEntityId === owner && s.top === 'ground')
  return patch && visible.findLast(s => s.top === patch.top && s.entityId === patch.entityId &&
    Math.abs(s.topElevationMm - patch.topElevationMm) < .001 &&
    (s.bottom === 'excavation-ceiling' || s.bottom === 'floating-rock' && s.bottomEntityId === owner))
}

function rails(view: WorldViewV2, geology: GeologyV2) {
  const id = view.floor.id
  const visible = (item: { floorId: string; visibility: string; layerId?: string }) =>
    item.floorId === id && !isLayerHidden(view.layers, item.layerId) && (view.audience !== 'player' || item.visibility === 'public')
  const land = view.terrainAreas.filter(a => a.kind === 'ground' && visible(a) &&
    !(a.spaceId && view.excavations?.some(cut => cut.id === a.spaceId))).sort(terrainAreaOrder)
  const areas = new Map(land.map(a => [a.id, a]))
  const column = (p: PointMm) => geology.terrainIntervalsAt(id, p, 'excavated')
  const result: Rail[] = []
  if (view.floor.terrainDomain === 'patches') for (const [points] of geology.patchOutlines(id)) {
    const { lengthMm: length, edges } = fluidRing(points)
    if (length < 3000) continue
    result.push({ length, closed: true, kind: 'floating-island', at(arc) {
      const s = modulo(arc, length)
      const e = edges.findLast(edge => edge.distanceMm <= s)!
      const { flow: tangent, outward } = e
      const coast = advance(e.startMm, tangent, s - e.distanceMm)
      const p = round(advance(coast, outward, -95))
      const host = geology.terrainIntervalsAt(id, p, 'host')
      const base = host.findLast(span => span.bottom === 'floating-rock' && span.top === 'ground')
      if (!base) return
      const owner = base.bottomEntityId, area = areas.get(owner ?? '')
      const support = area?.groundSupport
      if (land.length && !support || support && support.mode !== 'floating' && support.mode !== 'auto') return
      const paint = areas.get(base.entityId ?? '') ?? area
      const local = paint?.groundSupport
      if (local && 'rootDensity' in local && local.rootDensity === 0 || support?.rootDensity === 0) return
      const span = connectedLip(host, column(p), owner)
      if (!span || span.topElevationMm - span.bottomElevationMm < 130 || (span.topNormal?.z ?? 1) < .62) return
      const z = span.topElevationMm
      if (column(advance(coast, outward, 160)).some(q => q.topElevationMm >= z - 1800 && q.bottomElevationMm < z)) return
      return { pointMm: { ...p, elevationMm: Math.round(z) }, outward, tangent, hostId: owner ?? id, paint,
        seed: support?.seed ?? 19, rootDensity: support?.rootDensity, shelter: clamp01((z - span.bottomElevationMm) / 1400) }
    } })
  }
  for (const cliff of view.escarpments ?? []) {
    if (cliff.seed === undefined || !visible(cliff) || cliff.guideMm.length < 2 || !cliff.stations.length) continue
    const support = areas.get(cliff.spaceId ?? '')?.groundSupport
    if (support && 'rootDensity' in support && support.rootDensity === 0) continue
    const profile = createEscarpmentProfile(cliff), seed = cliff.seed
    const sign = cliff.highSide === 'left' ? 1 : -1
    result.push({ length: profile.lengthMm, closed: !!cliff.closed, kind: 'escarpment', at(arc) {
      const row = profile.at(arc), { outward, topElevationMm: z, bottomElevationMm: low } = row
      if (z - low < 1200) return
      const rim = railPoint(row, z)
      // The directed design rail can differ from a triangulated crest.
      // Seat each rounded knot on its own broad, connected upper bench.
      for (const inset of [105, 235, 430, 680]) {
        const p = round(advance(rim, outward, -inset))
        const span = column(p).at(-1)
        if (!span || span.top !== 'ground' || span.topCliffId !== cliff.id || (span.topNormal?.z ?? 1) < .55 ||
          Math.abs(span.topElevationMm - z) > 950 || span.topElevationMm - span.bottomElevationMm < 120) continue
        const paint = land.find(a => pointInPolygonMm(p, a.polygonMm))
        const local = paint?.groundSupport
        if (local && 'rootDensity' in local && local.rootDensity === 0) return
        const tangent = { x: sign * outward.y, y: -sign * outward.x }
        const toe = { ...railPoint(row, low), elevationMm: low }
        return { pointMm: { ...p, elevationMm: Math.round(span.topElevationMm) }, outward, tangent, toe, paint,
          hostId: cliff.id, seed, shelter: clamp01(.15 + row.recessMm / 3000 + row.overhangMm / 5400) }
      }
    } })
  }
  return result
}

interface Candidate {
  site: Site
  evidence: Evidence
  seed: number
  arc: number
  score: number
}

function insertionPoint(items: readonly { arc: number }[], arc: number) {
  let lo = 0, hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (items[mid].arc < arc) lo = mid + 1
    else hi = mid
  }
  return lo
}

function candidates(rail: Rail, biome: Biome, protection: RockMassProtectionIndex) {
  const count = Math.min(8192, Math.ceil(rail.length / 420)), step = rail.length / count
  const eligible: Candidate[] = []
  for (let i = 0; i < count; i++) {
    const arc = Math.round((i + .5) * step)
    const site = rail.at(arc)
    if (!site) continue
    const { pointMm: p, outward, seed } = site
    const box = bounds().add(p, 440, 440, 280, 620)
    if (protection.intersects(box) || biome.limit(box) >= box.minElevationMm) continue
    const left = rail.at(arc - 1150), right = rail.at(arc + 1150)
    if (left && right) {
      const recess = dot(outward, difference(advance(left.pointMm, difference(right.pointMm, left.pointMm), .5), p))
      site.shelter = clamp01(.62 * site.shelter + .38 * clamp01(.45 + recess / 650))
    }
    const evidence = biome.sample(site)
    if (!evidence) continue
    // Smooth world-space fields remain continuous across the loop seam.
    const growth = .7 * naturalNoise(p.x / 10600, p.y / 10600, seed ^ 0x6183) +
      .3 * naturalNoise(p.x / 4600, p.y / 4600, seed ^ 0x7345)
    eligible.push({ site, evidence, seed: rockHash(seed, p.x, p.y, p.elevationMm), arc, score: growth + evidence.score })
  }
  eligible.sort((a, b) => b.score - a.score || a.arc - b.arc)
  return { eligible, step, rejected: count - eligible.length }
}

function cushion(rail: Rail, choice: Candidate, width: number, surface: Surfaces,
  blocked: (box: Box) => boolean, compact = false): EdgePocketV3 | undefined {
  const { evidence, arc, seed, site } = choice
  const { ecologyClass, lushness, moisture, palette } = evidence
  const lush = ecologyClass === 'lush', dry = ecologyClass === 'dry'
  const id = 'edge:' + site.hostId + ':' + seed
  const sections: EdgeCushionSectionV3[] = [], shrubs: EdgeShrubV3[] = []
  const envelope = bounds(), count = Math.min(10, Math.max(4, Math.ceil(width / 900) * 2))
  const start = arc - Math.floor(width / 2)
  for (let i = 0; i <= count; i++) {
    const k = rockHash(seed, i)
    const t = i === 0 || i === count || i === count / 2 ? i : i + (rockNoise(k, 1) - .5) * .36
    const anchor = rail.at(start + width * t / count)
    if (!anchor || anchor.hostId !== site.hostId || dot(anchor.outward, site.outward) < .6) return
    const { pointMm, outward, tangent } = anchor
    const previous = sections.at(-1)
    if (previous && (Math.abs(previous.pointMm.elevationMm - pointMm.elevationMm) > 550 ||
      dot(difference(pointMm, previous.pointMm), site.tangent) < 5)) return
    const thicknessMm = Math.round(lush ? 150 + 200 * rockNoise(k, 2) : 65 + 95 * rockNoise(k, 2))
    const spillMm = Math.round(lush ? 300 + (compact ? 60 : 400) * rockNoise(k, 3) : (dry ? 80 : 140) + 130 * rockNoise(k, 3))
    const crownLiftMm = Math.round(lush ? 160 + 160 * rockNoise(k, 4) : 48 + 65 * rockNoise(k, 4))
    const lobe = i > 0 && i < count && rockNoise(k, 5) < .12
    const drapeMm = Math.round(lobe ? 600 + 150 * rockNoise(k, 6) : 250 + 250 * rockNoise(k, 6))
    const undercutMm = Math.round(60 + 80 * rockNoise(k, 7))
    sections.push({ pointMm, outward, tangent, thicknessMm, rockOutMm: 0, spillMm, crownLiftMm,
      ...(lush && { drapeMm, undercutMm }) })
    for (const offset of [-240, spillMm]) {
      envelope.add({ ...advance(pointMm, outward, offset), elevationMm: pointMm.elevationMm }, 40, 40, thicknessMm, crownLiftMm)
    }
  }
  const [min, max] = budgets[ecologyClass].height
  const total = lush && width > 2800 ? 2 : 1
  for (let i = 0; i < total; i++) {
    const k = rockHash(seed, 'shrub', i)
    const { pointMm, outward } = sections[Math.round(count * (i + .5) / total)]
    const radius = lush ? 400 + (compact ? 50 : 350) * rockNoise(k, 3) : (dry ? 190 : 315) * (1 + .6 * rockNoise(k, 3))
    const radiusMm = Math.round(Math.min(width * .31, radius))
    const heightMm = Math.round(mix(min, compact ? 735 : max, rockNoise(k, 1)))
    const leanOutMm = Math.round(radiusMm * (.14 + (compact ? .025 : .22) * rockNoise(k, 2)))
    const maxSwayMm = Math.round(Math.min(45, Math.max(15, heightMm * .047)))
    shrubs.push({ id: id + ':shrub:' + i, seed: k, ecologyClass, positionMm: pointMm, outward, heightMm, radiusMm, leanOutMm, maxSwayMm })
    const extent = radiusMm + leanOutMm + maxSwayMm + heightMm * .22
    envelope.add(pointMm, extent, extent, heightMm * .17, heightMm * 1.15)
  }
  if (blocked(envelope.box) || !surface.supported(sections)) return
  for (const [i, section] of sections.entries()) {
    const { pointMm, outward, thicknessMm, spillMm, crownLiftMm } = section
    const rockOutMm = surface.brow(section, thicknessMm, site.hostId)
    if (rockOutMm > (lush ? 2600 : 1450)) return
    sections[i] = { ...section, rockOutMm }
    const toe = advance(pointMm, outward, rockOutMm + spillMm)
    const down = Math.max(thicknessMm, (section.drapeMm ?? 0) + (section.undercutMm ?? 0))
    envelope.add({ ...toe, elevationMm: pointMm.elevationMm }, 40, 40, down, crownLiftMm)
  }
  if (blocked(envelope.box)) return
  return { id, hostKind: rail.kind, hostId: site.hostId, ecologyClass, seed, sections, shrubs, boundsMm: envelope.box,
    arcStartMm: rail.closed ? Math.round(modulo(start, rail.length)) : start, arcLengthMm: width, widthMm: width,
    lushness, moisture, palette }
}

function verticalLimit(input: EdgeEcologyInputV3, geology: GeologyV2, biome: Biome, protection: RockMassProtectionIndex) {
  const { view, scene } = input
  // Compare against the local crest, which can be far above its floor's
  // datum. A sibling floor with a higher datum may still be underneath.
  const neighbours = (scene?.floors ?? []).filter(v => v.floor.terrainDomain !== 'none' &&
    v.floor.id !== view.floor.id).map(v => {
    let high = v.floor.elevationMm + Math.max(0, terrainRange(v.floor.heightfield).max)
    for (const area of v.terrainAreas) high = Math.max(high, area.elevationMm)
    for (const cliff of v.escarpments ?? []) for (const row of cliff.stations) high = Math.max(high, row.topElevationMm)
    return { id: v.floor.id, high }
  })
  return (box: Box, anchor: number, onCliff: boolean) => {
    let minimum = biome.limit(box)
    for (const cut of protection.cuts(box)) minimum = Math.max(minimum, cut.maxElevationMm + 1)
    for (const band of view.environment.sky?.lowClouds ?? []) {
      const top = band.baseElevationMm + band.thicknessMm
      if (top < anchor) minimum = Math.max(minimum, top + 500)
    }
    const region = { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY }
    if (onCliff) {
      // A crest and a walkable terrace can share one terrain floor.
      for (const { kind, a, b, c } of geology.facetsIn(view.floor.id, region, box.minElevationMm - 2201)) {
        const z = Math.max(a.elevationMm, b.elevationMm, c.elevationMm)
        if ((kind === 'ground' || kind === 'excavation-floor') && z < anchor - 1200) {
          minimum = Math.max(minimum, Math.ceil(z) + 2200)
        }
      }
    }
    for (const floor of neighbours) {
      if (floor.high + 2200 < box.minElevationMm) continue
      for (const { a, b, c } of geology.facetsIn(floor.id, region, box.minElevationMm - 2201)) {
        if (Math.min(a.elevationMm, b.elevationMm, c.elevationMm) > box.maxElevationMm) continue
        minimum = Math.max(minimum, Math.ceil(Math.max(a.elevationMm, b.elevationMm, c.elevationMm)) + 2200)
      }
    }
    return minimum
  }
}

function cascade(pocket: EdgePocketV3, widthMm: number, surface: Surfaces,
  limit: ReturnType<typeof verticalLimit>): EdgeCascadeV3 | undefined {
  const { hostId, palette, sections, ecologyClass } = pocket
  const id = pocket.id + ':cascade', seed = rockHash(pocket.seed, 'cascade')
  const depthMm = Math.round(460 + 435 * rockNoise(seed, 1))
  let lengthMm = Math.round(3600 + 4800 * rockNoise(seed, 2))
  const count = widthMm >= 3600 ? 4 : widthMm >= 2650 ? 3 : 2
  const primaryIndex = Math.floor((count - 1) / 2 + rockNoise(seed, 4))
  const anchor = Math.min(...sections.map(s => s.pointMm.elevationMm))
  // Re-solve after a headroom cut so taper, thickness and wind remain
  // continuous. Never keep part of an invalid solved chord.
  for (let retry = 0; retry < 2 && lengthMm >= 1800; retry++) {
    const branches: EdgeCascadeBranchV3[] = []
    const envelope = bounds()
    const used = new Set<number>()
    const order = [primaryIndex, ...Array.from({ length: count }, (_, i) => i).filter(i => i !== primaryIndex)]
    for (const j of order) {
      const k = rockHash(seed, j), primary = j === primaryIndex
      const f = ((j + .5) / count - .5) * widthMm / pocket.widthMm
      const end = sections.length - 1, preferred = Math.round((.5 + f) * end)
      let branch: EdgeCascadeBranchV3 | undefined
      // Reserve the strongest anchor for the primary. Retry adjacent
      // supported knots from scratch, never reuse a displaced sweep.
      for (const i of new Set([preferred, preferred - 1, preferred + 1, end / 2])) {
        if (i <= 0 || i >= end || used.has(i)) continue
        const section = sections[i]
        branch = surface.drape(section, {
          id: id + ':' + j, seed: k, primary, sectionFraction: i / end,
          lengthMm: primary ? lengthMm : Math.round(lengthMm * (.48 + .41 * rockNoise(k, 3))),
          halfWidthMm: Math.round(widthMm / count * (primary ? .71 : .59)),
          depthMm: primary ? depthMm : Math.round(depthMm * (.72 + .24 * rockNoise(k, 4))),
          spread: f * (340 + 760 * rockNoise(k, 5)),
        })
        if (branch) {
          used.add(i)
          break
        }
      }
      if (!branch) {
        if (primary) return
        continue
      }
      branches.push(branch)
      for (const s of branch.stations) {
        const size = (axis: keyof PointMm) => Math.abs(s.tangent[axis]) * s.halfWidthMm +
          Math.abs(s.outward[axis]) * s.depthMm / 2 + s.safeSwayMm + s.stemRadiusMm + 2
        envelope.add(s.positionMm, size('x'), size('y'), s.stemRadiusMm + 2, s.stemRadiusMm + 2)
      }
    }
    if (branches.length < 2) return
    const boundsMm = envelope.box
    const bottom = limit(boundsMm, anchor, pocket.hostKind === 'escarpment')
    if (bottom <= boundsMm.minElevationMm) {
      return { id, pocketId: pocket.id, hostId, seed, ecologyClass, widthMm, depthMm, lengthMm, palette, branches, boundsMm }
    }
    lengthMm = Math.floor(anchor - bottom - 80)
  }
}

function runoff(pocket: EdgePocketV3, cascade: EdgeCascadeV3 | undefined, surface: Surfaces): EdgeRunoffV3 {
  const { id, hostId, sections, widthMm, seed, ecologyClass, moisture, lushness } = pocket
  const root = cascade?.branches.find(b => b.primary)?.stations[0].positionMm
  const section = sections.find(s => root && root.x === s.pointMm.x && root.y === s.pointMm.y) ?? center(sections)
  const { pointMm: p, outward, rockOutMm } = section
  const centerMm = round(surface.upperRock(section, hostId) ?? advance(p, outward, rockOutMm))
  const lush = ecologyClass === 'lush'
  const wet = .55 * moisture + .45 * rockNoise(seed, 31)
  return { id: id + ':runoff', pocketId: id, hostId, sourceKind: cascade ? 'cascade' : 'pocket',
    ecologyClass, centerMm, crownElevationMm: p.elevationMm,
    radiusMm: Math.round(widthMm * (.49 + .12 * rockNoise(seed, 30))),
    reachMm: Math.round(lush ? 1800 + 600 * wet : 600 + 1200 * wet),
    intensity: clamp01(.12 + .57 * lushness + .24 * moisture),
    activeSpray: false, mossRgb: pocket.palette.mossRgb }
}

const slots = 32
const separation = (p: PointMm, q: PointMm) => Math.hypot(p.x - q.x, p.y - q.y)

function allocateRunoffs(group: EdgeRunoffV3[]) {
  // Cascades are capped at 24. Count their guaranteed slots against the
  // same proportional host shares as the remaining plain pockets.
  const chosen = group.filter(r => r.sourceKind === 'cascade')
  const hosts = Array.from(groupBy(group, r => r.hostId!), records => ({
    target: slots * records.length / group.length,
    chosen: records.filter(r => r.sourceKind === 'cascade'),
    available: records.filter(r => r.sourceKind !== 'cascade'),
  }))
  while (chosen.length < Math.min(group.length, slots)) {
    const deficit = (h: typeof hosts[number]) => h.target - h.chosen.length
    const host = hosts.filter(h => h.available.length).sort((a, b) => deficit(b) - deficit(a))[0]
    const score = (r: EdgeRunoffV3) => r.intensity + (host.chosen.length ?
      Math.min(...host.chosen.map(other => separation(r.centerMm, other.centerMm))) / 4000 : 0)
    const next = host.available.reduce((best, r) => score(r) > score(best) ? r : best)
    host.available.splice(host.available.indexOf(next), 1)
    host.chosen.push(next)
    chosen.push(next)
  }
  return chosen
}

function sprayFootprints(biome: Biome, surface: Surfaces, geology: GeologyV2, floorId: string) {
  const result = new Map<string, EdgeRunoffV3>()
  // Give both banks of every sheet a lip contact before spending slots
  // on overlapping outer lobes. The source is water, never a turf pocket.
  for (const distance of [340, 1120]) for (const lip of biome.lips) {
    if (result.size >= slots) break
    const { pointMm, tangent, outward, sourceId } = lip
    const crownElevationMm = pointMm.elevationMm
    const target = advance(pointMm, tangent, distance)
    const contact = surface.upperRock({ ...lip, pointMm: { ...target, elevationMm: crownElevationMm } })
    if (!contact) continue
    const centerMm = round(contact)
    const seed = rockHash(sourceId, pointMm.x, pointMm.y, distance)
    const radiusMm = Math.round((distance === 340 ? 1220 : 900) + 260 * rockNoise(seed, 1))
    const reachMm = Math.round(1650 + 750 * rockNoise(seed, 2))
    if (separation(centerMm, pointMm) > radiusMm + distance - 340 ||
      !biome.publicFootprint(centerMm, radiusMm, crownElevationMm - reachMm, crownElevationMm + 180)) continue
    const bed = geology.terrainIntervalsAt(floorId, advance(pointMm, outward, -120), 'host')
      .findLast(s => s.bottomElevationMm <= crownElevationMm)
    const hostId = bed?.topCliffId ?? bed?.bottomEntityId ?? bed?.entityId
    const id = 'spray:' + sourceId + ':' + seed
    result.set(id, { id, hostId, pocketId: sourceId, sourceKind: 'spray', ecologyClass: 'lush',
      centerMm, crownElevationMm, radiusMm, reachMm, intensity: .9 + .1 * rockNoise(seed, 3),
      activeSpray: true, mossRgb: biome.sprayMoss({ ...centerMm, elevationMm: crownElevationMm }) })
  }
  return [...result.values()]
}

function checkedInput(input: EdgeEcologyInputV3) {
  const { scene, view, contacts, surfaces, rockPlan, geology } = input
  const { audience, sourceId, floor: { id } } = view
  const same = (x: { sourceId?: string; audience?: string }) => x.sourceId === sourceId && x.audience === audience
  if (scene && (!same(scene) || !scene.floors.every(same) || !scene.floors.some(v => v.floor.id === id)) ||
    geology && !same(geology) || contacts && (!same(contacts) || contacts.floorId !== id) ||
    surfaces && (!same(surfaces) || surfaces.floorId !== id) ||
    rockPlan && (rockPlan.floorId !== id || rockPlan.audience !== audience || rockPlan.instances.some(r => r.floorId !== id) ||
      'sourceId' in rockPlan && rockPlan.sourceId !== sourceId)) throw new Error('边缘生态与当前工程、楼层或受众不符。')
  // An editor can supply an updated projection of just this floor. Do
  // not replace its support opt-outs or its new exclusions with stale data.
  const prepared = rockScene(view, scene && !scene.floors.includes(sourceFloor(view, scene)) ?
    { ...scene, floors: scene.floors.map(v => v.floor.id === id ? view : v) } : scene)
  return prepared ? { ...input, scene: prepared, view: prepared.floors.find(v => v.floor.id === id)! } : input
}

interface ArcBudget {
  hostId: string
  ecologyClass: EdgeEcologyClass
  eligibleMm: number
  occupiedMm: number
  cascadeMm: number
}

function groupBy<T>(values: T[], key: (item: T) => string) {
  const result = new Map<string, T[]>()
  for (const value of values) {
    const id = key(value), group = result.get(id)
    if (group) group.push(value)
    else result.set(id, [value])
  }
  return result.values()
}

// Kept internal to the terrain package so tests can measure coverage on
// exactly the post-exclusion arc, without adding renderer-facing fields.
export function edgeEcologyLayout(source: EdgeEcologyInputV3) {
  return layout(checkedInput(source))
}

function layout(input: EdgeEcologyInputV3) {
  const { scene, view } = input
  const { sourceId, audience, floor: { id: floorId } } = view
  const pockets: EdgePocketV3[] = [], cascades: EdgeCascadeV3[] = [], runoffs: EdgeRunoffV3[] = []
  const sprayRunoffs: EdgeRunoffV3[] = []
  const arcs: ArcBudget[] = []
  let rejectedCount = 0
  function finish() {
    const base = { sourceId, floorId, audience, pockets, cascades, runoffs, sprayRunoffs, rejectedCount, needsBotanicalAtlas: cascades.length > 0 }
    const signature = [sourceId, floorId, audience, pockets.length || sprayRunoffs.length ? rockHash(JSON.stringify(base)) : 'empty'].join(':')
    const plan: EdgeEcologyPlanV3 = { ...base, signature }
    if (!pockets.length) return { plan, arcs }
    const boxes = [...pockets, ...cascades].map(p => p.boundsMm)
    const x = Math.min(...boxes.map(b => b.minX)), y = Math.min(...boxes.map(b => b.minY))
    const boundsMm = { x, y, width: Math.max(...boxes.map(b => b.maxX)) - x, height: Math.max(...boxes.map(b => b.maxY)) - y }
    return { plan: { ...plan, boundsMm }, arcs }
  }
  if (view.floor.terrainDomain === 'none' || audience === 'player' && view.floor.visibility === 'gm') return finish()
  if (view.floor.terrainDomain !== 'patches' && !view.escarpments?.some(c => c.seed !== undefined) &&
    !view.spills?.length && !view.derivedRelations?.falls?.length) return finish()
  const geology = input.geology ?? (scene ? compileGeology(scene) : geologyForView(view))
  const protection = rockProtectionIndex(view, scene)
  const bridges = protection.volumes.filter(v => v.kind === 'bridge')
  const biome = edgeBiome(input, geology), surface = edgeSurfaces(input, geology)
  const limit = verticalLimit(input, geology, biome, protection)
  const blocked = (box: Box) => protection.intersects(box) || biome.limit(box) >= box.minElevationMm
  sprayRunoffs.push(...sprayFootprints(biome, surface, geology, floorId))
  for (const rail of rails(view, geology)) {
    const { eligible, step, rejected } = candidates(rail, biome, protection)
    rejectedCount += rejected
    const groups = groupBy(eligible, c => JSON.stringify([c.site.hostId, c.evidence.ecologyClass]))
    const distance = (a: number, b: number) => {
      const d = Math.abs(a - b)
      return rail.closed ? Math.min(d, rail.length - d) : d
    }
    const used: { arc: number; width: number }[] = []
    for (const group of groups) {
      const { site: { hostId }, evidence: { ecologyClass } } = group[0]
      const eligibleMm = Math.round(step * group.length)
      const { width: [min, max], cover, spacing } = budgets[ecologyClass]
      const density = group.reduce((sum, c) => sum + c.evidence.density, 0) / group.length
      const target = Math.floor(eligibleMm * mix(cover[0], cover[1], .38 + .38 * density))
      const accepted: { pocket: EdgePocketV3; choice: Candidate }[] = []
      let occupiedMm = 0, cascadeMm = 0
      // Give separated lush sectors a first pick before filling shorter
      // gaps. A local maximum in one sheltered bay cannot consume a coast.
      const broad: Candidate[] = [], infill: Candidate[] = []
      const stations: Candidate[] = []
      for (const choice of group) {
        if (ecologyClass === 'lush') {
          const i = insertionPoint(stations, choice.arc)
          if (stations.length && (distance((stations[i] ?? stations[0]).arc, choice.arc) < 5400 ||
            distance(stations.at(i - 1)!.arc, choice.arc) < 5400)) {
            infill.push(choice)
            continue
          }
          stations.splice(i, 0, choice)
        }
        broad.push(choice)
      }
      const order = [...broad, ...infill]
      const tight: Candidate[] = []
      for (const pass of [order, tight]) for (const choice of pass) {
        if (occupiedMm >= target || pockets.length >= 96) break
        const { arc, seed } = choice
        let free = Math.floor(eligibleMm * cover[1]) - occupiedMm
        if (!rail.closed) free = Math.min(free, 2 * Math.min(arc, rail.length - arc))
        const gap = pass === tight ? spacing : spacing + Math.floor(rockNoise(seed, 11) * (ecologyClass === 'lush' ? 360 : 750))
        // Placed intervals are disjoint. Only the predecessor and successor
        // can bind the free width, including across a closed rail's seam.
        const index = insertionPoint(used, arc)
        if (used.length) {
          const before = used.at(index - 1)!, after = used[index] ?? used[0]
          free = Math.min(free, 2 * (distance(arc, before.arc) - gap) - before.width,
            2 * (distance(arc, after.arc) - gap) - after.width)
        }
        // Revisit constrained gaps at minimum spacing only after giving
        // the other sectors a chance. Keep all hard exclusions in force.
        if (pass === order && ecologyClass === 'lush' && free < max && free + 2 * (gap - spacing) >= min) tight.push(choice)
        if (free < min) continue
        const width = Math.floor(Math.min(free, mix(min, max, .39 + .61 * rockNoise(seed, 8))))
        const sizes = ecologyClass === 'lush' ? [width, Math.floor(.82 * width), Math.floor(.65 * width), min]
          : [width, Math.floor(.65 * width), min]
        for (const size of new Set(sizes.map(w => Math.max(min, w)))) {
          const pocket = cushion(rail, choice, size, surface, blocked)
            ?? (ecologyClass === 'lush' ? cushion(rail, choice, size, surface, blocked, true) : undefined)
          if (!pocket) {
            rejectedCount++
            continue
          }
          pockets.push(pocket)
          used.splice(index, 0, { arc, width: size })
          occupiedMm += size
          accepted.push({ pocket, choice })
          break
        }
      }
      if (ecologyClass === 'lush') {
        // Prefer exposed, well-fed sites. A wide sheltered pad should
        // only win when the suitability scores are close.
        accepted.sort((a, b) => (b.pocket.widthMm - a.pocket.widthMm) / 18000 + b.choice.score - a.choice.score)
        for (const { pocket } of accepted) {
          if (cascadeMm >= eligibleMm * (.19 + .055 * density) || cascades.length >= 24) break
          const width = Math.min(pocket.widthMm, Math.floor(eligibleMm * .30) - cascadeMm)
          if (width < 1800) continue
          if (pocket.hostKind === 'floating-island') {
            const shoulder = center(pocket.sections)
            const near = bounds().add(shoulder.pointMm, 4200, 4200, 2000, 1800)
            const approach = bridges.some(v => protectionIntersectsBox(near, v))
            if (surface.facesNeighbour(shoulder, hostId, width / 2, approach)) continue
          }
          const group = cascade(pocket, width, surface, limit)
          if (!group) {
            rejectedCount++
            continue
          }
          cascades.push(group)
          cascadeMm += width
        }
      }
      arcs.push({ hostId, ecologyClass, eligibleMm, occupiedMm, cascadeMm })
    }
  }
  const heads = new Map(cascades.map(c => [c.pocketId, c]))
  const descriptors = pockets.map(p => runoff(p, heads.get(p.id), surface))
    .filter(r => biome.publicFootprint(r.centerMm, r.radiusMm, r.crownElevationMm - r.reachMm, r.crownElevationMm + 180))
  for (const group of groupBy(descriptors, d => d.ecologyClass === 'lush' ? 'lush' : 'hardy')) {
    runoffs.push(...allocateRunoffs(group))
  }
  return finish()
}

// Anchor large contact and mesh inputs weakly. A new LOD, changed contact
// atlas or explicitly rebound geology must never inherit the previous drape.
type LayoutEntry = { input: EdgeEcologyInputV3; plan: EdgeEcologyPlanV3 }
const layouts = new WeakMap<WorldViewV2, WeakMap<object, LayoutEntry>>()

/** Derive supported turf, draped branches and biological runoff from one audience projection. */
export function planEdgeEcology(input: EdgeEcologyInputV3): EdgeEcologyPlanV3 {
  const prepared = checkedInput(input)
  const { view, scene, surfaces, contacts, rockPlan, geology, quality } = prepared
  if (!scene) return layout(prepared).plan
  const anchor = surfaces ?? contacts ?? rockPlan ?? scene
  const plans = layouts.get(view) ?? new WeakMap<object, LayoutEntry>()
  const last = plans.get(anchor)
  if (last && last.input.scene === scene && last.input.geology === geology && last.input.rockPlan === rockPlan &&
    last.input.surfaces === surfaces && last.input.contacts === contacts && last.input.quality === quality) return last.plan
  const plan = layout(prepared).plan
  plans.set(anchor, { input: prepared, plan })
  layouts.set(view, plans)
  return plan
}
