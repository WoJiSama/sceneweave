/// <reference types="vitest/importMeta" />
import { filterWorldForAudience } from '../core/audience.js'
import { WorldStore } from '../core/commands.js'
import { createBlankWorld } from '../core/starter-scenes.js'
import { aiPlanSchema, applyAiPlanToStore, buildAiSystemPrompt, parseAiPlanFromText, summarizeWorldForAiPrompt, requestAiMapPlan,
  AI_PROVIDER_PRESETS, type AiOperationV2, type AiPlanV2, type AiProviderKind } from './index.js'

const { test, expect, vi } = import.meta.vitest!
const patch = (...operations: AiOperationV2[]): AiPlanV2 => ({ mode: 'patch', summary: '修改场景', operations })
const origin = { x: 0, y: 0 }
const positionMm = { x: 500, y: 500 }
const polygonMm = [origin, { x: 3000, y: 0 }, { x: 3000, y: 3000 }, { x: 0, y: 3000 }]
const raw = JSON.stringify(patch({ type: 'setName', name: '西门' }))
const newStore = () => new WorldStore(createBlankWorld())

test('parses raw plans and fenced JSON amid prose, preserving literal fences in JSON strings', () => {
  for (const text of [raw, '```json\r\n' + raw + '\r\n```', 'Result\n```\n' + raw + '\n```\nDone']) {
    expect(parseAiPlanFromText(text)).toEqual(JSON.parse(raw))
  }
  expect(parseAiPlanFromText(JSON.stringify({ ...patch(), summary: '```' })).summary).toBe('```')
})
test('rejects unknown fields, invalid enums, large batches, invalid worlds and unsafe keys', () => {
  const world = createBlankWorld()
  const invalid = [
    { ...patch(), spare: true }, { ...patch(), operations: Array(129).fill({ type: 'clearFloor' }) },
    { ...patch(), operations: [{ type: 'setEnvironment', patch: { weather: 'rain', wind: 2 } }] },
    { ...patch(), operations: [{ type: 'addPrivacyMask', polygonMm: [{ x: 1.5, y: 2, z: 3 }, ...polygonMm] }] },
    { ...patch(), operations: [{ type: 'addOpening', wallId: 'wall', kind: 'arch', centerOffsetMm: 200.1 }] },
    { mode: 'replace', summary: '', world: { ...world, environment: { ...world.environment, timeOfDay: 'midnight' } } },
    { mode: 'replace', summary: '', world: { ...createBlankWorld(), floors: [] } },
  ]
  for (const plan of invalid) expect(() => parseAiPlanFromText(JSON.stringify(plan))).toThrow()
  for (const key of ['__proto__', 'prototype', 'constructor']) {
    const unsafe = raw.replace('"type":', `"extras":{"${key}":{}},"type":`)
    expect(() => parseAiPlanFromText(unsafe)).toThrow(/Unsafe JSON key/)
    const world = { ...createBlankWorld(), extras: { [key]: {} } }
    expect(() => parseAiPlanFromText(JSON.stringify({ mode: 'replace', summary: '', world }))).toThrow(/Unsafe JSON key/)
  }
})

test('validates strict switchPack options and keeps setPackId limited to its original fields', () => {
  for (const options of [{}, { syncProps: true }, { syncProps: false, syncBuildings: true, syncSurfaces: false }]) {
    const plan = patch({ type: 'switchPack', packId: 'modern-urban', ...options })
    expect(aiPlanSchema.parse(plan)).toEqual(plan)
  }
  for (const operation of [
    { type: 'switchPack', packId: '' }, { type: 'switchPack', packId: null },
    { type: 'switchPack', packId: 'modern-urban', syncProps: 'true' },
    { type: 'switchPack', packId: 'modern-urban', syncBuildings: null },
    { type: 'switchPack', packId: 'modern-urban', syncSurfaces: 1 },
    { type: 'switchPack', packId: 'modern-urban', extra: true },
    ...['syncProps', 'syncBuildings', 'syncSurfaces'].map(key => ({ type: 'setPackId', packId: 'modern-urban', [key]: true })),
  ]) expect(aiPlanSchema.safeParse({ ...patch(), operations: [operation] }).success).toBe(false)
  const legacy = patch({ type: 'setPackId', packId: 'modern-urban' })
  expect(aiPlanSchema.parse(legacy)).toEqual(legacy)
})

