import { assetDataId, readBinary } from './archive-io.js'

// One snapshot per worker. Never send the decoded media back to the UI.
self.onmessage = async ({ data }: MessageEvent<Parameters<typeof readBinary>[0][]>) => {
  try {
    const ids: string[] = []
    for (const asset of data) {
      readBinary(asset)
      ids.push(await assetDataId(asset.dataUrl))
    }
    self.postMessage({ ids })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
