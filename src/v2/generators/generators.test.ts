/// <reference types="vitest/importMeta" />
import { filterWorldForAudience, pointInPolygonMm } from '../core/audience.js'
import { polygonAreaMm2 } from '../core/drawing.js'
import { computeClearanceWarnings, distancePointToSegmentMm, wallLengthMm } from '../core/topology.js'
import { parseWorldBlueprint } from '../core/validate.js'
import { measurePathDeckMm, type PointMm, type WorldDocumentV2 } from '../core/world.js'
import { createFluidField, createNaturalField, createTerrainProvider, decodeHeightfieldRle, measureFluidBridgeDeckMm } from '@sceneweave/terrain'
import { GENERATOR_PRESETS, generateProceduralWorld } from './index.js'
import type { GeneratorArchetype, GeneratorPackId, GeneratorSize } from './index.js'
import { createSeededRng } from './rng.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

const { describe, expect, it } = import.meta.vitest!
const sizes: GeneratorSize[] = ['small', 'medium', 'large']
const legacyPacks = ['fantasy-medieval', 'cyberpunk-industrial'] as const
const newThemes = [
  {
    packId: 'cthulhu-investigation', rooms: ['书房大厅', '密档室', '起居室', '地下储藏室', '玄关'],
    vault: '禁忌档案室', cache: '神秘卷宗箱', clue: '借阅记录',
    wallStyle: 'tavern-masonry', floorMaterial: 'wood-floor', roofMaterials: ['slate'],
    colors: ['#e8b86d', '#7eb894', '#c9935b'], environment: { timeOfDay: 'dusk', weather: 'fog' },
  },
  {
    packId: 'modern-urban', rooms: ['开放办公区', '茶水间', '会议室', '设备间', '接待处'],
    vault: '机密资料室', cache: '加密文件柜', clue: '注销的工牌',
    wallStyle: 'plaster-timber', floorMaterial: 'basalt-floor', roofMaterials: ['stone', 'slate'],
    colors: ['#f4f7ff', '#ffdca8', '#78c5ff'], environment: { timeOfDay: 'noon', weather: 'clear' },
  },
  {
    packId: 'ocean-archipelago', rooms: ['港务大厅', '补给库', '船长室', '观测室', '栈桥小屋'],
    vault: '海盗暗舱', cache: '防水铁箱', clue: '潮汐表',
    wallStyle: 'timber-cabin', floorMaterial: 'wood-floor', roofMaterials: ['wood-shingle', 'terracotta'],
    colors: ['#ffc96b', '#ff9b42', '#7be3d4'], environment: { timeOfDay: 'dawn', weather: 'clear' },
  },
] as const
const packs: GeneratorPackId[] = [...legacyPacks, ...newThemes.map(theme => theme.packId)]

function verifyRooms(doc: WorldDocumentV2) {
  expect(doc.buildings).toHaveLength(1)
  expect(doc.buildings[0].roomIds.toSorted()).toEqual(doc.rooms.map(r => r.id).toSorted())
  expect(doc.walls.some(w => w.roomIds.length === 2)).toBe(true)
  const doors = doc.walls.filter(wall => wall.openings.some(o => o.kind === 'door'))
  const entry = doors.find(wall => wall.roomIds.length === 1)!
  expect(entry).toBeDefined()
  const reachable = new Set(entry.roomIds)
  for (const id of reachable) {
    for (const wall of doors) if (wall.roomIds.includes(id)) wall.roomIds.forEach(other => reachable.add(other))
  }
  expect(reachable).toEqual(new Set(doc.rooms.map(room => room.id)))
  for (const wall of doc.walls) {
    for (const opening of wall.openings) {
      expect(opening.wallId).toBe(wall.id)
      expect(opening.centerOffsetMm - opening.widthMm / 2).toBeGreaterThan(0)
      expect(opening.centerOffsetMm + opening.widthMm / 2).toBeLessThan(wallLengthMm(wall))
    }
  }
  const gm = filterWorldForAudience(doc, 'gm')
  expect(computeClearanceWarnings(gm)).toEqual([])
  for (const room of doc.rooms) {
    const contents = doc.props.filter(prop => prop.roomId === room.id)
    if (room.purpose !== 'corridor') expect(contents.length).toBeGreaterThan(0)
    for (const [i, prop] of contents.entries()) {
      const { x, y } = prop.positionMm
      const { width, depth } = prop.sizeMm
      for (const dx of [-width / 2, width / 2]) for (const dy of [-depth / 2, depth / 2]) {
        expect(pointInPolygonMm({ x: x + dx, y: y + dy }, room.polygonMm)).toBe(true)
      }
      for (const other of contents.slice(i + 1)) {
        expect(Math.abs(other.positionMm.x - x) >= (other.sizeMm.width + width) / 2
          || Math.abs(other.positionMm.y - y) >= (other.sizeMm.depth + depth) / 2).toBe(true)
      }
    }
  }
}

