import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, distancePointToSegmentMm, filterWorldForAudience, parseWorldBlueprint, pointInPolygonMm,
  type PointMm, type PropV2, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { createTerrainProvider } from '@sceneweave/terrain'
import { MAX_WOODLAND_TREES, planWoodland, type WoodlandOptions } from './woodland-planner.js'

const point = (x: number, y: number): PointMm => ({ x, y })
const rectangle = (left: number, top: number, right: number, bottom: number): PointMm[] =>
  [point(left, top), point(right, top), point(right, bottom), point(left, bottom)]
const options: WoodlandOptions = { seed: 73, count: 80, species: 'mixed' }
const crownRadius = ({ sizeMm, scale }: Pick<PropV2, 'sizeMm' | 'scale'>) => Math.hypot(sizeMm.width, sizeMm.depth) * (scale ?? 1) / 2

function ringDistance(point: PointMm, ring: PointMm[]) {
  return Math.min(...ring.map((vertex, i) => distancePointToSegmentMm(point, vertex, ring[(i + 1) % ring.length]).distMm))
}

function withTrees(doc: WorldDocumentV2, trees: ReturnType<typeof planWoodland>) {
  return parseWorldBlueprint({ ...doc, props: [...doc.props, ...trees.map((tree, i) => ({ ...tree, id: `planted-${i}` }))] })
}