test.each([
  {}, { syncProps: false, syncBuildings: false, syncSurfaces: false },
  { syncProps: true, syncBuildings: false, syncSurfaces: false },
  { syncProps: false, syncBuildings: true, syncSurfaces: false },
  { syncProps: false, syncBuildings: false, syncSurfaces: true },
])('executes switchPack across floors with options %j in one undoable turn', options => {
  const store = newStore()
  const upper = store.addFloor({ name: 'Upper' })!
  expect(applyAiPlanToStore(store, patch(
    { type: 'addRoom', name: 'House', polygonMm, packId: 'cyberpunk-industrial' },
    { type: 'addProp', name: 'Custom crate', category: 'crate', positionMm },
    { type: 'addProp', name: 'Custom lamp', category: 'street-lamp', positionMm, packId: 'cyberpunk-industrial' },
    { type: 'addPath', kind: 'road', centerlineMm: [origin, positionMm], widthMm: 900, material: 'path-gravel' },
  ), upper).ok).toBe(true)
  const before = store.getSnapshot()
  const listener = vi.fn()
  store.subscribe(listener)
  expect(applyAiPlanToStore(store, patch({ type: 'switchPack', packId: 'modern-urban', ...options })))
    .toMatchObject({ ok: true, appliedCount: 1, errors: [] })
  const after = store.getSnapshot()
  expect(after.packId).toBe('modern-urban')
  const syncProps = options.syncProps ?? true
  const syncBuildings = options.syncBuildings ?? true
  const syncSurfaces = options.syncSurfaces ?? true
  for (const entities of [after.buildings, after.rooms, after.walls]) {
    expect(entities.length).toBeGreaterThan(0)
    entities.forEach(entity => expect(entity.packId).toBe(syncBuildings ? undefined
      : [...before.buildings, ...before.rooms, ...before.walls].find(old => old.id === entity.id)?.packId ?? before.packId))
  }
  after.props.forEach((prop, index) => expect(prop.packId).toBe(syncProps ? undefined : before.props[index].packId ?? before.packId))
  for (const entities of [after.terrainAreas, after.paths]) {
    expect(entities.length).toBeGreaterThan(0)
    entities.forEach(entity => expect(entity.packId).toBe(syncSurfaces ? undefined : before.packId))
  }
  expect(after.props.map(prop => prop.name)).toEqual(['Custom crate', 'Custom lamp'])
  expect(listener).toHaveBeenCalledTimes(1)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toBe(before)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toBe(after)
})

test('setPackId only changes the document pack and failed switchPack rolls back the whole turn', () => {
  const store = newStore()
  expect(applyAiPlanToStore(store, patch(
    { type: 'addRoom', name: 'House', polygonMm, packId: 'cyberpunk-industrial' },
    { type: 'addProp', name: 'Crate', category: 'crate', positionMm, packId: 'fantasy-medieval' },
  )).ok).toBe(true)
  const before = store.getSnapshot()
  expect(applyAiPlanToStore(store, patch({ type: 'setPackId', packId: 'modern-urban' })).ok).toBe(true)
  const after = store.getSnapshot()
  expect(after).toEqual({ ...before, packId: 'modern-urban' })
  const report = applyAiPlanToStore(store, patch({ type: 'setName', name: 'Uncommitted' }, { type: 'switchPack', packId: ' ' }))
  expect(report).toMatchObject({ ok: false, appliedCount: 0 })
  expect(report.errors[0]).toContain('switchPack')
  expect(store.getSnapshot()).toBe(after)
})

