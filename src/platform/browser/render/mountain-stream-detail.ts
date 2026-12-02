import type { PointMm } from '../../../shared/model/scene.js'
import type { WaterSurface } from '../../../shared/ocean/contracts.js'
import type { ProjectedSurface, ProjectedTerrainEdge, Projection } from '../../../shared/projection/types.js'
import { distanceToSegment, pointInPolygon, polygonsOverlap, segmentCuts } from '../../../shared/geometry/geometry.js'
import { terrainRandomUnit } from '../../../shared/terrain-generation/field.js'
import { mixPoints, type TerrainBandCell } from './terrain-edge-bands.js'
import { setCanvasBlur } from './canvas-filter.js'
import { detailWaterfallSection, usesSharedWaterfallSection, waterfallFrame,
  type DetailWaterfallSection, type WaterfallFrame } from './waterfall-section.js'

const clamp = (x: number) => Math.max(0, Math.min(1, x))
const tau = 2 * Math.PI
type Xy = (u: number, v: number) => PointMm

// Bed, ripple and foam pigments were drawn under this incident highlight. Tint each one
// against that white point so an edited highlight preserves the divisions in the foam.
const sourceHighlight = 0xedf4f1
function whitewaterTint(water?: WaterSurface): (pigment: string) => string {
  const light = water ? parseInt(water.highlightColor.slice(1), 16) : sourceHighlight
  if (light === sourceHighlight) return pigment => pigment
  const gains = [16, 8, 0].map(shift => (light >> shift & 255) / (sourceHighlight >> shift & 255))
  const colors = new Map<string, string>()
  return pigment => {
    const cached = colors.get(pigment)
    if (cached) return cached
    const channels = gains.map((gain, i) => {
      const channel = parseInt(pigment.slice(1 + 2 * i, 3 + 2 * i), 16)
      return Math.min(255, Math.round(channel * gain)).toString(16).padStart(2, '0')
    })
    const color = '#' + channels.join('')
    colors.set(pigment, color)
    return color
  }
}

function brush(ctx: CanvasRenderingContext2D, outline: PointMm[], pigment: string | CanvasGradient, opacity: number) {
  ctx.beginPath(); outline.forEach((p,i) => i ? ctx.lineTo(p.x,p.y) : ctx.moveTo(p.x,p.y)); ctx.closePath()
  ctx.fillStyle = pigment; ctx.globalAlpha = opacity; ctx.fill()
}

function streamMark(ctx: CanvasRenderingContext2D, start: PointMm, middle: PointMm, end: PointMm, color: string, width: number, opacity: number) {
  ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.quadraticCurveTo(middle.x, middle.y, end.x, end.y)
  ctx.strokeStyle = color; ctx.globalAlpha = opacity; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.stroke()
}

function mist(ctx: CanvasRenderingContext2D, mm: number, color: string) {
  const frame = ctx.getTransform()
  setCanvasBlur(ctx, mm * Math.max(Math.hypot(frame.a, frame.b), Math.hypot(frame.c, frame.d)), color)
}

function bubble(ctx: CanvasRenderingContext2D, center: PointMm, rim: PointMm, color: string, size: number, opacity: number) {
  const x = center.x - rim.x, y = center.y - rim.y, length = Math.hypot(x, y)
  if (!length) return
  const nx = -y / length * size, ny = x / length * size
  const left = { x: center.x - nx, y: center.y - ny }, right = { x: center.x + nx, y: center.y + ny }
  streamMark(ctx, left, mixPoints(left, rim, .84), mixPoints(left, rim, .68), color, 6 + size * .22, opacity)
  streamMark(ctx, mixPoints(rim, right, .42), mixPoints(rim, right, .67), right, color, 4 + size * .16, opacity * .76)
}

interface Station { t: number; lo: number; hi: number }

function drawPlungeDepth(ctx: CanvasRenderingContext2D, area: ProjectedSurface, water: WaterSurface, projection: Projection,
  rows: Station[], dx: number, dy: number) {
  for (const edge of projection.edges ?? []) {
    const style = edge.naturalFinish
    if (style?.form !== 'waterfall' || !style.weathering || !rows.length) continue
    const lower = edge.elevationMm > edge.neighborElevationMm ? edge.neighborAreaId : edge.sourceAreaId
    if (lower !== area.id) continue
    const drop = Math.abs(edge.elevationMm - edge.neighborElevationMm)
    const lip = (edge.start.x + edge.end.x) * dx / 2 + (edge.start.y + edge.end.y) * dy / 2
    const run = Math.min(rows.at(-1)!.t - lip, drop * 3.3)
    if (run < water.waveSpacingMm) continue
    // The deepest water is on the broad side of the impact. Find it in the
    // actual wet polygon and let the bed shoal before the downstream opening.
    const bowl = rows.filter(row => row.t > lip + run * .23 && row.t < lip + run * .69)
      .reduce<Station | undefined>((best, row) => !best || row.hi - row.lo > best.hi - best.lo ? row : best, undefined)
    if (!bowl) continue
    const span = bowl.hi - bowl.lo, u = bowl.lo + .46 * span
    const along = Math.min(run * .72, rows.at(-1)!.t - bowl.t), across = span * .68
    const center = { x: dx * bowl.t - dy * u, y: dy * bowl.t + dx * u }
    ctx.save()
    ctx.transform(along * dx, along * dy, -across * dy, across * dx, center.x, center.y)
    const depth = ctx.createRadialGradient(-.10, .04, .055, 0, 0, 1)
    depth.addColorStop(0, style.color); depth.addColorStop(.42, style.color + 'F5')
    depth.addColorStop(.72, style.color + 'B6'); depth.addColorStop(1, style.color + '00')
    ctx.fillStyle = depth; ctx.globalAlpha = style.weathering
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
}

interface StreamSection {
  t: number
  lanes: { lo: number; hi: number; areas: ProjectedSurface[] }[]
}

function canyonStreamSections(pool: ProjectedSurface, outlet: ProjectedSurface, rock: ProjectedSurface[],
  coordinates: (p: PointMm) => { t: number; u: number }, stations: number[]): StreamSection[] {
  const surfaces = [pool, outlet, ...rock].map(area => (area.regionsMm ?? [{ outerMm: area.points, holesMm: [] }])
    .flatMap(region => [region.outerMm, ...region.holesMm].map(ring => ring.map(coordinates))))
  const intervals = (rings: { t: number; u: number }[][], t: number) => rings.flatMap(ring => ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length]
    return (a.t <= t && t < b.t || b.t <= t && t < a.t) ? [a.u + (b.u - a.u) * (t - a.t) / (b.t - a.t)] : []
  })).sort((a, b) => a - b)
  return stations.map(t => {
    const cuts = surfaces.map(rings => intervals(rings, t))
    const ends = [...new Set(cuts.flat())].sort((a, b) => a - b)
    const lanes: StreamSection['lanes'] = []
    for (let i = 1; i < ends.length; i++) {
      const lo = ends[i - 1], hi = ends[i], mid = (lo + hi) / 2
      const included = cuts.map(row => row.filter(value => value < mid).length % 2 !== 0)
      if (!(included[0] || included[1]) || included.slice(2).some(Boolean)) continue
      const areas = [pool, outlet].filter((_, index) => included[index])
      const previous = lanes.at(-1)
      if (previous && Math.abs(previous.hi - lo) < .01) {
        previous.hi = hi
        for (const area of areas) if (!previous.areas.includes(area)) previous.areas.push(area)
      } else lanes.push({ lo, hi, areas })
    }
    return { t, lanes }
  })
}

