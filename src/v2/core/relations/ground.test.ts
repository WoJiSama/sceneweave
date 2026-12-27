import { expect, it } from 'vitest'
import { filterWorldForAudience } from '../audience.js'
import { freezeSnapshot } from '../safe-json.js'
import { createBlankWorld } from '../starter-scenes.js'
import { createGroundSamplerMm, freezeGroundPolygons } from './ground.js'

const box = (a: number, b: number) => [{ x: a, y: a }, { x: b, y: a }, { x: b, y: b }, { x: a, y: b }]

it('keeps paint priorities, effective water holes and self-intersections exact across a sampled grid', () => {
  const doc = createBlankWorld({ widthMm: 36000, heightMm: 36000 })
  const area = doc.terrainAreas[0]
  doc.terrainAreas.push({ ...area, id: 'raised', elevationMm: 2000, priority: area.priority + 1, polygonMm: box(6000, 28000) })
  doc.terrainAreas.push({ ...area, id: 'water', kind: 'water', elevationMm: -1000, polygonMm: box(3500, 32100) })
  const view = structuredClone(filterWorldForAudience(doc, 'gm'))
  Object.assign(view, { derivedRelations: { waterRegions: [{ fragments: [{ sourceId: 'water',
    polygons: [{ outerMm: box(3500, 32100), holesMm: [box(8100, 25000)] }] }] }] } })
  const cross = box(9000, 22000)
  Object.assign(view.terrainAreas.find(a => a.id === 'raised')!, { polygonMm: [cross[0], cross[2], cross[1], cross[3]] })
  const expected = createGroundSamplerMm(view)
  const actual = createGroundSamplerMm(freezeSnapshot(structuredClone(view)))
  const coordinates = [-1000, 0, 3500, 3500 + 1e-8, 4000, 6000, 8100, 8100 + 1e-9, 9000, 15500, 22000,
    25000, 32100, 32100 + 1e-7, 36000, ...Array.from({ length: 70 }, (_, i) => i * 509.72)]
  for (const y of coordinates) {
    const row = coordinates.map(x => ({ x, y }))
    expect(row.map(p => actual.areaAt(p)?.id)).toEqual(row.map(p => expected.areaAt(p)?.id))
    expect(row.map(actual)).toEqual(row.map(expected))
  }
})

it('continues to read a mutable draft after repeated queries or a shallow freeze', () => {
  const view = structuredClone(filterWorldForAudience(createBlankWorld({ widthMm: 36000, heightMm: 36000 }), 'gm'))
  const ring = box(0, 36000)
  Object.freeze(ring)
  Object.assign(view.terrainAreas[0], { polygonMm: ring })
  const ground = createGroundSamplerMm(view)
  const p = { x: 17500, y: 17600 }
  for (let i = 0; i < 256; i++) expect(ground.areaAt(p)).toBe(view.terrainAreas[0])
  ring[0].x = ring[3].x = 25000
  expect(ground.areaAt(p)).toBeUndefined()
})

it('preserves winding, holes and near-edge contacts across horizontal bands of long rings', () => {
  const view = structuredClone(filterWorldForAudience(createBlankWorld(), 'gm'))
  Object.assign(view.terrainAreas[0], { kind: 'water', elevationMm: -2000 })
  const count = 64
  const ring = Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * i / count, radius = i % 2 ? 12000 : 16000
    return { x: Math.round(radius * Math.cos(angle)), y: Math.round(radius * Math.sin(angle)) }
  })
  for (const outerMm of [ring, ring.map((_, i) => ring[i * 9 % count])]) {
    const polygons = [{ outerMm, holesMm: [box(-4500, 4500)] }]
    Object.assign(view, { derivedRelations: { waterRegions: [{ fragments: [{ sourceId: view.terrainAreas[0].id, polygons }] }] } })
    const expected = createGroundSamplerMm(view)
    const copy = structuredClone(view)
    freezeGroundPolygons(copy)
    expect(Object.isFrozen(copy.terrainAreas[0].polygonMm[0])).toBe(true)
    expect(Object.isFrozen(copy.derivedRelations!.waterRegions![0].fragments[0].polygons[0].holesMm[0][0])).toBe(true)
    expect(Object.isFrozen(copy.floor)).toBe(false)
    expect(Object.isFrozen(view.terrainAreas[0].polygonMm)).toBe(false)
    expect(Object.isFrozen(outerMm)).toBe(false)
    const actual = createGroundSamplerMm(copy)
    for (let i = 0; i < 128; i++) actual.areaAt({ x: i, y: i })
    const samples = outerMm.flatMap((a, i) => {
      const b = outerMm[(i + 1) % count]
      return [0, 0.25, 0.5, 0.75].flatMap(t => [-1e-6, -1e-8, 0, 1e-8, 1e-6].map(delta =>
        ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t + delta })))
    })
    for (let i = 1; i < 32; i++) for (let x = -16000; x <= 16000; x += 500) {
      for (const delta of [-1e-8, 0, 1e-8]) samples.push({ x, y: -16000 + i * 1001 + delta })
    }
    expect(samples.map(actual)).toEqual(samples.map(expected))
  }
})
