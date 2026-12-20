import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from '../audience.js'
import { WorldStore } from '../commands.js'
import { createBlankWorld } from '../starter-scenes.js'
import { parseWorldBlueprint } from '../validate.js'
import type { PropV2, TerrainAreaV2, WorldDocumentV2 } from '../world.js'
import { relationGroupIds } from './baked-groups.js'

const floorId = 'ground'
const box = (x: number, y: number, r: number, b: number) => [{ x, y }, { x: r, y }, { x: r, y: b }, { x, y: b }]
const base = () => ({ ...createBlankWorld({ theme: 'outdoor', widthMm: 30000, heightMm: 30000 }), relations: { enabled: true } })
const counter = (id: string, x: number): PropV2 => ({ id, name: id, floorId, category: 'generic', moduleKind: 'counter',
  visibility: 'public', layer: 'object', positionMm: { x, y: 3200 }, elevationMm: 0, rotationDeg: 0,
  sizeMm: { width: 1600, height: 1100, depth: 520 } })
const props = () => [counter('a', 4000), counter('b', 5650), counter('c', 7300)]
const pond = (id: string, left: number, level = -180): TerrainAreaV2 => ({ id, floorId, visibility: 'public', kind: 'water',
  material: 'water-stream', polygonMm: box(left, 4050, left + 3500, 10500), priority: 1, elevationMm: level - 950,
  fluid: { mode: 'still', bank: 'rock', liquid: 'water', surfaceElevationMm: level } })
const ref = { kind: 'prop' as const, id: 'b' }
const bay = { kind: 'terrain' as const, id: 'bay' }
const view = (store: WorldStore) => filterWorldForAudience(store.getSnapshot(), 'gm')
function roundTrip(store: WorldStore, before: WorldDocumentV2) {
  const after = store.getSnapshot()
  expect(parseWorldBlueprint(after)).toEqual(after)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toBe(before)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toBe(after)
}