/** One observed drop and its level outlet define a local flow. Keep the old
 * water clip for each surface so filters, holes and later covers still apply. */
export function drawCanyonRunoff(ctx: CanvasRenderingContext2D, area: ProjectedSurface, water: WaterSurface, projection: Projection) {
  if (water.flow !== 'mountain-stream-v2' || !water.waveStrength) return
  const reaches = projection.terrain.filter(candidate => candidate.waterSurface?.flow === 'mountain-stream-v2')
  const byId = new Map(reaches.map(candidate => [candidate.id, candidate]))
  for (const edge of projection.edges ?? []) {
    if (edge.naturalFinish?.form !== 'waterfall' || !edge.naturalFinish.weathering) continue
    const highFirst = edge.elevationMm > edge.neighborElevationMm
    const upper = byId.get((highFirst ? edge.sourceAreaId : edge.neighborAreaId) ?? '')
    const pool = byId.get((highFirst ? edge.neighborAreaId : edge.sourceAreaId) ?? '')
    if (!upper || !pool || area.elevationMm !== pool.elevationMm || area.priority !== pool.priority) continue
    const drop = Math.abs(edge.elevationMm - edge.neighborElevationMm), spacing = pool.waterSurface!.waveSpacingMm
    if (drop < Math.max(420, spacing * .93)) continue
    const length = Math.hypot(edge.end.x - edge.start.x, edge.end.y - edge.start.y)
    if (!length) continue
    const section = usesSharedWaterfallSection(edge, highFirst ? upper : pool, highFirst ? pool : upper)
      ? detailWaterfallSection(edge, projection.connections) : undefined
    const atFall = fallWaterFrame(edge, pool.waterSurface!, length)
    const lip = section?.lip(.5) ?? atFall(.5, 0), downstream = atFall(.5, 1)
    const normal = section?.normal ?? { x: downstream.x - lip.x, y: downstream.y - lip.y }
    const angle = pool.waterSurface!.waveDirectionDeg * Math.PI / 180, vx = Math.cos(angle), vy = Math.sin(angle)
    const junction = pool.points.flatMap((a, i) => {
      const b = pool.points[(i + 1) % pool.points.length], middle = mixPoints(a, b, .5)
      if ((middle.x - lip.x) * vx + (middle.y - lip.y) * vy < spacing) return []
      const outlet = reaches.find(candidate => candidate !== pool && candidate.elevationMm === pool.elevationMm
        && candidate.priority === pool.priority && candidate.points.some((p, i, ring) =>
          p.x === b.x && p.y === b.y && ring[(i + 1) % ring.length].x === a.x && ring[(i + 1) % ring.length].y === a.y))
      if (!outlet) return []
      const width = Math.hypot(b.x - a.x, b.y - a.y), run = Math.hypot(middle.x - lip.x, middle.y - lip.y)
      if ((middle.x - lip.x) * normal.x + (middle.y - lip.y) * normal.y <= 0
        || run > drop * 4.8 || width > spacing * 2.6) return []
      return [{ outlet, middle, width, run }]
    }).sort((a, b) => b.width - a.width || a.run - b.run)[0]
    if (!junction || area !== pool && area !== junction.outlet) continue
    if (!projection.terrain.some(candidate => candidate.reliefFinish === 'canyon-strata-v1'
      && candidate.points.some(p => distanceToSegment(p, lip, junction.middle) < spacing * 1.8))) continue
    const { channels: [channel] } = waterfallSections(edge, section)
    const contact = section && fallContact(section, channel.u + channel.bend, visibleFallWater(pool, projection))
    if (section && !contact) continue
    const impact = Math.min(edge.naturalFinish.widthMm * .86, drop * .86)
    const entry = contact?.toe ?? atFall(channel.u + channel.bend * .82, impact * .93)
    const { run, outlet, middle } = junction
    const x = (middle.x - lip.x) / run, y = (middle.y - lip.y) / run
    const coordinates = (p: PointMm) => ({ t: (p.x - lip.x) * x + (p.y - lip.y) * y, u: (p.y - lip.y) * x - (p.x - lip.x) * y })
    const frame: Xy = (t, u) => ({ x: lip.x + x * t - y * u, y: lip.y + y * t + x * u })
    const entryAt = coordinates(entry)
    const start = Math.max(0, entryAt.t), end = run + Math.min(spacing * 1.7, run * .38)
    const count = Math.max(6, Math.min(64, Math.ceil((end - start) / Math.max(78, spacing * .135))))
    const stations = Array.from({ length: count + 1 }, (_, i) => start + (end - start) * i / count)
    const rock = projection.terrain.filter(candidate => !candidate.waterSurface && !candidate.bridgeSupport && (candidate.relief || candidate.reliefFinish)
      && candidate.elevationMm >= pool.elevationMm && candidate.points.some(p =>
        [pool, outlet].some(reach => pointInPolygon(p, reach.points, false))
        && distanceToSegment(p, lip, middle) < spacing * 3.7))
    const sections = canyonStreamSections(pool, outlet, rock, coordinates, stations)
    const tint = whitewaterTint(water), reachStep = (end - start) / count
    const bank = (lo: number, hi: number, u: number) => Math.max(lo, Math.min(hi, u))
    const weight = (t: number) => {
      const fadeIn = clamp((t - start) / (spacing * .46))
      const fadeOut = clamp((end - t) / (spacing * .76))
      return fadeIn * fadeOut
    }
    const strength = (lo: number, hi: number, t: number) =>
      weight(t) * (.30 + .70 * clamp((spacing * 2.7 - hi + lo) / (spacing * 1.8)))
    const random = (i: number, j: number) => terrainRandomUnit(pool.waterSurface!.seed, `runoff/${i}/${j}`)
    type Course = { t: number; lo: number; hi: number; u: number; span: number; strength: number; areas: ProjectedSurface[] }
    const rows = sections.map(({ t, lanes }): Course[] => {
      const blend = clamp((t - start) / Math.max(spacing, (run - start) * .47))
      const aim = entryAt.u * (1 - blend)
      return lanes.filter(lane => lane.hi - lane.lo > 95).map(lane => {
        const width = lane.hi - lane.lo, center = (lane.lo + lane.hi) / 2
        const drift = (center - aim) * (.52 + .48 * blend)
        const offset = bank(lane.lo + width * .25, lane.hi - width * .25, aim + drift)
        return { ...lane, t, u: offset, span: Math.min(width * .37, spacing * .73), strength: strength(lane.lo, lane.hi, t) }
      })
    })
    const at = (row: Course, lane: number) => frame(row.t, bank(row.lo + 8, row.hi - 8, row.u + row.span * lane))
    for (const [index, group] of rows.entries()) {
      if (index + 1 >= rows.length) break
      for (const row of group) {
        for (const following of rows[index + 1]) {
          if (following.lo >= row.hi || following.hi <= row.lo) continue
          const stride = Math.hypot(reachStep, following.u - row.u)
          if (stride < spacing * .67 && (row.areas.includes(area) || following.areas.includes(area))) {
            const opacity = water.waveStrength * (row.strength + following.strength) / 2
            if (opacity > .01) {
              const from = at(row, -.20), to = at(following, .12)
              const width = Math.min(row.span, following.span) * (1.20 + random(index, 23) * .59)
              const pigment = tint('#719EAE')
              ctx.save()
              mist(ctx, width * .53, pigment)
              streamMark(ctx, from, mixPoints(from, to, .5), to, pigment, width, opacity * .24)
              ctx.restore()
            }
          }
          const end = rows[index + 2]?.find(lane => lane.lo < following.hi && lane.hi > following.lo)
          if (!end || ![row, following, end].some(lane => lane.areas.includes(area))) continue
          const middle = following
          const secondStride = Math.hypot(reachStep, end.u - middle.u)
          const opacity = water.waveStrength * (row.strength + 2 * middle.strength + end.strength) / 4
          const bend = Math.abs(end.u - 2 * middle.u + row.u) / reachStep
          const narrow = middle.hi - middle.lo < spacing * 1.65, fork = group.length > 1 || rows[index + 1].length > 1
          if (random(index, 4) < (narrow || fork ? .91 : .58)) {
            const lane = (random(index, 1) - .5) * 1.24, tilt = .31 * (random(index, 2) - .5)
            const a = at(row, lane), b = at(middle, lane + tilt), c = at(end, lane + tilt * .31)
            const left = mixPoints(b, a, Math.min(1 - random(index, 5) * .56, spacing * .24 / stride))
            const right = mixPoints(b, c, Math.min(.25 + random(index, 6) * .59, spacing * .24 / secondStride))
            streamMark(ctx, left, b, right, tint('#BAD3D3'), 21 + 19 * random(index, 3),
              opacity * (.35 + .46 * random(index, 7)))
            if (narrow && stride + secondStride < spacing * .74 && random(index, 8) < .33)
              streamMark(ctx, mixPoints(a, b, .21), at(middle, lane - tilt * .82), c,
              tint('#9FC4CD'), 14 + 17 * random(index, 11), opacity * .46)
          }
          if ((narrow || bend > .23 || fork) && random(index, 12) < (fork ? .68 : .39)) {
            const direction = Math.sign(middle.u - row.u) || (random(index, 9) > .5 ? 1 : -1)
            const from = at(middle, direction * (.38 + .28 * random(index, 14)))
            const crest = mixPoints(at(middle, direction * .15), at(end, direction * .15), Math.min(.38, spacing * .16 / secondStride))
            const to = at(middle, -direction * (.20 + .39 * random(index, 17)))
            streamMark(ctx, from, crest, mixPoints(crest, to, .68), tint('#E1ECE4'),
              23 + 16 * random(index, 10), opacity * .83)
            if (random(index, 18) < .47) streamMark(ctx, mixPoints(crest, to, .79), mixPoints(crest, to, .92), to,
              tint('#B7D5DB'), 15 + 13 * random(index, 19), opacity * .60)
          }
        }
      }
    }
  }
}

