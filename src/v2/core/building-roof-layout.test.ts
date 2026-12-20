import { describe, expect, it } from 'vitest'
import {
  buildingRoofPieceFootprint, createBlankWorld, filterWorldForAudience, layoutBuildingDetails, moveBuildingDetail,
  pointInPolygonMm, WorldStore, type PointMm, type RoofStyle, type WorldDocumentV2,
} from './index.js'

function rectangle(x: number, y: number, width: number, height: number): PointMm[] {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
}

function fixture(style: RoofStyle = 'gable') {
  const world = createBlankWorld({ theme: 'indoor', widthMm: 28_000, heightMm: 26_000 })
  const store = new WorldStore(world)
  const floorId = world.floors[0].id
  const main = store.addRoom({ floorId, polygonMm: rectangle(2000, 5000, 10_000, 4600) })!
  store.updateBuildingRoof(main.buildingId, { style, ridgeAxis: 'x', pitchDeg: 44, hasChimney: true })
  store.updateBuildingProfile(main.buildingId, { attachments: { chimney: true, dormers: 'dense' } })
  const read = (doc = store.getSnapshot(), audience: 'gm' | 'player' = 'gm') => {
    const view = filterWorldForAudience(doc, audience)
    const room = view.rooms.find(room => room.id === main.roomId)!
    const building = view.buildings.find(building => building.id === main.buildingId)!
    return { view, room, layout: layoutBuildingDetails(view, room, building) }
  }
  return { store, floorId, main, read }
}

describe('automatic roof attachment layout', () => {
  it.each<RoofStyle>(['gable', 'gambrel', 'saltbox'])('keeps %s dormers off gable ends, clear of the ridge and apart', style => {
    const { read } = fixture(style)
    const { room, layout } = read()
    const { attachments, faces } = layout
    const dormers = attachments.filter(part => part.kind === 'dormer')
    expect(dormers.length).toBeGreaterThan(4)
    expect(new Set(dormers.map(part => part.edgeIndex))).toEqual(new Set([0, 2]))
    const ridge = style === 'saltbox' ? 7300 + .24 * 2300 : 7300
    for (const part of attachments) {
      if (part.kind !== 'dormer' && part.kind !== 'chimney') continue
      const corners = buildingRoofPieceFootprint(part.kind, part.positionMm, faces[part.edgeIndex].normal)
      expect(corners.every(point => pointInPolygonMm(point, room.polygonMm))).toBe(true)
      expect(new Set(corners.map(point => Math.sign(point.y - ridge))).size).toBe(1)
      expect(attachments.filter(other => part !== other).every(other =>
        Math.hypot(part.positionMm.x - other.positionMm.x, part.positionMm.y - other.positionMm.y) >= 1000)).toBe(true)
    }
  })

  it('preserves slot identities and orientation after room rotation and mirror', () => {
    const { store, main, read } = fixture('saltbox')
    const original = read().layout.attachments
    const pivot = { x: 7000, y: 7300 }
    expect(store.rotateRooms([main.roomId], 30, pivot)).toBe(true)
    const rotated = read().layout.attachments
    expect(rotated.map(piece => piece.id)).toEqual(original.map(piece => piece.id))
    const angle = Math.PI / 6
    const turn = (point: PointMm) => ({
      x: pivot.x + (point.x - pivot.x) * Math.cos(angle) - (point.y - pivot.y) * Math.sin(angle),
      y: pivot.y + (point.x - pivot.x) * Math.sin(angle) + (point.y - pivot.y) * Math.cos(angle),
    })
    for (const [index, part] of rotated.entries()) {
      const expected = turn(original[index].positionMm)
      expect(Math.hypot(part.positionMm.x - expected.x, part.positionMm.y - expected.y)).toBeLessThan(3)
    }
    expect(store.flipRooms([main.roomId], 'x')).toBe(true)
    const mirrored = read().layout.attachments
    expect(mirrored.map(piece => piece.id)).toEqual(rotated.map(piece => piece.id))
    for (const [index, part] of mirrored.entries()) {
      expect(Math.abs(part.positionMm.x - (2 * pivot.x - rotated[index].positionMm.x))).toBeLessThan(3)
      expect(Math.abs(part.positionMm.y - rotated[index].positionMm.y)).toBeLessThan(3)
    }
  })

  it('moves the chimney off a crossing roof and ignores a crossing room removed from the player view', () => {
    const { store, floorId, read } = fixture()
    const original = read().layout.attachments.find(part => part.kind === 'chimney')!
    const wing = store.addRoom({ floorId, polygonMm: rectangle(6700, 2300, 4700, 4500), visibility: 'gm' })!
    store.updateBuildingRoof(wing.buildingId, { style: 'hip', pitchDeg: 45, overhangMm: 280 })
    const { view, layout } = read()
    const attached = layout.attachments.find(part => part.kind === 'chimney')!
    expect(attached.id).toBe(original.id)
    expect(attached.positionMm).not.toEqual(original.positionMm)
    const wingRing = view.rooms.find(room => room.id === wing.roomId)!.polygonMm
    for (const piece of layout.attachments) {
      expect(piece.kind === 'chimney' || piece.kind === 'dormer').toBe(true)
      if (piece.kind !== 'chimney' && piece.kind !== 'dormer') continue
      expect(buildingRoofPieceFootprint(piece.kind, piece.positionMm, layout.faces[piece.edgeIndex].normal)
        .some(point => pointInPolygonMm(point, wingRing))).toBe(false)
    }
    const { layout: publicLayout } = read(store.getSnapshot(), 'player')
    expect(publicLayout.attachments.find(part => part.kind === 'chimney')?.positionMm).toEqual(original.positionMm)
  })

  it('retains pinned placements, checks their footprint on drag and honours per-unit chimney settings', () => {
    const { store, read, main } = fixture()
    const point = { x: 8500, y: 6720 }
    store.updateBuildingProfile(main.buildingId, {
      attachmentOverrides: [{ id: 'auto:chimney', kind: 'chimney', pinned: true, positionMm: point }],
    })
    const { room, layout } = read()
    const pinned = layout.attachments.find(part => part.kind === 'chimney')!
    expect(pinned.positionMm).toEqual(point)
    expect(moveBuildingDetail(room, layout, pinned, { x: 2003, y: 6100 })).toBeNull()
    expect(moveBuildingDetail(room, layout, pinned, { x: 8400, y: 6900 })?.positionMm).toEqual({ x: 8400, y: 6900 })

    const doc = store.getSnapshot()
    const profileOff: WorldDocumentV2 = { ...doc, buildings: doc.buildings.map(building =>
      ({ ...building, profile: { ...building.profile, attachments: { ...building.profile?.attachments, chimney: false } } })) }
    expect(read(profileOff).layout.attachments.some(part => part.kind === 'chimney')).toBe(false)
    const unitOn = { ...profileOff, rooms: doc.rooms.map(room => ({ ...room, frontage: {
      wallStyle: doc.buildings[0].wallStyle, roofTone: 'clay' as const, storeys: 1 as const,
      roof: { ...doc.buildings[0].roof, hasChimney: true },
    } })) }
    expect(read(unitOn).layout.attachments.find(part => part.kind === 'chimney')?.positionMm).toEqual(point)
  })
})