function verifyPlayerView(doc: WorldDocumentV2) {
  const player = filterWorldForAudience(doc, 'player')
  for (const key of ['rooms', 'props', 'lights', 'notes'] as const) {
    expect(player[key]).toEqual(doc[key].filter(entity => entity.visibility === 'public'))
  }
  expect(player.walls.flatMap(wall => wall.openings).some(opening => opening.secret && !opening.revealed)).toBe(false)
  return player
}

function verifyPrivacy(doc: WorldDocumentV2) {
  const hidden = doc.rooms.filter(room => room.visibility === 'gm')
  expect(hidden).toHaveLength(1)
  const [vault] = hidden
  const shared = doc.walls.filter(wall => wall.roomIds.length === 2 && wall.roomIds.includes(vault.id))
  expect(shared).toHaveLength(1)
  expect(shared[0].openings).toMatchObject([{ kind: 'door', secret: true, revealed: false }])
  const privateContents = [...doc.props, ...doc.notes, ...doc.lights].filter(e => e.visibility === 'gm')
  const [clue] = doc.notes
  expect(clue).toMatchObject({ visibility: 'gm', kind: 'clue' })
  expect(doc.props.some(p => p.visibility === 'gm' && p.roomId === vault.id)).toBe(true)
  expect(doc.lights.some(l => l.visibility === 'gm' && l.roomId === vault.id)).toBe(true)
  expect(privateContents.every(e => pointInPolygonMm(e.positionMm, vault.polygonMm))).toBe(true)
  expect(doc.privacyMasks).toMatchObject([{ polygonMm: vault.polygonMm, preservePublicRooms: true }])
  const player = verifyPlayerView(doc)
  expect(player.walls.find(w => w.id === shared[0].id)).toMatchObject({ openings: [] })
  const vaultWalls = doc.walls.filter(wall => wall.roomIds.length === 1 && wall.roomIds[0] === vault.id)
  const privateValues = [vault.id, vault.name, clue.title, clue.text, shared[0].openings[0].id, doc.privacyMasks[0].id,
    ...vaultWalls.map(wall => wall.id), ...privateContents.map(entity => entity.id)]
  const serialized = JSON.stringify(player)
  for (const value of privateValues) expect(serialized).not.toContain(JSON.stringify(value))
  expect(player.privacyMasks).toHaveLength(1)
  const [mask] = player.privacyMasks
  expect(mask.holesMm).toEqual([])
  expect(mask.outerMm).toHaveLength(4)
  expect(mask.outerMm).toEqual(expect.arrayContaining(vault.polygonMm))
}

