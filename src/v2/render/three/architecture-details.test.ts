import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountArchAsset, mountPairedArchAssets, waitForArchitectureDetails } from './arch-assets.js'
import { isArchitectureDetail, linkingArchitectureDetails, onArchitectureDetail, prepareDetailPrograms } from './architecture-details.js'
import { clearBuiltinHeroModelCache, setInstalledAssetPacksForTesting } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'

function gate() {
  let done!: () => void
  const pending = new Promise<void>(resolve => { done = resolve })
  return { pending, done }
}

const enabled = THREE.Cache.enabled
const trackers: ResourceTracker[] = []
function fixture() {
  const tracker = new ResourceTracker()
  trackers.push(tracker)
  const root = new THREE.Group(), parent = new THREE.Group(), placeholder = new THREE.Group()
  root.add(parent)
  parent.add(placeholder)
  parent.userData.wallId = 'facade'
  const source = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))
  const scene = new THREE.Group().add(source)
  setInstalledAssetPacksForTesting(['fixture'])
  vi.stubGlobal('document', {})
  vi.stubGlobal('fetch', async () => Response.json({
    format: 'sceneweave-pack-assets', schemaVersion: 1, packId: 'fixture', version: '1',
    license: 'MIT', attribution: 'Fixture', models: [],
    architecture: { 'window-wide': ['pane.glb'], 'shutters-wide': ['pair.glb'] },
  }))
  const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue({ scene, animations: [] } as unknown as GLTF)
  const place = vi.fn(() => { placeholder.visible = false })
  return { tracker, parent, root, load, place, placeholder, source }
}

afterEach(() => {
  for (const tracker of trackers.splice(0)) tracker.disposeAll()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  THREE.Cache.enabled = enabled
  clearBuiltinHeroModelCache()
})

describe('architectural detail warmup', () => {
  it('keeps the fallback through linking, shares the job and never mutates the model prototype', async () => {
    const { tracker, parent, root, load, place, placeholder, source } = fixture()
    const linking = gate()
    const target = new THREE.WebGLRenderTarget(1, 1)
    const renderer = { getRenderTarget: () => target, setRenderTarget: vi.fn(),
      extensions: { has: () => true }, compileAsync: vi.fn(() => linking.pending) }
    const prepare = vi.fn(prepareDetailPrograms(renderer as unknown as THREE.WebGLRenderer, new THREE.Camera(), new THREE.Scene(), true))
    onArchitectureDetail(root, prepare)
    for (let i = 0; i < 2; i++) mountArchAsset(parent, 'fixture', 'window-wide', i, tracker, place)
    const exported = vi.fn()
    const ready = waitForArchitectureDetails(root).then(exported)
    await waitForArchitectureDetails(new THREE.Group())
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2))
    expect(load.mock.calls.map(([url]) => url)).toEqual([import.meta.env.BASE_URL + 'assets/packs/fixture/pane.glb'])
    expect(renderer.compileAsync).toHaveBeenCalledTimes(1)
    expect(linkingArchitectureDetails(root)).toBe(true)
    expect(linkingArchitectureDetails(new THREE.Group())).toBe(false)
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(target)
    expect(place).not.toHaveBeenCalled()
    expect(placeholder.visible).toBe(true)
    expect(exported).not.toHaveBeenCalled()
    linking.done()
    await ready
    expect(linkingArchitectureDetails(root)).toBe(false)
    expect(place).toHaveBeenCalledTimes(2)
    expect(placeholder.visible).toBe(false)
    const [, first, second] = parent.children
    expect(isArchitectureDetail(first)).toBe(true)
    const a = first.children[0] as typeof source, b = second.children[0] as typeof source
    expect(a.material).toBe(b.material)
    expect(a.material).not.toBe(source.material)
    expect(a.material.map).not.toBe(source.material.map)
    expect(a.geometry).not.toBe(source.geometry)
    expect(a.userData.wallId).toBe('facade')
    expect(source.userData.wallId).toBeUndefined()
    target.dispose()
  })

  it.each(['undo', 'failure'])('preserves a procedural window on %s while preparing paired details', async scenario => {
    const { tracker, root, parent, place, placeholder } = fixture()
    const linking = gate()
    const prepare = vi.fn(async (model: THREE.Group) => {
      await linking.pending
      if (scenario === 'failure' && model.name === 'arch-shutters-wide') throw new Error('link failed')
    })
    onArchitectureDetail(root, prepare)
    mountPairedArchAssets(parent, 'fixture', 'window-wide', 'shutters-wide', 2, tracker, place)
    const ready = waitForArchitectureDetails(root)
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2))
    if (scenario === 'undo') tracker.disposeAll()
    linking.done()
    await ready
    expect(linkingArchitectureDetails(root)).toBe(false)
    expect(parent.children).toEqual([placeholder])
    expect(placeholder.visible).toBe(true)
    expect(place).not.toHaveBeenCalled()
  })
})