test('passes entity pack overrides through all add and update operations and removes keys on null', () => {
  const store = newStore()
  expect(applyAiPlanToStore(store, patch(
    { type: 'addRoom', name: 'House', polygonMm, packId: 'modern-urban' },
    { type: 'addWall', startMm: { x: 5000, y: 0 }, endMm: { x: 5000, y: 5000 }, packId: 'modern-urban' },
    { type: 'addProp', name: 'Cart', category: 'handcart', positionMm, packId: 'modern-urban' },
    { type: 'addTerrainArea', kind: 'ground', polygonMm, material: 'ground-grass', packId: 'modern-urban' },
    { type: 'addPath', kind: 'road', centerlineMm: [origin, positionMm], widthMm: 900, material: 'path-gravel', packId: 'modern-urban' },
  ))).toMatchObject({ ok: true, appliedCount: 5 })
  const doc = store.getSnapshot()
  const room = doc.rooms[0], wall = doc.walls.find(wall => wall.startMm.x === 5000)!, prop = doc.props[0]
  const area = doc.terrainAreas.find(area => area.packId === 'modern-urban')!, path = doc.paths[0]
  const operations = [
    { type: 'updateRoom', roomId: room.id }, { type: 'updateWall', wallId: wall.id },
    { type: 'updateProp', propId: prop.id }, { type: 'updateTerrainArea', terrainAreaId: area.id },
    { type: 'updatePath', pathId: path.id },
  ] as const
  for (const entity of [room, wall, prop, area, path]) expect(entity.packId).toBe('modern-urban')
  for (const packId of ['cyberpunk-industrial', null]) {
    const plan = patch(...operations.map(operation => ({ ...operation, packId })))
    expect(aiPlanSchema.parse(plan)).toEqual(plan)
    expect(applyAiPlanToStore(store, plan)).toMatchObject({ ok: true, appliedCount: 5 })
    const after = store.getSnapshot()
    const ids = new Set([room.id, wall.id, prop.id, area.id, path.id])
    for (const entity of [...after.rooms, ...after.walls, ...after.props, ...after.terrainAreas, ...after.paths].filter(entity => ids.has(entity.id))) {
      if (packId === null) expect(entity).not.toHaveProperty('packId')
      else expect(entity.packId).toBe(packId)
    }
  }
  const upper = store.addFloor({ name: 'Upper' })!
  for (const operation of operations) {
    const before = store.getSnapshot()
    expect(applyAiPlanToStore(store, patch({ ...operation, packId: 'modern-urban' }), upper).ok).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    for (const packId of ['', 7, false]) {
      expect(aiPlanSchema.safeParse({ ...patch(), operations: [{ ...operation, packId }] }).success).toBe(false)
    }
  }
})

test.each(['street-lamp', 'stone-well', 'handcart', 'notice-board', 'wooden-fence', 'hay-bale'] as const)('accepts the %s category and advertises pack migration and wear', category => {
  const store = newStore()
  expect(applyAiPlanToStore(store, patch({ type: 'addProp', name: category, category, positionMm })).ok).toBe(true)
  const prompt = buildAiSystemPrompt()
  for (const text of [category, 'switchPack', 'syncProps', 'syncBuildings', 'syncSurfaces', 'weathering', 'clean|lived-in|weathered|ruined']) {
    expect(prompt).toContain(text)
  }
  for (const weathering of ['clean', 'lived-in', 'weathered', 'ruined'] as const) {
    expect(applyAiPlanToStore(store, patch({ type: 'setEnvironment', patch: { weathering } })).ok).toBe(true)
    expect(store.getSnapshot().environment.weathering).toBe(weathering)
  }
})

test.each([NaN, Infinity, -Infinity, '2450.5', 'wide', true, {}, Number.MAX_VALUE])(
  'rejects invalid millimetre input %j in patch and replace plans', value => {
    const operation = { type: 'addProp', name: 'Crate', category: 'crate', positionMm: { x: value, y: 0 } }
    expect(() => aiPlanSchema.parse({ ...patch(), operations: [operation] })).toThrow()
    const world = createBlankWorld()
    const floor = world.floors[0]
    const floors = [{ ...floor, boundsMm: { ...floor.boundsMm, width: value } }]
    expect(() => aiPlanSchema.parse({ mode: 'replace', summary: '', world: { ...world, floors } })).toThrow()
  },
)

