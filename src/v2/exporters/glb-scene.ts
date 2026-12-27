import type { AudienceSceneV2, WorldViewV2 } from '@sceneweave/core'
import type { ThemePackLoadOptions } from '@sceneweave/render-three'

/** Build GLB and WorldKit's model from the filtered export projection.
 * A single floor still needs spatial context to bake its ocean and glass. */
export function prepareStaticGlbExport(view: WorldViewV2, scene?: AudienceSceneV2, wholeWorld = false) {
  if (scene && (scene.sourceId !== view.sourceId || scene.audience !== view.audience
    || scene.floors.some(floor => floor.sourceId !== view.sourceId || floor.audience !== view.audience))) {
    throw new Error('导出场景的受众与导出设置不一致。')
  }
  const includesFloor = scene?.floors.some(floor => floor.floor.id === view.floor.id)
  if (wholeWorld && !includesFloor) throw new Error('整景导出缺少对应受众视图。')
  const exportScene: AudienceSceneV2 = includesFloor && scene ? scene : {
    sourceId: view.sourceId,
    audience: view.audience,
    environment: view.environment,
    floors: [view],
    escarpments: view.escarpments,
    excavations: view.excavations ?? [],
    enclosures: view.enclosures ?? [],
    privacyVolumes: view.privacyVolumes ?? [],
    cameraViewpoints: [],
  }
  const spatial: NonNullable<ThemePackLoadOptions['spatial']> = {
    scene: exportScene,
    composition: wholeWorld ? 'world' : 'single',
    staticExport: true,
  }
  return {
    engineOptions: { quality: 'high', automaticQuality: false, staticExport: true } as const,
    spatial,
    views: wholeWorld ? exportScene.floors : [view],
    playerMasks: view.audience === 'player' ? (wholeWorld ? exportScene.privacyVolumes : view.privacyVolumes) : undefined,
  }
}
