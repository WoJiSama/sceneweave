import { reliefBounds, type TerrainRelief } from '../../../shared/geometry/terrain-relief.js'
import type { BoundsMm } from '../../../shared/model/scene.js'
import type { ProjectedSurface } from '../../../shared/projection/types.js'
import { directionToLight } from '../../../shared/visual/directional-light.js'
import type { VisualEnvironment } from '../../../shared/visual/types.js'

const clamp = (t: number, max = 1) => Math.max(0, Math.min(max, t))
const ramp = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t) }
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const bend = (rise: number, from: number, to: number, t: number) => t * (1 - t) * ((1 - t) * (from - rise) + t * (rise - to))

/** A fixed world lattice. Independent orientations are used for beds, joints and sediment. */
const noiseSize = 256
const lattice = Float32Array.from({ length: noiseSize ** 2 }, (_, i) => {
  let n = Math.imul(i + 12081, 0x85ebca6b)
  n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35)
  return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1
})
function noise(x: number, y: number) {
  const a = Math.floor(x), b = Math.floor(y), u = x - a, v = y - b
  const ix = a & 255, jx = (a + 1) & 255, iy = (b & 255) << 8, jy = ((b + 1) & 255) << 8
  const t = u * u * (3 - 2 * u), s = v * v * (3 - 2 * v)
  return lerp(lerp(lattice[iy + ix], lattice[iy + jx], t), lerp(lattice[jy + ix], lattice[jy + jx], t), s)
}

const rgb = (color: string) => [1,3,5].map(i => parseInt(color.slice(i, i + 2), 16))

function vertexGradients(relief: TerrainRelief, bounds: BoundsMm) {
  const { columns, rows, offsetsMm } = relief, x = new Float32Array(offsetsMm.length), y = new Float32Array(offsetsMm.length)
  for (let row = 0, i = 0; row < rows; row++) for (let col = 0; col < columns; col++, i++) {
    const l = Math.max(0, col - 1), r = Math.min(columns - 1, col + 1), t = Math.max(0, row - 1), b = Math.min(rows - 1, row + 1)
    x[i] = (offsetsMm[row * columns + r] - offsetsMm[row * columns + l]) * (columns - 1) / ((r - l) * bounds.width)
    y[i] = (offsetsMm[b * columns + col] - offsetsMm[t * columns + col]) * (rows - 1) / ((b - t) * bounds.height)
  }
  return { x, y }
}

/** World-space bedding exposed by the actual surface height. The relief mesh supplies the large forms;
 * the opaque lower stripe and narrow lit split describe the contact between two resistant beds. */