test('rounds patch coordinates and dimensions before applying a turn', () => {
  const plan = parseAiPlanFromText(JSON.stringify(patch(
    { type: 'addWall', startMm: { x: -0.4, y: 1200.0001 }, endMm: { x: 4800.4, y: 1200.0001 }, thicknessMm: 219.6, heightMm: 2450.5 },
    { type: 'addOpening', wallId: '@wall:1', kind: 'door', centerOffsetMm: 1500.5, widthMm: 900.49 },
    { type: 'addProp', name: 'Lantern', category: 'lantern', positionMm: { x: 2000.5, y: 1000.4 },
      sizeMm: { width: 600.5, depth: 580.3, height: 0.4 }, rotationDeg: 22.75, elevationMm: 1200.0001,
      glow: { color: '#ffb35c', radiusMm: 1250.5, intensity: 0.45 } },
    { type: 'addLight', positionMm: { x: 550.49, y: 1100.5 }, color: '#ffb35c', radiusMm: 800.5, intensity: 0.5, elevationMm: 1250.5 },
    { type: 'addPath', kind: 'road', material: 'path-gravel', centerlineMm: [origin, { x: 2500.5, y: 2000.4 }],
      widthMm: 900.5, elevationMm: -250.6 },
  )))
  const store = newStore()
  expect(applyAiPlanToStore(store, plan)).toMatchObject({ ok: true, appliedCount: 5, errors: [] })
  const { walls: [wall], props: [prop], lights: [light], paths: [path] } = store.getSnapshot()
  expect(wall).toMatchObject({ startMm: { x: 0, y: 1200 }, endMm: { x: 4800, y: 1200 }, thicknessMm: 220, heightMm: 2451,
    openings: [{ centerOffsetMm: 1501, widthMm: 900 }] })
  expect(Object.is(wall.startMm.x, 0)).toBe(true)
  expect(prop).toMatchObject({ positionMm: { x: 2001, y: 1000 }, sizeMm: { width: 601, depth: 580, height: 0 },
    rotationDeg: 22.75, elevationMm: 1200, glow: { radiusMm: 1251, intensity: 0.45 } })
  expect(light).toMatchObject({ positionMm: { x: 550, y: 1101 }, radiusMm: 801, elevationMm: 1251, intensity: 0.5 })
  expect(path).toMatchObject({ centerlineMm: [origin, { x: 2501, y: 2000 }], widthMm: 901, elevationMm: -251 })
})

test('rounds replace blueprint bounds and nested measurements before applying', () => {
  const world = createBlankWorld({ name: 'Rounded blueprint' })
  const floor = world.floors[0]
  floor.boundsMm = { x: -0.4, y: -10.6, width: 24000.5, height: 18000.0001 }
  floor.elevationMm = 1200.0001
  world.terrainAreas[0].polygonMm[0] = { x: 1.5, y: 2.49 }
  world.environment.sunAzimuthDeg = 135.25
  world.extras = { positionMm: { x: 1.5, y: 2.49 } }
  world.walls.push({ id: 'span', floorId: floor.id, startMm: { x: 0.2, y: 0.2 }, endMm: { x: 4800.1, y: 0.2 },
    thicknessMm: 220.5, heightMm: 2700.1, elevationMm: 1200.0001, style: 'tavern-masonry',
    roomIds: [], blocksSight: true, blocksMovement: true, openings: [{ id: 'entry', wallId: 'span', kind: 'door',
      centerOffsetMm: 650.5, widthMm: 900.2, sillMm: 0.4, heightMm: 2000.5, state: 'closed', locked: false, secret: false, revealed: false }] })
  world.props.push({ id: 'lantern', floorId: floor.id, name: 'Lantern', category: 'lantern', positionMm: { x: 2450.5, y: 2200.4 },
    sizeMm: { width: 200.1, depth: 235.5, height: 440.49 }, rotationDeg: 15.25, elevationMm: 1200.0001,
    layer: 'object', visibility: 'public', glow: { color: '#ffb35c', radiusMm: 501.5, intensity: 0.8 } })
  const plan = parseAiPlanFromText(JSON.stringify({ mode: 'replace', summary: '', world }))
  const store = newStore()
  expect(applyAiPlanToStore(store, plan)).toMatchObject({ ok: true, appliedCount: 1, errors: [] })
  const after = store.getSnapshot()
  expect(after.floors[0]).toMatchObject({ elevationMm: 1200, boundsMm: { x: 0, y: -11, width: 24001, height: 18000 } })
  expect(after.terrainAreas[0].polygonMm[0]).toEqual({ x: 2, y: 2 })
  expect(after.walls[0]).toMatchObject({ startMm: origin, endMm: { x: 4800, y: 0 }, thicknessMm: 221,
    heightMm: 2700, elevationMm: 1200, openings: [{ centerOffsetMm: 651, widthMm: 900, sillMm: 0, heightMm: 2001 }] })
  expect(after.props[0]).toMatchObject({ positionMm: { x: 2451, y: 2200 }, sizeMm: { width: 200, depth: 236, height: 440 },
    rotationDeg: 15.25, elevationMm: 1200, glow: { radiusMm: 502, intensity: 0.8 } })
  expect(after.environment.sunAzimuthDeg).toBe(135.25)
  expect(after.extras).toEqual(world.extras)
})

