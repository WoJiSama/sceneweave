import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankMapProject, filterWorldForAudience, type WorldViewV2 } from '@sceneweave/core'
import { createNaturalField, type GroundRuns } from '@sceneweave/terrain'
import { finishBuild } from './build-steps.js'
import { samplePixels, sampleSize } from './natural-samples.js'
import { createNaturalGroundTextures, startGroundRasters } from './natural-textures.js'

afterEach(() => vi.unstubAllGlobals())

const bounds = { minX: 0, minZ: 0, maxX: 19, maxZ: 11 }

function fixture() {
  const ground = filterWorldForAudience(createBlankMapProject({ widthMm: 19000, heightMm: 11000 }), 'player')
  ground.privacyMasks = [{ id: 'masked', floorId: ground.floor.id, holesMm: [],
    outerMm: [{ x: 50, y: 50 }, { x: 500, y: 50 }, { x: 500, y: 500 }] }]
  const platform = { ...ground, floor: { ...ground.floor, id: 'platform', nature: undefined } }
  const second = { ...ground, floor: { ...ground.floor, id: 'second' }, privacyMasks: [] }
  const requests: { view: WorldViewV2; detail: boolean }[] = []
  const { width, height } = sampleSize(bounds)
  const terminate = vi.fn()
  let send: (value: number) => void, fail: () => void
  vi.stubGlobal('Worker', class {
    onmessage!: (event: { data: unknown }) => void
    onmessageerror!: () => void
    terminate = terminate
    postMessage(data: typeof requests[number]) {
      requests.push(data)
      send = value => {
        const bytes = new Uint8Array(width * height * 4).fill(value)
        this.onmessage({ data: { colors: bytes, biomes: bytes, controls: bytes } })
      }
      fail = () => this.onmessageerror()
    }
  })
  return { platform, ground, second, requests, terminate, send: (value: number) => send(value), fail: () => fail() }
}

describe('composed natural floors', () => {
  it('produces the same ground texels with numeric and CSS color samplers', () => {
    const { ground } = fixture()
    const field = createNaturalField(ground)
    const area = { ...bounds, maxX: 2, maxZ: 2 }
    const css = finishBuild(samplePixels({ sample: field.sample }, area, 27))
    const packed = finishBuild(samplePixels({ ...field, sample() { throw new Error('unused') } }, area, 27))
    expect(packed).toEqual(css)
  })

  it('transfers sculpted heights without detaching the source or the three mounted channels', async () => {
    const { ground } = fixture()
    const rleMm = Array.from({ length: 8192 }, (_, i) => i % 2 ? (i % 4 === 1 ? 500 : -1500) : 1)
    ground.floor.heightfield = { cols: 64, rows: 64, originMm: { x: 0, y: 0 }, cellSizeMm: 500, rleMm }
    const expected = finishBuild(samplePixels(createNaturalField(ground), bounds, ground.floor.nature!.seed))
    type Request = { view: WorldViewV2; runs?: GroundRuns }
    let request!: Request, reply!: (event: { data: unknown }) => void
    const scope = { onmessage: (_event: { data: Request }) => {},
      postMessage(data: unknown, options: StructuredSerializeOptions) { reply({ data: structuredClone(data, options) }) } }
    vi.stubGlobal('self', scope)
    await import('./natural-ground.worker.js')
    vi.stubGlobal('Worker', class {
      onmessage!: typeof reply
      postMessage(data: Request, transfer: Transferable[]) {
        request = structuredClone(data, { transfer })
        reply = this.onmessage
      }
      terminate() {}
    })
    const task = startGroundRasters([ground])!
    try {
      const pixels = task.pixels.get(ground.floor.id)!
      const mounted = finishBuild(createNaturalGroundTextures(createNaturalField(ground), bounds, ground.floor.nature!.seed, ground, pixels))
      expect(request.runs).toHaveLength(1)
      expect(request.view.floor.heightfield!.rleMm).toEqual([])
      scope.onmessage({ data: request })
      expect(request.view.floor.heightfield).toEqual(ground.floor.heightfield)
      expect(ground.floor.heightfield.rleMm).toBe(rleMm)
      for (const channel of ['colors', 'biomes', 'controls'] as const) {
        expect(pixels[channel]).toBe(mounted.pixels[channel])
        expect(pixels[channel].every((value, i) => value === expected[channel][i])).toBe(true)
      }
      finishBuild(task.complete())
      for (const texture of [mounted.albedo, mounted.weights, mounted.response]) texture.dispose()
    } finally { task.dispose() }
  })

  it('samples sibling floors serially, reusing only the same filtered inputs under a volume union', () => {
    const { platform, ground, second, requests, send, terminate } = fixture()
    const task = startGroundRasters([platform, ground, second])!
    expect([...task.pixels.keys()]).toEqual([ground.floor.id, second.floor.id])
    expect(requests).toHaveLength(1)
    const first = task.pixels.get(ground.floor.id)!
    const field = { sample() { throw new Error('sampled') } }
    const wrap = (view: WorldViewV2) => finishBuild(createNaturalGroundTextures(field, bounds, view.floor.nature!.seed, view, first))
    const mount = wrap({ ...ground, privacyVolumes: [], enclosures: [] })
    expect(mount.pixels.colors).toBe(first.colors)
    expect(() => wrap({ ...ground, privacyMasks: [] })).toThrow('sampled')
    expect(() => wrap({ ...ground, audience: 'gm' })).toThrow('sampled')
    expect(() => wrap(second)).toThrow('sampled')
    send(19)
    expect(requests[1]).toMatchObject({ view: { floor: { id: 'second' } }, detail: false })
    send(29)
    finishBuild(task.complete())
    expect(mount.albedo.image.data?.[0]).toBe(19)
    expect(task.pixels.get(second.floor.id)!.biomes[0]).toBe(29)
    task.dispose()
    task.dispose()
    expect(terminate).toHaveBeenCalledTimes(1)
    mount.albedo.dispose()
    mount.weights.dispose()
    mount.response.dispose()
  })

  it('finishes only unfinished floors after a worker failure and ignores late responses', () => {
    const { ground, second, send, fail } = fixture()
    const task = startGroundRasters([ground, second])!
    send(19)
    fail()
    finishBuild(task.complete())
    send(99)
    expect(task.pixels.get(ground.floor.id)!.controls[0]).toBe(19)
    const expected = finishBuild(samplePixels(createNaturalField(second), bounds, second.floor.nature!.seed))
    expect(task.pixels.get(second.floor.id)!.colors.every((b, i) => b === expected.colors[i])).toBe(true)
    task.dispose()
  })

  it('can finish a capture synchronously without accepting a late overwrite', () => {
    const { ground, send, requests } = fixture()
    const task = startGroundRasters([ground])!
    finishBuild(task.complete())
    const pixels = task.pixels.get(ground.floor.id)!
    expect(pixels.colors[3]).toBe(255)
    send(99)
    expect(pixels.colors[3]).toBe(255)
    expect(requests).toHaveLength(1)
    task.dispose()
  })

  it('rejects mixed projections and stops issuing requests on cancellation', () => {
    const { ground, second, requests, send } = fixture()
    expect(startGroundRasters([ground, { ...second, audience: 'gm' }])).toBeUndefined()
    expect(startGroundRasters([ground, { ...second, sourceId: 'other' }])).toBeUndefined()
    const task = startGroundRasters([ground, second])!
    task.dispose()
    send(99)
    expect(requests).toHaveLength(1)
    expect(task.pixels.get(ground.floor.id)!.colors[0]).toBe(0)
  })
})
