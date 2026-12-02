import { distanceToSegment, pointInPolygon, polygonValid } from '../geometry/geometry.js'
import type { PointMm } from '../model/scene.js'
import { terrainRandomUnit, terrainValueNoise } from './field.js'
import type { TerrainGenerationInputV14 } from './generate.js'
import { CANYON_DETAIL_FINISH } from './recipe-capabilities.js'

export const clampUnit = (value: number) => Math.max(0, Math.min(1, value))
export function smoothRange(from: number, to: number, value: number) {
  const t = clampUnit((value - from) / (to - from))
  return t * t * (3 - 2 * t)
}
const bell = (x: number) => Math.exp(-x * x)
const tau = 2 * Math.PI
const riverNames = ['折溪苔峡', '回湾砾滩', '斜谷岩隘', '双弯林溪', '溪口深潭']
const forestNames = ['林窗旧道', '溪畔疏林', '松脊林隙', '风倒坡地', '林缘草甸']
export type ValleySide = -1 | 1

type ProfileKnot = readonly [number, number]
function sectionValue(knots: readonly ProfileKnot[], x: number) {
  const next = knots.findIndex(([at]) => at >= x)
  if (next <= 0) return knots[next < 0 ? knots.length - 1 : 0][1]
  const [a, left] = knots[next - 1], [b, right] = knots[next]
  const t = (x - a) / (b - a), f = .58 * t + .42 * smoothRange(0, 1, t)
  return left + (right - left) * f
}

// Independent breaks of the bedrock, measured across each half-valley. The
// blunt spurs and sheltered coves of the two beds terminate at different joints.
const escarpments = {
  west: {
    upper: [[0,.185],[.12,.166],[.20,.19],[.29,.215],[.35,.206],[.425,.161],[.49,.219],[.525,.288],[.568,.40],
      [.602,.429],[.63,.373],[.658,.383],[.695,.506],[.735,.578],[.767,.535],[.81,.553],[.88,.656],[.924,.624],[1,.657]],
    lower: [[0,.435],[.07,.468],[.16,.456],[.25,.429],[.34,.405],[.43,.446],[.51,.51],
      [.57,.612],[.65,.707],[.74,.778],[.83,.813],[.91,.792],[1,.864]],
  },
  east: {
    upper: [[0,.172],[.065,.171],[.113,.203],[.18,.244],[.23,.251],[.28,.203],[.324,.186],[.365,.25],[.409,.31],
      [.451,.345],[.50,.32],[.55,.289],[.59,.348],[.645,.443],[.687,.468],[.733,.428],
      [.77,.451],[.824,.542],[.882,.57],[.924,.542],[.96,.524],[1,.553]],
    lower: [[0,.399],[.10,.381],[.19,.393],[.31,.427],[.40,.453],[.50,.529],[.60,.608],
      [.70,.704],[.78,.727],[.865,.778],[.94,.755],[1,.795]],
  },
} as const

export interface CanyonPlate {
  side: ValleySide
  tip: number
  start: number
  end: number
  tipFraction: number
  penetration: number
  landwardMm: number
  noseProfile: readonly ProfileKnot[]
  backProfile: readonly ProfileKnot[]
}

// Measured from the lip to the outlet, each joint takes a fraction of the
// available wetted section. The slack water lies behind the first projecting
// block, across the channel from the blunt end of the second.
const tailwaterJoints = [
  [[.12,0],[.22,.14],[.29,.27],[.35,.25],[.407,.38],[.468,.51],[.513,.58],[.555,.56],
    [.60,.44],[.646,.23],[.684,.15],[.748,.12],[.802,.19],[.875,.10],[.945,0]],
  [[.12,0],[.236,.08],[.302,.19],[.382,.32],[.433,.30],[.49,.22],[.557,.17],[.605,.15],
    [.659,.29],[.709,.47],[.753,.57],[.783,.57],[.822,.43],[.88,.18],[.95,0]],
] as const

