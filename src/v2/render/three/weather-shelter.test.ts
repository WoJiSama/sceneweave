import { readFile } from 'node:fs/promises'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, WorldStore, type PointMm, type RoofMode } from '@sceneweave/core'
import { atmospherePlusPlugin, atmospherePlusSchema, DEFAULT_WEATHER_CONFIG } from '@sceneweave/ext-atmosphere-plus'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { importProjectArchiveV2 } from '@sceneweave/storage'
import { buildArchitecture } from './architecture.js'
import { SceneweaveThreeEngine } from './engine.js'
import { ResourceTracker } from './resource-tracker.js'

vi.mock('three', async importOriginal => ({ ...await importOriginal<typeof THREE>(), WebGLRenderer: vi.fn() }))

function rectangle(left: number, top: number, right: number, bottom: number): PointMm[] {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
}

function createEngine() {
  let animate: FrameRequestCallback
  let now = 0
  const browser = Object.assign(new EventTarget(), { devicePixelRatio: 1, requestAnimationFrame: (callback: FrameRequestCallback) => { animate = callback; return 1 },
    cancelAnimationFrame: vi.fn(), setTimeout, clearTimeout })
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: browser })
  const canvas = Object.assign(new EventTarget(), { ownerDocument, style: {}, clientWidth: 800, clientHeight: 600, remove: vi.fn() })
  const container = { ownerDocument, clientWidth: 800, clientHeight: 600, appendChild: vi.fn() } as unknown as HTMLElement
  const renderer = {
    domElement: canvas, shadowMap: {}, renderLists: { dispose: vi.fn() },
    getPixelRatio: () => 1, setSize: vi.fn(), render: vi.fn(), dispose: vi.fn(), forceContextLoss: vi.fn(),
  }
  vi.mocked(THREE.WebGLRenderer).mockImplementation(function () { return renderer as unknown as THREE.WebGLRenderer })
  return { engine: new SceneweaveThreeEngine(container, { quality: 'high' }), frame: () => animate(now += 1000 / 60) }
}

const wildernessArchive = new URL('../../../../public/assets/home-scenes/projects/wilderness.sceneweave2.zip', import.meta.url)

async function wildernessStore() {
  const world = importProjectArchiveV2(await readFile(wildernessArchive))
  return new WorldStore({ ...world, terrainAreas: [], paths: [], props: [], lights: [], assets: {},
    environment: { ...world.environment, weather: 'rain' } })
}

function particlesIn(
  object: THREE.LineSegments | THREE.Points, test: (x: number, y: number, z: number) => boolean,
): number {
  const { geometry } = object
  const position = geometry.getAttribute('position')
  let hits = 0
  for (let i = 0; i < geometry.drawRange.count; i++) {
    if (test(position.getX(i), position.getY(i), position.getZ(i))) hits++
  }
  return hits
}

const inSupplyStation = (x: number, y: number, z: number) => x >= 11.4 && x <= 22.6 && z >= 8.9 && z <= 17.1 && y >= 0.1 && y <= 2.05
const outdoors = (x: number, y: number) => (x < 10 || x > 24) && y >= 0.1 && y <= 2.05