test('keeps a fractional center when replacement rounding would make an exact-fit opening invalid', () => {
  const source = newStore()
  const wallId = source.addWall({ floorId: source.getSnapshot().floors[0].id, startMm: origin, endMm: { x: 1501, y: 0 } })!
  expect(source.addOpening(wallId, { kind: 'door', centerOffsetMm: 750, widthMm: 1401 })).toBeTruthy()
  const world = structuredClone(source.getSnapshot())
  world.walls[0].openings[0].widthMm = 1501
  world.floors[0].elevationMm = 1200.0001
  const store = newStore()
  expect(applyAiPlanToStore(store, { mode: 'replace', summary: '', world }).ok).toBe(true)
  expect(store.getSnapshot().walls[0].openings[0]).toMatchObject({ centerOffsetMm: 750.5, widthMm: 1501 })
  expect(store.getSnapshot().floors[0].elevationMm).toBe(1200)
})

test('clamps AI openings to both wall ends and trims oversized widths', () => {
  const store = newStore()
  const plan = patch(
    { type: 'addWall', startMm: origin, endMm: { x: 4800, y: 0 } },
    { type: 'addOpening', wallId: '@wall:1', kind: 'door', centerOffsetMm: 200.1, widthMm: 900.1 },
    { type: 'addOpening', wallId: '@wall:1', kind: 'window', centerOffsetMm: 5000.1, widthMm: 900 },
    { type: 'addWall', startMm: { x: 0, y: 6000 }, endMm: { x: 1501, y: 6000 } },
    { type: 'addOpening', wallId: '@wall:4', kind: 'door', centerOffsetMm: -200.1, widthMm: 2000 },
  )
  expect(applyAiPlanToStore(store, plan)).toMatchObject({ ok: true, appliedCount: 5, stats: { openingsAdded: 3 } })
  const [long, short] = store.getSnapshot().walls
  expect(long.openings).toMatchObject([{ centerOffsetMm: 500, widthMm: 900 }, { centerOffsetMm: 4300, widthMm: 900 }])
  expect(short.openings).toMatchObject([{ centerOffsetMm: 750.5, widthMm: 1401 }])
})

test.each(['@wall:2', 'missing'])('aborts an opening turn for unusable wall %s', wallId => {
  const store = newStore()
  const before = store.getSnapshot()
  const plan = patch(
    { type: 'setName', name: 'Uncommitted' },
    { type: 'addWall', startMm: origin, endMm: { x: 80, y: 0 } },
    { type: 'addOpening', wallId, kind: 'door', centerOffsetMm: 20, widthMm: 900 },
  )
  const report = applyAiPlanToStore(store, plan)
  expect(report).toMatchObject({ ok: false, appliedCount: 0, stats: { openingsAdded: 0 } })
  expect(report.errors[0]).toContain('addOpening')
  expect(store.getSnapshot()).toBe(before)
})

