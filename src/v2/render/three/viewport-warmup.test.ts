import * as THREE from 'three'
import { expect, it, vi } from 'vitest'
import { TreeShadowDepth } from './tree-shadow.js'
import { warmViewport } from './viewport-warmup.js'

it('uploads maps while programs link and retains only depth proxies until a cancelled link finishes', async () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const fog = scene.fog = new THREE.Fog(0, 10, 50)
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const map = new THREE.DataTexture()
  map.needsUpdate = true
  const m = new THREE.MeshStandardMaterial({ map, normalMap: map, metalnessMap: map, roughnessMap: map, alphaTest: .25 })
  const tree = new THREE.InstancedMesh(new THREE.PlaneGeometry(), m, 1)
  const depth = tree.customDepthMaterial = new TreeShadowDepth()
  tree.castShadow = true
  scene.add(sun, tree)
  const snapshot: THREE.Object3D[] = []
  let target: THREE.WebGLRenderTarget | null = null
  let done!: (scene: THREE.Scene) => void
  const pending = new Promise<THREE.Scene>(resolve => { done = resolve })
  const renderer = {
    shadowMap: { enabled: true, autoUpdate: true },
    extensions: { has: () => true }, getViewport: (v: THREE.Vector4) => v,
    getRenderTarget: () => target, setRenderTarget: (t: typeof target) => { target = t },
    initTexture: vi.fn(), render: vi.fn(),
    compileAsync: (s: THREE.Scene) => {
      expect(s.fog).toBeNull()
      snapshot.push(...s.children)
      return pending
    },
  }
  const steps = warmViewport(renderer as unknown as THREE.WebGLRenderer, scene, camera, true, { spatial: true })
  try {
    expect(steps.next().done).toBe(false)
    expect(renderer.initTexture).toHaveBeenCalledExactlyOnceWith(map)
    expect(renderer.render).not.toHaveBeenCalled()
    const proxy = snapshot.find(n => n instanceof THREE.InstancedMesh && n.material instanceof THREE.MeshDepthMaterial) as THREE.Mesh
    const linked = proxy.material as THREE.MeshDepthMaterial
    expect(linked).not.toBe(depth)
    expect(linked.side).toBe(THREE.BackSide)
    expect(linked.alphaTest).toBe(.25)
    expect(linked.map).toBe(map)
    expect(linked.customProgramCacheKey()).toBe(depth.customProgramCacheKey())
    expect(depth.map).toBeNull()
    expect(snapshot.some(n => n instanceof THREE.Mesh && n !== tree && n.material === m)).toBe(true)
    const disposed = vi.fn()
    linked.addEventListener('dispose', disposed)
    steps.return()
    expect(disposed).not.toHaveBeenCalled()
    expect(scene.children).toEqual([sun, tree])
    expect(scene.fog).toBe(fog)
    expect(target).toBeNull()
    done(scene)
    await pending
    expect(disposed).toHaveBeenCalledOnce()
  } finally {
    done(scene)
    steps.return()
    tree.dispose()
    tree.geometry.dispose()
    depth.dispose()
    m.dispose()
    map.dispose()
  }
})
