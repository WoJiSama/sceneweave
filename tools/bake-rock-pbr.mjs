// node tools/bake-rock-pbr.mjs
// Optional contact sheets after baking: python tools/rock-bake/preview.py
import { mkdirSync, writeFileSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import { PNG } from 'playwright-core/lib/utilsBundle'
import core from 'playwright-core/lib/coreBundle'
import { size } from './rock-bake/fields.mjs'
import { materials } from './rock-bake/geology.mjs'
import { synthesize } from './rock-bake/maps.mjs'

// Use the lockfile's libwebp WASM and PNG codecs. No browser, GPU or native
// image libraries participate in the bake.
const { encodeWebp, decodeWebp } = core.utils
const directory = new URL('../public/assets/materials/rock/', import.meta.url)
const manifest = { version: 1, materials: {} }
const outputs = new Map()

function meanLinear(albedo) {
  const linear = Array.from({ length: 256 }, (_, i) => {
    const c = i / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  const sum = [0, 0, 0]
  for (let i = 0; i < albedo.length; i += 4) {
    for (let c = 0; c < 3; c++) sum[c] += linear[albedo[i + c]]
  }
  return sum.map(v => Number((v / (size * size)).toFixed(9)))
}

function encode(name, data, width, maxKiB, lossless) {
  const image = { data, width, height: width }
  const png = name.endsWith('.png')
  const bytes = png ? PNG.sync.write(image, { deflateLevel: 9, deflateStrategy: 0 })
    : encodeWebp(image, { lossless, quality: 90 })
  const decoded = png ? PNG.sync.read(bytes) : decodeWebp(bytes)
  if (decoded.width !== width || decoded.height !== width || (lossless && !decoded.data.equals(data))) {
    throw new Error(`Failed round trip for ${name}`)
  }
  console.log(name, bytes.length, 'bytes', lossless ? `RGBA CRC32 ${crc32(data).toString(16)}` : '')
  if (bytes.length > maxKiB * 1024) throw new Error(`${name} exceeds ${maxKiB} KiB`)
  outputs.set(name, bytes)
  return decoded.data
}

for (const [lithology, profile] of Object.entries(materials)) {
  const { albedo, normal, controls } = synthesize(lithology)
  const albedoFile = `${lithology}-albedo.webp`
  const normalFile = `${lithology}-normal.webp`
  const controlsFile = `${lithology}-controls.png`
  // Derive the normalization from the decoded Q90 image, including chroma subsampling.
  const albedoMeanLinear = meanLinear(encode(albedoFile, albedo, size, 256, false))
  encode(normalFile, normal, size, 1216, true)
  encode(controlsFile, controls, size / 2, 576, true)
  manifest.materials[lithology] = {
    lithology, albedoFile, normalFile, controlsFile,
    albedoSize: size, normalSize: size, controlsSize: size / 2,
    albedoMeanLinear, ...profile, bakerVersion: 1,
  }
  console.log('Linear RGB mean', albedoMeanLinear)
}

// Only publish after every material has passed the byte and channel checks.
mkdirSync(directory, { recursive: true })
for (const [name, data] of outputs) writeFileSync(new URL(name, directory), data)
writeFileSync(new URL('manifest.json', directory), JSON.stringify(manifest, null, 2) + '\n')
