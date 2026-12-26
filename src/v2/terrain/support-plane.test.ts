import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, parseWorldBlueprint, serializeWorldBlueprint, WorldStore,
  type LightV2, type PathV2, type PropV2, type WorldDocumentV2,
} from '@sceneweave/core'
import {
  collectSupportDiagnostics, createSupportEditPolicy, evaluateEntitySupport, NO_SUPPORT_PLANE, resolveSupportPlane, supportDiagnosticSteps,
} from './index.js'

const point = (x: number, y: number) => ({ x, y })
const rect = (a: number, b: number, c: number, d: number) => [point(a, b), point(c, b), point(c, d), point(a, d)]
const floorId = 'sky'
const skyMm = 22000
const setUp = (doc: WorldDocumentV2) => new WorldStore(doc, { supportEditPolicy: createSupportEditPolicy() })
const scene = (doc: WorldDocumentV2, audience: 'player' | 'gm' = 'gm') => filterSceneForAudience(doc, audience)

function islands() {
  const doc = createBlankWorld({ widthMm: 16000, heightMm: 10000 })
  doc.floors.push({ ...doc.floors[0], id: floorId, index: 1, elevationMm: skyMm, terrainDomain: 'patches' })
  for (const [id, polygonMm] of [['left', rect(1000, 1000, 5000, 8000)], ['right', rect(11000, 1000, 15000, 8000)]] as const) {
    doc.terrainAreas.push({ floorId, id, polygonMm, kind: 'ground', priority: 0, material: 'ground-rock',
      elevationMm: skyMm, visibility: 'public', groundSupport: { mode: 'flat', depthMm: 3000 } })
  }
  return doc
}

function prop(positionMm = point(3000, 4000), elevationMm = skyMm): PropV2 {
  return { id: 'crate', floorId, positionMm, elevationMm, name: 'Crate', category: 'generic', layer: 'object',
    rotationDeg: 0, visibility: 'public', sizeMm: { width: 600, depth: 600, height: 800 } }
}

