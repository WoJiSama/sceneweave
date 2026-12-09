import { describe, expect, it, vi } from 'vitest'
import {
  coreExtensions, createBlankWorld, createCyberpunkHubStarter, ExtensionRegistry, filterWorldForAudience,
  isSafeExtensionId, parseWorldBlueprint, serializeWorldBlueprint, WorldStore, type WorldDocumentV2,
} from './index.js'

const withExtensions = (extensions: Record<string, unknown>): WorldDocumentV2 => ({ ...createBlankWorld(), extensions })

describe('extension namespaces and registrations', () => {
  it('uses the same safe IDs for the host, schemas, registry and store commands', () => {
    const registry = new ExtensionRegistry()
    const store = new WorldStore(createBlankWorld(), registry)
    const updater = vi.fn(() => ({}))
    for (const id of ['a', '0', 'vendor.preview_2-test', 'z'.repeat(64)]) expect(isSafeExtensionId(id)).toBe(true)
    for (const id of ['', '.plugin', '_plugin', '-plugin', 'A', 'bad/key', 'x\ny', 'x\n', 'a'.repeat(65), '__proto__', 'prototype', 'constructor']) {
      expect(isSafeExtensionId(id), id).toBe(false)
      expect(() => registry.register({ id, version: 1 })).toThrow()
      expect(() => parseWorldBlueprint(withExtensions({ [id]: 1 }), registry)).toThrow()
      expect(store.setExtensionData(id, null)).toBe(false)
      expect(store.patchExtensionData(id, updater)).toBe(false)
    }
    expect(updater).not.toHaveBeenCalled()
    expect(store.canUndo()).toBe(false)
  })

  it('gives each registration an idempotent cleanup that cannot remove a replacement', () => {
    const registry = new ExtensionRegistry()
    const first = { id: 'lights', version: 1 }, second = { id: 'lights', version: 2 }
    const releaseFirst = registry.register(first)
    expect(() => registry.register(second)).toThrow(/already registered/)
    const releaseSecond = registry.register(second, { override: true })
    releaseFirst()
    expect(registry.get('lights')).toBe(second)
    const releaseThird = registry.register(second, { override: true })
    releaseSecond()
    releaseSecond()
    registry.list().pop()
    expect(registry.list()).toEqual([second])
    releaseThird()
    expect(registry.has('lights')).toBe(false)
    const releaseAgain = registry.register(first)
    releaseFirst()
    releaseThird()
    expect(registry.get('lights')).toBe(first)
    releaseAgain()
    expect(registry.list()).toEqual([])
  })

  it('keeps legacy documents field-free and round-trips unknown JSON without aliases to the caller', () => {
    const registry = new ExtensionRegistry()
    const legacy = parseWorldBlueprint(serializeWorldBlueprint(createBlankWorld()))
    expect(legacy.schemaVersion).toBe(2)
    expect(legacy).not.toHaveProperty('extensions')
    expect(filterWorldForAudience(legacy, 'gm')).not.toHaveProperty('extensions')
    expect(filterWorldForAudience(withExtensions({}), 'gm').extensions).toEqual({})
    expect(filterWorldForAudience(withExtensions({}), 'player')).not.toHaveProperty('extensions')

    const data = { flags: [false, null, 0, ''], nested: { label: 'wire' } }
    const raw = withExtensions({ 'vendor.data': data, count: 12, empty: null })
    const parsed = parseWorldBlueprint(raw, { extensions: registry })
    const copy = parseWorldBlueprint(serializeWorldBlueprint(parsed, registry), registry)
    expect(copy).toEqual(raw)
    data.nested.label = 'changed'
    expect(parsed.extensions?.['vendor.data']).toEqual(copy.extensions?.['vendor.data'])
    const gm = filterWorldForAudience(parsed, 'gm', registry)
    const gmData = gm.extensions?.['vendor.data'] as typeof data
    gmData.flags.pop()
    expect(parsed.extensions?.['vendor.data']).toEqual(copy.extensions?.['vendor.data'])
    expect(filterWorldForAudience(parsed, 'player', registry)).not.toHaveProperty('extensions')
  })

  it('rejects non-object maps and data JSON would execute, coerce or silently discard', () => {
    const registry = new ExtensionRegistry()
    const store = new WorldStore(createBlankWorld(), registry)
    const getter = vi.fn(() => 'private')
    const cyclic: unknown[] = []
    cyclic.push(cyclic)
    const symbolMap = Object.defineProperty({ good: true }, Symbol('private'), { get: getter, enumerable: true })
    for (const extensions of [null, false, 'text', 1, [], symbolMap, Object.defineProperty({}, 'hidden', { value: 1 })]) {
      expect(() => parseWorldBlueprint({ ...store.getSnapshot(), extensions }, registry)).toThrow()
    }
    const badValues = [
      undefined, NaN, Infinity, -Infinity, 1n, Symbol('value'), getter, { toJSON: getter }, new Map(), new Uint8Array(1),
      cyclic, Array(1), Object.assign([1], { named: 2 }), Object.assign(Array(1), { named: 2 }),
      Object.create({ inherited: true }), symbolMap, Object.defineProperty({}, 'private', { value: 1 }),
      Object.defineProperty({}, 'secret', { get: getter, enumerable: true }),
      ...['__proto__', 'prototype', 'constructor'].map(key => ({ nested: [{ [key]: 'untrusted' }] })),
    ]
    const before = store.getSnapshot()
    for (const bad of badValues) {
      const raw = { nested: [bad] }
      expect(() => parseWorldBlueprint(withExtensions({ demo: raw }), registry)).toThrow()
      expect(store.setExtensionData('demo', raw)).toBe(false)
    }
    expect(getter).not.toHaveBeenCalled()
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })
})

