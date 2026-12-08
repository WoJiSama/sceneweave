import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate'
import polygonClipping from 'polygon-clipping'
import type { MultiPolygon, Ring } from 'polygon-clipping'
import { describe, expect, it } from 'vitest'
import { filterWorldForAudience, pointInPolygonMm } from '../core/audience.js'
import type { PointMm } from '../core/world.js'
import { convertV1ArchiveBytesToWorldV2, convertV1SceneJsonToWorldV2 } from './v1-bridge.js'

type Sample = 'fantasy' | 'wilderness' | 'ruins'
const load = (name: Sample) => readFileSync(new URL(`../../../public/assets/home-scenes/projects/${name}.sceneweave`, import.meta.url))
const ring = (points: PointMm[]): Ring => points.map(({ x, y }) => [x, y])

describe('v1 shipped archive conversion', () => {
  it('converts the tavern, its chimney, windows, table contacts and binary textures', () => {
    const bytes = load('fantasy')
    const doc = convertV1ArchiveBytesToWorldV2(bytes)
    expect(doc.schemaVersion).toBe(2)
    expect(doc.packId).toBe('fantasy-medieval')
    expect(doc.environment.timeOfDay).toBe('dusk')
    expect(doc.rooms).toHaveLength(5)
    expect(new Set(doc.rooms.map(room => room.floorMaterial))).toEqual(new Set(['wood-floor', 'stone-floor']))
    expect(doc.buildings).toHaveLength(1)
    const [building] = doc.buildings
    const stove = doc.props.find(prop => prop.category === 'stove-masonry')!
    expect(building).toMatchObject({ wallStyle: 'tavern-masonry', roof: {
      style: 'gable', material: 'terracotta', hasChimney: true, chimneyPositionMm: stove.positionMm,
    } })
    expect(building.roomIds).toEqual(doc.rooms.map(room => room.id))
    expect(doc.walls.some(wall => wall.roomIds.length === 2)).toBe(true)
    expect(doc.walls.flatMap(wall => wall.openings).find(opening => opening.id === 'ember-exterior-window-0'))
      .toMatchObject({ kind: 'window', centerOffsetMm: 4073, heightMm: 970, sillMm: 900 })
    expect(doc.props.filter(prop => prop.glow)).toHaveLength(7)
    expect(doc.props.filter(prop => prop.id.includes('table-') && prop.glow).map(prop => prop.elevationMm)).toEqual([780, 780])
    expect(doc.props.find(prop => prop.id === 'ember-table-0-meal')).toMatchObject({ category: 'tableware', elevationMm: 780 })
    expect(doc.props.every(prop => prop.category !== 'generic')).toBe(true)
    expect(doc.lights).toMatchObject([{ id: 'ember-rain-window', color: '#9FB9D9', radiusMm: 3390 }])

    const zip = unzipSync(bytes)
    const source = JSON.parse(strFromU8(zip['scene.json'])) as { assets: Record<string, { sha256: string }> }
    const assetIds = Object.keys(doc.assets)
    expect(assetIds).toHaveLength(28)
    expect(assetIds.every(id => doc.assets[id].dataUrl?.startsWith('data:image/png;base64,'))).toBe(true)
    const largeAsset = assetIds.find(id => zip[`assets/${source.assets[id].sha256}.png`].length > 24_576)!
    const dataUrl = doc.assets[largeAsset].dataUrl!
    const decoded = Buffer.from(dataUrl.split(',')[1], 'base64')
    expect(decoded.equals(zip[`assets/${source.assets[largeAsset].sha256}.png`])).toBe(true)
  })

  it('keeps the cabin, stream, elevated timber crossing, rails, trees and camp dressing', () => {
    const doc = convertV1ArchiveBytesToWorldV2(load('wilderness'))
    expect(doc.environment.timeOfDay).toBe('noon')
    expect(doc.buildings).toMatchObject([{ wallStyle: 'timber-cabin', roof: { style: 'gable', material: 'wood-shingle', pitchDeg: 34 } }])
    expect(doc.rooms).toHaveLength(2)
    expect(doc.rooms.every(room => room.floorMaterial === 'wood-floor')).toBe(true)
    expect(doc.terrainAreas).toHaveLength(2)
    expect(doc.terrainAreas.find(area => area.kind === 'water')).toMatchObject({ elevationMm: -470, material: 'water-stream' })
    expect(doc.terrainAreas.find(area => area.kind === 'ground')).toMatchObject({ elevationMm: 0, material: 'ground-grass' })
    expect(doc.paths.filter(path => path.kind === 'bridge')).toMatchObject([
      { id: 'creekwarden-footbridge', material: 'bridge-timber', elevationMm: 0 },
    ])
    expect(doc.paths.find(path => path.id === 'creekwarden-east-bridge-trail')).toMatchObject({ kind: 'road', material: 'path-gravel' })
    const railings = doc.props.filter(prop => prop.category === 'bridge-rail')
    expect(railings).toHaveLength(8)
    expect(railings.every(prop => prop.sizeMm.height === 1050)).toBe(true)
    expect(doc.props.some(prop => prop.category === 'pine-tree' && prop.sizeMm.width === 2694 && prop.sizeMm.depth === 2694)).toBe(true)
    expect(doc.props.some(prop => prop.category === 'broadleaf-tree' && prop.sizeMm.width > 3000)).toBe(true)
    expect(doc.props.some(prop => prop.category === 'willow-tree')).toBe(true)
    expect(doc.props.find(prop => prop.category === 'campfire')?.glow).toBeUndefined()
    expect(doc.props.some(prop => prop.category === 'campfire')).toBe(true)
    expect(doc.props.some(prop => prop.category === 'tent')).toBe(true)
    const decorations = doc.props.filter(prop => prop.isDecoration)
    expect(decorations).toHaveLength(88)
    expect(decorations.every(prop => prop.scale && prop.textureAssetId && doc.assets[prop.textureAssetId]?.dataUrl)).toBe(true)
    expect(doc.props.every(prop => prop.category !== 'generic')).toBe(true)
  })

  it('removes the ruins vault and its spatially hidden props and subtracts all public room interiors', () => {
    const doc = convertV1ArchiveBytesToWorldV2(load('ruins'))
    const gm = filterWorldForAudience(doc, 'gm')
    const player = filterWorldForAudience(doc, 'player')
    expect(doc.environment.timeOfDay).toBe('night')
    expect(doc.buildings).toMatchObject([{ wallStyle: 'ruins-stone', roof: { style: 'flat', material: 'stone', hasChimney: false } }])
    expect(doc.props.every(prop => prop.category !== 'generic')).toBe(true)
    expect(gm.lights).toHaveLength(6)
    const vault = gm.rooms.find(room => room.visibility === 'gm')!
    expect(vault.floorMaterial).toBe('basalt-floor')
    const secretWall = gm.walls.find(wall => wall.openings.some(opening => opening.secret))!
    const secretDoor = secretWall.openings.find(opening => opening.secret)!
    expect(secretDoor.revealed).toBe(false)
    expect(player.rooms).toHaveLength(gm.rooms.length - 1)
    expect(player.rooms.every(room => room.visibility === 'public')).toBe(true)
    expect(player.buildings.some(building => building.roomIds.includes(vault.id))).toBe(false)
    expect(player.walls.find(wall => wall.id === secretWall.id)?.openings).toHaveLength(secretWall.openings.length - 1)
    expect(player.walls.flatMap(wall => wall.openings).some(opening => opening.secret)).toBe(false)
    expect(player.walls.every(wall => !wall.roomIds.includes(vault.id))).toBe(true)
    const vaultProps = gm.props.filter(prop => pointInPolygonMm(prop.positionMm, vault.polygonMm))
    expect(vaultProps).toHaveLength(3)
    expect(vaultProps.every(prop => prop.visibility === 'public')).toBe(true)
    expect(player.props.every(prop => prop.visibility === 'public' && !pointInPolygonMm(prop.positionMm, vault.polygonMm))).toBe(true)
    expect(player.lights.every(light => !pointInPolygonMm(light.positionMm, vault.polygonMm))).toBe(true)
    expect(player.notes).toEqual([])
    expect(gm.notes[0].positionMm).toEqual({
      x: Math.round(secretWall.startMm.x + (secretWall.endMm.x - secretWall.startMm.x) * secretDoor.centerOffsetMm
        / Math.hypot(secretWall.endMm.x - secretWall.startMm.x, secretWall.endMm.y - secretWall.startMm.y)),
      y: Math.round(secretWall.startMm.y + (secretWall.endMm.y - secretWall.startMm.y) * secretDoor.centerOffsetMm
        / Math.hypot(secretWall.endMm.x - secretWall.startMm.x, secretWall.endMm.y - secretWall.startMm.y)),
    })
    expect(player.privacyMasks.length).toBeGreaterThan(0)
    const coverage: MultiPolygon = player.privacyMasks.map(mask => [ring(mask.outerMm), ...mask.holesMm.map(ring)])
    expect(polygonClipping.difference([ring(vault.polygonMm)], coverage)).toEqual([])
    for (const room of player.rooms) expect(polygonClipping.intersection([ring(room.polygonMm)], coverage)).toEqual([])
  })

  it('supports metadata-only imports with a caller-selected pack', () => {
    const doc = convertV1ArchiveBytesToWorldV2(load('fantasy'), { packId: 'custom', includeAssetDataUrls: false })
    expect(doc.packId).toBe('custom')
    expect(Object.values(doc.assets)).toHaveLength(28)
    expect(Object.values(doc.assets).every(asset => asset.dataUrl === undefined && asset.pixelWidth && asset.pixelHeight)).toBe(true)
  })
})

