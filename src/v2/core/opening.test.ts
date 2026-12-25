import { expect, it, vi } from 'vitest'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint } from './validate.js'

function project() {
  const doc = createBlankWorld()
  doc.environment.globalWaterLevelMm = 0
  doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 500,
    cols: 2, rows: 2, rleMm: [1, -50000, 3, 50000] }
  return doc
}

function open(text: string) {
  const steps = WorldStore.openSteps(text)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

it('owns the decoded runs and checks every raw descriptor before reading terrain heights', () => {
  const doc = project()
  const parsed = parseWorldBlueprint(doc)
  const runs = doc.floors[0].heightfield!.rleMm
  runs[1] = 0
  expect(parsed.floors[0].heightfield!.rleMm[1]).toBe(-50000)
  Reflect.deleteProperty(runs, 1)
  expect(() => parseWorldBlueprint(doc)).toThrow()
  const get = vi.fn(() => 50)
  Object.defineProperty(runs, '1', { get, enumerable: true })
  expect(() => parseWorldBlueprint(doc)).toThrow()
  expect(get).not.toHaveBeenCalled()
})

it('only publishes fully validated, immutable stores with normal command history', () => {
  const doc = project()
  const store = open(JSON.stringify(doc))
  const initial = store.getSnapshot()
  expect(initial).toEqual(new WorldStore(doc).getSnapshot())
  expect(Object.isFrozen(initial.floors[0].heightfield!.rleMm)).toBe(true)
  expect(store.addFloor({ name: 'Upper' })).toBeTruthy()
  store.undo()
  expect(store.getSnapshot()).toBe(initial)
  store.redo()
  expect(store.getSnapshot().floors).toHaveLength(2)
  expect(() => open(JSON.stringify({ ...doc, unknown: [{ constructor: 0 }] }))).toThrow(/Unsafe JSON key/)
  expect(() => open(JSON.stringify({ ...doc, floors: [...doc.floors, ...doc.floors] }))).toThrow()
  for (const runs of [[4, 1.1], [4, '0'], [4, 50001], [4, null], [1, 0], [Number.MAX_SAFE_INTEGER + 1, 0]]) {
    const bad = JSON.stringify(doc, (k, v) => k === 'rleMm' ? runs : v)
    expect(() => open(bad)).toThrow()
    expect(() => parseWorldBlueprint(bad)).toThrow()
  }
})
