import type { PointMm } from '../../../shared/model/scene.js'
import type { NaturalEdgeStyle } from '../../../shared/visual/natural-edge-finish.js'
import { edgePatternNoise, mountainWaterfallChannels, naturalEdgeColor, naturalEdgeSection, waterfallFacePattern, weatheredLedgeCover, weatheredRockTone } from '../../../shared/visual/natural-edge-profile.js'
import type { TerrainBandCell } from './terrain-edge-bands.js'
import { mixPoints } from './terrain-edge-bands.js'

function fill(ctx: CanvasRenderingContext2D, points: PointMm[], color: string | CanvasGradient) {
  ctx.beginPath()
  for (const [i, p] of points.entries()) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y) }
  ctx.closePath(); ctx.fillStyle = color; ctx.fill()
}

const offset = (p: PointMm, dx: number, dy: number): PointMm => ({ x: p.x + dx, y: p.y + dy })

function clump(ctx: CanvasRenderingContext2D, p: PointMm, style: NaturalEdgeStyle, size: number, axis: PointMm, seed: number, light: number, crest = false) {
  const greens = light < .93 ? ['#41472C', '#626438', '#8F884D', '#A09A5C'] : ['#4D542F', '#646B3E', '#84834A', '#A8A05A']
  if (crest) {
    const pigment = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, size)
    pigment.addColorStop(0, `${greens[0]}B8`)
    pigment.addColorStop(.59, `${greens[1]}91`)
    pigment.addColorStop(1, `${greens[1]}00`)
    ctx.fillStyle = pigment
    ctx.beginPath(); ctx.ellipse(p.x, p.y, size, size * .67, Math.atan2(axis.y, axis.x), 0, Math.PI * 2); ctx.fill()
  } else {
    const ox = axis.x * size, oy = axis.y * size
    fill(ctx, [offset(p, -ox - oy * .25, -oy + ox * .25), offset(p, -ox * .65 + oy * .40, -oy * .65 - ox * .40),
      offset(p, ox * .22 + oy * .60, oy * .22 - ox * .60), offset(p, ox + oy * .18, oy - ox * .18),
      offset(p, ox * .63 - oy * .38, oy * .63 + ox * .38), offset(p, -oy * .43, ox * .43)], greens[0])
  }
  for (let i = 0; i < 9; i++) {
    const spread = (i / 4 - 1) * size
    const cross = (edgePatternNoise(style, p, `plant/${seed}/${i}`, .5) - .05) * size * (crest ? .74 : .40)
    const q = offset(p, axis.x * spread + axis.y * cross, axis.y * spread - axis.x * cross)
    const r = size * (.10 + (i % 4) * .035)
    ctx.fillStyle = greens[1 + (i + seed) % 3]
    ctx.beginPath(); ctx.ellipse(q.x, q.y, r, r * .47, i, 0, Math.PI * 2); ctx.fill()
  }
}

function stone(ctx: CanvasRenderingContext2D, p: PointMm, style: NaturalEdgeStyle, size: number, axis: PointMm, seed: number, light: number) {
  const shape = Array.from({ length: 6 }, (_, i) => {
    const a = i * Math.PI / 3 + seed
    const r = size * (.80 + .30 * edgePatternNoise(style, p, `scree/${seed}/${i}`, .45))
    return offset(p, axis.x * Math.cos(a) * r - axis.y * Math.sin(a) * r * .62, axis.y * Math.cos(a) * r + axis.x * Math.sin(a) * r * .62)
  })
  fill(ctx, shape.map(p => offset(p, size * .04, size * .19)), naturalEdgeColor(style, .03, light * .76))
  fill(ctx, shape, naturalEdgeColor(style, .36 + .18 * (seed % 3), light))
  fill(ctx, [shape[3], shape[4], shape[5], offset(p, size * .16, -size * .19), shape[2]], naturalEdgeColor(style, .66 + .11 * (seed % 3), light))
}

type EdgeQuad = [PointMm, PointMm, PointMm, PointMm]

function sampleFace([a, b, c, d]: EdgeQuad, along: number, down: number) {
  return mixPoints(mixPoints(a, b, along), mixPoints(d, c, along), down)
}

