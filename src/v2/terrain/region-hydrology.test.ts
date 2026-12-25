import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type PointMm, type WorldDocumentV2 } from '@sceneweave/core'
import { encodeHeightfieldRle } from './heightfield.js'
import { analyzeRegionHydrology } from './region-hydrology.js'

const rectangle = (x: number, y: number, width: number, height: number): PointMm[] =>
  [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]

function heightfield(doc: WorldDocumentV2, level: (x: number, y: number) => number) {
  doc.floors[0].heightfield = { cols: 5, rows: 5, cellSizeMm: 1000, originMm: { x: 0, y: 0 },
    rleMm: encodeHeightfieldRle(Array.from({ length: 25 }, (_, i) => level(i % 5, Math.floor(i / 5)))) }
}

describe('region hydrology', () => {
  const square = rectangle(0, 0, 4000, 4000)
  const analyze = (doc: WorldDocumentV2, polygon = square) => analyzeRegionHydrology(filterWorldForAudience(doc, 'player'), polygon)

  it('fits the downhill vector to actual absolute floor height samples', () => {
    const doc = createBlankWorld()
    doc.floors[0].elevationMm = 1250
    doc.terrainAreas[0].elevationMm = 1250
    heightfield(doc, (x, y) => 100 * x + 200 * y)
    const result = analyze(doc)
    expect(result).toMatchObject({ form: 'river', reason: 'slope', baseMm: 1850, deltaMm: 1200 })
    expect(result.direction.x).toBeCloseTo(-1 / Math.sqrt(5))
    expect(result.direction.y).toBeCloseTo(-2 / Math.sqrt(5))
  })

  it('uses the long axis for elongated outlines with no elevation and classifies short or level ground as lake', () => {
    const doc = createBlankWorld()
    const rotated = [{ x: 1000, y: 0 }, { x: 4000, y: 3000 }, { x: 3000, y: 4000 }, { x: 0, y: 1000 }]
    const result = analyze(doc, rotated)
    expect(result).toMatchObject({ form: 'river', reason: 'elongated', direction: result.axis })
    expect(result.axis.x).toBeCloseTo(Math.SQRT1_2)
    expect(result.axis.y).toBeCloseTo(Math.SQRT1_2)
    expect(analyze(doc)).toMatchObject({ form: 'lake', reason: 'flat', deltaMm: 0 })
    heightfield(doc, () => 120)
    expect(analyze(doc, rectangle(0, 0, 4000, 1000))).toMatchObject({ form: 'lake', reason: 'flat', baseMm: 120 })
  })

  it('recognizes basins and submerged regions regardless of elongation', () => {
    const doc = createBlankWorld()
    heightfield(doc, (x, y) => 100 * ((x - 2) ** 2 + (y - 2) ** 2))
    expect(analyze(doc)).toMatchObject({ form: 'lake', reason: 'basin', deltaMm: 800 })
    doc.environment.globalWaterLevelMm = 1000
    expect(analyze(doc)).toMatchObject({ form: 'lake', reason: 'submerged' })
  })

  it('samples exposed escarpment relief and ignores a GM-only escarpment', () => {
    const doc = createBlankWorld({ widthMm: 10000, heightMm: 8000 })
    doc.escarpments = [{ id: 'cliff', floorId: 'ground', visibility: 'public', highSide: 'left',
      guideMm: [{ x: 1000, y: 4000 }, { x: 9000, y: 4000 }],
      stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 3000 }] }]
    const region = rectangle(2000, 2500, 6000, 3000)
    expect(analyze(doc, region).deltaMm).toBeGreaterThan(250)
    doc.escarpments[0].visibility = 'gm'
    expect(analyze(doc, region)).toMatchObject({ form: 'lake', reason: 'flat', deltaMm: 0 })
  })

  it('uses authored terrain elevation and excludes heights behind player privacy masks', () => {
    const doc = createBlankWorld()
    const high = { ...doc.terrainAreas[0], id: 'high', elevationMm: 900, priority: 10,
      polygonMm: rectangle(0, 0, 2000, 4000) }
    doc.terrainAreas.push(high)
    const result = analyze(doc)
    expect(result).toMatchObject({ form: 'river', reason: 'slope' })
    expect(result.direction.x).toBeCloseTo(1)
    expect(result.direction.y).toBeCloseTo(0)
    doc.privacyMasks.push({ id: 'mask', floorId: 'ground', preservePublicRooms: false, polygonMm: high.polygonMm })
    expect(analyze(doc)).toMatchObject({ form: 'lake', reason: 'flat', baseMm: 0, deltaMm: 0 })
    expect(analyzeRegionHydrology(filterWorldForAudience(doc, 'gm'), square).baseMm).toBeGreaterThan(400)
    doc.privacyMasks.length = 0
    high.visibility = 'gm'
    expect(analyze(doc)).toMatchObject({ form: 'lake', reason: 'flat', deltaMm: 0 })
  })
})
