import { unpackOpeningEntries } from './archive-entries.js'

self.onmessage = async ({ data }: MessageEvent<{ bytes: Uint8Array; limit: number }>) => {
  try {
    const files = await unpackOpeningEntries(data.bytes, data.limit)
    self.postMessage({ files }, { transfer: [...files.values()].map(file => file.buffer) })
  }
  catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }) }
}