/** Cut the real wet polygon into sections perpendicular to its downstream heading. Oblique channels, reverse-flow
 * sketches, confluences at the falls and narrows all paint in water-relative coordinates. */
export function drawWhitewaterStream(ctx: CanvasRenderingContext2D, area: ProjectedSurface, water: WaterSurface, projection: Projection) {
  const tint = whitewaterTint(water)
  const dir = water.waveDirectionDeg * Math.PI / 180, dx = Math.cos(dir), dy = Math.sin(dir)
  const coords = area.points.map(p => ({ t: p.x * dx + p.y * dy, u: -p.x * dy + p.y * dx }))
  const min = Math.min(...coords.map(p => p.t)), max = Math.max(...coords.map(p => p.t))
  const step = Math.max(86, water.waveSpacingMm * .145), rows: Station[] = []
  for (let t = min + step / 2; t < max; t += step) {
    const cuts = coords.flatMap((p, i) => {
      const q = coords[(i + 1) % coords.length]
      return (p.t <= t && t < q.t || q.t <= t && t < p.t) ? [p.u + (t - p.t) * (q.u - p.u) / (q.t - p.t)] : []
    }).sort((a,b) => a - b)
    if (cuts.length !== 2) continue
    rows.push({ t, lo: cuts[0], hi: cuts[1] })
  }
  const point = (row: Station, f: number) => {
    const u = row.lo + (row.hi - row.lo) * f
    return { x: dx * row.t - dy * u, y: dy * row.t + dx * u }
  }
  drawPlungeDepth(ctx, area, water, projection, rows, dx, dy)
  const crossSize = water.waveSpacingMm, random = (i: number, k: number) => terrainRandomUnit(water.seed,'whitewater/' + i + '/' + k)
  const current = ({ lo, hi }: Station) => clamp((crossSize * 3.2 - (hi - lo)) / (crossSize * 2.5))
  // Scoured water against the actual banks. Wet rock colors gather in short
  // shelves, then open into cooler stretches where the channel widens.
  const bankPaint = ['#263D50', tint('#91A6A4'), tint('#839B94')]
  for (const side of [0, 1]) for (let i = 0; i + 3 < rows.length;) {
    const span = Math.min(4 + Math.floor(random(i, 38 + side) * 12), rows.length - i)
    const reach = rows.slice(i, i + span)
    if (reach.at(-1)!.t - reach[0].t < step * reach.length * 1.2) {
      const widthAt = (index: number) => (.045 + .136 * random(i, 49 + side)) * Math.sin(Math.PI * (index + .25) / (span - .5))
      const pigment = bankPaint[(i + side) % bankPaint.length], direction = side ? -1 : 1
      const speed = current(reach[Math.floor(span / 2)])
      ctx.save()
      mist(ctx, 27 + random(i, side + 67) * 38, pigment)
      brush(ctx, [...reach.map(row => point(row, side)), ...reach.map((row, j) => point(row, side + direction * widthAt(j))).reverse()],
        pigment, (.21 + random(i, side + 66) * .37) * (.54 + speed * .46))
      ctx.restore()
      for (let j = 1; j < span - 1; j++) {
        if (random(i + j, side + 125) > .63) continue
        const f = side + (side ? -1 : 1) * (.036 + random(i + j, side + 81) * widthAt(j) * 1.42)
        const near = point(reach[j], f)
        streamMark(ctx, mixPoints(point(reach[j - 1], f), near, .48), near, mixPoints(near, point(reach[j + 1], f + direction * .025), .70),
          tint('#BDCDC2'), 8 + random(i + j, 22) * 17, (.16 + speed * .27) * water.waveStrength)
      }
    }
    i += span - 1
  }
  // Fractured blue-grey shoals under the daylight and an interrupted silver current, with open dark pools.
  for (let band = 0; band < 11; band++) {
    const key = 155 + band, f = .04 + .92 * random(key,2), phase = random(key,4) * tau
    const period = 7 + 6 * random(key,6), width = .014 + .038 * random(key,8)
    for (let i = Math.floor(random(key,10) * 9); i < rows.length - 3;) {
      const count = Math.min(3 + Math.floor(10 * random(i + 35 * band,13)), rows.length - i)
      const r = rows.slice(i, i + count), p = (row: Station,k: number,side: number) => point(row, f
        + .045 * Math.sin((i + k) / period + phase) + side * width * Math.sin(Math.PI * (k + .05) / (r.length - .9)))
      const tone = band % 3 === 1 ? '#263D50' : tint('#A0BABE')
      const speed = current(r[Math.floor(count / 2)])
      ctx.save()
      mist(ctx, 34 + 40 * random(i + 35 * band, 36), tone)
      brush(ctx, [...r.map((row,k)=>p(row,k,-1)), ...r.map((row,k)=>p(row,k,1)).reverse()],
        tone, (.13 + random(i + 35 * band,15) * .22) * (.53 + speed * .47) * water.waveStrength)
      ctx.restore()
      i += count + 2 + Math.floor(random(i + 33 * band,16) * 11)
    }
  }
  for (let i = 1; i + 3 < rows.length; i++) {
    const row = rows[i], speed = current(row)
    for (let k = 0; k < 4; k++) {
      const key = i * 13 + k, f = .045 + .90 * random(key,22)
      if (random(key,28) > .22 + .44 * speed) continue
      const delta = (random(key,32) - .49) * .11, jitter = random(key,22) * .85
      const start = mixPoints(point(row, f),point(rows[i+1], f), jitter)
      const end = mixPoints(point(rows[i + 1], f + delta), point(rows[i+2], f+delta), random(key,4) * .86)
      const middle = point(rows[i+1], f + .5*delta + .056 * (random(key,49) - .5))
      const tone = k === 0 ? '#263D50' : tint(k === 1 ? '#D7E7DE' : '#96B6C0')
      streamMark(ctx, start, middle, end, tone, 6 + random(key,11) ** 1.55 * 17, (.09 + speed * .36) * water.waveStrength)
      if (k === 1 && random(key, 58) < speed * .64) {
        const center = mixPoints(middle, end, random(key, 68))
        bubble(ctx, center, mixPoints(center, start, .26), tint('#DCEBE5'), 7 + 11 * random(key, 57), .44 * water.waveStrength)
      }
    }
  }
  for (const rock of projection.terrain) {
    if (rock.waterSurface || rock.bridgeSupport || !rock.relief || rock.elevationMm < area.elevationMm || !rock.points.length) continue
    const center = rock.points.reduce((p,q)=>({ x: p.x + q.x / rock.points.length, y: p.y + q.y / rock.points.length }), { x:0,y:0 })
    const t = center.x * dx + center.y * dy, u = -center.x * dy + center.y * dx
    const row = rows.reduce<Station | undefined>((closest,row) => !closest || Math.abs(row.t-t) < Math.abs(closest.t-t) ? row : closest, undefined)
    if (!row || Math.abs(row.t - t) > step || u < row.lo || u > row.hi) continue
    const radius = Math.max(...rock.points.map(p => Math.hypot(p.x-center.x,p.y-center.y)))
    if (radius > crossSize * 1.8) continue
    const speed = current(row)
    const around: Xy = (s,n) => ({ x:center.x + radius*(s*dx - n*dy), y:center.y + radius*(s*dy + n*dx) })
    for (const side of [-1,1]) {
      const r = .72 + random(Math.round(center.x),side) * .22
      streamMark(ctx, around(-.81,side*.34),around(-1.15,side*r),around(.22,side*.85), tint('#DBE6D9'), 13 + 22 * r, .28 + .48 * speed)
      streamMark(ctx, around(.12,side*.89),around(.82,side*(.65+r*.3)),around(1.35 + 1.05 * speed,side*.40), tint('#BCD0CC'), 14, .20 + .43 * speed)
    }
  }
  ctx.save()
  try { drawCanyonRunoff(ctx, area, water, projection) }
  finally { ctx.restore() }
  ctx.globalAlpha = 1
}

