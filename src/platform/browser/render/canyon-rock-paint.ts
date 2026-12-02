import { canyonWallSection, canyonWetRockTone } from './canyon-wall-section.js'
import type { PointMm } from '../../../shared/model/scene.js'
import { directionToLight } from '../../../shared/visual/directional-light.js'
import type { VisualEnvironment } from '../../../shared/visual/types.js'
import { mixPoints, type TerrainBandCell } from './terrain-edge-bands.js'
import { paintWeatheredCliffTexture, WEATHERED_CLIFF_TEXTURE_SIZE } from './weathered-cliff.js'

const clamp = (n: number) => Math.max(0, Math.min(1,n))
const mix = (a: number,b: number,t: number) => a+(b-a)*t
type RGB = [number,number,number]
const tint = (a: RGB,b: RGB,t: number) => `rgb(${Math.round(mix(a[0],b[0],t))} ${Math.round(mix(a[1],b[1],t))} ${Math.round(mix(a[2],b[2],t))})`
const rgb = (color:string):RGB => [parseInt(color.slice(1,3),16),parseInt(color.slice(3,5),16),parseInt(color.slice(5,7),16)]
function fill(ctx: CanvasRenderingContext2D, points: readonly PointMm[], color: string | CanvasGradient | CanvasPattern) {
  ctx.beginPath(); ctx.moveTo(points[0].x,points[0].y)
  for (let i=1;i<points.length;i++) ctx.lineTo(points[i].x,points[i].y)
  ctx.closePath(); ctx.fillStyle=color; ctx.fill()
}

/** A single neutral mineral texture follows the whole cliff course in both views.
 * Local rock colours and the angle of each bed supply its palette and illumination. */
export function canyonWallGrain(makeCanvas: (width: number, height: number) => HTMLCanvasElement) {
  const texture = makeCanvas(...WEATHERED_CLIFF_TEXTURE_SIZE)
  paintWeatheredCliffTexture(texture, { seed: 'sandstone-joints', color: '#898280', accentColor: '#FFFAF1', intensity: .92 })
  return texture
}

interface WallGrainCourse {
  image: HTMLCanvasElement
  start: number
  period: number
}

/** Sample along the upper break and fill each entire bed as a single ribbon. At a
 * cross joint, a resistant bed tapers away and the shale of the recessed face takes over. */
