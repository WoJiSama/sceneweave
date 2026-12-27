import { describe, expect, it } from 'vitest'
import {
  computeAutoPlanElevationMm, createBlankWorld, defaultPlanViewSliceConfig, filterSceneForAudience, hasPlanElevation,
  planDepthFade, resolvePlanViewSlice, type AudienceSceneV2, type TerrainExcavationV2,
} from '../index.js'

const auto = defaultPlanViewSliceConfig()
const at = (elevationMm: number) => ({ ...auto, elevationMm })
const rect = [{ x: 1000, y: 1000 }, { x: 6000, y: 1000 }, { x: 6000, y: 6000 }, { x: 1000, y: 6000 }]

function world(...heights: number[]) {
  const doc = createBlankWorld()
  for (const elevationMm of heights) {
    const index = doc.floors.length
    doc.floors.push({ ...doc.floors[0], id: 'f' + index, name: 'Floor ' + index, index, elevationMm, terrainDomain: 'none' })
  }
  return doc
}

function cut(id: string, floorId: string, bottomElevationMm: number, clearHeightMm: number): TerrainExcavationV2 {
  return { id, floorId, bottomElevationMm, clearHeightMm, terrainFloorId: 'ground', visibility: 'public', polygonMm: rect }
}

const sceneOf = (...heights: number[]) => filterSceneForAudience(world(...heights), 'gm')
const roles = (scene: AudienceSceneV2, id: string, h: number) => resolvePlanViewSlice(scene, id, at(h)).layers.map(l => l.role)

