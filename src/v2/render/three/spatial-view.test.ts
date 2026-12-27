import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { addRoomWithSharedWalls, createBlankWorld, filterSceneForAudience, type WorldDocumentV2 } from '@sceneweave/core'
import { compileSpatialQuery, prepareSpatialScene } from '@sceneweave/terrain'
import { changedExcavationBounds, OrbitBoundary, sameSingleFloorPrivacy, spatialEdit } from './spatial-view.js'

const box = (x: number, y: number, end: number, top = end) => [{ x, y }, { x: end, y }, { x: end, y: top }, { x, y: top }]
function mine() {
  const doc = createBlankWorld({ widthMm: 18000, heightMm: 18000 })
  doc.excavations = [{ id: 'tunnel', floorId: 'ground', terrainFloorId: 'ground', visibility: 'public',
    polygonMm: box(2000, 2000, 11000), bottomElevationMm: -6000, clearHeightMm: 4000 }]
  return doc
}
const context = (doc: WorldDocumentV2) => ({
  scene: prepareSpatialScene(filterSceneForAudience(doc, 'gm')), composition: 'world' as const,
})

describe('spatial edit dependencies', () => {
  it('permits a single GM projection upgrade and its undo only within unchanged disclosure boundaries', () => {
    const { scene } = context(mine())
    const single = { scene, composition: 'single' as const }
    const active = scene.floors[0]
    const before = { ...active, excavations: [] }
    expect(sameSingleFloorPrivacy(before, active, undefined, single)).toBe(true)
    expect(sameSingleFloorPrivacy(active, before, single)).toBe(true)
    expect(sameSingleFloorPrivacy(before, { ...active, audience: 'player' }, undefined, single)).toBe(false)
    expect(sameSingleFloorPrivacy(before, { ...active, sourceId: 'different' }, undefined, single)).toBe(false)
    expect(sameSingleFloorPrivacy(before, active, undefined, { scene, composition: 'world' })).toBe(false)
    expect(sameSingleFloorPrivacy(before, active, undefined,
      { ...single, scene: { ...scene, floors: [active, active] } })).toBe(false)
    const masked = { ...active, privacyMasks: [{ id: 'hidden', floorId: active.floor.id, outerMm: box(0, 0, 1200), holesMm: [] }] }
    expect(sameSingleFloorPrivacy(masked, masked, undefined, single)).toBe(false)
  })

  it('keeps remote architecture on a local cut, including undo, but never a touched footing or host transition', () => {
    const { doc } = addRoomWithSharedWalls(mine(), { floorId: 'ground', name: 'House', polygonMm: box(14500, 14500, 17500),
      elevationMm: 0, wallStyle: 'plaster-timber' })
    const cut = doc.excavations![0]
    const initial = context(doc)
    const deeper = context({ ...doc, excavations: [{ ...cut, clearHeightMm: 4400 }] })
    expect(spatialEdit(initial, deeper, 'ground')).toBe('terrain')
    expect(spatialEdit(deeper, initial, 'ground')).toBe('terrain')
    for (const end of [14100, 16000]) {
      const near = context({ ...doc, excavations: [{ ...cut, polygonMm: box(2000, 2000, end) }] })
      expect(spatialEdit(initial, near, 'ground')).toBeUndefined()
      expect(spatialEdit(near, initial, 'ground')).toBeUndefined()
    }
    const plain = context({ ...doc, excavations: [] })
    expect(spatialEdit(initial, plain, 'ground')).toBeUndefined()
    expect(spatialEdit(plain, initial, 'ground')).toBeUndefined()
  })

  it('recognises intersecting light anchors and path width, including the previous footprint', () => {
    const doc = mine()
    doc.paths = [{ id: 'road', floorId: 'ground', kind: 'road', visibility: 'public',
      centerlineMm: [{ x: 15500, y: 1000 }, { x: 15500, y: 17000 }], widthMm: 1200, elevationMm: 0, material: 'stone-floor' }]
    doc.lights = [{ id: 'lamp', floorId: 'ground', positionMm: { x: 8000, y: 16200 },
      elevationMm: 500, color: '#ff8800', radiusMm: 1000, intensity: 1, visibility: 'public' }]
    const initial = context(doc)
    const move = (polygonMm: ReturnType<typeof box>) => context({ ...doc, excavations: [{ ...doc.excavations![0], polygonMm }] })
    expect(spatialEdit(initial, move(box(1000, 1000, 8000)), 'ground')).toBe('terrain')
    for (const near of [move(box(14000, 13000, 15000)), move(box(7000, 15000, 9000, 16500))]) {
      expect(spatialEdit(initial, near, 'ground')).toBeUndefined()
      expect(spatialEdit(near, initial, 'ground')).toBeUndefined()
    }
  })

  it('rechecks props where either tunnel outline opens through the surface', () => {
    const doc = mine()
    doc.props = [{ id: 'lamp', floorId: 'ground', category: 'lantern', name: 'Lamp', positionMm: { x: 8000, y: 8000 },
      rotationDeg: 0, elevationMm: 0, sizeMm: { width: 300, depth: 300, height: 800 }, layer: 'object', visibility: 'public' }]
    const cut = { ...doc.excavations![0], clearHeightMm: 7000 }
    const opened = context({ ...doc, excavations: [cut] })
    const remote = context({ ...doc, excavations: [{ ...cut, polygonMm: box(13000, 13000, 16000) }] })
    expect(spatialEdit(context(doc), remote, 'ground')).toBe('terrain')
    expect(spatialEdit(opened, remote, 'ground')).toBeUndefined()
    expect(spatialEdit(remote, opened, 'ground')).toBeUndefined()
  })

  it('limits sibling rain updates to both cut footprints except on host activation or removal', () => {
    const doc = mine()
    const view = context(doc).scene.floors[0]
    const moved = context({ ...doc, excavations: [{ ...doc.excavations![0], polygonMm: box(13000, 13000, 16000) }] }).scene.floors[0]
    const empty = context({ ...doc, excavations: [] }).scene.floors[0]
    const bounds = changedExcavationBounds(view, moved)!
    expect(bounds.some(b => b.containsPoint(new Vector3(2, 21, 2)))).toBe(true)
    expect(bounds.some(b => b.containsPoint(new Vector3(16.1, -4, 16.1)))).toBe(true)
    expect(bounds.some(b => b.containsPoint(new Vector3(12, 0, 12)))).toBe(false)
    expect(changedExcavationBounds(view, empty)).toBeUndefined()
    expect(changedExcavationBounds(empty, moved)).toBeUndefined()
  })

  it('includes the old and new outline when a tunnel can change the underside of another storey', () => {
    const doc = mine()
    doc.floors.push({ ...doc.floors[0], id: 'upper', index: 1, elevationMm: 300, terrainDomain: 'patches' })
    doc.terrainAreas = [{ id: 'patch', floorId: 'upper', polygonMm: box(4000, 4000, 8000), material: 'ground-loam',
      kind: 'ground', priority: 1, elevationMm: 300, groundSupport: { mode: 'auto' }, visibility: 'public' }]
    const initial = context(doc)
    const remote = context({ ...doc, excavations: [{ ...doc.excavations![0], polygonMm: box(12000, 12000, 17000) }] })
    const open = context({ ...doc, excavations: [] })
    expect(spatialEdit(initial, remote, 'ground')).toBeUndefined()
    expect(spatialEdit(remote, initial, 'ground')).toBeUndefined()
    expect(spatialEdit(remote, open, 'ground')).toBe('terrain')
    expect(spatialEdit(open, remote, 'ground')).toBe('terrain')
  })
})

