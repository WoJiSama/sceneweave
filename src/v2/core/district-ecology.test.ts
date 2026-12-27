import { describe, expect, it } from 'vitest'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint, serializeWorldBlueprint } from './validate.js'
import type { DistrictV2, PointMm } from './world.js'

const p = (x: number, y: number): PointMm => ({ x, y })
const polygonMm = [p(1000, 1000), p(9000, 1000), p(9000, 9000), p(1000, 9000)]

function makeWorld() {
  const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
  const floorId = 'ground'
  const district: DistrictV2 = {
    areaId: 'field-outline', domain: { kind: 'outline', polygonMm }, floorId, kind: 'plateau',
    plateauHeightMm: 1200, density: 50, seed: 1, anchorMm: p(1000, 1000), side: 'both',
    members: [
      { kind: 'terrain', slot: 'eco:plateau:cap:0', entityId: 'cap' },
      { kind: 'escarpment', slot: 'eco:plateau:scarps:0', entityId: 'scarp' },
      { kind: 'path', slot: 'eco:plateau:trail:0', entityId: 'trail' },
    ],
  }
  doc.districts = [district]
  doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'cap', polygonMm: [
    p(5700, 6200), p(7700, 6200), p(7700, 7200), p(5700, 7200),
  ], elevationMm: 1200, priority: 2, furrowAngleDeg: -42.5 })
  doc.escarpments = [{ id: 'scarp', floorId, visibility: 'public', highSide: 'left',
    guideMm: [p(1000, 2000), p(4000, 2000)],
    stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 1200 }] }]
  doc.paths.push({ id: 'trail', floorId, kind: 'road', elevationMm: 0, visibility: 'public',
    centerlineMm: [p(1500, 4000), p(4300, 4000)], widthMm: 800, material: 'path-gravel' })
  return { doc, district }
}

describe('ecological districts in the world document', () => {
  it('round-trips generation settings, member bindings and finite furrow angles', () => {
    const { doc, district } = makeWorld()
    const saved = parseWorldBlueprint(JSON.parse(serializeWorldBlueprint(doc)))
    expect(saved.schemaVersion).toBe(2)
    expect(saved.districts![0]).toMatchObject(district)
    expect(saved.terrainAreas[1].furrowAngleDeg).toBe(-42.5)
    district.kind = 'water'
    delete district.plateauHeightMm
    district.waterForm = 'river'
    expect(parseWorldBlueprint(doc).districts![0].waterForm).toBe('river')
    district.kind = 'village'
    delete district.waterForm
    district.members = [{ kind: 'path', slot: 'eco:village:road:0', entityId: 'trail' }]
    district.roadId = 'trail'
    district.roadAnchorMm = doc.paths[0].centerlineMm[0]
    expect(parseWorldBlueprint(doc).districts![0].members).toEqual(district.members)
  })

  it('rejects malformed slots, mismatched entity types, bad settings, and invalid furrow angles', () => {
    const { doc, district } = makeWorld()
    const original = district.members[0]
    for (const slot of ['eco:plateau:CAP:0', 'eco:arctic:cap:0', 'tree:1:0']) {
      district.members[0] = { ...original, slot }
      expect(() => parseWorldBlueprint(doc)).toThrow()
    }
    district.members[0] = { ...original, kind: 'path' }
    expect(() => parseWorldBlueprint(doc)).toThrow()
    district.members[0] = original
    for (const height of [599, 12001, 600.5]) {
      district.plateauHeightMm = height
      expect(() => parseWorldBlueprint(doc)).toThrow()
    }
    district.plateauHeightMm = 600
    district.waterForm = 'river'
    expect(() => parseWorldBlueprint(doc)).toThrow()
    delete district.waterForm
    doc.terrainAreas[1].furrowAngleDeg = Infinity
    expect(() => parseWorldBlueprint(doc)).toThrow()
  })

  it('pins manual adjustments, moves outline and members together, and reserves deleted slots', () => {
    const { doc, district } = makeWorld()
    const store = new WorldStore(doc)
    expect(store.updateTerrainArea('cap', { furrowAngleDeg: 17 })).toBe(true)
    expect(store.getSnapshot().districts![0].members[0].pinned).toBe(true)
    expect(store.moveTerrainArea(district.areaId, p(1000, 500))).toBe(true)
    const moved = store.getSnapshot()
    expect(moved.districts![0].domain).toMatchObject({ polygonMm: polygonMm.map(({ x, y }) => p(x + 1000, y + 500)) })
    expect(moved.terrainAreas[1].polygonMm[0]).toEqual(p(6700, 6700))
    expect(moved.escarpments![0].guideMm[0]).toEqual(p(2000, 2500))
    expect(moved.paths[0].centerlineMm[0]).toEqual(p(2500, 4500))
    expect(store.deleteEscarpment('scarp')).toBe(true)
    expect(store.getSnapshot().districts![0].members[1]).toEqual({
      kind: 'escarpment', slot: 'eco:plateau:scarps:0', clearedId: 'scarp', clearedAnchorMm: p(2000, 2500),
    })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(moved)
  })

  it('retains each existing surface once across a split and compatible merge', () => {
    const { doc, district } = makeWorld()
    const store = new WorldStore(doc)
    const cut = [p(5000, 0), p(5000, 10000)]
    const plan = store.previewSplitDistrict(district.areaId, cut)
    if (!plan.ok) throw new Error(plan.reason)
    expect(store.splitDistrict(district.areaId, cut)).toBe(true)
    const split = store.getSnapshot()
    expect(split.districts!.flatMap(d => d.members.map(m => m.entityId)).sort()).toEqual(['cap', 'scarp', 'trail'])
    expect(split.districts!.some(d => d.members.length === 1 && d.members[0].entityId === 'cap')).toBe(true)
    expect(store.mergeDistricts(district.areaId, plan.newAreaId)).toBe(true)
    expect(store.getSnapshot().districts?.[0].members).toHaveLength(3)
    expect(store.getSnapshot().escarpments).toEqual(doc.escarpments)
  })
})
