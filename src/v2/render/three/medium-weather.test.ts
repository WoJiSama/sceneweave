import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { createBlankWorld, createNaturalSurface, filterSceneForAudience, type EnclosureV2 } from '@sceneweave/core'
import { atmospherePlusPlugin, atmospherePlusSchema, WEATHER_PRESETS } from '@sceneweave/ext-atmosphere-plus'
import { compileSpatialQuery, createRoofShelter, encodeHeightfieldRle, prepareSpatialScene } from '@sceneweave/terrain'
import { spatialRoofShelter } from './weather-shelter.js'
import { NaturalGrassRendering } from './natural-grass.js'
import { ResourceTracker } from './resource-tracker.js'

const hall: EnclosureV2 = {
  id: 'hall', floorId: 'ground', visibility: 'public', sealMedium: true, rotationDeg: 0,
  baseElevationMm: 0, centerMm: { x: 4000, y: 4000 }, frame: 'minimal',
  shape: { kind: 'dome', radiusMm: 3000, heightMm: 4000 },
}

describe('weather exclusion after the audience projection', () => {
  it('updates wind exposure in place after adding, editing and undoing a seal or water level', () => {
    const view = filterSceneForAudience(createBlankWorld(), 'gm').floors[0]
    const tracker = new ResourceTracker()
    const grass = new NaturalGrassRendering(view, createNaturalSurface(), { sample() { throw new Error('rebuilt tuft') } },
      { minX: 0, minZ: 0, maxX: 12, maxZ: 12 }, [0, 1], () => 0, 'balanced', tracker)
    try {
      const { material } = grass
      const key = material.customProgramCacheKey()
      grass.setSpatialShelter({ ...view, enclosures: [{ ...hall, sealMedium: false }] })
      expect(material.customProgramCacheKey()).toBe(key)
      grass.setSpatialShelter({ ...view, enclosures: [hall] })
      expect(material.customProgramCacheKey()).not.toBe(key)
      const version = material.version
      const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      expect(shader.uniforms.swCount.value).toBe(1)
      expect(shader.uniforms.swCenter.value[0].x).toBe(4)
      grass.setSpatialShelter({ ...view, enclosures: [{ ...hall, centerMm: { x: 5400, y: 7000 } }] })
      expect(shader.uniforms.swCenter.value[0].x).toBeCloseTo(5.4)
      grass.setSpatialShelter({ ...view, environment: { ...view.environment, globalWaterLevelMm: 0 } })
      expect(shader.uniforms.swCount.value).toBe(0)
      expect(shader.uniforms.swOcean.value.x).toBe(1)
      grass.setSpatialShelter(view)
      expect(shader.uniforms.swOcean.value.x).toBe(0)
      expect(material.version).toBe(version)
    } finally { tracker.disposeAll() }
  })

  it('suspends only the overridden extension layers and restores the authored weather on a legacy map', async () => {
    const mount = await atmospherePlusPlugin.load3d()
    const view = filterSceneForAudience(createBlankWorld(), 'gm').floors[0]
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const original = scene.fog = new THREE.Fog('#88776a', 12, 52)
    const state = atmospherePlusSchema.parse({ skyEffect: 'aurora', weatherConfig: WEATHER_PRESETS.reverseSnow })
    const layer = mount({ three: THREE, scene, camera, view, state })
    try {
      const snow = scene.getObjectByName('weather-particles')
      expect(snow).toBeInstanceOf(THREE.Points)
      expect(scene.getObjectByName('sky-aurora')).toBeDefined()
      expect(scene.fog).toBeInstanceOf(THREE.FogExp2)
      for (const environment of [{ ...view.environment, globalWaterLevelMm: 0 }, { ...view.environment, sky: { stars: 1 } }]) {
        layer.sync({ ...view, environment }, state)
        expect(scene.getObjectByName('sky-aurora')).toBeUndefined()
        expect(scene.getObjectByName('weather-particles')).toBe(snow)
        expect(scene.fog).toBe(original)
      }
      layer.sync({ ...view, enclosures: [hall] }, state)
      expect(scene.getObjectByName('sky-aurora')).toBeDefined()
      expect(scene.fog).toBe(original)
      layer.sync(view, state)
      expect(scene.fog).toBeInstanceOf(THREE.FogExp2)
    } finally { layer.dispose() }
    expect(scene.fog).toBe(original)
  })

  it('stops snow points and clips oblique rain lines at the glass, even without an ocean', () => {
    const dry = spatialRoofShelter(undefined, undefined, [hall])!
    expect(dry.maxHeight).toBe(4)
    expect(dry.contains(4, 3.99, 4)).toBe(true)
    expect(dry.contains(4, 4.01, 4)).toBe(false)
    expect(dry.contains(4, 1, 7)).toBe(false)
    expect(dry.exposedFraction(4, 5, 4, 4, 3, 4)).toBeCloseTo(.5)
    expect(dry.exposedFraction(4, 2, 4, 4, 1, 4)).toBe(0)
    expect(dry.exposedFraction(0, 3, 4, 8, 1, 4)).toBeLessThan(.5)
    expect(dry.exposedFraction(4, 5, 7, 4, 3, 7)).toBe(1)
    expect(spatialRoofShelter(undefined, undefined, [{ ...hall, sealMedium: false }])).toBeUndefined()
  })

  it('honours the first boundary in a mixed roof, seal and zero-level ocean', () => {
    const roof = createRoofShelter([{ positions: [0, 6, 0, 10, 6, 0, 0, 6, 10], indices: [0, 1, 2] }])
    expect(spatialRoofShelter(roof, undefined, [])).toBe(roof)
    const mixed = spatialRoofShelter(roof, undefined, [hall], 0)!
    expect(mixed.maxHeight).toBe(6)
    expect(mixed.exposedFraction(4, 8, 4, 4, -2, 4)).toBeCloseTo(.2)
    expect(mixed.exposedFraction(15, 1, 4, 15, -1, 4)).toBeCloseTo(.5)
    expect(mixed.contains(15, -.01, 4)).toBe(true)
    expect(mixed.contains(15, .01, 4)).toBe(false)
  })

  it('shelters a gallery and the valley below a floating patch without revealing a GM-only island', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    const polygonMm = [{ x: 2000, y: 2000 }, { x: 9000, y: 2000 }, { x: 9000, y: 9000 }, { x: 2000, y: 9000 }]
    doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 13, rows: 13,
      rleMm: encodeHeightfieldRle(new Array(13 * 13).fill(5000)) }
    doc.excavations = [{ id: 'gallery', floorId: 'ground', visibility: 'public', terrainFloorId: 'ground',
      polygonMm, bottomElevationMm: 0, clearHeightMm: 4000 }]
    doc.floors.push({ id: 'high', name: 'High', index: 1, terrainDomain: 'patches', elevationMm: 14000,
      boundsMm: doc.floors[0].boundsMm })
    doc.terrainAreas.push({ floorId: 'high', priority: 0, id: 'island', kind: 'ground', material: 'ground-rock',
      polygonMm, visibility: 'gm', elevationMm: 14000, groundSupport: { mode: 'flat', depthMm: 2400 } })
    for (const audience of ['player', 'gm'] as const) {
      const scene = prepareSpatialScene(filterSceneForAudience(doc, audience))
      const query = compileSpatialQuery(scene)
      const coverage = spatialRoofShelter(undefined, query, [], undefined, scene.floors)!
      expect(coverage.contains(4, 2, 4)).toBe(true)
      expect(coverage.contains(4, 6, 4)).toBe(audience === 'gm')
      expect(coverage.contains(10, 6, 10)).toBe(false)
      expect(coverage.exposedFraction(4, 15, 4, 4, 13, 4)).toBeCloseTo(audience === 'gm' ? .5 : 1)
    }
  })
})