describe('absolute plan elevation and audience decisions', () => {
  it('keeps flat maps on the single-storey path and returns integer manual heights', () => {
    const scene = sceneOf()
    expect(hasPlanElevation(scene)).toBe(false)
    expect(resolvePlanViewSlice(scene, 'ground').layers[0]).toMatchObject({ role: 'active', depthFade: 0 })
    expect(resolvePlanViewSlice(scene, 'ground', at(123.6)).elevationMm).toBe(124)
    expect(auto).toEqual({ elevationMm: 'auto', aboveCue: 'shadow', belowMode: 'depth-fade' })
  })

  it('hides a complete hanging shell until its base plane and slices the cloud bands independently', () => {
    const doc = world(22000)
    doc.floors[1].terrainDomain = 'patches'
    doc.terrainAreas.push({ id: 'island', floorId: 'f1', polygonMm: rect, material: 'ground-rock', visibility: 'public',
      kind: 'ground', elevationMm: 22000, priority: 1, groundSupport: { mode: 'floating', shell: 'contour', depthMm: 18600 } })
    doc.environment.sky = { lowClouds: [4100, 28800].map(baseElevationMm => ({ baseElevationMm, thicknessMm: 2000 })) }
    const scene = filterSceneForAudience(doc, 'gm')
    expect(computeAutoPlanElevationMm(scene, 'ground')).toBeLessThan(22000)
    expect(roles(scene, 'ground', 12000)).toEqual(['active', 'above-cue'])
    expect(resolvePlanViewSlice(scene, 'ground', at(4100)).visibleLowClouds).toMatchObject([{ thicknessMm: 0, opacity: 0 }])
    expect(resolvePlanViewSlice(scene, 'ground', at(5100)).visibleLowClouds).toMatchObject([{ thicknessMm: 1000, opacity: .36 }])
    expect(resolvePlanViewSlice(scene, 'f1', { ...at(32000), belowMode: 'none' }).visibleLowClouds)
      .toMatchObject([{ baseElevationMm: 28800 }])
    expect(scene.environment.sky?.lowClouds?.[0]).toEqual({ baseElevationMm: 4100, thicknessMm: 2000 })
    expect(roles(scene, 'ground', 22000)).toEqual(['active', 'above-solid'])
    expect(resolvePlanViewSlice(scene, 'ground', at(35000))).toMatchObject({ hasUpperSolids: true, readOnly: false,
      visibleLowClouds: [{ baseElevationMm: 4100 }, { baseElevationMm: 28800 }] })
    expect(resolvePlanViewSlice(scene, 'f1').layers[0].depthFade).toBeCloseTo(.15 + .4 * (1 - Math.exp(-22 / 18)))
    expect(planDepthFade(3000)).toBeLessThan(planDepthFade(22000))
    expect(planDepthFade(1e8)).toBeLessThanOrEqual(.55)
  })

  it('orders ties with active last and fits a one-millimetre gap even at negative elevations', () => {
    const scene = sceneOf(-3001, -3000, -3001)
    const slice = resolvePlanViewSlice(scene, 'f1')
    expect(slice.elevationMm).toBe(-3001)
    expect(slice.layers.map(l => l.floorId)).toEqual(['f3', 'f1', 'f2', 'ground'])
    expect(slice.displayFloorId).toBe('f1')
    expect(slice.layers[0].role).toBe('below-backdrop')
    expect(new Set(slice.landmarks.map(l => l.elevationMm)).size).toBe(slice.landmarks.length)
  })

  it('moves the clarity reference to the highest visible layer and permits a genuinely empty view', () => {
    const scene = sceneOf(11400, 22800, 39000)
    const slice = resolvePlanViewSlice(scene, 'f3', at(12000))
    expect(slice).toMatchObject({ displayFloorId: 'f1', activeFloorAboveView: true, readOnly: true })
    expect(slice.layers[1].depthFade).toBe(0)
    expect(slice.layers[0].depthFade).toBeCloseTo(planDepthFade(11400))
    expect(resolvePlanViewSlice(scene, 'ground', at(-1)).displayFloorId).toBeUndefined()
    const isolated = resolvePlanViewSlice(scene, 'f1', { ...at(42000), belowMode: 'none', aboveCue: 'outline' })
    expect(isolated.layers.map(l => l.role)).toEqual(['hidden', 'active', 'hidden', 'hidden'])
    expect(isolated.config.aboveCue).toBe('outline')
    expect(resolvePlanViewSlice(scene, 'f1', { ...at(1), belowMode: 'none' }).displayFloorId).toBeUndefined()
  })

  it('uses the sealed air envelope below the ocean even with an emergent tower', () => {
    const doc = world()
    doc.environment.globalWaterLevelMm = 34000
    doc.enclosures = [{ id: 'dome', floorId: 'ground', centerMm: rect[0], baseElevationMm: -450, rotationDeg: 0,
      shape: { kind: 'dome', radiusMm: 20000, heightMm: 26700 }, visibility: 'public', frame: 'radial', sealMedium: true }]
    doc.props.push({ id: 'tower', floorId: 'ground', visibility: 'public', category: 'crate', layer: 'object', name: 'Tower',
      sizeMm: { width: 2000, depth: 2000, height: 41000 }, positionMm: rect[0], elevationMm: -500, rotationDeg: 0 })
    const scene = filterSceneForAudience(doc, 'gm')
    expect(resolvePlanViewSlice(scene, 'ground')).toMatchObject({ elevationMm: 27250, showOcean: false })
    expect(resolvePlanViewSlice(scene, 'ground', at(34000)).showOcean).toBe(true)
  })

  it('chooses cavity headroom per storey, using the same geological host for several cuts', () => {
    const doc = world(11400, 22800, 39000)
    doc.excavations = [cut('high', 'ground', 230, 8650), cut('low', 'ground', 230, 3800),
      cut('market', 'f1', 11400, 6940), cut('library', 'f2', 22800, 4940)]
    const scene = filterSceneForAudience(doc, 'gm')
    for (const [floorId, h] of [['ground', 2430], ['f1', 13600], ['f2', 25000]] as const) {
      const slice = resolvePlanViewSlice(scene, floorId)
      expect(slice.elevationMm).toBe(h)
      expect(slice.hostSections[0]).toMatchObject({ terrainFloorId: 'ground', elevationMm: h })
    }
    expect(resolvePlanViewSlice(scene, 'f1').hostSections[0].excavationIds).toEqual(['market'])
  })

  it('distinguishes a selected underground space from the surface on the same editing layer', () => {
    const doc = world(4180, 32000)
    doc.excavations = [cut('cellar', 'ground', -3520, 3000)]
    const scene = filterSceneForAudience(doc, 'gm')
    const options = { spaceId: 'cellar' }
    expect(resolvePlanViewSlice(scene, 'ground', auto, options)).toMatchObject({ elevationMm: -1420, readOnly: false, displayFloorId: 'ground' })
    expect(resolvePlanViewSlice(scene, 'ground', at(-4000), options).readOnly).toBe(true)
    expect(resolvePlanViewSlice(scene, 'ground', at(0), options).readOnly).toBe(true)
    expect(computeAutoPlanElevationMm(scene, 'ground', { spaceId: null })).toBeGreaterThan(0)
  })

  it('does not derive cues, labels, heights or host cuts from another audience', () => {
    const doc = world(4180, -3520, 32000)
    doc.floors[2].visibility = 'gm'
    doc.excavations = [{ ...cut('vault', 'f2', -3520, 7110), visibility: 'gm' }]
    const gm = filterSceneForAudience(doc, 'gm')
    const player = filterSceneForAudience(doc, 'player')
    const slice = resolvePlanViewSlice(player, 'ground', auto, { spaceId: 'vault' })
    expect(slice.layers.map(l => l.role)).toEqual(['active', 'hidden', 'hidden'])
    expect(slice.landmarks.map(l => l.elevationMm)).not.toContain(-3520)
    expect(slice.hostSections).toEqual([])
    expect(resolvePlanViewSlice(gm, 'f2').hostSections[0]).toMatchObject({ terrainFloorId: 'ground', excavationIds: ['vault'] })
    expect(resolvePlanViewSlice(gm, 'ground', auto, { editorAids: false }).config.aboveCue).toBe('none')
    expect(() => resolvePlanViewSlice(player, 'f2')).toThrow()
    expect(() => resolvePlanViewSlice({ ...player, floors: gm.floors }, 'ground')).toThrow()
  })
})