export function drawCanyonStrata(ctx: CanvasRenderingContext2D, area: ProjectedSurface, clip: Path2D, environment?: VisualEnvironment) {
  const grid = area.relief
  if (!grid) return
  const bounds = reliefBounds(area.points), matrix = ctx.getTransform()
  const device = Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d))
  // Clip before sampling. Regional exports can request a few hundred pixels of a much larger surface.
  const inv = matrix.inverse(), corners = [[0,0], [ctx.canvas.width,0], [ctx.canvas.width,ctx.canvas.height], [0,ctx.canvas.height]]
    .map(([x,y]) => ({ x: x * inv.a + y * inv.c + inv.e, y: x * inv.b + y * inv.d + inv.f }))
  const visible = reliefBounds(corners), left = Math.max(bounds.x, visible.x), top = Math.max(bounds.y, visible.y)
  const right = Math.min(bounds.x + bounds.width, visible.x + visible.width), bottom = Math.min(bounds.y + bounds.height, visible.y + visible.height)
  if (right <= left || bottom <= top || !(device > 0)) return
  const scale = Math.min(device, 1 / 5, 5000 / Math.max(right - left, bottom - top))
  const width = Math.ceil((right - left) * scale), height = Math.ceil((bottom - top) * scale)
  const stepX = (right - left) / width, stepY = (bottom - top) / height
  const { columns, rows, offsetsMm } = grid, gradients = vertexGradients(grid, bounds)
  const gx = (columns - 1) / bounds.width, gy = (rows - 1) / bounds.height
  const [sunX, sunY, sunZ] = directionToLight(environment)
  const sun = environment?.directionalLight?.kind === 'sun' ? environment.directionalLight : undefined
  const incident = sun?.intensity ? rgb(sun.color) : undefined
  const strength = sun?.intensity ?? 1
  const grass = area.naturalFinish?.grass ?? .38
  const dark = rgb(area.naturalFinish?.color ?? '#463B39'), pale = rgb(area.naturalFinish?.accentColor ?? '#C1A989')
  const floor = Math.floor, px = Math.max(stepX, stepY)
  const grainWeight = clamp(21 / px), tinyWeight = clamp(10 / px)
  const upper = area.elevationMm > 2600, wet = area.elevationMm < 1500
  const scratch = document.createElement('canvas'), tile = scratch.getContext('2d')!
  scratch.width = width; scratch.height = Math.min(96, height)
  ctx.save(); ctx.clip(clip, 'evenodd'); ctx.imageSmoothingEnabled = true
  const curves = area.regionsMm?.flatMap(region => [region.outerMm, ...region.holesMm]) ?? [area.points]
  const edges = curves.flatMap(ring => ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length]
    return a.y === b.y ? [] : [{ x: a.x, y: a.y, slope: (b.x - a.x) / (b.y - a.y), lo: Math.min(a.y,b.y), hi: Math.max(a.y,b.y) }]
  }))
  const image = tile.createImageData(width, scratch.height), data = image.data
  for (let strip = 0; strip < height; strip += scratch.height) {
    const used = Math.min(scratch.height, height - strip)
    data.fill(0)
    for (let row = 0; row < used; row++) {
      const y = top + (strip + row + .5) * stepY, v = clamp((y - bounds.y) * gy, rows - 1)
      const j = Math.min(rows - 2, floor(v)), fy = v - j
      const spans = edges.filter(edge => y >= edge.lo && y < edge.hi).map(e => e.x + (y - e.y) * e.slope).sort((a,b) => a-b)
      for (let span = 1; span < spans.length; span += 2) {
        const begin = Math.max(0, floor((spans[span - 1] - left) / stepX) - 1), end = Math.min(width, Math.ceil((spans[span] - left) / stepX) + 1)
        for (let col = begin; col < end; col++) {
          const x = left + (col + .5) * stepX, u = clamp((x - bounds.x) * gx, columns - 1)
          const ix = Math.min(columns - 2, floor(u)), fx = u - ix, i = j * columns + ix
          const a = offsetsMm[i], b = offsetsMm[i + 1], c = offsetsMm[i + columns + 1], d = offsetsMm[i + columns]
          const tx = fx >= fy ? b - a : c - d, ty = fx >= fy ? c - b : d - a
          // Reconstruct the pigment's carrier between measured vertices. The mesh retains its precise planar support,
          // while soft bedding cannot acquire a foreign crease at the diagonal chosen to triangulate a rectangle.
          const h = lerp(lerp(a,b,fx), lerp(d,c,fx), fy)
          const sx = gradients.x, sy = gradients.y, n = i + columns
          const zx = lerp(bend(b-a,sx[i]/gx,sx[i+1]/gx,fx), bend(c-d,sx[n]/gx,sx[n+1]/gx,fx),fy)
          const zy = lerp(bend(d-a,sy[i]/gy,sy[n]/gy,fy), bend(c-b,sy[i+1]/gy,sy[n+1]/gy,fy),fx)
          const z = area.elevationMm + h + zx + zy
          const grad = (g: Float32Array) => lerp(lerp(g[i], g[i + 1], fx), lerp(g[i + columns], g[i + columns + 1], fx), fy)
          const dx = .045 * tx * gx + .955 * grad(sx), dy = .045 * ty * gy + .955 * grad(sy)
          const slope = Math.sqrt(dx * dx + dy * dy)
          if (slope < .035 && !wet && !incident) continue
          const p = x * .00087 + y * .00032, q = y * .00094 - x * .00013
          const fold = noise(p * .18, q * .22), shale = noise(p * .8 + 49.2, q * .62 + 10.8)
          const chips = noise(p * 3.6 + 2.47 * shale, q * 4.7 + fold)
          const grit = noise(x * .024 + 38.9, y * .031 - 21.6) * grainWeight
          const flakes = noise(x * .077 - 6.1, y * .061 + 78.2) * tinyWeight
          const phase = z / 468 + x * .00018 - y * .00029 + .84 * fold + .23 * shale + .047 * chips + .012 * grit
          const k = floor(phase), band = phase - k, layer = lattice[(k * 203 + 4151) & 65535]
          const exposure = ramp((slope - .08 + .13 * shale) / .38), stone = Math.max(exposure, wet ? .17 : (upper ? .22 : .11) * ramp(slope / .17))
          const split = .51 + .27 * layer, widthBed = .043 + .042 * (1 + shale)
          const aa = Math.min(.071, Math.max(.006, px * (.24 + slope) / 625))
          const exposedBed = .22 + .78 * ramp((.39 + .62 * shale + chips * .49 + layer * .29) / .84)
          const seam = (1 - ramp((Math.abs(band - split) - widthBed * .52) / (widthBed * .52 + aa))) * exposedBed
          const lip = (1 - ramp((Math.abs(band - split + widthBed * 1.10) - .018) / (.031 + aa))) * (1 - .57 * Math.max(0, chips)) * exposedBed
          const face = 1 - ramp((band - split - widthBed) / .26)
          // Oblique cross-joints stagger from bed to bed and stop at partings.
          const jointField = (x * .00028 + y * .00035 + .37 * fold + .24 * shale + .034 * chips) * 2.3 + layer * .30
          const jointDistance = Math.abs(jointField - Math.round(jointField))
          const joint = (1 - ramp((jointDistance - .006) / (.014 + px * .00035)))
            * ramp((band + chips * .09 - .04) / .18) * (1 - ramp((band - .65 - shale * .12) / .35)) * ramp((.67 + shale) / .71)
          const light = (sunZ - dx * sunX - dy * sunY) / Math.sqrt(1 + slope * slope)
          const pocket = ramp((.74 * shale + .54 * fold + .30 * chips + .13 * grit - .02) / .83)
          const apron = wet ? ramp((.65 + .55 * shale + .37 * fold + .27 * chips + .25 * grit) / .97) : 0
          const moss = grass * Math.max(pocket * (.35 + .65 * (1 - face)), apron * (.40 + .34 * face)) * (1 - ramp((slope - .43) / .94))
          const shade = clamp(.52 + .47 * (light - sunZ) * strength + .094 * fold + .074 * shale + .040 * chips + .025 * grit + .019 * flakes
            + .069 * layer + .09 * face - .42 * seam + .24 * lip - .40 * joint)
          const lichen = ramp((chips * .52 + grit * .65 + flakes * .50 + pocket * .60 - .39) / .70)
          const mossInk = clamp(moss * 1.56), m = 39 + 34 * pocket + 65 * lichen + 23 * grit + 9 * flakes
          const offset = (row * width + col) * 4
          const reflect = incident ? .28 * clamp(strength) * ramp((light - .16) / .69) : 0
          data[offset] = lerp(lerp(dark[0], pale[0], shade), m + 11, mossInk) * (1 - reflect * (1 - (incident?.[0] ?? 255) / 255))
          data[offset + 1] = lerp(lerp(dark[1], pale[1], shade), m + 15, mossInk) * (1 - reflect * (1 - (incident?.[1] ?? 255) / 255))
          data[offset + 2] = lerp(lerp(dark[2], pale[2], shade), m * .62, mossInk) * (1 - reflect * (1 - (incident?.[2] ?? 255) / 255))
          // Exposed partings can eclipse the material. Elsewhere fine fixed stone and soil remain visible through this pigment.
          data[offset + 3] = Math.min(240, stone * (wet ? 138 : 116) + seam * stone * 101 + joint * stone * 94 + lip * stone * 62 + mossInk * (wet ? 163 : 114))
        }
      }
    }
    tile.putImageData(image, 0, 0)
    ctx.drawImage(scratch, 0, 0, width, used, left, top + strip * stepY, right - left, used * stepY)
  }
  ctx.restore(); scratch.width = scratch.height = 0
}