describe('orbit camera inside terrain', () => {
  const query = compileSpatialQuery(context(mine()).scene)
  it('does not tunnel through a roof on a fast zoom and allows an explicit cut to the interior', () => {
    const boundary = new OrbitBoundary()
    const eye = new Vector3(6, 5, 6), target = new Vector3(7, -4, 7)
    boundary.remember(eye, target)
    eye.y = -4
    boundary.constrain(eye, target, query, 0)
    expect(eye.y).toBeCloseTo(.102, 3)
    eye.y = -4
    boundary.remember(eye, target)
    boundary.constrain(eye, target, query, 0)
    expect(eye.y).toBe(-4)
    eye.y = -.7
    boundary.constrain(eye, target, query, 0)
    expect(eye.y).toBeCloseTo(-2.102, 3)
  })

  it('slides along rock with eye clearance, leaving headroom underneath an overhang', () => {
    const boundary = new OrbitBoundary()
    const eye = new Vector3(10.4, -3, 5), target = new Vector3(8, -1, 7)
    boundary.remember(eye, target)
    eye.set(11.4, -3, 6)
    boundary.constrain(eye, target, query, 0)
    expect(eye.x).toBeCloseTo(10.9, 2)
    expect(eye.z).toBeCloseTo(6)
    expect(eye.y).toBe(-3)
    eye.x = 10
    boundary.constrain(eye, target, query, 0)
    expect(eye.x).toBeCloseTo(10)
  })

  it('softens outward motion only, limits near-ground pullback and allows a distant elevated overview', () => {
    const boundary = new OrbitBoundary()
    const eye = new Vector3(.5, 2, 7), target = new Vector3(9, 2, 9)
    boundary.remember(eye, target)
    eye.x = .25
    boundary.constrain(eye, target, query, 0)
    expect(eye.x).toBeGreaterThan(.25)
    eye.x = 1
    boundary.constrain(eye, target, query, 0)
    expect(eye.x).toBe(1)
    eye.x = -30
    boundary.constrain(eye, target, query, 0)
    expect(eye.x).toBe(0)
    eye.set(-20, 30, 20)
    boundary.constrain(eye, target, query, 0)
    expect(eye.x).toBe(-20)
  })
})

it('orbits through a full turn around a map-edge target below the surface', () => {
  const query = compileSpatialQuery(context(mine()).scene)
  const boundary = new OrbitBoundary()
  const target = new Vector3(0, -8, 9)
  const eye = new Vector3(-2, -9, 9)
  boundary.remember(eye, target)
  for (let step = 1; step <= 72; step++) {
    const angle = step * Math.PI / 36
    eye.set(-2 * Math.cos(angle), -9, 9 + 2 * Math.sin(angle))
    const expected = eye.clone()
    boundary.constrain(eye, target, query, 0, true)
    expect(eye.distanceTo(expected)).toBeLessThan(1e-6)
  }
})
