import { expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, WorldStore, type Audience } from '@sceneweave/core'
import {
  authoredSupportInputs, compileGeology, detailedGeologyTiles, editorSupportScene, offerGeologyTiles, prepareSpatialScene,
} from '@sceneweave/terrain'
import { packTile, restoreTile } from './geology-transfer.js'
import { prepareRockBakes, preparedRockFloor, startRockBakes, type RockBakeRequest, type RockBakeResponse } from './rock-bake.js'

function scene(id: string, top = 15000, audience: Audience = 'gm') {
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 24000 })
  doc.id = id
  doc.escarpments = [{ id: 'ridge', floorId: doc.floors[0].id, visibility: 'public', highSide: 'left', seed: 0,
    guideMm: [{ x: 0, y: 12000 }, { x: 32000, y: 12000 }],
    stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: top, overhangMm: 800 }] }]
  doc.relations = { enabled: false, spatialVersion: 2 }
  return prepareSpatialScene(filterSceneForAudience(doc, audience))
}

function firstOffer(id: string) {
  const source = scene(id)
  const floorId = source.floors[0].floor.id
  for (const job of detailedGeologyTiles(compileGeology(source), floorId)) {
    if (!job) continue
    const packed = packTile(job)
    const packet = structuredClone(packed, { transfer: [packed.coordinates.buffer, packed.ids.buffer] })
    expect(packed.coordinates.length).toBe(0)
    // Evict this tile from the ordinary process-local cache. The reply
    // should now be the only possible source of a precomputed match.
    const changed = scene(id, 14000)
    Array.from(compileGeology(changed).tiles(floorId))
    return { packet, tile: job.tile, floorId }
  }
  throw Error('Expected a detailed tile')
}

it('reprojects a lifted editor deck exactly and shares no authored support with other projections', () => {
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 24000 })
  doc.floors[0].elevationMm = 12500
  doc.terrainAreas[0].elevationMm = 12500
  doc.floors.push({ ...doc.floors[0], id: 'deck', index: 1, elevationMm: 16000, terrainDomain: 'none',
    surfaceHostFloorId: doc.floors[0].id })
  doc.relations = { enabled: false, spatialVersion: 2 }
  const store = new WorldStore(doc)
  store.addRoom({ floorId: 'deck', elevationMm: 16000, visibility: 'gm',
    polygonMm: [{ x: 2000, y: 2000 }, { x: 4400, y: 2000 }, { x: 4400, y: 4800 }, { x: 2000, y: 4800 }] })
  const snapshot = store.getSnapshot()
  const raw = editorSupportScene(snapshot)
  const source = prepareSpatialScene(raw)
  const { scene, authored } = structuredClone({ scene: source, authored: authoredSupportInputs(source)! })
  expect(scene.floors[1].rooms[0].elevationMm).toBe(12500)
  expect(authored[0]).toEqual({})
  expect(Object.keys(authored[1]).sort()).toEqual(['paths', 'props', 'rooms', 'walls'])
  expect(authored[1].rooms![0].elevationMm).toBe(16000)
  const projected = prepareSpatialScene({ ...scene, floors: scene.floors.map((view, i) => ({ ...view, ...authored[i] })) })
  expect(projected).toEqual(source)
  expect(authoredSupportInputs({ ...source, floors: [...source.floors].reverse() })).toBeUndefined()
  expect(authoredSupportInputs({ ...source, sourceId: 'other-source' })).toBeUndefined()
  expect(authoredSupportInputs(prepareSpatialScene(filterSceneForAudience(snapshot, 'gm')))).toBeUndefined()
  const player = prepareSpatialScene(filterSceneForAudience(snapshot, 'player'))
  expect(player.floors[1].rooms).toHaveLength(0)
  expect(authoredSupportInputs(player)).toBeUndefined()
})

it('preserves cliff winding, ownership and sub-mm precision through transferable buffers', () => {
  const id = 'terrain-exact'
  const { tile, packet, floorId } = firstOffer(id)
  const result = restoreTile(packet)!
  expect(JSON.stringify(result)).toBe(JSON.stringify(tile))
  const geology = compileGeology(scene(id))
  const restore = vi.fn(() => result)
  const release = offerGeologyTiles(geology, new Map([[packet.slot, { key: packet.key, restore }]]))
  try {
    expect([...geology.tiles(floorId)].includes(result)).toBe(true)
    expect([...geology.tiles(floorId)].includes(result)).toBe(true)
    expect(restore).toHaveBeenCalledOnce()
    expect(restoreTile({ ...packet, coordinates: packet.coordinates.subarray(3) })).toBeUndefined()
    expect(restoreTile({ ...packet, labels: [] })).toBeUndefined()
    packet.coordinates[0] = NaN
    expect(restoreTile(packet)).toBeUndefined()
  } finally { release() }
})

