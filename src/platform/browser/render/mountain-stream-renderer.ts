import { indexEdges } from '../../../shared/geometry/edge-index.js'
import { distanceToSegment, pointInPolygon } from '../../../shared/geometry/geometry.js'
import type { PointMm } from '../../../shared/model/scene.js'
import type { WaterSurface } from '../../../shared/ocean/contracts.js'
import { oceanWaves } from '../../../shared/ocean/waves.js'
import type { ProjectedSurface, ProjectedTerrainEdge, Projection } from '../../../shared/projection/types.js'
import { terrainRandomUnit, terrainValueNoise } from '../../../shared/terrain-generation/field.js'
import { mountainWaterfallChannels } from '../../../shared/visual/natural-edge-profile.js'

const clamp = (n: number) => Math.max(0, Math.min(1, n))
const offset = (p: PointMm, d: PointMm, along: number, across = 0): PointMm =>
  ({ x: p.x + d.x * along - d.y * across, y: p.y + d.y * along + d.x * across })
const mix = (a: PointMm, b: PointMm, t: number): PointMm => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
const cross = (a: PointMm, b: PointMm) => a.x * b.y - a.y * b.x
const heading = (water: WaterSurface): PointMm => {
  const angle = water.waveDirectionDeg * Math.PI / 180
  return { x: Math.cos(angle), y: Math.sin(angle) }
}
const ringEdges = (points: readonly PointMm[]) => points.map((p, i) => [p, points[(i + 1) % points.length]] as const)

function streamField(area: ProjectedSurface, water: WaterSurface) {
  const edges = ringEdges(area.points), near = indexEdges(edges), forward = heading(water), spacing = water.waveSpacingMm
  return (point: PointMm) => {
    const reach = spacing * 2.6
    let dx = forward.x * .3, dy = forward.y * .3, nearest = reach
    for (const i of near(point, point, reach)) {
      const [a, b] = edges[i], vx = b.x - a.x, vy = b.y - a.y, length = Math.hypot(vx, vy)
      if (!length) continue
      const agree = (vx * forward.x + vy * forward.y) / length
      if (Math.abs(agree) < .39) continue
      const distance = distanceToSegment(point, a, b)
      if (distance >= reach) continue
      nearest = Math.min(nearest, distance)
      const weight = (1 - distance / reach) ** 3 * agree * Math.min(1, length / (spacing * .7))
      dx += vx / length * weight; dy += vy / length * weight
    }
    const tangentLength = Math.hypot(dx, dy), direction = { x: dx / tangentLength, y: dy / tangentLength }
    const normal = { x: -direction.y, y: direction.x }, search = spacing * 9
    let left = search, right = search
    for (const i of near(offset(point, normal, -search), offset(point, normal, search))) {
      const [a, b] = edges[i], segment = { x: b.x - a.x, y: b.y - a.y }, relative = { x: a.x - point.x, y: a.y - point.y }
      const divisor = cross(normal, segment)
      if (Math.abs(divisor) < 1e-7) continue
      const along = cross(relative, normal) / divisor
      if (along < 0 || along > 1) continue
      const distance = cross(relative, segment) / divisor
      if (distance > 0) right = Math.min(right, distance)
      else left = Math.min(left, -distance)
    }
    const width = left + right
    const edge = Math.min(nearest, left, right)
    const deep = clamp((width / spacing - 1.43) / 2.1) * clamp(edge / (spacing * .67))
    return { direction, deep, shallow: clamp(1 - edge / (spacing * .64)) }
  }
}

function dash(ctx: CanvasRenderingContext2D, at: PointMm, direction: PointMm, length: number, bend: number, width: number) {
  const start = offset(at, direction, -length * .53), end = offset(at, direction, length * .47, bend * .27)
  const control = offset(at, direction, -length * .08, bend)
  ctx.lineWidth = width
  ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.quadraticCurveTo(control.x, control.y, end.x, end.y); ctx.stroke()
}

function foamPatch(ctx: CanvasRenderingContext2D, center: PointMm, direction: PointMm, length: number, width: number, grain: (i: number) => number) {
  const points = Array.from({ length: 9 }, (_, i) => {
    const angle = i * Math.PI * 2 / 9, radius = .71 + .29 * grain(i)
    return offset(center, direction, Math.cos(angle) * length * radius, Math.sin(angle) * width * radius)
  })
  const start = mix(points[8], points[0], .5)
  ctx.beginPath(); ctx.moveTo(start.x, start.y)
  points.forEach((point, i) => {
    const end = mix(point, points[(i + 1) % points.length], .5)
    ctx.quadraticCurveTo(point.x, point.y, end.x, end.y)
  })
  ctx.closePath(); ctx.fill()
}

