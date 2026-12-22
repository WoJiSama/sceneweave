import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { BuildingDrawBatches } from './building-draw.js'
import { BeveledWindowTrim, windowGlazing } from './building-detail-meshes.js'
import { batchPathParts } from './path-batches.js'
import { ResourceTracker } from './resource-tracker.js'

const releases: Array<() => void> = []
afterEach(() => {
  for (const release of releases.splice(0)) release()
  vi.restoreAllMocks()
})

function fixture() {
  const root = new THREE.Group(), proxies = new THREE.Group(), camera = new THREE.PerspectiveCamera()
  const tracker = new ResourceTracker()
  const batches = new BuildingDrawBatches(root, proxies)
  releases.push(() => { batches.clear(); tracker.disposeAll() })
  const box = (name: string, material: THREE.MeshStandardMaterial) => {
    const mesh = tracker.trackObject(new THREE.Mesh(new THREE.BoxGeometry(), material))
    mesh.name = name
    return mesh
  }
  const render = (draw: () => void) => {
    root.updateMatrixWorld()
    camera.updateMatrixWorld()
    batches.render(draw, camera)
  }
  return { root, proxies, camera, batches, tracker, render, box }
}

it('shares immutable glazing pixels across floors while keeping independent texture lifetimes', () => {
  const a = fixture().tracker, b = fixture().tracker
  const base = a.trackMaterial(new THREE.MeshStandardMaterial())
  const first = windowGlazing(a, base, 'hearth')
  const second = windowGlazing(b, base, 'hearth')
  const modern = windowGlazing(a, base, 'modern-panel')
  for (const role of ['map', 'emissiveMap'] as const) {
    expect(first[role]).not.toBe(second[role])
    expect(first[role]!.source).toBe(second[role]!.source)
    expect(first[role]!.source).not.toBe(modern[role]!.source)
  }
  const release = vi.spyOn(second.map!, 'dispose')
  a.disposeAll()
  expect(release).not.toHaveBeenCalled()
})

it('sorts distant fixed panes in depth order, preserving UV1 and switching back to originals nearby', () => {
  const { root, camera, proxies, render, box } = fixture()
  const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: .65, depthWrite: false })
  const frame = new THREE.Group()
  frame.name = 'window-frame'
  root.add(frame)
  const panes = [11, 6, 15].map(z => {
    const pane = box('window-pane', glass)
    pane.position.z = z
    pane.geometry.setAttribute('uv1', pane.geometry.attributes.uv.clone())
    frame.add(pane)
    return pane
  })
  const open = new THREE.Group(), leaf = box('window-pane', glass)
  open.userData.open = true
  frame.add(open.add(leaf))
  const order = () => {
    const proxy = proxies.children[0] as THREE.Mesh
    expect(proxy.visible).toBe(true)
    expect(proxy.geometry.attributes.uv1.count).toBe(72)
    expect(panes.every(p => p.layers.mask === 0)).toBe(true)
    expect(leaf.layers.mask).toBe(1)
    return [0, 36, 72].map(i => Math.floor(proxy.geometry.index!.getX(i) / 24))
  }
  camera.position.z = 45
  render(() => expect(order()).toEqual([1, 0, 2]))
  camera.position.z = -45
  camera.rotation.y = Math.PI
  render(() => expect(order()).toEqual([2, 0, 1]))
  camera.position.z = 5
  render(() => {
    expect(proxies.children[0].visible).toBe(false)
    expect(panes.every(p => p.layers.mask === 1)).toBe(true)
  })
})