function paintLedgeMoss(ctx: CanvasRenderingContext2D, ring: EdgeQuad, style: NaturalEdgeStyle, at: PointMm,
  row: number, cover: number, light: number) {
  const soil = edgePatternNoise(style, at, `moss shape ${row}`, .64)
  const start = Math.max(.02, .41 - cover * .54 + soil * .24)
  const end = Math.min(.98, start + .25 + cover * .76)
  const samples = Math.ceil(7 + cover * 13)
  const p = (u: number, v: number) => sampleFace(ring, start + (end - start) * u, v)
  const reach = Math.hypot(ring[0].x - ring[3].x, ring[0].y - ring[3].y)
  const center = .48 + .22 * soil, width = Math.min(.19 + cover * .29, center - .04, .96 - center)
  const side = (u: number, sign: number) => {
    const seed = edgePatternNoise(style, p(u, center), `moss ragged edge ${row}/${sign}`, .19)
    const irregular = Math.max(.015, Math.min(center, 1 - center, width + seed * .14))
    return p(u, center + sign * Math.sin(Math.PI * u) ** .65 * irregular)
  }
  const border = Array.from({ length: 7 }, (_, i) => i / 6)
  const greens = light < .95 ? ['#41422A', '#5C5D32', '#777242', '#949050', '#BAB06D']
    : ['#52532B', '#6D6F3A', '#878146', '#A09B55', '#BEB36C']
  ctx.globalAlpha = .74
  fill(ctx, [...border.map(u => side(u, -1)), ...border.toReversed().map(u => side(u, 1))], greens[0])
  ctx.globalAlpha = 1
  for (let i = 0; i < samples; i++) {
    const u = (i + .5) / samples
    const seed = edgePatternNoise(style, p(u, center), `moss buds ${row}/${i}`, .27)
    const sample = p(u, center + width * seed * .7)
    ctx.fillStyle = greens[1 + (i % 4)]
    ctx.globalAlpha = .66 + seed * .22
    ctx.beginPath(); ctx.ellipse(sample.x, sample.y, 26 + cover * 44 + seed * 19,
      Math.max(10, Math.min(45, reach * (.06 + cover * .055))), soil * Math.PI + seed, 0, Math.PI * 2); ctx.fill()
  }
  ctx.globalAlpha = 1
}

