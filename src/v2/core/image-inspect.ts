export type StaticImageMime = 'image/png' | 'image/jpeg' | 'image/webp'

export interface ImageHeader {
  mimeType: StaticImageMime
  width: number
  height: number
}

export const ARCHIVE_LIMITS = Object.freeze({
  compressedBytes: 304 * 1024 * 1024,
  expandedBytes: 300 * 1024 * 1024,
  sceneBytes: 20 * 1024 * 1024,
  imageBytes: 20 * 1024 * 1024,
  imageSide: 8192,
  imagePixels: 32_000_000,
})

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const rotate = (n: number, bits: number) => (n >>> bits) | (n << (32 - bits))

/** Synchronous byte SHA-256 available in browser and Node without platform globals. */
export function sha256Bytes(bytes: Uint8Array): string {
  if (!(bytes.buffer instanceof ArrayBuffer)) bytes = bytes.slice()
  const fullLength = Math.floor(bytes.length / 64) * 64
  const remaining = bytes.length - fullLength
  const tail = new Uint8Array(remaining < 56 ? 64 : 128)
  tail.set(bytes.subarray(fullLength))
  tail[remaining] = 0x80
  const input = new DataView(bytes.buffer, bytes.byteOffset, fullLength)
  const ending = new DataView(tail.buffer)
  const bitLength = bytes.length * 8
  ending.setUint32(tail.length - 8, Math.floor(bitLength / 0x100000000))
  ending.setUint32(tail.length - 4, bitLength >>> 0)
  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const words = new Uint32Array(64)
  for (let offset = 0; offset < fullLength + tail.length; offset += 64) {
    const view = offset < fullLength ? input : ending
    const blockOffset = offset < fullLength ? offset : offset - fullLength
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(blockOffset + i * 4)
    for (let i = 16; i < 64; i++) {
      const a = words[i - 15], b = words[i - 2]
      const s0 = rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3)
      const s1 = rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10)
      words[i] = (words[i - 16] + s0 + words[i - 7] + s1) >>> 0
    }
    let a = state[0], b = state[1], c = state[2], d = state[3]
    let e = state[4], f = state[5], g = state[6], h = state[7]
    for (let i = 0; i < 64; i++) {
      const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)
      const choose = (e & f) ^ (~e & g)
      const t1 = (h + sum1 + choose + SHA256_K[i] + words[i]) >>> 0
      const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (sum0 + majority) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d
    state[4] += e; state[5] += f; state[6] += g; state[7] += h
  }
  return [...state].map(n => n.toString(16).padStart(8, '0')).join('')
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function failImage(message: string): never {
  throw new Error(`位图无效：${message}`)
}

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]
const pngIendChunk = new Uint8Array([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
const ascii = (bytes: Uint8Array, offset: number, size: number) =>
  String.fromCharCode(...bytes.subarray(offset, offset + size))

/**
 * Normalize benign non-standard PNG container framing on user-imported files
 * (e.g. ancillary chunks before IHDR, trailing chunks/bytes after IEND, non-empty IEND, or omitted IEND)
 * before strict inspection and browser decoding.
 */
export function sanitizePngBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.length < 8 || !pngSignature.every((value, index) => bytes[index] === value)) return bytes.slice()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kept: Uint8Array[] = []
  let cursor = 8
  let seenIhdr = false
  let seenIdat = false
  let seenIend = false
  let needsRewrite = false
  let count = 0
  while (cursor < bytes.length) {
    if (cursor + 12 > bytes.length) return bytes.slice()
    const length = view.getUint32(cursor)
    if (cursor + 12 + length > bytes.length) return bytes.slice()
    const type = ascii(bytes, cursor + 4, 4)
    if (!/^[A-Za-z]{4}$/.test(type) || type[2] !== type[2].toUpperCase()) return bytes.slice()
    if (crc32(bytes.subarray(cursor + 4, cursor + 8 + length)) !== view.getUint32(cursor + 8 + length)) return bytes.slice()
    const chunkEnd = cursor + 12 + length
    if (++count > 100_000) return bytes.slice()
    if (type === 'IEND') {
      seenIend = true
      if (length !== 0) {
        kept.push(pngIendChunk)
        needsRewrite = true
      } else {
        kept.push(bytes.subarray(cursor, chunkEnd))
      }
      if (chunkEnd < bytes.length) needsRewrite = true
      break
    }
    if (!seenIhdr) {
      if (type === 'IHDR') {
        seenIhdr = true
        kept.push(bytes.subarray(cursor, chunkEnd))
      } else if (type[0] === type[0].toLowerCase()) {
        needsRewrite = true
      } else {
        kept.push(bytes.subarray(cursor, chunkEnd))
      }
    } else {
      if (type === 'IDAT') seenIdat = true
      kept.push(bytes.subarray(cursor, chunkEnd))
    }
    cursor = chunkEnd
  }
  if (!seenIhdr) return bytes.slice()
  if (!seenIend) {
    if (!seenIdat) return bytes.slice()
    kept.push(pngIendChunk)
    needsRewrite = true
  }
  if (!needsRewrite) return bytes.slice()
  const total = 8 + kept.reduce((sum, chunk) => sum + chunk.length, 0)
  const output = new Uint8Array(total)
  output.set(bytes.subarray(0, 8), 0)
  let offset = 8
  for (const chunk of kept) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

function dimensions(width: number, height: number): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || width > ARCHIVE_LIMITS.imageSide || height > ARCHIVE_LIMITS.imageSide
    || !Number.isSafeInteger(width * height) || width * height > ARCHIVE_LIMITS.imagePixels) {
    failImage('位图尺寸或像素超过保护值。')
  }
}

