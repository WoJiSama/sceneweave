import * as THREE from 'three'
import type { ResourceTracker } from './resource-tracker.js'
import { registerRockCustomTexture } from './rock-pbr.js'
import { sharedDetailTexture } from './surface-detail-textures.js'
import { detailSamples } from './natural-samples.js'

const size = 512, cell = size / 2, gutter = 15
export const botanicalCutoff = .45
const threshold = Math.ceil(botanicalCutoff * 255)
const { clamp, lerp, smoothstep } = THREE.MathUtils
type Point = [number, number]
type Pixels = Uint8Array | Uint8ClampedArray

/** A 2x raster in cell-local pixels. Shades are sRGB multipliers over
 * linear ground-derived vertex colours, with lighter edges and midribs. */
function sprig(image: Uint8ClampedArray, variant: number) {
  const ox = (variant % 2) * cell, oy = (variant >> 1) * cell
  const low = (x: number) => Math.max(gutter * 2, Math.floor(x * 2))
  const high = (x: number) => Math.min((cell - gutter) * 2, Math.ceil(x * 2))
  const pixel = (x: number, y: number, r: number, g: number, b: number) => {
    const i = ((oy * 2 + y) * size * 2 + ox * 2 + x) * 4
    image[i] = r
    image[i + 1] = g
    image[i + 2] = b
    image[i + 3] = 255
  }
  function stem([x, y]: Point, [tx, ty]: Point, r: number) {
    const dx = tx - x, dy = ty - y, l2 = dx * dx + dy * dy
    const right = high(Math.max(x, tx) + r), bottom = high(Math.max(y, ty) + r)
    for (let j = low(Math.min(y, ty) - r); j < bottom; j++) for (let i = low(Math.min(x, tx) - r); i < right; i++) {
      const a = i * .5 + .25 - x, b = j * .5 + .25 - y
      const u = clamp((dx * a + dy * b) / l2, 0, 1)
      const d = ((a - u * dx) ** 2 + (b - u * dy) ** 2) / (r * r)
      if (d < 1) pixel(i, j, 207 - d * 65, 193 - d * 42, 124 - d * 39)
    }
  }
  function leaf([x, y]: Point, dx: number, dy: number, width: number, light: number) {
    const ivy = variant === 0, serrated = variant === 1
    const length = Math.hypot(dx, dy), side = Math.sign(dx) || 1
    const pad = width * 1.51
    const right = high(Math.max(x, x + dx) + pad), bottom = high(y + dy + pad)
    for (let j = low(y - pad); j < bottom; j++) for (let i = low(Math.min(x, x + dx) - pad); i < right; i++) {
      const a = i * .5 + .25 - x, b = j * .5 + .25 - y
      const t = (dx * a + dy * b) / (length * length)
      if (t > 1 || t < (ivy ? -.21 : 0)) continue
      const across = (dy * a - dx * b) / length - side * width * t * (1 - t) * (ivy ? .33 : .79)
      const q = Math.abs(across) / width
      if (q > 1.18) continue
      // Raise both rounded basal lobes on either side of the ivy petiole.
      const notch = ivy ? .21 * smoothstep(q, 0, .55) : 0
      const f = (t + notch) / (1 + notch)
      if (f <= 0) continue
      const rib = t * (ivy ? 5 : serrated ? 11 : 7) - q * (ivy ? 1.45 : 1.07) + .23 * q * q
      const saw = rib - Math.floor(rib)
      const teeth = serrated ? 1 - .21 * saw : 1 + .024 * Math.sin(rib * 6.28)
      const outline = Math.sin(Math.PI * f ** (ivy ? .65 : .85)) ** (ivy ? .68 : .83)
      const margin = (outline * teeth * (across > 0 ? 1.04 : .94) - q) * width
      if (margin < 0) continue
      const vein = Math.max(0, 1 - Math.abs(across) / (ivy ? 1.65 : 1.1)) * (1 - t)
      const veins = Math.max(0, 1 - Math.abs(saw - .5) * 9) * (1 - q * .72)
      const shade = .74 + .09 * t + .14 * light + (across > 0 ? .089 : 0)
        + .21 * vein + .10 * veins + .12 / (1 + margin) - .055 * q
      pixel(i, j, (214 + 26 * light) * shade, 253 * shade, (198 - 35 * light) * shade)
    }
  }

  // Curved rachis shared by all the leaflets on one shoot.
  function shoot(start: Point, end: Point, bend: number, radius: number) {
    const at = (t: number): Point => [lerp(start[0], end[0], t) + Math.sin(Math.PI * t) * bend, lerp(start[1], end[1], t)]
    for (let i = 0; i < 18; i++) stem(at(i / 18), at((i + 1) / 18), radius * (1 - .54 * i / 18))
    return at
  }

  if (variant === 0) {
    const vine = shoot([128, 15], [123, 171], 10, 3)
    const ivy = (t: number, offset: number, dx: number, dy: number, width: number, light: number) => {
      const p = vine(t), base: Point = [p[0] + offset, p[1] + 14]
      stem(p, base, 1.84)
      leaf(base, dx, dy, width, light)
    }
    ivy(.10, -39, -69, 39, 35, .24)
    ivy(.11, 31, 63, 42, 32, .46)
    ivy(.39, -43, -62, 59, 32, .61)
    ivy(.51, 32, 52, 58, 34, .34)
    ivy(.22, -6, -9, 78, 40, .75)
    ivy(.74, -23, -28, 61, 28, .64)
    ivy(.83, 17, 29, 51, 27, .8)
    leaf(vine(.97), 1, 70, 27, 1)
  } else if (variant === 1) {
    const vine = shoot([128, 15], [135, 183], -12, 2.9)
    for (let i = 0; i < 11; i++) {
      const dir = i % 2 ? -1 : 1, root = vine(.05 + i * .084)
      const p: Point = [root[0] + dir * (i === 4 || i === 5 ? 29 : 12), root[1] + 6]
      stem(root, p, 1.7)
      leaf(p, dir * (77 - i * 4 + 4 * Math.cos(i)), 33 + i * 2.75, 16.8 - i * .43, .26 + (i * .32) % .7)
    }
    leaf(vine(.97), -14, 61, 13, .96)
  } else if (variant === 2) {
    const vine = shoot([128, 15], [131, 198], 4, 2.55)
    function fern(base: Point, end: Point, bend: number, pairs: number, scale: number, light: number) {
      const axis = shoot(base, end, bend, 1.92)
      for (let i = 0; i < pairs; i++) for (const dir of [-1, 1]) {
        const t = (i + (dir > 0 ? .57 : .3)) / pairs
        const r = scale * (.7 + .3 * Math.sin(t * 4))
        leaf(axis(t), (end[0] - base[0]) * .23 + dir * r * 43, r * (20 + 20 * t), 10 * r, light + .24 * t)
      }
      leaf(end, (end[0] - base[0]) * .12 + bend, scale * 34, 9 * scale, light + .24)
    }
    fern(vine(.05), [60, 136], -14, 6, 1, .03)
    fern(vine(.14), [196, 147], 13, 6, .96, .13)
    fern(vine(.34), [93, 177], -17, 5, .86, .54)
    fern(vine(.43), [163, 185], 16, 5, .82, .61)
    fern(vine(.07), [129, 197], 6, 8, 1.12, .69)
  } else {
    const tail = shoot([128, 15], [100, 199], -15, 1.95)
    const split = shoot(tail(.19), [183, 151], 15, 1.54)
    leaf(split(.18), 59, 13, 10, .53)
    leaf(split(.49), 46, 26, 11, .32)
    leaf(split(.68), -28, 44, 9, .79)
    leaf(split(.99), 13, 39, 6, .86)
    leaf(tail(.07), -64, 22, 15, .47)
    leaf(tail(.29), -67, 42, 14, .6)
    leaf(tail(.4), 44, 29, 13, .81)
    leaf(tail(.6), -41, 43, 11, .46)
    leaf(tail(.77), 28, 30, 9, .79)
    leaf(tail(.99), 13, 39, 7, .97)
  }
}

