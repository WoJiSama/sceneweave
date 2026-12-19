import { describe, expect, it } from 'vitest'
import {
  ASSET_USAGE_ROLES,
  WorldStore,
  assetUsageRoleSchema,
  createBlankWorld,
  diagnoseRoomBoundaryFailureMm,
  effectiveOpeningBlocksMovement,
  effectiveOpeningBlocksSight,
  filterWorldForAudience,
  packAssetManifestSchema,
  parseWorldBlueprint,
  previewRoomBoundaryMm,
  type EmbeddedAssetV2,
  type OpeningV2,
  type PointMm,
} from './index.js'

const ground = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

const pngAsset = (id: string): EmbeddedAssetV2 => ({
  id,
  mimeType: 'image/png',
  pixelWidth: 1,
  pixelHeight: 1,
  dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII=',
})

const glbAsset = (id: string): EmbeddedAssetV2 => ({
  id,
  mimeType: 'model/gltf-binary',
  dataUrl: 'data:model/gltf-binary;base64,Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g',
})

function makeOpening(patch: Partial<OpeningV2> = {}): OpeningV2 {
  return {
    id: 'op-1',
    wallId: 'wall-1',
    kind: 'door',
    centerOffsetMm: 1500,
    widthMm: 900,
    sillMm: 0,
    heightMm: 2100,
    state: 'closed',
    locked: false,
    secret: false,
    revealed: false,
    ...patch,
  }
}

describe('pack asset role and metadata schema', () => {
  it('exports asset usage roles and validates optional metadata while keeping legacy v1 manifests valid', () => {
    expect(ASSET_USAGE_ROLES).toEqual(['prop', 'token', 'door', 'window', 'architecture', 'surface'])
    expect(assetUsageRoleSchema.parse('door')).toBe('door')

    const legacy = {
      format: 'sceneweave-pack-assets',
      schemaVersion: 1,
      packId: 'fantasy-medieval',
      version: '1.0.0',
      license: 'CC0-1.0',
      attribution: 'Kenney',
      models: [{ id: 'crate', category: 'crate', file: 'models/crate.glb', license: 'CC0-1.0' }],
      textures: { floor: { color: 'textures/floor.webp' } },
    }
    expect(packAssetManifestSchema.parse(legacy)).toEqual(legacy)

    const enriched = {
      ...legacy,
      models: [{
        ...legacy.models[0],
        name: '木箱',
        variantNames: ['原木', '苹果箱'],
        roles: ['prop', 'architecture'],
        tags: ['wood', 'storage'],
        thumbnail: 'thumbnails/crate.webp',
      }],
      textures: {
        floor: { color: 'textures/floor.webp', name: '石板地', tags: ['stone'] },
      },
      architectureMeta: {
        chimney: { name: '烟囱', roles: ['architecture'], tags: ['roof'], variantNames: ['砖砌', '石砌'] },
      },
    }
    expect(packAssetManifestSchema.parse(enriched)).toEqual(enriched)
  })
})

describe('effective opening sight and movement helpers', () => {
  it('handles styles, lock, secret, window shutter, and explicit overrides', () => {
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'door', state: 'closed' }))).toBe(true)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'door', state: 'open' }))).toBe(false)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'door', state: 'open', locked: true }))).toBe(true)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'door', style: 'archway', state: 'closed' }))).toBe(false)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'door', style: 'iron-bars', state: 'closed' }))).toBe(false)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'door', style: 'glass', state: 'closed' }))).toBe(false)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'door', style: 'archway', secret: true, revealed: false }))).toBe(true)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'window', state: 'closed' }))).toBe(false)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'window', style: 'shuttered', state: 'closed' }))).toBe(true)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'window', style: 'shuttered', state: 'open' }))).toBe(false)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'door', state: 'closed', blocksSight: false }))).toBe(false)
    expect(effectiveOpeningBlocksSight(makeOpening({ kind: 'window', state: 'open', blocksSight: true }))).toBe(true)

    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'door', state: 'closed' }))).toBe(true)
    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'door', state: 'open' }))).toBe(false)
    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'door', state: 'open', locked: true }))).toBe(true)
    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'door', style: 'archway', state: 'closed' }))).toBe(false)
    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'door', style: 'iron-bars', state: 'closed' }))).toBe(true)
    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'door', style: 'archway', secret: true, revealed: false }))).toBe(true)
    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'window', state: 'open' }))).toBe(true)
    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'window', state: 'open', blocksMovement: false }))).toBe(false)
    expect(effectiveOpeningBlocksMovement(makeOpening({ kind: 'door', state: 'open', blocksMovement: true }))).toBe(true)
  })
})