function sharedFallInProjection(edge: ProjectedTerrainEdge, projection: Projection) {
  return usesSharedWaterfallSection(edge, projection.terrain.find(area => area.id === edge.sourceAreaId),
    projection.terrain.find(area => area.id === edge.neighborAreaId))
}

function waterfallSections(edge: ProjectedTerrainEdge, frame?: Pick<WaterfallFrame, 'seed'>) {
  const length = Math.hypot(edge.end.x - edge.start.x, edge.end.y - edge.start.y)
  const drop = Math.abs(edge.elevationMm - edge.neighborElevationMm)
  const seed = frame?.seed ?? `${edge.start.x}/${edge.start.y}/${edge.end.x}/${edge.end.y}`
  const random = (strand: number, stroke: number) => terrainRandomUnit(seed, `fall/${strand}/${stroke}`)
  const primary = .39 + .22 * random(0, 9)
  const secondary = primary > .50 ? primary - .29 : primary + .28
  const channels = [
    { u: primary, width: .116 + .032 * random(0, 4), bend: (random(0, 1) - .5) * .23 },
    { u: secondary, width: .059 + .025 * random(1, 4), bend: (random(1, 1) - .5) * .17 },
  ]
  return { length, drop, channels, random }
}

function fallWaterFrame(edge: ProjectedTerrainEdge, water: WaterSurface, length: number, frame?: WaterfallFrame): Xy {
  const start = frame?.lip(0) ?? edge.start, end = frame?.lip(1) ?? edge.end
  const tx = (end.x - start.x) / length, ty = (end.y - start.y) / length
  const angle = water.waveDirectionDeg * Math.PI / 180, dx = Math.cos(angle), dy = Math.sin(angle)
  const sign = ty * dx - tx * dy >= 0 ? 1 : -1
  const slope = tx * dx + ty * dy
  return (u, distance) => {
    const drift = slope * distance * Math.min(.7, Math.abs(distance) / 2100)
    return { x: start.x + tx * (u * length + drift) + (frame?.normal.x ?? ty * sign) * distance,
      y: start.y + ty * (u * length + drift) + (frame?.normal.y ?? -tx * sign) * distance }
  }
}