function verifyWilderness(doc: WorldDocumentV2, size: GeneratorSize) {
  const { heightfield, nature, boundsMm: { width, height } } = doc.floors[0]
  expect([width, height]).toEqual({ small: [18000, 14000], medium: [24000, 18000], large: [30000, 22000] }[size])
  const ground = doc.terrainAreas.filter(area => area.kind === 'ground')
  expect(new Set(ground.map(area => area.elevationMm))).toEqual(new Set(nature ? [0] : [0, 300, 600]))
  const area = doc.terrainAreas.find(area => area.kind === 'water')!
  const water = area.polygonMm
  expect(area.fluid).toMatchObject({ liquid: 'water', mode: 'river', bank: doc.packId === 'ocean-archipelago' ? 'sand' : 'auto' })
  expect(area.fluid?.centerlineMm?.[0].y).toBe(0)
  expect(area.fluid?.centerlineMm?.at(-1)?.y).toBe(height)
  const bridge = doc.paths.find(path => path.kind === 'bridge')!
  const [a, b] = bridge.centerlineMm
  expect(pointInPolygonMm(a, water)).toBe(false)
  expect(pointInPolygonMm(b, water)).toBe(false)
  expect(pointInPolygonMm({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, water)).toBe(true)
  const roads = doc.paths.filter(path => path.kind === 'road')
  expect(roads.flatMap(r => r.centerlineMm)).toEqual(expect.arrayContaining([a, b]))
  const naturalProfile = {
    'fantasy-medieval': { biome: 'meadow', season: 'spring', weather: 'fog' },
    'cthulhu-investigation': { biome: 'mud', season: 'autumn', weather: 'fog' },
    'ocean-archipelago': { biome: 'sand', season: 'summer', weather: 'clear' },
  } as const
  const expectedNature = naturalProfile[doc.packId as keyof typeof naturalProfile]
  const view = verifyRiverFlow(doc, 'y')
  if (expectedNature) {
    expect(doc.environment).toMatchObject({ stageMode: 'landscape', weather: expectedNature.weather })
    expect(nature).toMatchObject({ enabled: true, biome: expectedNature.biome, season: expectedNature.season, strokes: [] })
    expect(nature!.grass.windStrength).toBeGreaterThan(0)
    expect(nature!.grass.density).toBeGreaterThan(0)
    const relief = decodeHeightfieldRle(heightfield!)
    expect(Math.max(...relief) - Math.min(...relief)).toBeGreaterThan(150)
    expect(view.floor.heightfield).toEqual(heightfield)
    expect(view.floor.nature).toEqual(nature)
    const terrain = createTerrainProvider(view)
    const field = createNaturalField(view)
    const campLamp = view.lights.find(light => !light.roomId)!
    const campFixture = view.props.find(prop => prop.positionMm.x === campLamp.positionMm.x && prop.positionMm.y === campLamp.positionMm.y)!
    expect(campLamp.elevationMm).toBe(campFixture.sizeMm.height +
      Math.round(1000 * terrain.getGroundHeightAt(campLamp.positionMm.x / 1000, campLamp.positionMm.y / 1000)))
    for (const road of roads) for (const { x, y } of road.centerlineMm) {
      expect(terrain.getGroundHeightAt(x / 1000, y / 1000)).toBeCloseTo(0)
      expect(field.sample(x, y).grass).toBe(0)
    }
    for (const room of view.rooms) for (const { x, y } of room.polygonMm) {
      expect(terrain.getGroundHeightAt(x / 1000, y / 1000)).toBe(room.elevationMm / 1000)
      expect(field.sample(x, y).grass).toBe(0)
    }
  } else {
    expect(nature).toBeUndefined()
    expect(heightfield).toBeUndefined()
    expect(doc.environment.stageMode).toBeUndefined()
  }
  const tree = doc.props.filter(p => p.category.endsWith('-tree'))
  expect(tree.length).toBeGreaterThan(0)
  const scatter = doc.props.filter(p => p.layer === 'canopy' || ['shrub', 'fern', 'boulder', 'rubble-pile'].includes(p.category))
  expect(scatter.length).toBeGreaterThanOrEqual(10)
  for (const prop of scatter) {
    const radius = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * (prop.scale ?? 1) / 2
    const p = prop.positionMm
    expect(p.x - radius).toBeGreaterThan(0)
    expect(p.x + radius).toBeLessThan(width)
    expect(p.y - radius).toBeGreaterThan(0)
    expect(p.y + radius).toBeLessThan(height)
    for (const ring of [water, ...doc.rooms.map(room => room.polygonMm)]) {
      expect(pointInPolygonMm(p, ring)).toBe(false)
      ring.forEach((start: PointMm, i) => {
        expect(distancePointToSegmentMm(p, start, ring[(i + 1) % ring.length]).distMm).toBeGreaterThan(radius)
      })
    }
    for (const path of doc.paths) {
      path.centerlineMm.slice(1).forEach((end, i) => {
        expect(distancePointToSegmentMm(p, path.centerlineMm[i], end).distMm).toBeGreaterThan(radius + path.widthMm / 2)
      })
    }
    expect(prop.elevationMm).toBe(ground.findLast(area => pointInPolygonMm(p, area.polygonMm))!.elevationMm)
  }
}

it.each(sizes)('gives the fantasy cabin a wooded bank in %s maps', size => {
  for (const seed of [42, 716, 718]) {
    const options = { archetype: 'wilderness', size, seed } as const
    const doc = generateProceduralWorld(options)
    const [cabin] = doc.rooms
    const bank = doc.terrainAreas.find(area => area.kind === 'water')!.fluid!.centerlineMm!
    const grove = doc.props.filter(prop => {
      if (prop.layer !== 'canopy') return false
      const { x, y } = prop.positionMm
      // The priority grove is on the same bank as the cabin.
      const end = bank.findIndex(point => point.y >= y)
      const from = bank[end - 1], to = bank[end]
      return x < from.x + (to.x - from.x) * (y - from.y) / (to.y - from.y) &&
        cabin.polygonMm.some((start, i) =>
          distancePointToSegmentMm(prop.positionMm, start, cabin.polygonMm[(i + 1) % cabin.polygonMm.length]).distMm <= 6500)
    })
    expect(grove.length).toBeGreaterThanOrEqual(2)
    for (const tree of grove) {
      expect(doc.props.filter(prop => prop !== tree).every(prop =>
        Math.hypot(tree.positionMm.x - prop.positionMm.x, tree.positionMm.y - prop.positionMm.y) >
        (Math.hypot(tree.sizeMm.width, tree.sizeMm.depth) * (tree.scale ?? 1) +
          Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * (prop.scale ?? 1)) / 2)).toBe(true)
    }
    expect(generateProceduralWorld(options).props).toEqual(doc.props)
  }
})

function verifyRiverFlow(doc: WorldDocumentV2, axis: keyof PointMm) {
  const view = filterWorldForAudience(doc, 'player')
  const area = view.terrainAreas.find(candidate => candidate.kind === 'water')!
  const profile = createFluidField(view).profile(area)!
  const guide = area.fluid!.centerlineMm!
  expect(profile.hasReliableFlow).toBe(true)
  for (const { x, y } of guide.slice(1, -1)) {
    const sample = profile.sample(x, y)
    expect(sample).toMatchObject({ inside: true, visible: true })
    expect(sample.flow[axis]).toBeGreaterThan(0.5)
    expect(sample.speedMmPerSec).toBeGreaterThan(0)
  }
  const open = profile.boundaries.filter(segment => segment.kind === 'open')
  for (const end of [guide[0], guide.at(-1)!]) expect(open.some(segment => segment.startMm[axis] === end[axis])).toBe(true)

  const terrain = createTerrainProvider(view)
  const bridge = view.paths.find(path => path.kind === 'bridge')!
  const groundMm = ({ x, y }: PointMm) => 1000 * terrain.getGroundHeightAt(x / 1000, y / 1000)
  const deck = measureFluidBridgeDeckMm(bridge, groundMm)!
  for (const station of [0, deck.lengthMm]) {
    const landing = deck.pointAt(station)
    expect(landing.elevationMm).toBeCloseTo(groundMm(landing) + 16)
  }
  const mid = deck.pointAt(deck.lengthMm / 2)
  expect(mid.elevationMm).toBeGreaterThan(profile.surfaceElevationMm)
  expect(terrain.isInsidePlayable(mid.x / 1000, mid.y / 1000)).toBe(true)
  return view
}

function verifyStreet(doc: WorldDocumentV2, size: GeneratorSize) {
  const { width, height } = doc.floors[0].boundsMm
  const terraced = doc.packId === 'fantasy-medieval'
  const shared = doc.walls.filter(wall => wall.roomIds.length === 2)
  expect(doc.rooms.length).toBeGreaterThanOrEqual((terraced ? { small: 17, medium: 28, large: 65 } : { small: 4, medium: 8, large: 18 })[size])
  if (terraced) {
    expect(shared.length).toBeGreaterThan(doc.rooms.length * 0.55)
    expect(shared.every(wall => wall.openings.length === 0)).toBe(true)
    expect(doc.buildings.every(building => building.roomIds.length >= 1 && building.roomIds.length <= 5)).toBe(true)
    expect(doc.buildings.some(building => building.roomIds.length >= 3)).toBe(true)
    const frontages = doc.rooms.map(room => room.frontage!)
    expect(frontages.every(frontage => frontage?.roof.overhangMm <= 210)).toBe(true)
    expect(frontages.map(frontage => frontage.storeys)).toEqual(expect.arrayContaining([1, 2, 3]))
    expect(new Set(frontages.map(frontage => frontage.roofTone)).size).toBeGreaterThanOrEqual(4)
    const flat = frontages.filter(frontage => frontage.roof.style === 'flat').length / frontages.length
    expect(flat).toBeLessThanOrEqual(0.10)
    expect(frontages.every(frontage => Number.isSafeInteger(frontage.facadeSeed))).toBe(true)
    expect(frontages.some(frontage => frontage.roof.style === 'hip' && frontage.roof.pitchDeg >= 58)).toBe(true)
    const paving = doc.terrainAreas.find(area => area.id === 'district-paving')!
    const occupancy = doc.rooms.reduce((area, room) => area + polygonAreaMm2(room.polygonMm), 0) / polygonAreaMm2(paving.polygonMm)
    expect(occupancy).toBeGreaterThan(size === 'small' ? 0.28 : 0.34)
    expect(doc.terrainAreas.filter(area => area.id.startsWith('pavement-')).length).toBeGreaterThanOrEqual(5)
    expect(doc.paths.some(path => path.id === 'quay-walk')).toBe(true)
    if (size !== 'small') expect(doc.paths.some(path => path.id.startsWith('porch-crooked-lane:'))).toBe(true)
    if (size === 'large') {
      expect(doc.terrainAreas.some(area => area.id === 'bridge-green' && area.material === 'ground-grass')).toBe(true)
      expect(doc.paths.filter(path => path.id.startsWith('porch-quay-front-')).length).toBeGreaterThanOrEqual(4)
      expect(doc.paths.some(path => path.id.startsWith('porch-artisan-lane:'))).toBe(true)
      expect(frontages.some(frontage => frontage.storeys === 4 && frontage.roof.style === 'hip')).toBe(true)
    }
    expect(doc.terrainAreas.every(area => area.kind === 'ground' ? area.townSurface === true : area.townSurface === undefined)).toBe(true)
    expect(doc.paths.every(path => path.kind === 'road' ? path.townSurface === true : path.townSurface === undefined)).toBe(true)
  } else {
    expect(doc.rooms).toHaveLength(doc.buildings.length)
    expect(shared).toHaveLength(0)
  }
  expect(doc.walls).toHaveLength(doc.rooms.length * 4 - shared.length)
  expect(doc.paths.some(path => path.kind === 'road')).toBe(true)
  const approaches = doc.paths.filter(path => path.id.startsWith('porch-'))
  expect(approaches).toHaveLength(doc.rooms.length)
  const mainRoads = doc.paths.filter(path => path.id.startsWith('high-street-'))
  expect(mainRoads).toHaveLength((size === 'large' ? 2 : 1) + Number(terraced))
  const roadNetwork = terraced ? doc.paths.filter(path => path.kind === 'road' && !path.id.startsWith('porch-')) : mainRoads
  const reachedDoors = new Set<string>()
  for (const { centerlineMm: [threshold, end] } of approaches) {
    expect(roadNetwork.some(road => road.centerlineMm.slice(1).some((p, i) => {
      const { distMm } = distancePointToSegmentMm(end, road.centerlineMm[i], p)
      return Math.abs(distMm - road.widthMm / 2) < 3
    }))).toBe(true)
    const door = doc.walls.flatMap(wall => {
      const { distMm, offsetMm } = distancePointToSegmentMm(threshold, wall.startMm, wall.endMm)
      return distMm >= 250 ? [] : wall.openings.filter(o => o.kind === 'door' && Math.abs(o.centerOffsetMm - offsetMm) < 80)
    })
    expect(door).toHaveLength(1)
    reachedDoors.add(door[0].id)
  }
  expect(reachedDoors.size).toBe(doc.rooms.length)
  const bridge = doc.paths.find(p => p.kind === 'bridge')!
  if (terraced) {
    expect(bridge).toMatchObject({ id: 'river-bridge', railing: true })
    const walkable = new Map([...roadNetwork, bridge].map(path => {
      const { corners } = measurePathDeckMm(path)!
      return [path.id, corners.slice(1).map((next, i) => streetFootprint([corners[i].left, next.left, next.right, corners[i].right]))] as const
    }))
    const connected = new Set([bridge.id])
    for (const id of connected) for (const [next, polygons] of walkable) {
      if (!connected.has(next) && walkable.get(id)!.some(strip => polygons.some(other => streetFootprintsOverlap(strip, other)))) {
        connected.add(next)
      }
    }
    expect(connected).toEqual(new Set(walkable.keys()))
  }
  const river = doc.terrainAreas.find(p => p.kind === 'water')!
  const [a, b] = bridge.centerlineMm
  expect(pointInPolygonMm({ x: a.x, y: (a.y + b.y) / 2 }, river.polygonMm)).toBe(true)
  expect(bridge.centerlineMm.every(p => !pointInPolygonMm(p, river.polygonMm))).toBe(true)
  verifyRiverFlow(doc, 'x')
  expect(doc.floors[0].nature).toBeUndefined()
  expect(doc.floors[0].heightfield).toBeUndefined()
  expect(doc.environment.stageMode).toBeUndefined()
  const trees = doc.props.filter(p => p.category.endsWith('-tree')).length
  expect(trees).toBeGreaterThan(terraced ? 0 : 5)
  if (terraced) expect(trees).toBeLessThanOrEqual(size === 'large' ? 16 : 13)
  expect(computeClearanceWarnings(filterWorldForAudience(doc, 'gm'))).toEqual([])
  for (const building of doc.buildings) {
    const rooms = doc.rooms.filter(r => r.buildingId === building.id)
    expect(building.roomIds).toEqual(rooms.map(room => room.id))
    expect(building.facade).toBeDefined()
    expect(rooms.every(room => room.polygonMm.every(p => p.x > 0 && p.x < width && p.y > 0 && p.y < height))).toBe(true)
    const openings = doc.walls.filter(w => w.buildingId === building.id).flatMap(w => w.openings)
    expect(openings.filter(o => o.kind === 'door')).toHaveLength(rooms.length)
    expect(openings.some(o => o.kind === 'window')).toBe(true)
  }
  expect(verifyPlayerView(doc).privacyMasks).toEqual([])
}

it('preserves low sun at dawn and dusk when the street is generated away from noon', () => {
  for (const [timeOfDay, elevation] of [['dawn', 12], ['dusk', 14]] as const) {
    const world = generateProceduralWorld({ archetype: 'street', size: 'small', seed: 718, timeOfDay })
    expect(world.environment).toMatchObject({ timeOfDay, sunElevationDeg: elevation })
  }
})

it.each([0, 42, 716, 718])('plants a small grove and seat clear of entrances at the bridge for seed %i', seed => {
  const doc = generateProceduralWorld({ archetype: 'street', packId: 'fantasy-medieval', size: 'large', seed })
  const court = doc.terrainAreas.find(area => area.id === 'bridge-green')!.polygonMm
  const props = doc.props.filter(prop => pointInPolygonMm(prop.positionMm, court))
  expect(props.map(prop => prop.category)).toEqual(expect.arrayContaining(['broadleaf-tree', 'broadleaf-tree', 'pine-tree', 'stone-bench']))
  expect(props.filter(prop => prop.category === 'broadleaf-tree')).toHaveLength(2)
  expect(new Set(props.filter(prop => prop.layer === 'canopy').map(prop => prop.sizeMm.height)).size).toBe(3)
  for (const prop of props) {
    const radius = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) / 2
    for (const [i, start] of court.entries()) {
      expect(distancePointToSegmentMm(prop.positionMm, start, court[(i + 1) % court.length]).distMm).toBeGreaterThan(radius)
    }
    for (const path of doc.paths) for (const [i, end] of path.centerlineMm.slice(1).entries()) {
      expect(distancePointToSegmentMm(prop.positionMm, path.centerlineMm[i], end).distMm).toBeGreaterThan(radius + path.widthMm / 2 + 300)
    }
    for (const other of props.filter(other => other !== prop)) {
      expect(Math.hypot(prop.positionMm.x - other.positionMm.x, prop.positionMm.y - other.positionMm.y))
        .toBeGreaterThan(radius + Math.hypot(other.sizeMm.width, other.sizeMm.depth) / 2)
    }
  }
})

