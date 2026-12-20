import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from '../audience.js'
import { WorldStore } from '../commands.js'
import { measureFluidBridgeDeckMm } from '../fluid-bridge.js'
import { createBlankWorld } from '../starter-scenes.js'
import type { PathV2, PropV2, TerrainAreaV2, WallV2 } from '../world.js'

const floorId = 'ground'
const plant = (id: string, x: number, y: number, patch: Partial<PropV2> = {}): PropV2 => ({
  id, floorId, name: id, category: 'grass-tuft', elevationMm: 0, rotationDeg: 0, layer: 'ground',
  visibility: 'public', positionMm: { x, y }, sizeMm: { width: 360, depth: 220, height: 135 }, ...patch,
})
const rect = (x: number, y: number, w: number, h: number) =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const stone: WallV2 = { id: 'wall', floorId, roomIds: [], style: 'ruins-stone',
  elevationMm: 0, thicknessMm: 200, heightMm: 2700, startMm: { x: 1800, y: 2000 }, endMm: { x: 12500, y: 2000 },
  openings: [], blocksSight: true, blocksMovement: true }
const path: PathV2 = { id: 'path', floorId, kind: 'road', material: 'path-gravel', elevationMm: 0, widthMm: 1600,
  centerlineMm: [{ x: 2500, y: 5000 }, { x: 12500, y: 5000 }], visibility: 'public' }
const pond = (id: string, x: number, y: number, width: number, height: number): TerrainAreaV2 => ({
  id, floorId, kind: 'water', visibility: 'public', priority: 1, elevationMm: -500,
  polygonMm: rect(x, y, width, height), material: 'water-stream',
})
const world = (...props: PropV2[]) => ({
  ...createBlankWorld({ theme: 'outdoor' }), props, relations: { enabled: true }, paths: [path], walls: [stone],
})

