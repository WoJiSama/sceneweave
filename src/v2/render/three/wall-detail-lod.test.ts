import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { ResourceTracker } from './resource-tracker.js'
import { WallRenderBatches } from './wall-render-batches.js'

function mountWalls(count: number) {
  const tracker = new ResourceTracker()
  const scene = new THREE.Scene()
  const architecture = new THREE.Group()
  scene.add(architecture)
  const masonry = new THREE.MeshStandardMaterial()
  const weathering = new THREE.MeshStandardMaterial()
  const trim = new THREE.MeshStandardMaterial()
  const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.7 })
  const details: THREE.Mesh[] = []
  const panes: THREE.Mesh[] = []
  for (let i = 0; i < count; i++) {
    const wall = new THREE.Group()
    wall.name = 'wall'
    wall.position.x = 4 * i
    architecture.add(wall)
    const body = new THREE.Mesh(new THREE.BoxGeometry(3 + i / 10, 2.8, 0.24), masonry)
    body.castShadow = true
    const door = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.24), trim)
    door.position.x = 1
    door.castShadow = true
    const pane = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.8, 0.02), glass)
    pane.position.set(1.1, 1.2, 0.15)
    const moss = new THREE.Mesh(new THREE.BoxGeometry(0.7 + i / 20, 0.2, 0.002), weathering)
    moss.position.set(1.2, 0.1, 0.122)
    moss.receiveShadow = true
    moss.userData.wallDetailLod = true
    wall.add(body, door, pane, moss)
    panes.push(pane)
    details.push(moss)
  }
  tracker.trackObject(architecture)
  const batches = new WallRenderBatches(architecture, tracker)
  scene.add(batches.group)
  scene.updateMatrixWorld()
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 300)
  const viewport = { camera, viewportHeight: 800 }
  const setDistance = (distance: number) => {
    camera.position.set(4, 1.5, distance)
    camera.lookAt(4, 1.5, 0)
  }
  const dispose = () => {
    batches.dispose()
    tracker.disposeAll()
  }
  return { batches, viewport, details, panes, weathering, scene, tracker, setDistance, dispose }
}

function visibleDraws(scene: THREE.Scene): number {
  let count = 0
  scene.traverseVisible(object => {
    if (object instanceof THREE.Mesh && object.layers.mask === 1) {
      count += Array.isArray(object.material) ? object.geometry.groups.length : 1
    }
  })
  return count
}

describe('wall detail distance culling', () => {
  it('reduces distant material submissions without rebuilding proxies and keeps captures at full detail', () => {
    const { batches, viewport, details, panes, weathering, scene, setDistance, dispose } = mountWalls(3)
    try {
      const countAt = (distance: number) => {
        setDistance(distance)
        let count = 0
        batches.render(() => {
          count = visibleDraws(scene)
          expect(panes.every(pane => pane.layers.mask === 1)).toBe(true)
        }, true, true, viewport)
        expect(details.every(detail => detail.layers.mask === 1)).toBe(true)
        return count
      }
      expect(countAt(35)).toBe(6)
      const detailProxy = batches.group.children.find(object => object instanceof THREE.Mesh
        && Array.isArray(object.material) && object.material.includes(weathering) && object.name === 'render-wall-region') as THREE.Mesh
      const position = detailProxy.geometry.getAttribute('position') as THREE.BufferAttribute
      const version = position.version
      expect(countAt(92)).toBe(6)
      expect(countAt(180)).toBe(5)
      expect(countAt(92)).toBe(5)
      batches.render(() => expect(visibleDraws(scene)).toBe(6), true, true)
      expect(countAt(92)).toBe(5)
      viewport.viewportHeight = 1600
      expect(countAt(92)).toBe(6)
      expect(detailProxy.parent).toBe(batches.group)
      expect(position.version).toBe(version)
      expect(detailProxy.visible).toBe(false)
    } finally {
      dispose()
    }
  })

  it('restores unbatched source masks after a failed draw and keeps changed materials available to rendering', () => {
    const { batches, viewport, details, tracker, setDistance, dispose } = mountWalls(1)
    const [detail] = details
    try {
      setDistance(180)
      expect(() => batches.render(() => {
        expect(detail.layers.mask).toBe(0)
        throw new Error('wall detail render failure')
      }, true, false, viewport)).toThrow('wall detail render failure')
      expect(detail.layers.mask).toBe(1)
      batches.render(() => expect(detail.layers.mask).toBe(1), false, false, viewport)
      detail.material = tracker.trackMaterial(new THREE.MeshBasicMaterial({ color: '#ffffff' }))
      batches.render(() => expect(detail.layers.mask).toBe(1), true, false, viewport)
      expect(detail.layers.mask).toBe(1)
    } finally {
      dispose()
    }
  })
})
