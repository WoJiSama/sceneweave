import { describe, expect, it, vi } from 'vitest'
import {
  calibrateUnderlayFromDistance, calibrateUnderlayFromGrid, createBlankWorld, filterWorldForAudience, getTacticalGrid,
  hexCellCenterMm, hexCellCornersMm, mapLengthFromMm, mapLengthToMm, measureGridBounds, parseWorldBlueprint,
  previewFloorExpansion, scaleUnderlayBoundsMm, serializeWorldBlueprint, WorldStore,
  type BoundsMm, type TacticalGridV2,
} from './index.js'

const floorId = 'ground'
const innBounds: BoundsMm = { x: 0, y: 0, width: 12000, height: 8000 }
const footGrid: TacticalGridV2 = { kind: 'square', sizeMm: 1524, originMm: { x: -300, y: 600 }, unit: 'ft' }
const rectangle = (left: number, top: number, right: number, bottom: number) =>
  [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]

function blank() {
  return createBlankWorld({ theme: 'indoor', widthMm: innBounds.width, heightMm: innBounds.height })
}

describe('tactical grid', () => {
  it('resolves old maps as metre squares without writing new fields at load time', () => {
    const legacy = parseWorldBlueprint(serializeWorldBlueprint(blank()))
    expect(legacy).not.toHaveProperty('grid')
    const expected = { kind: 'square', sizeMm: 1000, originMm: { x: 0, y: 0 }, unit: 'm' }
    expect(getTacticalGrid(legacy)).toEqual(expected)
    for (const audience of ['gm', 'player'] as const) {
      const view = filterWorldForAudience(legacy, audience)
      expect(view).not.toHaveProperty('grid')
      expect(getTacticalGrid(view)).toEqual(expected)
    }
    const store = new WorldStore(legacy)
    expect(store.setGrid(getTacticalGrid(legacy))).toBe(false)
    expect(store.canUndo()).toBe(false)
  })

  it.each(['square', 'none', 'hex'] as const)('round-trips a %s grid and publishes only its declared fields', kind => {
    const grid = { ...footGrid, kind }
    const starter = createBlankWorld({ grid })
    expect(starter.grid).toEqual(grid)
    expect(starter.grid!.originMm).not.toBe(grid.originMm)
    const raw = { ...starter, grid: { ...grid, gmMemo: 'secret', originMm: { ...grid.originMm, hint: 'secret' } } }
    const saved = parseWorldBlueprint(serializeWorldBlueprint(raw))
    expect(saved.grid).toEqual(grid)
    for (const audience of ['gm', 'player'] as const) {
      const view = filterWorldForAudience(raw, audience)
      expect(view.grid).toEqual(grid)
      view.grid!.originMm.x += 1
      expect(raw.grid.originMm.x).toBe(grid.originMm.x)
    }
  })

  it('rejects invalid grid metadata at document and edit boundaries', () => {
    for (const grid of [
      { ...footGrid, kind: 'triangle' }, { ...footGrid, unit: 'yard' }, { ...footGrid, sizeMm: -1 },
      { ...footGrid, sizeMm: 0 }, { ...footGrid, sizeMm: 0.5 }, { ...footGrid, originMm: { x: -1.1, y: 0 } },
    ]) {
      expect(() => parseWorldBlueprint({ ...blank(), grid })).toThrow()
    }
    const store = new WorldStore(blank())
    const before = store.getSnapshot()
    expect(store.setGrid({ ...footGrid, sizeMm: Infinity })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })

  it('converts 30 × 20 cells, 150 × 100 feet, and metre dimensions through integer millimetres', () => {
    expect(mapLengthToMm(5, 'ft')).toBe(1524)
    expect([mapLengthToMm(150, 'ft'), mapLengthToMm(100, 'ft')]).toEqual([45720, 30480])
    expect([mapLengthFromMm(45720, 'cell', 1524), mapLengthFromMm(30480, 'cell', 1524)]).toEqual([30, 20])
    expect([mapLengthToMm(30, 'cell', 1500), mapLengthToMm(20, 'cell', 1500)]).toEqual([45000, 30000])
    expect([mapLengthFromMm(45000, 'm'), mapLengthFromMm(30000, 'm')]).toEqual([45, 30])
    expect(mapLengthToMm(-2.5, 'ft')).toBe(-762)
    expect(mapLengthToMm(0.1, 'ft')).toBe(30)
    expect(mapLengthToMm(mapLengthFromMm(-137, 'ft'), 'ft')).toBe(-137)
    expect(() => mapLengthToMm(Infinity, 'm')).toThrow(RangeError)
    expect(() => mapLengthFromMm(12000, 'cell', 0)).toThrow(RangeError)
  })

  it('preserves a 12 × 8 m map at 1.5 m per cell and computes padding only for export', () => {
    const sizeMm = 1500
    const result = measureGridBounds(innBounds, { sizeMm, originMm: { x: 0, y: 0 } })
    expect(result).toEqual({
      columns: 8, rows: 5, remainderWidthMm: 0, remainderHeightMm: 500,
      paddingMm: { left: 0, right: 0, top: 0, bottom: 1000 },
      paddedBoundsMm: { x: 0, y: 0, width: 12000, height: 9000 },
    })
    expect(innBounds).toEqual({ x: 0, y: 0, width: 12000, height: 8000 })
  })

  it('counts full cells and pads both sides of negative, offset bounds', () => {
    expect(measureGridBounds({ x: -1700, y: -500, width: 4200, height: 2400 }, { sizeMm: 1500, originMm: { x: -400, y: 100 } })).toEqual({
      columns: 1, rows: 1, remainderWidthMm: 2700, remainderHeightMm: 900,
      paddingMm: { left: 200, right: 100, top: 900, bottom: 1200 },
      paddedBoundsMm: { x: -1900, y: -1400, width: 4500, height: 4500 },
    })
    expect(measureGridBounds({ x: -100, y: -200, width: 10, height: 20 }, { sizeMm: 1000, originMm: { x: 0, y: 0 } }))
      .toMatchObject({ columns: 0, rows: 0, paddedBoundsMm: { x: -1000, y: -1000, width: 1000, height: 1000 } })
  })

  it('uses the requested origin for pointy-top hexes with a shared edge between adjacent cells', () => {
    const grid = { ...footGrid, kind: 'hex' as const }
    const center = hexCellCenterMm(grid, 0, 0)
    const neighbor = hexCellCenterMm(grid, 1, 0)
    const upper = hexCellCenterMm(grid, 0, -1)
    expect(center).toEqual(grid.originMm)
    expect(neighbor).toEqual({ x: 1224, y: 600 })
    expect(upper.x).toBe(-1062)
    expect(upper.y).toBeCloseTo(600 - 1524 * Math.sqrt(3) / 2)
    const a = hexCellCornersMm(center, grid.sizeMm)
    const b = hexCellCornersMm(neighbor, grid.sizeMm)
    expect(a.slice(1, 3)).toEqual([b[5], b[4]])
  })
})

describe('map extent commands', () => {
  it('previews and expands all directions in one edit without moving the grid or existing objects', () => {
    const doc = blank()
    doc.assets.plan = { id: 'plan', mimeType: 'image/png', pixelWidth: 120, pixelHeight: 80 }
    doc.floors[0].underlay = { assetId: 'plan', boundsMm: innBounds, opacity: 0.4, visibility: 'gm' }
    doc.props.push({
      id: 'desk', floorId, name: 'Desk', category: 'generic', positionMm: { x: 3500, y: 4150 },
      elevationMm: 0, rotationDeg: 13, sizeMm: { width: 1100, depth: 700, height: 900 }, layer: 'object', visibility: 'public',
    })
    const store = new WorldStore(doc)
    expect(store.addFloor({ name: 'Upper' })).not.toBeNull()
    expect(store.addRoom({ floorId, polygonMm: rectangle(1000, 2000, 4000, 6000) })).not.toBeNull()
    expect(store.addRoom({ floorId, polygonMm: rectangle(4000, 2000, 7000, 6000) })).not.toBeNull()
    const shared = store.getSnapshot().walls.find(wall => wall.roomIds.length === 2)!
    expect(store.addOpening(shared.id, { kind: 'door', centerOffsetMm: 2000 })).not.toBeNull()
    const beforeGrid = store.getSnapshot()
    expect(store.setGrid(footGrid)).toBe(true)
    const before = store.getSnapshot()
    expect(before).toEqual({ ...beforeGrid, grid: footGrid })
    expect(store.setGrid({ ...footGrid, unit: 'cell' })).toBe(true)
    expect(store.getSnapshot()).toEqual({ ...before, grid: { ...footGrid, unit: 'cell' } })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)

    const observer = vi.fn()
    store.subscribe(observer)
    const expansion = { left: 2000, right: 125, top: 750, bottom: 1500 }
    const expected = { x: -2000, y: -750, width: 14125, height: 10250 }
    expect(store.previewFloorExpansion(floorId, expansion)).toEqual(expected)
    expect(observer).not.toHaveBeenCalled()
    expect(store.getSnapshot()).toBe(before)
    expect(store.expandFloor(floorId, expansion)).toBe(true)
    const after = store.getSnapshot()
    expect(observer).toHaveBeenCalledExactlyOnceWith(after)
    expect(after).toEqual({ ...before, floors: [{ ...before.floors[0], boundsMm: expected }, before.floors[1]] })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(beforeGrid)
    expect(store.redo()).toBe(true)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
  })

  it('does not record no-ops, invalid distances, overflowing coordinates or absent floors', () => {
    const store = new WorldStore(blank())
    const before = store.getSnapshot()
    expect(previewFloorExpansion(innBounds, {})).toBe(innBounds)
    for (const invalid of [{ left: -20 }, { right: 0.1 }, { bottom: Infinity }, { top: Number.MAX_SAFE_INTEGER }]) {
      expect(store.previewFloorExpansion(floorId, invalid)).toBeNull()
      expect(store.expandFloor(floorId, invalid)).toBe(false)
    }
    expect(store.expandFloor(floorId, {})).toBe(false)
    expect(store.previewFloorExpansion('absent', { right: 52 })).toBeNull()
    expect(store.expandFloor('absent', { right: 52 })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })

  it('uses public auto-fit extents for legacy floors without exposing a private underlay', () => {
    const doc = blank()
    const floor = doc.floors[0]
    floor.boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    doc.assets.plan = { id: 'plan', mimeType: 'image/png' }
    floor.underlay = { assetId: 'plan', boundsMm: { x: -30000, y: -50000, width: 8000, height: 3200 }, opacity: 0.5 }
    const store = new WorldStore(doc)
    expect(filterWorldForAudience(store.getSnapshot(), 'gm').boundsMm.x).toBe(-30000)
    const expected = { ...innBounds, x: -250, width: 12250 }
    expect(store.previewFloorExpansion(floorId, { left: 250 })).toEqual(expected)
    expect(store.expandFloor(floorId, { left: 250 })).toBe(true)
    expect(store.getSnapshot().floors[0].underlay).toEqual(floor.underlay)
    const player = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(player.floor).not.toHaveProperty('underlay')
    expect(player.boundsMm).toEqual(expected)
    expect(player.assets).toEqual({})
  })
})

describe('underlay calibration', () => {
  const imageBounds = { x: -2000, y: -4000, width: 6000, height: 3000 }

  it('applies a single scale to a diagonal measurement while pinning the first point', () => {
    const from = { x: -1500, y: -3500 }
    const to = { x: -1200, y: -3100 }
    expect(calibrateUnderlayFromDistance(imageBounds, from, to, 1000)).toEqual({ x: -2500, y: -4500, width: 12000, height: 6000 })
    expect(calibrateUnderlayFromDistance(imageBounds, from, to, 500)).toEqual(imageBounds)
  })

  it('calibrates a 5 × 5 rectangle to five-foot grid intervals and proposes an independent grid origin', () => {
    const selection = { x: -1500, y: -3500, width: 3810, height: 3810 }
    const image = { ...imageBounds, height: 4500 }
    const result = calibrateUnderlayFromGrid(image, selection, 5, 5, footGrid)
    expect(result).toEqual({ boundsMm: { x: -2500, y: -4500, width: 12000, height: 9000 }, originMm: { x: -1500, y: -3500 }, scaleMismatch: 0 })
    expect(footGrid.originMm).toEqual({ x: -300, y: 600 })
    const skewed = calibrateUnderlayFromGrid(image, { ...selection, height: 3300 }, 5, 5, footGrid)!
    expect(skewed.scaleMismatch).toBeCloseTo(1 - 3300 / 3810)
    expect(skewed.boundsMm.width / skewed.boundsMm.height).toBeCloseTo(image.width / image.height)
  })

  it('rejects degenerate, unrepresentable and non-finite measurements', () => {
    const anchor = { x: 0, y: 0 }
    expect(calibrateUnderlayFromDistance(imageBounds, anchor, anchor, 1000)).toBeNull()
    expect(calibrateUnderlayFromDistance(imageBounds, anchor, { x: 0, y: 100 }, -1000)).toBeNull()
    expect(scaleUnderlayBoundsMm(imageBounds, anchor, Infinity)).toBeNull()
    expect(scaleUnderlayBoundsMm(imageBounds, anchor, 0.00001)).toBeNull()
    expect(calibrateUnderlayFromGrid(imageBounds, { ...imageBounds, width: 0 }, 5, 5, footGrid)).toBeNull()
    expect(calibrateUnderlayFromGrid(imageBounds, imageBounds, 0, 5, footGrid)).toBeNull()
  })
})
