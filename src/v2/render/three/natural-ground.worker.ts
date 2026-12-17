import type { WorldViewV2 } from '@sceneweave/core'
import { createNaturalField, type TerrainBoundsM } from '@sceneweave/terrain'
import { finishBuild } from './build-steps.js'
import { sampleDetails, samplePixels } from './natural-samples.js'

self.onmessage = ({ data }: MessageEvent<{ view: WorldViewV2; bounds: TerrainBoundsM; detail: boolean }>) => {
  const { view, bounds } = data
  const pixels = finishBuild(samplePixels(createNaturalField(view), bounds, view.floor.nature!.seed))
  const detail = data.detail ? sampleDetails() : undefined
  const transfer = [pixels.colors.buffer, pixels.biomes.buffer, pixels.controls.buffer]
  if (detail) transfer.push(detail.buffer)
  self.postMessage({ ...pixels, detail }, { transfer })
}
