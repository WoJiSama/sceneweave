import { afterEach, expect, it, vi } from 'vitest'
import { strFromU8, strToU8, unzipSync, Zip, ZipDeflate, zipSync } from 'fflate'
import { createBlankWorld, WorldStore } from '@sceneweave/core'
import { unpackInWorker, withPreparedProjectReader } from './home-index.js'
import { unpackEntries, unpackOpeningEntries } from './archive-entries.js'
import { readOpeningArchive } from './opening-archive.js'
import { exportProjectArchiveV2, importProjectArchiveV2 } from './project-archive.js'
import { readProjectArchiveV2, readProjectJsonV2, readStoredProject, type ProjectReadResult } from './project-reader.js'

const map = createBlankWorld({ name: 'Highlands', widthMm: 128000, heightMm: 128000 })
map.floors[0].heightfield = {
  originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 257, rows: 257,
  rleMm: Array.from({ length: 257 ** 2 }, (_, i) => [1, (i * 7133) % 90001 - 45000]).flat(),
}
const archive = exportProjectArchiveV2(map)

function openArchive(input: Uint8Array | Map<string, Uint8Array>) {
  const { text, embedded } = readOpeningArchive(input)
  const steps = WorldStore.openSteps(text, undefined, embedded)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value.getSnapshot()
}

