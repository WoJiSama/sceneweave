import { expect, it } from 'vitest'
import { computeClearanceWarnings, filterWorldForAudience, pointInPolygonMm, WorldStore, type WorldDocumentV2 } from '@sceneweave/core'
import { exportProjectArchiveV2, importProjectArchiveV2 } from '@sceneweave/storage'
import { townPavingMm } from '@sceneweave/terrain'
import { generateProceduralWorld, type GeneratorSize } from './index.js'
import { propFootprint } from './prop-fill-clearance.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

function districtLayout(world: WorldDocumentV2) {
  return {
    floors: world.floors, terrainAreas: world.terrainAreas, paths: world.paths,
    buildings: world.buildings.map(({ id, roomIds }) => ({ id, roomIds })),
    rooms: world.rooms.map(({ id, polygonMm, buildingId }) => ({ id, polygonMm, buildingId })),
    walls: world.walls.map(({ openings: _openings, ...wall }) => wall),
  }
}

const cases = [
  ['fantasy-medieval', 'small', 42],
  ['fantasy-medieval', 'medium', 718],
  ['fantasy-medieval', 'large', 716],
  ['fairytale-riverside', 'medium', 852],
  ['modern-urban', 'small', 77],
  ['modern-urban', 'large', 718],
] as const satisfies readonly [string, GeneratorSize, number][]

it.each(['fantasy-medieval', 'fairytale-riverside', 'modern-urban'] as const)('paves the %s riverside approaches without overlapping the street', packId => {
  const world = generateProceduralWorld({ archetype: 'street', packId, size: 'medium', seed: 852, streetLayout: 'terraced', depth: 'detailed' })
  const view = filterWorldForAudience(world, 'player')
  const roads = view.paths.filter(p => p.kind === 'road')
  const through = roads.filter(p => !p.id.startsWith('porch-'))
  const doors = roads.filter(p => p.id.startsWith('porch-'))
  expect(doors).toHaveLength(view.rooms.length)
  expect(new Set(through.map(p => p.material))).toEqual(new Set([packId === 'modern-urban' ? 'path-gravel' : 'path-cobble']))
  expect(doors.every(p => p.material === 'path-cobble')).toBe(true)
  const plan = townPavingMm(view)!
  expect(plan.surfaces).toHaveLength(packId === 'modern-urban' ? 2 : 1)
  expect(roads.every(p => plan.pieces.get(p)?.length)).toBe(true)
  const area = (polygons: typeof plan.footprint) => polygons.flat().reduce((sum, ring) =>
    sum + ring.slice(1).reduce((a, [x, y], i) => a + (ring[i][0] * y - x * ring[i][1]) / 2, 0), 0)
  // Each selectable piece covers its share of exactly one union, holes included.
  expect([...plan.pieces.values()].reduce((a, poly) => a + area(poly), 0)).toBeCloseTo(area(plan.footprint), 1)
  expect(plan.surfaces.reduce((a, s) => a + area(s.polygons), 0)).toBeCloseTo(area(plan.footprint), 1)
})

