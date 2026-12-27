import { freezeGroundPolygons } from '@sceneweave/core'
import { bindGeologyToView, cloudDensity, compileGeology, excavationWallSegments, planDisplaySection } from '@sceneweave/terrain'
import { openingSamples } from './natural-tiles.js'
import type { PlanGroundInput, PlanGroundResult, PlanSectionResult } from './plan-ground.js'
import { readPlanTask, type PlanPacket } from './plan-transfer.js'

// Never reapply support offsets in a worker. An early section is accepted
// only when the final floor still uses exactly the same geology.
let sectionScene: PlanGroundInput['scene']
self.onmessage = (event: MessageEvent<PlanPacket>) => {
  const data = readPlanTask(event.data)
  if ('step' in data) {
    for (const tiles of openingSamples(data)) {
      const transfer = [...tiles.values()].flatMap(({ samples }) =>
        [samples.colors.buffer, samples.coverage.buffer, samples.protection.buffer, samples.blocked.buffer])
      self.postMessage(tiles, { transfer })
    }
    self.postMessage(null)
    return
  }
  if ('kind' in data) {
    if (data.scene) {
      sectionScene = data.scene
      for (const floor of sectionScene.floors) freezeGroundPolygons(floor)
      const geology = compileGeology(sectionScene)
      for (const floor of sectionScene.floors) bindGeologyToView(floor, geology)
    }
    if (!sectionScene) throw new Error('Missing plan section scene')
    const sections = data.sections.map(section => {
      const host = sectionScene?.floors.find(floor => floor.floor.id === section.terrainFloorId)
      return host ? planDisplaySection(host, section) : { polygons: [], segments: [] }
    })
    self.postMessage({ version: data.version, sections } satisfies PlanSectionResult)
    return
  }
  const { scene, floorId } = data
  const view = scene?.floors.find(v => v.floor.id === floorId)
  if (scene && !view) throw new Error('Missing plan floor')
  if (scene) for (const floor of scene.floors) freezeGroundPolygons(floor)
  const level = view?.environment.globalWaterLevelMm
  const geology = scene && compileGeology(scene)
  const ocean = !view || !geology || level === undefined ? [] : geology.solidSlice(view.floor.surfaceHostFloorId ?? floorId, level, 'surface')
  const walls = view ? excavationWallSegments(view) : []
  const clouds = data.clouds ? cloudDensity() : undefined
  const result: PlanGroundResult = { ocean, walls, clouds }
  self.postMessage(result, { transfer: clouds ? [clouds.buffer] : [] })
}
