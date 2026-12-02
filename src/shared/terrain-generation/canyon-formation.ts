import type { PointMm } from '../model/scene.js'
import { VISUAL_LIMITS } from '../visual/types.js'
import { simplifyTerrainContour } from './field.js'
import { smoothRange, type InlandLandform, type ValleySide } from './inland-landform.js'

// Resistant blocks weather back from separate joints. The centres are located in the
// valley section once; their actual dimensions and bearings are measured in world space.
const uplandBeds = {
  west: [
    [.20, .55, 1940, 1830, .132, 1820], [.46, .48, 2460, 2700, -.29, 2180],
    [.68, .52, 2660, 3650, -.46, 1780], [.91, .73, 2820, 3650, .23, 1920],
  ],
  east: [
    [.18, .48, 3270, 2810, -.41, 1490], [.41, .48, 3390, 3350, .17, 1780],
    [.645, .56, 2650, 3450, -.39, 1960], [.92, .46, 3440, 3800, .29, 2090],
  ],
} as const

export function canyonUpland(form: InlandLandform, side: ValleySide) {
  const beds = uplandBeds[side < 0 ? 'west' : 'east'].map(([v, depth, half, length, angle, rise], i) => {
    const variant = form.unit('upland joint/' + side + '/' + i) - .5
    const lip = form.rims(side, v).upper, center = form.local(form.bankPoint(side, v, lip * depth))
    const bearing = angle + variant * .17
    return { center, width: half * form.scale * (.98 + variant * .13), length: Math.min(length * form.scale, form.along * lip * .88),
      x: Math.cos(bearing), y: Math.sin(bearing), rise: rise * (1 + variant * .12), skew: i % 2 ? -.22 : .26 }
  })
  return (p: PointMm) => {
    const { u, t } = form.local(p)
    const joint = form.noise('upland sandstone joints/' + side, u * 12 + t * 4, t * 12)
    const bedding = form.noise('upland beds/' + side, u * 6, t * 6)
    let height = 0
    for (const bed of beds) {
      const dx = (u - bed.center.u) * form.across * side, dy = (t - bed.center.t) * form.along
      const a = (dx * bed.x + dy * bed.y) / bed.width, b = (-dx * bed.y + dy * bed.x) / bed.length
      // The rounded rectangular noses of these inclined beds break on different
      // joints, then extend beyond the upstream edge of the scene.
      const across = Math.abs(a + bed.skew * b + .046 * joint)
      const along = Math.abs(b * (b < 0 ? .43 : 1) * (1 + .13 * a))
      const section = .56 * Math.max(across, along) + .44 * Math.hypot(across, along) + .055 * bedding
      if (section >= 1.38) continue
      const lip = section + bed.skew * a + .10 * b + .08 * joint
      const retaining = .26 * (1 - smoothRange(.83, 1.38, section))
        + .32 * (1 - smoothRange(.67, 1.02, lip)) + .42 * (1 - smoothRange(.53, .84, lip + .12 * b - .12 * a))
      const tilt = 1 - .15 * b + bed.skew * .31 * a + .043 * bedding
      height = Math.max(height, bed.rise * retaining * tilt)
    }
    return height * form.verticalScale
  }
}

// Adjacent upper beds meet behind a shallow cleft. Their shoulders come forward
// at different stations, while the upland continues beyond the scene.
const eastBeds = [
  { from:.005, to:.555, profile:[0,.35,.47,.61,.52,.53,.57,.48,.42] },
  { from:.555, to:1, profile:[.42,.55,.75,.88,.79,.71,.87,.79,.64] },
] as const
const westBeds = [
  { from:.038, to:.57, profile:[0,.50,.82,.89,.71,.83,.90,.71,.46] },
  { from:.57, to:1, profile:[.46,.53,.66,.78,.87,.82,.87,.91,.83] },
] as const

export function canyonCrowns(form: InlandLandform, side: ValleySide) {
  const beds = side > 0 ? eastBeds : westBeds
  const knots = beds.flatMap(({ from, to, profile }, index) => {
    const joint = (index: number) => (form.unit(`cap joint/${side}/${index}`) - .5) * .24
    const stations = profile.map((depth, i) => {
      const end = i === 0 || i === profile.length - 1
      const v = from + (to - from) * (i + (end ? 0 : joint(i + index * 13))) / (profile.length - 1)
      const t = form.rims(side, v).upper * depth * (end ? 1 : .98 + .30 * joint(i + index * 7))
      return { v, t }
    })
    const edge: PointMm[] = stations.flatMap((at, i) => {
      const last = stations[i - 1]
      if (!last) return [form.bankPoint(side, at.v, at.t)]
      // Long faces cross more than one recessed joint in the western wall.
      const steps = side < 0 ? Math.max(1, Math.ceil(Math.abs(at.t - last.t) / .043)) : 1
      return Array.from({ length: steps }, (_, j) => {
        const f = (j + 1) / steps
        return form.bankPoint(side, last.v + (at.v - last.v) * f, last.t + (at.t - last.t) * f)
      })
    })
    return index ? edge.slice(1) : edge
  })
  // Weathering rounds a nose in plan as well as in section. Cut back the
  // original control corner in millimetres before saving the editable curve.
  const rounded = knots.flatMap((p, i) => {
    if (!i || i === knots.length - 1) return [p]
    const before = knots[i - 1], after = knots[i + 1]
    const a = Math.hypot(before.x - p.x, before.y - p.y), b = Math.hypot(after.x - p.x, after.y - p.y)
    const cosine = ((p.x - before.x) * (after.x - p.x) + (p.y - before.y) * (after.y - p.y)) / (a * b)
    if (cosine > .89) return [p]
    const reach = Math.min(1200 * form.scale, a * .48, b * .48)
    return [before, after].map((q, j) => ({
      x: Math.round(p.x + (q.x - p.x) * reach / (j ? b : a)),
      y: Math.round(p.y + (q.y - p.y) * reach / (j ? b : a)),
    }))
  })
  let crest = rounded
  for (let error = 16 * form.scale; crest.length - 1 > VISUAL_LIMITS.segmentsPerBoundary; error *= 2) {
    crest = simplifyTerrainContour({ closed: false, points: rounded }, error)
  }
  return [{ v: .71, knots: crest, sideExit: true }]
}

