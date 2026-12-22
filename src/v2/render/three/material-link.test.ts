import { Camera, Mesh, MeshBasicMaterial, Scene, type Object3D, type WebGLRenderer } from 'three'
import { expect, it, vi } from 'vitest'
import { compileMaterials, releaseMaterial } from './material-link.js'
import { ResourceTracker } from './resource-tracker.js'

it('compiles in the same light stage without polling on drivers lacking parallel shader compilation', async () => {
  const renderer = { extensions: { has: vi.fn(() => false) }, compile: vi.fn(), compileAsync: vi.fn() }
  const root = new Mesh(undefined, new MeshBasicMaterial()), stage = new Scene(), camera = new Camera()
  const dispose = vi.spyOn(root.material, 'dispose')
  const job = compileMaterials(renderer as unknown as WebGLRenderer, root, camera, stage)
  expect(renderer.extensions.has).toHaveBeenCalledWith('KHR_parallel_shader_compile')
  expect(renderer.compile).toHaveBeenCalledExactlyOnceWith(root, camera, stage)
  expect(renderer.compileAsync).not.toHaveBeenCalled()
  releaseMaterial(root.material)
  expect(dispose).toHaveBeenCalledOnce()
  await expect(job).resolves.toBe(root)
  root.geometry.dispose()
})

it('keeps shared programs alive across cancelled warmup batches and releases them once even on rejection', async () => {
  let finish!: (value: Object3D) => void, fail!: (e: Error) => void
  const first = new Promise<Object3D>(resolve => { finish = resolve })
  const last = new Promise<Object3D>((_, reject) => { fail = reject })
  const renderer = { extensions: { has: () => true }, compileAsync: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(last) }
  const tracker = new ResourceTracker()
  const material = tracker.trackMaterial(new MeshBasicMaterial())
  const shared = new Mesh(undefined, [material, material])
  const scene = new Scene().add(shared)
  const dispose = vi.spyOn(material, 'dispose')
  const warm = () => compileMaterials(renderer as unknown as WebGLRenderer, scene, new Camera())
  const one = warm(), two = warm()
  scene.clear()
  tracker.disposeAll()
  expect(tracker.isDisposed()).toBe(true)
  finish(scene)
  await one
  expect(dispose).not.toHaveBeenCalled()
  fail(new Error('Shader linking failed'))
  await expect(two).rejects.toThrow('Shader linking failed')
  expect(dispose).toHaveBeenCalledTimes(1)
})