test('commits a complete turn once, attaches doors and hides a secret room and its contents', () => {
  const store = newStore()
  const before = store.getSnapshot()
  const listener = vi.fn()
  store.subscribe(listener)
  const plan = patch({ type: 'setName', name: 'New map' }, { type: 'setPackId', packId: 'cyberpunk-industrial' },
    { type: 'setEnvironment', patch: { weather: 'rain' } }, { type: 'addRoom', name: 'VAULT', visibility: 'gm', polygonMm },
    { type: 'addOpening', wallId: '@wall:4:1', kind: 'door', secret: true, centerOffsetMm: 1500 },
    { type: 'addWall', startMm: { x: 5000, y: 0 }, endMm: { x: 5000, y: 9000 } },
    { type: 'addOpening', wallId: '@wall:6', kind: 'window', centerOffsetMm: 1500 },
    { type: 'addProp', name: 'KEY', category: 'crate', positionMm },
    { type: 'addLight', positionMm, color: '#ffaa00', intensity: 1, radiusMm: 700 },
    { type: 'addPrivacyMask', polygonMm }, { type: 'addNote', text: 'PASSWORD', positionMm },
    { type: 'addTerrainArea', kind: 'water', material: 'water-stream', polygonMm },
    { type: 'addPath', kind: 'bridge', material: 'bridge-timber', widthMm: 900, centerlineMm: [origin, positionMm] })
  const report = applyAiPlanToStore(store, plan)
  expect(report).toMatchObject({ ok: true, appliedCount: 13, errors: [], stats: { roomsAdded: 1, wallsAdded: 5,
    openingsAdded: 2, masksAdded: 1, lightsAdded: 1, notesAdded: 1, propsAdded: 1, terrainAdded: 1, pathsAdded: 1 } })
  expect(listener).toHaveBeenCalledTimes(1)
  const after = store.getSnapshot()
  expect(after.props[0]).toMatchObject({ elevationMm: 0, rotationDeg: 0, sizeMm: { width: 1000, depth: 1000, height: 1000 }, layer: 'object', visibility: 'public' })
  const player = filterWorldForAudience(after, 'player')
  expect(player).toMatchObject({ rooms: [], lights: [], props: [], notes: [] })
  expect(player.privacyMasks.length).toBeGreaterThan(0)
  expect(player.walls.flatMap(w => w.openings).map(o => o.kind)).toEqual(['window'])
  expect(JSON.stringify(player)).not.toMatch(/VAULT|PASSWORD|KEY/)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toBe(before)
  expect(store.canUndo()).toBe(false)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toBe(after)
})

test('reports a committed turn accurately if a subscriber throws after the commit', () => {
  const store = newStore()
  const unsubscribe = store.subscribe(() => { throw new Error('listener failed') })
  const report = applyAiPlanToStore(store, patch({ type: 'setName', name: 'Committed' }))
  expect(report).toMatchObject({ ok: true, appliedCount: 1 })
  expect(report.errors[0]).toContain('listener failed')
  expect(store.getSnapshot().name).toBe('Committed')
  unsubscribe()
  expect(store.undo()).toBe(true)
})

test('aborts the whole turn and keeps listeners and redo history intact on failure', () => {
  const store = newStore()
  store.setName('Redo me')
  store.undo()
  const before = store.getSnapshot()
  const listener = vi.fn()
  store.subscribe(listener)
  const report = applyAiPlanToStore(store, patch({ type: 'addRoom', name: 'A', polygonMm }, { type: 'deleteProp', propId: 'absent' }))
  expect(report).toMatchObject({ ok: false, appliedCount: 0, stats: { roomsAdded: 0, wallsAdded: 0 } })
  expect(report.errors[0]).toContain('deleteProp')
  expect(store.getSnapshot()).toBe(before)
  expect(listener).not.toHaveBeenCalled()
  expect(store.redo()).toBe(true)
})
test('supports replace, active-floor scoping, subsequent edits by ID, and clearing with assets intact', () => {
  const store = newStore()
  const replacement = createBlankWorld({ theme: 'cyberpunk' })
  replacement.assets.tile = { id: 'tile', mimeType: 'image/png', dataUrl: 'data:image/png;base64,VE9QLVNFQ1JFVA==' }
  expect(applyAiPlanToStore(store, { mode: 'replace', summary: 'New deck', world: replacement }).ok).toBe(true)
  expect(store.getSnapshot()).toEqual(replacement)
  const upper = store.addFloor({ name: 'Upper' })!
  const lower = replacement.floors[0].id
  const apply = (...ops: AiOperationV2[]) => applyAiPlanToStore(store, patch(...ops), upper)
  expect(apply({ type: 'addRoom', name: 'Upper', polygonMm }, { type: 'addProp', name: 'Rack', category: 'tool-rack', positionMm }).ok).toBe(true)
  const { props: [prop], walls: [wall], rooms: [room] } = store.getSnapshot()
  expect(applyAiPlanToStore(store, patch({ type: 'deleteProp', propId: prop.id }), lower).ok).toBe(false)
  expect(apply({ type: 'addOpening', wallId: wall.id, centerOffsetMm: 1300, kind: 'door' },
    { type: 'moveProp', propId: prop.id, positionMm: origin, rotationDeg: 42 }).stats).toMatchObject({ propsMoved: 1, openingsAdded: 1 })
  expect(apply({ type: 'deleteRoom', roomId: room.id }, { type: 'deleteProp', propId: prop.id }).stats).toMatchObject({ roomsDeleted: 1, propsDeleted: 1 })
  store.undo()
  const metadata = store.getSnapshot().floors
  const summary = summarizeWorldForAiPrompt(store.getSnapshot(), upper)
  expect(summary).not.toMatch(/VE9QLVNFQ1JFVA|dataUrl|base64/)
  expect(JSON.parse(summary)).toMatchObject({ floor: { id: upper }, terrainAreas: [], props: [{ id: prop.id }] })
  expect(apply({ type: 'clearFloor' }).ok).toBe(true)
  expect(store.getSnapshot()).toMatchObject({ floors: metadata, assets: replacement.assets, walls: [], buildings: [], rooms: [], props: [], terrainAreas: replacement.terrainAreas })
})

