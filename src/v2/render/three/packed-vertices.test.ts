import * as THREE from 'three'
import { expect, it } from 'vitest'
import { setGeometryBounds } from './geometry-bounds.js'
import { copyOffsetIndices, packedAttribute, writeTransform } from './packed-vertices.js'
import { copyWallVertices } from './wall-region-batches.js'

const transforms = {
  identity: new THREE.Matrix4(),
  translated: new THREE.Matrix4().makeTranslation(1_000_000, -0.125, -2_500_000),
  mirrored: new THREE.Matrix4().makeScale(-2.75, .3, .001),
  yaw: new THREE.Matrix4().makeRotationY(.875).scale(new THREE.Vector3(3, .5, 2)).setPosition(-1.3, 0, 8.1),
  negativeZero: new THREE.Matrix4().makeScale(-1, 1, -1).setPosition(-0, -0, -0),
  shear: new THREE.Matrix4().makeShear(.05, -.4, .7, 1, .1, .35),
  singular: new THREE.Matrix4().makeScale(0, .23, 1.4),
  perspective: new THREE.Matrix4().makePerspective(-.5, .75, .5, -.75, .1, 1200),
}

it.each(Object.entries(transforms))('matches Three float bytes on both batch paths for %s', (_name, matrix) => {
  const source = new THREE.BufferGeometry()
  source.setAttribute('position', new THREE.Float32BufferAttribute([-0, 0, -3, 9.1, -20, .25, 1e-13, -1e20, 2, -8, -5, -1], 3))
  source.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 0, -0, -1, 0, 1, 2, -3, .31, .25, -.133], 3))
  const reference = source.clone().applyMatrix4(matrix)
  const target = new THREE.BufferGeometry()
  for (const name of ['position', 'normal']) target.setAttribute(name, new THREE.BufferAttribute(new Float32Array(18).fill(-31), 3))
  for (const wall of [false, true]) {
    for (const a of Object.values(target.attributes)) a.array.fill(-31)
    if (wall) expect(copyWallVertices(source, matrix, target, 1)).toBe(5)
    else writeTransform(target, 1, source, matrix)
    for (const name of ['position', 'normal']) {
      const expected = new Float32Array(18).fill(-31)
      expected.set(reference.attributes[name].array, 3)
      expect(new Uint8Array(target.attributes[name].array.buffer)).toEqual(new Uint8Array(expected.buffer))
    }
  }
})

it('keeps float bounds exact and leaves empty or malformed geometry to Three', () => {
  const positions = new Float32Array([4, 8, 13, -1, -0, 2, 8.6, -71.3, 5, 2, 4, 90.1])
  const source = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3))
  source.computeBoundingBox()
  source.computeBoundingSphere()
  for (const box of [undefined, source.boundingBox!]) {
    const geometry = new THREE.BufferGeometry()
    setGeometryBounds(geometry, positions, box)
    expect(geometry.boundingBox).toEqual(source.boundingBox)
    expect(geometry.boundingSphere).toEqual(source.boundingSphere)
  }
  const empty = new THREE.BufferGeometry()
  setGeometryBounds(empty, new Float32Array())
  expect(empty.boundingBox).toBeNull()
  setGeometryBounds(empty, new Float32Array([0, Infinity, 1]))
  expect(empty.boundingSphere).toBeNull()
})

it('rejects mismatched, normalized, packed integer and interleaved float channels', () => {
  const position = new THREE.Float32BufferAttribute([0, 0, 0], 3)
  expect(packedAttribute(position, 3, 1)).toBe(true)
  expect(packedAttribute(position, 3, 2)).toBe(false)
  expect(packedAttribute(position, 2)).toBe(false)
  position.normalized = true
  expect(packedAttribute(position, 3)).toBe(false)
  expect(packedAttribute(new THREE.Uint16BufferAttribute([0, 0, 0], 3), 3)).toBe(false)
  const interleaved = new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(new Float32Array(5), 5), 3, 0)
  expect(packedAttribute(interleaved, 3)).toBe(false)
})

it('offsets standard indices and retains the accessor for custom and normalized attributes', () => {
  const custom = new THREE.Uint16BufferAttribute([0, 1, 2], 1)
  custom.getX = i => 2 - i
  for (const source of [new THREE.Uint32BufferAttribute([10, 25, 40], 1), custom,
    new THREE.Uint16BufferAttribute([10, 0, 25, 0, 40, 0], 2), new THREE.Uint8BufferAttribute([0, 255, 0], 1, true)]) {
    const target = new Uint32Array(5)
    expect(copyOffsetIndices(target, 1, source, 65_535)).toBe(4)
    expect([...target]).toEqual([0, ...[0, 1, 2].map(i => source.getX(i) + 65_535), 0])
  }
})
