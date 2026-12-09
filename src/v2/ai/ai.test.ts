/// <reference types="vitest/importMeta" />
import { filterWorldForAudience } from '../core/audience.js'
import { WorldStore } from '../core/commands.js'
import { createBlankWorld } from '../core/starter-scenes.js'
import { applyAiPlanToStore, parseAiPlanFromText, summarizeWorldForAiPrompt, requestAiMapPlan,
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
test('rejects unknown fields, noninteger coordinates, large batches, invalid worlds and unsafe keys', () => {
  const invalid = [
    { ...patch(), spare: true }, { ...patch(), operations: Array(129).fill({ type: 'clearFloor' }) },
    { ...patch(), operations: [{ type: 'setEnvironment', patch: { weather: 'rain', wind: 2 } }] },
    { ...patch(), operations: [{ type: 'addPrivacyMask', polygonMm: [{ x: 1.5, y: 2 }, ...polygonMm] }] },
    { mode: 'replace', summary: '', world: { ...createBlankWorld(), floors: [] } },
  ]
  for (const plan of invalid) expect(() => parseAiPlanFromText(JSON.stringify(plan))).toThrow()
  for (const key of ['__proto__', 'prototype', 'constructor']) {
    const unsafe = raw.replace('"type":', `"extras":{"${key}":{}},"type":`)
    expect(() => parseAiPlanFromText(unsafe)).toThrow(/Unsafe JSON key/)
  }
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
