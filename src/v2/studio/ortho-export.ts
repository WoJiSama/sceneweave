import type { Material, Object3D } from 'three'
import { collectViewPackIds, isSolidPlanLayer, type AudienceSceneV2, type BoundsMm, type RoofMode, type WorldViewV2 } from '@sceneweave/core'
import { renderWorldView2DToCanvas, type Raster2DOptions, type Viewport2D } from '@sceneweave/render-canvas2d'
import { loadThemePacks, loadThreeThemePack } from './pack-registry.js'
import type { StudioExtensionHost } from './extension-host.js'

export interface RasterExportOptions extends Raster2DOptions {
  roofMode?: RoofMode
}

export type RasterRenderer = (view: WorldViewV2, options: RasterExportOptions, signal?: AbortSignal) => Promise<HTMLCanvasElement>

export function orthoRasterFrame(bounds: BoundsMm, options: Pick<Raster2DOptions, 'longEdgePx' | 'pixelPerMeter'>) {
  const zoomPxPerM = options.pixelPerMeter ?? (options.longEdgePx ?? 2048) * 1000 / Math.max(bounds.width, bounds.height)
  const width = bounds.width * zoomPxPerM / 1000
  const height = bounds.height * zoomPxPerM / 1000
  if (![bounds.x, bounds.y, width, height, zoomPxPerM].every(Number.isFinite) || width <= 0 || height <= 0 || zoomPxPerM <= 0) {
    throw new RangeError('正交导出需要有效的地图范围与分辨率。')
  }
  // Keep the left and top edges at the requested world origin. Include the
  // fractional last pixel so Canvas2D can apply its usual rounding transform.
  const captureAxis = (px: number) => Math.max(1, Math.ceil(px - 1e-9))
  const widthPx = captureAxis(width), heightPx = captureAxis(height)
  const viewport: Viewport2D = {
    centerMm: { x: bounds.x + widthPx * 500 / zoomPxPerM, y: bounds.y + heightPx * 500 / zoomPxPerM },
    zoomPxPerM, widthPx, heightPx,
  }
  return { viewport, width, height }
}

function clipToMap(ctx: CanvasRenderingContext2D, map: BoundsMm, frame: BoundsMm, scaleX: number, scaleY: number) {
  ctx.beginPath()
  ctx.rect((map.x - frame.x) * scaleX, (map.y - frame.y) * scaleY, map.width * scaleX, map.height * scaleY)
  ctx.clip()
}

export async function waitForCaptureStage(task: Promise<void>, signal?: AbortSignal) {
  let timeout: number | undefined
  let cancel: (() => void) | undefined
  try {
    await Promise.race([task, new Promise<never>((_, reject) => {
      cancel = () => reject(signal?.reason)
      if (signal?.aborted) cancel()
      else signal?.addEventListener('abort', cancel, { once: true })
      timeout = window.setTimeout(() => reject(new Error('等待正交导出素材加载超时。')), 15_000)
    })])
  } finally {
    window.clearTimeout(timeout)
    if (cancel) signal?.removeEventListener('abort', cancel)
  }
}

type Drawable = Object3D & { material?: Material | Material[] }

export async function waitForCaptureModels(roots: readonly Object3D[], signal?: AbortSignal) {
  const deadline = performance.now() + 8000
  for (;;) {
    signal?.throwIfAborted()
    let pending = false
    for (const root of roots) root.traverse((node: Drawable) => {
      if (pending) return
      if (node.name === 'glb-loading-placeholder') pending = true
      const materials = Array.isArray(node.material) ? node.material : node.material ? [node.material] : []
      pending ||= materials.some(material => Object.values(material).some(value => value?.isTexture && !value.source.data))
    })
    if (!pending) return
    if (performance.now() >= deadline) throw new Error('等待正交导出素材加载超时。')
    await new Promise<void>(resolve => window.setTimeout(resolve, 50))
  }
}

// Keep only one offscreen WebGL engine alive across PNG and UVTT captures.
let captureTail: Promise<void> = Promise.resolve()

export function serialize3DCapture<T>(capture: () => Promise<T>): Promise<T> {
  const result = captureTail.then(capture)
  captureTail = result.then(() => {}, () => {})
  return result
}

export function renderOrthoRaster(view: WorldViewV2, options: RasterExportOptions, scene?: AudienceSceneV2,
  extensionHost?: StudioExtensionHost, signal?: AbortSignal, world = false): Promise<HTMLCanvasElement> {
  return serialize3DCapture(() => renderNextOrthoRaster(view, options, scene, extensionHost, signal, world))
}