it.each(sizes)('places generated riverside furniture with clear roads, water, buildings and other props on a %s map', size => {
  const doc = generateProceduralWorld({ archetype: 'street', packId: 'fantasy-medieval', size, seed: 716 })
  const river = doc.terrainAreas.find(area => area.id === 'riverside')!.polygonMm
  const furniture = doc.props.filter(prop => ['stone-well', 'notice-board', 'handcart', 'hay-bale'].includes(prop.category))
  expect(furniture.length).toBeGreaterThan(0)
  for (const prop of furniture) {
    expect(prop.nameOrigin).toBe('generated')
    const radius = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) / 2
    expect(pointInPolygonMm(prop.positionMm, river)).toBe(false)
    for (const [i, start] of river.entries()) {
      expect(distancePointToSegmentMm(prop.positionMm, start, river[(i + 1) % river.length]).distMm).toBeGreaterThan(radius)
    }
    for (const path of doc.paths) for (const [i, end] of path.centerlineMm.slice(1).entries()) {
      expect(distancePointToSegmentMm(prop.positionMm, path.centerlineMm[i], end).distMm).toBeGreaterThan(radius + path.widthMm / 2 + 300)
    }
    for (const wall of doc.walls) expect(distancePointToSegmentMm(prop.positionMm, wall.startMm, wall.endMm).distMm).toBeGreaterThan(radius + 1000)
    for (const other of doc.props.filter(other => other !== prop)) {
      const otherRadius = Math.hypot(other.sizeMm.width, other.sizeMm.depth) * (other.scale ?? 1) / 2
      expect(Math.hypot(prop.positionMm.x - other.positionMm.x, prop.positionMm.y - other.positionMm.y)).toBeGreaterThan(radius + otherRadius)
    }
  }
  expect(computeClearanceWarnings(filterWorldForAudience(doc, 'gm'))).toEqual([])
})