interface PngChunk { type: string; data: Uint8Array }

function pngChunks(bytes: Uint8Array): PngChunk[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: PngChunk[] = []
  let cursor = 8
  while (cursor < bytes.length) {
    if (cursor + 12 > bytes.length) failImage('PNG 块截断。')
    const length = view.getUint32(cursor)
    if (cursor + 12 + length > bytes.length) failImage('PNG 块长度越界。')
    const type = ascii(bytes, cursor + 4, 4)
    if (!/^[A-Za-z]{4}$/.test(type) || type[2] !== type[2].toUpperCase()) failImage('PNG 块类型无效。')
    if (crc32(bytes.subarray(cursor + 4, cursor + 8 + length)) !== view.getUint32(cursor + 8 + length)) {
      failImage('PNG CRC 校验失败。')
    }
    chunks.push({ type, data: bytes.subarray(cursor + 8, cursor + 8 + length) })
    cursor += 12 + length
    if (chunks.length > 100_000) failImage('PNG 块数量超过保护值。')
  }
  if (chunks[0]?.type !== 'IHDR' || chunks[0].data.length !== 13 || chunks.at(-1)?.type !== 'IEND' || chunks.at(-1)!.data.length) {
    failImage('PNG 缺少规范的 IHDR/IEND。')
  }
  if (chunks.filter(chunk => chunk.type === 'IHDR').length !== 1 || chunks.filter(chunk => chunk.type === 'IEND').length !== 1
    || !chunks.some(chunk => chunk.type === 'IDAT')) {
    failImage('PNG 关键块缺失或重复。')
  }
  const firstData = chunks.findIndex(chunk => chunk.type === 'IDAT')
  const lastData = chunks.findLastIndex(chunk => chunk.type === 'IDAT')
  if (chunks.slice(firstData, lastData + 1).some(chunk => chunk.type !== 'IDAT')) failImage('PNG IDAT 必须连续。')
  const allowedCritical = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND'])
  for (const chunk of chunks) {
    if (['acTL', 'fcTL', 'fdAT'].includes(chunk.type)) failImage('不支持 APNG 动画。')
    if (chunk.type[0] === chunk.type[0].toUpperCase() && !allowedCritical.has(chunk.type)) failImage('不支持的 PNG 关键块。')
  }
  const header = chunks[0].data
  const colorType = header[9], bitDepth = header[8]
  const depths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
  if (!depths[colorType]?.includes(bitDepth)) failImage('PNG 色彩种类或位深无效。')
  const palette = chunks.filter(chunk => chunk.type === 'PLTE')
  const transparency = chunks.filter(chunk => chunk.type === 'tRNS')
  if (palette.length > 1 || palette.some(chunk => chunk.data.length < 3 || chunk.data.length > 768 || chunk.data.length % 3 || chunks.indexOf(chunk) > firstData)
    || (colorType === 3 && (palette.length !== 1 || palette[0].data.length / 3 > 2 ** bitDepth))
    || ([0, 4].includes(colorType) && palette.length)) {
    failImage('PNG 调色板无效。')
  }
  if (transparency.length > 1 || transparency.some(chunk => chunks.indexOf(chunk) > firstData || [4, 6].includes(colorType)
    || (colorType === 0 && chunk.data.length !== 2) || (colorType === 2 && chunk.data.length !== 6)
    || (colorType === 3 && (!palette.length || !chunk.data.length || chunk.data.length > palette[0].data.length / 3 || chunks.indexOf(chunk) < chunks.indexOf(palette[0]))))) {
    failImage('PNG 透明通道无效。')
  }
  return chunks
}

