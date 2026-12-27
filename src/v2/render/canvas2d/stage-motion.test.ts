import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience } from '@sceneweave/core'
import { collapsePose, InkSweep2D, sampleStagePart, STAGE_END_MS, SWEEP_MS, type StagePart } from './stage-motion.js'

function pose(wave: StagePart['wave'], delay: number, elapsed: number): StagePart {
  const part = { wave, delay, xMm: 500, yMm: 100, scale: 1, heightScale: 1, alpha: 1, progress: 0 }
  sampleStagePart(part, elapsed)
  return part
}

describe('live map transitions', () => {
  it('staggers the collapse inside the first 220 ms', () => {
    expect(collapsePose(0, 0)).toMatchObject({ alpha: 0.9, scale: 1 })
    expect(collapsePose(90, 0).scale).toBeLessThan(collapsePose(90, 1).scale)
    expect(collapsePose(220, 1).scale).toBeCloseTo(0.16)
    expect(collapsePose(220, 1).alpha).toBe(0)
  })

  it('keeps four overlapping wave windows and a small landing overshoot', () => {
    for (const [wave, start, end] of [[1, 140, 380], [2, 280, 560], [3, 420, 720], [4, 560, STAGE_END_MS]] as const) {
      expect(pose(wave, 0, start)).toMatchObject({ progress: 0, alpha: 0 })
      const mid = (start + end) / 2
      expect(pose(wave, 0, mid).progress).toBeGreaterThan(pose(wave, 1, mid).progress)
      expect(pose(wave, 1, end)).toMatchObject({ progress: 1, scale: 1, heightScale: 1, alpha: 1 })
    }
    expect(pose(3, 0, 420).scale).toBeCloseTo(0.22)
    expect(pose(3, 0, 539).scale).toBeCloseTo(1.07)
  })

  it('composites a single new bitmap for 420 ms and aborts on a backing size change', () => {
    const view = filterWorldForAudience(createBlankWorld(), 'gm')
    const createElement = vi.fn(() => ({ getContext: () => ({ canvas: {}, drawImage: vi.fn() }) }))
    const canvas = { width: 500, height: 400, ownerDocument: { createElement } } as unknown as HTMLCanvasElement
    const drawImage = vi.fn()
    const ctx = new Proxy({ canvas, drawImage }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D
    const transition = new InkSweep2D(canvas)
    expect(transition.started).toBe(false)
    expect(transition.draw(ctx, view, 840)).toBe(true)
    expect(transition.draw(ctx, view, 1050)).toBe(true)
    expect(createElement).toHaveBeenCalledTimes(1)
    expect(drawImage).toHaveBeenCalledWith(canvas, 0, 0)
    expect(transition.draw(ctx, view, 840 + SWEEP_MS)).toBe(false)
    const resized = new InkSweep2D({ width: 499, height: 400 } as HTMLCanvasElement)
    expect(resized.draw(ctx, view, 0)).toBe(false)
    expect(resized.started).toBe(false)
  })
})
