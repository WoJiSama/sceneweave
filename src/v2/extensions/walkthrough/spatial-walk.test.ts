import { describe, expect, it, vi } from 'vitest'
import * as three from 'three'
import {
  createBlankWorld, filterSceneForAudience, WorldStore, type SpatialQueryV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { compileSpatialQuery, encodeHeightfieldRle, prepareSpatialScene } from '@sceneweave/terrain'
import { mount3d, resetExplored } from './layer3d.js'
import { walkthroughSchema } from './model.js'
import { cameraReach, resolveArrival, resolveSpatialMove, spatialSpawn, walkBounds } from './spatial-motion.js'
import { spatialSight } from './spatial-sight.js'

const point = (x: number, y: number, elevationMm: number) => ({ x, y, elevationMm })
const rect = (x: number, y: number, x1: number, y1: number) => [{ x, y }, { x: x1, y }, { x: x1, y: y1 }, { x, y: y1 }]
const move = (moveX: number, moveZ = 0, jump = false) => ({ moveX, moveZ, jump })
const walk = (q: SpatialQueryV2, x: number, z: number, y: number, moveX: number, moveZ = 0, duration = 1) => {
  let body = resolveArrival(q, point(x * 1000, z * 1000, y * 1000))!
  expect(body).toBeDefined()
  const ticks = Math.ceil(60 * duration)
  for (let i = 0; i < ticks; i++) body = resolveSpatialMove(body, move(moveX, moveZ), duration / ticks, q)
  return body
}
function world() { return createBlankWorld({ widthMm: 16000, heightMm: 12000 }) }
function scene(doc: WorldDocumentV2) { return prepareSpatialScene(filterSceneForAudience(doc, 'player')) }
function query(doc: WorldDocumentV2) { return compileSpatialQuery(scene(doc)) }
function shortTreads() {
  const doc = world()
  doc.paths.push({ id: 'flight', kind: 'stairs', floorId: 'ground', centerlineMm: [{ x: 2000, y: 5000 }, { x: 7400, y: 5000 }],
    elevationMm: 0, fromElevationMm: 0, toElevationMm: 3500, widthMm: 3000, stepCount: 19,
    visibility: 'public', material: 'path-cobble' })
  return doc
}
function cave() {
  const doc = world()
  doc.environment.globalWaterLevelMm = 1250
  doc.floors[0].heightfield = { cols: 17, rows: 13, originMm: { x: 0, y: 0 }, cellSizeMm: 1000, rleMm: [221, 8000] }
  doc.excavations = [{ id: 'passage', terrainFloorId: 'ground', floorId: 'ground', bottomElevationMm: 0, clearHeightMm: 2100,
    polygonMm: rect(1000, 2000, 9400, 10000), visibility: 'public' }]
  return doc
}
function floating() {
  const doc = world()
  doc.floors.push({ ...doc.floors[0], id: 'air', index: 1, elevationMm: 18000, terrainDomain: 'patches' })
  doc.terrainAreas.push({ id: 'island', floorId: 'air', kind: 'ground', priority: 0, elevationMm: 18000,
    polygonMm: rect(2000, 2000, 10000, 10000), material: 'ground-rock', visibility: 'public',
    groundSupport: { mode: 'flat', depthMm: 5000 } })
  return doc
}

describe('spatial walkthrough', () => {
  it('uses a real lower support, slides along a thin wall and checks the entire capsule on arrival', () => {
    const store = new WorldStore(world())
    store.addWall({ floorId: 'ground', startMm: { x: 4000, y: 100 }, endMm: { x: 4000, y: 11900 }, thicknessMm: 50 })
    const q = query(store.getSnapshot())
    expect(resolveArrival(q, point(3800, 3000, 0))).toBeUndefined()
    expect(resolveArrival(q, point(1000, 3000, 455))).toBeUndefined()
    expect(resolveArrival(q, point(1000, 3000, 400))?.y).toBe(0)
    const body = walk(q, 2, 3, 0, 1, 1)
    expect(body.x).toBeCloseTo(4 - .025 - .36, 2)
    expect(body.z).toBeCloseTo(3 + 5.5 / Math.SQRT2, 2)
  })

  it('follows a ramp, a stairway and a rising, triangulated ground surface without moving to another floor', () => {
    for (const kind of ['ramp', 'stairs'] as const) {
      const doc = world()
      doc.paths = [{ id: 'up', kind, floorId: 'ground', centerlineMm: [{ x: 2000, y: 5000 }, { x: 8000, y: 5000 }],
        elevationMm: 0, fromElevationMm: 0, toElevationMm: 1500, widthMm: 1700, stepCount: 8,
        visibility: 'public', material: 'path-cobble' }]
      const body = walk(query(doc), 1.75, 5, 0, 1)
      expect(body.x, kind).toBeCloseTo(7.25, 1)
      expect(body.y, kind).toBeGreaterThan(1.2)
    }
    const doc = world()
    doc.floors[0].heightfield = { cols: 17, rows: 13, originMm: { x: 0, y: 0 }, cellSizeMm: 1000,
      rleMm: encodeHeightfieldRle(Array.from({ length: 221 }, (_, i) => i % 17 * 400)) }
    const body = walk(query(doc), 2, 5, .8, 1)
    expect(body.x).toBeCloseTo(7.5, 2)
    expect(body.y).toBeCloseTo(3, 2)
  })

  it('walks through the half-flooded cave, limits jumps at the ceiling and keeps a camera inside it', () => {
    const q = query(cave())
    expect(q.mediumAt(point(4000, 4000, 600))).toBe('water')
    expect(spatialSpawn(q, { x: 4, y: .5, z: 5 }, 0)?.y).toBe(0)
    const body = walk(q, 5, 5, 0, 1)
    expect(body.y).toBe(0)
    expect(body.x).toBeCloseTo(9.04, 2)
    const jump = resolveSpatialMove(body, move(0, 0, true), .08, q)
    expect(jump.y).toBeGreaterThan(.25)
    expect(jump.y).toBeLessThanOrEqual(.4001)
    const reach = cameraReach(q, { x: 5, y: 1.2, z: 5 }, { x: 0, y: 1, z: 0 }, .05, 1.6, 54)
    expect(reach).toBeGreaterThan(.6)
    expect(reach).toBeLessThan(.9)
  })

  it('climbs treads shorter than a foot radius at different frame rates', () => {
    const q = query(shortTreads())
    for (const fps of [30, 60, 120]) {
      let body = resolveArrival(q, point(1750, 5000, 0))!
      for (let i = 0; i < fps; i++) body = resolveSpatialMove(body, move(1), 1 / fps, q)
      expect(body.x).toBeCloseTo(7.25)
      expect(body.y).toBeCloseTo(3.5)
      expect(body.grounded).toBe(true)
    }
  })

  it('keeps headroom under a low deck and blocks the side of a second flight', () => {
    const ceiling = shortTreads()
    ceiling.paths.push({ ...ceiling.paths[0], id: 'overhead', kind: 'bridge', elevationMm: 2400,
      fromElevationMm: 2400, toElevationMm: 2400 })
    const body = walk(query(ceiling), 1.75, 5, 0, 1)
    expect(body.y).toBeGreaterThan(.35)
    expect(body.y + 1.7).toBeLessThanOrEqual(2.3)
    const crossing = shortTreads()
    crossing.paths.push({ ...crossing.paths[0], id: 'crossing', widthMm: 1000,
      centerlineMm: [{ x: 4500, y: 3500 }, { x: 4500, y: 6500 }], fromElevationMm: 2000, toElevationMm: 2500 })
    expect(walk(query(crossing), 1.75, 5, 0, 1).x).toBeLessThanOrEqual(3.641)
  })

  it('stops at a player mask and slides along a thin wall during a diagonal climb', () => {
    const doc = shortTreads()
    doc.privacyMasks.push({ id: 'privacy', floorId: 'ground', polygonMm: rect(4000, 2500, 4050, 7500),
      bottomElevationMm: 0, topElevationMm: 6000, preservePublicRooms: false })
    const store = new WorldStore(shortTreads())
    store.addWall({ floorId: 'ground', startMm: { x: 4025, y: 2500 }, endMm: { x: 4025, y: 7500 }, thicknessMm: 50 })
    for (const q of [query(doc), query(store.getSnapshot())]) {
      const body = walk(q, 1.75, 5, 0, 1, .15)
      expect(body.x).toBeLessThanOrEqual(3.641)
      expect(body.x).toBeGreaterThan(3.46)
      expect(body.z).toBeGreaterThan(5.7)
    }
  })

  it('does not walk off the island or out of bounds and loses speed smoothly near the edge', () => {
    const q = query(floating())
    const above = walk(q, 7, 5, 18, 1)
    expect(above.x).toBeGreaterThan(9)
    expect(above.x).toBeLessThanOrEqual(10)
    expect(above.y).toBe(18)
    const below = walk(q, 7, 5, 0, 1)
    expect(below.x).toBeCloseTo(12.5, 2)
    expect(below.y).toBe(0)
    const edge = walk(q, 15.2, 5, 0, 1, 0, .05)
    expect(edge.x).toBeGreaterThan(15.2)
    expect(edge.x).toBeLessThan(15.4)
    expect(walk(q, 15.2, 5, 0, 1).x).toBeCloseTo(15.64, 2)
    const retreat = resolveSpatialMove(edge, move(-1), .05, q)
    expect(retreat.x).toBeCloseTo(edge.x - .275, 2)
    const arm = cameraReach(q, { x: 15.2, y: 1.2, z: 5 }, { x: 1, y: 0, z: 0 }, .05, 1.6, 54)
    expect(arm).toBeLessThan(.8)
  })

  it('crosses joined sealed interiors, blocks the outer shell but preserves sight through it', () => {
    const doc = world()
    doc.environment.globalWaterLevelMm = 6000
    doc.enclosures = [5000, 8000].map(x => ({ id: 'glass-' + x, floorId: 'ground', baseElevationMm: 0,
      rotationDeg: 0, centerMm: { x, y: 5000 }, shape: { kind: 'glass-pavilion', widthMm: 4000, depthMm: 5000, heightMm: 3500 },
      frame: 'minimal', visibility: 'public', sealMedium: true }))
    const q = query(doc)
    const body = walk(q, 5, 5, 0, 1)
    expect(body.x).toBeCloseTo(9.64, 2)
    expect(resolveArrival(q, point(9900, 5000, 0))).toBeUndefined()
    expect(q.traceSegment(point(7000, 5000, 1500), point(12000, 5000, 1500), 'sight')).toBeUndefined()
    expect(cameraReach(q, { x: 8, y: 1.2, z: 5 }, { x: 1, y: 0, z: 0 }, .05, 1.6, 54)).toBeLessThan(2)
  })

  it('blocks movement and fog-of-war rays at an elevated player mask, leaving the floor below visible', () => {
    const doc = floating()
    doc.privacyMasks.push({ id: 'privacy', floorId: 'ground', polygonMm: rect(6000, 200, 6100, 11800),
      bottomElevationMm: 16000, topElevationMm: 24000, preservePublicRooms: false })
    const q = query(doc)
    expect(walk(q, 4, 5, 18, 1).x).toBeCloseTo(5.64, 2)
    expect(walk(q, 4, 5, 0, 1).x).toBeCloseTo(9.5, 2)
    const sight = (viewerY: number) => spatialSight(q, { bounds: walkBounds(q), resolution: 16, radiusM: 8,
      viewerX: 4, viewerY, viewerZ: 5 })
    const upper = sight(18)
    const trace = vi.spyOn(q, 'traceSegment')
    expect(upper.advance(8)).toBeUndefined()
    expect(trace).toHaveBeenCalledTimes(8)
    const index = 6 * 16 + 8
    expect(upper.advance(192)?.visible[index]).toBe(0)
    expect(sight(0).advance(192)?.visible[index]).toBe(255)
  })

  it('applies a public arrival once per revision and rejects an inaccessible target during a walk', () => {
    const projected = scene(floating()), q = compileSpatialQuery(projected)
    const view = projected.floors[0]
    const camera = new three.PerspectiveCamera(43, 1, .05, 300)
    const controls = { enabled: true, target: new three.Vector3(8, 0, 5) }
    camera.position.set(8, 8, 10)
    camera.lookAt(controls.target)
    const win = new EventTarget()
    const canvas = Object.assign(new EventTarget(), { ownerDocument: { defaultView: win } })
    let revision = 1, arrival = point(4000, 5000, 0)
    const layer = mount3d({ three, controls, camera, view, scene: new three.Scene(), renderer: { domElement: canvas as unknown as HTMLCanvasElement },
      getSpatialQuery: () => q, getArrivalFeetMm: () => arrival, getArrivalRevision: () => revision,
      state: walkthroughSchema.parse({ cameraMode: 'first', headBob: false }) })
    try {
      expect(camera.position.toArray()).toEqual([4, 1.55, 5])
      arrival = point(4000, 5000, 18000)
      layer.update(.03, .03)
      expect(camera.position.y).toBe(1.55)
      revision++
      layer.update(.03, .06)
      expect(camera.position.y).toBe(19.55)
      arrival = point(15000, 5000, 18000)
      revision++
      layer.update(.03, .09)
      expect(camera.position.toArray()).toEqual([4, 19.55, 5])
    } finally {
      layer.dispose()
    }
    expect(controls.enabled).toBe(true)
  })

  it('reuses idle camera collision results, invalidates on resize and immediately clears exploration between ray batches', () => {
    const projected = scene(floating()), q = compileSpatialQuery(projected), view = projected.floors[0]
    const camera = new three.PerspectiveCamera(43, 1, .05, 300)
    const controls = { enabled: true, target: new three.Vector3(6, 0, 5) }
    camera.position.set(6, 8, 10)
    camera.lookAt(controls.target)
    const canvas = Object.assign(new EventTarget(), { ownerDocument: { defaultView: new EventTarget() } })
    const sweep = vi.spyOn(q, 'sweepCapsule')
    const stage = new three.Scene()
    const layer = mount3d({ three, controls, camera, view, scene: stage, renderer: { domElement: canvas as unknown as HTMLCanvasElement },
      getSpatialQuery: () => q, getArrivalFeetMm: () => point(6000, 5000, 0),
      state: walkthroughSchema.parse({ cameraMode: 'third', fowEnabled: true, blockSight: true }) })
    try {
      const count = sweep.mock.calls.length
      expect(count).toBeGreaterThan(0)
      for (let i = 1; i <= 20; i++) layer.update(.03, i * .03)
      expect(sweep).toHaveBeenCalledTimes(count)
      camera.aspect = 2
      layer.update(.03, .63)
      expect(sweep).toHaveBeenCalledTimes(count + 1)
      const plane = stage.getObjectByName('walkthrough-fog')!.children[0] as three.Mesh<three.BufferGeometry, three.ShaderMaterial>
      const rgba = plane.material.uniforms.sight.value.image.data as Uint8Array
      expect(rgba.some((n, i) => i % 4 === 1 && n > 0)).toBe(true)
      resetExplored(view)
      expect(rgba.every(n => !n)).toBe(true)
      expect(sweep).toHaveBeenCalledTimes(count + 1)
    } finally { layer.dispose() }
    expect(stage.children).toEqual([])
  })
})