function downsample(input: Pixels, width: number, linear: Float32Array, srgb: Uint8Array) {
  const data = new Uint8Array(width * width * 4)
  const stride = width * 8
  for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    const p = y * 2 * stride + x * 8, q = p + stride
    const a = input[p + 3], b = input[p + 7], c = input[q + 3], d = input[q + 7]
    const alpha = a + b + c + d
    if (!alpha) continue
    for (let k = 0; k < 3; k++) {
      const light = linear[input[p + k]] * a + linear[input[p + 4 + k]] * b
        + linear[input[q + k]] * c + linear[input[q + 4 + k]] * d
      data[i + k] = srgb[Math.round(light * 4096 / alpha)]
    }
    data[i + 3] = Math.round(alpha * .25)
  }
  return data
}

/** Breadth-first flood from opaque samples. Keep alpha unchanged and
 * never let a neighbouring variant bleed through a transparent gutter. */
function finishCell(data: Uint8Array, width: number, tile: number, target?: number) {
  const n = width / 2, x0 = (tile % 2) * n, y0 = (tile >> 1) * n
  const hist = new Uint32Array(256), queue = new Uint32Array(n * n)
  let count = 0, covered = 0
  for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) {
    const i = y * width + x
    const alpha = data[4 * i + 3]
    hist[alpha]++
    if (alpha) queue[count++] = i
    if (alpha >= threshold) covered++
  }
  const spread = (from: number, to: number) => {
    if (data[to * 4 + 1]) return
    for (let k = 0; k < 3; k++) data[to * 4 + k] = data[from * 4 + k]
    queue[count++] = to
  }
  for (let i = 0; i < count; i++) {
    const p = queue[i], x = p % width, y = Math.floor(p / width)
    if (x > x0) spread(p, p - 1)
    if (x < x0 + n - 1) spread(p, p + 1)
    if (y > y0) spread(p, p - width)
    if (y < y0 + n - 1) spread(p, p + width)
  }
  if (target === undefined) return covered / (n * n)
  // Find the closest attainable coverage by moving the cutoff through
  // the histogram. Minimize gain changes when several splits tie.
  const wanted = target * n * n
  let error = Math.abs(covered - wanted), passing = 0, split = threshold
  for (let a = 255; a >= 1; a--) {
    passing += hist[a]
    const delta = Math.abs(passing - wanted)
    if (delta < error || delta === error && Math.abs(a - threshold) < Math.abs(split - threshold)) {
      split = a
      error = delta
    }
  }
  const gain = clamp((threshold - .5) / (split - .5), .65, 4)
  for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) {
    const i = (y * width + x) * 4 + 3
    data[i] = Math.min(255, Math.round(data[i] * gain))
  }
  return target
}