describe('world schema validation for asset refs and opening metadata', () => {
  it('accepts valid pack/embedded asset refs and rejects traversal or mismatched asset types', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    const { roomId, buildingId } = store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 5000, 5000) })!
    const wall = store.getSnapshot().walls[0]
    const doorTex = pngAsset('door-tex')
    const doorModel = glbAsset('door-model')
    const roofTex = pngAsset('roof-tex')

    expect(store.updateOpening(wall.id, store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 2000 })!, {
      name: '橡木双开门',
      style: 'double',
      packId: 'fantasy-medieval',
      hingeSide: 'right',
      swingDirection: 'outward',
      blocksSight: false,
      blocksMovement: false,
      gmNote: '门后有绊线',
      assetRef: { source: 'pack', packId: 'fantasy-medieval', leafFile: 'models/door-leaf.glb' },
    })).toBe(true)

    const doorId = store.getSnapshot().walls[0].openings[0].id
    expect(store.updateOpening(wall.id, doorId, {
      assetRef: { source: 'embedded', modelAssetId: doorModel.id, textureAssetId: doorTex.id },
    }, [doorModel, doorTex])).toBe(true)
    expect(store.updateBuildingRoof(buildingId, {
      surfaceAssetRef: { source: 'embedded', assetId: roofTex.id, tileSizeMm: 1000 },
    }, [roofTex])).toBe(true)

    const doc = store.getSnapshot()
    expect(parseWorldBlueprint(doc)).toEqual(doc)

    // Path traversal in pack model file rejected
    const badTraversal = structuredClone(doc)
    badTraversal.walls[0].openings[0].assetRef = { source: 'pack', packId: 'fantasy-medieval', leafFile: '../evil.glb' }
    expect(() => parseWorldBlueprint(badTraversal)).toThrow()

    // Invalid packId rejected
    const badPackId = structuredClone(doc)
    badPackId.rooms[0].surfaceAssetRef = { source: 'pack', packId: 'Bad Pack!', surfaceKey: 'stone' }
    expect(() => parseWorldBlueprint(badPackId)).toThrow()

    // Missing embedded surface asset rejected
    const missingSurface = structuredClone(doc)
    missingSurface.rooms[0].surfaceAssetRef = { source: 'embedded', assetId: 'absent-tex' }
    expect(() => parseWorldBlueprint(missingSurface)).toThrow(/surfaceAssetRef|embedded/i)

    // Wrong mime type (GLB used as surface texture) rejected
    const wrongSurfaceMime = structuredClone(doc)
    wrongSurfaceMime.walls[0].surfaceAssetRef = { source: 'embedded', assetId: doorModel.id }
    expect(() => parseWorldBlueprint(wrongSurfaceMime)).toThrow(/surfaceAssetRef|embedded/i)

    // Wrong mime type (PNG used as opening modelAssetId) rejected
    const wrongOpeningMime = structuredClone(doc)
    wrongOpeningMime.walls[0].openings[0].assetRef = { source: 'embedded', modelAssetId: doorTex.id }
    expect(() => parseWorldBlueprint(wrongOpeningMime)).toThrow(/GLB|embedded/i)

    // Also validate roomId exists cleanly
    expect(roomId).toBeTruthy()
  })
})

