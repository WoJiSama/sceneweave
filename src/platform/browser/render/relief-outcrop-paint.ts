import type { BoundsMm, PointMm } from '../../../shared/model/scene.js'
import { terrainRandomUnit } from '../../../shared/terrain-generation/field.js'
import { directionToLight } from '../../../shared/visual/directional-light.js'
import type { NaturalEdgeStyle } from '../../../shared/visual/natural-edge-finish.js'
import type { VisualEnvironment } from '../../../shared/visual/types.js'

const clamp = (value: number) => Math.max(0, Math.min(1, value))
const smooth = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t) }
const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** Cache the lattice, so drawing a large surface does not hash each pixel. */
function reliefNoise(bounds: BoundsMm, spacing: number, feature: string) {
  const left = Math.floor(bounds.x / spacing), top = Math.floor(bounds.y / spacing)
  const columns = Math.ceil((bounds.x + bounds.width) / spacing) - left + 1
  const rows = Math.ceil((bounds.y + bounds.height) / spacing) - top + 1
  const values = Float32Array.from({ length: columns * rows }, (_, i) =>
    2 * terrainRandomUnit(feature, `${left + i % columns}/${top + Math.floor(i / columns)}`) - 1)
  return (x: number, y: number) => {
    const u = x / spacing - left, v = y / spacing - top
    const col = Math.floor(u), row = Math.floor(v), i = row * columns + col
    const dx = smooth(u - col), dy = smooth(v - row)
    return mix(mix(values[i], values[i + 1], dx), mix(values[i + columns], values[i + columns + 1], dx), dy)
  }
}

interface BeddedRelief {
  elevationMm: number
  style: NaturalEdgeStyle
}

/** Eroded bedding follows absolute elevations across a continuous land surface. */
function paintBeddedRelief(image: ImageData, bounds: BoundsMm, heights: Float32Array, { elevationMm, style }: BeddedRelief,
  light: ReturnType<typeof directionToLight>) {
  const { width, height, data } = image
  const stepX = bounds.width / width, stepY = bounds.height / height, step = Math.max(stepX, stepY)
  const broadSpan = Math.max(2, Math.round(1340 / step)), nearSpan = Math.max(1, Math.round(280 / step))
  const period = Math.max(390, style.grainMm * .31), weathering = style.weathering ?? 0
  const fold = reliefNoise(bounds, Math.max(period * 4.5, 2900), 'bedrock folds')
  const sediment = reliefNoise(bounds, Math.max(period * .86, step * 3), 'bedrock sediment')
  const grain = reliefNoise(bounds, Math.max(period * .25, step * 1.7), 'bedrock grain')
  const herbs = reliefNoise(bounds, Math.max(period * .15, step * 1.45), 'moss leaf clusters')
  const crack = reliefNoise(bounds, Math.max(period * 1.40, step * 6), 'bedrock joints')
  const dark = [1, 3, 5].map(i => parseInt(style.color.slice(i, i + 2), 16))
  const pale = [1, 3, 5].map(i => parseInt(style.accentColor.slice(i, i + 2), 16))
  const mossDark = [54, 61, 34], mossLight = [157, 150, 76]
  const [sunX, sunY, sunZ] = light
  const at = (x: number, y: number) => heights[Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = (at(x + nearSpan, y) - at(x - nearSpan, y)) / (2 * nearSpan * stepX)
    const dy = (at(x, y + nearSpan) - at(x, y - nearSpan)) / (2 * nearSpan * stepY)
    const grade = Math.hypot(dx, dy)
    if (grade < .055) continue
    const wx = bounds.x + (x + .5) * stepX, wy = bounds.y + (y + .5) * stepY
    const mass = fold(wx, wy), silt = sediment(wx, wy), speckle = grain(wx, wy)
    const heightMm = at(x, y), z = elevationMm + heightMm
    const strata = (z + wx * .067 - wy * .052) / period + mass * .74 + silt * .21 + speckle * .036
    const band = strata - Math.floor(strata)
    const remaining = .28 + .72 * smooth((mass + .56 * silt + .51) / 1.06)
    const fault = crack(wx, wy) + .30 * silt + .14 * Math.sin(z / 580 + mass * 1.7)
    const fissure = 1 - smooth(Math.abs(fault) / .115)
    const seam = remaining * smooth((band - .73) / .23)
    const shelf = remaining * (1 - smooth(band / .23))
    const joints = fissure * smooth((grade + silt * .18 - .12) / .53) * (.35 + .65 * smooth((mass + .32) / .74))
    const slopeLight = (sunZ - dx * sunX - dy * sunY) / Math.hypot(dx, dy, 1)
    const broadX = (at(x + broadSpan, y) - at(x - broadSpan, y)) / (2 * broadSpan * stepX)
    const broadY = (at(x, y + broadSpan) - at(x, y - broadSpan)) / (2 * broadSpan * stepY)
    const broadGrade = Math.hypot(broadX, broadY)
    const u = Math.round(broadSpan * dx / grade), v = Math.round(broadSpan * dy / grade)
    const bend = (at(x + u, y + v) + at(x - u, y - v) - 2 * heightMm) / Math.hypot(u * stepX, v * stepY)
    const shoulder = smooth((-bend - .055) / .31) * smooth((broadGrade + .18 * silt - .115) / .36)
    const shade = clamp(.54 + (slopeLight - sunZ) * .55 + .22 * mass + .103 * silt + .11 * speckle
      + weathering * (.32 * shelf + .33 * shoulder - .42 * seam - .45 * joints))
    const stone = Math.max(shoulder * .83, smooth((grade - .11 + .14 * mass + .10 * silt) / .48))
    const atLedge = smooth((broadGrade - grade + .11) / .29)
    const leaves = herbs(wx, wy)
    const soil = smooth((.78 * silt + .56 * mass + .37 * speckle + .31 * leaves + .58 * style.grass - .10) / .79)
    const moss = style.grass * soil * (.25 + .75 * atLedge) * (1 - smooth((grade - .27) / .51))
      * (.70 + shelf * .30) * (1 - .52 * shoulder)
    const mossShade = clamp(.52 + .29 * silt + .14 * speckle + .36 * leaves + .34 * (slopeLight - sunZ))
    const mossFraction = clamp(moss * 1.99)
    const i = (y * width + x) * 4
    for (let channel = 0; channel < 3; channel++) {
      data[i + channel] = mix(mix(dark[channel], pale[channel], shade),
        mix(mossDark[channel], mossLight[channel], mossShade), mossFraction)
    }
    data[i + 3] = Math.max(stone * (220 + 30 * seam), moss * 250) * weathering
  }
}

