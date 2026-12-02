import type { PointMm } from '../model/scene.js'
import { terrainValueNoise } from '../terrain-generation/field.js'
import type { NaturalEdgeStyle } from './natural-edge-finish.js'

const profiles: Record<NaturalEdgeStyle['form'], { depth: number[]; fall: number[]; light: number[]; ledges: number[] }> = {
  // The shallow parts of the section are the actual places where soil can collect.
  layered: { depth: [0, .07, .17, .29, .39, .53, .65, .79, .89, 1], fall: [0, .14, .15, .41, .42, .66, .67, .88, .90, 1],
    light: [.88, .28, .72, .24, .62, .18, .57, .14, .40], ledges: [2, 4, 6, 8] },
  stone: { depth: [0, .11, .34, .71, 1], fall: [0, .10, .30, .71, 1], light: [.84, .52, .40, .28], ledges: [1] },
  earth: { depth: [0, .17, .40, .68, 1], fall: [0, .10, .35, .75, 1], light: [.86, .75, .59, .42], ledges: [1, 3] },
  waterfall: { depth: [0, .16, .43, .72, 1], fall: [0, .19, .54, .86, 1], light: [.30, .44, .59, .72], ledges: [] },
}

export function edgePatternNoise(style: NaturalEdgeStyle, at: PointMm, key: string, scale = 1) {
  return terrainValueNoise('natural-edge-v1', key, at.x / (style.grainMm * scale), at.y / (style.grainMm * scale))
}

const clamp = (t: number) => Math.max(0, Math.min(1, t))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (t: number) => { const u = clamp(t); return u * u * (3 - 2 * u) }

/** Broad separations stay locked to the physical lip even when a view splits
 * it into a different number of faces. Each stream wets a different patch below. */
export function mountainWaterfallChannels(style: NaturalEdgeStyle, start: PointMm, end: PointMm) {
  const x = end.x - start.x, y = end.y - start.y, length = Math.hypot(x, y)
  const count = Math.min(7, Math.max(2, Math.round(length / 455)))
  const lobes = Array.from({ length: count }, (_, i) => {
    const station = (i + .5) / count
    const site = { x: start.x + x * station, y: start.y + y * station }
    const split = edgePatternNoise(style, site, 'mountain cataract veins', .26)
    const kick = edgePatternNoise(style, site, 'mountain cataract phase', .47)
    const weight = edgePatternNoise(style, site, 'mountain cataract mass', .62)
    return {
      station: (i + .5 + split * .30) / count,
      width: (.21 + (weight + 1) * .075) / count,
      drift: (.15 * kick + (i % 2 ? -.096 : .095)) / count,
      brightFrom: .035 + (i % 3) * .115 + .12 * (kick + 1),
      brightUntil: .69 + .11 * (i % 3) + .14 * (split + 1),
      intensity: .67 + .22 * (weight + 1),
    }
  })
  return { start, x, y, length, lobes }
}
type MountainFall = ReturnType<typeof mountainWaterfallChannels>

/** A falling ribbon drifts and widens as it aerates. Both views sample it in world space. */
export function waterfallFacePattern(style: NaturalEdgeStyle, at: PointMm, down: number, mountain?: MountainFall) {
  if (mountain) {
    const along = ((at.x - mountain.start.x) * mountain.x + (at.y - mountain.start.y) * mountain.y) / mountain.length ** 2
    const advected = { x: at.x + down * style.grainMm * .48, y: at.y + down * style.grainMm * .24 }
    const breakup = edgePatternNoise(style, advected, 'mountain waterfall breakup', .32)
    let white = 0
    for (const lobe of mountain.lobes) {
      const axis = lobe.station + lobe.drift * down ** 1.48
      const side = Math.abs(along - axis) / (lobe.width * (.62 + .39 * down + .23 * breakup))
      const form = smooth(1.37 - side) * smooth((down - lobe.brightFrom) / .23) * smooth((lobe.brightUntil - down) / .30)
      white = Math.max(white, form * lobe.intensity)
    }
    const foam = clamp(white * (.91 + .29 * breakup))
    const center = .49 + breakup * .24
    const width = foam * (.58 + down * .24)
    return { tone: clamp(.20 + down * .24 + foam * .21 + breakup * .14),
      start: clamp(center - width * .61), end: clamp(center + width * .39),
      foamTone: clamp(.43 + foam * .58 + breakup * .09) }
  }
  const channel = edgePatternNoise(style, at, 'waterfall channel', .53)
  const phase = { x: at.x + down * style.grainMm * .34, y: at.y + down * style.grainMm }
  const turbulence = edgePatternNoise(style, phase, 'waterfall turbulence', .52)
  const foam = clamp(.13 + down * .65 + channel * .50 + turbulence * .29)
  const center = .51 + turbulence * .23 + channel * .08
  const width = foam * (.19 + down * .34)
  return {
    tone: clamp(.21 + down * .53 + channel * .17 + turbulence * .09),
    start: clamp(center - width * .58),
    end: clamp(center + width * .42),
    foamTone: clamp(.61 + foam * .43),
  }
}

