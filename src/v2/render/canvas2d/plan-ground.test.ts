import { afterEach, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience } from '@sceneweave/core'
import { bindGeologyToView, geologyForView, prepareSpatialScene } from '@sceneweave/terrain'
import { PlanGround2D, type PlanGroundInput, type PlanGroundResult } from './plan-ground.js'

const jobs: TestWorker[] = []
class TestWorker {
  onmessage!: (event: { data: PlanGroundResult }) => void
  onmessageerror!: () => void
  input!: PlanGroundInput
  terminate = vi.fn()
  postMessage(input: PlanGroundInput) { this.input = input; jobs.push(this) }
}

function setup() {
  vi.stubGlobal('Worker', TestWorker)
  const doc = createBlankWorld()
  doc.environment.globalWaterLevelMm = 0
  doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 2, rows: 2, rleMm: [4, 1000] }
  doc.assets.secret = { id: 'secret', mimeType: 'image/png' }
  return { ground: new PlanGround2D(), host: {} as Document, redraw: vi.fn(),
    gm: prepareSpatialScene(filterSceneForAudience(doc, 'gm')),
    player: prepareSpatialScene(filterSceneForAudience(doc, 'player')) }
}

afterEach(() => { jobs.length = 0; vi.unstubAllGlobals(); vi.useRealTimers() })

it('does not publish stale terrain to another audience and excludes asset and note payloads', () => {
  const { ground, host, redraw, gm, player } = setup()
  const view = player.floors[0]
  ground.prepare(gm.floors[0], gm, host, redraw)
  expect(jobs[0].input.scene.floors[0]).toMatchObject({ assets: {}, notes: [] })
  ground.prepare(view, player, host, redraw)
  expect(jobs[0].terminate).toHaveBeenCalledOnce()
  jobs[0].onmessage({ data: { walls: [], ocean: [] } })
  expect(redraw).not.toHaveBeenCalled()
  expect(ground.forView(view)).toBeNull()
  expect(ground.forView(gm.floors[0])).toBeUndefined()
  jobs[1].onmessage({ data: { walls: [], ocean: [] } })
  expect(redraw).toHaveBeenCalledOnce()
  const updated = bindGeologyToView({ ...view, props: [] }, geologyForView(view))
  ground.prepare(updated, { ...player, floors: [updated] }, host, redraw)
  expect(ground.forView(updated)).toEqual({ walls: [], ocean: [] })
  expect(jobs).toHaveLength(2)
  ground.prepare(view, gm, host, redraw)
  expect(ground.forView(view)).toBeUndefined()
  expect(jobs).toHaveLength(2)
})

it('falls back to synchronous geometry after an unreadable or stalled worker and cancels on disposal', () => {
  vi.useFakeTimers()
  const { ground, host, redraw, gm, player } = setup()
  ground.prepare(gm.floors[0], gm, host, redraw)
  jobs[0].onmessageerror()
  expect(ground.forView(gm.floors[0])).toBeUndefined()
  ground.prepare(player.floors[0], player, host, redraw)
  vi.advanceTimersByTime(30000)
  expect(ground.pending).toBe(false)
  expect(ground.forView(player.floors[0])).toBeUndefined()
  ground.prepare(gm.floors[0], gm, host, redraw)
  ground.cancel()
  jobs[2].onmessage({ data: { walls: [], ocean: [] } })
  expect(redraw).toHaveBeenCalledTimes(2)
  expect(jobs.every(job => job.terminate.mock.calls.length === 1)).toBe(true)
})