export function paintReliefOutcrops(ctx: CanvasRenderingContext2D, image: ImageData, bounds: BoundsMm, heights: Float32Array,
  environment?: VisualEnvironment, bedding?: BeddedRelief) {
  const light = directionToLight(environment)
  if (bedding) {
    paintBeddedRelief(image, bounds, heights, bedding, light)
    ctx.putImageData(image, 0, 0)
    return
  }
  const { width, height, data } = image
  const stepX = bounds.width / width, stepY = bounds.height / height
  const step = Math.max(stepX, stepY)
  const short = Math.max(1, Math.round(470 / step)), long = Math.max(short + 1, Math.round(1790 / step))
  const pocket = reliefNoise(bounds, Math.max(3740, step * 6), 'rock-exposure')
  const grain = reliefNoise(bounds, Math.max(340, step * 2), 'rock-weathering')
  const [sunX, sunY, sunZ] = light
  const at = (x: number, y: number) => heights[Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))]
  const east = (x: number, y: number, span: number) => (at(x + span, y) - at(x - span, y)) / (2 * span * stepX)
  const south = (x: number, y: number, span: number) => (at(x, y + span) - at(x, y - span)) / (2 * span * stepY)
  const rockLight = (dx: number, dy: number) => (sunZ - dx * sunX - dy * sunY) / Math.hypot(dx, dy, 1)

  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = east(x, y, short), dy = south(x, y, short), grade = Math.hypot(dx, dy)
    if (grade < .085) continue
    const wx = bounds.x + (x + .5) * stepX, wy = bounds.y + (y + .5) * stepY
    const variation = pocket(wx, wy), weathering = grain(wx, wy)
    const broadGrade = Math.hypot(east(x, y, long), south(x, y, long))
    const rock = smooth((grade - .43 + .36 * variation + .105 * weathering + .24 * (grade - broadGrade)) / .59)
    const patch = .36 + .57 * smooth((variation + .58) / 1.02) + .07 * smooth((grade - 1.02) / .66)
    // A concave break below a steep face collects loose stone. An upper
    // shoulder at the same steepness keeps its ground cover.
    const u = Math.round(long * dx / grade), v = Math.round(long * dy / grade)
    const bend = (at(x + u, y + v) + at(x - u, y - v) - 2 * at(x, y)) / Math.hypot(u * stepX, v * stepY)
    const talus = smooth((bend - .08) / .41) * smooth((broadGrade - .35) / .38) * smooth((grade - .09) / .24)
    const value = clamp(.52 + (rockLight(dx, dy) - sunZ) * .68 + .24 * variation + .12 * weathering)
    const i = (y * width + x) * 4
    data[i] = mix(105, 211, value) + 12 * talus
    data[i + 1] = mix(104, 180, value) + 6 * talus
    data[i + 2] = mix(113, 141, value)
    data[i + 3] = 244 * rock * patch + 88 * talus * (1 - rock) * (.65 + .35 * weathering)
  }
  ctx.putImageData(image, 0, 0)

  const spacing = Math.max(2120, step * 13)
  const x0 = Math.floor(bounds.x / spacing), x1 = Math.ceil((bounds.x + bounds.width) / spacing)
  const y0 = Math.floor(bounds.y / spacing), y1 = Math.ceil((bounds.y + bounds.height) / spacing)
  const face = (points: PointMm[], color: string | CanvasGradient) => {
    ctx.fillStyle = color
    ctx.beginPath()
    for (const { x, y } of points) ctx.lineTo(x, y)
    ctx.closePath()
    ctx.fill()
  }
  ctx.save()
  ctx.setTransform(1 / stepX, 0, 0, 1 / stepY, -bounds.x / stepX, -bounds.y / stepY)
  ctx.globalCompositeOperation = 'source-atop'
  for (let row = y0; row < y1; row++) for (let col = x0; col < x1; col++) {
    const seed = `${col}/${row}`
    const random = (key: string) => terrainRandomUnit(seed, `outcrop/${key}`)
    const x = (col + .14 + .72 * random('x')) * spacing, y = (row + .14 + .72 * random('y')) * spacing
    const i = Math.floor((x - bounds.x) / stepX), j = Math.floor((y - bounds.y) / stepY)
    if (i < 0 || j < 0 || i >= width || j >= height || data[(j * width + i) * 4 + 3] < 42) continue
    const dx = east(i, j, long), dy = south(i, j, long), grade = Math.hypot(dx, dy)
    if (grade < .37 || random('gap') < .20) continue
    // Trace the fracture down the actual fall line. Tilting the fracture
    // locally gives rock faces different orientations on a single escarpment.
    const ux = -dx / grade, uy = -dy / grade, lean = 1.15 * (random('lean') - .5)
    const across = spacing * (.25 + .84 * random('width'))
    const down = spacing * (.52 + .89 * random('reach')) * (.75 + .40 * smooth(grade))
    const point = (u: number, v: number) => ({ x: x - uy * across * u + ux * down * v, y: y + ux * across * u + uy * down * v })
    const crest = point(-.05, -.54 + .25 * random('crest')), saddle = point(lean * .16 - .13, -.11)
    const hinge = point(lean * .52, .18), end = point(lean, .76 + .13 * random('tail'))
    const shoulder = point(.55, -.30 + .22 * random('shoulder'))
    const outside = point(.53 + lean * .55, .09 + .6 * random('toe'))
    const light = rockLight(dx, dy), sunward = -uy * sunX + ux * sunY
    const strength = (.41 + .59 * random('contrast')) * (.62 + .38 * smooth(grade))
    const wash = ctx.createLinearGradient(hinge.x, hinge.y, outside.x, outside.y)
    wash.addColorStop(0, `rgba(218,193,158,${strength * (.27 + .33 * Math.max(0, light))})`)
    wash.addColorStop(.63, `rgba(183,158,130,${strength * .26})`)
    wash.addColorStop(1, 'rgba(159,137,120,0)')
    face([crest, shoulder, outside, end, hinge, saddle], wash)
    const seam = ctx.createLinearGradient(crest.x, crest.y, end.x, end.y)
    seam.addColorStop(0, `rgba(67,53,51,${strength * .43})`)
    seam.addColorStop(.40, `rgba(60,51,54,${strength * (.64 + .16 * Math.abs(sunward))})`)
    seam.addColorStop(1, 'rgba(62,55,61,0)')
    const edge = .075 + .09 * random('edge')
    face([crest, saddle, hinge, end, point(lean + edge * .32, .66), point(lean * .52 + edge, .18),
      point(lean * .16 + edge * .5 - .13, -.14)], seam)
    const shelf = point(-.4 - .34 * random('shelf'), -.26 + .26 * random('shelf-height'))
    face([shelf, point(-.24, -.15), saddle, point(-.28, -.09)], `rgba(239,214,175,${strength * (.22 + .33 * Math.max(0, light))})`)
  }
  ctx.restore()
}
