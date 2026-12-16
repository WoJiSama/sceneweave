import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { hasShadowReceiver, SunShadowFocus } from './sun-shadow-focus.js'

function frustum(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
  camera.updateMatrixWorld(true)
  const projection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  return new THREE.Frustum().setFromProjectionMatrix(projection)
}

function fixture() {
  const camera = new THREE.PerspectiveCamera(40, 1.25, 0.05, 1200)
  camera.position.set(4, 34, 11)
  camera.lookAt(0, 0, 0)
  const light = new THREE.OrthographicCamera(-220, 220, 220, -220, 140, 470)
  light.position.set(-130, 230, 160)
  light.lookAt(0, 0, 0)
  light.updateMatrixWorld(true)
  const focus = new SunShadowFocus()
  focus.configure(light)
  return { camera, light, focus }
}

const extent = ({ left, right, top, bottom }: THREE.OrthographicCamera) => [left, right, top, bottom]

describe('directional shadow focus', () => {
  it('includes all reachable receivers and a caster outside the eye frustum', () => {
    const { camera, light, focus } = fixture()
    const visible = frustum(camera)
    const receiver = new THREE.Vector3(0, 0, 0)
    const offscreen = light.position.clone().normalize().multiplyScalar(70)
    expect(visible.containsPoint(receiver)).toBe(true)
    expect(visible.containsPoint(offscreen)).toBe(false)

    expect(focus.update(camera, light, true)).toBe(true)
    const focused = frustum(light)
    expect(light.right - light.left).toBeLessThan(360)
    expect(light.near).toBe(140)
    expect(light.far).toBe(470)
    expect(focused.containsPoint(offscreen)).toBe(true)

    let receivers = 0
    for (let x = -200; x <= 200; x += 20) for (let y = -200; y <= 200; y += 20) for (let depth = 160; depth <= 460; depth += 30) {
      const p = new THREE.Vector3(x, y, -depth).applyMatrix4(light.matrixWorld)
      if (!visible.containsPoint(p)) continue
      receivers++
      expect(focused.containsPoint(p)).toBe(true)
    }
    expect(receivers).toBeGreaterThan(5)
  })

  it('holds its range through camera jitter and restores the overview for captures and distant views', () => {
    const { camera, light, focus } = fixture()
    const overview = extent(light)
    focus.update(camera, light, true)
    const focused = extent(light)
    expect(focused).not.toEqual(overview)
    camera.position.x += 0.15
    camera.lookAt(0.15, 0, 0)
    expect(focus.update(camera, light, true)).toBe(false)
    expect(extent(light)).toEqual(focused)

    expect(focus.update(camera, light, false)).toBe(true)
    expect(extent(light)).toEqual(overview)
    expect(focus.update(camera, light, true)).toBe(true)
    expect(extent(light)).toEqual(focused)
    camera.position.set(0, 680, 180)
    camera.lookAt(0, 0, 0)
    expect(focus.update(camera, light, true)).toBe(true)
    expect(extent(light)).toEqual(overview)
  })

  it('fits known geometry more tightly while retaining sunward casters above the receiver box', () => {
    const { camera, light, focus } = fixture()
    focus.update(camera, light, true)
    const conservativeWidth = light.right - light.left
    const ground = new THREE.Box3(new THREE.Vector3(-200, -2, -200), new THREE.Vector3(200, 8, 200))
    expect(focus.update(camera, light, true, ground)).toBe(true)
    expect(light.right - light.left).toBeLessThan(conservativeWidth / 2)
    const grounded = new THREE.Vector3(0, 0, 0)
    const above = light.position.clone().normalize().multiplyScalar(70)
    const focused = frustum(light)
    expect(focused.containsPoint(grounded)).toBe(true)
    expect(focused.containsPoint(above)).toBe(true)
    expect(ground.containsPoint(above)).toBe(false)
  })

  it.each([false, true])('keeps visible ground and off-screen casters in focus up to the fog limit (bounded %s)', bounded => {
    const { camera, light, focus } = fixture()
    camera.position.set(0, 6, 4)
    camera.lookAt(0, 5, 0)
    const bounds = bounded ? new THREE.Box3(new THREE.Vector3(-200, -2, -200), new THREE.Vector3(200, 12, 200)) : undefined
    focus.update(camera, light, true, bounds)
    const broad = light.right - light.left
    expect(focus.update(camera, light, true, bounds, 45)).toBe(true)
    expect(light.right - light.left).toBeLessThan(broad * 0.6)
    const focused = frustum(light)
    const visible = frustum(camera)
    let checked = 0
    for (let z = -50; z <= 4; z += 2) for (let x = -25; x <= 25; x += 2) {
      const point = new THREE.Vector3(x, 0, z)
      if (!visible.containsPoint(point) || -point.clone().applyMatrix4(camera.matrixWorldInverse).z > 45) continue
      expect(focused.containsPoint(point)).toBe(true)
      const caster = point.clone().addScaledVector(light.position.clone().normalize(), 42)
      expect(focused.containsPoint(caster)).toBe(true)
      checked++
    }
    expect(checked).toBeGreaterThan(50)
    expect(focus.update(camera, light, true, bounds, 45)).toBe(false)
    expect(focus.update(camera, light, true, bounds)).toBe(true)
    expect(light.right - light.left).toBe(broad)
  })

  it('recognizes only visible shadow receivers in a scene layer', () => {
    const layer = new THREE.Group()
    const decoration = new THREE.Group()
    const receiver = new THREE.Mesh()
    layer.add(decoration)
    expect(hasShadowReceiver(layer)).toBe(false)
    decoration.add(receiver)
    receiver.receiveShadow = true
    expect(hasShadowReceiver(layer)).toBe(true)
    decoration.visible = false
    expect(hasShadowReceiver(layer)).toBe(false)
  })
})