describe('v1 scene JSON conversion', () => {
  it('groups rooms touching at a vertex and uses the exact reverse reference for a diagonal opening', () => {
    const ground = { id: 'ground', name: 'Level', boundsMm: { x: -4000, y: -4000, width: 11000, height: 11000 } }
    const scene = {
      sceneId: 'custom-house', title: 'House', floors: [ground, { ...ground, id: 'upper', elevationMm: 2500 }],
      vertices: {
        a: { xMm: 0, yMm: 0 }, b: { xMm: 4000, yMm: 3001 }, c: { xMm: 0, yMm: 5000 },
        d: { xMm: -3800, yMm: -1500 }, e: { xMm: -3000, yMm: 0 },
        f: { xMm: 5000, yMm: 0 }, g: { xMm: 6000, yMm: 0 }, h: { xMm: 6000, yMm: 2000 },
      },
      rooms: {
        one: { boundaryVertexIds: ['a', 'b', 'c'], floorId: 'ground', materialId: 'soil' },
        two: { boundaryVertexIds: ['a', 'd', 'e'], floorId: 'ground', materialId: 'oak' },
        three: { boundaryVertexIds: ['f', 'g', 'h'], floorId: 'upper', materialId: 'basalt' },
      },
      walls: { wall: { startVertexId: 'a', endVertexId: 'b', floorId: 'ground' } },
      openings: { door: { wallId: 'wall', offsetReferenceVertexId: 'b', offsetMm: 750, widthMm: 901 } },
      notes: { sign: { floorId: 'ground', text: 'Use this door', anchor: { type: 'entity', entityId: 'door', entityKind: 'opening' } } },
      assets: { wood: { mimeType: 'image/webp', pixelWidth: 10, pixelHeight: 10 } },
    }
    const resource = { mimeType: 'image/webp', dataUrl: 'data:image/webp;base64,AA==' }
    const doc = convertV1SceneJsonToWorldV2({ doc: scene }, new Map([['wood', resource]]))
    expect(doc.floors).toMatchObject([{ id: 'ground', index: 0 }, { id: 'upper', index: 1, elevationMm: 2500 }])
    expect(doc.buildings.map(building => building.roomIds)).toEqual([['one', 'two'], ['three']])
    expect(doc.rooms.map(room => room.floorMaterial)).toEqual(['dirt-floor', 'wood-floor', 'basalt-floor'])
    expect(doc.walls[0]).toMatchObject({ heightMm: 2500, thicknessMm: 260, roomIds: ['one'] })
    const length = Math.hypot(4000, 3001)
    const offset = length - 750 - 901 / 2
    expect(doc.walls[0].openings[0]).toMatchObject({ centerOffsetMm: offset, widthMm: 901, heightMm: 2000, sillMm: 0 })
    expect(doc.notes[0].positionMm).toEqual({ x: Math.round(4000 * offset / length), y: Math.round(3001 * offset / length) })
    expect(doc.assets.wood).toMatchObject(resource)
  })

  it('takes the higher bank elevation when a bridge meets both shorelines', () => {
    const outline = (left: number, right: number) => [
      { x: left, y: 0 }, { x: right, y: 0 }, { x: right, y: 2000 }, { x: left, y: 2000 },
    ]
    const doc = convertV1SceneJsonToWorldV2({
      sceneId: 'raised-crossing', floors: [{ id: 'floor' }],
      terrainAreas: {
        west: { boundaryMm: outline(-2000, 0), groundElevationMm: 0 },
        river: { boundaryMm: outline(0, 2000), groundElevationMm: -470, waterSurface: {} },
        east: { boundaryMm: outline(2000, 4000), groundElevationMm: 80 },
      },
      paths: { bridge: { centerlineMm: [{ x: 0, y: 1000 }, { x: 2000, y: 1000 }],
        widthMm: 900, elevationMm: -470, supportRefs: [{ id: 'river', kind: 'terrainArea' }] } },
    })
    expect(doc.paths).toMatchObject([{ kind: 'bridge', material: 'bridge-timber', elevationMm: 80 }])
  })

  it('rejects missing scene entries and unsafe keys before mapping them', () => {
    expect(() => convertV1ArchiveBytesToWorldV2(zipSync({ 'unrelated.json': strToU8('{}') }))).toThrow(/missing scene.json/)
    const polluted: unknown = JSON.parse('{"sceneId":"x","props":{"__proto__":{"name":"invented"}}}')
    expect(() => convertV1SceneJsonToWorldV2(polluted)).toThrow(/Unsafe JSON key/)
  })
})
