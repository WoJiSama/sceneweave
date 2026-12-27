import { describe, expect, it } from 'vitest'
import {
  addRoomWithSharedWalls, createBlankWorld, filterWorldForAudience, isFluidGuideInsideMm, parseWorldBlueprint, pointInPolygonMm,
  resolveRelationsConfig, solvePathAndWallRelations, WorldStore,
  type DistrictEdit, type DistrictV2, type PathV2, type PointMm, type WorldDocumentV2,
} from '@sceneweave/core'
import { createSupportEditPolicy } from '@sceneweave/terrain'
import { planDistrict } from './district.js'
import { propFootprint } from './prop-fill-clearance.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

const point = (x: number, y: number) => ({ x, y })
const rectangle = (x: number, y: number, w: number, h: number) =>
  [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)]
const blank = (widthMm = 38000, heightMm = 32000) => createBlankWorld({ theme: 'outdoor', widthMm, heightMm })
const options = (doc: WorldDocumentV2, kind: DistrictEdit['kind'], overrides: Partial<DistrictEdit> = {}): DistrictEdit =>
  ({ areaId: doc.terrainAreas[0].id, kind, seed: 19, density: 100, side: 'both', ...overrides })
const fixture = (doc = blank()) => new WorldStore(doc, { districtPlanner: planDistrict })
const generated = (doc: WorldDocumentV2, kind: DistrictV2['kind']) => {
  const ids = new Set(doc.districts![0].members.filter(m => m.slot.startsWith('eco:' + kind + ':')).map(m => m.entityId))
  return {
    areas: doc.terrainAreas.filter(a => ids.has(a.id)),
    props: doc.props.filter(p => ids.has(p.id)),
    cliffs: doc.escarpments?.filter(c => ids.has(c.id)) ?? [],
    paths: doc.paths.filter(p => ids.has(p.id)),
  }
}
const road = (doc: WorldDocumentV2, centerlineMm: PointMm[], id = 'manual-road'): PathV2 => ({
  id, floorId: doc.floors[0].id, kind: 'road', centerlineMm, widthMm: 2200,
  elevationMm: 0, material: 'path-cobble', visibility: 'public',
})

