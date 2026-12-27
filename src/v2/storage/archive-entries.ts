import { Inflate, ZipPassThrough } from 'fflate'

export const maxUncompressedBytes = 128 * 1024 * 1024
const unzipChunkBytes = 16 * 1024
const forbiddenNames = new Set(['__proto__', 'constructor', 'prototype'])

export function isAssetEntry(name: string): boolean {
  const match = /^assets\/([a-z0-9_-]+)\.(?:png|jpg|webp|glb)$/i.exec(name)
  return match !== null && match[0] === name && !forbiddenNames.has(match[1].toLowerCase())
}

export function assertArchiveSize(byteLength: number): void {
  if (byteLength > maxUncompressedBytes) throw new Error('Project archive exceeds the 128 MB (128 MiB) uncompressed limit')
}

interface ZipEntry {
  name: string
  start: number
  dataStart: number
  dataEnd: number
  compressedSize: number
  size: number
  method: 0 | 8
  checksum: number
  flags: number
}

// Keep the opening worker independent of the world parser and its schemas.
// fflate's pass-through computes a ZIP CRC32 without copying the input.
function checksum(bytes: Uint8Array) {
  const file = new ZipPassThrough('')
  file.ondata = () => {}
  file.push(bytes, true)
  return file.crc >>> 0
}

function invalidZip(): never {
  throw new Error('Invalid project ZIP archive')
}

/** Validate the complete central directory and each local range before
 * allocating output. A data descriptor is allowed with or without signature. */
export function preflightZip(bytes: Uint8Array, compressedLimit: number, manifest: string,
  limits = { entries: 65534, media: 20 * 1024 * 1024 }) {
  if (!Number.isSafeInteger(compressedLimit) || bytes.length > compressedLimit || bytes.length < 22) invalidZip()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset: number) => view.getUint16(offset, true)
  const u32 = (offset: number) => view.getUint32(offset, true)
  // Streaming writers can reserve ZIP64 fields even for small projects.
  // All supported offsets and lengths fit in 32 bits under our archive caps.
  const u64 = (offset: number) => {
    if (u32(offset + 4)) invalidZip()
    return u32(offset)
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  function entryFields(offset: number, end: number, path: Uint8Array, size: number, compressedSize: number, start = 0, disk = 0) {
    let extended = false
    while (offset < end) {
      if (offset + 4 > end) invalidZip()
      const type = u16(offset), data = offset + 4, next = data + u16(offset + 2)
      if (next > end) invalidZip()
      if (type === 0x0001) {
        if (extended) invalidZip()
        extended = true
        let field = data
        const read = () => {
          field += 8
          if (field > next) invalidZip()
          return u64(field - 8)
        }
        if (size === 0xffffffff) size = read()
        if (compressedSize === 0xffffffff) compressedSize = read()
        if (start === 0xffffffff) start = read()
        if (disk === 0xffff) {
          if (field + 4 > next) invalidZip()
          disk = u32(field)
          field += 4
        }
        if (field !== next) invalidZip()
      }
      // A Unicode path extension cannot silently introduce a second name.
      if (type === 0x7075 && (data + 5 > next || bytes[data] !== 1 || u32(data + 1) !== checksum(path)
        || decoder.decode(bytes.subarray(data + 5, next)) !== decoder.decode(path))) invalidZip()
      offset = next
    }
    if (disk || size === 0xffffffff || compressedSize === 0xffffffff || start === 0xffffffff) invalidZip()
    return { size, compressedSize, start }
  }
  const earliest = Math.max(0, bytes.length - 22 - 0xffff)
  let end = bytes.length - 22
  while (end >= earliest && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  if (end < earliest || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) invalidZip()
  let count = u16(end + 10), central = u32(end + 16), length = u32(end + 12)
  // Accept a single-disk ZIP64 end record only when every non-sentinel
  // field in the ordinary directory agrees. No unexplained gaps are allowed.
  const locator = end - 20
  if (central + length !== end && locator >= 56 && u32(locator) === 0x07064b50) {
    const record = u64(locator + 8)
    if (u32(locator + 4) || u32(locator + 16) !== 1 || record + 56 !== locator ||
      u32(record) !== 0x06064b50 || u64(record + 4) !== 44 || u32(record + 16) || u32(record + 20) ||
      u64(record + 24) !== u64(record + 32) || (count !== 0xffff && count !== u64(record + 32)) ||
      (length !== 0xffffffff && length !== u64(record + 40)) || (central !== 0xffffffff && central !== u64(record + 48))) invalidZip()
    count = u64(record + 32)
    length = u64(record + 40)
    central = u64(record + 48)
    end = record
  }
  if (count > limits.entries) throw new Error('Too many archive entries')
  if (central + length !== end) invalidZip()
  const entries: ZipEntry[] = []
  const names = new Set<string>()
  let declaredBytes = 0, cursor = central
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) invalidZip()
    const nameEnd = cursor + 46 + u16(cursor + 28)
    const extraEnd = nameEnd + u16(cursor + 30)
    const next = extraEnd + u16(cursor + 32)
    if (next > end) invalidZip()
    const path = bytes.subarray(cursor + 46, nameEnd)
    const name = decoder.decode(path)
    if (name !== manifest && !isAssetEntry(name)) throw new Error(`Unsafe project archive path: ${name}`)
    if (names.has(name)) throw new Error(`Duplicate project archive entry: ${name}`)
    names.add(name)
    const { size, compressedSize, start } = entryFields(nameEnd, extraEnd, path,
      u32(cursor + 24), u32(cursor + 20), u32(cursor + 42), u16(cursor + 34))
    const flags = u16(cursor + 8), method = u16(cursor + 10)
    if (flags & ~0x080e || (method !== 0 && method !== 8)) throw new Error('Unsupported project archive compression or flags')
    declaredBytes += size
    assertArchiveSize(declaredBytes)
    if (name !== manifest && size > limits.media) throw new Error(`Archive media exceeds ${limits.media / 1024 / 1024} MiB`)
    entries.push({ name, start, dataStart: 0, dataEnd: 0, compressedSize, method,
      flags, size, checksum: u32(cursor + 16) })
    cursor = next
  }
  if (cursor !== end) invalidZip()
  if (!names.has(manifest)) throw new Error(`Project archive is missing ${manifest}`)

  let nextStart = 0
  for (const entry of entries.sort((a, b) => a.start - b.start)) {
    const { start, flags, method, size, compressedSize } = entry
    if (start !== nextStart || start + 30 > central || u32(start) !== 0x04034b50 ||
        u16(start + 6) !== flags || u16(start + 8) !== method) invalidZip()
    const nameEnd = start + 30 + u16(start + 26)
    const dataStart = nameEnd + u16(start + 28), dataEnd = dataStart + compressedSize
    if (dataEnd > central || (method === 0 && compressedSize !== size) || (method === 8 && !compressedSize)) invalidZip()
    const path = bytes.subarray(start + 30, nameEnd)
    if (decoder.decode(path) !== entry.name) invalidZip()
    const local = entryFields(nameEnd, dataStart, path, u32(start + 22), u32(start + 18))
    const matches = (value: number, expected: number) => value === expected || ((flags & 8) && !value)
    if (!matches(u32(start + 14), entry.checksum) || !matches(local.compressedSize, compressedSize) || !matches(local.size, size)) invalidZip()
    nextStart = dataEnd
    if (flags & 8) {
      const wide = u32(start + 22) === 0xffffffff || u32(start + 18) === 0xffffffff
      const descriptorBytes = wide ? 20 : 12
      const sizesMatch = (at: number) => u32(at) === entry.checksum && (wide
        ? u64(at + 4) === compressedSize && u64(at + 12) === size
        : u32(at + 4) === compressedSize && u32(at + 8) === size)
      if (dataEnd + descriptorBytes + 4 <= central && u32(dataEnd) === 0x08074b50 && sizesMatch(dataEnd + 4)) nextStart += descriptorBytes + 4
      else if (dataEnd + descriptorBytes <= central && sizesMatch(dataEnd)) nextStart += descriptorBytes
      else invalidZip()
    }
    entry.dataStart = dataStart
    entry.dataEnd = dataEnd
  }
  if (nextStart !== central) invalidZip()
  return entries
}