function ribbon(ctx: CanvasRenderingContext2D, at: Xy, u: number, width: number, from: number, to: number,
  bend: number, pigment: string, opacity: number, phase: number) {
  const edge = (side: number) => Array.from({ length: 13 }, (_, i) => {
    const t = i / 12, distance = from + (to - from) * t
    const center = u + bend * t * t + Math.sin(phase + t * 7) * width * .24 * t
    const fuzz = (.22 + .78 * Math.sin(Math.PI * t) ** .71) * (.81 + .19 * Math.sin(t * 30 + phase + side * 1.6))
    return at(center + side * width * fuzz, distance)
  })
  const mid = at(u + bend * .25, (from + to) / 2), origin = at(u, from), endPoint = at(u, to)
  const softness = Math.hypot(mid.x - origin.x, mid.y - origin.y) * .065
  ctx.save()
  mist(ctx, Math.min(51, Math.max(15, softness)), pigment)
  brush(ctx, [...edge(-1), ...edge(1).reverse()], pigment, opacity * .62)
  ctx.restore()

  const grain = (i: number, k: number) => terrainRandomUnit(String(phase), `${i}/${k}`)
  const span = Math.hypot(endPoint.x - origin.x, endPoint.y - origin.y)
  const count = Math.max(14, Math.min(105, Math.round(span / 21 * (.58 + width * 2.1))))
  for (let i = 0; i < count; i++) {
    const t = .035 + .93 * grain(i, 1), distance = from + (to - from) * t
    const center = u + bend * t * t + Math.sin(phase + t * 7) * width * .24 * t
    const reach = width * Math.sin(Math.PI * t) ** .71
    const s = center + (grain(i, 3) - .5) * reach * 1.87
    const depth = (.010 + .11 * grain(i, 5) ** 2) * (to - from), across = width * (grain(i, 6) - .5) * .85
    const start = at(s, distance - depth * .35), middle = at(s + across * .87, distance), end = at(s - across * .28, distance + depth)
    const fade = opacity * (.30 + .49 * grain(i, 11))
    if (i % 4 === 0) bubble(ctx, middle, at(s + across * .25, distance - depth * .28), pigment, 4 + grain(i, 12) * 13, fade)
    else streamMark(ctx, start, middle, end, pigment, 5 + grain(i, 13) ** 2 * 23, fade)
  }
}

/** Both projected water polygons share this wet seam. Fade a narrow collar
 * in their union so independent antialiasing cannot open a bright line. */
