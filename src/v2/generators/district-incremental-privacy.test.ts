import { describe, expect, it } from 'vitest'
import {
  addRoomWithSharedWalls, createBlankWorld, filterWorldForAudience, isTrustedPublicBackdropProp,
  parseWorldBlueprint, pointInPolygonMm, WorldStore,
  type DistrictEdit, type PathV2, type PointMm, type PropV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { planDistrict, planDistrictWithStats, planPlantsFullReference } from './district.js'
import { collectFillBlockers, propFootprint } from './prop-fill-clearance.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

const floorId = 'ground'
const forest: DistrictEdit = { areaId: 'base-ground', kind: 'forest', seed: 19, density: 85, side: 'both' }
const blank = (size = 48_000) => createBlankWorld({ theme: 'outdoor', widthMm: size, heightMm: size })
const player = (doc: WorldDocumentV2) => filterWorldForAudience(doc, 'player', floorId)
const rect = (x: number, y: number, w: number, h: number) =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const footprint = (p: PropV2) => propFootprint(p.positionMm, p.sizeMm.width * (p.scale ?? 1), p.sizeMm.depth * (p.scale ?? 1), p.rotationDeg)
const nearCenter = (p: PropV2) => p.layer === 'canopy' && Math.abs(p.positionMm.x - 24000) < 14000 && Math.abs(p.positionMm.y - 24000) < 14000
const vault = (p: PointMm) => ({ floorId, polygonMm: rect(p.x - 5000, p.y - 4000, 10000, 8000), visibility: 'gm' as const })

function withSecrets(doc: WorldDocumentV2, positionMm: PointMm) {
  const added = addRoomWithSharedWalls(doc, vault(positionMm))
  const base = { floorId, roomId: added.roomId, positionMm, elevationMm: 0, visibility: 'gm' as const }
  return parseWorldBlueprint({
    ...added.doc,
    props: [...doc.props, { ...base, id: 'hidden-box', category: 'crate', name: '暗箱', layer: 'object', rotationDeg: 12,
      sizeMm: { width: 2000, depth: 1800, height: 950 } }],
    lights: [{ ...base, id: 'hidden-lamp', radiusMm: 2700, color: '#ffcc88', intensity: 1 }],
  })
}

describe('public district generation', () => {
  it.each(['forest', 'meadow'] as const)('publishes the identical %s over an unmasked vault in either edit order', kind => {
    const before = blank()
    const edit = { ...forest, kind }
    const open = planDistrict(before, edit)
    const tree = open.props.find(nearCenter)!
    expect(tree).toBeDefined()
    expect(open.props.every(p => isTrustedPublicBackdropProp(p) && p.nameOrigin === 'generated' &&
      (p.layer === 'ground' || (p.layer === 'canopy' && p.volumeKind === 'tree')))).toBe(true)
    const secret = withSecrets(before, tree.positionMm)
    expect(collectFillBlockers(secret, floorId, 4000)!.blocks(footprint(tree), 0)).toBe(true)
    expect(collectFillBlockers(secret, floorId, 4000, undefined, undefined, 0, { publicOnly: true })!
      .blocks(footprint(tree), 0)).toBe(false)
    const hiddenFirst = planDistrict(secret, edit)
    const treesFirst = withSecrets(open, tree.positionMm)
    expect(player(hiddenFirst)).toEqual(player(open))
    expect(player(treesFirst)).toEqual(player(open))
    expect(player(hiddenFirst).props.some(p => p.layer === 'canopy' && pointInPolygonMm(p.positionMm, secret.rooms[0].polygonMm))).toBe(true)

    const store = new WorldStore(before, { districtPlanner: planDistrict })
    expect(store.updateDistrict(edit)).toBe(true)
    const visible = player(store.getSnapshot())
    expect(store.addRoom(vault(tree.positionMm))).toBeTruthy()
    expect(player(store.getSnapshot())).toEqual(visible)
  })

  it('excludes unrevealed doors, includes their swing after revelation and preserves complete GM clearance', () => {
    const store = new WorldStore(blank())
    const wall = store.addWall({ floorId, startMm: { x: 1000, y: 4000 }, endMm: { x: 9000, y: 4000 } })!
    const door = store.addOpening(wall, { kind: 'door', centerOffsetMm: 4000, widthMm: 1000, secret: true })!
    const probe = streetFootprint(rect(4900, 4450, 200, 100))
    const blocks = (publicOnly: boolean) => collectFillBlockers(store.getSnapshot(), floorId, 4000, undefined, undefined, 0,
      { publicOnly })!.blocks(probe, 0)
    expect(blocks(true)).toBe(false)
    expect(blocks(false)).toBe(true)
    expect(store.updateOpening(wall, door, { revealed: true })).toBe(true)
    expect(blocks(true)).toBe(true)
  })

  it('does no candidate work for a GM road, water, prop or a mask owned by a private cave', () => {
    const open = planDistrict(blank(), forest)
    const polygonMm = rect(6000, 6000, 36000, 36000)
    const hidden: WorldDocumentV2 = {
      ...open,
      excavations: [{ id: 'cave', floorId, terrainFloorId: floorId, polygonMm,
        bottomElevationMm: -4000, clearHeightMm: 3000, visibility: 'gm' }],
      privacyMasks: [{ id: 'underground', floorId, spaceId: 'cave', polygonMm, preservePublicRooms: false }],
      terrainAreas: [...open.terrainAreas, { id: 'lake', floorId, polygonMm, kind: 'water',
        elevationMm: -200, priority: 2, material: 'water-stream', visibility: 'gm' }],
      paths: [{ id: 'hidden-road', floorId, kind: 'road', widthMm: 6000, elevationMm: 0, material: 'path-cobble',
        centerlineMm: [{ x: 0, y: 24000 }, { x: 48000, y: 24000 }], visibility: 'gm' }],
      props: [...open.props, { id: 'private', floorId, name: '箱子', category: 'crate', layer: 'object',
        positionMm: open.props[0].positionMm, sizeMm: { width: 2000, depth: 2000, height: 1000 },
        visibility: 'gm', elevationMm: 0, rotationDeg: 0 }],
    }
    const { doc, stats } = planDistrictWithStats(hidden, forest)
    expect(stats).toMatchObject({ mode: 'incremental', evaluatedCells: 0, reusedProps: open.props.length })
    expect(player(doc)).toEqual(player(open))
    expect(doc).toStrictEqual(planPlantsFullReference(hidden, forest))
  })

  it('leaves the entire resolved player mask opaque, including the tree crowns at its edge', () => {
    const doc = blank(), polygonMm = rect(14000, 14000, 20000, 20000)
    const mask = { id: 'redaction', floorId, polygonMm, preservePublicRooms: false }
    const open = planDistrict(doc, forest)
    const planned = planDistrict({ ...doc, privacyMasks: [mask] }, forest)
    const hidden = planDistrict({ ...withSecrets(doc, { x: 24000, y: 24000 }), privacyMasks: [mask] }, forest)
    expect(planned.props.length).toBeLessThan(open.props.length)
    expect(planned.props.every(p => !streetFootprintsOverlap(footprint(p), streetFootprint(polygonMm), 120))).toBe(true)
    expect(player(hidden)).toEqual(player(planned))
    expect(player(planned).privacyMasks).toMatchObject([{ outerMm: polygonMm, holesMm: [] }])
    expect(player(planned).props).toHaveLength(planned.props.length)
  })

  it('keeps GM vegetation on complete geometry and preserves legacy solid canopy unless explicitly converted', () => {
    const doc = blank()
    const solid = planDistrict(doc, { ...forest, forestRole: 'solid' })
    const tree = solid.props.find(nearCenter)!
    expect(solid.props.filter(p => p.layer === 'ground').every(isTrustedPublicBackdropProp)).toBe(true)
    const reopened = parseWorldBlueprint(solid)
    const extended = planDistrict(reopened, { ...forest, polygonMm: rect(0, 0, 72000, 48000) })
    expect(extended.props.filter(p => p.layer === 'canopy').every(p => !p.publicBackdrop && !p.isDecoration)).toBe(true)
    const converted = planDistrict(extended, { ...forest, forestRole: 'backdrop' })
    expect(converted.props.every(isTrustedPublicBackdropProp)).toBe(true)
    const secret = withSecrets(doc, tree.positionMm)
    secret.terrainAreas[0].visibility = 'gm'
    const gm = planDistrict(secret, forest)
    expect(gm.props.every(p => p.visibility === 'gm' && !p.publicBackdrop)).toBe(true)
    expect(gm.props.filter(p => !p.roomId).every(p => !streetFootprintsOverlap(footprint(p),
      streetFootprint(secret.rooms[0].polygonMm)))).toBe(true)
    expect(player(gm).props).toEqual([])
  })

  it('rejects the whole solid forest or village instead of working around a hidden room', () => {
    const before = blank()
    const solid = { ...forest, forestRole: 'solid' as const }
    const village = { ...forest, kind: 'village' as const }
    const trees = planDistrict(before, solid), tree = trees.props.find(nearCenter)!
    const street = planDistrict(before, village)
    const house = street.rooms[0]
    const atTree = withSecrets(before, tree.positionMm)
    const atHouse = addRoomWithSharedWalls(before, { floorId, polygonMm: house.polygonMm, visibility: 'gm' }).doc
    expect(() => planDistrict(atTree, solid)).toThrow(/实体林.*私密房间.*冲突/)
    expect(() => planDistrict(addRoomWithSharedWalls(trees, vault(tree.positionMm)).doc, forest)).toThrow(/实体林.*冲突/)
    expect(() => planDistrict(atHouse, village)).toThrow(/住宅.*私密房间.*冲突/)
    const overlap = { ...atHouse.rooms[0], id: 'vault', buildingId: undefined }
    expect(() => planDistrict({ ...street, rooms: [...street.rooms, overlap] }, street.districts![0])).toThrow(/住宅.*冲突/)
    for (const [doc, rules] of [[atTree, solid], [atHouse, village]] as const) {
      const store = new WorldStore(doc, { districtPlanner: planDistrict })
      const snapshot = store.getSnapshot()
      expect(store.updateDistrict(rules)).toBe(false)
      expect(store.getLastError()).toMatch(/私密房间.*冲突/)
      expect(store.getSnapshot()).toBe(snapshot)
      expect(store.canUndo()).toBe(false)
    }
  })

  it('keeps house and plant draws independent of occupied path and prop IDs', () => {
    const village = { ...forest, kind: 'village' as const }
    const a = planDistrict(blank(), village)
    const b = planDistrict(blank(), village, new Set(['path-1', 'prop-2', 'prop-3', 'room-1']))
    expect(b.paths[0].id).not.toBe(a.paths[0].id)
    const appearance = (d: WorldDocumentV2) => ({
      homes: d.rooms.map(r => [r.polygonMm, r.frontage, r.name]),
      facades: d.buildings.map(b => b.facade),
      plants: d.props.map(p => [p.positionMm, p.scale, p.category, p.rotationDeg, p.modelSeed]),
    })
    expect(appearance(b)).toStrictEqual(appearance(a))
  })
})

describe('incremental plant planning', () => {
  it('matches full enumeration on every live edit of a 200 m forest, including the competition halo', () => {
    const doc = blank(200000)
    const road: PathV2 = {
      id: 'through', floorId, kind: 'road', material: 'path-cobble', visibility: 'public', elevationMm: 0,
      widthMm: 2600, centerlineMm: [{ x: 0, y: 100000 }, { x: 200000, y: 100000 }],
    }
    doc.paths = [road]
    const calls: { result: ReturnType<typeof planDistrictWithStats>; reference: WorldDocumentV2; before: WorldDocumentV2 }[] = []
    const store = new WorldStore(doc, {
      expandFloorBounds: true,
      districtPlanner(before, edit, ids) {
        const result = planDistrictWithStats(before, edit, ids)
        const reference = planPlantsFullReference(before, edit, ids)
        calls.push({ result, reference, before })
        return result.doc
      },
    })
    expect(store.updateDistrict(forest)).toBe(true)
    const initial = calls.shift()!
    expect(initial.result.stats.mode).toBe('full')
    expect(initial.result.stats.evaluatedCells).toBe(initial.result.stats.totalCells)
    expect(initial.result.doc).toStrictEqual(initial.reference)
    const check = (label: string) => {
      expect(calls, label).toHaveLength(1)
      const { result: { stats, doc: planned }, reference, before } = calls.shift()!
      expect(stats, label).toMatchObject({ mode: 'incremental' })
      expect(stats.evaluatedCells).toBeGreaterThan(0)
      expect(stats.evaluatedCells / stats.totalCells).toBeLessThan(.20)
      expect(stats.reusedProps).toBeGreaterThan(before.props.length * .7)
      const old = new Set(before.props)
      expect(planned.props.filter(p => old.has(p)).length).toBeGreaterThanOrEqual(stats.reusedProps)
      expect(planned, label).toStrictEqual(reference)
    }
    expect(store.updateTerrainArea(forest.areaId, { polygonMm: rect(0, 0, 202000, 200000) })).toBe(true)
    check('east +2m')
    const expanded = store.getSnapshot()
    const target = expanded.props.find(p => p.layer === 'canopy' && Math.abs(p.positionMm.x - 97000) < 8000 &&
      Math.abs(p.positionMm.y - 65000) < 8000)!
    const { x, y } = target.positionMm
    const room = store.addRoom({ floorId, polygonMm: rect(x - 3000, y - 2000, 6000, 4000) })!
    expect(room).toBeTruthy()
    check('add room')
    expect(store.getSnapshot().props).not.toContain(target)
    expect(store.moveRoom(room.roomId, { x: -10000, y: 0 })).toBe(true)
    check('move west 10m')
    expect(store.getSnapshot().props.some(p => p.positionMm.x === x && p.positionMm.y === y)).toBe(true)
    expect(store.deleteRoom(room.roomId)).toBe(true)
    check('delete room')
    expect(store.getSnapshot().props).toHaveLength(expanded.props.length)
    expect(store.updatePath(road.id, { centerlineMm: road.centerlineMm.map(p => ({ ...p, y: 102000 })) })).toBe(true)
    check('move road')
    const changed = store.getSnapshot()
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().paths[0]).toEqual(road)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(changed)
  }, 30000)

  it('refreshes both token footprints on placement, translation and removal without claiming the token', () => {
    const results: ReturnType<typeof planDistrictWithStats>[] = []
    const store = new WorldStore(blank(120000), {
      districtPlanner(before, edit, ids) {
        const result = planDistrictWithStats(before, edit, ids)
        results.push(result)
        return result.doc
      },
    })
    expect(store.updateDistrict(forest)).toBe(true)
    const first = store.getSnapshot()
    const a = first.props.find(nearCenter)!.positionMm
    const b = first.props.find(p => p.layer === 'canopy' && p.positionMm.x > 72000 && p.positionMm.y > 72000)!.positionMm
    const hasTree = (at: PointMm) => store.getSnapshot().props.some(p => p.layer === 'canopy' &&
      p.positionMm.x === at.x && p.positionMm.y === at.y)
    const token = store.addProp({ name: '棋子', layer: 'object', category: 'generic', visibility: 'public', floorId,
      sizeMm: { width: 200, depth: 200, height: 1000 }, positionMm: a, rotationDeg: 30, elevationMm: 0,
      token: { footprint: { mode: 'cells', columns: 4, rows: 3 } } })!
    expect(token).toBeTruthy()
    expect(store.getSnapshot().districts![0].members.some(m => m.entityId === token)).toBe(false)
    expect(hasTree(a)).toBe(false)
    expect(store.batchMoveEntities(floorId, [{ kind: 'prop', id: token }], { x: b.x - a.x, y: b.y - a.y })).toBe(true)
    expect(hasTree(a)).toBe(true)
    expect(hasTree(b)).toBe(false)
    expect(store.deleteProp(token)).toBe(true)
    expect(hasTree(b)).toBe(true)
    expect(results.map(r => r.stats.mode)).toEqual(['full', 'incremental', 'incremental', 'incremental'])
  })

  it('replays concave cuts, retreats, masks and external obstacles exactly, and falls back on unsafe reuse', () => {
    const before = planDistrict(blank(120000), forest)
    const compare = (doc: WorldDocumentV2, edit: DistrictEdit, reason?: string) => {
      const result = planDistrictWithStats(doc, edit)
      expect(result.doc).toStrictEqual(planPlantsFullReference(doc, edit))
      if (reason) expect(result.stats).toMatchObject({ mode: 'full', fallbackReason: reason, evaluatedCells: result.stats.totalCells })
      else expect(result.stats.mode).toBe('incremental')
      return result.doc
    }
    const edge = rect(-1200, 0, 121200, 120000)
    edge.splice(2, 0, { x: 120000, y: 50000 }, { x: 106000, y: 60000 }, { x: 120000, y: 70000 })
    const cut = compare(before, { ...forest, polygonMm: edge })
    const retreat = compare(cut, { ...forest, polygonMm: rect(0, 0, 118000, 120000) })
    const mask = { id: 'mask', floorId, polygonMm: rect(50000, 50000, 20000, 6000), preservePublicRooms: false }
    const masked = compare({ ...retreat, privacyMasks: [mask] }, forest)
    const crate: PropV2 = { id: 'crate', name: '货箱', floorId, layer: 'object', category: 'crate', visibility: 'public',
      positionMm: { x: 72000, y: 58000 }, rotationDeg: 45, elevationMm: 0, sizeMm: { width: 4200, depth: 1800, height: 2000 } }
    const placed = compare({ ...masked, props: [...masked.props, crate] }, forest)
    compare({ ...placed, props: placed.props.map(p => p === crate ? { ...p, positionMm: { x: 74000, y: 60000 } } : p) }, forest)
    compare(before, { ...forest, density: 90 }, 'rules-changed')
    compare(before, { ...forest, forestRole: 'solid' }, 'rules-changed')
    compare(before, { ...forest, polygonMm: rect(40000, 40000, 40000, 40000) }, 'dirty-coverage-over-60%')
    compare(parseWorldBlueprint(before), forest, 'missing-baseline')
  }, 30000)
})