describe('baked membership', () => {
  it('isolates neighbors, survives reopening and clears the entire set after moving one piece away', () => {
    const store = new WorldStore({ ...base(), props: props() })
    const before = store.getSnapshot()
    expect(store.bakeRelationGroup(ref)).toBe(true)
    roundTrip(store, before)
    const group = store.getSnapshot().props[0].bakedJoinGroup
    expect(group).toBeTruthy()
    expect(store.getSnapshot().props.every(item => item.bakedJoinGroup === group)).toBe(true)
    expect(store.duplicateProp('c', { x: 1600, y: 0 })).toBeTruthy()
    expect(store.getSnapshot().props.at(-1)?.bakedJoinGroup).toBeUndefined()
    expect(relationGroupIds(view(store), ref)).toEqual(['a', 'b', 'c'])
    store.setWorldRelations({ enabled: false })
    const reopened = new WorldStore(parseWorldBlueprint(JSON.parse(JSON.stringify(store.getSnapshot()))))
    const player = filterWorldForAudience(reopened.getSnapshot(), 'player')
    expect(relationGroupIds(player, ref)).toEqual(['a', 'b', 'c'])
    expect(JSON.stringify(player)).not.toContain(group)
    expect(reopened.updateProp('b', { positionMm: { x: 1000, y: 12000 } })).toBe(true)
    const moved = reopened.getSnapshot()
    expect(reopened.releaseRelationGroup(ref)).toBe(true)
    expect(reopened.getSnapshot().props.some(p => p.bakedJoinGroup)).toBe(false)
    roundTrip(reopened, moved)
  })

  it('assigns fresh IDs to a batch and to repeated assembly copies', () => {
    const store = new WorldStore({ ...base(), props: props() })
    expect(store.bakeRelationGroup(ref)).toBe(true)
    const source = store.getSnapshot()
    const copy = store.batchDuplicateEntities(floorId, source.props.map(p => ({ kind: 'prop', id: p.id })), { x: 0, y: 1700 })!
    const original = source.props[0].bakedJoinGroup
    const duplicate = store.getSnapshot().props.at(-1)?.bakedJoinGroup
    expect(duplicate).toBeTruthy()
    expect(duplicate).not.toBe(original)
    expect(relationGroupIds(view(store), { kind: 'prop', id: copy[0].id })).toEqual(copy.map(item => item.id).sort())
    const target = new WorldStore(base())
    for (const x of [8000, 17000]) target.placeAssembly({ ...source, id: 'foreign-map' }, {
      floorId, sourceFloorId: floorId, anchorMm: { x, y: 12500 }, quarterTurns: 1,
    })
    expect(new Set(target.getSnapshot().props.map(p => p.bakedJoinGroup)).size).toBe(2)
    expect(view(target).derivedRelations?.records.filter(record => record.kind === 'prop-joint')).toHaveLength(4)
  })

  it('rejects mixed visibility, masked splices and locked members without partial edits', () => {
    for (const kind of ['mixed', 'masked', 'locked', 'locked-release']) {
      const doc = { ...base(), props: props() }
      if (kind === 'mixed') doc.props[2].visibility = 'gm'
      if (kind === 'masked') doc.privacyMasks.push({ id: 'cover', floorId, preservePublicRooms: false, polygonMm: box(4790, 2950, 4860, 3450) })
      const store = new WorldStore(doc)
      if (kind === 'locked-release') expect(store.bakeRelationGroup(ref)).toBe(true)
      if (kind.startsWith('locked')) {
        const layer = store.addLayer('locked')!
        store.setEntityLayer({ kind: 'prop', id: 'c' }, layer)
        store.updateLayer(layer, { locked: true })
      }
      const before = store.getSnapshot()
      expect(kind === 'locked-release' ? store.releaseRelationGroup(ref) : store.bakeRelationGroup(ref), kind).toBe(false)
      expect(store.getSnapshot()).toBe(before)
    }
  })

  it('does not pin a dry roadside door when a manual door leads to the pier', () => {
    const store = new WorldStore({ ...base(), terrainAreas: [pond('bay', 1500)] })
    const { roomId } = store.addRoom({ floorId, polygonMm: box(1700, 2000, 5000, 5000), elevationMm: 350 })!
    expect(store.setEntityAutoRelations({ kind: 'room', id: roomId }, { autoDoor: true })).toBe(true)
    const south = store.getSnapshot().walls.find(w => w.startMm.y === 5000 && w.endMm.y === 5000)!
    const manual = store.addOpening(south.id, { kind: 'door', centerOffsetMm: 1600, widthMm: 900 })
    store.addPath({ floorId, kind: 'road', centerlineMm: [{ x: 200, y: 650 }, { x: 8200, y: 650 }],
      widthMm: 1000, material: 'path-cobble', visibility: 'public', elevationMm: 0 })
    const original = view(store).derivedRelations!
    expect(original.records.some(r => r.kind === 'room-road-door')).toBe(true)
    expect(original.waterfronts?.[0].entrances).toHaveLength(1)
    expect(store.bakeRelationGroup({ kind: 'room', id: roomId })).toBe(true)
    expect(store.getSnapshot().rooms[0].pinnedAutoDoor).toBeUndefined()
    expect(store.getSnapshot().walls.flatMap(w => w.openings.map(o => o.id))).toEqual([manual])
    store.setWorldRelations(null)
    expect(view(store).derivedRelations?.waterfronts).toEqual(original.waterfronts)
  })

  it('persists the whole connected chain of basins, drops, piers and automatic entrance as one edit', () => {
    const store = new WorldStore({ ...base(), terrainAreas: [pond('bay', 1500), pond('join', 5000), pond('fall', 8500, -740)] })
    const room = store.addRoom({ floorId, polygonMm: box(1700, 1250, 5000, 5000), elevationMm: 350 })!
    store.addPath({ floorId, kind: 'road', centerlineMm: [{ x: 200, y: 6600 }, { x: 8200, y: 6600 }],
      widthMm: 1300, material: 'path-cobble', visibility: 'public', elevationMm: 0, autoBridge: false })
    const before = store.getSnapshot()
    const original = view(store).derivedRelations!
    expect(original.falls).toHaveLength(1)
    expect(original.waterfronts?.[0].entrances).toHaveLength(1)
    expect(relationGroupIds(view(store), bay)).toEqual(['bay', 'join', 'fall', room.roomId].sort())
    expect(store.bakeRelationGroup({ kind: 'room', id: room.roomId }), store.getLastError() ?? '').toBe(true)
    roundTrip(store, before)
    const fixed = store.getSnapshot()
    const id = fixed.rooms[0].bakedWaterGroup
    expect(id).toBeTruthy()
    expect(fixed.terrainAreas.every(area => area.bakedWaterGroup === id)).toBe(true)
    expect(fixed.walls.flatMap(w => w.openings)[0].pinnedSource?.bakedWaterGroup).toBe(id)
    expect(store.restoreAutoOpening({ kind: 'room', id: room.roomId }, 'room-door:' + room.roomId)).toBe(false)
    expect(store.getSnapshot()).toBe(fixed)
    const unlink = store.bindLinkedDoors([fixed.walls.flatMap(w => w.openings)[0].id])
    expect(store.releaseRelationGroup(bay)).toBe(false)
    expect(store.getLastError()).toContain('地图关联')
    expect(store.undo()).toBe(false)
    expect(store.getSnapshot()).toBe(fixed)
    unlink()
    roundTrip(store, before)
    store.setWorldRelations(null)
    const reopened = new WorldStore(parseWorldBlueprint(store.getSnapshot()))
    const player = filterWorldForAudience(reopened.getSnapshot(), 'player')
    expect(player.derivedRelations?.falls).toEqual(original.falls)
    expect(player.derivedRelations?.waterRegions).toEqual(original.waterRegions)
    expect(player.derivedRelations?.waterfronts).toEqual(original.waterfronts)
    expect(JSON.stringify(player)).not.toContain(id)
    const saved = reopened.getSnapshot()
    expect(reopened.releaseRelationGroup(bay)).toBe(true)
    expect(reopened.getSnapshot().walls.flatMap(w => w.openings)).toHaveLength(0)
    expect(reopened.getSnapshot().rooms[0].pinnedAutoDoor).toBeUndefined()
    expect(view(reopened).derivedRelations).toBeUndefined()
    roundTrip(reopened, saved)
  })

  it('never fixes a public basin together with private water or a protected shoreline', () => {
    const secret = { ...pond('secret', 5000), visibility: 'gm' as const }
    const publicBay = pond('bay', 1500)
    const store = new WorldStore({ ...base(), terrainAreas: [publicBay, secret] })
    expect(store.bakeRelationGroup(bay)).toBe(false)
    store.updateTerrainArea('secret', { visibility: 'public' })
    store.addPrivacyMask({ floorId, polygonMm: box(4520, 6150, 6150, 7000) })
    expect(store.bakeRelationGroup(bay)).toBe(false)
    expect(store.getSnapshot().terrainAreas.every(area => !area.bakedWaterGroup)).toBe(true)
    store.updateTerrainArea('secret', { visibility: 'gm' })
    store.updateTerrainArea('bay', { visibility: 'gm' })
    expect(store.bakeRelationGroup(bay)).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').terrainAreas).toHaveLength(0)
  })

  it('can fix and release a plant without storing the host and rotate its original offset with it', () => {
    const fern: PropV2 = { ...counter('fern', 3100), moduleKind: undefined, category: 'fern', autoVegetation: true,
      rotationDeg: 17, mirrored: true, scale: 1.25, sizeMm: { width: 350, depth: 170, height: 480 } }
    const store = new WorldStore({ ...base(), props: [fern], walls: [{ id: 'stone', floorId, roomIds: [], style: 'ruins-stone',
      startMm: { x: 500, y: 3040 }, endMm: { x: 10900, y: 3040 }, heightMm: 3400, thicknessMm: 180,
      elevationMm: 0, openings: [], blocksMovement: true, blocksSight: true }] })
    const before = store.getSnapshot()
    expect(view(store).props[0].growth).toBe('vine')
    expect(store.pinPropGrowth('fern')).toBe(true)
    roundTrip(store, before)
    store.setWorldRelations({ enabled: false })
    const reopened = new WorldStore(parseWorldBlueprint(store.getSnapshot()))
    expect(view(reopened).props[0].growth).toBe('vine')
    expect(filterWorldForAudience(reopened.getSnapshot(), 'player').props[0].mountSource).toBeUndefined()
    expect(reopened.transformPlanSelection(floorId, { propIds: ['fern'] }, { kind: 'rotate', deltaDeg: 90, pivotMm: fern.positionMm })).toBe(true)
    expect(reopened.updateProp('fern', { autoVegetation: true })).toBe(true)
    expect(view(reopened).props[0]).toMatchObject({ positionMm: fern.positionMm, rotationDeg: 107, mirrored: true, scale: 1.25, sizeMm: fern.sizeMm })
    expect(view(reopened).props[0].growth).toBeUndefined()
  })
})
