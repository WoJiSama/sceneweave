import * as THREE from 'three'
import { expect, it } from 'vitest'
import { opticalUniforms } from './medium-optics.js'
import { MediumTransparency } from './medium-transparent.js'

function fixture() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const uniforms = opticalUniforms()
  const pass = new MediumTransparency(uniforms)
  const floor = new THREE.Group()
  const glass = new THREE.MeshStandardMaterial({ transparent: true }), stone = new THREE.MeshStandardMaterial()
  const geometry = new THREE.BoxGeometry()
  const pane = new THREE.Mesh(geometry, glass), mixed = new THREE.Mesh(geometry, [glass, stone])
  const hidden = new THREE.Mesh(geometry, glass), masked = new THREE.Mesh(geometry, glass)
  const sun = new THREE.DirectionalLight()
  hidden.visible = false
  masked.layers.disableAll()
  floor.position.y = 12
  floor.add(pane, hidden, mixed, masked)
  scene.add(floor, sun)
  scene.updateMatrixWorld()
  scene.matrixWorldAutoUpdate = false
  const render = (inspect: (scene: THREE.Scene) => void) => {
    const renderer = { autoClear: true, shadowMap: { autoUpdate: false, needsUpdate: false }, render: inspect }
    pass.drawOpaque(scene, () => {
      expect(glass.visible).toBe(false)
      expect(scene.children[0]).toBe(floor)
    })
    pass.drawTransparent(scene, renderer as unknown as THREE.WebGLRenderer, camera, 1, 0, 800)
  }
  const dispose = () => { pass.dispose(); geometry.dispose(); glass.dispose(); stone.dispose() }
  return { scene, floor, stone, glass, geometry, pane, mixed, sun, uniforms, render, dispose }
}

it('submits only visible transparent leaves and lights from the live batch scope and restores the full tree', () => {
  const { scene, floor, stone, glass, geometry, pane, mixed, sun, uniforms, render, dispose } = fixture()
  const original = scene.children
  try {
    for (let i = 0; i < 400; i++) floor.add(new THREE.Mesh(geometry, stone))
    render(world => {
      expect(world.children).toEqual([pane, mixed, sun])
      expect(pane.parent).toBe(floor)
      expect(pane.matrixWorld.elements[13]).toBe(12)
      expect(stone.visible).toBe(false)
      expect(glass.visible).toBe(true)
    })
    expect(scene.children).toBe(original)
    expect(scene.children).toEqual([floor, sun])
    uniforms.swOcean.value.x = 1
    pane.visible = false
    expect(() => render(world => {
      expect(world.children.slice(0, 2)).toEqual([mixed, sun])
      expect(world.children[2].name).toBe('ocean-bubbles')
      throw new Error('interrupted')
    })).toThrow('interrupted')
    expect(scene.children).toBe(original)
    expect(scene.children).toEqual([floor, sun])
    expect(stone.visible && glass.visible && glass.depthWrite).toBe(true)
  } finally { dispose() }
})

it('retains hierarchy for ordered groups, automatic transforms, LOD and nested draws', () => {
  const { scene, floor, pane, sun, render, dispose } = fixture()
  const full = (world: THREE.Scene) => expect(world.children).toEqual([floor, sun])
  try {
    floor.renderOrder = 5
    render(full)
    floor.renderOrder = 0
    scene.matrixWorldAutoUpdate = true
    render(full)
    scene.matrixWorldAutoUpdate = false
    const lod = new THREE.LOD()
    floor.add(lod)
    render(full)
    floor.remove(lod)
    pane.add(new THREE.Object3D())
    render(full)
  } finally { dispose() }
})

it('skips a disabled batch source only during stable draws and still stages it for warmup', () => {
  const scene = new THREE.Scene()
  const pass = new MediumTransparency(opticalUniforms(), {})
  const glass = new THREE.MeshStandardMaterial({ transparent: true })
  const hook = glass.onBeforeCompile
  const pane = new THREE.Mesh(new THREE.BoxGeometry(), glass)
  scene.matrixWorldAutoUpdate = false
  pane.layers.disableAll()
  scene.add(pane)
  try {
    pass.drawOpaque(scene, () => expect(glass.visible).toBe(true))
    expect(pass.hasTransparent).toBe(false)
    expect(glass.onBeforeCompile).toBe(hook)
    pass.stage(scene)
    expect(glass.onBeforeCompile).not.toBe(hook)
    pane.layers.set(0)
    pass.drawOpaque(scene, () => expect(glass.visible).toBe(false))
    expect(pass.hasTransparent).toBe(true)
    pane.layers.disableAll()
    scene.matrixWorldAutoUpdate = true
    pass.drawOpaque(scene, () => expect(glass.visible).toBe(false))
  } finally { pass.dispose(); pane.geometry.dispose(); glass.dispose() }
})

it('rechecks shared transmission and blend settings that can change without a material version update', () => {
  const scene = new THREE.Scene()
  const pass = new MediumTransparency(opticalUniforms(), {})
  const surface = new THREE.MeshPhysicalMaterial()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), surface)
  scene.add(mesh, mesh.clone())
  scene.matrixWorldAutoUpdate = false
  const check = (transparent: boolean) => {
    pass.drawOpaque(scene, () => expect(surface.visible).toBe(!transparent), false)
    expect(pass.hasTransparent).toBe(transparent)
    expect(surface.visible).toBe(true)
  }
  try {
    check(false)
    surface.transmission = .35
    check(true)
    surface.transmission = 0
    check(false)
    const version = surface.version
    surface.blending = THREE.AdditiveBlending
    check(true)
    surface.blending = THREE.NormalBlending
    surface.transparent = true
    check(true)
    surface.transparent = false
    check(false)
    expect(surface.version).toBe(version)
  } finally { pass.dispose(); mesh.geometry.dispose(); surface.dispose() }
})
