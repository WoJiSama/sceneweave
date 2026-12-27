import {
  getFluidSurfaceElevationMm,
  createUnmaskedAreaTest, isFluidGuideInsideMm, isLayerHidden, measureFluidCenterlineMm, pointInResolvedMask, projectFluidCenterlineSegmentMm,
  resolveFluidSettings, type BoundsMm, type FluidBankPatchV2, type FluidContactBankV2, type PathV2, type PointMm,
  type ResolvedFluidSettingsV2, type ResolvedMaskPolygonV2, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { bankEditingContexts, bankResponses, intervalContains, matchFluidBankOverride } from './fluid-bank.js'
import { createFluidContacts, materialBank } from './fluid-contact.js'
import {
  advance, clamp01, dot, fluidRing, mix, mixPoint, modulo, padBounds, pointBounds, segmentBounds, smoothstep01, spatialIndex, unit,
  type FluidRing, type FluidRingEdge,
} from './fluid-geometry.js'
import { decodeHeightfieldRle, hasNonZeroHeightfield, sampleHeightfieldMm } from './heightfield.js'
import { createFluidFlowGuide } from './fluid-guide.js'
import { terrainAreaOrder } from './provider.js'

export type FluidBoundaryKind = 'shore' | 'open' | 'seam' | 'interface' | 'covered'
export type EffectiveFluidBank = FluidContactBankV2 | 'open'

// Both contact compilation and local ground edits must account for wakes,
// shore overrides and the clearance around decorative stones.
export const fluidContactMarginMm = 7500

export interface FluidBoundarySegment {
  startMm: PointMm
  endMm: PointMm
  outward: PointMm
  lengthMm: number
  distanceStartMm: number
  bank: EffectiveFluidBank
  bankWidthMm: number
  bedReachMm: number
  wetWidthMm: number
  decorationDensity: number
  kind: FluidBoundaryKind
  hard: boolean
  visible: boolean
  overrideIndices?: number[]
}

export interface FluidSample {
  inside: boolean
  visible: boolean
  distanceToBankMm: number
  bankPointMm?: PointMm
  bank: EffectiveFluidBank
  bankHard: boolean
  bankWidthMm: number
  bedReachMm: number
  wetWidthMm: number
  depthMm: number
  depth01: number
  flow: PointMm
  alongMm: number
  acrossMm: number
  speedMmPerSec: number
  obstacle01: number
  wake01: number
}

export interface FluidProfile {
  area: TerrainAreaV2
  boundsMm: BoundsMm
  surfaceElevationMm: number
  settings: ResolvedFluidSettingsV2
  hasReliableFlow: boolean
  boundaries: FluidBoundarySegment[]
  unmatchedBankOverrides: number[]
  /** All parts must match before reusing samples within a filtered floor. */
  sampleKey(): readonly string[] | undefined
  /** Isolate changes that affect current and wakes but never depth or visibility. */
  sampleInputs?(): {
    field: readonly string[]
    wakes: readonly { key: string; bounds: BoundsMm }[]
    /** Requires the same field and the exact original sample coordinates. */
    updateWake(xMm: number, yMm: number, previous: FluidSample): FluidSample
  } | undefined
  /** Additional inputs for placement within a matching field, including dry contacts. */
  decorationKey(reachMm: number): string | undefined
  sample(xMm: number, yMm: number): FluidSample
  /** Land-side lookup for local brush effects without sampling water flow or depth. */
  nearestBank(point: PointMm, reachMm: number): FluidBoundarySegment | undefined
  sampleBoundary(segment: FluidBoundarySegment, t: number): FluidSample
  canDecorate(xMm: number, yMm: number, radiusMm?: number): boolean
}

export interface FluidField {
  /** Water regions from highest to lowest drawing priority. */
  areas: TerrainAreaV2[]
  profile(area: TerrainAreaV2): FluidProfile | undefined
}

export interface FluidFieldOptions {
  defaultBank?: FluidContactBankV2
  /** Ground heights used by 3D bridge landings, including any raised ground bevels. */
  bridgeGroundHeightMm?: (point: PointMm, path: PathV2) => number | undefined
}

const ZERO_FLOW = { x: 0, y: 0 }
const MAX_BOUNDARY_INTERVALS = 2048
const MAX_EXACT_CUTS = 4096
const MAX_EXACT_CUTS_PER_EDGE = 160

export { getFluidSurfaceElevationMm }

interface FluidRegion {
  area: TerrainAreaV2
  ring: FluidRing
  elevationMm: number
  rank: number
  settings: ResolvedFluidSettingsV2
}

interface EffectiveBoundary extends FluidBoundarySegment {
  flow: PointMm
  distanceMm: number
  bounds: BoundsMm
  edgeDepth: number
}

function guideProfile(area: TerrainAreaV2) {
  const line = area.fluid?.centerlineMm
  const spans = line && isFluidGuideInsideMm(line, area.polygonMm) ? measureFluidCenterlineMm(line) : []
  const last = spans.at(-1)
  const lengthMm = last ? last.distanceMm + last.lengthMm : 0
  const index = spatialIndex(spans, span => segmentBounds(span.startMm, span.endMm))
  const guideAt = (point: PointMm) => index.nearest(point, span => ({ ...projectFluidCenterlineSegmentMm(span, point), span }))
  return { guideAt, lengthMm, spans }
}

function oppositeDistanceMm(ring: FluidRing, edge: FluidRingEdge, point: PointMm, reachMm: number): number {
  if (reachMm <= 0) return Infinity
  const flow = { x: -edge.outward.x, y: -edge.outward.y }
  let nearest = Infinity
  ring.cuts({ startMm: point, endMm: advance(point, flow, reachMm), flow, distanceMm: 0, lengthMm: reachMm }, distance => {
    if (distance > 0.5 && distance < nearest) nearest = distance
  })
  return nearest
}

function pointsOnFloorOutlet(point: PointMm, edge: FluidRingEdge, bounds: BoundsMm, guide: ReturnType<typeof guideProfile>, widthMm: number): boolean {
  if (bounds.width <= 0 || bounds.height <= 0) return false
  const { x, y, width, height } = bounds
  const onFloorEdge = (edge.outward.x < -0.9 && Math.abs(point.x - x) < 0.5) || (edge.outward.x > 0.9 && Math.abs(point.x - (x + width)) < 0.5)
    || (edge.outward.y < -0.9 && Math.abs(point.y - y) < 0.5) || (edge.outward.y > 0.9 && Math.abs(point.y - (y + height)) < 0.5)
  if (!onFloorEdge) return false
  const station = guide.guideAt(point)
  if (!station) return false
  const reachMm = Math.max(700, widthMm * 1.4)
  return (station.distanceMm < reachMm && dot(guide.spans[0].flow, edge.outward) < -0.35)
    || (guide.lengthMm - station.distanceMm < reachMm && dot(guide.spans.at(-1)!.flow, edge.outward) > 0.35)
}

function sameFluid(a: FluidRegion, b: FluidRegion): boolean {
  return a.elevationMm === b.elevationMm && a.settings.liquid === b.settings.liquid
}

interface GeologicalShore {
  area: TerrainAreaV2
  level: number
  segment: Pick<FluidBoundarySegment, 'startMm' | 'endMm' | 'lengthMm' | 'outward' | 'kind' | 'hard'>
}

/** Ground grading uses the same filtered boundaries and hard contacts as
 * rendering, without sampling the current or fitting the decorative banks. */
export function geologicalShores(view: WorldViewV2) {
  return fluidGeometry(view, {}).shores()
}

export function createFluidField(view: WorldViewV2, options: FluidFieldOptions = {}): FluidField {
  return fluidGeometry(view, options)
}

function fluidGeometry(view: WorldViewV2, options: FluidFieldOptions) {
  const terrainAreas = view.terrainAreas.filter(area => !isLayerHidden(view.layers, area.layerId))
  const sculpted = hasNonZeroHeightfield(view.floor.heightfield)
  const effective = view.derivedRelations?.waterRegions
  const masks = view.audience === 'player' ? view.privacyMasks : []
  const maskIndex = spatialIndex(masks.map(mask => ({ mask, ring: fluidRing(mask.outerMm) })), entry => entry.ring.bounds)
  const isMasked = masks.length ? (point: PointMm) => maskIndex.search(pointBounds(point), ({ mask }) => pointInResolvedMask(mask, point)) : () => false
  const isFullyMasked = (shape: FluidRing) => {
    if (!masks.length || !shape.points.every(isMasked)) return false
    const candidates: ResolvedMaskPolygonV2[] = []
    maskIndex.search(shape.bounds, ({ mask }) => { candidates.push(mask) })
    return !createUnmaskedAreaTest(candidates)(shape.points)
  }
  const regions: FluidRegion[] = terrainAreas.filter(area => area.kind === 'water' && area.polygonMm.length >= 3)
    .map(area => ({ area, ring: fluidRing(area.polygonMm), elevationMm: getFluidSurfaceElevationMm(view, area, sculpted),
      settings: resolveFluidSettings(area), rank: 0 }))
    .filter(region => region.ring.lengthMm > 0 && !isFullyMasked(region.ring))
    .sort((a, b) => b.area.priority - a.area.priority || b.elevationMm - a.elevationMm ||
      (effective ? (a.area.id < b.area.id ? -1 : a.area.id > b.area.id ? 1 : 0) : 0))
  regions.forEach((region, rank) => { region.rank = rank })
  const areaMap = new Map(regions.map(region => [region.area.id, region]))
  const componentsBySource = new Map<string, typeof effective>()
  for (const region of effective ?? []) for (const sourceId of region.sourceIds) {
    const found = componentsBySource.get(sourceId)
    if (found) found.push(region)
    else componentsBySource.set(sourceId, [region])
  }
  const fallsBySource = new Map<string, ReturnType<typeof measureFluidCenterlineMm>>()
  for (const fall of view.derivedRelations?.falls ?? []) {
    const spans = measureFluidCenterlineMm(fall.pointsMm)
    for (const id of [fall.highSourceId, fall.lowSourceId]) {
      const found = fallsBySource.get(id)
      if (found) found.push(...spans)
      else fallsBySource.set(id, [...spans])
    }
  }
  const waterIndex = spatialIndex(regions, region => region.ring.bounds)
  const pierBottomMm = regions.reduce((bottom, region) => Math.min(bottom, region.elevationMm - region.settings.depthMm), view.floor.elevationMm - 800)
  const ground = terrainAreas.filter(area => area.kind === 'ground' && area.polygonMm.length >= 3).sort(terrainAreaOrder)
    .map((area, rank) => ({ area, rank, ring: fluidRing(area.polygonMm), bank: area.fluidContact ?? materialBank(area.material) }))
    .filter(region => !isFullyMasked(region.ring))
  const groundIndex = spatialIndex(ground, region => region.ring.bounds)
  const heightfield = view.floor.heightfield
  const decoded = sculpted && heightfield ? decodeHeightfieldRle(heightfield) : undefined
  const profileCache = new Map<FluidRegion, ReturnType<typeof buildProfile>>()
  // A seam can borrow a physical bank from its neighbour. Cache only the
  // numerical inputs of that search, never the neighbouring field or view.
  const bankKeys = new Map<FluidRegion, string>()
  let waterOrder: string | undefined
  function bankKey(region: FluidRegion): string {
    let key = bankKeys.get(region)
    if (key === undefined) {
      const { intervals } = getProfile(region)
      key = JSON.stringify(intervals.map(s => [s.startMm.x, s.startMm.y, s.endMm.x, s.endMm.y, s.lengthMm, s.kind,
        s.flow.x, s.flow.y, s.visible, s.bank, s.hard, s.bankWidthMm, s.wetWidthMm, s.bedReachMm, s.edgeDepth]))
      bankKeys.set(region, key)
    }
    return key
  }
  let contacts: ReturnType<typeof createFluidContacts> | undefined
  const visibleLayer = (entity: { layerId?: string }) => !isLayerHidden(view.layers, entity.layerId)

  function waterAt(point: PointMm, exclude?: FluidRegion, maxRank = Infinity): FluidRegion | undefined {
    if (maxRank === 0) return
    let winner: FluidRegion | undefined
    waterIndex.search(pointBounds(point), region => {
      if (region !== exclude && region.rank < (winner?.rank ?? maxRank) && region.ring.contains(point)) winner = region
    })
    return winner
  }

  function groundAt(point: PointMm) {
    let winner: typeof ground[number] | undefined
    groundIndex.search(pointBounds(point), entry => {
      if (entry.rank < (winner?.rank ?? Infinity) && entry.ring.contains(point)) winner = entry
    })
    return winner
  }

  function flatGroundHeightMm(point: PointMm) {
    let highest: number | undefined
    groundIndex.search(pointBounds(point), ({ area, ring }) => {
      if (ring.contains(point)) highest = Math.max(highest ?? -Infinity, area.elevationMm + area.priority * 2)
    })
    return highest
  }

  function solidContacts() {
    // A river's contact profile precedes its cross-floor landing. Reading
    // a whole view here would force every deferred spill before the plan.
    const { grid, floor, environment, relations, derivedRelations, excavations } = view
    return contacts ??= createFluidContacts({ grid, floor, environment, relations, derivedRelations, excavations,
      terrainAreas, props: view.props.filter(visibleLayer), rooms: view.rooms.filter(visibleLayer),
      paths: view.paths.filter(visibleLayer), walls: view.walls.filter(visibleLayer) }, {
      nearby: bounds => waterIndex.search(padBounds(bounds, fluidContactMarginMm), () => true), isFullyMasked, pierBottomMm, flatGroundHeightMm,
      bridgeGroundHeightMm: options.bridgeGroundHeightMm,
      liquidLevelsAt(bounds, low, high) {
        const levels = new Set<number>()
        waterIndex.search(bounds, region => {
          if (region.elevationMm >= low && region.elevationMm <= high) levels.add(region.elevationMm)
        })
        return [...levels]
      },
    })
  }

  function getProfile(region: FluidRegion) {
    let cached = profileCache.get(region)
    if (!cached) {
      cached = buildProfile(region, solidContacts())
      profileCache.set(region, cached)
    }
    return cached
  }

  function boundaries(region: FluidRegion, solids: ReturnType<typeof createFluidContacts>, shores?: GeologicalShore[]) {
    const { area, ring, settings, elevationMm } = region
    const waterfall = spatialIndex(fallsBySource.get(area.id) ?? [], span => segmentBounds(span.startMm, span.endMm))
    const guide = guideProfile(area)
    const flowGuide = settings.mode === 'still' ? undefined : createFluidFlowGuide(guide.spans, settings.widthMm)
    const hasReliableFlow = flowGuide !== undefined
    const editing = { ring, guideAt: guide.guideAt, isMasked }
    const overrideMatches = settings.bankOverrides?.map(override => matchFluidBankOverride(editing, override)) ?? []
    const matchedOverrides = new Set<number>()
    const joined = new Set<FluidRegion>()
    for (const component of componentsBySource.get(area.id) ?? []) for (const id of component.sourceIds) {
      const neighbour = areaMap.get(id)
      if (neighbour && neighbour !== region) joined.add(neighbour)
    }
    const intervals: EffectiveBoundary[] = []
    const spacingMm = Math.max(320, ring.lengthMm / (MAX_BOUNDARY_INTERVALS - ring.edges.length))
    let exactCuts = MAX_EXACT_CUTS

    for (const edge of ring.edges) {
      const cuts = [0, edge.lengthMm]
      const cut = (distance: number) => {
        if (distance > 0.01 && distance < edge.lengthMm - 0.01) cuts.push(distance)
      }
      for (const match of overrideMatches) {
        if (!match) continue
        cut(modulo(match.startMm, ring.lengthMm) - edge.distanceMm)
        cut(modulo(match.endMm, ring.lengthMm) - edge.distanceMm)
      }
      const seenCuts = new Set(cuts.map(distance => Math.round(distance * 100)))
      const exactCut = (distance: number) => {
        const key = Math.round(distance * 100)
        if (!exactCuts || cuts.length >= MAX_EXACT_CUTS_PER_EDGE || seenCuts.has(key) || distance <= 0.01 || distance >= edge.lengthMm - 0.01) return
        cuts.push(distance)
        seenCuts.add(key)
        exactCuts--
      }
      if (exactCuts) {
        waterIndex.search(edge.bounds, other => {
          if (other !== region) other.ring.cuts(edge, exactCut)
          return !exactCuts || cuts.length >= MAX_EXACT_CUTS_PER_EDGE
        })
        groundIndex.search(edge.bounds, entry => {
          entry.ring.cuts(edge, exactCut)
          return !exactCuts || cuts.length >= MAX_EXACT_CUTS_PER_EDGE
        })
        if (effective) maskIndex.search(edge.bounds, entry => {
          entry.ring.cuts(edge, exactCut)
          return !exactCuts || cuts.length >= MAX_EXACT_CUTS_PER_EDGE
        })
        solids.cuts(edge, exactCut)
      }
      const steps = Math.ceil(edge.lengthMm / spacingMm)
      for (let i = 1; i < steps; i++) cuts.push(edge.lengthMm * i / steps)
      cuts.sort((a, b) => a - b)
      let start = 0
      for (const end of cuts) {
        if (end - start < 0.01) continue
        const middle = (start + end) / 2, station = edge.distanceMm + middle
        const point = advance(edge.startMm, edge.flow, middle)
        const exterior = advance(point, edge.outward, 0.4), interior = advance(point, edge.outward, -0.4)
        const occluder = waterAt(interior, region, region.rank)
        const masked = isMasked(point) || isMasked(exterior)
        let visible = !occluder && (!effective || !masked)
        const neighbour = occluder ?? (isMasked(exterior) ? undefined : waterAt(exterior, region))
        const same = neighbour && sameFluid(region, neighbour)
        let kind: FluidBoundaryKind = neighbour ? (same ? 'seam' : visible ? 'interface' : 'covered') : 'shore'
        // The exposed vertical face belongs to the water curtain. A hard bank
        // here would fill the foam strip and interrupt its falling profile.
        if (kind === 'interface' && waterfall.search(pointBounds(point, 2), span =>
          projectFluidCenterlineSegmentMm(span, point).separationMm <= 2)) visible = false
        if (same && neighbour) joined.add(neighbour)
        const contact = !masked && kind === 'shore' ? solids.at(point, elevationMm) : undefined
        if (contact?.protected) kind = 'covered'

        let patch: FluidBankPatchV2 = {}
        const applied: number[] = []
        for (const [index, match] of overrideMatches.entries()) {
          if (!match || !intervalContains(match.startMm, match.endMm, station, ring.lengthMm)) continue
          const change = settings.bankOverrides![index].patch
          patch = Object.values(change).every(value => value === undefined) ? {} : { ...patch, ...change }
          applied.push(index)
        }

        const stage = view.boundsMm
        const clippedEdge = effective && ((edge.startMm.x === edge.endMm.x && (edge.startMm.x === stage.x || edge.startMm.x === stage.x + stage.width))
          || (edge.startMm.y === edge.endMm.y && (edge.startMm.y === stage.y || edge.startMm.y === stage.y + stage.height)))
        const startsAtOutlet = clippedEdge || hasReliableFlow && pointsOnFloorOutlet(point, edge, view.floor.boundsMm, guide, settings.widthMm)
        const manualBank = patch.bank ?? settings.bank
        const open = kind === 'shore' && (manualBank === 'open' || (startsAtOutlet && patch.bank === undefined))
        if (open) kind = 'open'
        if (visible && kind !== 'seam') for (const index of applied) matchedOverrides.add(index)
        const outsideGround = !masked && kind === 'shore' ? groundAt(exterior) : undefined
        let derivedBank = contact?.bank ?? outsideGround?.area.fluidContact
        if (!derivedBank && settings.mode === 'canal') derivedBank = settings.liquid === 'coolant' ? 'metal' : 'masonry'
        if (!derivedBank && decoded && heightfield && !masked) {
          const farther = advance(point, edge.outward, 500)
          const atMm = sampleHeightfieldMm(heightfield, exterior.x, exterior.y, decoded)
          const farMm = sampleHeightfieldMm(heightfield, farther.x, farther.y, decoded)
          if (Math.abs(farMm - atMm) > 300) derivedBank = 'rock'
        }
        const bank: EffectiveFluidBank = kind === 'open' || kind === 'seam' || !visible ? 'open'
          : manualBank !== 'auto' && manualBank !== 'open' ? manualBank : derivedBank ?? outsideGround?.bank ?? options.defaultBank ?? 'soil'
        const response = bankResponses[bank]
        const protectedShore = contact?.protected === true || kind === 'interface'
        const hard = protectedShore || (patch.hard ?? response.hard)
        if (shores) {
          if (visible) shores.push({ area, level: elevationMm, segment: {
            startMm: advance(edge.startMm, edge.flow, start), endMm: advance(edge.startMm, edge.flow, end),
            lengthMm: end - start, outward: edge.outward, kind, hard,
          } })
          start = end
          continue
        }
        const phase = settings.seed % 97
        const drift = Math.sin(station * 0.00165 + phase) * 0.46 + Math.sin(station * 0.0052 + phase * 0.83) * 0.27
          + Math.cos(station * 0.011 + phase * 1.42) * 0.17 + Math.sin(station * 0.021 + phase * 1.11) * 0.10
        let widthMm = bank === 'open' ? 0 : patch.bankWidthMm ?? settings.bankWidthMm ?? response.bankWidthMm
        let bend = 0
        if (protectedShore) widthMm = Math.min(widthMm, 70)
        else if (!hard && widthMm > 0) {
          const current = flowGuide?.sample(point)
          bend = current ? current.bend * Math.sign(current.acrossMm) : 0
          widthMm *= Math.max(0.32, 1 + drift * settings.erosion * 0.98 + bend * 0.62)
        }
        const baseBedReach = bank === 'sand' ? widthMm * 1.52 : bank === 'soil'
          ? Math.max(widthMm * 1.9, flowGuide ? settings.widthMm * 0.38 * (1 + bend * 0.64) : widthMm) : widthMm
        const oppositeMm = oppositeDistanceMm(ring, edge, point, Math.max(2.5 * widthMm, 2.2 * baseBedReach))
        widthMm = Math.min(widthMm, oppositeMm * (hard ? 0.5 : 0.43))
        const bedReachMm = Math.min(baseBedReach, oppositeMm * 0.48)
        const wetness = patch.wetness ?? settings.wetness
        const wetWidthMm = protectedShore ? Math.min(response.wetWidthMm * wetness, 70) : response.wetWidthMm * wetness
        const decoration = kind === 'shore' && !masked && settings.liquid !== 'lava' && patch.decorative !== false
          ? settings.decorationDensity * (patch.decorative ? Math.max(0.4, response.decoration) : response.decoration) : 0
        const startMm = advance(edge.startMm, edge.flow, start), endMm = advance(edge.startMm, edge.flow, end)
        intervals.push({ startMm, endMm, lengthMm: end - start, distanceStartMm: edge.distanceMm + start, distanceMm: edge.distanceMm + start, outward: edge.outward,
          bank, bankWidthMm: widthMm, bedReachMm, wetWidthMm, kind, hard, visible, decorationDensity: decoration,
          ...(applied.length > 0 && { overrideIndices: applied }), flow: edge.flow, bounds: segmentBounds(startMm, endMm),
          edgeDepth: hard ? Math.max(0.55, response.edgeDepth) : 0 })
        start = end
      }
    }

    return { intervals, joined, editing, flowGuide, hasReliableFlow, overrideMatches, matchedOverrides }
  }

  function buildProfile(region: FluidRegion, solids: ReturnType<typeof createFluidContacts>) {
    const { area, ring, settings, elevationMm } = region
    const { intervals, joined, editing, flowGuide, hasReliableFlow, overrideMatches, matchedOverrides } = boundaries(region, solids)
    const physicalShore = spatialIndex(intervals.filter(segment => segment.visible && segment.bank !== 'open'), segment => segment.bounds)
    const seams = spatialIndex(intervals.filter(segment => segment.kind === 'seam'), segment => segment.bounds)
    const project = (segment: EffectiveBoundary, point: PointMm) => ({ segment, ...projectFluidCenterlineSegmentMm(segment, point) })
    const nearestLocalBank = (point: PointMm, limitMm = Infinity) => physicalShore.nearest(point, segment => project(segment, point), limitMm)

    function closestBank(point: PointMm, inside: boolean) {
      let nearest = nearestLocalBank(point)
      if (!inside || joined.size === 0) return nearest
      const range = Math.min(6000, nearest?.separationMm ?? Infinity)
      const adjacent = pointBounds(point, range)
      waterIndex.search(adjacent, other => {
        if (!joined.has(other)) return
        const bank = getProfile(other).nearestLocalBank(point, nearest?.separationMm)
        if (bank) nearest = bank
      })
      return nearest
    }

    function samplePoint(point: PointMm, boundary?: EffectiveBoundary): FluidSample {
      const inside = boundary !== undefined || ring.contains(point)
      const masked = isMasked(point)
      const visible = !masked && inside && (boundary?.visible ?? !waterAt(point, region, region.rank))
      const nearest = boundary && boundary.bank !== 'open' ? project(boundary, point) : closestBank(point, inside)
      const bank = nearest?.segment
      const separationMm = nearest?.separationMm ?? Infinity
      const slope = bank && bank.bedReachMm > 0 ? smoothstep01(separationMm / bank.bedReachMm) : separationMm <= 1e-7 ? 0 : 1
      const depth01 = inside ? mix(bank?.edgeDepth ?? 1, 1, slope) : 0
      let flow = ZERO_FLOW, alongMm = 0, acrossMm = 0, speedMmPerSec = 0
      if (visible && flowGuide) {
        const projection = flowGuide.sample(point)
        if (projection) {
          alongMm = projection.alongMm
          acrossMm = projection.acrossMm
          flow = projection.flow
          const shallow = smoothstep01(depth01)
          const headDrag = bank ? smoothstep01(separationMm / (bank.hard ? 230 : Math.max(100, bank.bedReachMm * 0.55))) : 1
          const alongVariation = 0.91 + 0.09 * Math.cos(alongMm / 1620 + settings.seed % 31)
          const section = (acrossMm + projection.bend * settings.widthMm * 0.11) / (settings.widthMm / 2)
          const crossDrag = 1 - 0.17 * smoothstep01(Math.abs(section))
          speedMmPerSec = settings.speedMmPerSec * shallow * headDrag * alongVariation * crossDrag * projection.confidence
          if (settings.reversed) {
            alongMm = flowGuide.lengthMm - alongMm
            acrossMm = -acrossMm
            flow = { x: -flow.x, y: -flow.y }
          }
        }
      }
      if (speedMmPerSec > 0 && joined.size) {
        const seamDistance = seams.nearest(point, segment => project(segment, point), 650)?.separationMm
        if (seamDistance !== undefined) speedMmPerSec *= mix(0.28, 1, smoothstep01(seamDistance / 650))
      }
      const depthMm = depth01 * settings.depthMm
      const sample: FluidSample = { inside, visible, distanceToBankMm: separationMm, bankPointMm: nearest?.pointMm, bank: bank?.bank ?? 'open',
        bankHard: bank?.hard ?? false, bankWidthMm: bank?.bankWidthMm ?? 0, bedReachMm: bank?.bedReachMm ?? 0, wetWidthMm: bank?.wetWidthMm ?? 0,
        depthMm, depth01, flow, alongMm, acrossMm, speedMmPerSec, obstacle01: 0, wake01: 0 }
      return visible && depth01 > 0 ? applyWake(sample, solids.reaction(point, elevationMm, flow)) : sample
    }

    function applyWake(sample: FluidSample, { turn, obstacle01, wake01 }: ReturnType<typeof solids.reaction>) {
      const { flow } = sample
      if (turn) sample.flow = unit({ x: flow.x - flow.y * turn, y: flow.y + flow.x * turn })
      sample.obstacle01 = obstacle01
      sample.wake01 = wake01
      sample.speedMmPerSec *= (1 - obstacle01 * 0.93) * (1 - wake01 * 0.3)
      return sample
    }

    function updateWake(x: number, y: number, previous: FluidSample) {
      if (!previous.visible || previous.depth01 <= 0) return previous
      // Never undo a velocity change by division or inverse rotation. Only
      // an undisturbed sample still has the exact centreline velocity.
      if (previous.obstacle01 || previous.wake01) return samplePoint({ x, y })
      const reaction = solids.reaction({ x, y }, elevationMm, previous.flow)
      return reaction.obstacle01 || reaction.wake01 ? applyWake({ ...previous }, reaction) : previous
    }

    function sampleInputs() {
      if (masks.length) return
      const bounds = padBounds(ring.bounds, 1)
      if (effective) {
        // A distant tributary can change the global rank without changing the
        // winning polygon or physical bank anywhere in this piece.
        const candidates: FluidRegion[] = []
        waterIndex.search(padBounds(bounds, 6000), other => { candidates.push(other) })
        candidates.sort((a, b) => a.rank - b.rank)
        const neighbours = candidates.filter(other => joined.has(other))
        const input = JSON.stringify([area.id, area.polygonMm, elevationMm, settings.mode, settings.widthMm, settings.centerlineMm,
          settings.reversed, settings.seed, settings.depthMm, settings.speedMmPerSec,
          candidates.map(basin => [basin.area.id, basin.area.polygonMm, basin.elevationMm, basin.settings.liquid])])
        return { field: [input, bankKey(region), ...neighbours.map(bankKey)], wakes: solids.obstacleInputs(bounds, elevationMm), updateWake }
      }
      const adjacent = joined.size || waterIndex.search(bounds, other => other !== region)
      if (adjacent && regions.length > 32) return
      // The winning polygon and the order in which equidistant banks are
      // visited depend on the whole ordered water index. Only direct
      // neighbours contribute their banks. There is no recursive key walk.
      if (adjacent) waterOrder ??= JSON.stringify(regions.map(r => [r.area.id, r.area.polygonMm]))
      // Keep the shared strings intact. Serializing a long bank again
      // for every tributary can cost more than sampling the water.
      const neighbours = [...joined]
      const inputs = JSON.stringify([area.polygonMm, elevationMm, settings.mode, settings.widthMm, settings.centerlineMm,
        settings.reversed, settings.seed, settings.depthMm, settings.speedMmPerSec,
        adjacent && [region.rank, neighbours.map(r => r.rank)]])
      return { field: [inputs, bankKey(region), adjacent ? waterOrder! : '', ...neighbours.map(bankKey)],
        wakes: solids.obstacleInputs(bounds, elevationMm), updateWake }
    }

    const profile: FluidProfile = {
      area, boundsMm: ring.bounds, surfaceElevationMm: elevationMm, settings, hasReliableFlow, boundaries: intervals,
      nearestBank: (point, reachMm) => nearestLocalBank(point, reachMm)?.segment,
      unmatchedBankOverrides: overrideMatches.flatMap((_, index) => matchedOverrides.has(index) ? [] : [index]),
      sampleInputs,
      sampleKey() {
        const parts = sampleInputs()
        return parts && [...parts.field, JSON.stringify(parts.wakes.map(wake => wake.key))]
      },
      decorationKey(reachMm) {
        if (masks.length) return
        const bounds = padBounds(ring.bounds, reachMm)
        const neighbours: unknown[] = []
        // An exterior stone can enter another pond outside the sample grid.
        waterIndex.search(bounds, other => {
          if (other !== region) neighbours.push([other.rank < region.rank, other.area.polygonMm])
        })
        return JSON.stringify([settings.liquid, settings.bankWidthMm, settings.erosion,
          intervals.map(s => [s.outward.x, s.outward.y, s.decorationDensity]), neighbours, solids.decorationInputs(bounds)])
      },
      sample: (x, y) => samplePoint({ x, y }),
      sampleBoundary: (segment, t) => samplePoint(mixPoint(segment.startMm, segment.endMm, clamp01(t)), segment as EffectiveBoundary),
      canDecorate(x, y, radiusMm = 0) {
        const point = { x, y }
        const bank = nearestLocalBank(point, Math.max(900, (settings.bankWidthMm ?? 0) + radiusMm))?.segment
        if (!bank?.decorationDensity || radiusMm < 0 || isMasked(point) || solids.blocksDecoration(point, radiusMm)) return false
        const top = waterAt(point)
        if (top && top !== region) return false
        if (!radiusMm || !masks.length) return true
        return [-radiusMm, radiusMm].every(dx => [-radiusMm, radiusMm].every(dy => !isMasked({ x: x + dx, y: y + dy })))
      },
    }
    bankEditingContexts.set(profile, editing)
    return { profile, nearestLocalBank, intervals }
  }

  function shores() {
    const result: GeologicalShore[] = []
    for (const region of regions) if (region.settings.liquid === 'water') boundaries(region, solidContacts(), result)
    return result
  }

  return { areas: regions.map(region => region.area), shores, profile(area: TerrainAreaV2) {
    const region = areaMap.get(area.id)
    return region && getProfile(region).profile
  } }
}

export function createFluidProfile(view: WorldViewV2, area: TerrainAreaV2, options?: FluidFieldOptions): FluidProfile | undefined {
  return createFluidField(view, options).profile(area)
}