function canyonRockMouth(along: number, halfWidth: number, scale: number, unit: (key: string) => number) {
  const parting = .534 + .056 * unit('fall bed parting')
  const slip = Math.min(.035, Math.max(.019, halfWidth * .65 / along))
  const plates = ([-1, 1] as const).map(side => {
    const west = side < 0, tip = parting + (west ? slip * .80 : -slip * .68)
    const front = Math.min(.098, Math.max(.045, halfWidth / along * (west ? 2.16 : 1.73)))
    const rear = Math.min(.118, Math.max(.044, halfWidth / along * (west ? 1.7 : 2.45)))
    const tipFraction = front / (front + rear)
    const noseProfile: readonly ProfileKnot[] = [[0,0],[tipFraction * .25,.14],[tipFraction * .52,west ? .44 : .59],
      [tipFraction * .77,.81],[tipFraction,1],[tipFraction + (1 - tipFraction) * .23,west ? .94 : .83],
      [tipFraction + (1 - tipFraction) * .52,west ? .47 : .65],[tipFraction + (1 - tipFraction) * .79,.25],[1,0]]
    const backProfile: readonly ProfileKnot[] = [[0,0],[.11,.36],[.26,.77],[.42,west ? 1 : .80],[.59,west ? .87 : 1],
      [.74,.83],[.87,.58],[1,0]]
    return { side, tip, start: tip - front, end: tip + rear, tipFraction, noseProfile, backProfile,
      penetration: west ? 1.13 : 1.08, landwardMm: Math.min((west ? 3400 : 5100) * scale, (west ? 4.0 : 6.7) * halfWidth + 700 * scale) }
  })
  const fall = (plates[0].tip + plates[1].tip) / 2
  const pool = Math.max(...plates.map(p => p.tip)) + Math.min(.121, Math.max(.075, halfWidth * 2.4 / along))
  const outlet = pool + Math.min(.11, Math.max(.062, halfWidth * 2.35 / along))
  const station = (fraction: number) => fall + (outlet - fall) * fraction
  const tailwater = plates.map((plate, i) => ({
    side: plate.side,
    joints: tailwaterJoints[i].map(([t, cut]): ProfileKnot => [station(t), cut]),
    start: Math.max(plate.end, station(i ? .605 : .35)), end: station(i ? .95 : .684),
    landwardMm: Math.min((i ? 850 : 930) * scale, halfWidth * (i ? 1.45 : 1.55)),
  }))
  return { plates, fall, pool, outlet, tailwater }
}

export function canyonPlateWidth(plate: CanyonPlate, t: number, edge: 'nose' | 'back') {
  return sectionValue(edge === 'nose' ? plate.noseProfile : plate.backProfile, (t - plate.start) / (plate.end - plate.start))
}