/** Broken highlights run along a bank and thin out over the wider water. The
 * caller clips against the audience-projected wet surface and its covers. */
export function drawMountainStream(ctx: CanvasRenderingContext2D, area: ProjectedSurface, water: WaterSurface, projection: Projection) {
  const spacing = water.waveSpacingMm, field = streamField(area, water)
  const { x, y, width, height } = projection.bounds, padding = spacing * 3
  const waves = oceanWaves(area.points, water, { x: x - padding, y: y - padding, width: width + padding * 2, height: height + padding * 2 })
  for (const wave of waves) {
    const center = mix(wave.start, wave.end, .5)
    if (!pointInPolygon(center, area.points)) continue
    const { direction, deep, shallow } = field(center)
    const grain = (key: string, scale: number) => terrainValueNoise(water.seed, key, center.x / (spacing * scale), center.y / (spacing * scale))
    const current = clamp(.42 + grain('broken current', .98) * .76 + shallow * .16 - deep * .51)
    const pigment = grain('submerged banks', 1.6)
    const radius = spacing * (1.06 + .32 * wave.strength)
    const wash = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius)
    const light = deep < .54 && pigment + shallow * .37 > -.05
    const tint = light ? '#AACFD5' : '#252F49'
    wash.addColorStop(0, tint); wash.addColorStop(1, tint + '00')
    ctx.globalAlpha = light ? (.11 + .14 * current) * water.clarity : .065 + deep * .18
    ctx.fillStyle = wash
    ctx.beginPath(); ctx.ellipse(center.x, center.y, radius, radius * (.30 + deep * .36), Math.atan2(direction.y, direction.x), 0, Math.PI * 2); ctx.fill()

    const wiggle = grain('reflection bending', .69)
    const key = `${Math.round(center.x)}/${Math.round(center.y)}`
    const random = (salt: number) => terrainRandomUnit(water.seed, `${key}/${salt}`)
    ctx.strokeStyle = water.highlightColor
    for (let i = 0, count = 1 + Math.floor(current * 3.5); i < count; i++) {
      if (deep > .57 && random(11 + i) < deep * .65) continue
      const at = offset(center, direction, spacing * (random(i + 3) - .5) * 1.07, spacing * (random(i + 19) - .5) * .76)
      const length = spacing * (.18 + wave.strength * .28 + current * random(i + 81) * .58)
      ctx.globalAlpha = water.waveStrength * (.10 + current * (.26 + .25 * random(i + 71))) * (1 - deep * .75)
      dash(ctx, at, direction, length, length * (.24 * wiggle + (random(i + 31) - .5) * .29), 9 + wave.widthMm * (.24 + .38 * current))
    }
    if (shallow > .42 && current > .57) {
      const at = offset(center, direction, spacing * (random(56) - .5) * .8, spacing * (random(63) - .5) * .49)
      ctx.globalAlpha = water.waveStrength * current * .45
      ctx.fillStyle = water.highlightColor
      ctx.beginPath(); ctx.ellipse(at.x, at.y, 12 + wave.widthMm * .32, 8, wiggle, 0, Math.PI * 2); ctx.fill()
    }
  }

  // Rocks embedded inside the current part the same field at their real wet
  // boundary. Their own silhouette remains on top of the paint.
  for (const rock of projection.terrain) {
    if (rock.waterSurface || rock.bridgeSupport || rock.elevationMm <= area.elevationMm || rock.points.length < 3
      || !rock.points.every(p => pointInPolygon(p, area.points))) continue
    const center = rock.points.reduce((p, q) => ({ x: p.x + q.x / rock.points.length, y: p.y + q.y / rock.points.length }), { x: 0, y: 0 })
    const size = Math.max(...rock.points.map(p => Math.hypot(p.x - center.x, p.y - center.y)))
    if (size > spacing * 4) continue
    const { direction } = field(center)
    ctx.strokeStyle = water.highlightColor
    rock.points.forEach((p, i) => {
      const next = rock.points[(i + 1) % rock.points.length], middle = mix(p, next, .52)
      const outward = { x: middle.x - center.x, y: middle.y - center.y }, distance = Math.hypot(outward.x, outward.y)
      const length = Math.hypot(next.x - p.x, next.y - p.y)
      if (!length || !distance) return
      const random = (salt: number) => terrainRandomUnit(water.seed, `rock froth/${p.x}/${p.y}/${salt}`)
      const shift = 38 + spacing * .081 * random(0)
      const front = (outward.x * direction.x + outward.y * direction.y) / distance
      const at = { x: middle.x + outward.x / distance * shift, y: middle.y + outward.y / distance * shift }
      ctx.globalAlpha = water.waveStrength * (.34 + .40 * clamp(-front + .35))
      dash(ctx, at, { x: (next.x - p.x) / length, y: (next.y - p.y) / length }, length * (.47 + .25 * Math.abs(front)), shift * .68, 19 + shift * .31)
      if (front < -.08 && random(17) > .29) {
        ctx.fillStyle = water.highlightColor; ctx.globalAlpha *= .73
        foamPatch(ctx, at, direction, shift * (1 + random(13)), shift * .61, random)
      }
      if (front > .28) {
        const wake = offset(at, direction, shift * (3.7 + front * 3.1))
        ctx.globalAlpha *= .55
        dash(ctx, wake, direction, (length + spacing * .23) * front, shift * .62, 14 + shift * .23)
      }
    })
  }
}

