import { cloudDensity, compileGeology, excavationWallSegments } from '@sceneweave/terrain'
import type { PlanGroundInput, PlanGroundResult } from './plan-ground.js'

// The input already contains the projected foundations. Reapplying support
// offsets here would change the coastline and the section through a cave.
self.onmessage = ({ data }: MessageEvent<PlanGroundInput>) => {
  const { scene, floorId } = data
  const view = scene.floors.find(v => v.floor.id === floorId)!
  const geology = compileGeology(scene)
  const level = view.environment.globalWaterLevelMm
  const ocean = level === undefined ? [] : geology.solidSlice(view.floor.surfaceHostFloorId ?? floorId, level, 'surface')
  const walls = excavationWallSegments(view)
  const clouds = data.clouds ? cloudDensity() : undefined
  const result: PlanGroundResult = { ocean, walls, clouds }
  self.postMessage(result, { transfer: clouds ? [clouds.buffer] : [] })
}