it('keeps transforms, edits and hidden parts on the originals and releases only proxy resources', () => {
  const { root, batches, proxies, render, box } = fixture()
  const stone = new THREE.MeshStandardMaterial()
  const fixed = [0, 1, 2].map(x => {
    const part = box('corbel', stone)
    part.position.set(x, 4, 3)
    root.add(part)
    return part
  })
  const hit = box('archway-hitbox', new THREE.MeshStandardMaterial({ opacity: 0, depthWrite: false, transparent: true }))
  hit.userData.archwayHitbox = true
  root.add(hit)
  expect(() => render(() => {
    expect(hit.layers.mask).toBe(0)
    expect(fixed.every(p => p.layers.mask === 0)).toBe(true)
    expect(new THREE.Raycaster().intersectObject(proxies)).toEqual([])
    throw new Error('draw cancelled')
  })).toThrow('draw cancelled')
  expect(hit.layers.mask).toBe(1)
  expect(fixed.every(p => p.layers.mask === 1)).toBe(true)
  const proxy = proxies.children[0] as THREE.Mesh
  const release = vi.spyOn(proxy.geometry, 'dispose'), borrowed = vi.spyOn(stone, 'dispose')
  for (const edit of [() => { fixed[1].visible = false }, () => { fixed[1].visible = true; fixed[1].position.y++ }]) {
    edit()
    render(() => {
      expect(fixed.every(p => p.layers.mask === 1)).toBe(true)
      expect(proxy.visible).toBe(false)
    })
  }
  batches.clear()
  expect(release).toHaveBeenCalledOnce()
  expect(borrowed).not.toHaveBeenCalled()
})

it('updates only the affected bevel batch when a facade changes detail tier', () => {
  const { root, proxies, render, box, tracker } = fixture()
  const stone = new THREE.MeshStandardMaterial()
  const trim = tracker.trackObject(new BeveledWindowTrim(new THREE.BoxGeometry(), stone))
  const other = tracker.trackObject(new BeveledWindowTrim(new THREE.BoxGeometry(), stone))
  trim.userData.buildingPartLod = other.userData.buildingPartLod = true
  root.add(trim, other, box('base', stone), box('base', stone))
  render(() => expect(proxies.children.every(p => p.visible)).toBe(true))
  const [detail, fixed] = proxies.children as THREE.Mesh[]
  const release = vi.spyOn(detail.geometry, 'dispose')
  trim.geometry = tracker.trackGeometry(new THREE.BoxGeometry(1, 1, 1, 2))
  render(() => expect(detail.visible).toBe(false))
  render(() => expect(detail.visible && fixed.visible).toBe(true))
  expect(proxies.children).toEqual([detail, fixed])
  expect(release).toHaveBeenCalledOnce()
})

it('bakes the attached transform even when an architectural replacement arrived after the frame sweep', () => {
  const { root, camera, proxies, batches, render, box } = fixture()
  const stone = new THREE.MeshStandardMaterial()
  root.position.set(10, 0, 11)
  root.updateMatrixWorld()
  const left = box('beam', stone), right = box('beam', stone)
  left.position.x = 3
  right.position.x = 7
  root.add(left, right)
  batches.render(() => {
    const proxy = proxies.children[0]
    expect(proxy.matrixWorld.elements[12]).toBe(13)
    expect(left.layers.mask).toBe(0)
  }, camera)
  render(() => expect(right.layers.mask).toBe(0))
})

it('preserves nested rotated stone courses and keeps independently visible abutment blocks editable', () => {
  const { root, box, tracker } = fixture()
  const stone = new THREE.MeshStandardMaterial(), path = new THREE.Group()
  path.userData.pathId = 'river'
  root.add(path)
  const pier = box('bridge-stone-abutment', stone)
  pier.position.x = 2
  pier.rotation.y = Math.PI / 2
  const course = box('bridge-stone-block', stone)
  course.position.set(0, 2, 3)
  const other = box('bridge-stone-abutment', stone)
  const hidden = box('bridge-stone-cap', stone)
  hidden.visible = false
  path.add(pier.add(course), other.add(hidden))
  root.updateMatrixWorld()
  const vertices = new THREE.Box3().setFromObject(pier)
  batchPathParts(root, tracker)
  expect(pier.children).toHaveLength(0)
  expect(pier.geometry.attributes.position.count).toBe(48)
  expect(new THREE.Box3().setFromObject(pier).max.distanceTo(vertices.max)).toBeLessThan(1e-5)
  expect(other.children).toEqual([hidden])
})