it('discards changed elevations, different projects and audiences, and unconsumed offers', () => {
  const id = 'terrain-stale'
  const { packet, floorId } = firstOffer(id)
  const restore = vi.fn(() => restoreTile(packet))
  const offers = new Map([[packet.slot, { key: packet.key, restore }]])
  for (const source of [scene(id, 13000), scene(id + '-other'), scene(id, 15000, 'player')]) {
    const geology = compileGeology(source)
    const release = offerGeologyTiles(geology, offers)
    try { expect([...geology.tiles(floorId)].length).toBeGreaterThan(0) } finally { release() }
  }
  const cancelled = compileGeology(scene(id))
  offerGeologyTiles(cancelled, offers)()
  expect([...cancelled.tiles(floorId)].length).toBeGreaterThan(0)
  expect(restore).not.toHaveBeenCalled()
})

it('cancels pending tile slices and bakes exactly once when the worker receives contact demand', async () => {
  const source = scene('contact-queue'), floorId = source.floors[0].floor.id
  const replies: RockBakeResponse[] = [], tasks: (() => void)[] = []
  const scope = {
    onmessage: undefined as undefined | ((event: { data: RockBakeRequest }) => void),
    postMessage(message: RockBakeResponse) { replies.push(message) },
  }
  vi.stubGlobal('self', scope)
  vi.stubGlobal('scheduler', { postTask(task: () => void) { tasks.push(task); return Promise.resolve() } })
  let clock = 0
  const time = vi.spyOn(performance, 'now').mockImplementation(() => clock += 8)
  try {
    await import('./rock-bake.worker.js')
    const send = (data: RockBakeRequest) => scope.onmessage!({ data })
    const copy = structuredClone(source)
    const ring = copy.floors[0].terrainAreas[0].polygonMm
    expect(Object.isFrozen(ring)).toBe(false)
    send({ kind: 'prepare', scene: copy, quality: 'balanced', useMainPlan: true,
      limits: [{ floorId, maxBytes: 65536 }] })
    expect(Object.isFrozen(ring)).toBe(true)
    expect(ring.every(p => Object.isFrozen(p))).toBe(true)
    expect(copy).toEqual(source)
    send({ kind: 'plans', plans: [] })
    expect(replies.map(r => r.kind)).toEqual(['plans'])
    expect(tasks).toHaveLength(1)
    send({ kind: 'contacts' })
    expect(replies[1]).toMatchObject({ kind: 'contacts', floorId })
    send({ kind: 'contacts' })
    tasks.shift()!()
    await Promise.resolve()
    expect(replies).toHaveLength(2)
    expect(tasks).toHaveLength(0)
  } finally { time.mockRestore(); vi.unstubAllGlobals() }
})

it('requests contacts only on first demand and releases the staged field with the bake', () => {
  const source = scene('contact-demand'), view = source.floors[0]
  const calls: string[] = []
  vi.stubGlobal('Worker', class {
    onmessage!: (event: { data: RockBakeResponse }) => void
    terminate() {}
    postMessage(task: RockBakeRequest) {
      calls.push(task.kind)
      if (task.kind === 'prepare') this.onmessage({ data: { kind: 'plans', exact: true, plans: null } })
      if (task.kind === 'contacts') this.onmessage({ data: { kind: 'contacts', floorId: view.floor.id, field: null } })
    }
  })
  const release = startRockBakes(source, 'balanced', undefined, true)
  try {
    const run = (contacts: boolean) => {
      const work = prepareRockBakes(source, 'balanced', contacts)
      for (let step = work.next(); !step.done; step = work.next()) expect(step.value).toBeUndefined()
    }
    run(false)
    expect(calls).toEqual(['prepare', 'plans'])
    expect(preparedRockFloor(view, source)?.contacts).toBeUndefined()
    run(true)
    run(true)
    expect(calls).toEqual(['prepare', 'plans', 'contacts'])
    expect(preparedRockFloor(view, source)?.contacts).toBeNull()
  } finally { release?.(); vi.unstubAllGlobals() }
  expect(preparedRockFloor(view, source)).toBeUndefined()
})

it.each([false, true])('only consumes a verified cliff reply while the original bake is active (abort=%s)', abort => {
  const id = 'terrain-worker-' + abort
  const { packet, tile, floorId } = firstOffer(id)
  const source = scene(id)
  const controller = new AbortController()
  let used = false
  const coordinates = packet.coordinates
  Object.defineProperty(packet, 'coordinates', { get() { used = true; return coordinates } })
  vi.stubGlobal('Worker', class {
    onmessage!: (event: { data: RockBakeResponse }) => void
    terminate() {}
    postMessage(task: RockBakeRequest) {
      if (task.kind !== 'prepare') return
      this.onmessage({ data: { kind: 'plans', exact: true, plans: null } })
      this.onmessage({ data: { kind: 'tile', packet } })
    }
  })
  const release = startRockBakes(source, 'high', controller.signal, true)
  try {
    if (abort) controller.abort()
    const tiles = [...compileGeology(source).tiles(floorId)]
    expect(used).toBe(!abort)
    expect(tiles.some(t => JSON.stringify(t) === JSON.stringify(tile))).toBe(true)
  } finally { release?.(); vi.unstubAllGlobals() }
})
