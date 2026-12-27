import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { expect, it } from 'vitest'
import {
  createBlankWorld, createCyberpunkHubStarter, filterWorldForAudience, measureFluidCenterlineMm, pointInPolygonMm, pointInResolvedMask,
  type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { generateProceduralWorld } from '@sceneweave/generators'
import { importProjectArchiveV2 } from '@sceneweave/storage'
import { createTerrainProvider, encodeHeightfieldRle, getFluidSurfaceElevationMm, measureFluidBridgeDeckMm } from '@sceneweave/terrain'
import { frameWaterside } from './waterside-framing.js'

const showcase = new URL('../../../../public/assets/home-scenes/projects/wilderness.sceneweave2.zip', import.meta.url)

function setup(view: WorldViewV2, aspect: number) {
  const camera = new THREE.PerspectiveCamera(40, aspect, 0.05, 600)
  const framing = frameWaterside(view, camera)!
  expect(framing).toBeDefined()
  camera.position.copy(framing.center).addScaledVector(framing.direction, framing.distance)
  camera.lookAt(framing.center)
  camera.updateMatrixWorld()
  return { camera, ...framing }
}

function inFrame(point: THREE.Vector3, camera: THREE.PerspectiveCamera, margin = 0.98) {
  const { x, y, z } = point.clone().project(camera)
  return Math.abs(x) < margin && Math.abs(y) < margin && Math.abs(z) < 1
}

function waterSamples(view: WorldViewV2) {
  const water = view.terrainAreas.find(area => area.kind === 'water')!
  const surface = getFluidSurfaceElevationMm(view, water) / 1000
  return measureFluidCenterlineMm(water.fluid?.centerlineMm ?? []).flatMap(span => {
    const { startMm, endMm } = span
    const samples = Math.ceil(span.lengthMm / 300)
    return Array.from({ length: samples }, (_, i) => {
      const t = (i + 0.5) / samples
      return new THREE.Vector3(THREE.MathUtils.lerp(startMm.x, endMm.x, t) / 1000,
        surface, THREE.MathUtils.lerp(startMm.y, endMm.y, t) / 1000)
    })
  })
}

function someRoomInFrame(view: WorldViewV2, camera: THREE.PerspectiveCamera) {
  return view.rooms.some(room => {
    const footprint = new THREE.Box2().setFromPoints(room.polygonMm.map(({ x, y }) => new THREE.Vector2(x / 1000, y / 1000)))
    const { x, y } = footprint.getCenter(new THREE.Vector2())
    return inFrame(new THREE.Vector3(x, room.elevationMm / 1000 + 2, y), camera)
  })
}

function someNearBankInFrame(view: WorldViewV2, camera: THREE.PerspectiveCamera) {
  const terrain = createTerrainProvider(view)
  const water = view.terrainAreas.find(area => area.kind === 'water')!
  const ring = [...water.polygonMm, water.polygonMm[0]]
  return measureFluidCenterlineMm(ring).some(({ startMm, endMm, flow }) => {
    const middleX = (startMm.x + endMm.x) / 2000, middleZ = (startMm.y + endMm.y) / 2000
    return [-1, 1].some(side => {
      const x = middleX - flow.y * side, z = middleZ + flow.x * side
      const height = terrain.getGroundHeightAt(x, z)
      return terrain.isInsidePlayable(x, z) && terrain.getSurfaceType(x, z) === 'ground'
        && Math.hypot(x - camera.position.x, z - camera.position.z) < 14
        && inFrame(new THREE.Vector3(x, height, z), camera, 0.95)
        && new THREE.Vector3(x, height, z).project(camera).y < -0.15
    })
  })
}

function checkWaterAndBridge(view: WorldViewV2, aspect: number) {
  const { camera, distance } = setup(view, aspect)
  const terrain = createTerrainProvider(view)
  const path = view.paths.find(path => path.kind === 'bridge')!
  const bridge = measureFluidBridgeDeckMm(path, ({ x, y }) => terrain.getGroundHeightAt(x / 1000, y / 1000) * 1000)!
  const middle = bridge.pointAt(bridge.lengthMm / 2)
  const ground = terrain.getGroundHeightAt(camera.position.x, camera.position.z)
  expect(camera.position.y - ground).toBeGreaterThan(2)
  expect(distance).toBeLessThan(25)
  expect(inFrame(new THREE.Vector3(middle.x / 1000, middle.elevationMm / 1000 + 0.45, middle.y / 1000), camera)).toBe(true)
  expect(waterSamples(view).filter(point => inFrame(point, camera)).length).toBeGreaterThan(8)
  if (view.audience === 'player') {
    const eye = { x: camera.position.x * 1000, y: camera.position.z * 1000 }
    expect(view.privacyMasks.some(mask => pointInResolvedMask(mask, eye))).toBe(false)
  }
  return camera
}

it('frames the actual woodland showcase and coolant hub in landscape and portrait', () => {
  const wilderness = filterWorldForAudience(importProjectArchiveV2(readFileSync(showcase)), 'gm')
  const hub = filterWorldForAudience(createCyberpunkHubStarter(), 'player')
  for (const aspect of [0.65, 1, 1.55, 2.25]) {
    const woodlandCamera = checkWaterAndBridge(wilderness, aspect)
    expect(someNearBankInFrame(wilderness, woodlandCamera)).toBe(true)
    expect(someRoomInFrame(wilderness, woodlandCamera)).toBe(true)
    expect(someRoomInFrame(hub, checkWaterAndBridge(hub, aspect))).toBe(true)
  }
})

it('samples terrain along an eye-to-target line once across lifts and pans', () => {
  const view = filterWorldForAudience(createCyberpunkHubStarter(), 'player')
  const camera = new THREE.PerspectiveCamera(40, 1.55, 0.05, 600)
  const terrain = createTerrainProvider(view)
  let calls = 0
  const samples = new Set<string>()
  const result = frameWaterside(view, camera, { ...terrain, getGroundHeightAt(x, z) {
    calls++
    samples.add(`${x},${z}`)
    return terrain.getGroundHeightAt(x, z)
  } })
  expect(result).toBeDefined()
  expect(result).toEqual(frameWaterside(view, camera))
  // Deck and obstacle samples can coincide with a sight line. Repeating
  // each ray for the ten camera candidates would greatly exceed this.
  expect(samples.size).toBeGreaterThan(50)
  expect(calls).toBeLessThan(samples.size * 2)
})

it('keeps a clear view of the riverside town bridge between the terraced houses', () => {
  const archive = new URL('terraced.sceneweave2.zip', showcase)
  const town = importProjectArchiveV2(readFileSync(archive))
  for (const audience of ['gm', 'player'] as const) {
    const view = filterWorldForAudience(town, audience)
    const bridge = view.paths.find(path => path.kind === 'bridge')!
    const [start, end] = bridge.centerlineMm
    const middle = new THREE.Vector2(start.x + end.x, start.y + end.y).multiplyScalar(0.5)
    for (const aspect of [0.47, 0.65, 1, 1.3, 1.55, 2.25]) {
      const camera = checkWaterAndBridge(view, aspect)
      const eye = new THREE.Vector2(camera.position.x, camera.position.z).multiplyScalar(1000)
      const samples = Array.from({ length: 65 }, (_, i) => eye.clone().lerp(middle, i / 64))
      const blocked = view.rooms.filter(room => samples.some(p => pointInPolygonMm(p, room.polygonMm)))
      expect(blocked.map(room => room.id), `${audience} aspect ${aspect}`).toEqual([])
    }
  }
})

it('frames generated crossings across seeds, stage sizes and street layouts', () => {
  for (const seed of [1, 103, 2096]) {
    checkWaterAndBridge(filterWorldForAudience(generateProceduralWorld({ archetype: 'wilderness', seed, size: 'small' }), 'gm'), 0.65)
    const forest = filterWorldForAudience(generateProceduralWorld({ archetype: 'wilderness', seed, size: 'large' }), 'gm')
    const street = filterWorldForAudience(generateProceduralWorld({ archetype: 'street', seed, size: 'large' }), 'gm')
    expect(someNearBankInFrame(forest, checkWaterAndBridge(forest, 1.55))).toBe(true)
    expect(someRoomInFrame(street, checkWaterAndBridge(street, 1.55))).toBe(true)
  }
})

it('uses an exposed shore without a bridge and yields to overview without visible liquid', () => {
  const world = createBlankWorld()
  const area: TerrainAreaV2 = { id: 'pond', floorId: world.floors[0].id, kind: 'water', material: 'water-stream', elevationMm: -450,
    priority: 3, visibility: 'public', polygonMm: [{ x: 7000, y: 4500 }, { x: 17000, y: 4500 },
      { x: 17000, y: 13000 }, { x: 7000, y: 13000 }] }
  world.terrainAreas.push(area)
  const view = filterWorldForAudience(world, 'gm')
  const { camera } = setup(view, 1.55)
  expect(inFrame(new THREE.Vector3(12, getFluidSurfaceElevationMm(view, area) / 1000, 6), camera)
    || inFrame(new THREE.Vector3(12, getFluidSurfaceElevationMm(view, area) / 1000, 11.5), camera)).toBe(true)
  area.visibility = 'gm'
  const dry = filterWorldForAudience(world, 'player')
  expect(frameWaterside(dry, camera)).toBeUndefined()
})

it('frames a raised water surface and clears sculpted terrain on an offset floor', () => {
  const world = createBlankWorld()
  const floor = world.floors[0]
  const bounds = { x: -25_000, y: 50_000, width: 24_000, height: 18_000 }
  const place = (x: number, y: number) => ({ x: bounds.x + x, y: bounds.y + y })
  floor.boundsMm = bounds
  floor.elevationMm = 8500
  floor.heightfield = { originMm: place(0, 0), cellSizeMm: 6000, cols: 5, rows: 4,
    rleMm: encodeHeightfieldRle([0, 300, 500, 2000, 3800, 0, 400, 530, 1200, 2500,
      0, 300, 500, 1200, 1900, 200, 900, 820, 2500, 3200]) }
  world.terrainAreas[0].elevationMm = floor.elevationMm
  world.terrainAreas[0].polygonMm = [place(0, 0), place(bounds.width, 0), place(bounds.width, bounds.height), place(0, bounds.height)]
  world.terrainAreas.push({ id: 'water', floorId: floor.id, kind: 'water', material: 'water-stream', elevationMm: 8100, priority: 2,
    visibility: 'public', polygonMm: [place(10_300, 0), place(13_700, 0), place(13_700, bounds.height), place(10_300, bounds.height)],
    fluid: { liquid: 'water', mode: 'river', bank: 'auto', surfaceElevationMm: 8400,
      centerlineMm: [place(12_000, 0), place(12_000, bounds.height)] } })
  world.paths.push({ id: 'crossing', floorId: floor.id, kind: 'bridge', material: 'bridge-timber', elevationMm: 9200, widthMm: 2100,
    centerlineMm: [place(9100, 9600), place(15_900, 8500)], visibility: 'public' })
  const view = filterWorldForAudience(world, 'gm')
  const camera = checkWaterAndBridge(view, 1.25)
  expect(camera.position.y).toBeGreaterThan(10.5)
  expect(camera.position.z).toBeGreaterThan(49)
})