describe('editor support planes', () => {
  it('floats only declared hulls, following tides with the same draft and undoing water removal atomically', () => {
    const doc = createBlankWorld()
    doc.environment.globalWaterLevelMm = 4200
    const boat = { ...prop(point(4000, 4000), 4020), floorId: doc.floors[0].id, waterDraftMm: 180 }
    expect(evaluateEntitySupport(scene(doc), boat).plane).toMatchObject({ kind: 'water', pointMm: { elevationMm: 4200 } })
    expect(evaluateEntitySupport(scene(doc), { ...boat, waterDraftMm: undefined }).supported).toBe(false)
    const store = setUp(doc)
    expect(store.addProp({ ...boat, elevationMm: 4200 })).toBe(boat.id)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: 4020, supportElevationMm: 4200, waterDraftMm: 180 })
    expect(store.setEnvironment({ globalWaterLevelMm: 4800 })).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: 4620, supportElevationMm: 4800 })
    expect(store.setEnvironment({ globalWaterLevelMm: 3700 })).toBe(true)
    const before = store.getSnapshot()
    expect(before.props[0]).toMatchObject({ elevationMm: 3520, supportElevationMm: 3700 })
    expect(store.setEnvironment({ globalWaterLevelMm: undefined })).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: 0, supportElevationMm: 0 })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.setEntityAirborne('prop', boat.id, true)).toBe(true)
    expect(store.updateProp(boat.id, { elevationMm: 9000 })).toBe(true)
    expect(store.setEntityAirborne('prop', boat.id, false)).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: 3520, supportElevationMm: 3700 })
  })

  it('can move a boat off a local water surface onto dry land and back without losing its draft', () => {
    const doc = createBlankWorld()
    const floorId = doc.floors[0].id
    doc.terrainAreas.push({ id: 'pool', floorId, kind: 'water', material: 'water-stream', priority: 1, elevationMm: 0,
      polygonMm: rect(2000, 2000, 6500, 6500), visibility: 'public',
      fluid: { mode: 'still', bank: 'open', liquid: 'water', surfaceElevationMm: 450 } })
    const store = setUp(doc)
    const boat = { ...prop(point(4000, 4000), 270), floorId, waterDraftMm: 180 }
    expect(store.addProp(boat)).toBe(boat.id)
    expect(store.updateProp(boat.id, { positionMm: point(8500, 3500) })).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: 0, waterDraftMm: 180 })
    expect(store.updateProp(boat.id, { positionMm: boat.positionMm })).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: 270, supportElevationMm: 450 })
    expect(store.deleteTerrainArea('pool')).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: 0, supportElevationMm: 0 })
  })

  it('requires a real wall at the bracket endpoint, respects player masks and detaches on deletion', () => {
    const store = setUp(islands())
    const wall = store.addWall({ floorId, startMm: point(2000, 2000), endMm: point(2000, 6000) })!
    const anchor = { x: -1000, y: 0, elevationMm: 600 }
    const lamp: PropV2 = { ...prop(point(3000, 4000), skyMm + 1100), category: 'lantern', fixtureOffsetMm: anchor }
    const doc = store.getSnapshot()
    expect(evaluateEntitySupport(scene(doc), { ...lamp, fixtureOffsetMm: undefined }).supported).toBe(false)
    expect(evaluateEntitySupport(scene(doc), { ...lamp, category: 'crate' }).supported).toBe(false)
    expect(evaluateEntitySupport(scene(doc), { ...lamp, positionMm: point(2390, 4000), fixtureOffsetMm: undefined }).plane)
      .toMatchObject({ kind: 'wall', entityId: wall })
    expect(evaluateEntitySupport(scene(doc), lamp).plane).toMatchObject({ kind: 'wall', entityId: wall })
    const masked = { ...doc, privacyMasks: [{ id: 'mask', floorId, preservePublicRooms: false, polygonMm: rect(1200, 1500, 2400, 6800) }] }
    expect(evaluateEntitySupport(scene(masked, 'player'), lamp).supported).toBe(false)
    expect(store.addProp(lamp)).toBe(lamp.id)
    const before = store.getSnapshot()
    expect(store.deleteWall(wall)).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: skyMm })
    expect(store.getSnapshot().props[0]).not.toHaveProperty('fixtureOffsetMm')
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })

  it('requires a supported pillar or lamp for an offset emitter and rejects airborne or hidden hosts', () => {
    const doc = islands()
    const column: PropV2 = { ...prop(), category: 'column-base', sizeMm: { width: 600, depth: 600, height: 5200 } }
    const light: LightV2 = { id: 'light', floorId, positionMm: point(4000, 4000), elevationMm: skyMm + 4500,
      radiusMm: 3000, color: '#ffffff', intensity: 1, visibility: 'public', fixtureOffsetMm: { x: -1000, y: 0, elevationMm: 0 } }
    doc.props.push(column)
    expect(evaluateEntitySupport(scene(doc), light).plane).toMatchObject({ entityId: column.id, kind: 'prop' })
    expect(evaluateEntitySupport(scene(doc), { ...light, fixtureOffsetMm: undefined }).supported).toBe(false)
    for (const patch of [{ elevationMm: skyMm + 800 }, { airborne: true as const }, { visibility: 'gm' as const }]) {
      expect(evaluateEntitySupport(scene({ ...doc, props: [{ ...column, ...patch }] }, 'player'), light).supported).toBe(false)
    }
    const store = setUp({ ...doc, lights: [light] })
    const before = store.getSnapshot()
    expect(store.deleteProp(column.id)).toBe(true)
    expect(store.getSnapshot().lights[0]).toMatchObject({ elevationMm: skyMm, supportElevationMm: skyMm })
    expect(store.getSnapshot().lights[0]).not.toHaveProperty('fixtureOffsetMm')
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })

  it('recognizes both ceiling and sidewall contact without treating the entire cave as a mount', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    const rock = doc.floors[0]
    doc.floors.push({ ...rock, id: 'cave', name: 'Cave', index: 1, elevationMm: -7000, terrainDomain: 'none' })
    doc.excavations = [{ id: 'cut', floorId: 'cave', terrainFloorId: rock.id, visibility: 'public',
      bottomElevationMm: -7000, clearHeightMm: 6000, polygonMm: rect(1500, 1000, 8000, 8000) }]
    const cave = scene(doc)
    const lamp: PropV2 = { ...prop(point(3900, 4000), -3400), floorId: 'cave', spaceId: 'cut', volumeKind: 'lamp' }
    expect(evaluateEntitySupport(cave, lamp).supported).toBe(false)
    expect(evaluateEntitySupport(cave, { ...lamp, positionMm: point(1800, 4000) }).supported).toBe(true)
    expect(evaluateEntitySupport(cave, { ...lamp, elevationMm: -1800 }).plane)
      .toMatchObject({ kind: 'excavation-ceiling', entityId: 'cut' })
    const suspended = { ...lamp, fixtureOffsetMm: { x: 0, y: 0, elevationMm: 2400 } }
    expect(evaluateEntitySupport(cave, suspended).plane).toMatchObject({ kind: 'excavation-ceiling', entityId: 'cut' })
    expect(() => parseWorldBlueprint({ ...doc, props: [{ ...lamp, fixtureOffsetMm: { x: 0, y: 0, elevationMm: .5 } }] })).toThrow()
  })

  it('only caches a completed inspection after a change of view interrupts the first scan', () => {
    const doc = islands()
    doc.props.push(prop(point(8500, 3000)), { ...prop(point(9000, 5000)), id: 'second' })
    const view = scene(doc)
    const partial = supportDiagnosticSteps(view)
    expect(partial.next().done).toBe(false)
    expect(partial.next().done).toBe(false)
    partial.return([])
    const issues = collectSupportDiagnostics(view)
    expect(issues.map(issue => issue.id)).toEqual(['crate', 'second'])
    expect(supportDiagnosticSteps(view).next()).toEqual({ done: true, value: issues })
  })

  it('preserves legacy rows and validates explicit permission through JSON round trips', () => {
    const doc = islands()
    const legacy = prop(point(9000, 5000))
    doc.props.push(legacy, { ...legacy, id: 'balloon', airborne: true })
    const serialized = serializeWorldBlueprint(doc)
    const imported = new WorldStore(parseWorldBlueprint(serialized)).getSnapshot()
    expect(imported.props).toEqual(doc.props)
    expect(collectSupportDiagnostics(scene(imported))).toMatchObject([{ id: legacy.id, kind: 'prop', floorId }])
    expect(() => parseWorldBlueprint({ ...doc, props: [{ ...legacy, airborne: false }] })).toThrow()
  })

  it('rejects an unmarked drop into the sky even above the distant ground and reuses the rule in previews', () => {
    const store = setUp(islands())
    const id = store.addProp(prop())!
    expect(id).toBe('crate')
    const original = store.getSnapshot()
    const move = (draft: WorldStore) => draft.batchMoveEntities(floorId, [{ kind: 'prop', id }], point(5000, 0))
    expect(store.previewCommand(move)).toEqual({ error: NO_SUPPORT_PLANE })
    expect(move(store)).toBe(false)
    expect(store.getSnapshot()).toBe(original)
    expect(store.setEntityAirborne('prop', id, true)).toBe(true)
    expect(move(store)).toBe(true)
    expect(store.setEntityAirborne('prop', id, false)).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ positionMm: point(8000, 4000), elevationMm: 0 })
    expect(store.getSnapshot().props[0]).not.toHaveProperty('airborne')
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().props[0].airborne).toBe(true)
  })

  it('keeps a ground ray below overlapping props and refuses unsupported manual elevation changes', () => {
    const store = new WorldStore(islands(), { supportEditPolicy: createSupportEditPolicy(() => 'gm', () => true) })
    expect(store.addProp({ ...prop(), id: 'table', category: 'trestle-table' })).toBe('table')
    expect(store.addProp(prop())).toBe('crate')
    expect(store.getSnapshot().props.map(item => item.elevationMm)).toEqual([skyMm, skyMm])
    const before = store.getSnapshot()
    expect(store.updateProp('crate', { elevationMm: skyMm + 100 })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.setEntityAirborne('prop', 'crate', true)).toBe(true)
    expect(store.updateProp('crate', { elevationMm: skyMm + 100 })).toBe(true)
    expect(store.getSnapshot().props[1]).toMatchObject({ airborne: true, elevationMm: skyMm + 100 })
  })

  it('drops a stack onto the next surface in the deletion command and undoes both as one edit', () => {
    const store = setUp(islands())
    expect(store.addProp({ ...prop(), id: 'table', category: 'trestle-table' })).toBe('table')
    expect(store.addProp(prop())).toBe('crate')
    expect(store.addProp({ ...prop(), id: 'key', supportElevationMm: skyMm + 1600,
      sizeMm: { width: 200, depth: 200, height: 100 } })).toBe('key')
    const before = store.getSnapshot()
    expect(before.props.map(item => item.elevationMm)).toEqual([skyMm, skyMm + 800, skyMm + 1600])
    expect(store.deleteProp('table')).toBe(true)
    expect(store.getSnapshot().props.map(item => item.elevationMm)).toEqual([skyMm, skyMm + 800])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })

  it('settles a prop atomically when deleting the floor it previously contacted', () => {
    const doc = islands()
    const initial = new WorldStore(doc)
    const room = initial.addRoom({ floorId, elevationMm: 3200, polygonMm: rect(2000, 2000, 4500, 6000) })!
    const platform = initial.getSnapshot().rooms.find(item => item.id === room.roomId)!
    // Elevated legacy geometry may be loaded even without an edited foundation.
    const raised = { ...initial.getSnapshot(), rooms: [{ ...platform, elevationMm: skyMm + 3200 }],
      props: [{ ...prop(point(3000, 4000), skyMm + 3200), roomId: room.roomId }] }
    const store = setUp(raised)
    const before = store.getSnapshot()
    expect(store.deleteRoom(room.roomId)).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ elevationMm: skyMm, supportElevationMm: skyMm })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })

  it('keeps both bridge ends bearing while roads and walls cannot cross unsupported sky', () => {
    const store = setUp(islands())
    const bridge: PathV2 = { id: 'crossing', floorId, elevationMm: skyMm, kind: 'bridge',
      centerlineMm: [point(4000, 5000), point(12000, 5000)], widthMm: 1200, visibility: 'public', material: 'bridge-timber' }
    expect(evaluateEntitySupport(scene(store.getSnapshot()), bridge).supported).toBe(true)
    expect(store.addPath({ ...bridge, id: 'floating-end', centerlineMm: [bridge.centerlineMm[0], point(8000, 5000)] })).toBeNull()
    expect(store.addPath({ ...bridge, id: 'road', kind: 'road' })).toBeNull()
    expect(store.addWall({ floorId, startMm: bridge.centerlineMm[0], endMm: bridge.centerlineMm[1] })).toBeNull()
    expect(store.addPath(bridge)).toBe(bridge.id)
    expect(store.addProp(prop(point(8000, 5000)))).toBe('crate')
    expect(resolveSupportPlane(scene(store.getSnapshot()), { ...point(8000, 5000), elevationMm: skyMm + 10 },
      { floorId, excludeEntityId: 'crate' })).toMatchObject({ entityId: bridge.id, kind: 'bridge' })
  })

  it('reports a lost support with no lower surface without moving the legacy pose', () => {
    const doc = islands()
    doc.floors[0].terrainDomain = 'none'
    const store = setUp(doc)
    expect(store.addProp(prop())).toBe('crate')
    const pose = store.getSnapshot().props[0]
    expect(store.deleteTerrainArea('left')).toBe(true)
    const { spaceId: _spaceId, ...released } = pose
    expect(store.getSnapshot().props[0]).toEqual(released)
    expect(collectSupportDiagnostics(scene(store.getSnapshot()))).toMatchObject([{ id: 'crate' }])
    expect(store.dropEntityToSupport('prop', 'crate')).toBe(false)
  })

  it('only reveals support from the selected audience and leaves imported coordinates intact', () => {
    const doc = islands()
    const raw = new WorldStore(doc)
    const room = raw.addRoom({ floorId, visibility: 'gm', polygonMm: rect(6000, 2000, 9500, 7500) })!
    const pose = prop(point(8000, 4000), skyMm)
    const world = raw.getSnapshot()
    expect(evaluateEntitySupport(scene(world), pose).plane).toMatchObject({ entityId: room.roomId })
    expect(evaluateEntitySupport(scene(world, 'player'), pose)).toEqual({ supported: false, plane: undefined })
    const target = setUp(islands())
    expect(target.replaceDocument({ ...world, props: [pose] })).toBe(true)
    expect(target.getSnapshot().props[0]).toEqual(pose)
  })

  it('finds the floor of a cut whose visible terrain host has a higher datum', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    doc.floors.push({ ...doc.floors[0], id: 'vault', name: 'Vault', index: 1, elevationMm: -3000, terrainDomain: 'none' })
    doc.excavations = [{ id: 'cut', floorId: 'vault', terrainFloorId: doc.floors[0].id, visibility: 'public',
      bottomElevationMm: -3000, clearHeightMm: 2000, polygonMm: rect(1000, 1000, 8000, 8000) }]
    const vault = scene(new WorldStore(doc).getSnapshot())
    expect(resolveSupportPlane(vault, { x: 4000, y: 4000, elevationMm: -3000 }, { floorId: 'vault', spaceId: 'cut' }))
      .toMatchObject({ kind: 'excavation-floor', entityId: 'cut', pointMm: { elevationMm: -3000 } })
  })

  it('retains a fixture-height offset when a standing light loses its shelf', () => {
    const store = setUp(islands())
    expect(store.addProp({ ...prop(), id: 'table', category: 'trestle-table' })).toBe('table')
    expect(store.addLight({ id: 'glow', floorId, positionMm: point(3000, 4000), elevationMm: skyMm + 1700,
      supportElevationMm: skyMm + 800, color: '#ffffff', radiusMm: 3000, intensity: 1, visibility: 'public' })).toBe('glow')
    const before = store.getSnapshot()
    expect(before.lights[0].elevationMm).toBe(skyMm + 1700)
    expect(store.deleteProp('table')).toBe(true)
    expect(store.getSnapshot().lights[0]).toMatchObject({ elevationMm: skyMm + 900, supportElevationMm: skyMm })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })

  it('does not let a floor prop climb onto a tabletop prop supported only by itself during batch insert', () => {
    const store = setUp(islands())
    const counter: PropV2 = {
      ...prop(), id: 'counter', category: 'counter-kitchen',
      sizeMm: { width: 2000, depth: 680, height: 1020 },
    }
    const cups: PropV2 = {
      ...prop(counter.positionMm, skyMm + 1020), id: 'cups', category: 'tableware',
      sizeMm: { width: 360, depth: 260, height: 140 },
    }
    expect(store.addPropsBatch([counter, cups], { requireAll: true })).toEqual(['counter', 'cups'])
    const doc = store.getSnapshot()
    expect(doc.props[0]).toMatchObject({ id: 'counter', elevationMm: skyMm })
    expect(doc.props[1]).toMatchObject({ id: 'cups', elevationMm: skyMm + 1020, supportElevationMm: skyMm + 1020 })
    expect(collectSupportDiagnostics(scene(doc))).toEqual([])
  })

  it('supports detached stairs and ramps anchored at one end while still rejecting floating inclines', () => {
    const store = setUp(islands())
    const groundedStairs: PathV2 = {
      id: 'island-stairs', floorId, kind: 'stairs', elevationMm: skyMm, fromElevationMm: skyMm, toElevationMm: skyMm + 1200,
      centerlineMm: [point(2000, 3000), point(4000, 3000)], widthMm: 1200, visibility: 'public', material: 'stone-floor',
    }
    const floatingRamp: PathV2 = {
      id: 'sky-ramp', floorId, kind: 'ramp', elevationMm: skyMm, fromElevationMm: skyMm, toElevationMm: skyMm + 1200,
      centerlineMm: [point(6500, 3000), point(9500, 3000)], widthMm: 1200, visibility: 'public', material: 'wood-floor',
    }
    expect(store.addPath(floatingRamp)).toBeNull()
    expect(store.addPath(groundedStairs)).toBe('island-stairs')
  })
})
