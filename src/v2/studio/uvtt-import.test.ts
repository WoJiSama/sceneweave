import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, measureGridBounds, WorldStore } from '@sceneweave/core'
import type { TacticalGridV2 } from '@sceneweave/core'
import { buildUvttDocument } from '@sceneweave/exporters'
import { buildWorldFromUvtt, parseUvttMap } from './uvtt-import.js'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='

describe('Universal VTT import', () => {
  it.each([1000, 1500, 1524])('restores grid coordinates, a door gap and an editable light at %i mm per cell', gridSizeMm => {
    const originMm = { x: 400, y: -300 }
    const worldPoint = (x: number, y: number) => ({ x: Math.round(x * gridSizeMm) + originMm.x, y: Math.round(y * gridSizeMm) + originMm.y })
    const unit = gridSizeMm === 1524 ? 'ft' : 'm'
    const grid: TacticalGridV2 = { kind: 'square', sizeMm: gridSizeMm, unit, originMm }
    const doc = createBlankWorld({ theme: 'indoor', grid, name: '原地图' })
    doc.floors[0].boundsMm = { ...worldPoint(-2, -1), width: 8 * gridSizeMm, height: 6 * gridSizeMm }
    const floorId = doc.floors[0].id
    const store = new WorldStore(doc)
    const [wallId] = store.addWallChain({ floorId, pointsMm: [worldPoint(-1, 1), worldPoint(5, 1)] })
    expect(store.addOpening(wallId, { kind: 'door', widthMm: gridSizeMm, centerOffsetMm: 3 * gridSizeMm, state: 'open' })).toBeTruthy()
    expect(store.addLight({ floorId, positionMm: worldPoint(-1, 0), visibility: 'public', elevationMm: 2000,
      radiusMm: gridSizeMm * 2, intensity: .75, color: '#f2cfa2' })).toBeTruthy()
    const exported = buildUvttDocument(filterWorldForAudience(store.getSnapshot(), 'gm'), { pixelsPerGrid: 82 })
    const imported = buildWorldFromUvtt(parseUvttMap(JSON.stringify(exported)), { gridSizeMm, unit, name: '导入地图' })
    expect(imported.grid).toEqual({ ...grid, originMm: { x: 0, y: 0 } })
    expect(imported.floors[0].boundsMm).toEqual({ x: -2 * gridSizeMm, y: -gridSizeMm, width: 8 * gridSizeMm, height: 6 * gridSizeMm })
    expect(imported.walls).toHaveLength(1)
    expect(imported.walls[0].openings).toMatchObject([{ kind: 'door', state: 'open', widthMm: gridSizeMm, secret: false }])
    expect(imported.lights[0]).toMatchObject({ positionMm: { x: -gridSizeMm, y: 0 }, color: '#f2cfa2', radiusMm: gridSizeMm * 2 })

    const reexported = buildUvttDocument(filterWorldForAudience(imported, 'gm'), { pixelsPerGrid: 82 })
    expect(reexported.resolution).toEqual(exported.resolution)
    expect(reexported.line_of_sight).toEqual(exported.line_of_sight)
    expect(reexported.lights).toEqual(exported.lights)
    expect(reexported.portals).toEqual(exported.portals)
  })

  it.each(['fractional', 'padded'])('keeps the wall and light fixed for a %s export from a shifted grid origin', extent => {
    const grid: TacticalGridV2 = { kind: 'square', sizeMm: 1524, unit: 'ft', originMm: { x: 100, y: -340 } }
    const doc = createBlankWorld({ theme: 'indoor', grid })
    const boundsMm = { x: -662, y: -1483, width: 7620, height: 3810 }
    doc.floors[0].boundsMm = boundsMm
    const floorId = doc.floors[0].id
    const store = new WorldStore(doc)
    const [wallId] = store.addWallChain({
      floorId, pointsMm: [{ x: -462, y: 660 }, { x: 5987, y: 660 }],
    })
    expect(store.addOpening(wallId, { kind: 'window', widthMm: 848, centerOffsetMm: 2400 })).toBeTruthy()
    expect(store.addLight({
      floorId, positionMm: { x: 1100, y: 2260 }, elevationMm: 1000, color: '#9c67e8',
      radiusMm: 1600, intensity: 1, visibility: 'public',
    })).toBeTruthy()
    const exportedBounds = extent === 'padded' ? measureGridBounds(boundsMm, grid).paddedBoundsMm : boundsMm
    if (!exportedBounds) throw new Error('Expected eligible UVTT bounds')
    const exported = buildUvttDocument(filterWorldForAudience(store.getSnapshot(), 'gm'), { boundsMm: exportedBounds })
    expect(exported.resolution.map_origin).toEqual(extent === 'padded' ? { x: -1, y: -1 } : { x: -.5, y: -.75 })
    const imported = buildWorldFromUvtt(parseUvttMap(JSON.stringify(exported)), {
      name: '新图', gridSizeMm: grid.sizeMm, unit: grid.unit,
    })
    expect(imported.floors[0].boundsMm).toEqual({
      ...exportedBounds, x: exportedBounds.x - grid.originMm.x, y: exportedBounds.y - grid.originMm.y,
    })
    expect(imported.walls[0]).toMatchObject({ startMm: { x: -562, y: 1000 }, endMm: { x: 5887, y: 1000 } })
    // UVTT lacks a portal type. The geometric opening survives the window-to-door conversion.
    expect(imported.walls[0].openings[0]).toMatchObject({ widthMm: 848, centerOffsetMm: 2400, kind: 'door' })
    expect(imported.lights[0]).toMatchObject({ positionMm: { x: 1000, y: 2600 }, radiusMm: 1600, color: '#9c67e8' })
  })

  it('aligns the private bitmap, preserves a typed window and keeps overlapping entries hidden', () => {
    const parsed = parseUvttMap(JSON.stringify({
      format: '0.2',
      resolution: { map_origin: { x: -1, y: -1 }, map_size: { x: 1, y: 1 }, pixels_per_grid: 1 },
      image: png,
      line_of_sight: [[{ x: -1, y: -.5 }, { x: 0, y: -.5 }]],
      objects_line_of_sight: [[{ x: -.75, y: -.75 }, { x: -.5, y: -.75 }, { x: -.5, y: -.6 }]],
      portals: [{
        position: { x: -.5, y: -.5 }, bounds: [{ x: -.75, y: -.5 }, { x: -.25, y: -.5 }],
        closed: true, kind: 'window',
      }],
    }))
    const doc = buildWorldFromUvtt(parsed, { name: '旧城仓库', gridSizeMm: 1000, unit: 'm' })
    expect(doc.floors[0].underlay).toMatchObject({
      visibility: 'gm', boundsMm: { x: -1000, y: -1000, width: 1000, height: 1000 },
    })
    expect(doc.walls[0].openings[0]).toMatchObject({ kind: 'window', secret: true })
    expect(doc.walls.slice(1)).toEqual([
      expect.objectContaining({ layerId: doc.layers![0].id, blocksMovement: false }),
      expect.objectContaining({ layerId: doc.layers![0].id, blocksMovement: false }),
    ])
    const player = filterWorldForAudience(doc, 'player')
    expect(player.floor.underlay).toBeUndefined()
    expect(player.assets).toEqual({})
    expect(player.walls.flatMap(wall => wall.openings)).toHaveLength(0)
  })

  it('rejects corrupt image content, pixel dimensions that disagree with the grid, and unsafe geometry', () => {
    const valid = { resolution: { map_size: { x: 1, y: 1 }, pixels_per_grid: 1 }, image: png }
    expect(() => parseUvttMap(JSON.stringify({ ...valid, image: 'c29tZSBkYXRh' }))).toThrow('位图无效')
    expect(() => parseUvttMap(JSON.stringify({ ...valid, resolution: { ...valid.resolution, pixels_per_grid: 99 } }))).toThrow('像素尺寸')
    expect(() => parseUvttMap(JSON.stringify({
      ...valid,
      line_of_sight: [[{ x: 1e12, y: 0 }, { x: 1, y: 1 }]],
    }))).toThrow('坐标')
    expect(() => parseUvttMap('{"constructor":{}}')).toThrow('Unsafe JSON key')
  })
})
