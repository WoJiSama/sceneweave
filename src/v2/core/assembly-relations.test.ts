import { describe, expect, it } from 'vitest'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { filterWorldForAudience } from './audience.js'

const floorId = 'ground'
const point = (x: number, y: number) => ({ x, y })
const rect = (x0: number, y0: number, x1: number, y1: number) => [point(x0, y0), point(x1, y0), point(x1, y1), point(x0, y1)]

function targetStore() {
  return new WorldStore({ ...createBlankWorld({ theme: 'outdoor', widthMm: 50000, heightMm: 50000 }),
    id: 'target-map', relations: { enabled: true } })
}

describe('assembly relation ancestry', () => {
  it('remaps pinned bridge IDs and removes the copied bridge without touching the source', () => {
    const sourceStore = new WorldStore({ ...createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }), id: 'source-map', relations: { enabled: true } })
    const roadId = sourceStore.addPath({ id: 'road:main+east', floorId, kind: 'road', centerlineMm: [point(1000, 5000), point(15000, 5000)], widthMm: 1600, elevationMm: 0, material: 'path-cobble', visibility: 'public' })!
    sourceStore.addTerrainArea({ id: 'water:z+west', floorId, kind: 'water', polygonMm: rect(6400, 3000, 8400, 7000), visibility: 'public', priority: 1, elevationMm: -600, material: 'water-stream' })
    sourceStore.addTerrainArea({ id: 'water:a+east', floorId, kind: 'water', polygonMm: rect(8000, 3000, 10000, 7000), visibility: 'public', priority: 1, elevationMm: -600, material: 'water-stream' })
    const sourceView = filterWorldForAudience(sourceStore.getSnapshot(), 'gm')
    const record = sourceView.derivedRelations!.records.find(item => item.kind === 'path-water-bridge')!
    expect(record.key).toBe(`bridge:${roadId}:water:a+east+water:z+west:0`)
    const bridgeId = sourceStore.pinDerivedRelation(record, sourceView)!
    const source = sourceStore.getSnapshot()
    const target = targetStore()
    const group = target.placeAssembly(source, { floorId, sourceFloorId: floorId, anchorMm: point(25000, 25000), quarterTurns: 0 })
    const copied = target.getSnapshot()
    const owner = copied.paths.find(path => path.pinnedRelationKeys?.length)!
    const bridge = copied.paths.find(path => path.pinnedSource)
    expect(owner.id).not.toBe(roadId)
    expect(bridge?.id).not.toBe(bridgeId)
    const copiedWaters = copied.terrainAreas.filter(area => area.kind === 'water')
    expect(copiedWaters).toHaveLength(2)
    const key = `bridge:${owner.id}:${copiedWaters.map(area => area.id).sort().join('+')}:0`
    expect(bridge?.pinnedSource).toEqual({ kind: 'path', id: owner.id, key })
    expect(owner.pinnedRelationKeys).toEqual([key])
    expect(filterWorldForAudience(copied, 'gm').paths.filter(path => path.kind === 'bridge')).toHaveLength(1)
    target.duplicateAssembly(group.id, { floorId, anchorMm: point(35000, 35000), quarterTurns: 0 })
    expect(filterWorldForAudience(target.getSnapshot(), 'gm').paths.filter(path => path.kind === 'bridge')).toHaveLength(2)
    expect(target.unpinDerivedRelation({ kind: 'path', id: owner.id }, key)).toBe(true)
    expect(target.getSnapshot().paths.some(path => path.id === bridge?.id)).toBe(false)
    expect(target.getSnapshot().paths.filter(path => path.kind === 'bridge')).toHaveLength(1)
    expect(filterWorldForAudience(target.getSnapshot(), 'gm').derivedRelations?.records.filter(item => item.kind === 'path-water-bridge')
      .map(item => item.key)).toEqual([key])
    expect(sourceStore.getSnapshot().paths.some(path => path.id === bridgeId)).toBe(true)
  })

  it('remaps wall archway ancestry including IDs containing delimiters', () => {
    const draftStore = new WorldStore({ ...createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }), id: 'source-map', relations: { enabled: true } })
    const originalWallId = draftStore.addWall({ floorId, startMm: point(1000, 4000), endMm: point(9000, 4000), heightMm: 3000 })!
    draftStore.addPath({ id: 'road:z+lane', floorId, kind: 'road', centerlineMm: [point(5000, 1000), point(5000, 8000)], widthMm: 1600, elevationMm: 0, material: 'path-cobble', visibility: 'public' })
    draftStore.addPath({ id: 'road:a+lane', floorId, kind: 'road', centerlineMm: [point(5200, 1000), point(5200, 8000)], widthMm: 1600, elevationMm: 0, material: 'path-cobble', visibility: 'public' })
    const draft = draftStore.getSnapshot()
    const wallId = 'wall:main+east'
    const sourceStore = new WorldStore({ ...draft,
      walls: draft.walls.map(wall => wall.id === originalWallId ? { ...wall, id: wallId } : wall) })
    const sourceView = filterWorldForAudience(sourceStore.getSnapshot(), 'gm')
    const record = sourceView.derivedRelations!.records.find(item => item.kind === 'path-wall-archway')!
    expect(record.key).toBe(`arch:${wallId}:road:a+lane+road:z+lane:0`)
    const openingId = sourceStore.pinDerivedRelation(record, sourceView)!
    const target = targetStore()
    const group = target.placeAssembly({ ...sourceStore.getSnapshot(), id: 'source-map' }, { floorId, sourceFloorId: floorId, anchorMm: point(25000, 25000), quarterTurns: 0 })
    const copied = target.getSnapshot()
    const wall = copied.walls.find(item => item.openings.some(opening => opening.id !== openingId))!
    const opening = wall.openings[0]
    expect(wall.id).not.toBe(wallId)
    expect(opening.pinnedSource?.kind).toBe('wall')
    expect(opening.pinnedSource?.id).toBe(wall.id)
    const key = `arch:${wall.id}:${copied.paths.map(path => path.id).sort().join('+')}:0`
    expect(opening.pinnedSource?.key).toBe(key)
    expect(wall.pinnedRelationKeys).toEqual([opening.pinnedSource!.key])
    expect(filterWorldForAudience(copied, 'gm').walls.flatMap(item => item.openings)).toHaveLength(1)
    target.duplicateAssembly(group.id, { floorId, anchorMm: point(35000, 35000), quarterTurns: 0 })
    expect(filterWorldForAudience(target.getSnapshot(), 'gm').walls.flatMap(item => item.openings)).toHaveLength(2)
    expect(filterWorldForAudience(target.getSnapshot(), 'gm').derivedRelations?.records.filter(item => item.kind === 'path-wall-archway') ?? []).toHaveLength(0)
    expect(target.restoreAutoOpening({ kind: 'wall', id: wall.id }, opening.pinnedSource!.key)).toBe(true)
    expect(target.getSnapshot().walls.find(item => item.id === wall.id)?.openings).toHaveLength(0)
    expect(target.getSnapshot().walls.flatMap(item => item.openings)).toHaveLength(1)
    expect(sourceStore.getSnapshot().walls.flatMap(item => item.openings).map(item => item.id)).toEqual([openingId])
  })

  it('keeps a copied hand bridge when its source terrain was removed and clears stale ancestry', () => {
    const sourceStore = new WorldStore({ ...createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }), id: 'source-map', relations: { enabled: true } })
    sourceStore.addPath({ id: 'road', floorId, kind: 'road', centerlineMm: [point(1000, 5000), point(15000, 5000)], widthMm: 1600, elevationMm: 0, material: 'path-cobble', visibility: 'public' })
    sourceStore.addTerrainArea({ id: 'water', floorId, kind: 'water', polygonMm: rect(6400, 3000, 9600, 7000), visibility: 'public', priority: 1, elevationMm: -600, material: 'water-stream' })
    const view = filterWorldForAudience(sourceStore.getSnapshot(), 'gm')
    const record = view.derivedRelations!.records.find(item => item.kind === 'path-water-bridge')!
    sourceStore.pinDerivedRelation(record, view)
    const source = { ...sourceStore.getSnapshot(), terrainAreas: [] }
    const target = targetStore()
    target.addTerrainArea({ id: 'water', floorId, kind: 'water', polygonMm: rect(6400, 3000, 9600, 7000),
      visibility: 'public', priority: 1, elevationMm: -600, material: 'water-stream' })
    target.placeAssembly(source, { floorId, sourceFloorId: floorId, anchorMm: point(25000, 25000), quarterTurns: 0 })
    const copied = target.getSnapshot()
    const bridge = copied.paths.find(path => path.kind === 'bridge')!
    const owner = copied.paths.find(path => path.id !== bridge.id && path.kind === 'road')!
    expect(bridge.pinnedSource).toBeUndefined()
    expect(owner.pinnedRelationKeys).toBeUndefined()
    expect(copied.paths.filter(path => path.kind === 'bridge')).toHaveLength(1)
  })

  it.each(['room', 'wall'] as const)('remaps a shared door with %s provenance and its fusion keys', kind => {
    const store = new WorldStore({ ...createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }), id: 'source-map', relations: { enabled: true } })
    const left = store.addRoom({ floorId, name: 'Left', polygonMm: rect(1000, 1000, 5000, 5000) })!.roomId
    const right = store.addRoom({ floorId, name: 'Right', polygonMm: rect(5000, 1000, 9000, 5000) })!.roomId
    expect(store.setRoomFusionMode(left, 'party-door')).toBe(true)
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const record = view.derivedRelations!.records.find(item => item.kind === 'room-room-fusion' && item.wallId)!
    const openingId = store.pinDerivedRelation(record, view)!
    const doc = store.getSnapshot()
    const roomKey = [left, right].sort().join('+')
    const source = { ...doc, rooms: [...doc.rooms].sort((a, b) => a.id < b.id ? 1 : -1),
      walls: doc.walls.map(wall => wall.openings.some(opening => opening.id === openingId) ? {
        ...wall, pinnedRelationKeys: [`fusion-door:${roomKey}`, `fusion:${roomKey}`, 'hand-authored-key'],
        openings: wall.openings.map(opening => opening.id === openingId ? { ...opening,
          pinnedSource: { kind, id: kind === 'room' ? left : wall.id, key: `fusion-door:${roomKey}` },
        } : opening),
      } : wall),
    }
    const target = targetStore()
    target.placeAssembly(source, { floorId, sourceFloorId: floorId, anchorMm: point(25000, 25000), quarterTurns: 0 })
    const copied = target.getSnapshot()
    const wall = copied.walls.find(item => item.roomIds.length === 2)!
    const newRoomKey = [...wall.roomIds].sort().join('+')
    const owner = kind === 'wall' ? wall.id : copied.rooms.find(room => room.name === 'Left')!.id
    expect(wall.pinnedRelationKeys).toEqual([`fusion-door:${newRoomKey}`, `fusion:${newRoomKey}`, 'hand-authored-key'])
    expect(wall.openings[0].pinnedSource).toEqual({ kind, id: owner, key: `fusion-door:${newRoomKey}` })
    expect(filterWorldForAudience(copied, 'gm').walls.flatMap(item => item.openings)).toHaveLength(1)
    expect(target.restoreAutoOpening({ kind, id: owner }, `fusion-door:${newRoomKey}`)).toBe(true)
    expect(target.getSnapshot().walls.find(item => item.id === wall.id)?.openings).toHaveLength(0)
  })

  it('copies a persisted stair pin on a flat source and restores it by the new road key', () => {
    const store = new WorldStore({ ...createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 20000 }), id: 'source-map' })
    const id = 'road:steps+main'
    const key = `stairs:${id}:12`
    const path = { floorId, widthMm: 1400, elevationMm: 0, visibility: 'public', material: 'stone-floor',
      centerlineMm: [point(1000, 5000), point(9000, 5000)] } as const
    expect(store.addPath({ ...path, id, kind: 'road', centerlineMm: [...path.centerlineMm], pinnedRelationKeys: [key] })).toBe(id)
    expect(store.addPath({ ...path, id: 'steps', kind: 'stairs', centerlineMm: [point(3000, 5000), point(6000, 5000)],
      fromElevationMm: 0, toElevationMm: 600, stepCount: 4, pinnedSource: { kind: 'path', id, key } })).toBe('steps')
    const target = targetStore()
    target.placeAssembly(store.getSnapshot(), { floorId, sourceFloorId: floorId, anchorMm: point(25000, 25000), quarterTurns: 0 })
    const copied = target.getSnapshot()
    const road = copied.paths.find(item => item.kind === 'road')!
    const stairs = copied.paths.find(item => item.kind === 'stairs')!
    const copiedKey = `stairs:${road.id}:12`
    expect(road.pinnedRelationKeys).toEqual([copiedKey])
    expect(stairs.pinnedSource).toEqual({ kind: 'path', id: road.id, key: copiedKey })
    expect(target.unpinDerivedRelation({ kind: 'path', id: road.id }, copiedKey)).toBe(true)
    expect(target.getSnapshot().paths).toHaveLength(1)
  })
})