export function paintCanyonWall(ctx: CanvasRenderingContext2D, cell: TerrainBandCell,
  environment: VisualEnvironment | undefined, upperSurface: boolean, stone?: CanvasPattern, grain?: WallGrainCourse,
  levelsAt?: (p: PointMm) => readonly [number, number]) {
  const { top: [a, b], foot: [c, d], edge } = cell, style = edge.naturalFinish!
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  if (!length) return
  const [sx, sy, sz] = directionToLight(environment), dark = rgb(style.color), pale = rgb(style.accentColor)
  const count = Math.max(1, Math.ceil(length / Math.max(85, style.grainMm * .083)))
  const stations = Array.from({ length: count + 1 }, (_, i) => {
    const top = mixPoints(a, b, i / count), foot = mixPoints(c, d, i / count)
    const [source, neighbor] = levelsAt?.(top) ?? [edge.elevationMm, edge.neighborElevationMm]
    const rise = Math.abs(source - neighbor), rock = canyonWallSection(style, top, rise, Math.max(source, neighbor), edge.wetFoot)
    const at = (reach: number) => mixPoints(top, foot, reach / style.widthMm)
    return { top, rise, rock, at, points: rock.rows.map(row => at(row.reach)) }
  })
  type Section = typeof stations[number]
  const outline = (outer: (s: Section) => PointMm, inner: (s: Section) => PointMm) =>
    [...stations.map(outer), ...stations.map(inner).reverse()]
  const facing = ((b.y - a.y) * sx - (b.x - a.x) * sy) / length
  const ribbon = (outer: (s: Section) => PointMm, inner: (s: Section) => PointMm,
    color: (s: Section, i: number) => string, opacity = 1) => {
    const pigment = ctx.createLinearGradient(a.x, a.y, b.x, b.y)
    stations.forEach((s, i) => pigment.addColorStop(i / count, color(s, i)))
    ctx.globalAlpha = opacity
    fill(ctx, outline(outer, inner), pigment)
  }
  if (upperSurface) {
    const cap = (s: Section) => s.rock.reach * (.018 + .82 * s.rock.surfaces[0] ** 2.1) * (.82 + .16 * s.rock.sediment)
    const capTint = (s: Section) => clamp(canyonWetRockTone(s.rock.wetRock, 0, .58 + .09 * facing + .24 * s.rock.light[0]))
    if (edge.wetFoot) {
      const exposure = (s: Section) => s.rock.wetRock?.ledgeExposure[0] ?? 0
      ribbon(s => s.at(-cap(s) * (.13 + .87 * exposure(s))), s => s.top, s => tint(dark, pale, capTint(s)), .23)
      ribbon(s => s.at(-cap(s) * (.16 + .23 * exposure(s)) * exposure(s)), s => s.top,
        s => tint(dark, pale, clamp(capTint(s) + .13 * exposure(s))), .59)
    } else {
      ribbon(s => s.at(-cap(s)), s => s.top, s => tint(dark, pale, capTint(s)), .33)
      ribbon(s => s.at(-cap(s) * .15 - 4), s => s.top,
        s => tint(dark, pale, clamp(.59 + .13 * facing + .18 * s.rock.surfaces[0])), .52)
    }
  } else {
    const countRows = stations[0].rock.light.length
    // The backing spans the full wall, sealing sub-pixel edges at the bedding planes.
    ribbon(s => s.top, s => s.points[countRows], s => tint(dark, pale,
      clamp(.23 + .07 * s.rock.sediment + .12 * facing - .13 * (s.rock.wetRock?.dampness.at(-1) ?? 0))))
    for (let j = countRows - 1; j >= 0; j--) {
      const sideLight = (i: number) => {
        const s = stations[i], top = s.rock.rows[j], foot = s.rock.rows[j + 1]
        const run = foot.reach - top.reach, drop = (foot.fall - top.fall) * s.rise
        const before = stations[Math.max(0, i - 1)].points[j + 1], after = stations[Math.min(count, i + 1)].points[j + 1]
        const x = after.x - before.x, y = after.y - before.y
        const face = Math.hypot(x, y) || length, normal = (y * sx - x * sy) / face
        return (normal * drop + sz * run) / (Math.hypot(run, drop) || 1)
      }
      const tone = (s: Section, i: number) => clamp(canyonWetRockTone(s.rock.wetRock, j, .27 + .65 * s.rock.light[j] + sideLight(i) * .21))
      ribbon(s => s.points[j], s => s.points[j + 1], (s, i) => tint(dark, pale, tone(s, i)))
      if (j % 2 === 1) continue
      const atBed = (s: Section, t: number) => mixPoints(s.points[j], s.points[j + 1], t)
      // Only the noses catch a pale splinter. At a fault its width vanishes.
      const nose = (s: Section) => s.rock.wetRock ? .32 * s.rock.wetRock.ledgeExposure[j] : .15 * s.rock.surfaces[j]
      ribbon(s => atBed(s, 1 - nose(s)), s => s.points[j + 1],
        (s, i) => tint(dark, pale, clamp(tone(s, i) + .12)), .56)
      // Soil settles in a pocket with continuous width on neighbouring wall segments.
      if (style.grass && stations.some(s => s.rock.moss[j] > .004)) {
        const moss = (s: Section) => s.rock.moss[j] * (1 - .73 * (s.rock.wetRock?.dampness[j] ?? 0))
        const mid = (s: Section) => .51 + .12 * s.rock.sediment
        ribbon(s => atBed(s, mid(s) - .40 * moss(s)), s => atBed(s, mid(s) + .36 * moss(s)),
          (s, i) => tint([47, 48, 34], [137, 131, 69],
            clamp(.42 + .33 * sideLight(i) + .30 * s.rock.lichen - .19 * (s.rock.wetRock?.dampness[j] ?? 0))), .82)
      }
    }
    if (grain) {
      const hull = outline(s => s.top, s => s.points[countRows])
      const toe = stations[Math.floor(count / 2)], outer = toe.points[countRows]
      const x = (b.x - a.x) / length, y = (b.y - a.y) / length
      const normalWidth = (outer.x - toe.top.x) * y - (outer.y - toe.top.y) * x
      if (normalWidth > 1) {
        const along = hull.map(p => (p.x - a.x) * x + (p.y - a.y) * y)
        ctx.save()
        ctx.beginPath()
        hull.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
        ctx.closePath()
        ctx.clip()
        ctx.transform(x, y, y, -x, a.x, a.y)
        ctx.globalCompositeOperation = 'multiply'
        ctx.globalAlpha = .51
        const start = Math.floor((grain.start + Math.min(...along)) / grain.period) * grain.period - grain.start
        const end = Math.max(...along)
        for (let x0 = start; x0 < end; x0 += grain.period) {
          ctx.drawImage(grain.image, x0, 0, grain.period, normalWidth * 1.21)
        }
        ctx.restore()
      }
    }
    if (stone) {
      ctx.save()
      ctx.globalCompositeOperation = 'soft-light'
      ctx.globalAlpha = .76
      fill(ctx, outline(s => s.top, s => s.points[countRows]), stone)
      ctx.restore()
    }
  }
  ctx.globalAlpha = 1
}