function readPng(bytes: Uint8Array, normalized: boolean): ImageHeader {
  const chunks = pngChunks(bytes)
  if (normalized) {
    const allowed = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'sRGB'])
    if (chunks.some(chunk => !allowed.has(chunk.type))) failImage('PNG 含未规范化的元数据或色彩块；请重新导入素材。')
    const srgb = chunks.filter(chunk => chunk.type === 'sRGB')
    const paletteIndex = chunks.findIndex(chunk => chunk.type === 'PLTE')
    const dataIndex = chunks.findIndex(chunk => chunk.type === 'IDAT')
    if (srgb.length > 1 || srgb.some(chunk => chunk.data.length !== 1 || chunk.data[0] > 3 || chunks.indexOf(chunk) > dataIndex
      || (paletteIndex >= 0 && chunks.indexOf(chunk) > paletteIndex))) {
      failImage('PNG sRGB 标记无效。')
    }
  }
  const header = chunks[0].data
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const width = view.getUint32(0), height = view.getUint32(4)
  if (header[10] !== 0 || header[11] !== 0 || header[12] > 1) failImage('PNG 编码不受支持。')
  dimensions(width, height)
  return { mimeType: 'image/png', width, height }
}

function readJpeg(bytes: Uint8Array, normalized: boolean): ImageHeader {
  let cursor = 2
  let header: ImageHeader | undefined
  let scans = 0
  let ended = false
  while (cursor < bytes.length) {
    if (bytes[cursor++] !== 0xff) failImage('JPEG 标记无效。')
    while (bytes[cursor] === 0xff) cursor++
    const marker = bytes[cursor++]
    if (marker === 0xd9) { ended = true; break }
    if (marker === 0xd8 || marker === 0 || marker === undefined || (marker >= 0xd0 && marker <= 0xd7)) failImage('JPEG 标记顺序无效。')
    if (cursor + 2 > bytes.length) failImage('JPEG 块截断。')
    const size = bytes[cursor] * 256 + bytes[cursor + 1]
    if (size < 2 || cursor + size > bytes.length) failImage('JPEG 块长度越界。')
    const data = bytes.subarray(cursor + 2, cursor + size)
    if (marker === 0xe2 && ascii(data, 0, 4) === 'MPF\0') failImage('不支持多帧 MPO/JPEG。')
    if (normalized && ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe)) failImage('JPEG 含 EXIF/XMP/ICC/注释等元数据；请重新导入素材。')
    if (marker === 0xe0 && normalized && (ascii(data, 0, 5) !== 'JFIF\0' || data.length !== 14 || data[12] !== 0 || data[13] !== 0)) {
      failImage('JPEG JFIF 含不支持的附加元数据。')
    }
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (header || data.length < 6 || data[0] !== 8 || data.length !== 6 + data[5] * 3
        || (normalized && ![1, 3].includes(data[5]))) {
        failImage('JPEG 必须为单帧 8 位灰阶或 sRGB 静态图片。')
      }
      const height = data[1] * 256 + data[2], width = data[3] * 256 + data[4]
      dimensions(width, height)
      header = { mimeType: 'image/jpeg', width, height }
    } else if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      failImage('JPEG 帧编码不受支持。')
    }
    cursor += size
    if (marker === 0xda) {
      if (!header || ++scans > 10_000) failImage('JPEG 扫描顺序或数量无效。')
      while (cursor < bytes.length) {
        if (bytes[cursor] !== 0xff) { cursor++; continue }
        const next = bytes[cursor + 1]
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) { cursor += 2; continue }
        if (next === 0xff) { cursor++; continue }
        break
      }
    }
  }
  if (!ended || cursor !== bytes.length || !header || !scans) failImage('JPEG 截断、多帧或尾部含额外内容。')
  return header
}