/** The impact has a shaded core, broken lobes and drifting bubbles. Each
 * marks the lower water only and disperses within a measured downstream run. */
export function drawMountainFallFoam(ctx: CanvasRenderingContext2D, water: WaterSurface, falls: readonly ProjectedTerrainEdge[]) {
  const forward = heading(water)
  for (const edge of falls) {
    const drop = edge.elevationMm - edge.neighborElevationMm
    const { start, end } = edge, length = Math.hypot(end.x - start.x, end.y - start.y)
    if (!drop || !length) continue
    const direction = { x: (end.y - start.y) / length * Math.sign(drop), y: (start.x - end.x) / length * Math.sign(drop) }
    const throwMm = Math.min(4150, 410 + Math.abs(drop) * 1.93)
    const faceWidth = Math.min(edge.naturalFinish!.widthMm, Math.abs(drop) * 1.12)
    const channels = mountainWaterfallChannels(edge.naturalFinish!, start, end)
    for (const [i, channel] of channels.lobes.entries()) {
      const onLip = mix(start, end, channel.station + channel.drift * .9)
      const split = terrainValueNoise(water.seed, 'impact shape', onLip.x / 290, onLip.y / 290)
      const kick = terrainValueNoise(water.seed, 'broken fall footing', onLip.x / 141, onLip.y / 141)
      const reach = throwMm * (.54 + (split + 1) * .45 + kick * .16)
      const hit = faceWidth * (.32 + channel.brightUntil * .44 + split * .22) + Math.abs(drop) * .13
      const channelMm = length * channel.width
      const shift = cross(direction, forward) * reach * .44 + kick * channelMm * 1.7
      const at = (r: number, across: number) => offset(onLip, direction, hit + reach * r, shift * r ** 1.5 + across)
      const center = at(.13, 0), spread = (61 + channelMm * .68) * (1 + split * .31)
      const wake = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, spread * 2.15)
      wake.addColorStop(0, water.highlightColor); wake.addColorStop(1, water.highlightColor + '00')
      ctx.fillStyle = wake; ctx.globalAlpha = .18 + .25 * clamp(.55 + split * .9 + kick * .42)
      ctx.beginPath(); ctx.ellipse(center.x, center.y, spread * 2.15, spread * .64, Math.atan2(direction.y, direction.x), 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = water.highlightColor
      for (let bubble = 0; bubble < 6; bubble++) {
        const random = (salt: number) => terrainRandomUnit(water.seed, `splash/${start.x}/${start.y}/${i}/${bubble}/${salt}`)
        const r = (.027 + random(39) * .085) * (bubble + 1), side = channelMm * (random(43) - .5) * (1.08 + r * 2.8)
        const size = (46 + channelMm * .49) * (1.2 - r) * (.56 + .76 * random(89))
        const point = at(r, side)
        ctx.globalAlpha = water.waveStrength * (1 - r) * (.30 + random(23) * .40)
        foamPatch(ctx, point, direction, size * (1 + r * .8), size * (.74 + kick * .21), random)
      }
      ctx.strokeStyle = water.highlightColor
      for (let layer = 0; layer < 15; layer++) {
        const random = (key: string) => terrainRandomUnit(water.seed, `${key}/${edge.start.x}/${edge.start.y}/${i}/${layer}`)
        const progress = (layer + .20 + random('station') * .80) / 15
        const strength = Math.max(0, 1 - progress) ** (.87 + kick * .53)
        if (layer > 2 && random('wake density') > strength * 1.15 + .1) continue
        const side = (random('wake side') - .5) * channelMm * (1.1 + progress * 5)
        const point = at(progress, side), length = (54 + random('wake length') ** 1.7 * 260) * (.55 + strength * .51)
        ctx.globalAlpha = (.28 + random('wake bright') * .62) * strength * (.54 + water.waveStrength * .46)
        dash(ctx, point, layer < 2 || random('wake turn') > .48 ? { x: -direction.y, y: direction.x } : direction,
          length, (random('wake curl') - .45) * length * .53, (11 + random('wake grain') * 36) * (.58 + strength * .59))
      }
    }
  }
}