describe('non-destructive planting contacts', () => {
  it('replaces only touching plants on exposed stone, follows either side and restores the source on removal', () => {
    const doc = world(plant('grass', 2450, 2140), plant('shrub', 4500, 1820, { category: 'shrub' }),
      plant('away', 7000, 2700), plant('above', 8000, 2180, { elevationMm: 3000 }))
    const original = JSON.stringify(doc)
    const view = filterWorldForAudience(doc, 'gm')
    expect(view.props[0]).toMatchObject({ growth: 'moss', rotationDeg: 0, positionMm: { x: 2450, y: 2164 } })
    expect(view.props[1]).toMatchObject({ growth: 'vine', rotationDeg: 180, positionMm: { x: 4500, y: 1853 } })
    expect(view.props.slice(2)).toEqual(doc.props.slice(2))
    expect(JSON.stringify(doc)).toBe(original)
    expect(filterWorldForAudience({ ...doc, walls: [] }, 'gm').props).toEqual(doc.props)
    expect(filterWorldForAudience({ ...doc, walls: [{ ...stone, style: 'timber-cabin' }] }, 'gm').props).toEqual(doc.props.slice(2))
    const store = new WorldStore(doc)
    expect(store.setWorldRelations({ autoVegetation: false })).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'gm').props).toEqual(doc.props)
    expect(store.undo()).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'gm').props).toEqual(view.props)
  })

  it('checks rotated footprints, bridge clearances and physical pier positions independently', () => {
    const bridge = { ...path, kind: 'bridge' as const }
    const deck = measureFluidBridgeDeckMm(bridge, () => 0)!
    const { centerMm: c, widthMm } = deck.piers[0]
    const doc = world(plant('low', 7500, 5000), plant('tall', 7500, 5000, { sizeMm: { width: 220, depth: 210, height: 830 } }),
      plant('edge', 4100, 5950, { rotationDeg: 90 }), plant('clear', 5100, 5950),
      plant('foot', Math.round(c.x), Math.round(c.y - widthMm / 2 - 45)))
    expect(filterWorldForAudience(doc, 'gm').props.map(p => p.id)).toEqual(['clear'])
    const view = filterWorldForAudience({ ...doc, paths: [bridge] }, 'gm')
    expect(view.props.find(p => p.id === 'low')?.growth).toBeUndefined()
    expect(view.props.some(p => p.id === 'low')).toBe(true)
    expect(view.props.some(p => p.id === 'tall')).toBe(false)
    expect(view.props.find(p => p.id === 'foot')?.growth).toBe('moss')
  })

  it('respects island holes, explicit exclusions, private water and the original game pieces', () => {
    const source = world(plant('island', 6500, 10500), plant('submerged', 6500, 8300),
      plant('marked', 6700, 8300, { autoVegetation: false }), plant('token', 6650, 8200, {
        token: { footprint: { mode: 'cells', columns: 1, rows: 1 } },
      }), plant('hand', 8200, 5000, { nameOrigin: 'custom' }), plant('model', 7150, 5000, { modelAssetId: 'asset' }),
      plant('indoor', 5350, 5000, { roomId: 'indoor' }), plant('hand-tree', 4000, 5000, { category: 'pine-tree' }),
      plant('generated', 3700, 5000, { category: 'pine-tree', modelSeed: 0 }))
    const areas = [pond('n', 4000, 8000, 5000, 1300), pond('s', 4000, 11900, 5000, 1300),
      pond('e', 7700, 9300, 1300, 2600), pond('w', 4000, 9300, 1300, 2600)]
    const doc = { ...source, terrainAreas: areas }
    const first = filterWorldForAudience(doc, 'gm')
    expect(first.props.map(p => p.id)).toEqual(['island', 'marked', 'token', 'hand', 'model', 'indoor', 'hand-tree'])
    expect(filterWorldForAudience({ ...doc, terrainAreas: areas.toReversed() }, 'gm').props).toEqual(first.props)
    const secret = { ...doc, terrainAreas: [...areas, { ...pond('secret', 5800, 9850, 1600, 1500), visibility: 'gm' as const }] }
    expect(filterWorldForAudience(secret, 'gm').props.some(p => p.id === 'island')).toBe(false)
    expect(filterWorldForAudience(secret, 'player')).toEqual(filterWorldForAudience(doc, 'player'))
  })

  it('keeps hanging growth away from doors and opaque masks, and takes elevations from the visible floor', () => {
    const doc = world(plant('threshold', 3150, 2150), plant('covered', 5700, 2300))
    const store = new WorldStore(doc)
    expect(store.addOpening(stone.id, { kind: 'door', centerOffsetMm: 1350, widthMm: 900 })).toBeTruthy()
    const live = store.getSnapshot()
    const view = filterWorldForAudience(live, 'gm')
    expect(view.props.map(p => p.id)).toEqual(['covered'])
    expect(view.props[0].growth).toBe('moss')
    const privacyMasks = [{ id: 'mask', floorId, polygonMm: rect(5000, 1600, 1200, 580), preservePublicRooms: false }]
    expect(filterWorldForAudience({ ...live, privacyMasks }, 'player').props[0].growth).toBeUndefined()
    expect(filterWorldForAudience({ ...live, walls: [{ ...stone, floorId: 'upper' }] }, 'gm').props).toEqual(live.props)
  })

  it('keeps public vegetation stable when geometry changes behind the same privacy mask', () => {
    const mask = { id: 'cloak', floorId, polygonMm: rect(4100, 2500, 10000, 6000), preservePublicRooms: false }
    const base = world(plant('grass', 4050, 3900, { sizeMm: { width: 520, depth: 420, height: 180 } }))
    const playerGrass = (doc: typeof base) => {
      const view = filterWorldForAudience({ ...doc, privacyMasks: [mask] }, 'player')
      const result = view.props.find(prop => prop.id === 'grass')
      return result && { id: result.id, positionMm: result.positionMm, growth: result.growth, elevationMm: result.elevationMm }
    }
    const water = (x: number): TerrainAreaV2 => ({
      id: 'water', floorId, kind: 'water', visibility: 'public', priority: 1, elevationMm: -300,
      polygonMm: [{ x, y: 3300 }, { x: 9500, y: 3300 }, { x: 9500, y: 7400 }, { x: 5500, y: 7400 }, { x: 5500, y: 5000 }, { x, y: 5000 }],
      material: 'water-stream',
    })
    const road = (x: number): PathV2 => ({ ...path, id: 'road', widthMm: 1000, centerlineMm: [{ x: x + 500, y: 3000 }, { x: x + 500, y: 5500 }] })
    const wall = (x: number): WallV2 => ({ ...stone, id: 'wall', startMm: { x: x + 100, y: 3000 }, endMm: { x: x + 100, y: 5500 }, thicknessMm: 200, heightMm: 2500 })
    for (const [left, right] of [[4200, 5000]] as const) {
      expect(playerGrass({ ...base, terrainAreas: [water(left)] })).toEqual(playerGrass({ ...base, terrainAreas: [water(right)] }))
      expect(playerGrass({ ...base, paths: [road(left)] })).toEqual(playerGrass({ ...base, paths: [road(right)] }))
      expect(playerGrass({ ...base, walls: [wall(left)] })).toEqual(playerGrass({ ...base, walls: [wall(right)] }))
    }
  })
})