for (const packId of packs) {
  for (const preset of GENERATOR_PRESETS) {
    describe(`${packId} ${preset.archetype}`, () => {
      it.each(sizes)('generates a valid, traversable %s map', size => {
        const { archetype } = preset
        const options = { archetype, packId, size, seed: 716, includeSecretRoom: archetype !== 'wilderness' }
        const doc = generateProceduralWorld(options)
        expect(parseWorldBlueprint(JSON.stringify(doc))).toEqual(doc)
        expect(generateProceduralWorld(options)).toEqual(doc)
        expect(doc.name).toBe(preset.defaultName)
        expect(doc.packId).toBe(packId)
        for (const key of ['rooms', 'walls', 'props'] as const) {
          expect(doc[key], key).not.toHaveLength(0)
        }
        expect(doc.lights.length + doc.props.filter(prop => prop.glow).length).toBeGreaterThan(0)
        if (packId === 'fantasy-medieval' && archetype === 'street') {
          const lamps = doc.props.filter(prop => prop.category === 'street-lamp')
          expect(lamps).toHaveLength(2)
          for (const lamp of lamps) {
            expect(lamp).toMatchObject({ name: '桥头街灯', nameOrigin: 'generated', sizeMm: { height: 2750 },
              glow: { color: '#ffba73', radiusMm: 3600, intensity: 1, flicker: 0.07 } })
            expect(doc.lights.some(light => light.positionMm.x === lamp.positionMm.x && light.positionMm.y === lamp.positionMm.y)).toBe(false)
          }
        }
        if (packId === 'cyberpunk-industrial') expect(doc.environment).toMatchObject({ timeOfDay: 'night', weather: 'rain' })
        if (archetype === 'street') {
          verifyStreet(doc, size)
        } else if (archetype === 'wilderness') {
          verifyWilderness(doc, size)
          expect(verifyPlayerView(doc).privacyMasks).toEqual([])
        } else {
          verifyRooms(doc)
          verifyPrivacy(doc)
          expect(doc.floors[0].nature).toBeUndefined()
          expect(doc.floors[0].heightfield).toBeUndefined()
          expect(doc.environment.stageMode).toBeUndefined()
        }
        if (archetype === 'dungeon') {
          expect(doc.rooms).toHaveLength({ small: 5, medium: 6, large: 8 }[size])
          expect(doc.rooms.some(room => room.purpose === 'corridor')).toBe(true)
        }
        if (archetype === 'interior') expect(doc.rooms).toHaveLength({ small: 4, medium: 5, large: 6 }[size])
        if (archetype === 'interior' || (archetype === 'dungeon' && !legacyPacks.some(id => id === packId))) {
          expect(doc.walls.some(w => w.roomIds.length === 1 && w.openings.some(o => o.kind === 'window'))).toBe(true)
        }
        if (archetype !== 'dungeon' && !(packId === 'fantasy-medieval' && archetype === 'street')) {
          const flat = packId === 'cyberpunk-industrial' || packId === 'modern-urban'
          expect(flat ? ['flat'] : ['gable', 'hip']).toContain(doc.buildings[0].roof.style)
          if (archetype === 'street' && !flat) expect(doc.buildings.every(b => b.roof.pitchDeg >= 24 && b.roof.pitchDeg <= 43)).toBe(true)
          else expect(doc.buildings[0].roof.pitchDeg).toBe(flat ? 0 : 32)
        }
      })
    })
  }
}

