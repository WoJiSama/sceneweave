import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { hasShadowReceiver, SunShadowCadence, SunShadowFocus } from './sun-shadow-focus.js'
import { buildMergedPropMesh, mergeMember, moveMergedProp } from './merged-prop-mesh.js'

it('tracks sub-texel wind in a merged caster from the last depth draw, independently of vertex uploads', () => {
  const sun = new THREE.DirectionalLight()
  const cadence = new SunShadowCadence()
  sun.castShadow = true
  // The default directional coverage is 10 m wide. Each texel spans .1 m.
  sun.shadow.mapSize.set(100, 100)
  const leaf = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  leaf.castShadow = true
  const part = mergeMember(leaf)
  const merged = buildMergedPropMesh([part])
  const frame = { scene: new THREE.Scene().add(sun, merged), camera: new THREE.Camera(), revision: 1, dynamic: true }
  const render = (seconds: number, x: number, revision = 1) => {
    leaf.position.x = x
    leaf.updateMatrixWorld()
    moveMergedProp(merged, part, 0)
    let update = false
    cadence.render(sun, seconds, 1, revision, () => {
      update = sun.shadow.autoUpdate
      sun.shadow.map ??= new THREE.WebGLRenderTarget(100, 100)
    }, frame)
    return update
  }
  try {
    expect(render(0, .01)).toBe(true)
    expect(render(.1, .03)).toBe(false)
    expect(render(.2, .05)).toBe(false)
    expect(render(.3, .07)).toBe(true)
    expect(render(.31, .071, 2)).toBe(true)
  } finally {
    merged.geometry.dispose()
    merged.material.dispose()
    leaf.geometry.dispose()
    leaf.material.dispose()
    sun.shadow.dispose()
  }
})

it('keeps full-quality stationary depth live across sky motion and revalidates changes to the actual caster set', () => {
  const cadence = new SunShadowCadence()
  const sun = new THREE.DirectionalLight()
  const camera = new THREE.PerspectiveCamera()
  const caster = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  const cloud = new THREE.Group()
  sun.castShadow = caster.castShadow = true
  const scene = new THREE.Scene().add(sun, caster, cloud)
  const frame = { scene, camera, dynamic: true, revision: 'exterior' }
  const { shadow } = sun
  const sample = (seconds: number, revision = 1, active = true) => {
    scene.updateMatrixWorld(true)
    let updates = false
    cadence.render(sun, seconds, 1, revision, () => {
      updates = shadow.autoUpdate
      shadow.map ??= new THREE.WebGLRenderTarget(2, 2)
      shadow.needsUpdate = false
    }, active && frame)
    expect(shadow.autoUpdate).toBe(true)
    return updates
  }
  try {
    expect(sample(0)).toBe(true)
    cloud.position.x = 2
    camera.position.set(0, 8, 5)
    expect(sample(40)).toBe(false)
    caster.position.x = 1
    expect(sample(40.05)).toBe(true)
    caster.position.x = 2
    expect(sample(40.06)).toBe(false)
    expect(sample(40.1)).toBe(true)
    caster.position.z = 1
    // Editing and changes to layer visibility have no cadence delay.
    expect(sample(40.11, 2)).toBe(true)
    caster.visible = false
    expect(sample(40.12, 2)).toBe(true)
    caster.visible = true
    expect(sample(40.13, 2)).toBe(true)
    camera.layers.set(1)
    expect(sample(40.14, 2)).toBe(true)
    shadow.camera.right++
    shadow.camera.updateProjectionMatrix()
    expect(sample(40.15, 2)).toBe(true)
    frame.revision = 'interior'
    expect(sample(40.16, 2)).toBe(true)
    expect(sample(40.17, 2)).toBe(false)
    expect(sample(40.18, 2, false)).toBe(true)
    expect(sample(40.19, 2)).toBe(true)
  } finally {
    shadow.dispose()
    caster.geometry.dispose()
    caster.material.dispose()
  }
})

it('reuses only stable sun depth, and never crosses an edit, a lighting change, or an explicit full-quality frame', () => {
  const cadence = new SunShadowCadence()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const shadow = sun.shadow
  const draws: boolean[] = []
  const draw = () => {
    draws.push(shadow.autoUpdate)
    shadow.map ??= new THREE.WebGLRenderTarget(2, 2)
    shadow.needsUpdate = false
  }
  const step = (t: number, rev = 1, scale = .7) => cadence.render(sun, t, scale, rev, draw)
  step(0)
  step(.02)
  step(.06)
  step(.07, 2)
  sun.position.x++
  step(.08, 2)
  shadow.needsUpdate = true
  step(.09, 2)
  step(.1, 2, 1)
  step(.11, 2)
  expect(draws).toEqual([true, false, true, true, true, true, true, true])
  expect(() => cadence.render(sun, .13, .7, 2, () => { throw new Error('cancel') })).toThrow()
  expect(shadow.autoUpdate).toBe(true)
  expect(cadence.reuses).toBe(1)
  shadow.dispose()
})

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
