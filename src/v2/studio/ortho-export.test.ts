import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience } from '@sceneweave/core'
import { worldMmToScreen } from '@sceneweave/render-canvas2d'
import { orthoRasterFrame } from './ortho-export.js'
import { prepareUvtt } from './UvttProof.js'

describe('orthographic raster export', () => {
  it('matches the image origin and integer grid scale for a fractional raster edge', () => {
    const bounds = { x: -1805, y: 927, width: 9221, height: 6770 }
    const frame = orthoRasterFrame(bounds, { pixelPerMeter: 84 })
    expect(frame.viewport.widthPx).toBe(775)
    expect(frame.viewport.heightPx).toBe(569)
    const origin = worldMmToScreen(bounds, frame.viewport)
    const next = worldMmToScreen({ x: bounds.x + 1500, y: bounds.y + 1500 }, frame.viewport)
    expect(origin.x).toBeCloseTo(0, 8)
    expect(origin.y).toBeCloseTo(0, 8)
    expect(next.x).toBeCloseTo(126, 8)
    expect(next.y).toBeCloseTo(126, 8)
    expect(frame.width).toBeCloseTo(774.564, 8)
    expect(frame.height).toBeCloseTo(568.68, 8)
  })

  it('passes the UVTT frame and filtered view to the chosen raster renderer and reuses its PNG', async () => {
    const doc = createBlankWorld()
    const view = filterWorldForAudience(doc, 'player')
    const render = vi.fn(async () => ({
      width: 512, height: 512, toDataURL: () => 'data:image/png;base64,cG5n',
    }) as HTMLCanvasElement)
    const proof = prepareUvtt(view, 1024, false, false, render, false)!
    expect(proof).toBeTruthy()
    const [result, reused] = await Promise.all([proof.read(), proof.read()])
    const options = { boundsMm: view.boundsMm, showBuildingRoofs: false, showGrid: false,
      pixelPerMeter: proof.pixelsPerGrid * 1000 / (view.grid?.sizeMm ?? 1000) }
    expect(render).toHaveBeenCalledWith(view, expect.objectContaining(options), expect.any(AbortSignal))
    expect(render).toHaveBeenCalledOnce()
    expect(result).toBe(reused)
    expect(result.data.image).toBe('cG5n')
    expect(result.data.resolution.pixels_per_grid).toBe(proof.pixelsPerGrid)
  })
})