it('checks ZIP paths, declared limits and referenced binary contents before installing a workspace snapshot', async () => {
  const doc = createBlankWorld()
  const glb = 'Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g'
  doc.assets.mesh = { id: 'mesh', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,' + glb }
  const bytes = exportProjectArchiveV2(doc)
  const stop = vi.fn()
  vi.stubGlobal('Worker', class {
    onmessage!: (event: { data: unknown }) => void
    terminate = stop
    postMessage({ bytes, limit }: { bytes: Uint8Array; limit: number }) {
      const files = unpackEntries(bytes, limit)
      this.onmessage({ data: structuredClone({ files }, { transfer: [...files.values()].map(file => file.buffer) }) })
    }
  })
  const entries = await unpackInWorker(bytes, bytes.length)
  expect(stop).toHaveBeenCalledOnce()
  const files = unzipSync(bytes)
  const parse = vi.spyOn(JSON, 'parse')
  try {
    expect(openArchive(entries!)).toEqual(doc)
    const text = strFromU8(files['world.json'])
    expect(parse.mock.calls.filter(([value]) => value === text)).toHaveLength(1)
  } finally { parse.mockRestore() }
  expect(() => unpackEntries(bytes, bytes.length - 1)).toThrow()
  expect(() => openArchive(zipSync({ ...files, '../bad': strToU8('bad') }))).toThrow()
  expect(() => openArchive(zipSync({ ...files, 'assets/0-mesh.glb': strToU8('bad') }))).toThrow()
  expect(() => openArchive(zipSync({ 'world.json': files['world.json'] }))).toThrow()
  const glbEntry = Object.keys(files).find(path => path.endsWith('.glb'))!
  const detached = readOpeningArchive(entries!)
  entries!.get(glbEntry)!.fill(0)
  entries!.clear()
  const opening = WorldStore.openSteps(detached.text, undefined, detached.embedded)
  let task = opening.next()
  while (!task.done) task = opening.next()
  expect(task.value.getSnapshot()).toEqual(doc)
  const unsafe = files[glbEntry].slice()
  unsafe.set(strToU8('{"asset":{"version":"2.0"},"x":[{"__proto__":1}]}'.padEnd(unsafe.length - 20)), 20)
  expect(() => openArchive(zipSync({ ...files, [glbEntry]: unsafe }))).toThrow('Unsafe JSON key')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('produces byte-identical opening entries with and without native raw deflate', async () => {
  const data = unzipSync(archive)['world.json']
  const bytes = zipSync({ 'world.json': data, 'assets/a.glb': data.slice(0, 6000),
    'assets/b.png': [data.slice(32, 240), { level: 0 }], 'assets/c.webp': data.slice(2200, 2400) })
  expect(bytes.length).toBeGreaterThan(64 * 1024)
  const reference = unpackEntries(bytes, bytes.length)
  for (const [name, file] of await unpackOpeningEntries(bytes, bytes.length)) {
    expect(Buffer.compare(file, reference.get(name)!)).toBe(0)
    reference.delete(name)
  }
  expect(reference.size).toBe(0)
  const unsupported = vi.fn(function () { throw new Error('No native raw deflate') })
  vi.stubGlobal('DecompressionStream', unsupported)
  const small = zipSync({ 'world.json': strToU8('{}') })
  expect(await unpackOpeningEntries(small, small.length)).toEqual(unpackEntries(small, small.length))
  expect(unsupported).not.toHaveBeenCalled()
  const fallback = await unpackOpeningEntries(bytes, bytes.length)
  expect(unsupported).toHaveBeenCalledOnce()
  expect(Buffer.compare(fallback.get('world.json')!, data)).toBe(0)
})

it('bounds native output as well as declared sizes and rejects invalid entry paths before opening', async () => {
  const bytes = archive.slice()
  await expect(unpackOpeningEntries(bytes, bytes.length - 1)).rejects.toThrow('Invalid project ZIP')
  const headers = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const central = headers.getUint32(bytes.length - 6, true)
  headers.setUint32(central + 24, 128 * 1024 * 1024 + 1, true)
  await expect(unpackOpeningEntries(bytes, bytes.length)).rejects.toThrow('128 MB')
  headers.setUint32(22, 16, true)
  headers.setUint32(central + 24, 16, true)
  await expect(unpackOpeningEntries(bytes, bytes.length)).rejects.toThrow('exceeds its declared size')
  const bad = zipSync({ ...unzipSync(archive), '../bad': strToU8('bad') })
  await expect(unpackOpeningEntries(bad, bad.length)).rejects.toThrow('Unsafe project archive path')
})

it('checks both headers, directory coverage, raw paths, checksums and lengths in both readers', async () => {
  async function reject(bytes: Uint8Array, cause?: RegExp) {
    expect(() => unpackEntries(bytes, bytes.length)).toThrow(cause)
    await expect(unpackOpeningEntries(bytes, bytes.length)).rejects.toThrow(cause)
  }
  const corrupted = (change: (view: DataView, central: number) => void) => {
    const bytes = archive.slice()
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    change(view, view.getUint32(bytes.length - 6, true))
    return bytes
  }
  await reject(corrupted((v, c) => {
    const wrong = v.getUint32(14, true) ^ 1
    v.setUint32(14, wrong, true)
    v.setUint32(c + 16, wrong, true)
  }), /CRC/)
  await reject(corrupted((v, c) => v.setUint32(c + 16, 99, true)))
  await reject(corrupted(v => v.setUint32(18, v.getUint32(18, true) - 1, true)))
  await reject(corrupted((v, c) => v.setUint32(c + 42, 8, true)))
  await reject(corrupted((v, c) => v.setUint16(c + 10, 99, true)), /compression/)
  await reject(corrupted((v, c) => { v.setUint16(6, 1, true); v.setUint16(c + 8, 1, true) }), /flags/)
  await reject(corrupted(v => v.setUint8(30, 0x2e)))
  await reject(corrupted((v, c) => { v.setUint8(30, 0xff); v.setUint8(c + 46, 0xff) }))
  await reject(corrupted((v, c) => {
    const size = v.getUint32(22, true) + 1
    v.setUint32(22, size, true)
    v.setUint32(c + 24, size, true)
  }), /Truncated/)
  await reject(archive.subarray(0, archive.length - 1))
  const stored = zipSync({ 'world.json': strToU8(' '.repeat(66000)) }, { level: 0 })
  stored[100] ^= 1
  await reject(stored, /CRC/)
  const invalid = zipSync({ 'world.json': Uint8Array.of(123, 34, 0xff, 34, 58, 49, 125) })
  expect(() => readOpeningArchive(invalid)).toThrow()
  expect(() => importProjectArchiveV2(invalid)).toThrow()
})

it('accepts streaming descriptors and subarrays and rejects a mismatched descriptor or ambiguous extra path', async () => {
  const data = unzipSync(archive)['world.json']
  const chunks: Uint8Array[] = []
  const zip = new Zip((error, bytes) => {
    if (error) throw error
    chunks.push(bytes)
  })
  const world = new ZipDeflate('world.json', { level: 3 })
  zip.add(world)
  world.push(data.subarray(0, 70000))
  world.push(data.subarray(70000), true)
  zip.end()
  const whole = Buffer.concat([Buffer.from([1, 2, 3]), ...chunks, Buffer.from([1, 2])])
  const bytes = whole.subarray(3, whole.length - 2)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const central = view.getUint32(bytes.length - 6, true)
  expect(view.getUint32(central - 16, true)).toBe(0x08074b50)
  const unsigned = Buffer.concat([bytes.subarray(0, central - 16), bytes.subarray(central - 12)])
  unsigned.writeUInt32LE(central - 4, unsigned.length - 6)
  for (const input of [bytes, unsigned]) {
    expect(Buffer.compare(unpackEntries(input, input.length).get('world.json')!, data)).toBe(0)
    expect(Buffer.compare((await unpackOpeningEntries(input, input.length)).get('world.json')!, data)).toBe(0)
  }
  bytes[central - 12] ^= 1
  expect(() => unpackEntries(bytes, bytes.length)).toThrow()
  await expect(unpackOpeningEntries(bytes, bytes.length)).rejects.toThrow()
  const ambiguous = zipSync({ 'world.json': [data, { extra: { 0x7075: strToU8('../world.json') } }] })
  expect(() => unpackEntries(ambiguous, ambiguous.length)).toThrow()
  await expect(unpackOpeningEntries(ambiguous, ambiguous.length)).rejects.toThrow()
})

it('reads small single-disk ZIP64 streams without relaxing any directory, media or descriptor limits', async () => {
  // Python zipfile.open('world.json', 'w', force_zip64=True) with b'{}' on
  // a seekable file and a pipe (ZIP64_LIMIT=0, full ZIP64 directory).
  const file = Buffer.from('UEsDBC0AAAAIAAAAIQBDv6aj//////////8KABQAd29ybGQuanNvbgEAEAACAAAAAAAAAAQAAAAAAAAAq64FAFBLAQItAC0A' +
    'AAAIAAAAIQBDv6ajBAAAAAIAAAAKAAAAAAAAAAAAAACAAQAAAAB3b3JsZC5qc29uUEsFBgAAAAABAAEAOAAAAEAAAAAAAA==', 'base64')
  const pipe = Buffer.from('UEsDBC0ACAAIAAAAIQAAAAAA//////////8KABQAd29ybGQuanNvbgEAEAAAAAAAAAAAAAAAAAAAAAAAq64FAFBLBwhD' +
    'v6ajBAAAAAAAAAACAAAAAAAAAFBLAQItAC0ACAAIAAAAIQBDv6aj//////////8KABQAAAAAAAAAAACAAQAAAAB3b3JsZC5qc29uAQAQAAIAAAAA' +
    'AAAABAAAAAAAAABQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAATAAAAAAAAABYAAAAAAAAAFBLBgcAAAAApAAAAAAAAAABAAAA' +
    'UEsFBgAAAAABAAEATAAAAFgAAAAAAA==', 'base64')
  for (const input of [file, pipe]) {
    expect(readOpeningArchive(input).text).toBe('{}')
    expect(readOpeningArchive(await unpackOpeningEntries(input, input.length)).text).toBe('{}')
  }
  // A high size word, wrong descriptor or mismatched directory cannot
  // truncate to a seemingly valid 32-bit entry.
  for (const offset of [48, 76, 84, 152, 188, 204, 224, 232, 256]) {
    const bad = Buffer.from(pipe)
    bad[offset] ^= 1
    expect(() => unpackEntries(bad, bad.length)).toThrow()
    await expect(unpackOpeningEntries(bad, bad.length)).rejects.toThrow()
  }
})

it('keeps overlapping reads independent when a second open claims the idle reader first', async () => {
  const started = vi.fn()
  const stopped = vi.fn()
  vi.stubGlobal('Worker', class {
    constructor() { started() }
    terminate = stopped
    onmessage!: (event: { data: ProjectReadResult }) => void
    postMessage(input: unknown) {
      this.onmessage({ data: { error: input === archive ? 'ZIP error' : 'Snapshot error' } })
    }
  })
  let resume!: () => void
  const pending = new Promise<void>(resolve => { resume = resolve })
  const first = withPreparedProjectReader(async () => {
    await pending
    return readProjectArchiveV2(archive)
  })
  expect(started).toHaveBeenCalledOnce()
  await expect(withPreparedProjectReader(() => readStoredProject(map))).rejects.toThrow('Snapshot error')
  expect(started).toHaveBeenCalledOnce()
  expect(stopped).toHaveBeenCalledOnce()
  resume()
  await expect(first).rejects.toThrow('ZIP error')
  expect(started).toHaveBeenCalledTimes(2)
  expect(stopped).toHaveBeenCalledTimes(2)
})

it('skips tiny files and releases unused readers on short reads, startup errors and stalls', async () => {
  vi.useFakeTimers()
  const stopped = vi.fn()
  let fail!: () => void
  vi.stubGlobal('Worker', class {
    constructor() { fail = () => this.onerror({ preventDefault() {} }) }
    onerror!: (event: { preventDefault(): void }) => void
    terminate = stopped
  })
  await withPreparedProjectReader(async () => {}, 22)
  expect(stopped).not.toHaveBeenCalled()
  await withPreparedProjectReader(async () => {})
  expect(stopped).toHaveBeenCalledOnce()
  await withPreparedProjectReader(async () => {
    fail()
    expect(stopped).toHaveBeenCalledTimes(2)
  })
  await withPreparedProjectReader(async () => {
    vi.advanceTimersByTime(30_000)
    expect(stopped).toHaveBeenCalledTimes(3)
  })
  expect(stopped).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it('propagates validation failures from JSON and private database rows without retrying them unchecked', async () => {
  const stop = vi.fn()
  vi.stubGlobal('Worker', class {
    onmessage!: (event: { data: ProjectReadResult }) => void
    terminate = stop
    postMessage() { this.onmessage({ data: { error: 'Invalid terrain' } }) }
  })
  await expect(readProjectJsonV2(JSON.stringify(map))).rejects.toThrow('Invalid terrain')
  await expect(readStoredProject(map)).rejects.toThrow('Invalid terrain')
  expect(stop).toHaveBeenCalledTimes(2)
})

it('keeps a reusable original ZIP and terminates the reader on success and validation failure', async () => {
  const expected = importProjectArchiveV2(archive)
  const stop = vi.fn()
  let reply: ProjectReadResult = { doc: expected }
  vi.stubGlobal('Worker', class {
    onmessage!: (event: { data: ProjectReadResult }) => void
    terminate = stop
    postMessage(bytes: Uint8Array) {
      expect(bytes).toBe(archive)
      this.onmessage({ data: reply })
    }
  })
  expect(await readProjectArchiveV2(archive)).toEqual(expected)
  reply = { error: 'Invalid project ZIP archive' }
  await expect(readProjectArchiveV2(archive)).rejects.toThrow('Invalid project ZIP archive')
  expect(stop).toHaveBeenCalledTimes(2)
})

it('falls back to the same checked reader if loading the worker fails', async () => {
  const stop = vi.fn()
  vi.stubGlobal('Worker', class {
    onmessageerror!: () => void
    terminate = stop
    postMessage() { this.onmessageerror() }
  })
  const small = createBlankWorld()
  expect(await readProjectArchiveV2(exportProjectArchiveV2(small))).toEqual(small)
  expect(stop).not.toHaveBeenCalled()
  expect(await readProjectArchiveV2(archive)).toEqual(importProjectArchiveV2(archive))
  await expect(readProjectArchiveV2(new Uint8Array(65536))).rejects.toThrow()
  expect(stop).toHaveBeenCalledTimes(2)
})