export function drawWhitewaterSill(ctx: CanvasRenderingContext2D, edge: ProjectedTerrainEdge, upper: WaterSurface, lower: WaterSurface,
  frame?: WaterfallFrame) {
  const { length, drop, channels, random } = waterfallSections(edge, frame)
  if (!length || !drop) return
  const at = fallWaterFrame(edge, lower, length, frame), depth = Math.min(119, .064 * drop + 43)
  const high = at(.5, -depth), low = at(.5, depth)
  const color = ctx.createLinearGradient(high.x, high.y, low.x, low.y)
  color.addColorStop(0, upper.color + '00'); color.addColorStop(.30, upper.color + '88')
  color.addColorStop(.50, lower.color + 'EC'); color.addColorStop(.68, lower.color + 'A6'); color.addColorStop(1, lower.color + '00')
  const points = Array.from({ length: 13 }, (_, i) => i / 12)
  const edgeAt = (u: number, side: number) => at(u, side * depth * (.67 + .27 * random(Math.round(u * 12), 183 + side)))
  ctx.beginPath()
  const ring = [...points.map(u => edgeAt(u, -1)), ...points.slice().reverse().map(u => edgeAt(u, 1))]
  ring.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
  ctx.closePath(); ctx.globalAlpha = 1; ctx.fillStyle = color; ctx.fill()
  const tint = whitewaterTint(upper)
  const shallow = drop < lower.waveSpacingMm * .72
  const faceDepth = Math.min(edge.naturalFinish?.widthMm ?? drop, drop * 1.15)
  const reach = Math.min(faceDepth * .60, lower.waveSpacingMm * .90)
  for (const [i, { u, width, bend }] of channels.entries()) {
    // Use the same channel through the lip and into the first face marks.
    // The receiving-water impact still controls where the foam runs out.
    const from = -depth * (1.1 + random(i, 84)), phase = random(i, 5) * tau
    ribbon(ctx, at, u - .12 * bend, width * .87, from, reach, bend * .45,
      tint('#B6CFCC'), (shallow ? .72 : .88) * upper.waveStrength, phase)
  }
  ctx.globalAlpha = 1
}

/** The upper flow gathers into the same channels that cross the wet sill. */
export function drawWhitewaterApproach(ctx: CanvasRenderingContext2D, water: WaterSurface, lips: readonly ProjectedTerrainEdge[],
  projection: Projection) {
  const tint = whitewaterTint(water)
  for (const edge of lips) {
    const frame = sharedFallInProjection(edge, projection) ? waterfallFrame(edge) : undefined
    const { length, drop, channels, random } = waterfallSections(edge, frame)
    if (!length || !drop) continue
    const at = fallWaterFrame(edge, water, length, frame)
    const shallow = drop < water.waveSpacingMm * .72
    const approach = Math.min(water.waveSpacingMm * (shallow ? .92 : 1.34), Math.max(270, drop * .42 + length * .32))
    for (const [i, channel] of channels.entries()) {
      const { u, width, bend } = channel, phase = random(i, 5) * tau
      ribbon(ctx, at, u - bend * .28, width * 1.58, -approach * (.70 + random(i, 8) * .3), 45,
        bend * .34, tint('#9BBCC0'), (shallow ? .61 : .71) * water.waveStrength, phase)
      ribbon(ctx, at, u - bend * .17, width * .83, -approach * (.46 + random(i, 8) * .25), 21,
        bend * .18, tint('#DFE9D9'), (shallow ? .73 : .91) * water.waveStrength, phase)
      for (let j = 0; j < 6; j++) {
        const offset = (random(i, 30 + j) - .5) * width * 3.1
        const distance = -approach * (.09 + random(i, 60 + j) * .85), span = Math.min(90, approach * .17)
        streamMark(ctx, at(u + offset - width * .20, distance - span), at(u + offset, distance - span * .48), at(u + offset + width * .23, distance),
          tint(j % 2 ? '#B5D0D1' : '#E2EBDD'), 13 + 20 * random(i, 72 + j), (.33 + random(i, 82 + j) * .35) * water.waveStrength)
      }
    }
  }
  ctx.globalAlpha = 1
}

/** Dark broken ledges and separated sheets share the fall geometry in both views. */
export function drawWhitewaterFace(ctx: CanvasRenderingContext2D, cell: TerrainBandCell, water?: WaterSurface, reverse = false,
  shared?: Pick<WaterfallFrame, 'seed'> & { point?: DetailWaterfallSection['point'] }) {
  const tint = whitewaterTint(water), [a, b] = cell.top, [c, d] = cell.foot
  const { length, channels, random } = waterfallSections(cell.edge, shared)
  const at: Xy = (u, v) => {
    if (shared?.point) return shared.point(u, v)
    const across = reverse ? 1 - u : u
    return mixPoints(mixPoints(a, b, across), mixPoints(c, d, across), v)
  }
  const stone = cell.edge.naturalFinish
  if (stone?.weathering) {
    const rim = at(.5, 0), toe = at(.5, 1), shadow = ctx.createLinearGradient(rim.x, rim.y, toe.x, toe.y)
    shadow.addColorStop(0, stone.color + '88'); shadow.addColorStop(.13, stone.color)
    shadow.addColorStop(.57, stone.color + 'F0'); shadow.addColorStop(.83, stone.color + 'B0'); shadow.addColorStop(1, stone.color + '00')
    brush(ctx, [at(0, 0), at(1, 0), at(1, .78), at(.69, .96), at(.38, .89), at(0, 1)], shadow, stone.weathering)
  }
  const stones = Math.max(3, Math.min(12, Math.round(length / 170)))
  for (let i = 0; i < stones; i++) {
    const u = (i + .13 + .61 * random(i, 7)) / stones
    const width = (.40 + .32 * random(i, 8)) / stones, reach = .16 + .61 * random(i, 10)
    const rise = .025 + .11 * random(i, 17), tilt = reach * (random(i, 18) - .5)
    ctx.save()
    mist(ctx, 12 + 16 * random(i, 23), '#263D50')
    brush(ctx, [at(u - width, rise), at(u + width * .52, rise * .3), at(u + width, reach * .49),
      at(u + width * .72, reach + tilt), at(u - width * .63, reach * .83), at(u - width * .92, reach * .47)],
    '#263D50', .51)
    ctx.restore()
    streamMark(ctx, at(u - width * .79, reach * .37), at(u + width * .06, reach * .24), at(u + width * .76, reach * .45),
      tint('#78969D'), 11 + 15 * random(i, 11), .70)
  }
  for (const [i, { u, width, bend }] of channels.entries()) {
    const phase = random(i, 5) * tau, end = .78 + .39 * random(i, 9)
    if (stone?.weathering) {
      // A continuous sheet leaves the crest above the aerated part of the fall.
      const flank = (sign: number) => [0, .12, .39, .65, .83, 1].map((down, j) => {
        const spread = width * (.68 + .50 * down + .21 * random(i + j, 147))
        return at(u + bend * down * down + sign * spread, down)
      })
      brush(ctx, [...flank(-1), ...flank(1).reverse()], tint('#A5C2C3'), stone.weathering * .79)
      streamMark(ctx, at(u - width * .84, .025), at(u, .008), at(u + width * .75, .055),
        tint('#DCE8DD'), 18 + 12 * random(i, 147), stone.weathering * .83)
    }
    ribbon(ctx, at, u, width * 1.47, -.02 + random(i, 12) * .14, end, bend, tint('#9CBFC3'), .80, phase)
    ribbon(ctx, at, u + .012, width * .87, .13 + random(i, 16) * .27, end + .085, bend * .94, tint('#DAE8DB'), .80, phase)
    ribbon(ctx, at, u - .021, width * .54, .34 + random(i, 21) * .16, end * .96, bend * 1.05, tint('#EEF0DB'), .74, phase)
    streamMark(ctx, at(u + width * .51, .32), at(u + bend * .4 + width * .42, .66), at(u + bend + width * .24, end * .92),
      tint('#B1CBCA'), 14 + width * 48, .72)
  }
  ctx.globalAlpha = 1
}