function paintWeatheredRock(ctx: CanvasRenderingContext2D, ring: EdgeQuad, style: NaturalEdgeStyle, at: PointMm,
  row: number, raised: boolean, tone: [number, number], seams: [number, number], light: number, isToe: boolean) {
  const [a, b] = ring, midpoint = sampleFace(ring, .5, .49)
  const baseTone = (tone[0] + tone[1]) * .5
  const crest = sampleFace(ring, .5, 0), foot = sampleFace(ring, .5, 1)
  if (isToe) {
    const soil = ctx.createLinearGradient(crest.x, crest.y, foot.x, foot.y)
    const pigment = naturalEdgeColor(style, baseTone, light)
    soil.addColorStop(0, naturalEdgeColor(style, seams[0], light))
    soil.addColorStop(.35, `${pigment}D6`); soil.addColorStop(1, `${pigment}00`)
    fill(ctx, ring, soil)
    return
  }
  const shade = ctx.createLinearGradient(a.x, a.y, b.x, b.y)
  shade.addColorStop(0, naturalEdgeColor(style, tone[0], light))
  shade.addColorStop(1, naturalEdgeColor(style, tone[1], light))
  fill(ctx, ring, shade)
  const mineral = edgePatternNoise(style, midpoint, `mineral seam ${row}`, 1.37)
  const fracture = edgePatternNoise(style, at, `vertical fracture ${row}`, .46)
  const bed = ctx.createLinearGradient(crest.x, crest.y, foot.x, foot.y)
  bed.addColorStop(0, naturalEdgeColor(style, seams[0], light))
  bed.addColorStop(.31, `${naturalEdgeColor(style, baseTone + mineral * .14 + (raised ? .16 : .04), light)}44`)
  bed.addColorStop(.67, `${naturalEdgeColor(style, baseTone - .085 + fracture * .13, light)}4C`)
  bed.addColorStop(1, naturalEdgeColor(style, seams[1], light))
  fill(ctx, ring, bed)
  const p = (u: number, v: number) => sampleFace(ring, Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v)))
  if (raised && mineral > -.28) {
    const shift = fracture * .16
    const crest = p(.48, .17), foot = p(.55, .87), left = p(.03, .49), right = p(.98, .44 - shift)
    const top = p(.22, .10 + shift), end = p(.78, .22 - shift), underside = p(.76, .82), lip = p(.28, .64 + shift)
    const wash = ctx.createLinearGradient(crest.x, crest.y, foot.x, foot.y)
    const gleam = naturalEdgeColor(style, baseTone + .27, light)
    const shadow = naturalEdgeColor(style, baseTone - .24, light)
    wash.addColorStop(0, `${gleam}00`); wash.addColorStop(.31, `${gleam}AE`)
    wash.addColorStop(.67, `${shadow}55`); wash.addColorStop(1, `${shadow}00`)
    ctx.fillStyle = wash
    ctx.beginPath(); ctx.moveTo(left.x, left.y); ctx.bezierCurveTo(top.x, top.y, end.x, end.y, right.x, right.y)
    ctx.bezierCurveTo(underside.x, underside.y, lip.x, lip.y, left.x, left.y); ctx.fill()
  }
  if (fracture > (raised ? .32 : .035)) {
    const cut = .35 + mineral * .26, drift = .20 + .24 * fracture
    const start = p(cut, .03), turn = p(cut - .09, .43), end = p(cut + drift, .94)
    const shade = ctx.createLinearGradient(start.x, start.y, end.x, end.y)
    const pigment = naturalEdgeColor(style, baseTone - .31, light * .88)
    shade.addColorStop(0, `${pigment}00`); shade.addColorStop(.42, pigment); shade.addColorStop(1, `${pigment}00`)
    ctx.strokeStyle = shade; ctx.lineWidth = 24 + 47 * Math.max(0, fracture)
    ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.lineTo(turn.x, turn.y); ctx.lineTo(end.x, end.y); ctx.stroke()
  }
  const grain = edgePatternNoise(style, midpoint, `rock chips ${row}`, .36)
  if (grain > -.35) {
    for (let chip = 0; chip < 3; chip++) {
      const u = .13 + chip * .28 + grain * .14, v = .19 + ((chip + row) % 3) * .24 + fracture * .12
      const grainAt = p(u, v)
      ctx.fillStyle = naturalEdgeColor(style, baseTone + (chip % 2 ? -.15 : .13), light)
      ctx.beginPath(); ctx.ellipse(grainAt.x, grainAt.y, 18 + 28 * (grain + .4), 11, grain * 2, 0, Math.PI * 2); ctx.fill()
    }
  }
}

