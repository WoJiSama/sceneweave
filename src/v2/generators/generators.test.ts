/// <reference types="vitest/importMeta" />
import { filterWorldForAudience, pointInPolygonMm } from '../core/audience.js'
import { computeClearanceWarnings, distancePointToSegmentMm, wallLengthMm } from '../core/topology.js'
import { parseWorldBlueprint } from '../core/validate.js'
import type { PointMm, WorldDocumentV2 } from '../core/world.js'
import { GENERATOR_PRESETS, generateProceduralWorld } from './index.js'
import type { GeneratorArchetype, GeneratorSize } from './index.js'
import { createSeededRng } from './rng.js'

const { describe, expect, it } = import.meta.vitest!
const sizes: GeneratorSize[] = ['small', 'medium', 'large']
const packs = ['fantasy-medieval', 'cyberpunk-industrial']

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

function verifyPrivacy(doc: WorldDocumentV2) {
  const hidden = doc.rooms.filter(room => room.visibility === 'gm')
  expect(hidden).toHaveLength(1)
  const [vault] = hidden
  const shared = doc.walls.filter(wall => wall.roomIds.length === 2 && wall.roomIds.includes(vault.id))
  expect(shared).toHaveLength(1)
  expect(shared[0].openings).toMatchObject([{ kind: 'door', secret: true, revealed: false }])
  const privateContents = [...doc.props, ...doc.notes, ...doc.lights].filter(e => e.visibility === 'gm')
  expect(doc.notes.some(n => n.visibility === 'gm' && n.kind === 'clue')).toBe(true)
  expect(doc.props.some(p => p.visibility === 'gm' && p.roomId === vault.id)).toBe(true)
  expect(doc.lights.some(l => l.visibility === 'gm' && l.roomId === vault.id)).toBe(true)
  expect(privateContents.every(e => pointInPolygonMm(e.positionMm, vault.polygonMm))).toBe(true)
  expect(doc.privacyMasks).toMatchObject([{ polygonMm: vault.polygonMm, preservePublicRooms: true }])
  const player = filterWorldForAudience(doc, 'player')
  expect(player.rooms).toEqual(doc.rooms.filter(room => room.visibility === 'public'))
  expect([...player.props, ...player.lights, ...player.notes].every(e => e.visibility === 'public')).toBe(true)
  expect(player.walls.flatMap(w => w.openings).some(o => o.secret && !o.revealed)).toBe(false)
  expect(player.walls.find(w => w.id === shared[0].id)).toMatchObject({ openings: [] })
  const serialized = JSON.stringify(player)
  for (const id of [vault.id, shared[0].openings[0].id, doc.privacyMasks[0].id, ...privateContents.map(e => e.id)]) {
    expect(serialized).not.toContain(JSON.stringify(id))
  }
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
        const doc = generateProceduralWorld({ archetype: preset.archetype, packId, size, seed: 716 })
        expect(parseWorldBlueprint(JSON.stringify(doc))).toEqual(doc)
        expect(doc.name).toBe(preset.defaultName)
        expect(doc.packId).toBe(packId)
        if (packId === 'cyberpunk-industrial') expect(doc.environment).toMatchObject({ timeOfDay: 'night', weather: 'rain' })
        if (preset.archetype === 'wilderness') verifyWilderness(doc, size)
        else verifyRooms(doc)
        if (preset.archetype === 'dungeon') {
          expect(doc.rooms).toHaveLength({ small: 5, medium: 6, large: 8 }[size])
          expect(doc.rooms.some(room => room.purpose === 'corridor')).toBe(true)
          verifyPrivacy(doc)
        }
        if (preset.archetype === 'interior') {
          expect(doc.rooms).toHaveLength({ small: 3, medium: 4, large: 5 }[size])
          expect(doc.walls.some(w => w.roomIds.length === 1 && w.openings.some(o => o.kind === 'window'))).toBe(true)
        }
        if (doc.buildings.length && preset.archetype !== 'dungeon') {
          expect(packId === 'cyberpunk-industrial' ? ['flat'] : ['gable', 'hip']).toContain(doc.buildings[0].roof.style)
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
    expect(hidden.rooms.length).toBe(open.rooms.length + 1)
    expect(open.privacyMasks).toEqual([])
    expect(open.rooms.every(room => room.visibility === 'public')).toBe(true)
    expect(open.walls.flatMap(w => w.openings).every(o => !o.secret)).toBe(true)
  }
})

it('uses the fantasy profile for custom packs and honors environment and name overrides', () => {
  const archetype: GeneratorArchetype = 'interior'
  const options = { archetype, name: '山口', seed: 100, timeOfDay: 'dawn', weather: 'snow', artStyle2D: 'tea' } as const
  const custom = generateProceduralWorld({ ...options, packId: 'custom' })
  const fantasy = generateProceduralWorld(options)
  expect(custom).toMatchObject({ packId: 'custom', name: '山口', environment: { timeOfDay: 'dawn', weather: 'snow', artStyle2D: 'tea' } })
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
  for (const packId of packs) for (let seed = 0; seed < 20; seed++) {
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