describe('wire data and audience projections', () => {
  it('preserves wire data through repeated reads, saves and commands with a non-idempotent parser', () => {
    const registry = new ExtensionRegistry()
    const parse = vi.fn((raw: unknown) => {
      if (typeof raw !== 'number') throw new Error('Expected a wire number')
      return raw + 1
    })
    registry.register({ id: 'offset', version: 1, parse, filterForAudience: n => ({ shown: n }) })
    const raw = withExtensions({ offset: 40 })
    const options = { extensions: registry }
    let doc = raw
    for (let i = 0; i < 3; i++) doc = parseWorldBlueprint(serializeWorldBlueprint(doc, options), options)
    expect(doc).toEqual(raw)
    const store = new WorldStore(doc, options)
    expect(store.patchExtensionData<number>('offset', n => n! + 1)).toBe(true)
    expect(store.getSnapshot().extensions).toEqual({ offset: 41 })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().extensions).toEqual({ offset: 40 })
    expect(store.redo()).toBe(true)
    expect(store.replaceDocument(raw)).toBe(true)
    expect(store.setExtensionData('offset', 42)).toBe(true)
    expect(store.setName('Edited elsewhere')).toBe(true)
    expect(parseWorldBlueprint(serializeWorldBlueprint(store.getSnapshot(), options), options).extensions).toEqual({ offset: 42 })

    parse.mockClear()
    expect(filterWorldForAudience(store.getSnapshot(), 'gm', options).extensions).toEqual({ offset: 42 })
    expect(parse).not.toHaveBeenCalled()
    expect(filterWorldForAudience(store.getSnapshot(), 'player', undefined, options).extensions).toEqual({ offset: { shown: 43 } })
    expect(parse.mock.calls).toEqual([[42]])
  })

  it('lets a parser build runtime-only state and isolates its mutations from stored and unknown data', () => {
    const registry = new ExtensionRegistry()
    const shared = { names: ['public'] }
    const raw = withExtensions({ labels: shared, unknown: shared })
    registry.register({ id: 'labels', version: 1,
      parse: value => new Set((value as typeof shared).names.splice(0)),
      filterForAudience: (names, ctx) => ({ names: [...names], floor: ctx.floorId, audience: ctx.audience, source: ctx.doc.id }),
    })
    const store = new WorldStore(raw, registry)
    const floorId = store.addFloor({ name: 'Upper' })!
    const doc = store.getSnapshot()
    const player = filterWorldForAudience(doc, 'player', floorId, registry)
    expect(player.extensions).toEqual({ labels: { names: ['public'], floor: floorId, audience: 'player', source: raw.id } })
    expect(shared.names).toEqual(['public'])
    expect(doc.extensions).toEqual({ labels: shared, unknown: shared })
    expect(filterWorldForAudience(doc, 'gm', floorId, registry).extensions).toEqual(doc.extensions)
  })

  it('publishes only explicitly filtered safe results and isolates failures by namespace', () => {
    const registry = new ExtensionRegistry()
    const data: Record<string, unknown> = { uninstalled: 'GM only', unfiltered: 'GM only' }
    registry.register({ id: 'unfiltered', version: 1 })
    const registered = (id: string, filterForAudience: () => unknown) => {
      data[id] = 'GM only'
      registry.register({ id, version: 1, filterForAudience })
    }
    const getter = vi.fn(() => 'GM only')
    registered('missing', () => undefined)
    registered('throws', () => { throw new Error('filter failure') })
    registered('poison', () => JSON.parse('{"a":[{"__proto__":{"secret":1}}]}'))
    registered('accessor', () => Object.defineProperty({}, 'private', { get: getter, enumerable: true }))
    registered('nan', () => ({ value: NaN }))
    registered('cycle', () => { const a: unknown[] = []; a.push(a); return a })
    registered('promise', () => Promise.resolve('private'))
    data['runtime-model'] = [1, 2]
    registry.register({ id: 'runtime-model', version: 1, parse: () => Uint16Array.of(1, 2), filterForAudience: model => model })
    registered('empty', () => '')
    registered('zero', () => 0)
    registered('off', () => false)
    registered('nil', () => null)
    const filter = vi.fn(() => 'GM only')
    data['bad-parse'] = 'GM only'
    registry.register({ id: 'bad-parse', version: 1, parse() { throw new Error('parser failure') }, filterForAudience: filter })
    const doc = withExtensions(data)
    const view = filterWorldForAudience(doc, 'player', { extensions: registry })
    expect(view.extensions).toEqual({ empty: '', zero: 0, off: false, nil: null })
    expect(JSON.stringify(view)).not.toContain('GM only')
    expect(filter).not.toHaveBeenCalled()
    expect(getter).not.toHaveBeenCalled()
    expect(filterWorldForAudience(doc, 'gm', registry).extensions).toEqual(data)
  })

  it('detaches hook inputs and published outputs, keeping the source and neighboring filters independent', () => {
    const registry = new ExtensionRegistry()
    const value = { labels: ['original'] }
    const doc = withExtensions({ edits: value, reader: true, fails: true })
    const sourceFloor = doc.floors[0].name
    const returned = { floor: sourceFloor }
    registry.register({ id: 'fails', version: 1, filterForAudience: (_data, { doc: context }) => {
      context.floors[0].name = 'corrupted'
      return 'private'
    } })
    registry.register({ id: 'edits', version: 1, filterForAudience: raw => {
      const copy = raw as typeof value
      copy.labels.push('projection')
      return copy
    } })
    registry.register({ id: 'reader', version: 1, filterForAudience: (_raw, { doc: context }) => {
      returned.floor = context.floors[0].name
      return returned
    } })
    const view = filterWorldForAudience(doc, 'player', registry)
    returned.floor = 'changed later'
    expect(view.extensions).toEqual({ edits: { labels: ['original', 'projection'] }, reader: { floor: sourceFloor } })
    expect(doc.floors[0].name).toBe(sourceFloor)
    expect(value.labels).toEqual(['original'])
    expect(Object.isFrozen(doc.floors[0])).toBe(false)
  })

  it('uses the shared registry by default and supports isolated registries and hot unregister', () => {
    const id = 'tests.global-filter'
    const doc = withExtensions({ [id]: 'private' })
    const local = new ExtensionRegistry()
    const remove = coreExtensions.register({ id, version: 1, filterForAudience: () => 'public' })
    try {
      expect(filterWorldForAudience(doc, 'player').extensions).toEqual({ [id]: 'public' })
      expect(filterWorldForAudience(doc, 'player', { extensions: local })).not.toHaveProperty('extensions')
      local.register({ id, version: 1, parse: () => { throw new Error('Invalid for this plugin') } })
      expect(() => new WorldStore(doc, local)).toThrow(/Invalid for this plugin/)
      expect(() => serializeWorldBlueprint(doc, local)).toThrow(/Invalid for this plugin/)
      const store = new WorldStore(createBlankWorld(), local)
      expect(store.setExtensionData(id, 1)).toBe(false)
      expect(store.replaceDocument(doc)).toBe(false)
      expect(new WorldStore(doc).getSnapshot().extensions).toEqual(doc.extensions)
    } finally { remove() }
    expect(filterWorldForAudience(doc, 'player')).not.toHaveProperty('extensions')
    expect(filterWorldForAudience(doc, 'gm').extensions).toEqual(doc.extensions)
  })
})

