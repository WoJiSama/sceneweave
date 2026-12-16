import { describe, expect, it } from 'vitest'
import { crc32, inspectImageBytes, sanitizePngBytes } from './image-inspect.js'

const pngSig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

function makeChunk(type: string, data: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const ihdr64 = (() => {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, 64)
  view.setUint32(4, 64)
  data[8] = 8
  data[9] = 6
  return makeChunk('IHDR', data)
})()

const idat = makeChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]))
const iend = makeChunk('IEND')
const textChunk = makeChunk('tEXt', new TextEncoder().encode('Software\0SkinEditor'))

describe('sanitizePngBytes & inspectImageBytes', () => {
  it('accepts a clean 64x64 PNG as-is', () => {
    const clean = concat(pngSig, ihdr64, idat, iend)
    const sanitized = sanitizePngBytes(clean)
    expect(sanitized).toEqual(clean)
    expect(inspectImageBytes(sanitized, false)).toEqual({ mimeType: 'image/png', width: 64, height: 64 })
  })

  it('strips trailing chunks after IEND (e.g. skin editor metadata appended past IEND)', () => {
    const png = concat(pngSig, ihdr64, idat, iend, textChunk)
    expect(() => inspectImageBytes(png, false)).toThrow(/IHDR\/IEND/)
    const sanitized = sanitizePngBytes(png)
    expect(inspectImageBytes(sanitized, false)).toEqual({ mimeType: 'image/png', width: 64, height: 64 })
  })

  it('strips trailing padding bytes after IEND', () => {
    const png = concat(pngSig, ihdr64, idat, iend, new Uint8Array([0x00, 0x0a, 0x00]))
    expect(() => inspectImageBytes(png, false)).toThrow(/PNG 块截断/)
    const sanitized = sanitizePngBytes(png)
    expect(inspectImageBytes(sanitized, false)).toEqual({ mimeType: 'image/png', width: 64, height: 64 })
  })

  it('appends canonical IEND when a valid PNG omits IEND at EOF', () => {
    const png = concat(pngSig, ihdr64, idat)
    expect(() => inspectImageBytes(png, false)).toThrow(/IHDR\/IEND/)
    const sanitized = sanitizePngBytes(png)
    expect(inspectImageBytes(sanitized, false)).toEqual({ mimeType: 'image/png', width: 64, height: 64 })
  })

  it('normalizes a non-empty IEND chunk to canonical 0-byte IEND', () => {
    const nonEmptyIend = makeChunk('IEND', new Uint8Array([0x00, 0x00]))
    const png = concat(pngSig, ihdr64, idat, nonEmptyIend)
    expect(() => inspectImageBytes(png, false)).toThrow(/IHDR\/IEND/)
    const sanitized = sanitizePngBytes(png)
    expect(inspectImageBytes(sanitized, false)).toEqual({ mimeType: 'image/png', width: 64, height: 64 })
  })

  it('drops misplaced ancillary chunks before IHDR', () => {
    const png = concat(pngSig, textChunk, ihdr64, idat, iend)
    expect(() => inspectImageBytes(png, false)).toThrow(/IHDR\/IEND/)
    const sanitized = sanitizePngBytes(png)
    expect(inspectImageBytes(sanitized, false)).toEqual({ mimeType: 'image/png', width: 64, height: 64 })
  })

  it('still rejects corrupted CRCs, APNGs, misplaced critical chunks, and PNGs without IDAT', () => {
    const badCrc = concat(pngSig, ihdr64, idat, iend)
    badCrc[badCrc.length - 1] ^= 1
    expect(() => inspectImageBytes(sanitizePngBytes(badCrc), false)).toThrow(/CRC/)

    const apng = concat(pngSig, ihdr64, makeChunk('acTL', new Uint8Array(8)), idat, iend)
    expect(() => inspectImageBytes(sanitizePngBytes(apng), false)).toThrow(/APNG/)

    const cgbi = concat(pngSig, makeChunk('CgBI', new Uint8Array(4)), ihdr64, idat, iend)
    expect(() => inspectImageBytes(sanitizePngBytes(cgbi), false)).toThrow(/IHDR\/IEND/)

    const noIdat = concat(pngSig, ihdr64)
    expect(() => inspectImageBytes(sanitizePngBytes(noIdat), false)).toThrow(/IHDR\/IEND/)
  })
})