describe('WorldStore errors, expanded patches, nullable clearing, and new commands', () => {
  it('records specific Chinese errors and supports undo/redo for atomic asset embedding and null clearing', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    expect(store.getLastError()).toBeNull()

    expect(store.deleteFloor(ground)).toBe(false)
    expect(store.getLastError()).toContain('至少需要保留一个楼层')

    store.clearLastError()
    expect(store.getLastError()).toBeNull()

    expect(store.renameFloor('missing-floor', 'Ghost')).toBe(false)
    expect(store.getLastError()).toContain('找不到指定的楼层')

    expect(store.updateFloorElevation(ground, 1500)).toBe(true)
    expect(store.getSnapshot().floors[0].elevationMm).toBe(1500)

    const { roomId, buildingId } = store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 5000, 5000) })!
    const wall = store.getSnapshot().walls[0]
    const doorId = store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 2000, widthMm: 900 })!

    // Lock the door and try toggling
    expect(store.updateOpening(wall.id, doorId, { locked: true })).toBe(true)
    expect(store.toggleOpeningState(wall.id, doorId)).toBe(false)
    expect(store.getLastError()).toContain('锁定')
    expect(store.updateOpening(wall.id, doorId, { locked: false })).toBe(true)

    // Opening on an already full wall fails with Chinese message
    const shortWall = store.addWall({ floorId: ground, startMm: { x: 8000, y: 0 }, endMm: { x: 9000, y: 0 } })!
    expect(store.addOpening(shortWall, { kind: 'door', centerOffsetMm: 500, widthMm: 900 })).toBeTruthy()
    expect(store.addOpening(shortWall, { kind: 'door', centerOffsetMm: 500, widthMm: 400 })).toBeNull()
    expect(store.getLastError()).toContain('空间不足')

    // Too-short wall resize fails with Chinese message
    expect(store.updateWall(wall.id, { endMm: { x: 100, y: 0 } })).toBe(false)
    expect(store.getLastError()).toContain('200 毫米')

    // Atomic room update with surfaceAssetRef + embedded asset
    const tex = pngAsset('tile-1')
    const beforeRoom = store.getSnapshot()
    expect(store.updateRoom(roomId, {
      floorTextureAssetId: tex.id,
      surfaceAssetRef: { source: 'embedded', assetId: tex.id, tileSizeMm: 800 },
    }, [tex])).toBe(true)
    expect(store.getSnapshot().assets[tex.id]).toEqual(tex)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(beforeRoom)
    expect(store.redo()).toBe(true)

    // Setting nullable fields to null deletes the properties cleanly
    expect(store.updateRoom(roomId, { floorTextureAssetId: null, surfaceAssetRef: null })).toBe(true)
    const clearedRoom = store.getSnapshot().rooms[0]
    expect(Object.hasOwn(clearedRoom, 'floorTextureAssetId')).toBe(false)
    expect(Object.hasOwn(clearedRoom, 'surfaceAssetRef')).toBe(false)

    // Wall elevationMm + surfaceAssetRef + resize + null clear
    expect(store.updateWall(wall.id, {
      elevationMm: 200,
      surfaceAssetRef: { source: 'pack', packId: 'fantasy-medieval', surfaceKey: 'stone' },
      endMm: { x: 6000, y: 0 },
    })).toBe(true)
    const updatedWall = store.getSnapshot().walls.find(w => w.id === wall.id)!
    expect(updatedWall.elevationMm).toBe(200)
    expect(updatedWall.endMm).toEqual({ x: 6000, y: 0 })
    expect(store.updateWall(wall.id, { surfaceAssetRef: null })).toBe(true)
    expect(Object.hasOwn(store.getSnapshot().walls.find(w => w.id === wall.id)!, 'surfaceAssetRef')).toBe(false)

    // Opening kind switch + metadata + null clear
    expect(store.updateOpening(wall.id, doorId, {
      kind: 'window', name: '拱窗', style: 'arched', gmNote: '秘密提示',
    })).toBe(true)
    expect(store.updateOpening(wall.id, doorId, { name: null, style: null, gmNote: null })).toBe(true)
    const clearedOpening = store.getSnapshot().walls.find(w => w.id === wall.id)!.openings[0]
    expect(clearedOpening.kind).toBe('window')
    expect(Object.hasOwn(clearedOpening, 'name')).toBe(false)
    expect(Object.hasOwn(clearedOpening, 'style')).toBe(false)
    expect(Object.hasOwn(clearedOpening, 'gmNote')).toBe(false)

    // Prop packAssetId + modelVariant + tint + glow null clear
    const propId = store.addProp({
      floorId: ground, name: 'Crate', category: 'crate', positionMm: { x: 2000, y: 2000 },
      elevationMm: 0, rotationDeg: 0, sizeMm: { width: 500, depth: 500, height: 500 }, layer: 'object', visibility: 'public',
      packAssetId: 'fantasy-medieval:models/props-crate-apple.glb', modelVariant: 2,
      tint: '#ffaa00', glow: { color: '#fff', radiusMm: 1000, intensity: 1 },
    })!
    expect(store.updateProp(propId, { packAssetId: null, modelVariant: null, tint: null, glow: null })).toBe(true)
    const clearedProp = store.getSnapshot().props[0]
    expect(Object.hasOwn(clearedProp, 'packAssetId')).toBe(false)
    expect(Object.hasOwn(clearedProp, 'modelVariant')).toBe(false)
    expect(Object.hasOwn(clearedProp, 'tint')).toBe(false)
    expect(Object.hasOwn(clearedProp, 'glow')).toBe(false)

    // Roof surfaceAssetRef + null clear
    expect(store.updateBuildingRoof(buildingId, {
      surfaceAssetRef: { source: 'pack', packId: 'fantasy-medieval', surfaceKey: 'slate' },
    })).toBe(true)
    expect(store.updateBuildingRoof(buildingId, { surfaceAssetRef: null })).toBe(true)
    expect(Object.hasOwn(store.getSnapshot().buildings[0].roof, 'surfaceAssetRef')).toBe(false)

    // TerrainArea & Path surfaceAssetRef + reversePathDirection
    const areaId = store.addTerrainArea({
      floorId: ground, kind: 'ground', polygonMm: rect(0, 6000, 4000, 9000),
      elevationMm: 0, priority: 1, material: 'ground-grass', visibility: 'public',
      textureAssetId: tex.id, surfaceAssetRef: { source: 'embedded', assetId: tex.id },
    })!
    expect(store.updateTerrainArea(areaId, { textureAssetId: null, surfaceAssetRef: null })).toBe(true)
    const clearedArea = store.getSnapshot().terrainAreas.find(a => a.id === areaId)!
    expect(Object.hasOwn(clearedArea, 'textureAssetId')).toBe(false)
    expect(Object.hasOwn(clearedArea, 'surfaceAssetRef')).toBe(false)

    const stairId = store.addPath({
      floorId: ground, kind: 'stairs', centerlineMm: [{ x: 0, y: 10000 }, { x: 2000, y: 10000 }],
      widthMm: 1200, elevationMm: 0, material: 'stone-floor', visibility: 'public',
      surfaceAssetRef: { source: 'pack', packId: 'fantasy-medieval', surfaceKey: 'stone' },
    })!
    expect(store.reversePathDirection(stairId)).toBe(true)
    const reversed = store.getSnapshot().paths.find(p => p.id === stairId)!
    expect(reversed.centerlineMm).toEqual([{ x: 2000, y: 10000 }, { x: 0, y: 10000 }])
    expect(reversed.fromElevationMm).toBe(1200)
    expect(reversed.toElevationMm).toBe(0)
    expect(store.updatePath(stairId, { surfaceAssetRef: null })).toBe(true)
    expect(Object.hasOwn(store.getSnapshot().paths.find(p => p.id === stairId)!, 'surfaceAssetRef')).toBe(false)

    // Privacy mask update + upsertAssets
    const maskId = store.addPrivacyMask({ floorId: ground, polygonMm: rect(0, 0, 2000, 2000), preservePublicRooms: true })!
    const layerId = store.addLayer('Masks')!
    expect(store.updatePrivacyMask(maskId, { preservePublicRooms: false, layerId })).toBe(true)
    expect(store.getSnapshot().privacyMasks[0]).toMatchObject({ preservePublicRooms: false, layerId })
    expect(store.updatePrivacyMask(maskId, { layerId: null })).toBe(true)
    expect(Object.hasOwn(store.getSnapshot().privacyMasks[0], 'layerId')).toBe(false)

    const extraTex = pngAsset('extra-tex')
    expect(store.upsertAssets([extraTex])).toBe(true)
    expect(store.getSnapshot().assets[extraTex.id]).toEqual(extraTex)
    expect(store.upsertAssets([{ ...extraTex, pixelWidth: 9 }])).toBe(false)
    expect(store.getLastError()).toContain('内容不一致')
  })
})

