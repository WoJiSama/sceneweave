import { indexEdges } from '../../../shared/geometry/edge-index.js'
import { distanceToSegment, pointInPolygon } from '../../../shared/geometry/geometry.js'
import type { PointMm } from '../../../shared/model/scene.js'
import type { WaterSurface } from '../../../shared/ocean/contracts.js'
import { oceanWaves } from '../../../shared/ocean/waves.js'
import type { ProjectedSurface, ProjectedTerrainEdge, Projection } from '../../../shared/projection/types.js'
import { terrainValueNoise } from '../../../shared/terrain-generation/field.js'

/** Paint the submerged air and broken surface foam on the receiving water. */
export function drawFallFoam(ctx: CanvasRenderingContext2D, water: WaterSurface, falls: readonly ProjectedTerrainEdge[]) {
  const heading = water.waveDirectionDeg * Math.PI / 180
  const flowX = Math.cos(heading), flowY = Math.sin(heading)
  const brightness = .68 + water.waveStrength * .32
  for (const edge of falls) {
    const difference = edge.elevationMm - edge.neighborElevationMm
    const { start, end } = edge, length = Math.hypot(end.x - start.x, end.y - start.y)
    if (!length) continue
    const dx = (end.x - start.x) / length, dy = (end.y - start.y) / length
    const sign = Math.sign(difference), nx = dy * sign, ny = -dx * sign
    const drop = Math.abs(difference)
    const faceWidth = Math.min(edge.naturalFinish!.widthMm, drop * 1.12)
    const throwMm = Math.min(5600, Math.max(faceWidth + 1150, 720 + drop * 2.17))
    const drift = (dx * flowX + dy * flowY) * .59
    const count = Math.min(108, Math.ceil(length / 230)), pitch = length / count
    for (let i = 0; i < count; i++) {
      const offset = (i + .5) * pitch
      const x = start.x + dx * offset, y = start.y + dy * offset
      const variation = terrainValueNoise(water.seed, 'fall aeration', x / 610, y / 610)
      const reach = throwMm * (.89 + .36 * variation)
      const width = Math.max(72, pitch * (.67 + variation * .23))
      const at = (down: number, across: number) => {
        const side = across + reach * (drift + variation * .23) * down ** 2
        return { x: x + nx * reach * down + dx * side, y: y + ny * reach * down + dy * side }
      }
      const tail = at(1, 0)
      const pigment = ctx.createLinearGradient(x, y, tail.x, tail.y)
      pigment.addColorStop(0, `${water.highlightColor}DE`)
      pigment.addColorStop(.34, `${water.highlightColor}EF`)
      pigment.addColorStop(.68, `${water.highlightColor}64`)
      pigment.addColorStop(1, `${water.highlightColor}00`)
      const left = at(0, -width), right = at(0, width)
      const a = at(.46, -width * (1.8 + variation * .46)), b = at(.59, width * 1.48)
      ctx.globalAlpha = brightness * (.73 + .22 * variation)
      ctx.fillStyle = pigment
      ctx.beginPath(); ctx.moveTo(left.x, left.y); ctx.quadraticCurveTo(a.x, a.y, tail.x, tail.y)
      ctx.quadraticCurveTo(b.x, b.y, right.x, right.y); ctx.fill()

      ctx.strokeStyle = water.highlightColor
      for (const down of [.10, .24, .39, .58, .78, .91]) {
        const p = at(down, 0)
        const churn = terrainValueNoise(water.seed, 'fall churn', p.x / 240, p.y / 240)
        if (churn < down * .91 - .62) continue
        const t = down + churn * .062, shift = width * churn * 1.4
        const c = at(t - .037, shift - width * .79), d = at(t + .016, shift + width * .56)
        const bend = at(t - .074, shift + width * .32)
        ctx.globalAlpha = brightness * (.82 - down * .56 + churn * .16)
        ctx.lineWidth = 35 + (1 + churn) * (1 - down) * 45
        ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.quadraticCurveTo(bend.x, bend.y, d.x, d.y); ctx.stroke()
      }
    }
  }
}

/** Each ribbon follows a nearby bank tangent where available. The water
 * renderer owns the clipping, including the rocks and bridge over the water. */