/** Small soil pockets on the upper lip. The caller clips to the visible high surface. */
export function drawWeatheredCrest(ctx: CanvasRenderingContext2D, cell: TerrainBandCell, lightDeg: number) {
  const [a, b] = cell.top, style = cell.edge.naturalFinish!
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  if (!length) return
  const axis = { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
  const direction = lightDeg * Math.PI / 180
  const light = 1 + .22 * (axis.y * Math.cos(direction) - axis.x * Math.sin(direction))
  const count = Math.min(108, Math.ceil(length / Math.max(370, style.grainMm * .32)))
  const reach = Math.min(880, style.widthMm * .40)
  for (let i = 0; i < count; i++) {
    const at = mixPoints(a, b, (i + .5) / count)
    const soil = edgePatternNoise(style, at, 'crest sediment', 1.4)
    const grit = edgePatternNoise(style, at, 'crest fissures', .33)
    const cover = style.grass * (style.weathering ?? 0) + soil * .72 + grit * .39 + (cell.edge.wetFoot ? .16 : 0)
    if (cover < .45) continue
    const deep = reach * (.30 + .46 * Math.min(1, cover) + .16 * grit)
    const site = offset(at, -axis.y * deep, axis.x * deep)
    ctx.globalAlpha = Math.min(.85, cover * .78)
    clump(ctx, site, style, 145 + reach * (.23 + Math.min(1, cover) * .24), axis, i, light, true)
    if (cover > .72 && grit > .04) {
      clump(ctx, offset(site, -axis.y * reach * .48 + axis.x * 125, axis.x * reach * .48 + axis.y * 125),
        style, 145 + reach * .20, axis, i + 1, light, true)
    }
    ctx.globalAlpha = 1
  }
}

/** Paint across the same crest, shelves and feet used by the oblique wall. */
export function drawNaturalEdgeFace(ctx: CanvasRenderingContext2D, cell: TerrainBandCell, lightDeg: number, feetOnly = false, mountainFall = false) {
  const { edge, top: [a, b], foot: [c, d] } = cell
  const style = edge.naturalFinish!, waterfall = style.form === 'waterfall'
  if (waterfall && feetOnly) return
  const channels = mountainFall ? mountainWaterfallChannels(style, edge.start, edge.end) : undefined
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  if (!length) return
  const axis = { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
  const direction = lightDeg * Math.PI / 180
  const count = Math.max(1, Math.min(108, Math.ceil(length / (mountainFall ? 88 : Math.max(160, style.grainMm * .23)))))
  const rise = Math.abs(edge.elevationMm - edge.neighborElevationMm)
  const erosion = (style.form === 'layered' || style.form === 'stone') ? style.weathering ?? 0 : 0
  const orientation = axis.y * Math.cos(direction) - axis.x * Math.sin(direction)
  const light = waterfall ? 1 : erosion ? 1 - (.19 + erosion * .28) * orientation : 1 + .22 * orientation
  const shadow = !waterfall && !edge.wetFoot && rise > 350 ? Math.min(rise * .35, style.widthMm * .61) : 0
  if (shadow && !erosion) {
    const extent = offset({ x: 0, y: 0 }, axis.y * shadow, -axis.x * shadow)
    const from = mixPoints(a, c, .52), to = mixPoints(b, d, .52)
    const low = (p: PointMm, f: number) => offset(p, extent.x * f, extent.y * f)
    for (const [near, far, alpha] of [[0, .3, .22], [.3, .63, .15], [.63, 1, .08]]) {
      ctx.globalAlpha = alpha
      fill(ctx, [low(from, near), low(to, near), low(to, far), low(from, far)], '#282A21')
    }
    ctx.globalAlpha = 1
  }
  const row = (t: number) => {
    const crest = mixPoints(a, b, t), toe = mixPoints(c, d, t)
    const profile = naturalEdgeSection(style, crest, rise, mountainFall)
    return { crest, toe, profile, points: profile.rows.map(part => mixPoints(crest, toe, part.reach / style.widthMm)) }
  }
  let left = row(0)
  for (let i = 0; i < count; i++) {
    const right = row((i + 1) / count), mid = mixPoints(left.crest, right.crest, .5)
    const noise = edgePatternNoise(style, mid, 'facet', .8)
    const fine = edgePatternNoise(style, mid, 'small joints', .31)
    const flow = waterfall ? left.profile.rows.map((row, j) => waterfallFacePattern(style, mid, (row.fall + right.profile.rows[j].fall) * .5, channels)) : undefined
    const bed = erosion && !feetOnly ? naturalEdgeSection(style, mid, rise) : undefined
    const toeAtMid = mixPoints(left.toe, right.toe, .5)
    const reachScale = Math.hypot(toeAtMid.x - mid.x, toeAtMid.y - mid.y) / style.widthMm
    for (let j = 0; !feetOnly && j < left.points.length - 1; j++) {
      const ring: EdgeQuad = [left.points[j], right.points[j], right.points[j + 1], left.points[j + 1]]
      if (flow) {
        const top = flow[j], bottom = flow[j + 1]
        const start = sampleFace(ring, .5, 0), end = sampleFace(ring, .5, 1)
        const shade = ctx.createLinearGradient(start.x, start.y, end.x, end.y)
        shade.addColorStop(0, naturalEdgeColor(style, top.tone)); shade.addColorStop(1, naturalEdgeColor(style, bottom.tone))
        fill(ctx, ring, shade)
        if (channels && top.end - top.start + bottom.end - bottom.start < .016) continue
        const foam = ctx.createLinearGradient(start.x, start.y, end.x, end.y)
        foam.addColorStop(0, naturalEdgeColor(style, top.foamTone)); foam.addColorStop(1, naturalEdgeColor(style, bottom.foamTone))
        fill(ctx, [sampleFace(ring, top.start, 0), sampleFace(ring, top.end, 0),
          sampleFace(ring, bottom.end, 1), sampleFace(ring, bottom.start, 1)], foam)
        continue
      }
      const mineral = edgePatternNoise(style, mixPoints(left.points[j], right.points[j], .51), 'mineral', 1.23)
      const tone = (left.profile.light[j] + right.profile.light[j]) * .5 + mineral * .25 + fine * .09 * (j % 2 ? -1 : 1)
      if (bed) {
        const middle = weatheredRockTone(style, mid, bed, j, !!edge.wetFoot)
        const seam = (i: number) => (middle + weatheredRockTone(style, mid, bed,
          Math.max(0, Math.min(bed.light.length - 1, i)), !!edge.wetFoot)) * .5
        paintWeatheredRock(ctx, ring, style, mid, j, bed.ledges.includes(j),
          [weatheredRockTone(style, left.crest, left.profile, j, !!edge.wetFoot), weatheredRockTone(style, right.crest, right.profile, j, !!edge.wetFoot)],
          [seam(j - 1), seam(j + 1)], light, j === left.points.length - 2)
        const cover = weatheredLedgeCover(style, mid, bed, j, rise, !!edge.wetFoot, bed.reach * reachScale)
        if (cover > .035) paintLedgeMoss(ctx, ring, style, mid, j, cover, light)
        continue
      }
      fill(ctx, ring, naturalEdgeColor(style, tone, light))
      if (style.form === 'layered' && j % 2 && fine < .16 || style.form === 'stone' && fine < -.24) {
        const y = .12 + .36 * (fine + .52)
        fill(ctx, [ring[0], mixPoints(ring[0], ring[1], .65), mixPoints(ring[3], ring[2], y), mixPoints(ring[0], ring[3], .24)],
          naturalEdgeColor(style, tone - .22, light))
      }
      if (!edge.wetFoot && left.profile.ledges.includes(j)) {
        const pos = mixPoints(mixPoints(ring[0], ring[3], .37), mixPoints(ring[1], ring[2], .40), .48)
        const pocket = edgePatternNoise(style, pos, `soil pocket ${j}`, 1.28)
        const pockets = edgePatternNoise(style, pos, 'small plants', .31)
        if (style.grass > 0 && pocket + pockets * .49 > .47 - style.grass * .74) {
          clump(ctx, pos, style, Math.min(365, style.grainMm * (.09 + (pocket + .6) * .16)), axis, j, light)
        }
      }
    }
    const toe = mixPoints(left.points.at(-1)!, right.points.at(-1)!, .55)
    if (!waterfall && !edge.wetFoot && style.rubble > 0 && noise + fine * .52 > .50 - style.rubble * .95 + erosion * .25) {
      const size = Math.min(440, 85 + 370 * Math.max(0, (noise + .55) ** 2))
      const spread = size * (.48 + erosion * (1 + fine) * .91)
      const scatter = erosion * fine * size * 1.8
      stone(ctx, offset(toe, axis.y * spread + axis.x * scatter, -axis.x * spread + axis.y * scatter),
        style, size * (1 - erosion * .16 + erosion * noise * .28), axis, 2 + Math.round(Math.abs(fine) * 9), light)
      if (fine > .03) stone(ctx, offset(toe, axis.x * size * .92 + axis.y * size * (1.3 + erosion * noise),
        axis.y * size * .92 - axis.x * size * (1.3 + erosion * noise)), style, size * .43, axis, 1, light)
    }
    left = right
  }
  for (const { anchor, a, b } of feetOnly ? [] : cell.bevels) {
    const section = naturalEdgeSection(style, anchor, rise, mountainFall)
    for (let i = 1; i < section.rows.length; i++) {
      const start = section.rows[i - 1].reach / style.widthMm, end = section.rows[i].reach / style.widthMm
      fill(ctx, [mixPoints(anchor, a, start), mixPoints(anchor, b, start), mixPoints(anchor, b, end), mixPoints(anchor, a, end)],
        naturalEdgeColor(style, section.light[i - 1], light))
    }
  }
}