/** A broad bed may project or taper into its neighbor. Work in increments so
 * every section stays ordered when a shelf pinches out or opens into a ledge. */
function weatheredLedges(style: NaturalEdgeStyle, at: PointMm, reach: number, weathering: number) {
  const strata = profiles.layered
  const tilt = edgePatternNoise(style, at, 'bed inclination', 3.8)
  const bedding = [0, 1, 2, 3, 4].map(bed => {
    const seam = edgePatternNoise(style, at, `sedimentary bed ${bed}`, 2.15)
    const fracture = edgePatternNoise(style, at, `fractured block ${bed}`, .65)
    const exposed = clamp(.43 + seam * 1.27 + fracture * .35 + tilt * .29)
    return { exposed, fracture }
  })
  const beds = strata.light.map((originalTone, index) => {
    const ledge = index > 0 && index % 2 === 0
    const { exposed, fracture } = bedding[Math.floor((index + 1) / 2)]
    const ordinaryWidth = strata.depth[index + 1] - strata.depth[index]
    const ordinaryFall = strata.fall[index + 1] - strata.fall[index]
    const width = ledge ? .006 + .34 * exposed ** 2.2 : ordinaryWidth * (.63 + .51 * (fracture + 1))
    const fall = ledge ? ordinaryFall + .15 * (1 - exposed) ** 2.4 : ordinaryFall * (.66 + exposed * .55 + fracture * .33)
    const faceTone = index === 0 ? .57 + .23 * tilt : .25 + .20 * exposed + .16 * fracture
    const tone = ledge ? mix(faceTone, .86, exposed ** 1.85) : faceTone
    return { width: mix(ordinaryWidth, width, weathering), fall: mix(ordinaryFall, fall, weathering),
      tone: mix(originalTone, tone, weathering), exposed, ledge }
  })
  const width = beds.reduce((sum, bed) => sum + bed.width, 0), drop = beds.reduce((sum, bed) => sum + bed.fall, 0)
  const rows = [{ reach: 0, fall: 0 }]
  for (const bed of beds) rows.push({ reach: rows.at(-1)!.reach + reach * bed.width / width, fall: rows.at(-1)!.fall + bed.fall / drop })
  rows[rows.length - 1] = { reach, fall: 1 }
  return { reach, rows, light: beds.map(bed => bed.tone),
    ledges: beds.flatMap((bed, i) => bed.ledge && bed.exposed > .35 ? [i] : []) }
}