export function drawRapids(ctx: CanvasRenderingContext2D, area: ProjectedSurface, water: WaterSurface, projection: Projection) {
  const visibleWater = new Set(projection.terrain.filter(row => row.waterSurface).map(row => row.id))
  const boundaryEdges = area.points.map((a, i) => [a, area.points[(i + 1) % area.points.length]] as [PointMm, PointMm])
  const rocks = projection.edges.flatMap(edge => {
    const other = edge.sourceAreaId === area.id ? edge.neighborAreaId : edge.neighborAreaId === area.id ? edge.sourceAreaId : null
    return other && !visibleWater.has(other) ? [[edge.start, edge.end] as [PointMm, PointMm]] : []
  })
  const banks = [...boundaryEdges, ...rocks]
  const nearby = indexEdges(banks), spacing = water.waveSpacingMm
  const heading = water.waveDirectionDeg * Math.PI / 180, x = Math.cos(heading), y = Math.sin(heading)
  const { x: left, y: top, width, height } = projection.bounds, margin = spacing * 2.4
  const waves = oceanWaves(area.points, water, { x: left - margin, y: top - margin, width: width + margin * 2, height: height + margin * 2 })
  const sample = (p: PointMm, feature: string, scale: number) => terrainValueNoise(water.seed, feature, p.x / (spacing * scale), p.y / (spacing * scale))
  for (const wave of waves) {
    const center = { x: (wave.start.x + wave.end.x) * .5, y: (wave.start.y + wave.end.y) * .5 }
    if (!pointInPolygon(center, area.points)) continue
    const search = spacing * 2.3
    const candidates = nearby({ x: center.x - search, y: center.y - search }, { x: center.x + search, y: center.y + search })
    let nearest = search, ux = x, uy = y
    for (const i of candidates) {
      const [a, b] = banks[i], dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
      if (!length) continue
      const along = (dx * x + dy * y) / length
      if (Math.abs(along) < .40) continue
      const distance = distanceToSegment(center, a, b)
      if (distance >= nearest) continue
      nearest = distance
      const direction = Math.sign(along), blend = .86 * (1 - distance / search)
      ux = x * (1 - blend) + direction * dx / length * blend
      uy = y * (1 - blend) + direction * dy / length * blend
    }
    const bend = sample(center, 'flow eddy', 1.5)
    const angle = Math.atan2(uy, ux) + bend * .54, dx = Math.cos(angle), dy = Math.sin(angle)
    const palette = sample(center, 'flow depth', 2.3)
    const turbulence = sample(center, 'flow foam', .88)
    const shelf = Math.max(0, 1 - nearest / (spacing * 1.46))
    const length = spacing * (.53 + wave.strength * 1.06 + Math.max(0, palette) * .48)
    const at = (along: number, across: number) => ({ x: center.x + length * (dx * along - dy * across),
      y: center.y + length * (dy * along + dx * across) })
    const trace = (start: number, end: number, drift: number) => {
      const a = at(start, drift), b = at(end, drift + bend * .12), c = at((start + end) * .5, drift - bend * .27)
      ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(c.x, c.y, b.x, b.y)
    }
    ctx.globalAlpha = .30 + .09 * Math.abs(palette)
    const body = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, length * .73)
    body.addColorStop(0, palette > .12 ? '#9ECFDC' : '#203F61')
    body.addColorStop(1, '#456E8700')
    ctx.fillStyle = body
    ctx.beginPath(); ctx.ellipse(center.x, center.y, length * .77, length * (.24 + shelf * .22), angle, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = water.highlightColor
    ctx.globalAlpha = water.waveStrength * (.16 + wave.strength * .36 + shelf * .19)
    ctx.lineWidth = 29 + wave.widthMm * (1.2 + shelf)
    ctx.beginPath(); trace(-.57, .38 + bend * .12, -.14); trace(-.22, .61, .13); ctx.stroke()
    if (turbulence + shelf * .56 > -.13) {
      ctx.globalAlpha = water.waveStrength * (.27 + .32 * wave.strength + shelf * .24)
      ctx.lineWidth = 17 + wave.widthMm * .83
      ctx.beginPath(); trace(-.41, -.02, -.07); trace(.08, .44, -.03); trace(-.28, .21, .20); ctx.stroke()
      const spots = [at(-.25, .16 + bend * .1), at(.34, -.22), at(.47, .09)]
      ctx.fillStyle = water.highlightColor
      for (const p of spots) {
        ctx.beginPath(); ctx.ellipse(p.x, p.y, 30 + wave.widthMm * .82, 15 + wave.widthMm * .3, angle, 0, Math.PI * 2); ctx.fill()
      }
    }
  }
}