function visibleFallWater(receiver: ProjectedSurface, projection: Projection) {
  const index = projection.terrain.findIndex(area => area.id === receiver.id)
  const covers = [...projection.terrain.slice(index + 1), ...projection.rooms]
    .filter(area => area.regionsMm || receiver.regionsMm || polygonsOverlap(area.points, receiver.points))
  const regions = (area: ProjectedSurface) => area.regionsMm ?? [{ outerMm: area.points, holesMm: [] }]
  const receivingRegions = regions(receiver), coverRegions = covers.flatMap(regions)
  const boundaries = [...receivingRegions, ...coverRegions].flatMap(({ outerMm, holesMm }) => [outerMm, ...holesMm]
    .flatMap(ring => ring.map((a, i): [PointMm, PointMm] => [a, ring[(i + 1) % ring.length]])))
  const contains = (p: PointMm, includeBank = false) => receivingRegions.some(({ outerMm, holesMm }) =>
    pointInPolygon(p, outerMm, includeBank) && !holesMm.some(hole => pointInPolygon(p, hole)))
    && !coverRegions.some(({ outerMm, holesMm }) => pointInPolygon(p, outerMm)
      && !holesMm.some(hole => pointInPolygon(p, hole, false)))
  const connects = (a: PointMm, b: PointMm) => {
    const cuts = segmentCuts(a, b, boundaries)
    return cuts.slice(1).every((end, i) => contains(mixPoints(a, b, (cuts[i] + end) / 2)))
  }
  return { boundaries, contains, connects }
}

function fallContact(section: DetailWaterfallSection, u: number, water: ReturnType<typeof visibleFallWater>) {
  const toe = section.toe(u)
  if (water.contains(toe)) return { toe, sampleMm: 0 }
  if (section.reachAt(u) !== 0 || !water.contains(toe, true)) return
  // For a vertical drop the toe lies exactly on the bank. Sample just inside
  // the low water, while keeping all paint anchored to the physical toe.
  const sampleMm = .05
  const probe = { x: toe.x + section.normal.x * sampleMm, y: toe.y + section.normal.y * sampleMm }
  if (water.contains(probe) && water.connects(toe, probe)) return { toe, sampleMm }
}