describe('woodland planner', () => {
  it('reproduces a seed with local size and rotation variation and fixed model sizes', () => {
    const doc = createBlankWorld({ widthMm: 80_000, heightMm: 65_000 })
    const before = structuredClone(doc)
    const trees = planWoodland(doc, 'base-ground', options)
    expect(trees).toHaveLength(options.count)
    expect(trees).toEqual(planWoodland(doc, 'base-ground', options))
    expect(trees).not.toEqual(planWoodland(doc, 'base-ground', { ...options, seed: options.seed + 1 }))
    expect(new Set(trees.map(tree => tree.rotationDeg)).size).toBeGreaterThan(30)
    expect(new Set(trees.map(tree => tree.scale)).size).toBeGreaterThan(20)
    expect(trees.every(tree => Number.isSafeInteger(tree.modelSeed))).toBe(true)
    expect(new Set(trees.map(tree => tree.modelSeed)).size).toBe(3)
    expect(new Set(trees.map(tree => tree.category))).toEqual(new Set(['pine-tree', 'broadleaf-tree']))
    for (const species of ['pine-tree', 'broadleaf-tree'] as const) {
      const sizes = trees.filter(tree => tree.category === species).map(tree => JSON.stringify(tree.sizeMm))
      expect(new Set(sizes).size).toBe(1)
      const singleSpecies = planWoodland(doc, 'base-ground', { ...options, count: 10, species })
      expect(singleSpecies).toHaveLength(10)
      expect(singleSpecies.every(tree => tree.category === species)).toBe(true)
    }
    expect(doc).toEqual(before)
  })

  it('keeps crowns inside concave ground and clear of water, paths, rooms, masks, walls and other props', () => {
    const doc = createBlankWorld({ widthMm: 64_000, heightMm: 48_000 })
    const ground = doc.terrainAreas[0]
    ground.polygonMm = [point(-4000, 1000), point(60_000, 1000), point(60_000, 27_000), point(40_000, 27_000),
      point(40_000, 47_000), point(-4000, 47_000)]
    const { floorId } = ground
    const water: TerrainAreaV2 = { ...ground, id: 'water', kind: 'water', material: 'water-stream', elevationMm: -400,
      polygonMm: rectangle(39_000, 6000, 50_000, 16_500) }
    doc.terrainAreas.push(water)
    const cabin = { id: 'cabin', polygonMm: rectangle(7000, 10_000, 17_000, 18_000) }
    doc.rooms.push({ ...cabin, floorId, name: 'Cabin', purpose: 'shelter', elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public' })
    const mask = { id: 'secret', polygonMm: rectangle(3000, 31_000, 11_000, 42_000) }
    doc.privacyMasks.push({ ...mask, floorId, preservePublicRooms: true })
    const wall = { startMm: point(24_000, 41_000), endMm: point(36_300, 36_000), thicknessMm: 500 }
    doc.walls.push({ ...wall, id: 'fence', floorId, heightMm: 2500, elevationMm: 0, style: 'timber-cabin',
      roomIds: [], blocksSight: true, blocksMovement: true, openings: [] })
    const path = { centerlineMm: [point(0, 22_000), point(18_000, 24_000), point(38_000, 22_500), point(60_000, 22_000)], widthMm: 2400 }
    doc.paths.push({ ...path, id: 'trail', floorId, kind: 'road', material: 'path-gravel', elevationMm: 0, visibility: 'public' })
    const cart: PropV2 = { id: 'cart', floorId, category: 'generic', name: 'Cart', positionMm: point(28_000, 11_000), elevationMm: 0,
      rotationDeg: 45, sizeMm: { width: 11_800, depth: 900, height: 2100 }, scale: 1.35, layer: 'object', visibility: 'public' }
    const token = { ...cart, id: 'token', positionMm: point(33_500, 29_000), rotationDeg: 0, scale: 0.1,
      token: { footprint: { mode: 'cells' as const, columns: 7, rows: 4 } } }
    doc.props.push(cart, token)

    const trees = planWoodland(doc, ground.id, options)
    expect(trees.length).toBeGreaterThan(45)
    for (const [i, tree] of trees.entries()) {
      const p = tree.positionMm, radius = crownRadius(tree)
      expect(p.x).toBeGreaterThan(radius)
      expect(pointInPolygonMm(p, ground.polygonMm)).toBe(true)
      expect(ringDistance(p, ground.polygonMm)).toBeGreaterThan(radius)
      for (const obstacle of [water, cabin, mask]) {
        expect(pointInPolygonMm(p, obstacle.polygonMm)).toBe(false)
        expect(ringDistance(p, obstacle.polygonMm)).toBeGreaterThan(radius)
      }
      for (const [j, end] of path.centerlineMm.slice(1).entries()) {
        expect(distancePointToSegmentMm(p, path.centerlineMm[j], end).distMm).toBeGreaterThan(radius + path.widthMm / 2)
      }
      expect(distancePointToSegmentMm(p, wall.startMm, wall.endMm).distMm).toBeGreaterThan(radius + wall.thicknessMm / 2)
      const dx = p.x - cart.positionMm.x, dy = p.y - cart.positionMm.y
      const cartX = Math.max(0, Math.abs((dx + dy) * Math.SQRT1_2) - cart.sizeMm.width * cart.scale! / 2)
      const cartY = Math.max(0, Math.abs((dy - dx) * Math.SQRT1_2) - cart.sizeMm.depth * cart.scale! / 2)
      expect(Math.hypot(cartX, cartY)).toBeGreaterThan(radius)
      const tokenX = Math.max(0, Math.abs(p.x - token.positionMm.x) - 3500)
      const tokenY = Math.max(0, Math.abs(p.y - token.positionMm.y) - 2000)
      expect(Math.hypot(tokenX, tokenY)).toBeGreaterThan(radius)
      expect(trees.slice(i + 1).every(other =>
        Math.hypot(p.x - other.positionMm.x, p.y - other.positionMm.y) > radius + crownRadius(other))).toBe(true)
    }
    expect(withTrees(doc, trees).props).toHaveLength(trees.length + doc.props.length)
  })

  it('inherits its floor, audience and user layer while using the visible ground elevation', () => {
    const doc = createBlankWorld()
    const base = doc.terrainAreas[0]
    const floor = { ...doc.floors[0], id: 'upper', index: 1, elevationMm: 3000 }
    doc.floors.push(floor)
    doc.layers = [{ id: 'grove', name: 'Private grove', order: 0, visible: true, locked: false }]
    const grove: TerrainAreaV2 = { ...base, id: 'grove-ground', floorId: floor.id, layerId: 'grove', visibility: 'gm', elevationMm: 3000 }
    const terrace: TerrainAreaV2 = { ...grove, id: 'terrace', priority: 1, elevationMm: 4600, polygonMm: rectangle(10_000, 0, 24_000, 18_000) }
    doc.terrainAreas.push(grove, terrace, { ...base, id: 'pool-below', kind: 'water', material: 'water-stream' })
    doc.privacyMasks.push({ id: 'covered', floorId: floor.id, polygonMm: grove.polygonMm, preservePublicRooms: false })

    const trees = planWoodland(doc, grove.id, options)
    expect(trees.length).toBeGreaterThan(10)
    expect(new Set(trees.map(tree => tree.elevationMm))).toEqual(new Set([3000, 4600]))
    expect(trees.every(tree => tree.floorId === floor.id && tree.layerId === 'grove' && tree.visibility === 'gm'
      && tree.layer === 'canopy' && tree.volumeKind === 'tree')).toBe(true)
    expect(filterWorldForAudience(withTrees(doc, trees), 'player', floor.id).props).toEqual([])
    doc.layers[0].locked = true
    expect(planWoodland(doc, grove.id, options)).toEqual([])
  })

  it('keeps public trees from exposing a higher private ground patch', () => {
    const doc = createBlankWorld()
    const base = doc.terrainAreas[0]
    const privateGround = { ...base, id: 'private-ground', visibility: 'gm' as const, elevationMm: 1600,
      polygonMm: rectangle(2000, 2000, 14_000, 15_000) }
    doc.terrainAreas.push(privateGround)
    const trees = planWoodland(doc, base.id, options)
    expect(trees.length).toBeGreaterThan(10)
    expect(trees.every(tree => tree.elevationMm === base.elevationMm && !pointInPolygonMm(tree.positionMm, privateGround.polygonMm))).toBe(true)
  })

  it('uses the floor datum so 3D drapes the tree once over an active heightfield', () => {
    const doc = createBlankWorld()
    const floor = doc.floors[0]
    floor.elevationMm = 2500
    floor.heightfield = { originMm: point(0, 0), cols: 2, rows: 2, cellSizeMm: 1000, rleMm: [4, 1200] }
    doc.terrainAreas[0].elevationMm = floor.elevationMm
    const trees = planWoodland(doc, 'base-ground', { ...options, count: 12 })
    const view = filterWorldForAudience(withTrees(doc, trees), 'gm')
    const terrain = createTerrainProvider(view)
    expect(view.props).toHaveLength(12)
    for (const tree of view.props) {
      expect(tree.elevationMm).toBe(floor.elevationMm)
      expect(terrain.getGroundHeightAt(tree.positionMm.x / 1000, tree.positionMm.y / 1000)).toBeCloseTo(3.7)
    }
  })

  it('caps large plans at 10,000 and accommodates small sites and invalid requests', () => {
    const large = createBlankWorld({ widthMm: 650_000, heightMm: 650_000 })
    const trees = planWoodland(large, 'base-ground', { ...options, count: 1_000_000 })
    expect(trees).toHaveLength(MAX_WOODLAND_TREES)
    expect(new Set(trees.map(tree => `${tree.positionMm.x}/${tree.positionMm.y}`)).size).toBe(MAX_WOODLAND_TREES)
    expect(trees.every(tree => Number.isSafeInteger(tree.positionMm.x) && Number.isSafeInteger(tree.positionMm.y))).toBe(true)
    const small = createBlankWorld({ widthMm: 6000, heightMm: 5000 })
    const grove = planWoodland(small, 'base-ground', { ...options, count: 1_000_000 })
    expect(grove.length).toBeGreaterThan(0)
    expect(grove.length).toBeLessThan(12)
    expect(planWoodland(small, 'base-ground', { ...options, count: NaN })).toEqual([])
    expect(planWoodland(small, 'base-ground', { ...options, seed: Infinity })).toEqual([])
    expect(planWoodland(small, 'missing', options)).toEqual([])
    small.terrainAreas[0].kind = 'water'
    expect(planWoodland(small, 'base-ground', options)).toEqual([])
  })

  it('places 12 valid trees reproducibly across 200 seeds on a starter map', () => {
    const doc = createBlankWorld()
    const layouts = new Set<string>()
    for (let seed = 0; seed < 200; seed++) {
      const settings = { ...options, seed, count: 12 }
      const trees = planWoodland(doc, 'base-ground', settings)
      expect(trees).toHaveLength(12)
      expect(trees).toEqual(planWoodland(doc, 'base-ground', settings))
      layouts.add(JSON.stringify(trees.map(tree => tree.positionMm)))
    }
    expect(layouts.size).toBe(200)
  })
})