describe('atomic extension commands', () => {
  it('shares geometry and unchanged namespaces, freezes owned payloads and restores snapshots by identity', () => {
    const other = { tags: ['keep'] }
    const store = new WorldStore({ ...createCyberpunkHubStarter(), extensions: { other } }, new ExtensionRegistry())
    const before = store.getSnapshot(), listener = vi.fn()
    store.subscribe(listener)
    const input = { labels: ['one'], visible: true }
    expect(store.setExtensionData('labels', input)).toBe(true)
    const first = store.getSnapshot()
    input.labels.push('outside')
    expect(store.patchExtensionData<typeof input>('labels', current => {
      current!.labels.push('two')
      return current
    })).toBe(true)
    const second = store.getSnapshot()
    expect(first.extensions?.labels).toEqual({ labels: ['one'], visible: true })
    expect(second.extensions?.labels).toEqual({ labels: ['one', 'two'], visible: true })
    expect(Object.isFrozen((second.extensions?.labels as typeof input).labels)).toBe(true)
    expect(Object.isFrozen(input.labels)).toBe(false)
    for (const snapshot of [first, second]) {
      for (const field of ['floors', 'rooms', 'buildings', 'walls', 'paths', 'terrainAreas', 'props', 'assets'] as const) {
        expect(snapshot[field]).toBe(before[field])
      }
      expect(snapshot.extensions?.other).toBe(before.extensions?.other)
    }
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(first)
    expect(store.setExtensionData('labels', { visible: true, labels: ['one'] })).toBe(false)
    expect(store.patchExtensionData('labels', current => current)).toBe(false)
    expect(store.canRedo()).toBe(true)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(second)
    expect(listener).toHaveBeenCalledTimes(4)
  })

  it('validates replacements at the trust boundary while unrelated edits can retain existing wire data', () => {
    const registry = new ExtensionRegistry()
    const store = new WorldStore(withExtensions({ demo: ['old wire'] }), registry)
    const original = store.getSnapshot()
    const getter = vi.fn(() => original.extensions)
    const incoming = Object.defineProperty({ ...original, name: 'Imported' }, 'extensions', { get: getter, enumerable: true })
    expect(store.replaceDocument(incoming)).toBe(false)
    expect(getter).not.toHaveBeenCalled()
    const remove = registry.register({ id: 'demo', version: 2, parse: () => { throw new Error('Unsupported version') } })
    expect(store.replaceDocument({ ...original, name: 'Imported' })).toBe(false)
    expect(store.setName('Edited')).toBe(true)
    expect(store.getSnapshot().extensions).toBe(original.extensions)
    expect(store.setExtensionData('other', true)).toBe(true)
    expect(store.setExtensionData('demo', [])).toBe(false)
    remove()
    expect(store.replaceDocument({ ...original, name: 'Imported' })).toBe(true)
  })

  it('creates and deletes with updaters, omits the last namespace and preserves redo on failures', () => {
    const registry = new ExtensionRegistry()
    const store = new WorldStore(createBlankWorld(), registry)
    const initial = store.getSnapshot()
    const parse = vi.fn((raw: unknown) => {
      if (!Array.isArray(raw)) throw new Error('Expected an array')
    })
    registry.register({ id: 'labels', version: 1, parse })
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.setExtensionData('labels', undefined)).toBe(false)
    expect(store.patchExtensionData<string[]>('labels', current => current ?? ['one'])).toBe(true)
    const added = store.getSnapshot()
    expect(store.patchExtensionData('labels', () => undefined)).toBe(true)
    const removed = store.getSnapshot()
    expect(removed).not.toHaveProperty('extensions')
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(added)
    expect(store.patchExtensionData<string[]>('labels', current => { current!.pop(); throw new Error('update failed') })).toBe(false)
    expect(store.patchExtensionData('labels', () => ({ invalid: true }))).toBe(false)
    expect(store.setExtensionData('labels', { nested: Infinity })).toBe(false)
    expect(store.getSnapshot()).toBe(added)
    expect(added.extensions).toEqual({ labels: ['one'] })
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(removed)
    expect(store.undo()).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(initial)
    expect(store.setExtensionData('unknown', null)).toBe(true)
    expect(store.canRedo()).toBe(false)
    expect(store.setExtensionData('unknown', undefined)).toBe(true)
    expect(store.getSnapshot()).not.toHaveProperty('extensions')
    expect(listener).toHaveBeenCalledTimes(8)
  })
})