/** Ripples leave the actual foot as separate jets and curl into connected wet sections. */
function drawSharedFallImpact(ctx: CanvasRenderingContext2D, section: DetailWaterfallSection, edge: ProjectedTerrainEdge,
  water: WaterSurface, wet: ReturnType<typeof visibleFallWater>) {
  const { length, drop, channels, random } = waterfallSections(edge, section), spacing = water.waveSpacingMm
  const reach = Math.min(drop * .68, spacing * 1.31)
  if (reach <= 0 || !water.waveStrength) return
  const { tangent, normal } = section, tint = whitewaterTint(water)
  const heading = water.waveDirectionDeg * Math.PI / 180
  const steering = Math.max(-.46, Math.min(.46, (Math.cos(heading) * tangent.x + Math.sin(heading) * tangent.y) * .62))
  const scan = Math.min(3100, length * 2.06), step = Math.max(29, reach / 13)
  for (const [i, { u, width, bend }] of channels.entries()) {
    const contact = fallContact(section, u + bend, wet)
    if (!contact) continue
    const { toe, sampleMm } = contact
    const from = (s: number, across: number) => ({ x: toe.x + normal.x * s + tangent.x * across,
      y: toe.y + normal.y * s + tangent.y * across })
    const crossStrip = (s: number) => {
      const a = from(s, -scan), b = from(s, scan)
      const cuts = segmentCuts(a, b, wet.boundaries)
      return cuts.slice(1).flatMap((end, i) => wet.contains(mixPoints(a, b, (cuts[i] + end) / 2))
        ? [[(cuts[i] * 2 - 1) * scan, (end * 2 - 1) * scan] as const] : [])
    }
    const shared = crossStrip(sampleMm).find(([a, b]) => a < 0 && b > 0)
    if (!shared) continue
    const rows = [{ s: 0, center: 0, half: Math.min(-shared[0], shared[1], length * width * 1.18) }]
    let previous = shared
    for (let s = step; s <= reach + 1; s += step) {
      const last = rows.at(-1)!, expected = last.center + steering * step
      const overlaps = crossStrip(s).filter(([a, b]) => a < previous[1] && b > previous[0] && b - a >= 38)
      const distance = ([a, b]: typeof shared) => Math.max(a - expected, expected - b, 0)
      const chosen = overlaps.reduce<typeof shared | undefined>((best, item) =>
        !best || distance(item) < distance(best) ? item : best, undefined)
      if (!chosen) break
      const margin = Math.min(48, (chosen[1] - chosen[0]) * .26)
      const center = Math.max(chosen[0] + margin, Math.min(chosen[1] - margin, expected))
      if (Math.abs(center - last.center) > step * 1.15 || !wet.connects(from(last.s, last.center), from(s, center))) break
      const half = Math.min(center - chosen[0], chosen[1] - center, length * width * (1.25 + .65 * (s / reach)))
      rows.push({ s, center, half })
      previous = chosen
    }
    if (rows.length < 3) continue
    const span = rows.at(-1)!.s
    const at: Xy = (side, s) => {
      const distance = Math.max(0, Math.min(span, s))
      const row = Math.min(rows.length - 2, Math.floor(distance / step)), a = rows[row], b = rows[row + 1]
      const fraction = (distance - a.s) / (b.s - a.s)
      const center = a.center + (b.center - a.center) * fraction
      const half = a.half + (b.half - a.half) * fraction
      return from(Math.min(span, s), center + Math.max(-1, Math.min(1, side)) * half)
    }
    const strength = water.waveStrength * (i === 0 ? 1 : .76)
    const phase = random(i, 5) * tau, fade = (s: number) => Math.max(0, 1 - s / span)
    // Translucent aeration leaves water between the near-white broken ridges.
    ribbon(ctx, at, 0, .90, -29, span * .81, .15, tint('#9EC8CB'), strength * .72, phase)
    ribbon(ctx, at, .01, .47, -34, span * .48, .07, tint('#E7EEE1'), strength * .83, phase + .72)
    const count = Math.min(16, Math.max(6, Math.floor(span / 47)))
    for (let j = 0; j < count; j++) {
      const s = span * ((j + random(j, 84 + i) * .85) / count) ** 1.25
      const across = (random(j, 26 + i) - .5) * (1.03 + .36 * s / span)
      const width = .22 + .35 * random(j, 64 + i), toss = Math.min(69, span * .15) * (1 - .55 * s / span)
      const a = at(across - width, s), b = at(across - width * .13, s + toss)
      const c = at(across + width, s + (random(j, 33 + i) - .5) * toss)
      const opacity = strength * (.33 + .52 * fade(s) ** .67)
      streamMark(ctx, a, b, mixPoints(b, c, .69), tint(j % 3 ? '#DCE9DF' : '#C1DAD7'),
        21 + 18 * random(j, 51 + i), opacity)
      if (j % 3 === 0) streamMark(ctx, mixPoints(b, c, .79), mixPoints(b, c, .89), c,
        tint('#C1DAD7'), 15 + 6 * random(j, 12 + i), opacity * .76)
    }
  }
}

export function drawWhitewaterImpact(ctx: CanvasRenderingContext2D, water: WaterSurface, falls: readonly ProjectedTerrainEdge[],
  receiver: ProjectedSurface, projection: Projection) {
  const tint = whitewaterTint(water)
  for (const edge of falls) {
    const section = sharedFallInProjection(edge, projection) ? detailWaterfallSection(edge, projection.connections) : undefined
    if (section) {
      drawSharedFallImpact(ctx, section, edge, water, visibleFallWater(receiver, projection))
      continue
    }
    const { length, drop, channels, random } = waterfallSections(edge)
    if (!drop || !length) continue
    const at = fallWaterFrame(edge, water, length)
    const shallow = drop < water.waveSpacingMm * .72, fallDepth = edge.naturalFinish?.widthMm ?? drop
    const contact = Math.min(fallDepth * .86, drop * (shallow ? 1.15 : .86))
    const splash = Math.min(water.waveSpacingMm * .84, 97 + drop * .44)
    const mouth = channels[0].u + channels[0].bend
    ribbon(ctx, at, mouth, .29 + .16 * random(0, 50), contact * .52, contact + splash * 1.68, .12,
      '#263D50', .42, 2.8)
    for (const [i, { u, width, bend }] of channels.entries()) {
      const toe = u + bend * .82, toss = splash * (.48 + random(i, 64) * .35), phase = random(i, 5) * tau
      const side = Math.sign(bend)
      ribbon(ctx, at, toe, width * 1.53, contact * .63, contact + toss,
        bend * .25 + side * .048, tint('#AECDCD'), (shallow ? .62 : .80) * water.waveStrength, phase)
      ribbon(ctx, at, toe + width * .20, width * .74, contact * .80, contact + toss * .76,
        bend * .24, tint('#E7EFDD'), (shallow ? .68 : .89) * water.waveStrength, phase)
      for (let j = 0; j < (i ? 13 : 22); j++) {
        const travel = random(j, i + 91) ** 1.68
        const distance = contact * .83 + splash * travel * .94
        const across = toe + bend * travel * .45 + (random(j, i + 111) - .5) * (width * 3.1 + travel * .22)
        const spread = (.011 + .043 * random(j, i + 130)) * (1 - travel * .60), size = (11 + 63 * random(j, i + 151)) * (1 - travel * .50)
        const color = tint(j % 3 ? '#D7E5DB' : '#AED1D1')
        streamMark(ctx, at(across - spread, distance), at(across, distance - size), at(across + spread, distance - size * .10),
          color, 7 + 15 * random(j, i + 173), water.waveStrength * (shallow ? .48 : .68) * (1 - travel) ** 1.6)
      }
    }
    for (let i = 0; i < 5; i++) {
      const side = i % 2 ? -1 : 1, depth = contact + splash * (.38 + i * .14), bend = mouth + side * (.13 + .09 * random(i, 53))
      streamMark(ctx, at(bend, depth - splash * .20), at(bend + side * .087, depth + splash * .21),
        at(bend - side * (.055 + random(i, 55) * .054), depth + splash * .24),
        tint('#83A4AF'), 9 + random(i, 57) * 11, water.waveStrength * (.26 - i * .027))
    }
  }
  ctx.globalAlpha = 1
}