it.each(cases)('preserves %s %s street geometry and layers in detail (seed %i)', (packId, size, seed) => {
  const options = { archetype: 'street', packId, size, seed } as const
  const basic = generateProceduralWorld({ ...options, depth: 'basic' })
  const standard = generateProceduralWorld({ ...options, depth: 'standard' })
  const detailed = generateProceduralWorld({ ...options, depth: 'detailed' })
  expect(standard).toEqual(generateProceduralWorld(options))
  expect(detailed).toEqual(generateProceduralWorld({ ...options, depth: 'detailed' }))
  expect(districtLayout(basic)).toEqual(districtLayout(standard))
  expect(districtLayout(detailed)).toEqual(districtLayout(standard))
  expect(basic.props).toEqual([])
  expect(basic.lights).toEqual([])
  expect(basic.walls.flatMap(wall => wall.openings)).toEqual([])
  expect(basic.buildings.every(building => building.roof.style === 'none' && !building.facade)).toBe(true)
  expect(standard.buildings.some(building => !!building.facade)).toBe(true)
  const doorCount = standard.walls.flatMap(wall => wall.openings).filter(opening => opening.kind === 'door').length
  expect(doorCount).toBeGreaterThan(0)
  expect(standard.props.some(prop => prop.layer === 'canopy')).toBe(true)
  expect(detailed.walls).toEqual(standard.walls)
  expect(detailed.props.slice(0, standard.props.length)).toEqual(standard.props)
  const furnishings = detailed.props.slice(standard.props.length)
  expect(furnishings.length).toBeGreaterThan(detailed.rooms.length * 1.5)
  expect(new Set(furnishings.map(prop => prop.category)).size).toBeGreaterThan(3)
  expect(detailed.lights.slice(standard.lights.length).map(light => light.roomId)).toEqual(detailed.rooms.map(room => room.id))
  expect(computeClearanceWarnings(filterWorldForAudience(detailed, 'player'))).toEqual([])

  for (const room of detailed.rooms) {
    const props = furnishings.filter(prop => prop.roomId === room.id)
    expect(props.some(prop => ['bed', 'counter-kitchen', 'watch-table'].includes(prop.category))).toBe(true)
    if (room.mapLabel?.landmark) {
      expect(props.some(prop => prop.category === 'counter-kitchen')).toBe(true)
      expect(props.some(prop => prop.category === 'bed')).toBe(false)
    }
    const walls = detailed.walls.filter(wall => wall.roomIds.includes(room.id))
    const windows = walls.flatMap(wall => {
      const dx = wall.endMm.x - wall.startMm.x, dy = wall.endMm.y - wall.startMm.y
      const length = Math.hypot(dx, dy)
      const at = (s: number) => ({ x: wall.startMm.x + dx * s / length, y: wall.startMm.y + dy * s / length })
      return wall.openings.filter(opening => opening.kind === 'window').map(({ centerOffsetMm, widthMm, sillMm }) => ({
        sillMm, edge: streetFootprint([at(centerOffsetMm - widthMm / 2), at(centerOffsetMm + widthMm / 2)]),
      }))
    })
    const front = walls.find(wall => wall.openings.some(opening => opening.kind === 'door'))!
    const door = front.openings.find(opening => opening.kind === 'door')!
    const [a, b, , back] = room.polygonMm
    const dx = b.x - a.x, dy = b.y - a.y
    const depth = Math.hypot(back.x - a.x, back.y - a.y)
    const along = door.centerOffsetMm / Math.hypot(dx, dy)
    const passage = propFootprint({ x: a.x + dx * along + (back.x - a.x) / 2, y: a.y + dy * along + (back.y - a.y) / 2 },
      door.widthMm, depth, Math.atan2(dy, dx) * 180 / Math.PI)
    for (const prop of props) {
      const { width, depth } = prop.sizeMm
      const shape = propFootprint(prop.positionMm, width, depth, prop.rotationDeg)
      expect(prop.visibility).toBe(room.visibility)
      expect(shape.points.every(point => pointInPolygonMm(point, room.polygonMm))).toBe(true)
      expect(streetFootprintsOverlap(shape, passage)).toBe(false)
      expect(windows.some(({ edge, sillMm }) =>
        streetFootprintsOverlap(shape, edge, prop.sizeMm.height >= sillMm ? 480 : 250))).toBe(false)
    }
  }
})

it('preserves interior furnishing and lighting through editing and the project archive', () => {
  const world = generateProceduralWorld({ archetype: 'street', size: 'small', seed: 42, depth: 'detailed' })
  const tableware = world.props.find(prop => prop.category === 'tableware')!
  expect(tableware.elevationMm).toBeGreaterThan(0)
  const store = new WorldStore(world)
  expect(store.updateProp(tableware.id, { name: '青瓷杯盘' })).toBe(true)
  const edited = store.getSnapshot()
  expect(importProjectArchiveV2(exportProjectArchiveV2(edited))).toEqual(edited)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toEqual(world)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toEqual(edited)

  const roomId = tableware.roomId
  expect(world.lights.some(light => light.roomId === roomId)).toBe(true)
  const player = filterWorldForAudience({ ...world, rooms: world.rooms.map(room =>
    room.id === roomId ? { ...room, visibility: 'gm' } : room) }, 'player')
  expect(player.props.some(prop => prop.roomId === roomId)).toBe(false)
  expect(player.lights.some(light => light.roomId === roomId)).toBe(false)
  expect(player.walls.flatMap(wall => wall.openings).every(opening => !opening.secret || opening.revealed)).toBe(true)
})