for (const provider of ['openai-compatible', 'gemini'] satisfies AiProviderKind[]) {
  for (const withImage of [true, false]) {
    test(`${provider} sends ${withImage ? 'image + text' : 'text'} and decodes the response`, async () => {
      const config = { provider, apiKey: 'test-key', baseUrl: 'https://local.test/api///', model: 'custom/model' }
      const referenceImage = withImage ? { mimeType: 'image/png' as const, dataUrl: 'data:image/png;base64,AQID' } : undefined
      const signal = new AbortController().signal
      const fetchImpl: typeof fetch = async (url, init) => {
        expect(init?.signal).toBe(signal)
        expect(init?.method).toBe('POST')
        const body = JSON.parse(String(init?.body))
        const headers = new Headers(init?.headers)
        if (provider === 'gemini') {
          expect(url).toBe('https://local.test/api/models/custom%2Fmodel:generateContent')
          expect(headers.get('x-goog-api-key')).toBe('test-key')
          expect(body.system_instruction.parts[0].text).toContain('AiPlanV2')
          expect(body.generationConfig.responseMimeType).toBe('application/json')
          const parts = body.contents[0].parts
          expect(parts[0].text).toContain('建桥')
          expect(parts.slice(1)).toEqual(withImage ? [{ inline_data: { mime_type: 'image/png', data: 'AQID' } }] : [])
          return Response.json({ candidates: [{ content: { parts: [{ thought: true, text: 'reasoning' }, { text: raw }] } }] })
        }
        expect(url).toBe('https://local.test/api/chat/completions')
        expect(headers.get('Authorization')).toBe('Bearer test-key')
        expect(body.messages[0]).toMatchObject({ role: 'system' })
        const content = body.messages[1].content
        if (withImage) expect(content).toEqual([{ type: 'text', text: expect.stringContaining('建桥') }, { type: 'image_url', image_url: { url: referenceImage!.dataUrl } }])
        else expect(content).toContain('建桥')
        return Response.json({ choices: [{ message: { content: raw } }] })
      }
      const result = await requestAiMapPlan(config, { instruction: '建桥', doc: createBlankWorld(), signal, referenceImage, fetchImpl })
      expect(result).toEqual({ plan: JSON.parse(raw), rawText: raw })
    })
  }
}
test('reports address, HTTP, network, abort and malformed response errors in Chinese', async () => {
  const request = { instruction: '建桥', doc: createBlankWorld() }
  const config = AI_PROVIDER_PRESETS[0]
  await expect(requestAiMapPlan({ ...config, baseUrl: 'file:///x' }, request)).rejects.toThrow(/服务地址/)
  for (const [fetchImpl, error] of [
    [async () => new Response(null, { status: 401 }), /HTTP 401/],
    [async () => { throw new Error('fetch failed') }, /CORS/],
    [async () => { throw Object.assign(new Error(), { name: 'AbortError' }) }, /已取消/],
    [async () => Response.json({ choices: [{ message: { content: 'oops' } }] }), /有效的 JSON/],
  ] as const) await expect(requestAiMapPlan(config, { ...request, fetchImpl })).rejects.toThrow(error)
})