export function sampleBotanicalLevels() {
  const linear = Float32Array.from({ length: 256 }, (_, i) => {
    const v = i / 255
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
  })
  const srgb = Uint8Array.from({ length: 4097 }, (_, i) => {
    const v = i / 4096
    return Math.round(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055))
  })
  const samples = new Uint8ClampedArray(size * size * 16)
  for (let tile = 0; tile < 4; tile++) sprig(samples, tile)
  const levels = [], targets: number[] = []
  let raw: Pixels = samples
  for (let width = size; width >= 1; width /= 2) {
    // Always reduce the *uncorrected* alpha to avoid accumulating gain.
    raw = downsample(raw, width, linear, srgb)
    const data = raw.slice()
    if (width === 2) {
      // One texel per design. Round the total once and assign the passing
      // texels to the fullest cells, otherwise all four round down to zero.
      const passes = Math.round(targets.reduce((sum, t) => sum + t, 0))
      const ranked = [0, 1, 2, 3].sort((a, b) => targets[b] - targets[a])
      ranked.forEach((tile, i) => finishCell(data, width, tile, i < passes ? 1 : 0))
    } else if (width > 2) {
      for (let tile = 0; tile < 4; tile++) targets[tile] = finishCell(data, width, tile, targets[tile])
    }
    levels.push({ width, height: width, data })
  }
  return levels
}

const acquire = sharedDetailTexture(() => {
  const leaves = detailSamples?.leaves
  const levels = leaves?.length === 10 && leaves.every(({ width, height, data }, i) =>
    width === size >> i && height === width && data.length === width * height * 4) ? leaves : sampleBotanicalLevels()
  const texture = new THREE.DataTexture(levels[0].data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)
  texture.name = 'Edge botanical atlas'
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.mipmaps = levels
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return texture
})

export function botanicalAtlas(tracker: ResourceTracker) {
  const texture = acquire(tracker)
  registerRockCustomTexture(tracker, texture, 1_398_100)
  // The shared warmup registry marks its maps as runtime mineral data.
  // This is a real base-colour MASK map, including during concurrent GLB export.
  delete texture.userData.rockPbrRuntime
  return texture
}
