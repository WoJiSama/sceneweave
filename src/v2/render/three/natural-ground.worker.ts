import type { WorldViewV2 } from '@sceneweave/core'
import { cloudDensity, createNaturalField, restoreGroundRuns, type GroundRuns, type TerrainBoundsM } from '@sceneweave/terrain'
import { finishBuild } from './build-steps.js'
import { sampleDetails, samplePixels, type DetailSamples } from './natural-samples.js'
import { sampleBotanicalLevels } from './edge-botanical-atlas.js'
import { sampleWaveNoise } from './fluid-material.js'
import { sampleSurfaceGrain } from './surface-detail-textures.js'

type Request = { view: WorldViewV2; runs?: GroundRuns; bounds: TerrainBoundsM; detail: boolean; extra?: { waves: boolean; leaves: boolean; grain: boolean; clouds: boolean } }
self.onmessage = ({ data }: MessageEvent<Request>) => {
  restoreGroundRuns(data)
  const { view, bounds } = data
  const pixels = finishBuild(samplePixels(createNaturalField(view), bounds, view.floor.nature!.seed))
  const detail = data.detail ? sampleDetails() : undefined
  const transfer = [pixels.colors.buffer, pixels.biomes.buffer, pixels.controls.buffer]
  if (detail) transfer.push(detail.buffer)
  self.postMessage({ ...pixels, detail }, { transfer })
  // Only after the final floor. These optional tables never delay a ground
  // reply. Each factory still works synchronously if it wins the race.
  if (data.extra) {
    const grain = data.extra.grain ? sampleSurfaceGrain() : undefined
    const waves = data.extra.waves ? sampleWaveNoise() : undefined
    const clouds = data.extra.clouds ? cloudDensity() : undefined
    const leaves = data.extra.leaves ? sampleBotanicalLevels() : undefined
    const samples: DetailSamples = { grain, waves, clouds, leaves }
    const buffers = [grain, clouds, waves].flatMap(data => data ? [data.buffer] : [])
    if (leaves) buffers.push(...leaves.map(level => level.data.buffer))
    self.postMessage({ samples }, { transfer: buffers })
  }
}