export function naturalEdgeSection(style: NaturalEdgeStyle, at: PointMm, riseMm: number, mountainFall = false) {
  const profile = profiles[style.form]
  const broad = edgePatternNoise(style, at, 'width', 2)
  const jog = edgePatternNoise(style, at, 'jog', .48)
  const layered = style.form === 'layered'
  const maxReach = style.form === 'earth' ? Math.max(350, riseMm * 1.55)
    : Math.max(240, riseMm * (1.12 + (layered ? .73 * (style.weathering ?? 0) : 0)))
  const reachFactor = mountainFall && style.form === 'waterfall' ? .66 + .25 * broad + .23 * jog
    : layered ? .74 + .31 * broad + .14 * jog : .82 + .15 * broad + .07 * jog
  const reach = Math.min(style.widthMm, maxReach) * reachFactor
  if (layered && style.weathering) return weatheredLedges(style, at, reach, style.weathering)
  const bend = layered ? .085 * edgePatternNoise(style, at, 'bend', 2.3) : .022 * broad
  const ledgeStrength = profile.light.map((_, i) => {
    if (!layered || i === 0) return 1
    const exposure = edgePatternNoise(style, at, `exposed bed ${Math.ceil(i / 2)}`, 1.23)
    return Math.max(0, Math.min(1, .61 + exposure * 1.18 + jog * .17))
  })
  const rows = profile.depth.map((depth, i) => {
    const dip = layered && i > 0 && i < profile.depth.length - 1 ? edgePatternNoise(style, at, `bed dip ${i}`, .80) * .023 : 0
    return { reach: depth === 0 ? 0 : reach * (depth + Math.sin(depth * Math.PI) * bend + dip),
      fall: profile.fall[i] + Math.sin(profile.fall[i] * Math.PI) * bend * .40 }
  })
  if (layered) for (const i of profile.ledges) {
    const shelf = rows[i + 1].reach - rows[i].reach, strength = ledgeStrength[i]
    rows[i + 1].reach -= shelf * (1 - strength) * .79
    const rise = rows[i + 2]?.fall ?? 1
    rows[i + 1].fall += (rise - rows[i + 1].fall) * (1 - strength) * .34
  }
  return { reach, rows, light: profile.light.map((tone, i) => {
    const strength = ledgeStrength[i]
    return layered ? .48 + (tone - .48) * strength : tone
  }), ledges: profile.ledges.filter(i => ledgeStrength[i] > .32) }
}

type EdgeSection = ReturnType<typeof naturalEdgeSection>

export function weatheredRockTone(style: NaturalEdgeStyle, at: PointMm, section: EdgeSection, i: number, wetFoot: boolean) {
  const weathering = style.weathering ?? 0
  const mineral = edgePatternNoise(style, at, 'broad mineral pigment', 2.2)
  const grain = edgePatternNoise(style, at, 'grain of exposed stone', .42)
  const wet = wetFoot ? section.rows[i].fall ** 1.6 * .24 : section.rows[i].fall * .055
  return section.light[i] + weathering * (mineral * .24 + grain * .075 - wet)
}

/** Sediment grows where a shelf is wide enough and close to horizontal. A
 * wet foot favors moss just above the water while keeping the water clear. */
export function weatheredLedgeCover(style: NaturalEdgeStyle, at: PointMm, section: EdgeSection, i: number, riseMm: number, wetFoot: boolean, paintedReach = section.reach) {
  if (!section.ledges.includes(i) || !style.grass) return 0
  const from = section.rows[i], to = section.rows[i + 1]
  const widthMm = (to.reach - from.reach) * paintedReach / section.reach
  if (widthMm < 65 || wetFoot && from.fall > .70) return 0
  const slope = (to.fall - from.fall) * riseMm / widthMm
  const soil = edgePatternNoise(style, at, `shelf sediment ${i}`, 1.24)
  const patch = edgePatternNoise(style, at, `shelf moss ${i}`, .43)
  return clamp(style.grass * 1.46 + soil * .83 + patch * .41 - slope * .53 - .64)
}

const component = (color: string, offset: number) => parseInt(color.slice(offset, offset + 2), 16)
export function naturalEdgeColor(style: NaturalEdgeStyle, tone: number, light = 1): string {
  const mix = Math.max(0, Math.min(1, tone))
  const colors = [1, 3, 5].map(offset => {
    const channel = component(style.color, offset)
    return Math.min(255, Math.max(0, Math.round((channel + (component(style.accentColor, offset) - channel) * mix) * light)))
  })
  return '#' + colors.map(value => value.toString(16).padStart(2, '0')).join('')
}