function readWebp(bytes: Uint8Array, normalized: boolean): ImageHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 20 || view.getUint32(4, true) + 8 !== bytes.length) failImage('WebP RIFF 长度无效。')
  let cursor = 12
  let header: ImageHeader | undefined
  let extended: { width: number; height: number } | undefined
  const seen = new Set<string>()
  const u24 = (data: Uint8Array, offset: number) => data[offset] + data[offset + 1] * 256 + data[offset + 2] * 65536
  while (cursor < bytes.length) {
    if (cursor + 8 > bytes.length) failImage('WebP 块截断。')
    const type = ascii(bytes, cursor, 4), size = view.getUint32(cursor + 4, true)
    const end = cursor + 8 + size
    if (end + (size % 2) > bytes.length || seen.has(type)) failImage('WebP 块越界或重复。')
    seen.add(type)
    const data = bytes.subarray(cursor + 8, end)
    if (['ANIM', 'ANMF'].includes(type)) failImage('不支持动画 WebP。')
    if (normalized && ['ICCP', 'EXIF', 'XMP '].includes(type)) failImage('WebP 含未规范化的色彩或私有元数据。')
    if (!['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ICCP', 'EXIF', 'XMP '].includes(type)) failImage('WebP 含不支持的块。')
    if (type === 'VP8X') {
      if (cursor !== 12 || size !== 10 || (data[0] & 0xc3) || data[1] || data[2] || data[3]) failImage('WebP 扩展头无效或为动画。')
      if (normalized && (data[0] & 0x2c)) failImage('WebP 色彩或元数据尚未规范化。')
      extended = { width: u24(data, 4) + 1, height: u24(data, 7) + 1 }
      dimensions(extended.width, extended.height)
    }
    if (type === 'VP8 ' || type === 'VP8L') {
      if (header) failImage('WebP 必须为单帧。')
      let width: number, height: number
      if (type === 'VP8 ') {
        if (data.length < 10 || (data[0] & 1) || data[3] !== 0x9d || data[4] !== 1 || data[5] !== 0x2a) failImage('WebP VP8 帧头无效。')
        width = (data[6] + data[7] * 256) & 0x3fff
        height = (data[8] + data[9] * 256) & 0x3fff
      } else {
        if (data.length < 5 || data[0] !== 0x2f || (data[4] >> 5)) failImage('WebP VP8L 帧头无效。')
        const bits = (data[1] | data[2] << 8 | data[3] << 16 | data[4] << 24) >>> 0
        width = (bits & 0x3fff) + 1
        height = ((bits >>> 14) & 0x3fff) + 1
      }
      dimensions(width, height)
      header = { mimeType: 'image/webp', width, height }
    }
    if (size % 2 && bytes[end] !== 0) failImage('WebP 填充字节无效。')
    cursor = end + (size % 2)
  }
  if (!header || (extended && (extended.width !== header.width || extended.height !== header.height))) failImage('WebP 缺帧或尺寸不一致。')
  return header
}

/** Inspect container/static image format before invoking a browser decoder. */
export function inspectImageBytes(bytes: Uint8Array, normalized = true): ImageHeader {
  if (!bytes.length || bytes.length > ARCHIVE_LIMITS.imageBytes) failImage('单位图编码超过 20 MiB 或为空。')
  if (pngSignature.every((value, index) => bytes[index] === value)) return readPng(bytes, normalized)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return readJpeg(bytes, normalized)
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return readWebp(bytes, normalized)
  return failImage('仅支持静态 PNG、JPEG 或 WebP；实际格式不符。')
}
