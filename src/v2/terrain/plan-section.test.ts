import { expect, it } from 'vitest'
import {
  createBlankWorld, defaultPlanViewSliceConfig, filterSceneForAudience, pointInResolvedMask, resolvePlanViewSlice,
  type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import { compileGeology } from './geology.js'
import { excavationWallSegments } from './excavation-section.js'
import { isPlanPointOccluded, planCueFootprints, planDisplaySection, planLayerFootprints, planUpperFootprints } from './plan-section.js'

const point = (x: number, y: number) => ({ x, y })
const rect = (a: number, b: number, c: number, d: number) => [point(a, b), point(c, b), point(c, d), point(a, d)]
function contains(polygons: readonly PointMm[][][], p: PointMm) {
  return polygons.some(([outerMm, ...holesMm]) => pointInResolvedMask({ outerMm, holesMm, floorId: '', id: '' }, p))
}

it('omits the starter board from projected shadows while retaining the actual opaque ground for coverage', () => {
  const doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
  doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'landing', priority: 1, polygonMm: rect(2000, 2000, 4000, 4000) })
  const view = filterSceneForAudience(doc, 'gm').floors[0]
  const shadows = planCueFootprints(view)
  expect(contains(shadows, point(3000, 3000))).toBe(true)
  expect(contains(shadows, point(9000, 9000))).toBe(false)
  expect(contains(planLayerFootprints(view), point(9000, 9000))).toBe(true)
})

it('uses actual vertical coverage, including rotated props, bridges, disjoint islands and holes', () => {
  const doc = createBlankWorld({ widthMm: 30000, heightMm: 20000 })
  doc.floors.push({ ...doc.floors[0], id: 'air', name: 'Air', terrainDomain: 'patches', index: 1, elevationMm: 22000 })
  const base = { floorId: 'air', elevationMm: 22000, visibility: 'public' as const }
  for (const [i, polygonMm] of [rect(1000, 1000, 9000, 3000), rect(1000, 7000, 9000, 9000),
    rect(1000, 3000, 3000, 7000), rect(7000, 3000, 9000, 7000), rect(17000, 1000, 21000, 9000)].entries()) {
    doc.terrainAreas.push({ ...base, id: 'a' + i, polygonMm, material: 'ground-rock', priority: 1, kind: 'ground',
      groundSupport: { mode: 'floating', shell: 'contour', depthMm: 18600 } })
  }
  doc.paths.push({ ...base, id: 'bridge', kind: 'bridge', centerlineMm: [point(9000, 5000), point(17000, 5000)],
    widthMm: 1500, material: 'wood-floor' })
  doc.props.push({ ...base, id: 'beam', category: 'crate', layer: 'object', name: 'Beam', rotationDeg: 90,
    sizeMm: { width: 5000, depth: 800, height: 600 }, positionMm: point(25000, 5000) })
  const scene = filterSceneForAudience(doc, 'gm')
  compileGeology(scene)
  const config = defaultPlanViewSliceConfig()
  const slice = resolvePlanViewSlice(scene, 'ground', { ...config, elevationMm: 35000 })
  const lower = resolvePlanViewSlice(scene, 'ground', { ...config, elevationMm: 12000 })
  expect(planUpperFootprints(slice)).toBe(planLayerFootprints(scene.floors[1]))
  for (const p of [point(2000, 2000), point(19000, 2000), point(12000, 5000), point(25000, 6700)]) {
    expect(isPlanPointOccluded(slice, p)).toBe(true)
    expect(isPlanPointOccluded(lower, p)).toBe(false)
  }
  for (const p of [point(5000, 5000), point(13000, 8000), point(26500, 5000), point(0, 0)]) {
    expect(isPlanPointOccluded(slice, p)).toBe(false)
  }
})

it('reuses host geology for absolute plan cuts and isolates openings without changing tactical LOS', () => {
  const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
  doc.floors[0].heightfield = { originMm: point(0, 0), cols: 13, rows: 13, cellSizeMm: 1000, rleMm: [169, 6000] }
  doc.excavations = [{ id: 'vault', terrainFloorId: 'ground', floorId: 'ground', visibility: 'public',
    polygonMm: rect(3000, 3000, 9000, 9000), bottomElevationMm: 1000, clearHeightMm: 2500 }]
  const scene = filterSceneForAudience(doc, 'gm')
  compileGeology(scene)
  const view = scene.floors[0]
  const los = excavationWallSegments(view)
  const cut = (elevationMm: number, excavationIds = ['vault'], host: WorldViewV2 = view) =>
    planDisplaySection(host, { terrainFloorId: 'ground', elevationMm, excavationIds })
  expect(contains(cut(2000).polygons, point(6000, 6000))).toBe(false)
  expect(contains(cut(2000, []).polygons, point(6000, 6000))).toBe(true)
  expect(contains(cut(4500).polygons, point(6000, 6000))).toBe(true)
  expect(cut(2000).segments).toEqual(los)
  expect(cut(2000, []).segments).toEqual([])
  expect(excavationWallSegments(view)).toBe(los)
})
