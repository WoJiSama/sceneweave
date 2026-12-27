import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, filterWorldForAudience, resolvePlanViewSlice } from '@sceneweave/core'
import { worldMmToScreen } from '@sceneweave/render-canvas2d'
import { orthoRasterFrame, renderOrthoRaster } from './ortho-export.js'
import { prepareUvtt } from './UvttProof.js'

const mocked = vi.hoisted(() => {
  const root = { traverse: vi.fn() }
  const pack = { disposeTextures: vi.fn() }
  return {
    root, pack,
    engine: {
      setPaused: vi.fn(), setProjectionMode: vi.fn(), setPlanViewSlice: vi.fn(), setRoofMode: vi.fn(),
      loadView: vi.fn(), syncOrthoViewport: vi.fn(), capturePng: vi.fn(() => 'data:image/png;base64,mock'),
      getViewportRoot: vi.fn(() => root), getPlanCaptureRoots: vi.fn(() => [root]),
      awaitReadyForCapture: vi.fn(async () => {}), dispose: vi.fn(),
    },
    vector: vi.fn(),
  }
})

vi.mock('@sceneweave/render-three', () => ({
  SceneweaveThreeEngine: vi.fn(function () { return mocked.engine }),
  preloadBuiltinHeroModels: vi.fn(async () => {}),
  waitForArchitectureDetails: vi.fn(async () => {}),
}))

vi.mock('@sceneweave/render-canvas2d', async actual => ({
  ...await actual<typeof import('@sceneweave/render-canvas2d')>(),
  renderWorldView2DToCanvas: mocked.vector,
}))

vi.mock('./pack-registry.js', () => ({
  loadThreeThemePack: vi.fn(async () => mocked.pack),
  loadThemePacks: vi.fn(async () => ({ packs: new Map(), missing: [] })),
}))

describe('orthographic raster export', () => {
  it('matches the image origin and integer grid scale for a fractional raster edge', () => {
    const bounds = { x: -1805, y: 927, width: 9221, height: 6770 }
    const frame = orthoRasterFrame(bounds, { pixelPerMeter: 84 })
    expect(frame.viewport.widthPx).toBe(775)
    expect(frame.viewport.heightPx).toBe(569)
    const origin = worldMmToScreen(bounds, frame.viewport)
    const next = worldMmToScreen({ x: bounds.x + 1500, y: bounds.y + 1500 }, frame.viewport)
    expect(origin.x).toBeCloseTo(0, 8)
    expect(origin.y).toBeCloseTo(0, 8)
    expect(next.x).toBeCloseTo(126, 8)
    expect(next.y).toBeCloseTo(126, 8)
    expect(frame.width).toBeCloseTo(774.564, 8)
    expect(frame.height).toBeCloseTo(568.68, 8)
  })

  it('passes the UVTT frame and filtered view to the chosen raster renderer and reuses its PNG', async () => {
    const doc = createBlankWorld()
    const view = filterWorldForAudience(doc, 'player')
    const render = vi.fn(async () => ({
      width: 512, height: 512, toDataURL: () => 'data:image/png;base64,cG5n',
    }) as HTMLCanvasElement)
    const proof = prepareUvtt(view, 1024, false, false, render, false)!
    expect(proof).toBeTruthy()
    const [result, reused] = await Promise.all([proof.read(), proof.read()])
    const options = { boundsMm: view.boundsMm, showBuildingRoofs: false, showGrid: false,
      pixelPerMeter: proof.pixelsPerGrid * 1000 / (view.grid?.sizeMm ?? 1000) }
    expect(render).toHaveBeenCalledWith(view, expect.objectContaining(options), expect.any(AbortSignal))
    expect(render).toHaveBeenCalledWith(view, expect.not.objectContaining({ planSlice: expect.anything() }), expect.any(AbortSignal))
    expect(render).toHaveBeenCalledOnce()
    expect(result).toBe(reused)
    expect(result.data.image).toBe('cG5n')
    expect(result.data.resolution.pixels_per_grid).toBe(proof.pixelsPerGrid)
  })

  it('uses the published slice for both the orthographic frame and the annotation overlay', async () => {
    const doc = createBlankWorld()
    doc.floors.push({ ...doc.floors[0], id: 'upper', index: 1, elevationMm: 3000 })
    const scene = filterSceneForAudience(doc, 'player')
    const view = scene.floors[0]
    const slice = resolvePlanViewSlice(scene, view.floor.id, { elevationMm: 5000, aboveCue: 'none', belowMode: 'depth-fade' })
    const ctx = { save: vi.fn(), restore: vi.fn(), resetTransform: vi.fn(), beginPath: vi.fn(),
      rect: vi.fn(), clip: vi.fn(), drawImage: vi.fn() }
    const canvas = { width: 200, height: 150, getContext: () => ctx }
    mocked.vector.mockResolvedValue(canvas)
    vi.stubGlobal('document', { createElement: vi.fn() })
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    vi.stubGlobal('Image', class {
      naturalWidth = 200
      naturalHeight = 150
      async decode() {}
    })
    try {
      const settings = { longEdgePx: 200, transparentBackground: true, planSlice: slice, roofMode: 'floor' as const }
      expect(await renderOrthoRaster(view, settings)).toBe(canvas)
      expect(mocked.engine.setPlanViewSlice).toHaveBeenCalledWith(slice)
      expect(mocked.engine.setPlanViewSlice.mock.invocationCallOrder[0]).toBeLessThan(mocked.engine.loadView.mock.invocationCallOrder[0])
      expect(mocked.engine.setRoofMode).toHaveBeenCalledWith('floor')
      expect(mocked.engine.loadView).toHaveBeenCalledWith(view, mocked.pack, expect.objectContaining({
        spatial: { scene, composition: 'world' },
      }))
      expect(mocked.engine.capturePng).toHaveBeenCalledWith({ widthPx: 200, heightPx: 150 }, { transparentBackground: true })
      expect(mocked.vector).toHaveBeenCalledWith(view, { ...settings, backdropMode: 'transparent-overlay' })
      expect(ctx.drawImage).toHaveBeenCalledOnce()
      expect(mocked.engine.dispose).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