describe('3D weather below roof decks', () => {
  it.each(['flat', 'gable', 'hip'] as const)('uses the real %s deck elevation, courtyard and overhang', roofStyle => {
    const store = new WorldStore(createBlankWorld({ widthMm: 22000, heightMm: 18000 }))
    const upperFloor = store.addFloor({ name: 'Upper', elevationMm: 6000 })!
    store.addRoom({ floorId: upperFloor, polygonMm: rectangle(1000, 1000, 12000, 3000) })
    store.addRoom({ floorId: upperFloor, polygonMm: rectangle(1000, 3000, 3000, 10000) })
    store.addRoom({ floorId: upperFloor, polygonMm: [
      { x: 10000, y: 3000 }, { x: 12000, y: 3000 }, { x: 12000, y: 6000 }, { x: 11000, y: 6000 },
      { x: 11000, y: 8500 }, { x: 12000, y: 8500 }, { x: 12000, y: 10000 }, { x: 10000, y: 10000 },
    ] })
    const court = store.addRoom({ floorId: upperFloor, polygonMm: rectangle(1000, 10000, 12000, 12000) })!
    store.updateBuildingRoof(court.buildingId, { style: roofStyle, overhangMm: 450, ridgeAxis: 'x', hasChimney: false })
    const open = store.addRoom({ floorId: upperFloor, polygonMm: rectangle(15000, 2000, 20000, 6000) })!
    store.updateBuildingRoof(open.buildingId, { style: 'none' })
    const view = filterWorldForAudience(store.getSnapshot(), 'gm', upperFloor)
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    try {
      const scene = buildArchitecture(view, pack, tracker)
      const shelter = scene.roofShelter!
      const roof = scene.group.getObjectByName('roof')!
      const decks = roof.children.filter(node => node.name.endsWith('roof-deck'))
      const ray = new THREE.Raycaster(new THREE.Vector3(2, 20, 6), new THREE.Vector3(0, -1, 0))
      const elevation = ray.intersectObjects(decks, false)[0].point.y
      expect(elevation).toBeGreaterThan(8)
      expect(shelter.contains(2, elevation - 0.05, 6)).toBe(true)
      expect(shelter.contains(2, elevation + 0.05, 6)).toBe(false)
      expect(shelter.contains(6, 6.5, 6)).toBe(false)
      expect(shelter.contains(3.3, 6.5, 6)).toBe(true)
      expect(shelter.contains(11.75, 6.5, 7)).toBe(false)
      expect(shelter.contains(11.75, 6.5, 5)).toBe(true)
      expect(shelter.contains(17, 6.5, 4)).toBe(false)
      expect(shelter.exposedFraction(2.01, elevation + 0.25, 6, 2.04, elevation - 0.25, 6)).toBeCloseTo(0.5, 1)
      expect(shelter.exposedFraction(0.52, 7, 6, 0.57, 6.8, 6)).toBeCloseTo(0.6)
      scene.applyRoofMode('cutaway', new THREE.Vector3(2, 7, 6))
      expect(roof.visible).toBe(false)
      expect(shelter.contains(2, 7, 6)).toBe(true)
    } finally {
      tracker.disposeAll()
      pack.disposeTextures()
    }
  })

  it('keeps all 72 frames of native rain outside the supply station and refreshes snow after a roof edit', async () => {
    const store = await wildernessStore(), pack = createFantasyMedievalPack()
    const { engine, frame } = createEngine()
    let seed = 257
    const random = vi.spyOn(Math, 'random').mockImplementation(() => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 2 ** 32
    })
    try {
      const view = filterWorldForAudience(store.getSnapshot(), 'gm')
      engine.loadView(view, pack)
      const scene = engine.getExportSceneRoot()!.parent!
      const rain = scene.getObjectByName('weather-rain') as THREE.LineSegments
      let outdoorDrops = 0
      for (const mode of ['exterior', 'cutaway', 'floor'] satisfies RoofMode[]) {
        engine.setRoofMode(mode)
        for (let i = 0; i < 24; i++) {
          frame()
          expect(particlesIn(rain, inSupplyStation)).toBe(0)
          outdoorDrops += particlesIn(rain, outdoors)
        }
      }
      expect(outdoorDrops).toBeGreaterThan(0)

      const environment = { ...view.environment, weather: 'snow' as const }
      engine.setEnvironment(environment)
      const snow = scene.getObjectByName('weather-snow') as THREE.Points
      frame()
      expect(particlesIn(snow, inSupplyStation)).toBe(0)
      expect(particlesIn(snow, outdoors)).toBeGreaterThan(0)
      expect(store.updateBuildingRoof(view.buildings[0].id, { style: 'none' })).toBe(true)
      engine.loadView({ ...filterWorldForAudience(store.getSnapshot(), 'gm'), environment }, pack)
      expect(particlesIn(snow, inSupplyStation)).toBeGreaterThan(0)
      expect(store.undo()).toBe(true)
      engine.loadView({ ...filterWorldForAudience(store.getSnapshot(), 'gm'), environment }, pack)
      expect(particlesIn(snow, inSupplyStation)).toBe(0)
    } finally {
      random.mockRestore()
      engine.dispose()
      pack.disposeTextures()
    }
  })

  it('refreshes the extension rain and snow immediately using the current audience view', async () => {
    const store = await wildernessStore(), pack = createFantasyMedievalPack()
    const { engine, frame } = createEngine()
    const original = store.getSnapshot()
    const [first, second] = original.rooms
    const doc = { ...original, rooms: [first, { ...second, visibility: 'gm' as const }] }
    const gm = filterWorldForAudience(doc, 'gm'), player = filterWorldForAudience(doc, 'player')
    const inSecretWing = (x: number, y: number, z: number) => x > 17.5 && inSupplyStation(x, y, z)
    const mount3d = await atmospherePlusPlugin.load3d()
    let state = atmospherePlusSchema.parse({ weatherConfig: { ...DEFAULT_WEATHER_CONFIG, density: 3 } })
    engine.registerLayer(context => {
      const layer = mount3d({ ...context, state })
      return { ...layer, sync: view => layer.sync(view, state) }
    })
    try {
      engine.loadView(gm, pack)
      const scene = engine.getExportSceneRoot()!.parent!
      const precipitation = scene.getObjectByName('weather-particles') as THREE.Points
      expect(particlesIn(precipitation, inSupplyStation)).toBe(0)
      expect(particlesIn(precipitation, outdoors)).toBeGreaterThan(0)
      engine.loadView(player, pack)
      expect(particlesIn(precipitation, inSecretWing)).toBeGreaterThan(0)

      state = atmospherePlusSchema.parse({ weatherConfig: { ...DEFAULT_WEATHER_CONFIG, type: 'snow', speed: -1, density: 3 } })
      engine.loadView(gm, pack)
      frame()
      expect(particlesIn(precipitation, inSupplyStation)).toBe(0)
      expect(particlesIn(precipitation, outdoors)).toBeGreaterThan(0)
    } finally {
      engine.dispose()
      pack.disposeTextures()
    }
  })
})
