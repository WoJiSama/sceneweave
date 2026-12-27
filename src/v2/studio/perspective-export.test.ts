import { afterEach, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, filterWorldForAudience } from '@sceneweave/core'
import { capturePerspectivePng, type PerspectiveExportOptions } from './perspective-export.js'

const setup = vi.hoisted(() => ({
  dispose: vi.fn(),
  disposeTextures: vi.fn(),
  pose: vi.fn(),
  load: vi.fn(),
  png: vi.fn(() => 'data:image/png;base64,cG5n'),
  construct: vi.fn(),
}))

vi.mock('@sceneweave/render-three', () => ({
  SceneweaveThreeEngine: class {
    constructor(...args: unknown[]) { setup.construct(...args) }
    setPaused() {}
    setArtStyle2D() {}
    loadView = setup.load
    setCapturePose = setup.pose
    dispose = setup.dispose
    capturePng = setup.png
    awaitReadyForCapture = async () => {}
    getViewportRoot = () => ({ traverse() {}, parent: null })
    getViewportCanvas = () => ({ style: { filter: '' } })
  },
  preloadBuiltinHeroModels: async () => {},
  waitForArchitectureDetails: async () => {},
}))

vi.mock('./pack-registry.js', () => ({
  DEFAULT_CREATION_THEME: 'fantasy-medieval',
  isKnownStudioPackId: () => true,
  loadThemePacks: async () => ({ packs: new Map(), missing: [] }),
  loadThreeThemePack: async () => ({ disposeTextures: setup.disposeTextures }),
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const pose: PerspectiveExportOptions['pose'] = {
  position: [3, 4, 5], target: [0, 1, 0], quaternion: [0, 0, 0, 1],
  widthPx: 640, heightPx: 480, fov: 42, roofMode: 'cutaway', projection: 'perspective',
}

it('captures the selected pose and size on an independently owned high-quality engine', async () => {
  vi.stubGlobal('document', { createElement: () => ({}) })
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const doc = createBlankWorld()
  const view = filterWorldForAudience(doc, 'player')
  const scene = filterSceneForAudience(doc, 'player')
  const result = await capturePerspectivePng({ view, scene, pose })
  expect(result).toBe('data:image/png;base64,cG5n')
  expect(setup.construct).toHaveBeenCalledExactlyOnceWith({}, { capture: true, quality: 'high', automaticQuality: false })
  expect(setup.load).toHaveBeenCalledWith(view, expect.anything(), expect.objectContaining({
    spatial: { scene, composition: 'world' },
  }))
  expect(setup.pose).toHaveBeenCalledExactlyOnceWith(pose)
  expect(setup.png).toHaveBeenCalledExactlyOnceWith({ widthPx: 640, heightPx: 480 })
  expect(setup.dispose).toHaveBeenCalledOnce()
  expect(setup.disposeTextures).toHaveBeenCalledOnce()
})

it('rejects mismatched audience inputs before opening an offscreen engine', async () => {
  const doc = createBlankWorld()
  const view = filterWorldForAudience(doc, 'player')
  const scene = filterSceneForAudience(doc, 'gm')
  await expect(capturePerspectivePng({ view, scene, pose })).rejects.toThrow('受众')
  expect(setup.construct).not.toHaveBeenCalled()
})
