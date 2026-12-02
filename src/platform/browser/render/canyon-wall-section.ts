import type { PointMm } from '../../../shared/model/scene.js'
import type { NaturalEdgeStyle } from '../../../shared/visual/natural-edge-finish.js'
import { edgePatternNoise } from '../../../shared/visual/natural-edge-profile.js'

const clamp = (value: number) => Math.max(0, Math.min(1, value))
const smooth = (value: number) => {
  const t = clamp(value)
  return t * t * (3 - 2 * t)
}

type CanyonWallRow = { reach: number; fall: number }

/** Independent resistant beds taper at cross joints. Their tops, recessed fronts and
 * soil pockets are sampled on the same world coordinates in the map and mesh. */
export function canyonWallSection(style: NaturalEdgeStyle, p: PointMm, rise: number, crestMm = rise, wetFoot = false) {
  const grain = (key: string, scale: number) => edgePatternNoise(style, p, key, scale)
  const bed = grain('canyon outcrop', 1.8), joint = grain('canyon transverse cleavage', .59)
  const incision = .89 * joint + .29 * bed + .12 * grain('tip splinter', .29)
  const fault = smooth((.15 - Math.abs(incision)) / .15), age = style.weathering ?? 0
  const cap = smooth((.16 + .97 * grain('rounded cap', 1.38) - .46 * joint) * 1.7)
  const upper = smooth((.24 + .93 * bed + .53 * grain('upper sandstone platform', .88)) * 1.54)
  const lower = smooth((.26 - .76 * bed + .84 * grain('lower sandstone platform', 1.0)) * 1.49)
  // Inclined beds have elevations in the rock, independent of the height
  // of the exposed wall. A shelf enters or leaves the face at its actual foot.
  const interval = 1480
  const datum = p.x * .046 - p.y * .108 + 230 * bed + 85 * joint
  const depth = ((crestMm - datum) % interval + interval) % interval
  const minimum = Math.max(1, rise)
  const outcrop = (distance: number) => smooth(distance / (interval * .18)) * smooth((rise - distance) / (interval * .27))
  const firstBed = Math.floor((crestMm - datum) / interval)
  const beds = firstBed % 2 ? [lower, upper] : [upper, lower]
  const parting = [cap * (.64 + .36 * (1 - fault)), beds[0] * outcrop(depth), beds[1] * outcrop(depth + interval)]
  const surfaces = [parting[0], 0, parting[1], 0, parting[2], 0]
  const capFall = .065 + .065 * (1 - parting[0])
  const upperFall = Math.max(capFall, clamp(depth / minimum))
  const upperShelf = Math.min(1, upperFall + 70 * parting[1] / minimum)
  const lowerFall = Math.max(upperShelf, clamp((depth + interval) / minimum))
  const lowerShelf = Math.min(1, lowerFall + 105 * parting[2] / minimum)
  const heights = [capFall, upperFall, upperShelf, lowerFall, lowerShelf, 1]
  const extent = Math.min(style.widthMm, Math.max(0, rise) * 1.30)
  // The massive face stays sloped when no parting is exposed. Only the
  // resistant ledges add a shelf; merging rows then have identical geometry.
  const slopeRun = extent * (.21 + age * (.10 + .12 * cap + .12 * (1 - fault)))
  const shelfWidths = [extent * age * .30 * parting[0], 0, extent * age * .45 * parting[1],
    0, extent * age * .38 * parting[2], 0]
  const rows: CanyonWallRow[] = [{ reach: 0, fall: 0 }]
  for (let i = 0; i < heights.length; i++) {
    const previous = rows[i], drop = heights[i] - previous.fall
    rows.push({ reach: previous.reach + slopeRun * drop + shelfWidths[i], fall: heights[i] })
  }
  const reach = rows.at(-1)!.reach
  const body = .52 + .16 * bed + .10 * joint - .13 * fault
  const light = [body + .30 * parting[0], body - .13 * parting[0],
    body + .32 * parting[1], body - .20 * parting[1], body + .32 * parting[2], body - .19 * parting[2]]
  const ledges = surfaces.flatMap((exposed, i) => exposed > .20 ? [i] : [])
  const sediment = grain('ledge sediment', 1.17), lichen = grain('moss islands', .31)
  const moss = surfaces.map((exposed, i) => {
    const pocket = smooth((exposed * .72 + sediment * .53 + lichen * .27 - (i === 0 ? .54 : .42)) / .53)
    return style.grass * pocket * (1 - fault)
  })
  const wetRock = wetFoot ? wetRockBeds(style, p, rise, crestMm, rows, shelfWidths, fault) : undefined
  return { reach, rows, light, ledges, surfaces, moss, fault, sediment, lichen, wetRock }
}

export type CanyonWallSection = ReturnType<typeof canyonWallSection>

function wetRockBeds(style: NaturalEdgeStyle, crest: PointMm, rise: number, crestMm: number,
  rows: CanyonWallRow[], shelfWidths: number[], fault: number) {
  const ledgeExposure: number[] = [], dampness: number[] = []
  for (const [i, width] of shelfWidths.entries()) {
    const down = (rows[i].fall + rows[i + 1].fall) / 2
    const z = crestMm - down * rise
    // Following the bed elevation keeps a highlight attached to the same
    // mineral patch where a neighbouring section exposes that bed again.
    const point = { x: crest.x + z * .36, y: crest.y - z * .24 }
    const stone = edgePatternNoise(style, point, 'wet sandstone', .72)
    const chips = edgePatternNoise(style, point, 'wet sandstone breaks', .22)
    const intact = smooth((.22 + 1.08 * stone + .49 * chips - .38 * fault) / .71)
    ledgeExposure.push(smooth(width / 112) * intact)
    const splash = smooth(1 - (1 - down) * rise / (style.grainMm * 1.21))
    dampness.push(smooth(.31 + .43 * splash - .25 * stone - .13 * chips + .27 * fault - .21 * ledgeExposure[i]))
  }
  return { ledgeExposure, dampness }
}

export function canyonWetRockTone(wetRock: CanyonWallSection['wetRock'], row: number, baseTone: number) {
  if (!wetRock) return baseTone
  const exposure = wetRock.ledgeExposure[row]
  const shade = (.12 + .57 * wetRock.dampness[row]) * (1 - .87 * exposure)
  return baseTone - Math.max(0, baseTone - .24) * shade + .035 * exposure
}