it.each(GENERATOR_PRESETS.map(p => p.archetype))('replays %s geometry and furnishings exactly from seed', archetype => {
  const one = generateProceduralWorld({ archetype, seed: 1 })
  expect(generateProceduralWorld({ archetype, seed: 1 })).toEqual(one)
  const two = generateProceduralWorld({ archetype, seed: 2 })
  const geometry = (doc: WorldDocumentV2) => [...doc.rooms, ...doc.terrainAreas].map(entity => entity.polygonMm)
  expect(geometry(two)).not.toEqual(geometry(one))
})

it('uses the exact wilderness generator seed for the saved natural terrain and honors explicit atmosphere settings', () => {
  const options = { archetype: 'wilderness', seed: 42, weather: 'clear', timeOfDay: 'dawn', artStyle2D: 'lineArt' } as const
  const clear = generateProceduralWorld(options)
  expect(clear.environment).toMatchObject({ weather: 'clear', timeOfDay: 'dawn', sunElevationDeg: 12, artStyle2D: 'lineArt', stageMode: 'landscape' })
  expect(clear.floors[0].nature?.seed).toBe(42)
  expect(clear.terrainAreas.find(area => area.kind === 'water')?.fluid?.seed).toBe(42)
  expect(generateProceduralWorld({ ...options, weather: 'rain' }).floors).toEqual(clear.floors)
  const snow = generateProceduralWorld({ ...options, weather: 'snow' })
  expect(snow.environment.weather).toBe('snow')
  expect(snow.floors[0].nature?.season).toBe('winter')
  expect(generateProceduralWorld({ ...options, seed: 43 }).floors[0].heightfield).not.toEqual(clear.floors[0].heightfield)
})

