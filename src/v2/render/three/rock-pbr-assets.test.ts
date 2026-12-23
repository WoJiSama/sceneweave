import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RockPbrManifest } from './rock-pbr-types.js'
import { ROCK_PBR_ASSET_BASE, ROCK_PBR_DEFAULTS } from './rock-pbr.js'

type Image = { width: number; height: number; data: Buffer }
type Decode = (bytes: Buffer) => Image
const load = createRequire(import.meta.url)
// Playwright ships both decoders with the pinned dev dependency. No browser
// process, colour management or Canvas alpha conversion in this test.
const { decodeWebp, encodeWebp } = load('playwright-core/lib/coreBundle').utils as {
  decodeWebp: Decode
  encodeWebp: (image: Image, options: { quality: number }) => Buffer
}
const decodePng: Decode = load('playwright-core/lib/utilsBundle').PNG.sync.read
const { synthesize } = load('../../../../tools/rock-bake/maps.mjs') as {
  synthesize: (name: string) => { albedo: Buffer; normal: Buffer; controls: Buffer }
}
const root = join('public', ROCK_PBR_ASSET_BASE)
const manifest: RockPbrManifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
const rocks = ['sandstone', 'basalt', 'granite'] as const

// The last and first texels are adjacent samples, not duplicate endpoints.
// Compare that step with the three steps on either side, per axis and channel.
function checkJoins({ data, width: n }: Image, channels: number, lossy = false) {
  for (const stride of [1, n]) {
    for (let c = 0; c < channels; c++) {
      let seam = 0, neighbours = 0
      for (let t = 0; t < n; t++) {
        const row = t * (n / stride)
        for (let k = -3; k <= 3; k++) {
          const a = row + ((k + n - 1) % n) * stride
          const b = row + ((k + n) % n) * stride
          const step = Math.abs(data[a * 4 + c] - data[b * 4 + c])
          if (k === 0) seam += step
          else neighbours += step
        }
      }
      const ratio = seam / (neighbours / 6)
      expect(ratio, `wrap stride ${stride}, channel ${c}`).toBeGreaterThan(0.5)
      // Lossy WebP has independent chroma blocks at the image edges.
      expect(ratio, `wrap stride ${stride}, channel ${c}`).toBeLessThan(lossy ? 1.9 : 1.45)
    }
  }
}

// RMS contrast surviving an ~90 mm footprint within ~750 mm patches.
// The two box filters reject both single-texel grit and broad colour drift.
function middleBand({ data, width: n }: Image, channel: number) {
  function meanSquare(resolution: number) {
    const step = n / resolution
    const bins = new Float64Array(resolution ** 2)
    for (let y = 0; y < n; y++) {
      const row = Math.floor(y / step) * resolution
      for (let x = 0; x < n; x++) bins[row + Math.floor(x / step)] += data[(y * n + x) * 4 + channel]
    }
    return bins.reduce((sum, value) => sum + (value / step ** 2) ** 2, 0) / bins.length
  }
  return Math.sqrt(meanSquare(128) - meanSquare(16))
}

