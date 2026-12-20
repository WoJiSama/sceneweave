import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera } from 'three'
import { expect, it } from 'vitest'
import { visibleBuildingAnchors } from './building-anchors.js'

it('restricts 3D drag buttons to the room and removes them behind opaque visible geometry', () => {
  const root = new Group()
  const camera = new PerspectiveCamera(50, 1, .1, 30)
  camera.position.z = 10
  const attachment = new Group()
  attachment.userData.pickTarget = {
    id: 'box', kind: 'buildingAttachment', roomId: 'r', elevationMm: 0, grabPositionMm: { x: 0, y: 0 },
  }
  const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial())
  attachment.add(box)
  const pole = box.clone()
  pole.userData.pickTarget = attachment.userData.pickTarget
  pole.position.z = 1
  root.add(attachment, pole)
  const present = () => visibleBuildingAnchors(root, camera, 'r').has('box')
  expect(present()).toBe(true)
  expect(visibleBuildingAnchors(root, camera, 'next-door').size).toBe(0)
  const wall = new Mesh(new BoxGeometry(3, 3, .3), new MeshStandardMaterial())
  wall.position.z = 3
  root.add(wall)
  expect(present()).toBe(false)
  wall.visible = false
  expect(present()).toBe(true)
  wall.visible = true
  wall.material.transparent = true
  wall.material.opacity = .25
  expect(present()).toBe(true)
  wall.material.opacity = 1
  wall.position.z = -1
  expect(present()).toBe(true)
  camera.position.z = -5
  camera.lookAt(0, 0, 0)
  expect(present()).toBe(false)
  wall.visible = false
  attachment.visible = pole.visible = false
  expect(present()).toBe(false)
  box.geometry.dispose()
  box.material.dispose()
  wall.geometry.dispose()
  wall.material.dispose()
})
