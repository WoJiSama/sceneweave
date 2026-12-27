import { expect, it, vi } from 'vitest'
import { copyWorldIdentity, WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint, parseWorldBlueprintJson, parseWorldEdit } from './validate.js'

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

it('reuses only checked serialized maps and rejects an invalid copied identity or draft', () => {
  const source = project()
  source.cameraViewpoints = [{ id: 'cam', floorId: source.floors[0].id, name: 'Camera', composition: 'world',
    positionMm: { x: 0, y: 0, elevationMm: 900 }, targetMm: { x: 0, y: 0, elevationMm: 0 },
    verticalFovDeg: 54, roofMode: 'exterior', visibility: 'public' }]
  const doc = open(JSON.stringify(source)).getSnapshot()
  const copy = copyWorldIdentity(doc, 'copy', 'New')
  expect(new WorldStore(copy).getSnapshot()).toBe(copy)
  expect(copy.floors).toBe(doc.floors)
  expect(() => copyWorldIdentity(doc, 'cam', doc.name)).toThrow()
  const draft = Object.freeze({ ...doc, floors: [] })
  expect(() => new WorldStore(copyWorldIdentity(draft, 'copy', 'New'))).toThrow()
  expect(() => new WorldStore({ ...doc, props: new Array(1) })).toThrow()
})

it('preserves shared rows across edits and still validates changed rows and cross references', () => {
  const store = new WorldStore(project())
  const floorId = store.getSnapshot().floors[0].id
  const wall = store.addWall({ floorId, startMm: { x: 0, y: 0 }, endMm: { x: 0, y: 3000 } })!
  const before = store.getSnapshot()
  expect(store.setName('New')).toBe(true)
  const after = store.getSnapshot()
  expect(after.walls).toBe(before.walls)
  expect(after.assets).toBe(before.assets)
  expect(after.floors).toBe(before.floors)
  expect(() => parseWorldEdit(before, { ...before, walls: new Array(1) })).toThrow()
  expect(() => parseWorldEdit(before, { ...before, walls: [{ ...before.walls[0], id: wall, heightMm: -1 }] })).toThrow()
  expect(() => parseWorldEdit(before, { ...before, opening3D: { kind: 'viewpoint', viewpointId: 'unknown' } })).toThrow()
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toBe(before)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toBe(after)
})

it('keeps archive metadata private when an external media reader retains the manifest', () => {
  const doc = project()
  doc.assets.mesh = { id: 'mesh', mimeType: 'model/gltf-binary' }
  const steps = WorldStore.openSteps(JSON.stringify(doc), undefined, metadata => {
    const assets = metadata as typeof doc.assets
    assets.mesh.id = 'tampered'
    Object.defineProperty(assets.mesh, 'mimeType', { get: () => { throw new Error('read leaked reference') } })
    return []
  })
  let step = steps.next()
  while (!step.done) step = steps.next()
  expect(step.value.getSnapshot().assets.mesh).toEqual(doc.assets.mesh)
})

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

it('checks unknown fields in serialized sources and keeps the parsed grid independent', () => {
  const doc = project()
  const { source, doc: parsed } = parseWorldBlueprintJson(JSON.stringify(doc))
  expect(parsed).toEqual(parseWorldBlueprint(doc))
  const original = source as typeof doc
  original.floors[0].heightfield!.rleMm[1] = 42
  expect(parsed.floors[0].heightfield!.rleMm[1]).toBe(-50000)
  for (const key of ['constructor', 'prototype', '__proto__']) {
    const text = JSON.stringify({ ...doc, unknown: [1, null, [{ [key]: 0 }]] })
    expect(() => parseWorldBlueprintJson(text)).toThrow(/Unsafe JSON key/)
    expect(() => parseWorldBlueprint(text)).toThrow(/Unsafe JSON key/)
  }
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