function output(entry: ZipEntry) {
  const contents = new Uint8Array(entry.size)
  let written = 0
  return {
    push(chunk: Uint8Array) {
      if (written + chunk.length > contents.length) throw new Error(`Project archive entry exceeds its declared size: ${entry.name}`)
      contents.set(chunk, written)
      written += chunk.length
    },
    finish() {
      if (written !== contents.length) throw new Error(`Truncated project archive entry: ${entry.name}`)
      if (checksum(contents) !== entry.checksum) throw new Error(`Invalid archive entry CRC: ${entry.name}`)
      return contents
    },
  }
}

export function readZipEntry(bytes: Uint8Array, entry: ZipEntry) {
  const packed = bytes.subarray(entry.dataStart, entry.dataEnd)
  const result = output(entry)
  if (entry.method === 0) result.push(packed)
  else {
    const inflate = new Inflate(result.push)
    for (let offset = 0; offset < packed.length; offset += unzipChunkBytes) {
      const end = Math.min(offset + unzipChunkBytes, packed.length)
      inflate.push(packed.subarray(offset, end), end === packed.length)
    }
  }
  return result.finish()
}

export function unpackEntries(bytes: Uint8Array, compressedLimit: number, worldEntry = 'world.json'): Map<string, Uint8Array<ArrayBuffer>> {
  const entries = preflightZip(bytes, compressedLimit, worldEntry)
  return new Map(entries.map(entry => [entry.name, readZipEntry(bytes, entry)]))
}

/** Only queue small archives. Large imports use the same checks and the
 * bounded, synchronous single-entry path to limit peak memory. */
export async function unpackOpeningEntries(bytes: Uint8Array, compressedLimit: number) {
  if (bytes.length < 64 * 1024 || bytes.length > 2 * 1024 * 1024 || typeof ReadableStream === 'undefined') {
    return unpackEntries(bytes, compressedLimit)
  }
  let first: DecompressionStream | undefined
  try { first = new DecompressionStream('deflate-raw') }
  catch { return unpackEntries(bytes, compressedLimit) }
  const entries = preflightZip(bytes, compressedLimit, 'world.json')
  const files = new Map<string, Uint8Array<ArrayBuffer>>()
  let next = 0
  async function run() {
    while (next < entries.length) {
      const entry = entries[next++]
      if (!entry.method || entry.dataEnd - entry.dataStart < 1024) {
        files.set(entry.name, readZipEntry(bytes, entry))
        continue
      }
      let offset = entry.dataStart
      const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
        pull(controller) {
          if (offset >= entry.dataEnd) return controller.close()
          const end = Math.min(offset + 4096, entry.dataEnd)
          controller.enqueue(new Uint8Array(bytes.subarray(offset, end)))
          offset = end
        },
      })
      const stream = first ?? new DecompressionStream('deflate-raw')
      first = undefined
      const reader = source.pipeThrough(stream).getReader()
      const result = output(entry)
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          result.push(value)
        }
        files.set(entry.name, result.finish())
      } finally { await reader.cancel() }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, run))
  return files
}