function checkColour(image: Image, means: readonly number[]) {
  const linear = Array.from({ length: 256 }, (_, i) => {
    const s = i / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  expect(means).toHaveLength(3)
  for (let c = 0; c < 3; c++) {
    let encoded = 0, decoded = 0
    for (let i = c; i < image.data.length; i += 4) {
      encoded += image.data[i]
      decoded += linear[image.data[i]]
    }
    const count = image.width * image.height
    expect(encoded / (count * 255)).toBeGreaterThanOrEqual(0.78)
    expect(encoded / (count * 255)).toBeLessThanOrEqual(0.85)
    expect(means[c]).toBeCloseTo(decoded / count, 8)
  }
}

function checkNormals(normal: Buffer, controls: Buffer) {
  let maxError = 0, minZ = 1, minAlpha = 255
  for (let i = 0; i < normal.length; i += 4) {
    const x = normal[i] / 127.5 - 1, y = normal[i + 1] / 127.5 - 1, z = normal[i + 2] / 127.5 - 1
    minAlpha = Math.min(minAlpha, normal[i + 3])
    minZ = Math.min(minZ, z)
    maxError = Math.max(maxError, Math.abs(z - Math.sqrt(1 - x * x - y * y)))
  }
  expect(minAlpha).toBe(255)
  expect(minZ).toBeGreaterThan(0)
  expect(maxError).toBeLessThanOrEqual(1 / 255)

  // flipY=false makes file rows increase along tangent +V. The 2x2 mean
  // normal must oppose the wrapped height gradient, even at the join itself.
  for (const axis of [0, 1]) {
    let dot = 0, gradients = 0, slopes = 0
    for (let t = 0; t < 512; t++) {
      for (const k of [0, 511]) {
        const row = axis ? t : t * 512, stride = axis ? 512 : 1
        const before = row + ((k + 511) % 512) * stride
        const after = row + ((k + 1) % 512) * stride
        const g = controls[before * 4 + 2] - controls[after * 4 + 2]
        const x = axis ? t : k, y = axis ? k : t
        const rowBytes = 4 * 1024, i = (2 * y * 1024 + 2 * x) * 4 + axis
        const slope = normal[i] + normal[i + 4] + normal[i + rowBytes] + normal[i + rowBytes + 4] - 4 * 127.5
        dot += slope * g
        gradients += g * g
        slopes += slope * slope
      }
    }
    expect(dot / Math.sqrt(gradients * slopes)).toBeGreaterThan(0.85)
  }
}

function checkControls(data: Buffer, name: typeof rocks[number]) {
  const min = [255, 255, 255, 255], max = [0, 0, 0, 0]
  for (let i = 0; i < data.length; i++) {
    min[i % 4] = Math.min(min[i % 4], data[i])
    max[i % 4] = Math.max(max[i % 4], data[i])
  }
  expect(min[0] / 255).toBeGreaterThanOrEqual(0.35)
  expect(min[0] / 255).toBeLessThan(0.55)
  expect([max[0], min[2], max[2], min[3], max[3]]).toEqual([255, 0, 255, 0, 255])
  const [low, high] = { sandstone: [0.78, 0.94], basalt: [0.64, 0.88], granite: [0.66, 0.91] }[name]
  expect(min[1] / 255).toBeGreaterThanOrEqual(low)
  expect(max[1] / 255).toBeLessThanOrEqual(high)
  expect(max[1] - min[1]).toBeGreaterThan(30)
}

describe('baked rock material library', () => {
  it('registers three complete material sets within the library download budget', () => {
    expect(manifest.version).toBe(1)
    expect(Object.keys(manifest.materials).sort()).toEqual([...rocks].sort())
    let total = 0
    for (const name of rocks) {
      const entry = manifest.materials[name]
      expect(entry).toEqual({ ...ROCK_PBR_DEFAULTS[name], albedoMeanLinear: entry.albedoMeanLinear })
      for (const [file, budget] of [[entry.albedoFile, 256], [entry.normalFile, 1216], [entry.controlsFile, 576]] as const) {
        const bytes = statSync(join(root, file)).size
        expect(bytes, file).toBeLessThanOrEqual(budget * 1024)
        total += bytes
      }
    }
    expect(total).toBeLessThanOrEqual(6 * 1024 ** 2)
  })

  it.each(rocks)('%s reproduces the published Q90 image and every lossless channel', name => {
    const entry = manifest.materials[name]
    const a = readFileSync(join(root, entry.albedoFile))
    const n = readFileSync(join(root, entry.normalFile))
    const c = readFileSync(join(root, entry.controlsFile))
    expect(a.toString('ascii', 8, 16)).toBe('WEBPVP8 ')
    expect(n.toString('ascii', 8, 16)).toBe('WEBPVP8L')
    expect([...c.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]) // non-interlaced RGBA8
    const albedo = decodeWebp(a), normal = decodeWebp(n), controls = decodePng(c)
    expect([albedo.width, albedo.height, normal.width, normal.height]).toEqual([1024, 1024, 1024, 1024])
    expect([controls.width, controls.height]).toEqual([512, 512])
    const original = synthesize(name)
    expect(encodeWebp({ width: 1024, height: 1024, data: original.albedo }, { quality: 90 }).equals(a)).toBe(true)
    expect(normal.data.equals(original.normal)).toBe(true)
    expect(controls.data.equals(original.controls)).toBe(true)
    checkColour(albedo, entry.albedoMeanLinear)
    checkNormals(normal.data, controls.data)
    checkControls(controls.data, name)
    checkJoins(albedo, 3, true)
    checkJoins(normal, 3)
    checkJoins(controls, 4)
    expect(middleBand(albedo, 1)).toBeGreaterThan(6)
    expect(middleBand(controls, 2)).toBeGreaterThan(18)
    expect(middleBand(normal, 0)).toBeGreaterThan(10)
    expect(middleBand(normal, 1)).toBeGreaterThan(10)

  }, 15_000)
})