describe('diagnoseRoomBoundaryFailureMm', () => {
  it('returns specific Chinese diagnostics for area, self-intersection, double-shared wall, and opening split', () => {
    expect(diagnoseRoomBoundaryFailureMm(rect(0, 0, 50, 50), [])).toEqual({
      boundary: null,
      reason: '面积过小或轮廓坍缩，请画大一些',
    })
    expect(diagnoseRoomBoundaryFailureMm([
      { x: 0, y: 0 }, { x: 2000, y: 2000 }, { x: 2000, y: 0 }, { x: 0, y: 2000 },
    ], [])).toEqual({
      boundary: null,
      reason: '轮廓存在自交或重叠边，请调整顶点',
    })

    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 4000, 6000) })
    store.addRoom({ floorId: ground, polygonMm: rect(4000, 0, 8000, 6000) })
    const sharedWall = store.getSnapshot().walls.find(w => w.roomIds.length === 2)!
    const openingWall = store.getSnapshot().walls.find(w => w.startMm.x === 0 && w.endMm.x === 0)!
    store.addOpening(openingWall.id, { kind: 'door', centerOffsetMm: 3000, widthMm: 900 })
    const walls = store.getSnapshot().walls

    // Overlaps wall already shared by 2 rooms
    expect(diagnoseRoomBoundaryFailureMm(rect(4000, 1000, 7000, 4000), [sharedWall])).toEqual({
      boundary: null,
      reason: '边界与已有两间房的共墙重合，请错开位置',
    })
    // Splits through an opening
    expect(diagnoseRoomBoundaryFailureMm(rect(-3000, 3000, 0, 6000), walls)).toEqual({
      boundary: null,
      reason: '边界穿过现有门窗，请避开门窗位置',
    })
    // Valid room succeeds
    const ok = diagnoseRoomBoundaryFailureMm(rect(9000, 0, 12000, 4000), walls)
    expect(ok.boundary).toEqual(rect(9000, 0, 12000, 4000))
    expect(previewRoomBoundaryMm(rect(9000, 0, 12000, 4000), walls)).toEqual(rect(9000, 0, 12000, 4000))
  })
})

