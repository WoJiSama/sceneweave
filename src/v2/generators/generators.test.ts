/// <reference types="vitest/importMeta" />
import { filterWorldForAudience, pointInPolygonMm } from '../core/audience.js'
import { computeClearanceWarnings, distancePointToSegmentMm, wallLengthMm } from '../core/topology.js'
import { parseWorldBlueprint } from '../core/validate.js'
import type { PointMm, WorldDocumentV2 } from '../core/world.js'
import { GENERATOR_PRESETS, generateProceduralWorld } from './index.js'
import type { GeneratorArchetype, GeneratorPackId, GeneratorSize } from './index.js'
import { createSeededRng } from './rng.js'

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
  const { width, height } = doc.floors[0].boundsMm
  expect([width, height]).toEqual({ small: [18000, 14000], medium: [24000, 18000], large: [30000, 22000] }[size])
  const ground = doc.terrainAreas.filter(area => area.kind === 'ground')
  expect(new Set(ground.map(area => area.elevationMm))).toEqual(new Set([0, 300, 600]))
  const water = doc.terrainAreas.find(area => area.kind === 'water')!.polygonMm
  const bridge = doc.paths.find(path => path.kind === 'bridge')!
  const [a, b] = bridge.centerlineMm
  expect(pointInPolygonMm(a, water)).toBe(false)
  expect(pointInPolygonMm(b, water)).toBe(false)
  expect(pointInPolygonMm({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, water)).toBe(true)
  const roads = doc.paths.filter(path => path.kind === 'road')
  expect(roads.flatMap(r => r.centerlineMm)).toEqual(expect.arrayContaining([a, b]))
  const tree = doc.props.filter(p => p.category.endsWith('-tree'))
  expect(tree.length).toBeGreaterThan(0)
  const scatter = doc.props.filter(p => p.layer === 'canopy' || ['shrub', 'fern', 'boulder', 'rubble-pile'].includes(p.category))
  expect(scatter.length).toBeGreaterThanOrEqual(10)
  for (const prop of scatter) {
    const radius = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) / 2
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
        for (const key of ['rooms', 'walls', 'props', 'lights'] as const) {
          expect(doc[key], key).not.toHaveLength(0)
        }
        if (packId === 'cyberpunk-industrial') expect(doc.environment).toMatchObject({ timeOfDay: 'night', weather: 'rain' })
        if (archetype === 'wilderness') {
          verifyWilderness(doc, size)
          expect(verifyPlayerView(doc).privacyMasks).toEqual([])
        } else {
          verifyRooms(doc)
          verifyPrivacy(doc)
        }
        if (archetype === 'dungeon') {
          expect(doc.rooms).toHaveLength({ small: 5, medium: 6, large: 8 }[size])
          expect(doc.rooms.some(room => room.purpose === 'corridor')).toBe(true)
        }
        if (archetype === 'interior') expect(doc.rooms).toHaveLength({ small: 4, medium: 5, large: 6 }[size])
        if (archetype === 'interior' || (archetype === 'dungeon' && !legacyPacks.some(id => id === packId))) {
          expect(doc.walls.some(w => w.roomIds.length === 1 && w.openings.some(o => o.kind === 'window'))).toBe(true)
        }
        if (archetype !== 'dungeon') {
          const flat = packId === 'cyberpunk-industrial' || packId === 'modern-urban'
          expect(flat ? ['flat'] : ['gable', 'hip']).toContain(doc.buildings[0].roof.style)
          expect(doc.buildings[0].roof.pitchDeg).toBe(flat ? 0 : 32)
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
