import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type TerrainAreaV2 } from '@sceneweave/core'
import { drawWaterRelations2D, traceWaterFragment } from './water-relations-paint.js'

function lake(id: string, x: number, y: number, right: number, bottom: number, surfaceElevationMm = 200): TerrainAreaV2 {
  return { id, kind: 'water', material: 'water-stream', floorId: 'ground', visibility: 'public', elevationMm: -650, priority: 1,
    polygonMm: [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }],
    fluid: { liquid: 'water', mode: 'still', bank: 'rock', surfaceElevationMm } }
}

function canvas() {
  const commands = {
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(),
    clip: vi.fn(), fill: vi.fn(), stroke: vi.fn(), arc: vi.fn(),
  }
  return { ctx: commands as unknown as CanvasRenderingContext2D, commands }
}

describe('effective 2D water', () => {
  it('traces an exposed higher-priority source and suppresses its fully covered neighbour', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    const surface = lake('front', 2000, 2200, 8900, 7800)
    const covered = lake('back', 3300, 3500, 5700, 5500)
    surface.priority = 2
    doc.terrainAreas.push(surface, covered)
    doc.relations = { enabled: true }
    const view = filterWorldForAudience(doc, 'gm')
    const { ctx, commands } = canvas()
    expect(traceWaterFragment(ctx, view, covered)).toBe(false)
    expect(commands.moveTo).not.toHaveBeenCalled()
    expect(traceWaterFragment(ctx, view, surface)).toBe(true)
    expect(commands.moveTo).toHaveBeenCalledExactlyOnceWith(2000, 2200)
    expect(commands.closePath).toHaveBeenCalledOnce()
  })

  it('clips waterfall direction marks to the visible lower water and culls offscreen falls', () => {
    const doc = createBlankWorld({ widthMm: 14000, heightMm: 12000 })
    doc.relations = { enabled: true }
    doc.terrainAreas.push(lake('high', 2000, 2000, 7000, 8500, 1000), lake('low', 7000, 2000, 12000, 8500, -490))
    const view = filterWorldForAudience(doc, 'gm')
    const { ctx, commands } = canvas()
    drawWaterRelations2D(ctx, view, 'original', 20, { x: 6400, y: 2000, width: 1600, height: 4000 })
    expect(commands.clip).toHaveBeenCalledOnce()
    expect(commands.stroke).toHaveBeenCalledTimes(3)
    expect(commands.save).toHaveBeenCalledTimes(2)
    expect(commands.restore).toHaveBeenCalledTimes(2)
    commands.beginPath.mockClear()
    drawWaterRelations2D(ctx, view, 'original', 20, { x: 100, y: 100, width: 200, height: 200 })
    expect(commands.beginPath).not.toHaveBeenCalled()
  })
})
