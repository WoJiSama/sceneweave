import { afterEach, expect, it, vi } from 'vitest'
import { createBlankWorld } from '@sceneweave/core'
import { exportProjectArchiveV2, importProjectArchiveV2 } from './project-archive.js'
import { readProjectArchiveV2, readProjectJsonV2, readStoredProject, type ProjectReadResult } from './project-reader.js'

const map = createBlankWorld({ name: 'Highlands', widthMm: 128000, heightMm: 128000 })
map.floors[0].heightfield = {
  originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 257, rows: 257,
  rleMm: Array.from({ length: 257 ** 2 }, (_, i) => [1, (i * 7133) % 90001 - 45000]).flat(),
}
const archive = exportProjectArchiveV2(map)
afterEach(() => vi.unstubAllGlobals())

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
