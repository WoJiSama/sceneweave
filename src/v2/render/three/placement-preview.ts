import * as THREE from 'three'
import type { PointMm, PropV2 } from '@sceneweave/core'
import type { PropPlacement3D } from './placement.js'
import type { ResourceTracker } from './resource-tracker.js'

export type PlacementPreview3D = {
  kind: 'prop'
  placement: PropPlacement3D
  sizeMm: PropV2['sizeMm']
  scale?: number
  invalid?: boolean
  /** Tactical footprint in world millimetres, unaffected by the model scale. */
  footprintMm?: { width: number; depth: number }
  parts?: readonly { sizeMm: PropV2['sizeMm']; offsetMm: PointMm; rotationDeg: number }[]
} | {
  kind: 'rectangle'
  startMm: PointMm
  endMm: PointMm
  worldElevationMm: number
  tool: 'room' | 'terrain' | 'water'
  invalid?: boolean
}

const propColors = { ground: '#ffcd87', surface: '#92e0c2', wall: '#ffae93' }
const rectangleColors = { room: '#ffcd87', terrain: '#a5df9b', water: '#8edcef' }
const overlay = { transparent: true, depthWrite: false, toneMapped: false, fog: false }

export function createPlacementPreview(tracker: ResourceTracker) {
  const root = new THREE.Group()
  root.name = 'placement-preview'
  root.visible = false

  const outline = new THREE.LineBasicMaterial({ ...overlay, opacity: 0.95 })
  const volumeMaterial = new THREE.MeshBasicMaterial({ ...overlay, opacity: 0.16 })
  const volumes = new THREE.Group()
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
  const boxEdges = new THREE.EdgesGeometry(boxGeometry)
  function volumeAt(index: number) {
    const existing = volumes.children[index]
    if (existing) return existing
    const box = new THREE.Group()
    box.name = 'placement-volume'
    const volume = new THREE.Mesh(boxGeometry, volumeMaterial)
    const edges = new THREE.LineSegments(boxEdges, outline)
    volume.renderOrder = 4
    edges.renderOrder = 5
    box.add(volume, edges)
    volumes.add(box)
    return box
  }
  const mainVolume = volumeAt(0)

  const footprint = new THREE.Group()
  footprint.name = 'placement-footprint'
  footprint.position.y = 0.018
  const surfaceMaterial = new THREE.MeshBasicMaterial({ ...overlay, opacity: 0.22, side: THREE.DoubleSide })
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), surfaceMaterial)
  const boundary = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(-0.5, 0, 0.5),
    new THREE.Vector3(0.5, 0, 0.5), new THREE.Vector3(0.5, 0, -0.5),
  ]), outline)
  surface.renderOrder = 3
  boundary.renderOrder = 5
  footprint.add(surface, boundary)

  const arrowMaterial = new THREE.MeshBasicMaterial({ ...overlay, opacity: 0.95, side: THREE.DoubleSide })
  const arrow = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-0.16, 0, -0.13), new THREE.Vector3(0, 0, 0.26), new THREE.Vector3(0.16, 0, -0.13),
  ]), arrowMaterial)
  arrow.name = 'placement-heading'
  arrow.renderOrder = 6
  root.add(volumes, footprint, arrow)
  tracker.trackObject(root)

  function update(preview: PlacementPreview3D | null) {
    root.visible = false
    if (!preview) return
    let color: string
    if (preview.kind === 'prop') {
      const { placement, sizeMm, scale = 1, footprintMm, parts } = preview
      const { positionMm: { x, y }, worldElevationMm, rotationDeg = 0 } = placement
      const footprintWidth = (footprintMm?.width ?? sizeMm.width * scale) / 1000
      const footprintDepth = (footprintMm?.depth ?? sizeMm.depth * scale) / 1000
      if (![x, y, worldElevationMm, rotationDeg, footprintWidth, footprintDepth].every(Number.isFinite)
        || Math.min(footprintWidth, footprintDepth) <= 0) return
      root.position.set(x / 1000, worldElevationMm / 1000, y / 1000)
      root.rotation.y = -THREE.MathUtils.degToRad(rotationDeg)
      const volumeCount = Math.max(1, parts?.length ?? 0)
      for (let index = 0; index < volumeCount; index++) {
        const part = parts?.[index]
        const size = part?.sizeMm ?? sizeMm
        const width = size.width * scale / 1000
        const depth = size.depth * scale / 1000
        const height = Math.max(size.height / 1000, 0.025) * scale
        const offsetX = (part?.offsetMm.x ?? 0) * scale / 1000
        const offsetZ = (part?.offsetMm.y ?? 0) * scale / 1000
        const relativeHeading = part?.rotationDeg ?? 0
        if (![width, depth, height, offsetX, offsetZ, relativeHeading].every(Number.isFinite)
          || Math.min(width, depth, height) <= 0) return
        const box = volumeAt(index)
        box.position.set(offsetX, 0, offsetZ)
        box.scale.set(width, height, depth)
        box.rotation.y = -THREE.MathUtils.degToRad(relativeHeading)
        box.visible = true
      }
      for (let index = volumeCount; index < volumes.children.length; index++) volumes.children[index].visible = false
      footprint.scale.set(footprintWidth, 1, footprintDepth)
      arrow.position.copy(mainVolume.position)
      arrow.position.y += mainVolume.scale.y + 0.018
      arrow.scale.set(mainVolume.scale.x, 1, mainVolume.scale.z)
      arrow.rotation.y = mainVolume.rotation.y
      color = propColors[placement.kind]
    } else {
      const { startMm, endMm, worldElevationMm } = preview
      if (![startMm.x, startMm.y, endMm.x, endMm.y, worldElevationMm].every(Number.isFinite)) return
      root.position.set((startMm.x + endMm.x) / 2000, worldElevationMm / 1000, (startMm.y + endMm.y) / 2000)
      root.rotation.y = 0
      const width = Math.abs(endMm.x - startMm.x) / 1000 || 0.16
      const depth = Math.abs(endMm.y - startMm.y) / 1000 || 0.16
      footprint.scale.set(width, 1, depth)
      color = rectangleColors[preview.tool]
    }
    volumes.visible = arrow.visible = preview.kind === 'prop'
    footprint.visible = preview.kind === 'rectangle' || !preview.parts?.length
    for (const material of [outline, volumeMaterial, surfaceMaterial, arrowMaterial]) material.color.set(preview.invalid ? '#ff4646' : color)
    root.visible = true
  }

  return { root, update }
}
