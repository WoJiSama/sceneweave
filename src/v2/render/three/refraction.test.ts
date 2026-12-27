import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { RefractionPass } from './refraction.js'
import type { TerrainScene } from './terrain.js'

function fixture() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 2, 0.1, 100)
  camera.position.set(0, 0, 10)
  const helper = new THREE.Group()
  const water = [new THREE.Mesh(new THREE.PlaneGeometry(2, 3)), new THREE.Mesh(new THREE.PlaneGeometry(3, 2))]
  const group = new THREE.Group().add(...water)
  scene.add(group, helper)
  const terrain = { group, fluidSurfaces: water, hasFluidRefraction: true, setFluidRefraction: vi.fn(), setFluidDetail: vi.fn() } as unknown as TerrainScene
  const input = new THREE.WebGLRenderTarget(100, 100)
  let target = input
  const render = vi.fn(() => {})
  const renderer = {
    extensions: { has: () => true }, domElement: { width: 2200, height: 1100 },
    getRenderTarget: () => target, setRenderTarget: (next: THREE.WebGLRenderTarget) => { target = next },
    info: { render: { calls: 17, triangles: 23 } }, shadowMap: { autoUpdate: true }, render,
  } as unknown as THREE.WebGLRenderer
  const pass = new RefractionPass()
  const draw = (enabled = true) => pass.render(renderer, scene, camera, terrain, enabled, [helper, undefined])
  return { pass, render, camera, scene, group, water, helper, renderer, input, terrain, draw }
}

describe('fluid refraction capture', () => {
  it('shares a single capped texture across rivers and restores the original target and helper visibility', () => {
    const { water, input, pass, renderer, terrain, helper, render, draw } = fixture()
    const targets = new Set<THREE.WebGLRenderTarget>()
    const disposed = vi.fn()
    water[1].visible = false
    render.mockImplementation(() => {
      const target = renderer.getRenderTarget()!
      if (target !== input) {
        targets.add(target)
        target.addEventListener('dispose', disposed)
        expect(target).toMatchObject({ width: 1600, height: 800, depthTexture: { isDepthTexture: true } })
        expect(water.every(node => !node.visible)).toBe(true)
        expect(helper.visible).toBe(false)
      } else {
        expect(helper.visible).toBe(true)
        expect(water.map(node => node.visible)).toEqual([true, false])
        expect(renderer.shadowMap.autoUpdate).toBe(false)
      }
    })
    draw()
    draw()
    expect(targets.size).toBe(1)
    expect(render).toHaveBeenCalledTimes(4)
    expect(pass.calls).toBe(17)
    expect(pass.triangles).toBe(23)
    expect(terrain.setFluidRefraction).toHaveBeenLastCalledWith()
    expect(renderer.shadowMap.autoUpdate).toBe(true)
    render.mockImplementation(() => {})
    draw(false)
    expect(pass.calls).toBe(0)
    expect(render).toHaveBeenCalledTimes(5)
    pass.release()
    expect(disposed).toHaveBeenCalledOnce()
  })

  it('skips off-camera or unsupported water and draws the main view once', () => {
    const { group, renderer, render, draw } = fixture()
    group.position.x = 100
    draw()
    expect(render).toHaveBeenCalledOnce()
    group.position.x = 0
    renderer.extensions.has = () => false
    draw()
    expect(render).toHaveBeenCalledTimes(2)
  })

  it('fades out refraction at map scale and skips the capture for distant or opaque surfaces', () => {
    const { camera, water, terrain, render, draw, pass } = fixture()
    camera.position.z = 52
    draw()
    expect(render).toHaveBeenCalledOnce()
    expect(vi.mocked(terrain.setFluidDetail).mock.calls).toEqual([[0], [1]])
    camera.position.z = 11
    draw()
    const weight = vi.mocked(terrain.setFluidRefraction).mock.calls.at(-2)![1]!
    expect(weight).toBeGreaterThan(0)
    expect(weight).toBeLessThan(1)
    expect(render).toHaveBeenCalledTimes(3)
    water.forEach(mesh => { mesh.userData.refractive = false })
    draw()
    expect(render).toHaveBeenCalledTimes(4)
    pass.release()
  })

  it('restores full attachment detail even when a distant frame fails', () => {
    const { camera, terrain, render, draw } = fixture()
    camera.position.z = 16
    render.mockImplementationOnce(() => { throw new Error('draw failed') })
    expect(draw).toThrow('draw failed')
    const calls = vi.mocked(terrain.setFluidDetail).mock.calls
    expect(calls[0][0]).toBeGreaterThan(0)
    expect(calls[0][0]).toBeLessThan(1)
    expect(calls[1][0]).toBe(1)
  })

  it.each([0, 1])('clears sampler bindings and restores scene state after a render failure in pass %i', index => {
    const { water, input, pass, renderer, terrain, helper, render, draw } = fixture()
    if (index) render.mockImplementationOnce(() => {})
    render.mockImplementationOnce(() => { throw new Error('draw failed') })
    expect(draw).toThrow('draw failed')
    expect(terrain.setFluidRefraction).toHaveBeenLastCalledWith()
    expect(renderer.getRenderTarget()).toBe(input)
    expect(renderer.shadowMap.autoUpdate).toBe(true)
    expect(helper.visible).toBe(true)
    expect(water.every(node => node.visible)).toBe(true)
    pass.release()
  })
})


it('captures a wet sibling behind a dry active floor and binds one shared target', () => {
  const first = fixture(), second = fixture(), dry = fixture()
  first.scene.add(second.group, dry.group)
  Object.assign(dry.terrain, { hasFluidRefraction: false })
  let capture: THREE.WebGLRenderTarget | null = null
  try {
    first.render.mockImplementation(() => {
      const target = first.renderer.getRenderTarget()
      if (target !== first.input) {
        capture = target
        expect([...first.water, ...second.water, ...dry.water].every(mesh => !mesh.visible)).toBe(true)
      } else {
        expect(capture).toBeTruthy()
        expect(first.terrain.setFluidRefraction).toHaveBeenLastCalledWith(capture, expect.any(Number))
        expect(second.terrain.setFluidRefraction).toHaveBeenLastCalledWith(capture, expect.any(Number))
        expect(dry.terrain.setFluidRefraction).not.toHaveBeenCalled()
      }
    })
    const layers = [dry.terrain, first.terrain, second.terrain]
    first.pass.render(first.renderer, first.scene, first.camera, layers, true, [])
    expect(first.render).toHaveBeenCalledTimes(2)
    expect(first.pass.targetBytes).toBeGreaterThan(0)
    expect(first.terrain.setFluidRefraction).toHaveBeenLastCalledWith()
    expect(second.terrain.setFluidRefraction).toHaveBeenLastCalledWith()
    first.render.mockImplementation(() => expect(first.renderer.getRenderTarget()).toBe(first.input))
    first.pass.render(first.renderer, first.scene, first.camera, layers, false, [])
    expect(first.render).toHaveBeenCalledTimes(3)
    expect(first.pass.targetBytes).toBe(0)
  } finally {
    first.pass.release()
    for (const item of [first, second, dry]) {
      item.input.dispose()
      for (const mesh of item.water) {
        mesh.geometry.dispose()
        for (const material of [mesh.material].flat()) material.dispose()
      }
    }
  }
})