describe('ecological districts', () => {
  it('converts all six kinds, cleans obsolete automatic entities and keeps one complete undo/redo step', () => {
    const kinds: DistrictV2['kind'][] = ['meadow', 'forest', 'village', 'water', 'farmland', 'plateau']
    for (const start of kinds) {
      const store = fixture()
      expect(store.updateDistrict(options(store.getSnapshot(), start))).toBe(true)
      const before = store.getSnapshot()
      for (const kind of kinds.filter(kind => kind !== start)) {
        expect(store.updateDistrict(options(before, kind))).toBe(true)
        const changed = store.getSnapshot()
        expect(changed.districts![0]).toMatchObject({ kind, anchorMm: before.districts![0].anchorMm })
        const obsolete = before.districts![0].members.filter(m => m.slot.startsWith('eco:') || m.kind === 'room')
        expect(changed.districts![0].members.some(m => obsolete.some(old => old.entityId === m.entityId))).toBe(false)
        expect(changed.paths).toHaveLength(kind === 'village' ? 1 : 0)
        expect(changed.rooms.length > 0).toBe(kind === 'village')
        expect(changed.terrainAreas).toHaveLength(['water', 'farmland', 'plateau'].includes(kind) ? 2 : 1)
        expect(changed.escarpments?.length ?? 0).toBe(kind === 'plateau' ? 1 : 0)
        store.undo()
        expect(store.getSnapshot()).toEqual(before)
        store.redo()
        expect(store.getSnapshot()).toEqual(changed)
        store.undo()
      }
    }
  })

  it('uses an organic lake by default and switches explicitly to a meandering river with a timber crossing', () => {
    const doc = blank()
    const crossing = road(doc, [point(19000, 0), point(19000, 32000)])
    doc.paths.push(crossing)
    doc.relations = { enabled: true }
    const store = fixture(doc)
    expect(store.updateDistrict(options(doc, 'water'))).toBe(true)
    const lake = generated(store.getSnapshot(), 'water').areas[0]
    expect(lake.fluid).toMatchObject({ liquid: 'water', mode: 'still', bank: 'auto' })
    expect(lake.polygonMm.length).toBeGreaterThan(20)
    expect(lake.fluid?.centerlineMm).toBeUndefined()
    expect(store.updateDistrict(options(doc, 'water', { waterForm: 'river' }))).toBe(true)
    const snapshot = store.getSnapshot()
    const { areas: [stream], props } = generated(snapshot, 'water')
    expect(stream.fluid).toMatchObject({ liquid: 'water', mode: 'river', bank: 'auto' })
    const line = stream.fluid!.centerlineMm!
    expect(line.length).toBeGreaterThan(6)
    expect(new Set(line.map(p => p.y)).size).toBeGreaterThan(4)
    expect(isFluidGuideInsideMm(line, stream.polygonMm)).toBe(true)
    expect(props.some(p => ['willow-tree', 'boulder', 'shrub'].includes(p.category))).toBe(true)
    expect(snapshot.paths).toEqual([crossing])
    const view = filterWorldForAudience(snapshot, 'player')
    const bridges = solvePathAndWallRelations(view, resolveRelationsConfig(view.relations))
    expect(bridges.paths).toContainEqual(expect.objectContaining({ kind: 'bridge', material: 'bridge-timber' }))
    expect(store.updateDistrict(options(doc, 'water', { waterForm: 'river' }))).toBe(false)
    const withoutRelations = { ...doc, relations: undefined }
    const legacy = planDistrict(withoutRelations, options(doc, 'water', { waterForm: 'river' }))
    expect(legacy.paths).toEqual([crossing])
    for (const audience of ['gm', 'player'] as const) {
      const bridges = (d: WorldDocumentV2) => filterWorldForAudience(d, audience).paths.filter(p => p.kind === 'bridge')
      expect(bridges(legacy)).toContainEqual(expect.objectContaining({ material: 'bridge-timber' }))
      expect(bridges({ ...legacy, relations: { enabled: false } })).toEqual([])
      expect(bridges({ ...legacy, paths: [] })).toEqual([])
      expect(bridges({ ...legacy, paths: [{ ...crossing, centerlineMm: [point(0, 0), point(0, 32000)] }] })).toEqual([])
    }
    const reverted = planDistrict(legacy, options(doc, 'meadow'))
    expect(reverted.paths).toEqual([crossing])
  })

  it('keeps local bridge derivation after a plateau round-trip but respects turning it off before or after the upgrade', () => {
    for (const disabled of [false, true]) {
      const doc = blank()
      doc.paths.push(road(doc, [point(19000, 0), point(19000, 32000)]))
      if (disabled) doc.relations = { enabled: false }
      const store = fixture(doc)
      const stream = options(doc, 'water', { waterForm: 'river' })
      const bridges = () => (['gm', 'player'] as const).map(audience =>
        filterWorldForAudience(parseWorldBlueprint(store.getSnapshot()), audience).paths.some(p => p.kind === 'bridge'))
      expect(store.updateDistrict(stream)).toBe(true)
      expect(bridges()).toEqual([!disabled, !disabled])
      expect(store.updateDistrict(options(doc, 'plateau'))).toBe(true)
      expect(bridges()).toEqual([false, false])
      expect(store.updateDistrict(stream)).toBe(true)
      expect(bridges()).toEqual([!disabled, !disabled])
      store.setWorldRelations({ enabled: false })
      expect(bridges()).toEqual([false, false])
      store.setWorldRelations({ enabled: true })
      expect(bridges()).toEqual([true, true])
    }
  })

  it('preserves the pinned shoreline and can still regrow its scenery', () => {
    const doc = blank()
    const store = fixture(doc)
    expect(store.updateDistrict(options(doc, 'water'))).toBe(true)
    const water = generated(store.getSnapshot(), 'water').areas[0]
    expect(store.updateTerrainArea(water.id, { priority: water.priority + 3 })).toBe(true)
    const pinned = store.getSnapshot().terrainAreas.find(a => a.id === water.id)
    expect(store.getSnapshot().districts![0].members.find(m => m.entityId === water.id)?.pinned).toBe(true)
    expect(store.updateDistrict(options(doc, 'water', { seed: 24 }))).toBe(true)
    const next = generated(store.getSnapshot(), 'water')
    expect(next.areas).toEqual([pinned])
    expect(next.props.length).toBeGreaterThan(0)
  })

  it('uses flat elongation or measured slope in auto mode and points its flow downhill', () => {
    const doc = blank(48000, 14500)
    let result = planDistrict(doc, options(doc, 'water'))
    expect(generated(result, 'water').areas[0].fluid?.mode).toBe('river')
    // The eastern edge is highest, so the guide must end to the west of its head.
    doc.floors[0].heightfield = { originMm: point(0, 0), cols: 6, rows: 3, cellSizeMm: 9600,
      rleMm: Array.from({ length: 18 }, (_, i) => [1, i % 6 * 540]).flat() }
    result = planDistrict(doc, options(doc, 'water'))
    const stream = generated(result, 'water').areas[0]
    expect(stream.fluid?.mode).toBe('river')
    expect(stream.fluid!.centerlineMm![0].x).toBeGreaterThan(stream.fluid!.centerlineMm!.at(-1)!.x)
  })

  it('samples relief underneath a newly drawn anchor without flattening other ground areas', () => {
    const doc = blank()
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'ridge', elevationMm: 1300, priority: 5,
      polygonMm: rectangle(0, 0, 19000, 32000) })
    const store = fixture(doc)
    expect(store.createDistrict({
      ground: { floorId: 'ground', priority: 6, material: 'ground-grass', polygonMm: rectangle(2000, 2000, 34000, 27000) },
      district: { kind: 'water', density: 75, seed: 19, side: 'both' },
    })).toBe(true)
    const water = generated(store.getSnapshot(), 'water').areas[0]
    expect(water.fluid?.mode).toBe('river')
    expect(water.fluid?.centerlineMm![0].x).toBeLessThan(water.fluid!.centerlineMm!.at(-1)!.x)
  })

  it('reassesses auto water on sculpt and water level edits, preserving identity and a single undo', () => {
    const doc = blank(32000, 32000)
    const store = fixture(doc)
    expect(store.updateDistrict(options(doc, 'water'))).toBe(true)
    const lake = store.getSnapshot()
    const id = generated(lake, 'water').areas[0].id
    expect(store.setFloorHeightfield('ground', { originMm: point(0, 0), cols: 5, rows: 5, cellSizeMm: 8000,
      rleMm: Array.from({ length: 25 }, (_, i) => [1, i % 5 * 420]).flat() })).toBe(true)
    const slope = store.getSnapshot()
    expect(generated(slope, 'water').areas[0]).toMatchObject({ id, fluid: { mode: 'river' } })
    expect(store.setEnvironment({ globalWaterLevelMm: 2000 })).toBe(true)
    expect(generated(store.getSnapshot(), 'water').areas[0]).toMatchObject({ id, fluid: { mode: 'still' } })
    store.undo()
    expect(store.getSnapshot()).toEqual(slope)
    store.undo()
    expect(store.getSnapshot()).toEqual(lake)
  })

  it('leaves road gates at the farm boundary and honors density for farm supplies', () => {
    const doc = blank()
    const crossing = road(doc, [point(19000, 0), point(19000, 32000)])
    doc.paths.push(crossing)
    const dense = planDistrict(doc, options(doc, 'farmland'))
    const sparse = planDistrict(doc, options(doc, 'farmland', { density: 0 }))
    const { areas: [field], props } = generated(dense, 'farmland')
    expect(field).toMatchObject({ kind: 'ground', material: 'ground-loam', furrowAngleDeg: 0 })
    expect(props.filter(p => p.category === 'wooden-fence').length).toBeGreaterThan(30)
    expect(props.some(p => p.category === 'hay-bale')).toBe(true)
    expect(props.some(p => p.category === 'grain-sack')).toBe(true)
    expect(props.some(p => p.category === 'handcart')).toBe(true)
    const roadShape = streetFootprint(crossing.centerlineMm)
    expect(props.every(p => !streetFootprintsOverlap(
      roadShape, propFootprint(p.positionMm, p.sizeMm.width, p.sizeMm.depth, p.rotationDeg), crossing.widthMm / 2,
    ))).toBe(true)
    expect(generated(sparse, 'farmland').props.every(p => p.category === 'wooden-fence')).toBe(true)
  })

  it('builds a closed cliff for either winding, keeps scenery on the top, and rejects bad heights atomically', () => {
    for (const clockwise of [true, false]) {
      const doc = blank()
      doc.terrainAreas[0].elevationMm = 750
      if (clockwise) doc.terrainAreas[0].polygonMm.reverse()
      const store = fixture(doc)
      expect(store.updateDistrict(options(doc, 'plateau', { plateauHeightMm: 3100 }))).toBe(true)
      const snapshot = store.getSnapshot()
      const { areas: [top], cliffs: [cliff], props } = generated(snapshot, 'plateau')
      expect(top.elevationMm).toBe(3850)
      expect(cliff).toMatchObject({ closed: true, highSide: clockwise ? 'left' : 'right', guideMm: top.polygonMm,
        stations: [{ distanceMm: 0, bottomElevationMm: 750, topElevationMm: 3850 }] })
      expect(props.length).toBeGreaterThan(0)
      for (const p of props) {
        expect(p.elevationMm).toBe(top.elevationMm)
        expect(pointInPolygonMm(p.positionMm, top.polygonMm)).toBe(true)
      }
      expect(parseWorldBlueprint(snapshot)).toEqual(snapshot)
      for (const height of [599, 12001, 2200.5, NaN]) {
        expect(store.updateDistrict(options(doc, 'plateau', { plateauHeightMm: height }))).toBe(false)
        expect(store.getSnapshot()).toBe(snapshot)
      }
    }
  })

  it('grounds the same props on a changed plateau even above the normal drop limit', () => {
    const doc = blank()
    const store = new WorldStore(doc, { districtPlanner: planDistrict, supportEditPolicy: createSupportEditPolicy() })
    for (const height of [2200, 3600, 12000, 600]) {
      expect(store.updateDistrict(options(doc, 'plateau', { plateauHeightMm: height }))).toBe(true)
      const { props } = generated(store.getSnapshot(), 'plateau')
      expect(props.length).toBeGreaterThan(0)
      expect(props.every(p => p.elevationMm === height && p.supportElevationMm === height)).toBe(true)
    }
  })

  it('preserves a manually edited managed prop, unrelated scenery and an adopted road', () => {
    const doc = blank()
    const external = road(doc, [point(0, 16000), point(38000, 16000)])
    doc.paths.push(external)
    const store = fixture(doc)
    expect(store.updateDistrict(options(doc, 'village', { roadId: external.id }))).toBe(true)
    expect(store.updateDistrict(options(doc, 'farmland'))).toBe(true)
    const prop = generated(store.getSnapshot(), 'farmland').props[0]
    expect(store.updateProp(prop.id, { name: 'Edited fence' })).toBe(true)
    const edited = store.getSnapshot().props.find(p => p.id === prop.id)!
    expect(edited.publicBackdrop).toBeUndefined()
    const added = store.addProp({ ...edited, id: 'hand-placed', category: 'crate', name: 'Hand placed',
      positionMm: point(5000, 5000) })
    expect(added).toBeTruthy()
    const authored = store.getSnapshot()
    expect(store.updateDistrict(options(doc, 'plateau'))).toBe(true)
    const result = store.getSnapshot()
    expect(result.paths).toEqual([external])
    for (const id of [prop.id, added]) expect(result.props.find(p => p.id === id)).toEqual(authored.props.find(p => p.id === id))
    expect(result.districts![0].members.find(m => m.entityId === prop.id)?.pinned).toBe(true)
  })

  it('retains an automatic village road when another district uses it', () => {
    const store = fixture()
    expect(store.updateDistrict(options(store.getSnapshot(), 'village'))).toBe(true)
    const village = structuredClone(store.getSnapshot())
    const [auto] = village.paths
    const areaId = 'other-ground'
    village.terrainAreas.push({ ...village.terrainAreas[0], id: areaId, polygonMm: rectangle(0, 34000, 22000, 15000) })
    village.districts!.push({ ...village.districts![0], id: areaId, originKey: areaId, areaId,
      domain: { kind: 'ground', areaId }, members: [] })
    const converted = planDistrict(village, options(village, 'meadow'))
    expect(converted.paths).toEqual([auto])
    expect(converted.districts![0].members).toContainEqual(expect.objectContaining({ entityId: auto.id, pinned: true }))
  })

  it('keeps the player projection identical when a secret room sits inside public water, farmland or a plateau', () => {
    const doc = blank()
    const room = { floorId: doc.floors[0].id, polygonMm: rectangle(15000, 12000, 9500, 7500) }
    const secret = addRoomWithSharedWalls(doc, { ...room, polygonMm: rectangle(100, 100, 37800, 31800), visibility: 'gm' }).doc
    for (const kind of ['water', 'farmland', 'plateau'] as const) {
      const edit = options(doc, kind)
      const player = (d: WorldDocumentV2) => filterWorldForAudience(planDistrict(d, edit), 'player', room.floorId)
      expect(player(secret)).toEqual(player(doc))
    }
    const visible = addRoomWithSharedWalls(doc, { ...room, visibility: 'public' }).doc
    const lake = generated(planDistrict(visible, options(doc, 'water')), 'water').areas[0]
    expect(streetFootprintsOverlap(streetFootprint(lake.polygonMm), streetFootprint(room.polygonMm), 0)).toBe(false)
  })

  it('keeps district surfaces out of private caves and never promotes ordinary props or masked scenery', () => {
    const doc = blank()
    const polygonMm = doc.terrainAreas[0].polygonMm
    doc.excavations = [{ id: 'private-cave', floorId: 'ground', terrainFloorId: 'ground', visibility: 'gm',
      polygonMm, bottomElevationMm: -4000, clearHeightMm: 3000 }]
    const store = fixture(doc)
    expect(store.updateDistrict(options(doc, 'water'))).toBe(true)
    const current = store.getSnapshot()
    const result = generated(current, 'water')
    expect(result.areas[0].spaceId).toBeUndefined()
    expect(result.props.length).toBeGreaterThan(0)
    expect(result.props.every(p => p.publicBackdrop && !p.spaceId)).toBe(true)
    expect(filterWorldForAudience(current, 'player').props).toEqual(current.props)
    const mask = { id: 'mask', floorId: 'ground', polygonMm, preservePublicRooms: false }
    expect(filterWorldForAudience({ ...current, privacyMasks: [mask] }, 'player').props).toEqual([])
    const rock = result.props.find(p => p.category === 'boulder')!
    expect(rock).toBeDefined()
    for (const change of [{ name: 'custom' }, { nameOrigin: 'user' }, { modelAssetId: 'custom' },
      { category: 'crate' }, { extras: { secret: true } }, { visibility: 'gm' }]) {
      expect(() => parseWorldBlueprint({ ...current, props: current.props.map(p => p === rock ? { ...p, ...change } : p) })).toThrow()
    }
  })

  it('excludes private changes from public hydrology and placement, and hides private generated entities', () => {
    const baseline = blank()
    const confidential = structuredClone(baseline)
    confidential.terrainAreas.push({ ...baseline.terrainAreas[0], id: 'secret-bed', elevationMm: -2600, priority: 12,
      visibility: 'gm', polygonMm: rectangle(5000, 4000, 25000, 6000), kind: 'water', material: 'water-stream' })
    confidential.paths.push({ ...road(baseline, [point(0, 14000), point(38000, 14000)], 'secret-road'), visibility: 'gm' })
    for (const kind of ['water', 'farmland', 'plateau'] as const) {
      const original = planDistrict(baseline, options(baseline, kind))
      const enriched = planDistrict(confidential, options(confidential, kind))
      expect(generated(enriched, kind)).toEqual(generated(original, kind))
      expect(enriched.terrainAreas.some(a => a.id === 'secret-bed')).toBe(true)
      const secret = structuredClone(baseline)
      secret.terrainAreas[0].visibility = 'gm'
      const privateResult = planDistrict(secret, options(secret, kind))
      const player = filterWorldForAudience(privateResult, 'player')
      expect(player.terrainAreas).toHaveLength(0)
      expect(player.props).toHaveLength(0)
      expect(player.escarpments ?? []).toHaveLength(0)
    }
  })
})