/** Three erosion fronts, each with its own finite lateral extent. Shallow upper surfaces
 * end in a much steeper face. The creek clips the noses to its actual wetted boundary. */
export function canyonSlopeHeight(form: InlandLandform, side: ValleySide, v: number, t: number, rim: number,
  bottom: number, high: number, distanceToWater: number, joint: number, bedding: number) {
  const s = form.scale, z = form.verticalScale
  const depth = Math.max(0, (t - rim) * form.along / s), lateral = Math.abs(v) * form.across / s
  const bulge = (center: number, breadth: number) => {
    const u = (v - center) / breadth
    return Math.exp(-u * u)
  }
  const terrace = (edge: number, face: number) => 1 - smoothRange(edge - face, edge + face * .24, depth)
  const cut = 430 * joint + 220 * bedding
  const ledgeA = terrace(850 + 610 * bulge(.24, .14) + 390 * bulge(.69, .16) + cut, 230)
  const ledgeB = terrace(2140 + 1430 * bulge(.12, .17) - 760 * bulge(.46, .12) + 940 * bulge(.76, .14) + cut * 1.5, 390)
  const ledgeC = terrace(3810 + 1070 * bulge(.14, .22) - 1680 * bulge(.48, .14) + 1570 * bulge(.81, .21) + cut * 1.7, 610)
  const spur = Math.min(1.25, .92 * bulge(.12, .13) + .81 * bulge(.43, .16) + .93 * bulge(.83, .23))
  const foot = .21 * ledgeA + .30 * ledgeB + .41 * ledgeC + .08 / (1 + depth / 4400)
  const longFace = Math.max(0, 1 - Math.abs(depth - 1900 - lateral * (side < 0 ? .10 : .062) + cut) / 1950)
  const rocky = (640 * spur * smoothRange(.04, .65, longFace) + 104 * joint + 65 * bedding) * z
  const shore = smoothRange(20 * s, (420 + 170 * (1 + joint)) * s, distanceToWater)
  return bottom + shore * ((high - bottom) * foot + rocky) +
    resistantCanyonBeds(form, side, v, t, distanceToWater, joint, bedding)
}

const eastRibs = [
  [-.02, .64, -.035, .235, .072, 1180, 900], [-.045, .48, .124, .225, .028, 890, 990],
  [.17, .86, .112, .150, .019, 890, 690],
] as const
const westRibs = [
  [.028, .68, -.125, .263, -.033, 1030, 950], [-.051, .73, .032, .235, .042, 1150, 1280],
  [-.015, .65, .205, .132, -.042, 880, 830],
] as const

/** Inclined beds exposed across the valley floor. Two breaks lead down from the hard cap
 * to the softer shale. At the mouth their short ends continue to the saved waterline. */
function resistantCanyonBeds(form: InlandLandform, side: ValleySide, v: number, t: number,
  distanceToWater: number, joint: number, bedding: number) {
  let uplift = 0
  for (const [start, end, offset, dip, bow, breadth, rise] of side > 0 ? eastRibs : westRibs) {
    const along = (v - start) / (end - start)
    if (along < 0 || along > 1) continue
    const endWall = smoothRange(0, .12, along) * (1 - smoothRange(.76, 1, along))
    const crest = form.fall + offset + dip * along + bow * Math.sin(along * Math.PI) + .009 * joint + .004 * bedding
    const across = (t - crest) * form.along / (form.scale * breadth)
    const crown = smoothRange(-1.6, -.25, across) * (1 - .32 * smoothRange(-.11, .09, across)
      - .53 * smoothRange(.28, .64, across) - .15 * smoothRange(.68, 1.23, across))
    uplift = Math.max(uplift, endWall * crown * rise * (.91 + .13 * bedding + .12 * joint))
  }
  const mouth = form.fall + (side > 0 ? -.006 : .008)
  let toe = 0
  for (const station of side > 0 ? [mouth, form.fall + .185] : [mouth, .915]) {
    const along = Math.abs(t - station) / (side > 0 ? .047 : .036)
    toe = Math.max(toe, (side > 0 ? 510 : 390) * (1 - smoothRange(.10, 1.15, along)) *
      (1 - smoothRange(.014, side > 0 ? .14 : .10, v)))
  }
  return form.verticalScale * (toe + uplift * smoothRange(29 * form.scale, 560 * form.scale, distanceToWater))
}