describe('player audience privacy for new asset refs and opening gmNote', () => {
  it('strips gmNote and drops assets referenced only by hidden entities while retaining visible ones', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    const pubRoom = store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 4000, 4000), visibility: 'public' })!
    const secRoom = store.addRoom({ floorId: ground, polygonMm: rect(4000, 0, 8000, 4000), visibility: 'gm' })!
    const pubTex = pngAsset('pub-room-tex')
    const secTex = pngAsset('sec-room-tex')
    const pubWallTex = pngAsset('pub-wall-tex')
    const pubDoorModel = glbAsset('pub-door-model')
    const secDoorModel = glbAsset('sec-door-model')
    const roofTex = pngAsset('pub-roof-tex')
    const pathTex = pngAsset('pub-path-tex')
    const hiddenPathTex = pngAsset('sec-path-tex')

    store.updateRoom(pubRoom.roomId, { surfaceAssetRef: { source: 'embedded', assetId: pubTex.id } }, [pubTex])
    store.updateRoom(secRoom.roomId, { surfaceAssetRef: { source: 'embedded', assetId: secTex.id } }, [secTex])
    store.updateBuildingRoof(pubRoom.buildingId, { surfaceAssetRef: { source: 'embedded', assetId: roofTex.id } }, [roofTex])

    const sharedWall = store.getSnapshot().walls.find(w => w.roomIds.length === 2)!
    store.updateWall(sharedWall.id, { surfaceAssetRef: { source: 'embedded', assetId: pubWallTex.id } }, [pubWallTex])
    store.addOpening(sharedWall.id, {
      kind: 'door',
      centerOffsetMm: 1000,
      gmNote: '公开门的隐藏备注',
      assetRef: { source: 'embedded', modelAssetId: pubDoorModel.id },
    }, [pubDoorModel])
    store.addOpening(sharedWall.id, {
      kind: 'door',
      centerOffsetMm: 3000,
      secret: true,
      gmNote: '暗门秘密',
      assetRef: { source: 'embedded', modelAssetId: secDoorModel.id },
    }, [secDoorModel])

    store.upsertAssets([pathTex, hiddenPathTex])
    expect(store.addPath({
      floorId: ground, kind: 'road', centerlineMm: [{ x: 0, y: 5000 }, { x: 4000, y: 5000 }],
      widthMm: 1000, elevationMm: 0, material: 'path-cobble', visibility: 'public',
      surfaceAssetRef: { source: 'embedded', assetId: pathTex.id },
    })).toBeTruthy()
    expect(store.addPath({
      floorId: ground, kind: 'road', centerlineMm: [{ x: 0, y: 7000 }, { x: 4000, y: 7000 }],
      widthMm: 1000, elevationMm: 0, material: 'path-cobble', visibility: 'gm',
      surfaceAssetRef: { source: 'embedded', assetId: hiddenPathTex.id },
    })).toBeTruthy()

    const doc = store.getSnapshot()
    const gm = filterWorldForAudience(doc, 'gm')
    const player = filterWorldForAudience(doc, 'player')

    expect(gm.walls.find(w => w.id === sharedWall.id)!.openings.some(o => o.gmNote === '公开门的隐藏备注')).toBe(true)
    const playerOpenings = player.walls.find(w => w.id === sharedWall.id)!.openings
    expect(playerOpenings).toHaveLength(1)
    expect(playerOpenings[0].gmNote).toBeUndefined()
    expect(Object.hasOwn(playerOpenings[0], 'gmNote')).toBe(false)

    const playerAssetIds = Object.keys(player.assets).sort()
    expect(playerAssetIds).toEqual([pathTex.id, pubDoorModel.id, roofTex.id, pubTex.id, pubWallTex.id].sort())
    expect(player.assets[secTex.id]).toBeUndefined()
    expect(player.assets[secDoorModel.id]).toBeUndefined()
    expect(player.assets[hiddenPathTex.id]).toBeUndefined()
  })
})