it.each(['interior', 'dungeon'] as const)('honors secret-room switches for %s at every size', archetype => {
  for (const packId of packs) for (const size of sizes) {
    const options = { archetype, packId, size, seed: 131 }
    const hidden = generateProceduralWorld({ ...options, includeSecretRoom: true })
    verifyRooms(hidden)
    verifyPrivacy(hidden)
    const open = generateProceduralWorld({ ...options, includeSecretRoom: false })
    expect(generateProceduralWorld(options)).toEqual(archetype === 'dungeon' ? hidden : open)
    expect(hidden.rooms.length).toBe(open.rooms.length + 1)
    expect(open.privacyMasks).toEqual([])
    expect(open.rooms.every(room => room.visibility === 'public')).toBe(true)
    expect(open.walls.flatMap(w => w.openings).every(o => !o.secret)).toBe(true)
  }
})

it.each(['interior', 'dungeon'] as const)('reuses the public board when a %s vault is concealed', archetype => {
  const options = { archetype, seed: 224459, size: 'medium', secretRoomDisplay: 'conceal' } as const
  const concealed = generateProceduralWorld({ ...options, includeSecretRoom: true })
  const omitted = generateProceduralWorld({ ...options, includeSecretRoom: false })
  const fog = generateProceduralWorld({ ...options, includeSecretRoom: true, secretRoomDisplay: 'fog' })
  const vault = concealed.rooms.find(room => room.visibility === 'gm')!
  expect(vault).toBeDefined()
  expect(concealed.privacyMasks).toEqual([])
  const player = verifyPlayerView(concealed)
  expect(player.terrainAreas.some(area => area.kind === 'ground'
    && vault.polygonMm.every(point => pointInPolygonMm(point, area.polygonMm)))).toBe(true)
  const publicOnly = verifyPlayerView(omitted)
  expect(player).toMatchObject({
    boundsMm: publicOnly.boundsMm, terrainAreas: publicOnly.terrainAreas, rooms: publicOnly.rooms, props: publicOnly.props,
    lights: publicOnly.lights, notes: publicOnly.notes, buildings: publicOnly.buildings,
  })
  for (const wall of player.walls) {
    expect(publicOnly.walls).toContainEqual(expect.objectContaining({ startMm: wall.startMm, endMm: wall.endMm,
      openings: wall.openings.map(({ centerOffsetMm, widthMm, kind }) => expect.objectContaining({ centerOffsetMm, widthMm, kind })) }))
  }
  expect(player.walls).toHaveLength(publicOnly.walls.length)
  expect(filterWorldForAudience(fog, 'player').privacyMasks).toHaveLength(1)
  verifyPrivacy(fog)
})