async function renderNextOrthoRaster(view: WorldViewV2, options: RasterExportOptions, scene?: AudienceSceneV2,
  extensionHost?: StudioExtensionHost, signal?: AbortSignal, world = false): Promise<HTMLCanvasElement> {
  const { planSlice } = options
  const captureScene = planSlice?.scene ?? scene
  if (captureScene && (captureScene.sourceId !== view.sourceId || captureScene.audience !== view.audience
    || captureScene.floors.some(floor => floor.audience !== view.audience))) {
    throw new Error('导出场景的受众与导出设置不一致。')
  }
  if (planSlice && (planSlice.activeFloorId !== view.floor.id
    || planSlice.layers.some(layer => !planSlice.scene.floors.includes(layer.view)))) {
    throw new Error('俯视切片与导出楼层不一致。')
  }
  signal?.throwIfAborted()
  if (planSlice && !planSlice.displayFloorId) return renderWorldView2DToCanvas(view, options)

  const bounds = options.boundsMm ?? view.boundsMm
  const layer = captureScene?.floors.find(f => f.floor.id === view.floor.id) ?? view
  const layers = planSlice ? planSlice.layers.filter(isSolidPlanLayer).map(entry => entry.view)
    : world && captureScene ? captureScene.floors : [layer]
  const frame = orthoRasterFrame(bounds, options)
  const { SceneweaveThreeEngine, preloadBuiltinHeroModels, waitForArchitectureDetails } = await import('@sceneweave/render-three')
  signal?.throwIfAborted()
  const pack = await loadThreeThemePack(view.packId)
  let dataUrl: string
  try {
    const { packs, missing } = await loadThemePacks(collectViewPackIds(layers).filter(id => id !== view.packId))
    try {
      if (missing.length) throw new Error(`无法加载场景主题 ${missing.join('、')}。`)
      signal?.throwIfAborted()
      await waitForCaptureStage(Promise.all(layers.map(f => preloadBuiltinHeroModels(f, pack, packs))).then(() => {}), signal)
      signal?.throwIfAborted()
      const { viewport } = frame
      const engine = new SceneweaveThreeEngine(document.createElement('div'), { capture: true, quality: 'high', automaticQuality: false })
      try {
        engine.setPaused(true)
        engine.setProjectionMode('ortho-topdown')
        engine.setPlanViewSlice(planSlice)
        engine.setRoofMode(options.roofMode ?? (options.showBuildingRoofs === false ? 'cutaway' : 'exterior'))
        engine.loadView(layer, pack, { packs, spatial: captureScene && {
          scene: captureScene, composition: planSlice || world ? 'world' : 'single',
        } })
        engine.syncOrthoViewport(viewport)
        await waitForCaptureStage(engine.awaitReadyForCapture(), signal)
        signal?.throwIfAborted()
        const root = engine.getViewportRoot()
        if (!root) throw new Error('当前楼层没有可导出的正交场景。')
        const roots = planSlice ? engine.getPlanCaptureRoots() : [root]
        await waitForCaptureStage(Promise.all(roots.map(waitForArchitectureDetails)).then(() => {}), signal)
        signal?.throwIfAborted()
        if (extensionHost && layers.includes(layer)) await waitForCaptureStage(extensionHost.attachStaticThree(engine, view), signal)
        await waitForCaptureModels(roots, signal)
        await waitForCaptureStage(engine.awaitReadyForCapture(), signal)
        signal?.throwIfAborted()
        dataUrl = engine.capturePng({ widthPx: viewport.widthPx, heightPx: viewport.heightPx },
          planSlice && options.transparentBackground ? { transparentBackground: true } : undefined)
      } finally {
        engine.dispose()
      }
    } finally {
      for (const theme of packs.values()) theme.disposeTextures()
    }
  } finally {
    pack.disposeTextures()
  }

  const image = new Image()
  image.src = dataUrl
  await image.decode()
  signal?.throwIfAborted()
  const canvas = await renderWorldView2DToCanvas(view, { ...options, backdropMode: 'transparent-overlay' })
  signal?.throwIfAborted()
  const ctx = canvas.getContext('2d')!
  ctx.save()
  ctx.resetTransform()
  // The overlay clips lower-level marks and masks against upper footprints.
  ctx.globalCompositeOperation = 'destination-over'
  clipToMap(ctx, view.boundsMm, bounds, canvas.width / bounds.width, canvas.height / bounds.height)
  ctx.drawImage(image, 0, 0, frame.width * image.naturalWidth / frame.viewport.widthPx,
    frame.height * image.naturalHeight / frame.viewport.heightPx, 0, 0, canvas.width, canvas.height)
  ctx.restore()
  if (!options.transparentBackground) {
    ctx.save()
    ctx.resetTransform()
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#182433'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.restore()
  }
  return canvas
}
