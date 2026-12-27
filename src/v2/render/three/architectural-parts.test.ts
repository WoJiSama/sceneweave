import { describe, expect, it, vi } from 'vitest'
import { BoxGeometry, BufferGeometry, Group, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3 } from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { architecturalBox, assembleArchitecture, boxShape } from './architectural-parts.js'
import { BeveledWindowTrim, BuildingPieces } from './building-detail-meshes.js'
import { ResourceTracker } from './resource-tracker.js'

describe('local architecture templates', () => {
  it('keeps the exact face order, translation rounding and normals of tilted and diagonal beams', () => {
    const size: [number, number, number] = [.02300000031, 8.123456789, 1 / 11]
    const at: [number, number, number] = [-1.7320508, .1, -245.78975]
    const beam = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(4, -6, 1).normalize())
    for (const rotation of [undefined, new Matrix4().makeRotationZ(-Math.PI / 4),
      new Matrix4().makeRotationY(Math.PI), new Matrix4().makeRotationFromQuaternion(beam)]) {
      const source = new BoxGeometry(...size)
      if (rotation) source.applyMatrix4(rotation)
      source.translate(...at)
      const shape = boxShape(size, rotation)
      const actual = assembleArchitecture([{ shape, at }])!
      // Corner masonry can edit its private positions in place.
      shape.vertices.fill(99)
      expect(boxShape(size, rotation).vertices[0]).not.toBe(99)
      for (const key of ['position', 'normal', 'uv']) expect(actual.attributes[key].array).toEqual(source.attributes[key].array)
      expect(actual.index!.array).toEqual(source.index!.array)
      source.computeBoundingBox()
      source.computeBoundingSphere()
      expect(actual.boundingBox).toEqual(source.boundingBox)
      expect(actual.boundingSphere).toEqual(source.boundingSphere)
      source.dispose()
      actual.dispose()
    }
  })

  it('keeps every original triangle, normal and UV seam on tilted bevels and rotated tower blocks', () => {
    const tracker = new ResourceTracker()
    const size: [number, number, number] = [.12826, .179312, .155]
    const a: [number, number, number] = [2.734, .28, -.015]
    const b: [number, number, number] = [-3.8, 1.187, 1.09]
    const first = architecturalBox(tracker, size, a, -.31, 'x', .018)
    const next = architecturalBox(tracker, size, b, -.31, 'x', .018)
    const tower = architecturalBox(tracker, size, b, -.31, 'y')
    expect(first.shape).toBe(next.shape)
    expect(first.shape).not.toBe(architecturalBox(tracker, size, a, -.31, 'x', .017).shape)
    expect(first.shape).not.toBe(architecturalBox(new ResourceTracker(), size, a, -.31, 'x', .018).shape)
    const actual = assembleArchitecture([first, next, tower])!
    expect(actual.getAttribute('position').count).toBeLessThan(actual.index!.count / 2)
    const flat = actual.toNonIndexed()
    const originals = [a, b].map(position => new RoundedBoxGeometry(...size, 1, .018).rotateX(-.31).translate(...position))
    const block = new BoxGeometry(...size).rotateY(-.31).translate(...b).toNonIndexed()
    for (const attr of ['position', 'normal', 'uv']) {
      const source = [...originals, block].flatMap(g => Array.from(g.getAttribute(attr).array))
      expect(Array.from(flat.getAttribute(attr).array)).toEqual(source)
    }
    for (const geometry of [...originals, block, actual, flat]) geometry.dispose()
  })

  it('keeps mirrored and exported tiers independent and releases each mounted buffer exactly once', () => {
    const tracker = new ResourceTracker(), material = tracker.trackMaterial(new MeshStandardMaterial())
    const mount = (mirror: boolean) => {
      const pieces = new BuildingPieces(tracker, () => {})
      pieces.box('facade-window-frame', material, [.09, 1.12, .08], [1, 0, .1])
      const group = new Group()
      pieces.mount(group, mirror)
      return group.children[0] as BeveledWindowTrim
    }
    const a = mount(true), b = mount(false)
    expect(a.geometry).not.toBe(b.geometry)
    expect(a.geometry.attributes.position.getX(0)).toBe(-b.geometry.attributes.position.getX(0))
    expect(a.geometry.index!.getX(1)).toBe(b.geometry.index!.getX(2))
    expect(a.clone().geometry).toBe(a.plainGeometry)
    expect(a.plainGeometry).not.toBe(b.plainGeometry)
    const dispose = [a.geometry, a.plainGeometry!, b.geometry, b.plainGeometry!].map(g => vi.spyOn(g, 'dispose'))
    tracker.disposeAll()
    expect(dispose.every(d => d.mock.calls.length === 1)).toBe(true)
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
  })

  it('separates bevelled, flat and glazed profiles even when the outlines coincide', () => {
    const tracker = new ResourceTracker(), material = tracker.trackMaterial(new MeshStandardMaterial())
    const ring: [number, number][] = [[.2, .2], [.9, .2], [.84, .56], [.26, .56]]
    const mount = (name: string, z: number, bevel: boolean) => {
      const pieces = new BuildingPieces(tracker, bevel ? () => {} : undefined)
      pieces.prism(name, material, ring, z, .162)
      const group = new Group()
      pieces.mount(group)
      return (group.children[0] as Mesh<BufferGeometry>).geometry
    }
    const near = mount('facade-stone-arch-voussoir', .2, true)
    const simple = mount('facade-stone-arch-voussoir', .2, false)
    const glass = mount('facade-stone-arch-glass', .2, false)
    const moved = mount('facade-stone-arch-glass', .3, false)
    expect(near.index!.count).toBeGreaterThan(simple.index!.count)
    expect(simple.attributes.position.array).toEqual(glass.attributes.position.array)
    expect(simple.attributes.uv.array).not.toEqual(glass.attributes.uv.array)
    expect(moved.attributes.position.getZ(0) - glass.attributes.position.getZ(0)).toBeCloseTo(.1)
    tracker.disposeAll()
  })

  it('promotes indices before a large course of masonry overflows 16 bits', () => {
    const tracker = new ResourceTracker()
    const box = architecturalBox(tracker, [1, .15, .08], [0, 0, 0], 0, 'y')
    const wall = assembleArchitecture(Array.from({ length: 2731 }, () => box))!
    expect(wall.index!.array).toBeInstanceOf(Uint32Array)
    expect(wall.index!.getX(wall.index!.count - 2)).toBe(2731 * 24 - 1)
    wall.dispose()
  })
})
