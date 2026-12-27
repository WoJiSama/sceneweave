import {
  collectMapLabels, isSolidPlanLayer, pointInResolvedMask, resolvePlanViewSlice, type AudienceSceneV2, type BoundsMm,
  type Id, type MapLabelEntry, type PlanViewSliceConfig, type ResolvedPlanViewSlice, type WorldViewV2,
} from '@sceneweave/core'
import { planLayerFootprints, type PlanFootprint } from '@sceneweave/terrain'

/** Resolve only from the export projection for the chosen audience. A space
 * id from the editor cannot override the published scene's filtered spaces. */
export function resolvePlanImageSlice(view: WorldViewV2, scene: AudienceSceneV2, config: PlanViewSliceConfig,
  spaceId: Id | null | undefined, onlyCurrentFloor: boolean | undefined) {
  if (view.audience !== scene.audience || view.sourceId !== scene.sourceId) {
    throw new Error('导出场景的受众与导出设置不一致。')
  }
  const publishedSpace = typeof spaceId !== 'string' || scene.excavations.some(c => c.id === spaceId && c.floorId === view.floor.id)
    ? spaceId : undefined
  const requested: PlanViewSliceConfig = onlyCurrentFloor
    ? { elevationMm: 'auto', belowMode: 'none', aboveCue: 'none' } : config
  return resolvePlanViewSlice(scene, view.floor.id, requested, { spaceId: publishedSpace, editorAids: false })
}

export function planImageLabels(view: WorldViewV2, bounds: BoundsMm, slice?: ResolvedPlanViewSlice) {
  if (!slice) return collectMapLabels(view, bounds)
  const labels: MapLabelEntry[] = []
  const covered: (readonly PlanFootprint[])[] = []
  for (const layer of slice.layers.filter(isSolidPlanLayer).reverse()) {
    for (const label of collectMapLabels(layer.view, bounds)) {
      if (!covered.some(upper => upper.some(([outerMm, ...holesMm]) =>
        pointInResolvedMask({ id: '', floorId: layer.floorId, outerMm, holesMm }, label.positionMm)))) labels.push(label)
    }
    covered.push(planLayerFootprints(layer.view))
  }
  return labels
}
