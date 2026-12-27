import { collectViewPackIds, type AudienceSceneV2, type FloorCompositionV2, type MapLabelMode, type WorldViewV2 } from '@sceneweave/core'
import type { SceneweaveThreeEngine, StackedFloorView3D, SurfaceTextureMode } from '@sceneweave/render-three'
import type { StudioExtensionHost } from './extension-host.js'
import { serialize3DCapture, waitForCaptureModels, waitForCaptureStage } from './ortho-export.js'
import { DEFAULT_CREATION_THEME, isKnownStudioPackId, loadThemePacks, loadThreeThemePack } from './pack-registry.js'

type CapturePose = Parameters<SceneweaveThreeEngine['setCapturePose']>[0]

export interface PerspectiveExportOptions {
  view: WorldViewV2
  pose: CapturePose
  scene?: AudienceSceneV2
  composition?: FloorCompositionV2
  publicScene?: AudienceSceneV2 & { readonly audience: 'player' }
  stackedViews?: readonly StackedFloorView3D[]
  extensionHost?: StudioExtensionHost
  labelMode?: MapLabelMode
  packId?: string
  surfaceTextureMode?: SurfaceTextureMode
  size?: { widthPx: number; heightPx: number }
  signal?: AbortSignal
}

/** Freeze the pose before waiting for assets. Labels are projected from the
 * same filtered scene as the photo, including when the editor hides them. */
export function capturePerspectivePng(options: PerspectiveExportOptions): Promise<string> {
  const { pose } = options
  const fixedPose: CapturePose = {
    ...pose, position: [...pose.position], target: [...pose.target], quaternion: [...pose.quaternion],
  }
  return serialize3DCapture(() => capture({ ...options, pose: fixedPose }))
}

async function composite(dataUrl: string, filter: string, labels: HTMLCanvasElement | null | undefined, signal?: AbortSignal) {
  if ((!filter || filter === 'none') && !labels) return dataUrl
  const image = new Image()
  image.src = dataUrl
  await image.decode()
  signal?.throwIfAborted()
  const output = document.createElement('canvas')
  output.width = image.naturalWidth
  output.height = image.naturalHeight
  const context = output.getContext('2d')
  if (!context) return dataUrl
  context.filter = filter || 'none'
  context.drawImage(image, 0, 0)
  context.filter = 'none'
  if (labels) context.drawImage(labels, 0, 0, output.width, output.height)
  return output.toDataURL('image/png')
}

async function capture({ view, pose, scene, composition = scene ? 'world' : 'single', publicScene, stackedViews = [],
  extensionHost, labelMode, packId = isKnownStudioPackId(view.packId) ? view.packId : DEFAULT_CREATION_THEME, size = { widthPx: pose.widthPx, heightPx: pose.heightPx },
  surfaceTextureMode, signal,
}: PerspectiveExportOptions) {
  signal?.throwIfAborted()
  const hasScope = (floor: WorldViewV2) => floor.sourceId === view.sourceId && floor.audience === view.audience
  if (scene && (scene.sourceId !== view.sourceId || scene.audience !== view.audience || scene.floors.some(floor => !hasScope(floor)))
    || stackedViews.some(layer => !hasScope(layer.view))
    || publicScene && (publicScene.sourceId !== view.sourceId || publicScene.audience !== 'player' ||
      publicScene.floors.some(floor => floor.sourceId !== view.sourceId || floor.audience !== 'player'))) {
    throw new Error('截图场景的受众与导出设置不一致。')
  }
  const views = [view, ...(composition === 'world' && scene ? scene.floors.filter(floor => floor.floor.id !== view.floor.id)
    : stackedViews.map(layer => layer.view))]
  const { SceneweaveThreeEngine, preloadBuiltinHeroModels, waitForArchitectureDetails } = await import('@sceneweave/render-three')
  signal?.throwIfAborted()
  const pack = await loadThreeThemePack(packId)
  try {
    const needed = collectViewPackIds(views).filter(id => id !== packId && (id !== view.packId || isKnownStudioPackId(id)))
    const { packs, missing } = await loadThemePacks(needed)
    try {
      signal?.throwIfAborted()
      if (missing.length) throw new Error(`无法加载场景主题 ${missing.join('、')}。`)
      await waitForCaptureStage(Promise.all(views.map(floor => preloadBuiltinHeroModels(floor, pack, packs))).then(() => {}), signal)
      signal?.throwIfAborted()
      const engine = new SceneweaveThreeEngine(document.createElement('div'), {
        capture: true, quality: 'high', automaticQuality: false, ...(surfaceTextureMode && { surfaceTextureMode }),
      })
      try {
        engine.setPaused(true)
        engine.loadView(view, pack, { packs, publicScene, spatial: scene && { scene, composition } })
        if (composition === 'xray') engine.setMultiFloorContext(stackedViews)
        engine.setArtStyle2D(view.environment.artStyle2D)
        engine.setCapturePose(pose)
        await waitForCaptureStage(engine.awaitReadyForCapture(), signal)
        signal?.throwIfAborted()
        const root = engine.getViewportRoot()
        if (!root) throw new Error('当前楼层没有可导出的 3D 场景。')
        const captureRoot = root.parent ?? root
        await waitForCaptureStage(waitForArchitectureDetails(captureRoot), signal)
        signal?.throwIfAborted()
        if (extensionHost) await waitForCaptureStage(extensionHost.attachStaticThree(engine, view), signal)
        await waitForCaptureModels([captureRoot], signal)
        await waitForCaptureStage(engine.awaitReadyForCapture(), signal)
        signal?.throwIfAborted()
        const labels = labelMode && labelMode !== 'none' ? document.createElement('canvas') : undefined
        if (labels && labelMode) engine.setMapLabelCanvas(labels, labelMode)
        const dataUrl = engine.capturePng(size)
        return await composite(dataUrl, engine.getViewportCanvas().style.filter, labels, signal)
      } finally {
        engine.dispose()
      }
    } finally {
      for (const theme of packs.values()) theme.disposeTextures()
    }
  } finally {
    pack.disposeTextures()
  }
}