/** Stations advance downstream. A bank section runs from its water edge to the outer upland. */
export function inlandLandform(input: TerrainGenerationInputV14, variant: number) {
  const { seed, kind, widthMm: width, heightMm: height } = input
  const detailedCanyon = input.finish === CANYON_DETAIL_FINISH
  const scale = Math.min(width / 24000, height / 18000), verticalScale = Math.min(2.5, Math.sqrt(scale))
  const river = kind === 'river' || kind === 'mixed', lake = kind === 'lake'
  const centerline = input.guide?.river?.centerlineMm, forest = input.guide?.woodland?.boundaryMm
  const first = centerline?.[0], last = centerline?.at(-1)
  const horizontal = first && last ? Math.abs((last.x - first.x) / width) > Math.abs((last.y - first.y) / height) : variant === 1 || variant === 3
  const reverse = first && last ? (horizontal ? first.x > last.x : first.y > last.y) : false
  const reflect = !centerline && (variant === 2 || variant === 3)
  const across = horizontal ? height : width, along = horizontal ? width : height
  const world = (u: number, t: number): PointMm => {
    const cross = (reflect ? 1 - u : u) * across, station = (reverse ? 1 - t : t) * along
    return { x: Math.round(horizontal ? station : cross), y: Math.round(horizontal ? cross : station) }
  }
  const local = (p: PointMm) => {
    const cross = (horizontal ? p.y : p.x) / across, station = (horizontal ? p.x : p.y) / along
    return { u: reflect ? 1 - cross : cross, t: reverse ? 1 - station : station }
  }
  const unit = (feature: string) => terrainRandomUnit(seed, feature)
  const noise = (feature: string, u: number, t = 0) => terrainValueNoise(seed, feature, u, t)
  let traced = centerline?.map(local)
  if (traced && (traced.at(-1)!.t - traced[0].t < .15 - 1e-10 || traced.some((p, i) => i > 0 && p.t < traced![i - 1].t))) {
    throw new Error('河流草图需要沿主要流向依次放置点，上下游间距至少为画布该方向的15%。')
  }
  if (traced?.some((p, i) => i > 0 && p.t === traced![i - 1].t)) {
    const points = traced, distance = [0]
    for (let i = 1; i < points.length; i++) distance.push(distance[i - 1] + Math.hypot(
      (points[i].u - points[i - 1].u) * across, (points[i].t - points[i - 1].t) * along))
    const total = distance.at(-1)!, t0 = points[0].t, dt = points.at(-1)!.t - t0
    // An orthogonal elbow occupies river length even when its endpoints share a row of the sketch.
    traced = points.map((p, i) => ({ u: p.u, t: .38 * p.t + .62 * (t0 + dt * distance[i] / total) }))
  }
  function traceAxis(t: number) {
    if (!traced) return 0
    const end = traced.findIndex(row => row.t >= t)
    if (end === 0) return traced[0].u
    if (end < 0) return traced.at(-1)!.u
    const a = traced[end - 1], b = traced[end], span = b.t - a.t, s = (t - a.t) / span
    const before = traced[Math.max(0, end - 2)], after = traced[Math.min(traced.length - 1, end + 1)]
    const m = (b.u - before.u) / (b.t - before.t), n = (after.u - a.u) / (after.t - a.t)
    const spine = (1 - s) * a.u + s * b.u + s * (1 - s) * ((1 - s) * (span * m - b.u + a.u) + s * (b.u - a.u - span * n))
    // Long, straight marks describe a valley axis. Meanders taper to zero at every sketched station.
    const bend = Math.min((input.guide?.river?.widthMm ?? across * .052) * .94 / across, .072,
      span * along / across * .11, Math.max(0, Math.min(spine, 1 - spine) - .08) * .55)
    return spine + bend * Math.sin(s * Math.PI) ** 2 * Math.sin(s * tau + unit('traced valley/' + end) * tau)
  }
  const phase = unit('headwater bend') * tau
  const axis = (t: number) => {
    if (traced) return Math.max(.065, Math.min(.935, traceAxis(t) + .007 * noise('traced river spine', t * 18)))
    // A longitudinal fall line carries broad valley turns. Shorter resistant beds deflect the current at a separate scale.
    const valley = [.225 + .43 * t, .36 + .20 * t + .057 * Math.sin(t * tau * .88 + phase), .24 + .44 * t,
      .51 + .065 * Math.sin(t * tau * .93 + phase), .32 + .24 * t + .076 * Math.sin(t * tau * .9 + phase)][variant]
    return valley + .033 * Math.sin(t * tau * (1.15 + .27 * unit('bend count')) + phase)
      + .012 * Math.sin(t * tau * 3.7 + phase * .54) + .008 * noise('rock partings', t * 18)
  }
  const channelWidth = input.guide?.river?.widthMm
  const half = channelWidth ? channelWidth / (across * 2) : .0255 + .0035 * unit('stream discharge')
  const mouth = detailedCanyon ? canyonRockMouth(along, half * across, scale, unit) : undefined
  const fall = mouth?.fall ?? .578 + .050 * unit('main waterfall'), riffle = .14 + unit('headwater sill') * .05
  const bridgeT = .305 + unit('crossing shelf') * .035
  function valleyBank(t: number, side: ValleySide) {
    const pool = bell((t - fall - .097) / .074), throat = bell((t - fall) / .035)
    const upperPool = bell((t - riffle - .051) / .048)
    const spur = bell((t - .45 + side * .022) / .041) + .7 * bell((t - .823 - side * .032) / .038)
    const irregular = noise('waterline/' + side, t * 19) * .16 + noise('waterline chips/' + side, t * 48) * .065
    const shoulder = bell((t - fall + (side === 1 ? .018 : .044)) / .037) + .75 * bell((t - fall - (side === 1 ? .183 : .137)) / .034)
    const halfWidth = half * (.96 + 1.08 * pool + .38 * upperPool - .32 * throat - .18 * shoulder - .23 * spur + irregular)
    const room = side === -1 ? axis(t) : 1 - axis(t)
    if (!mouth) return Math.min(halfWidth, room * .84)
    const plate = mouth.plates[side === -1 ? 0 : 1]
    const shelf = bell((t - fall) / .112), basin = bell((t - mouth.pool) / (side < 0 ? .065 : .087))
    const basinWidth = 1.04 + .72 * shelf + (side < 0 ? .85 : 1.25) * basin + .31 * upperPool - .21 * spur + irregular
    const rock = canyonPlateWidth(plate, t, 'nose') * plate.penetration
    return Math.min(half * Math.max(.37, basinWidth - rock), room * .84)
  }
  let jointStrength = 1
  function basinBank(t: number, side: ValleySide, baseline = valleyBank(t, side)) {
    if (!mouth) return baseline
    const plate = mouth.plates[side < 0 ? 0 : 1]
    if (t <= plate.start || t >= mouth.outlet + .080) return baseline
    // Erosion breaks behind the long western sill. A second spur confines the
    // tailwater on the opposite side of the bowl.
    const bed = smoothRange(plate.start, plate.tip - .016, t) * (1 - smoothRange(plate.tip + .004, plate.tip + .022, t))
    const cove = smoothRange(plate.tip + .007, plate.tip + .030, t) * (1 - smoothRange(mouth.pool, mouth.outlet, t))
    const spur = bell((t - mouth.outlet + (side < 0 ? .007 : -.008)) / (side < 0 ? .032 : .042))
    const taper = 1 - smoothRange(mouth.outlet + .048, mouth.outlet + .080, t)
    const width = baseline + half * ((side < 0 ? .45 : .09) * cove - (side < 0 ? .90 : .13) * bed - (side < 0 ? 1.07 : .89) * spur * taper)
    return Math.max(half * .14, Math.min(width, (side < 0 ? axis(t) : 1 - axis(t)) * .84))
  }
  function bank(t: number, side: ValleySide, baseline = valleyBank(t, side)) {
    const width = basinBank(t, side, baseline)
    if (!mouth || t < mouth.fall || t > mouth.outlet) return width
    const cut = sectionValue(mouth.tailwater[side < 0 ? 0 : 1].joints, t)
    if (!cut) return width
    return width - cut * (width + basinBank(t, side < 0 ? 1 : -1))
  }
  const edge = (side: ValleySide, t: number) => axis(t) + side * bank(t, side)
  // Weathered joints retreat into the west upland between harder rock noses.
  // Displace the whole cross-section so the rim, the bedding above it and the
  // footpath below it continue to describe the same bed. Both ends stay fixed.
  function westRecess(t: number, span: number) {
    if (!detailedCanyon || t < .05 || t > .62) return 0
    const shift = 1060 * bell((t - .195) / .053) - 800 * bell((t - .281) / .054)
      + 1390 * bell((t - .365) / .053) - 530 * bell((t - .451) / .065)
    return Math.max(-.18, Math.min(.18, shift * scale / span)) * jointStrength
  }
  function bankPoint(side: ValleySide, v: number, t: number) {
    const baseline = valleyBank(t, side), shore = axis(t) + side * baseline, span = (side === 1 ? 1 : 0) - shore
    const recess = side < 0 && v > 0 && v < 1 ? westRecess(t, -span * across) : 0
    const lateral = span * (v + 4 * recess * v * (1 - v))
    const cut = bank(t, side, baseline) - baseline
    if (!cut) return world(shore + lateral, t)
    const reach = Math.min(Math.abs(span), Math.max(2100 * scale / across, Math.abs(cut) * 1.8))
    return world(shore + lateral + side * cut * (1 - clampUnit(side * lateral / reach)), t)
  }
  function bankCoordinates(p: PointMm) {
    const { u, t } = local(p)
    // A rock nose can project past the old valley axis. Divide the two banks
    // inside the remaining water opening when inverting the section.
    const middle = mouth && t > mouth.fall && t < mouth.outlet ? (edge(-1, t) + edge(1, t)) / 2 : axis(t)
    const side: ValleySide = u < middle ? -1 : 1
    const baseline = valleyBank(t, side), shore = axis(t) + side * baseline, span = (side === 1 ? 1 : 0) - shore
    const cut = bank(t, side, baseline) - baseline, reach = Math.min(Math.abs(span), Math.max(2100 * scale / across, Math.abs(cut) * 1.8))
    const dry = side * (u - shore)
    // Invert the local bank cut first. Beyond its root the upland and trails
    // retain their own valley coordinates.
    const inset = dry < cut ? dry - cut : dry < reach ? (dry - cut) * reach / (reach - cut) : dry
    const section = inset / Math.abs(span)
    const recess = side < 0 && section > 0 && section < 1 ? 4 * westRecess(t, -span * across) : 0
    // Invert section = v + recess*v*(1-v). This root stays stable as the joint vanishes.
    const v = recess ? 2 * section / (1 + recess + Math.sqrt((1 + recess) ** 2 - 4 * recess * section)) : section
    return { u, t, side, v }
  }
  function trailLayout(side: ValleySide) {
    const span = Math.abs((side === -1 ? 0 : 1) - edge(side, bridgeT)) * across
    const start = Math.max(.12, Math.min(.53, 2520 * Math.sqrt(scale) / span))
    const descent = Math.min(side === -1 ? .46 : .38 + unit('east path course') * .07,
      .065 + 1.42 * Math.max(0, span - 2200 * Math.sqrt(scale)) / along)
    const narrowest = Math.min(...Array.from({ length: 16 }, (_, i) =>
      Math.abs((side === -1 ? 0 : 1) - edge(side, bridgeT + descent * i / 15)) * across))
    const freedom = traced ? smoothRange(2000, 7700, narrowest / Math.sqrt(scale)) * (1 - .83 * smoothRange(.10, .42, half * 2)) : 1
    return { start, descent, freedom, span }
  }
  const trailLayouts = [trailLayout(-1), trailLayout(1)]
  function rockBreaks(side: ValleySide, v: number) {
    const section = side < 0 ? escarpments.west : escarpments.east
    const { freedom, span } = trailLayouts[side === -1 ? 0 : 1]
    const u = clampUnit(v + .025 * Math.sin(Math.PI * v) * noise('bedrock joint shift/' + side, v * 4))
    const tilt = (unit('sedimentary tilt/' + side) - .5) * .049 * v
    // A short half-valley cannot support the same length of downstream bed as
    // a broad upland. Its spurs terminate earlier, leaving real walking room at their tips.
    const fit = (t: number) => bridgeT + (t - .321) * freedom * Math.min(1, 2.6 * span / along) + tilt
    const joint = noise('bedrock cleavage/' + side, u * 11) * Math.sin(u * Math.PI)
    // A very wide drawn river leaves a short, almost straight shelf at its bank.
    // A softer joint opens a short cove between two blunt west-bank spurs.
    const notch = side < 0 ? -.066 * bell((u - .638) / .062) + .028 * bell((u - .535) / .061)
      + .032 * bell((u - .785) / .076) : .013 * bell((u - .387) / .078) - .024 * bell((u - .50) / .083)
    const upper = fit(sectionValue(section.upper, u) + jointStrength * notch) + .008 * joint
    const lower = fit(sectionValue(section.lower, u)) - .009 * joint
    const width = Math.max(0, 1 - freedom) * .095 + (1 - jointStrength) * .045
    return { upper: upper - width, lower: lower + width }
  }
  function trailT(side: ValleySide, v: number) {
    // The trail can follow a long escarpment or shorten its bend where a sketched water body fills the valley.
    const { start, descent, freedom } = trailLayouts[side === -1 ? 0 : 1], f = smoothRange(start, .92, v)
    if (detailedCanyon) {
      const lane = side < 0 ? .59 : .54
      const sample = (cross: number) => {
        const bed = rockBreaks(side, clampUnit(cross))
        return bed.upper + (bed.lower - bed.upper) * lane
      }
      const width = Math.max(1, Math.abs((side < 0 ? 0 : 1) - edge(side, bridgeT)) * across)
      const delta = Math.min(.12, 890 * Math.sqrt(scale) / width)
      const path = (sample(v - 2 * delta) + 4 * sample(v - delta) + 6 * sample(v) + 4 * sample(v + delta) + sample(v + 2 * delta)) / 16
      return bridgeT + smoothRange(start * .94, start + .24, v) * (path - bridgeT)
    }
    return bridgeT + freedom * (descent * f
      + Math.sin(f * Math.PI) ** 2 * (.018 * noise('trail/' + side, v * 4) + (side === -1 ? .026 : -.029) * Math.sin(v * tau)))
  }
  function rims(side: ValleySide, v: number) {
    if (detailedCanyon) return rockBreaks(side, v)
    const trail = trailT(side, v), wave = .5 + .5 * Math.cos(tau * (v * (side === 1 ? 2.65 : 2.02) + phase / 8))
    const seam = noise('joint/' + side, v * 13), ledge = noise('bedding/' + side, v * 4)
    const course = (trailT(side, v + .005) - trailT(side, v - .005)) / .01
    const widthAt = (side === -1 ? 0 : 1) - edge(side, trail)
    const bankTangent = (edge(side, trail + .005) - edge(side, trail - .005)) / .01
    // Convert the actual walking half-width into this oblique valley coordinate system, including the bank's local bend.
    const clearance = (Math.min(1760, 1010 * Math.sqrt(scale)) / 2 + 360 * scale)
      * Math.hypot(course / (widthAt * across), (1 + course * (1 - v) * bankTangent / widthAt) / along)
    const margin = Math.max(clearance, side === -1 ? .092 : .075)
    const upper = Math.max(.042, trail - margin - .046 * wave - .048 * bell((v - .47) / .065) - .020 * ledge - .009 * seam - .033 * Math.exp(-v / .075))
    const lower = Math.min(.963, trail + margin + .047 * (1 - wave) + .026 * noise('toe/' + side, v * 6) + .014 * seam
      + (side === -1 ? .093 : -.024) * Math.exp(-v / .12))
    return { upper, lower }
  }
  if (detailedCanyon) {
    // If a resistant nose folds over the shelf or crowds a bend, retreat both
    // fronts until the walking band fits. The final saved road is tested again
    // against the rounded, shared boundary and its real bridge lead.
    const clearance = Math.min(1760, 1010 * Math.sqrt(scale)) * .53
    const fits = (side: ValleySide) => {
      const section = (edge: 'upper' | 'lower') => Array.from({ length: 50 }, (_, i) => {
        const v = i / 49
        return bankPoint(side, v, rims(side, v)[edge])
      })
      const front = section('upper'), toe = section('lower')
      if (!polygonValid([...front, ...toe.slice().reverse()], false)) return false
      for (let i = 0; i < 44; i++) {
        const v = i / 43, p = bankPoint(side, v, trailT(side, v))
        for (let j = 1; j < front.length; j++) {
          if (distanceToSegment(p, front[j - 1], front[j]) <= clearance || distanceToSegment(p, toe[j - 1], toe[j]) <= clearance) return false
        }
      }
      return true
    }
    for (const strength of [1, .65, .32, 0]) {
      jointStrength = strength
      if (fits(-1) && fits(1)) break
    }
  }
  const center = river ? bankPoint(1, .785, rims(1, .785).upper * .36) : world(.725, .39 + .11 * unit('meadow ridge'))
  function woodland(p: PointMm) {
    const { u, t } = local(p)
    const moisture = noise('understory pockets', u * 6.1, t * 5.6)
    if (forest) {
      const distance = Math.min(...forest.map((a, i) => distanceToSegment(p, a, forest[(i + 1) % forest.length])))
      const inside = pointInPolygon(p, forest)
      return clampUnit(.49 + (inside ? distance : -distance) / (2300 * scale) + .38 * moisture)
    }
    if (river) {
      const basin = smoothRange(.62, .94, t), foot = smoothRange(-.04, .19, u - axis(t))
      const pocket = bell((u - .24 - .09 * Math.sin(t * 9)) / .105) * smoothRange(.80, .99, t)
      return clampUnit(.08 + basin * (.23 + .62 * foot) + .40 * pocket + .24 * moisture + (kind === 'mixed' ? .21 : 0))
    }
    const opening = Math.hypot((u - .48 - .14 * Math.sin(t * 6 + variant)) / .24, (t - .58) / .36)
    return clampUnit(.11 + smoothRange(.52, 1.48, opening) * (kind === 'hill' ? .51 : .78) + .30 * moisture)
  }
  const upperLevel = Math.round(1050 * verticalScale), middleLevel = Math.round(780 * verticalScale), lowerLevel = Math.round(-440 * verticalScale)
  const benchLevel = Math.round(1820 * verticalScale)
  const name = river ? riverNames[variant] : kind === 'forest' ? forestNames[variant] : lake ? '林岸岩湖' : '草甸岩脊'
  return { width, height, scale, verticalScale, across, along, river, lake, detailedCanyon, tracedRiver: !!centerline, world, local, axis, edge, bank, bankPoint, bankCoordinates,
    trailT, rims, bridgeT, fall, mouth, riffle, center, woodland, upperLevel, middleLevel, lowerLevel, benchLevel, noise, unit, name }
}

export type InlandLandform = ReturnType<typeof inlandLandform>
