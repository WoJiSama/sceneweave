import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterWorldForAudience, getMapTokenAssetIds, getTacticalGrid, getTokenFootprintMm, parseWorldBlueprint, WorldStore,
  type EmbeddedAssetV2, type MapTokenPlacementV2, type MapTokenPoseV2,
} from './index.js'

const floorId = 'ground'
const first = { x: 2500, y: 4000 }
const second = { x: 7000, y: 2000 }
const model = (id: string): EmbeddedAssetV2 => ({ id, mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,AQID' })
const image = (id: string): EmbeddedAssetV2 => ({ id, mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' })
const pose = (id: string, sizeMm: MapTokenPoseV2['sizeMm']): MapTokenPoseV2 => ({ id, name: id, sizeMm,
  modelAssetId: `model-${id}`, textureAssetId: `texture-${id}` })
const crawl = pose('crawl', { width: 1710, depth: 2100, height: 820 })
const alert = pose('hidden-alert', { width: 1770, depth: 1830, height: 1320 })
const assets = [model(crawl.modelAssetId), image(crawl.textureAssetId), model(alert.modelAssetId), image(alert.textureAssetId)]
const placement: MapTokenPlacementV2 = {
  name: '岩甲兽', appearance: { poseId: crawl.id, poses: [crawl, alert], baseFootprintMm: 1690 }, assets,
  footprint: { mode: 'cells', columns: 1, rows: 2 },
}

describe('map token instances', () => {
  it('shares baked assets while editing moves, rotations, poses and occupancy independently', () => {
    let store = new WorldStore(createBlankWorld())
    const a = store.placeMapToken({ ...placement, floorId, positionMm: first })!
    const b = store.placeMapToken({ ...placement, floorId, positionMm: second, rotationDeg: 90, elevationMm: 1250 })!
    expect(a).not.toBe(b)
    expect(Object.keys(store.getSnapshot().assets)).toHaveLength(4)
    expect(store.setMapTokenPose(b, alert.id)).toBe(true)
    expect(store.setMapTokenFootprint(b, { mode: 'physical', widthMm: 1690, depthMm: 2010 })).toBe(true)
    expect(store.batchMoveEntities(floorId, [{ kind: 'prop', id: a }], { x: 125, y: -250 })).toBe(true)
    const before = store.getSnapshot()
    expect(before.props[0]).toMatchObject({ positionMm: { x: 2625, y: 3750 }, sizeMm: crawl.sizeMm, modelAssetId: crawl.modelAssetId, rotationDeg: 0 })
    expect(before.props[1]).toMatchObject({ positionMm: second, sizeMm: alert.sizeMm, modelAssetId: alert.modelAssetId, rotationDeg: 90, elevationMm: 1250 })
    expect(placement.appearance.poseId).toBe(crawl.id)
    expect(getMapTokenAssetIds(before.props[0].token!)).toEqual(assets.map(asset => asset.id))
    const oldGrid = getTacticalGrid(before)
    expect(getTokenFootprintMm(before.props[0].token!, oldGrid)).toEqual({ width: 1000, depth: 2000 })
    expect(store.setGrid({ ...oldGrid, sizeMm: 1524, originMm: { x: -400, y: 950 }, unit: 'ft' })).toBe(true)
    const after = store.getSnapshot()
    expect(after.props).toBe(before.props)
    expect(after.assets).toBe(before.assets)
    expect(getTokenFootprintMm(after.props[0].token!, getTacticalGrid(after))).toEqual({ width: 1524, depth: 3048 })
    expect(getTokenFootprintMm(after.props[1].token!, getTacticalGrid(after))).toEqual({ width: 1690, depth: 2010 })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)

    store = new WorldStore(parseWorldBlueprint(JSON.stringify(after)))
    expect(store.getSnapshot()).toEqual(after)
    expect(store.setMapTokenPose(b, crawl.id)).toBe(true)
    expect(store.getSnapshot().props[1]).toMatchObject({ modelAssetId: crawl.modelAssetId, positionMm: second, rotationDeg: 90 })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().props[1].modelAssetId).toBe(alert.modelAssetId)
  })

  it('publishes only the selected art and a sanitized footprint, excluding hidden instances and alternate poses', () => {
    const store = new WorldStore(createBlankWorld())
    const publicId = store.placeMapToken({ ...placement, floorId, positionMm: first })!
    const hiddenId = store.placeMapToken({ ...placement, floorId, positionMm: second, visibility: 'gm' })!
    expect(store.setMapTokenPose(hiddenId, alert.id)).toBe(true)
    const doc = store.getSnapshot()
    const gm = filterWorldForAudience(doc, 'gm')
    expect(gm.props.map(prop => prop.id)).toEqual([publicId, hiddenId])
    expect(gm.props[0].token?.appearance?.poses).toEqual([crawl, alert])
    const { token } = doc.props[0]
    const source = { ...doc, props: [{ ...doc.props[0], token: { ...token!, footprint: {
      ...placement.footprint, privateMemo: 'library-only',
    } } }, doc.props[1]] }
    const player = filterWorldForAudience(source, 'player')
    expect(player.props.map(prop => prop.id)).toEqual([publicId])
    expect(player.props[0].token).toEqual({ footprint: placement.footprint, authoredScaleAndAnchor: true })
    expect(Object.keys(player.assets)).toEqual([crawl.modelAssetId, crawl.textureAssetId])
    expect(JSON.stringify(player)).not.toMatch(/hidden-alert|library-only/)
    const reopened = parseWorldBlueprint(JSON.stringify({ ...doc, props: player.props, assets: player.assets }))
    expect(filterWorldForAudience(reopened, 'player').props[0].token).toEqual(player.props[0].token)
  })

  it('rejects malformed and inconsistent pose or asset references atomically', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    expect(store.placeMapToken({ ...placement, floorId, positionMm: first, assets: assets.slice(0, 2) })).toBeNull()
    expect(store.placeMapToken({ ...placement, floorId, positionMm: first, appearance: { ...placement.appearance, poseId: 'absent' } })).toBeNull()
    expect(store.getSnapshot()).toBe(before)
    const id = store.placeMapToken({ ...placement, floorId, positionMm: first })!
    const placed = store.getSnapshot()
    expect(store.setMapTokenPose(id, 'absent')).toBe(false)
    expect(store.setMapTokenFootprint(id, { mode: 'cells', columns: 0, rows: 1 })).toBe(false)
    expect(store.updateProp(id, { textureAssetId: alert.textureAssetId })).toBe(false)
    expect(store.placeMapToken({ ...placement, floorId, positionMm: second,
      assets: [assets[0], { ...assets[1], dataUrl: 'data:image/png;base64,ABCD' }, ...assets.slice(2)],
    })).toBeNull()
    expect(store.getSnapshot()).toBe(placed)
    const { [alert.textureAssetId]: _, ...incomplete } = placed.assets
    expect(() => parseWorldBlueprint({ ...placed, assets: incomplete })).toThrow()
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })
})