it.each(newThemes)('uses the $packId room, vault, roof and lighting profile', profile => {
  const options = { packId: profile.packId, size: 'large', seed: 716, includeSecretRoom: true } as const
  const interior = generateProceduralWorld({ ...options, archetype: 'interior' })
  const dungeon = generateProceduralWorld({ ...options, archetype: 'dungeon' })
  const wilderness = generateProceduralWorld({ ...options, archetype: 'wilderness' })
  expect(interior.rooms.filter(room => room.visibility === 'public').map(room => room.name)).toEqual(profile.rooms)
  expect(interior.rooms[0].floorMaterial).toBe(profile.floorMaterial)
  expect(interior.buildings[0].wallStyle).toBe(profile.wallStyle)
  expect(profile.roofMaterials).toContain(interior.buildings[0].roof.material)
  expect(interior.environment).toMatchObject(profile.environment)
  for (const doc of [interior, dungeon, wilderness]) {
    for (const light of doc.lights) expect(profile.colors).toContain(light.color)
  }
  for (const doc of [interior, dungeon]) {
    const vault = doc.rooms.find(room => room.visibility === 'gm')!
    expect(vault.name).toBe(profile.vault)
    expect(doc.props).toContainEqual(expect.objectContaining({ roomId: vault.id, visibility: 'gm', name: profile.cache }))
    expect(doc.notes).toMatchObject([{ visibility: 'gm', text: expect.stringContaining(profile.clue) }])
  }
  const overrides = { timeOfDay: 'night', weather: 'snow', artStyle2D: 'tea' } as const
  expect(generateProceduralWorld({ ...options, ...overrides, archetype: 'interior' }).environment).toMatchObject(overrides)
})

it('gives ocean camps sandy banks and a bridge over a tidal channel', () => {
  const doc = generateProceduralWorld({ archetype: 'wilderness', packId: 'ocean-archipelago', size: 'small', seed: 5 })
  expect(doc.terrainAreas).toContainEqual(expect.objectContaining({ id: 'base-ground', material: 'ground-loam' }))
  expect(doc.terrainAreas).toContainEqual(expect.objectContaining({ id: 'sand-bank', material: 'ground-gravel' }))
  expect(doc.terrainAreas).toContainEqual(expect.objectContaining({ id: 'tidal-channel', kind: 'water', material: 'water-stream' }))
  expect(doc.paths).toContainEqual(expect.objectContaining({ id: 'tidal-channel-bridge', kind: 'bridge' }))
  expect(doc.rooms).toMatchObject([{ name: '潮滩守望屋', purpose: 'shelter' }])
  verifyWilderness(doc, 'small')
})

it.each(['custom', 'constructor', '__proto__'])('uses the fantasy profile and honors overrides for %s', packId => {
  const archetype: GeneratorArchetype = 'interior'
  const options = { archetype, name: '山口', seed: 100, timeOfDay: 'dawn', weather: 'snow', artStyle2D: 'tea' } as const
  const custom = generateProceduralWorld({ ...options, packId })
  const fantasy = generateProceduralWorld(options)
  expect(custom).toMatchObject({ packId, name: '山口', environment: { timeOfDay: 'dawn', weather: 'snow', artStyle2D: 'tea' } })
  expect(custom.rooms).toEqual(fantasy.rooms)
  expect(custom.props).toEqual(fantasy.props)
  expect(custom.buildings).toEqual(fantasy.buildings)
})

it('matches Mulberry32 reference samples and inclusive grid utilities', () => {
  const rng = createSeededRng(1)
  expect([rng.next(), rng.next(), rng.next()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522])
  expect(new Set(Array.from({ length: 64 }, () => rng.int(-1, 1)))).toEqual(new Set([-1, 0, 1]))
  expect(rng.pick(['only'])).toBe('only')
  expect(rng.chance(0)).toBe(false)
  expect(rng.chance(1)).toBe(true)
  expect(rng.snap(149)).toBe(100)
  expect(rng.snap(-775, 500)).toBe(-1000)
  expect(() => rng.pick([])).toThrow()
})

it('keeps small-map camps, approaches and scatter clear across stream and cabin variants', () => {
  const cabins = new Set<boolean>()
  for (const packId of legacyPacks) for (let seed = 0; seed < 20; seed++) {
    const doc = generateProceduralWorld({ archetype: 'wilderness', size: 'small', seed, packId })
    verifyWilderness(doc, 'small')
    cabins.add(doc.rooms.length > 0)
    const fire = doc.props.find(p => p.category === (packId === 'cyberpunk-industrial' ? 'brazier' : 'campfire'))!
    expect(fire.glow?.intensity).toBeGreaterThan(0)
    expect(doc.lights.some(light => light.positionMm.x === fire.positionMm.x && light.positionMm.y === fire.positionMm.y)).toBe(true)
    if (doc.rooms.length) expect(doc.walls.some(w => w.openings.some(o => o.kind === 'door'))).toBe(true)
  }
  expect(cabins).toEqual(new Set([true, false]))
})

it('spans the optional dungeon channel on the approach to the gallery', () => {
  const channels = new Set<boolean>()
  for (let seed = 0; seed < 16; seed++) {
    const doc = generateProceduralWorld({ archetype: 'dungeon', seed })
    const canal = doc.terrainAreas.find(area => area.kind === 'water')
    const bridge = doc.paths.find(path => path.kind === 'bridge')
    channels.add(!!canal)
    if (!canal) { expect(bridge).toBeUndefined(); continue }
    const [a, b] = bridge!.centerlineMm
    expect(pointInPolygonMm(a, canal.polygonMm)).toBe(false)
    expect(pointInPolygonMm(b, canal.polygonMm)).toBe(false)
    expect(pointInPolygonMm({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, canal.polygonMm)).toBe(true)
  }
  expect(channels).toEqual(new Set([true, false]))
})
