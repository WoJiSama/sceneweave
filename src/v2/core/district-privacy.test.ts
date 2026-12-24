import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience } from './audience.js'
import { WorldStore, type CreateDistrictInput } from './commands.js'
import type { DistrictPlanner } from './district.js'
import { createBlankWorld } from './starter-scenes.js'
import { createWorldIdAllocator } from './topology.js'
import { parseWorldBlueprint, propSchema, serializeWorldBlueprint } from './validate.js'
import {
  isTrustedPublicBackdropProp, PUBLIC_BACKDROP_CATEGORIES,
  type PointMm, type PropV2, type TerrainExcavationV2, type WorldDocumentV2,
} from './world.js'

const floorId = 'ground'
const square = (size: number): PointMm[] => [
  { x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size },
]
const positionMm = { x: 1200, y: 1500 }
const glow = { color: '#ffa', radiusMm: 1200, intensity: 1 }
const sightlineSegmentsMm: [PointMm, PointMm][] = [[{ x: -200, y: 0 }, { x: 200, y: 0 }]]
const cave: TerrainExcavationV2 = {
  id: 'cave', floorId, terrainFloorId: floorId, polygonMm: square(4000),
  bottomElevationMm: -2000, clearHeightMm: 5000, visibility: 'gm',
}

function tree(patch: Partial<PropV2> = {}): PropV2 {
  return {
    id: 'pine', floorId, positionMm, name: 'Pine', category: 'pine-tree', nameOrigin: 'generated',
    layer: 'canopy', elevationMm: 0, rotationDeg: 0, sizeMm: { width: 800, depth: 800, height: 1800 },
    visibility: 'public', isDecoration: true, publicBackdrop: true, ...patch,
  }
}

function emptyWorld(): WorldDocumentV2 {
  return { ...createBlankWorld({ widthMm: 4000, heightMm: 4000 }), terrainAreas: [] }
}

function forest(): CreateDistrictInput {
  return {
    ground: { floorId, polygonMm: square(6000), material: 'ground-grass' },
    district: { kind: 'forest', seed: 17, density: 60, side: 'both' },
  }
}

// A deterministic injected planner keeps the core tests independent of generator packages.
const planForest: DistrictPlanner = (doc, edit, reserved) => {
  const area = doc.terrainAreas.find(a => a.id === edit.areaId)!
  const prior = doc.districts?.find(d => d.areaId === edit.areaId)
  const existing = prior?.members.find(m => m.slot === 'tree:0:0')?.entityId
  const id = existing ?? createWorldIdAllocator(doc, reserved)('prop')
  const { areaId, kind, seed, density, side } = edit
  const nextDistrict = {
    areaId, floorId: area.floorId, kind, seed, density, side, anchorMm: prior?.anchorMm ?? area.polygonMm[0],
    members: prior?.members.length ? prior.members : [{ slot: 'tree:0:0', kind: 'prop' as const, entityId: id }],
  }
  return {
    ...doc,
    props: existing ? doc.props : [...doc.props, tree({ id, floorId: area.floorId, elevationMm: area.elevationMm })],
    districts: prior ? doc.districts!.map(d => d === prior ? nextDistrict : d) : [...doc.districts ?? [], nextDistrict],
  }
}

describe('atomic district creation', () => {
  it('isolates previews and commits the expanded floor, ground, rule and members in one undo step', () => {
    const planner = vi.fn(planForest)
    const store = new WorldStore(emptyWorld(), { districtPlanner: planner, expandFloorBounds: true })
    const before = store.getSnapshot(), input = forest()
    const listener = vi.fn()
    store.subscribe(listener)
    const preview = store.previewCreateDistrict(input)
    const areaId = preview.terrainAreas[0].id
    expect(planner).toHaveBeenCalledTimes(1)
    expect(planner.mock.calls[0][0].floors[0].boundsMm).toEqual({ x: 0, y: 0, width: 6000, height: 6000 })
    expect(planner.mock.calls[0][1]).toEqual({ ...input.district, areaId, polygonMm: input.ground.polygonMm })
    expect(preview.terrainAreas).toMatchObject([{ kind: 'ground', id: areaId, visibility: 'public', material: 'ground-grass' }])
    expect(preview.districts).toMatchObject([{ ...input.district, areaId, members: [{ entityId: preview.props[0].id }] }])
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
    expect(listener).not.toHaveBeenCalled()
    expect(store.createDistrict(input, before)).toBe(true)
    const saved = store.getSnapshot()
    expect(saved).toEqual(preview)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
    expect(store.previewCreateDistrict(input).terrainAreas[0].id).not.toBe(areaId)
    expect(store.createDistrict(input, saved)).toBe(false)
    expect(store.canRedo()).toBe(true)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(saved)
  })

  it('rejects missing planners, bad floors, locked layers and invalid rings before invoking the planner', () => {
    const doc = emptyWorld()
    doc.layers = [{ id: 'locked', name: 'Locked', order: 0, locked: true, visible: true }]
    const store = new WorldStore(doc), before = store.getSnapshot()
    expect(store.createDistrict(forest())).toBe(false)
    expect(() => store.previewCreateDistrict(forest())).toThrow(/规划器/)
    const planner = vi.fn(planForest)
    store.bindDistrictPlanner(planner)
    const [a, b, c, d] = square(3000)
    for (const patch of [
      { floorId: 'missing' }, { layerId: 'locked' }, { polygonMm: [a, c, d, b] },
      { polygonMm: [a, b] }, { polygonMm: [a, { x: 12.5, y: 5 }, c, d] },
    ]) {
      const input = forest()
      expect(store.createDistrict({ ...input, ground: { ...input.ground, ...patch } })).toBe(false)
    }
    expect(planner).not.toHaveBeenCalled()
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })

  it('rolls back planner errors, missing bindings, indirect layer edits and invalid generated content without consuming IDs', () => {
    const doc = emptyWorld()
    doc.layers = [{ id: 'locked', name: 'Locked', order: 0, locked: true, visible: true }]
    doc.props = [tree({ layerId: 'locked' })]
    const store = new WorldStore(doc, { districtPlanner: planForest, expandFloorBounds: true })
    const before = store.getSnapshot()
    const expected = store.previewCreateDistrict(forest())
    const failures: DistrictPlanner[] = [
      () => { throw new Error('规划失败') },
      withGround => withGround,
      (...args) => {
        const plan = planForest(...args)
        return { ...plan, props: plan.props.slice(1) }
      },
      (...args) => {
        const plan = planForest(...args)
        return { ...plan, props: plan.props.with(1, { ...plan.props[1], glow }) }
      },
    ]
    for (const planner of failures) {
      const unbind = store.bindDistrictPlanner(planner)
      expect(() => store.previewCreateDistrict(forest())).toThrow()
      expect(store.createDistrict(forest())).toBe(false)
      expect(store.getSnapshot()).toBe(before)
      expect(store.canUndo()).toBe(false)
      unbind()
    }
    expect(store.createDistrict(forest())).toBe(true)
    expect(store.getSnapshot()).toEqual(expected)
  })

  it('uses the normal floating ground support unless suppressed, and leaves an existing patch unchanged', () => {
    const doc = emptyWorld()
    doc.floors[0].terrainDomain = 'patches'
    const store = new WorldStore(doc, { districtPlanner: planForest })
    const input = forest()
    expect(store.previewCreateDistrict(input).terrainAreas[0].groundSupport).toEqual({ mode: 'auto', shell: 'contour' })
    input.ground.suppressFloatingShell = true
    expect(store.createDistrict(input)).toBe(true)
    const created = store.getSnapshot()
    expect(created.terrainAreas[0]).not.toHaveProperty('groundSupport')
    expect(created.terrainAreas[0]).not.toHaveProperty('suppressFloatingShell')
    expect(created.props[0].spaceId).toBe(created.terrainAreas[0].id)
    const existing = new WorldStore({ ...doc, terrainAreas: created.terrainAreas }, { districtPlanner: planForest })
    expect(existing.createDistrict({ ...input.district, areaId: created.terrainAreas[0].id })).toBe(true)
    expect(existing.getSnapshot().terrainAreas).toEqual(created.terrainAreas)
  })

  it('applies an explicit surface or cave site to both new ground and generated members', () => {
    const doc = emptyWorld()
    doc.excavations = [{ ...cave, visibility: 'public', polygonMm: square(8000) }]
    const store = new WorldStore(doc, { districtPlanner: planForest })
    const surface = store.previewCreateDistrict({ ...forest(), site: null })
    for (const item of [...surface.terrainAreas, ...surface.props]) {
      expect(item.spaceId).toBeUndefined()
      expect(item.elevationMm).toBe(0)
    }
    expect(store.createDistrict({ ...forest(), site: cave.id })).toBe(true)
    const saved = store.getSnapshot()
    for (const item of [...saved.terrainAreas, ...saved.props]) {
      expect(item.spaceId).toBe(cave.id)
      expect(item.elevationMm).toBe(cave.bottomElevationMm)
    }
  })

  it('keeps the new patch and its public scenery above a private cave covering the entire district', () => {
    const doc = emptyWorld()
    doc.floors[0].terrainDomain = 'patches'
    doc.excavations = [{ ...cave, polygonMm: square(8000) }]
    const store = new WorldStore(doc, { districtPlanner: planForest })
    expect(store.createDistrict(forest())).toBe(true)
    const player = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(player.terrainAreas).toHaveLength(1)
    expect(player.terrainAreas[0].spaceId).toBeUndefined()
    expect(player.props).toMatchObject([{ spaceId: player.terrainAreas[0].id, elevationMm: 0 }])
  })
})

describe('trusted public backdrop validation', () => {
  it('round-trips only explicit public scenery and leaves legacy decorations unmarked', () => {
    const doc = emptyWorld()
    expect(PUBLIC_BACKDROP_CATEGORIES).toEqual([
      'pine-tree', 'broadleaf-tree', 'willow-tree', 'dead-tree', 'shrub', 'fern', 'grass-tuft', 'flower-patch', 'fallen-log',
    ])
    doc.props = PUBLIC_BACKDROP_CATEGORIES.map(category => tree({ id: category, category }))
    doc.props[0].nameOrigin = 'catalog'
    delete doc.props[1].nameOrigin
    const legacy = tree({ id: 'legacy', nameOrigin: 'custom' })
    delete legacy.publicBackdrop
    const saved = parseWorldBlueprint(serializeWorldBlueprint({ ...doc, props: [...doc.props, legacy] }))
    expect(saved.props.slice(0, -1).every(isTrustedPublicBackdropProp)).toBe(true)
    expect(saved.props.at(-1)).not.toHaveProperty('publicBackdrop')
    expect(isTrustedPublicBackdropProp(legacy)).toBe(false)
  })

  it('accepts the full scenery list as live members without relaxing ordinary tree slots', () => {
    const input = forest()
    const doc = planForest(createBlankWorld(), { areaId: 'base-ground', ...input.district }, new Set<string>())
    for (const category of PUBLIC_BACKDROP_CATEGORIES) {
      doc.props[0].category = category
      expect(parseWorldBlueprint(doc).props[0].category).toBe(category)
    }
    doc.props[0].category = 'willow-tree'
    delete doc.props[0].publicBackdrop
    expect(() => parseWorldBlueprint(doc)).toThrow(/Invalid district member/)
  })

  it.each([
    { publicBackdrop: false }, { category: 'crate' }, { visibility: 'gm' }, { isDecoration: false },
    { isDecoration: undefined }, { nameOrigin: 'user' }, { nameOrigin: 'custom' }, { roomId: 'room' },
    { token: { footprint: { mode: 'cells', columns: 1, rows: 1 } } }, { modelAssetId: 'model' },
    { textureAssetId: 'image' }, { sideTextureAssetId: 'image' }, { glow }, { moduleKind: 'lamp' },
    { sightlineSegmentsMm }, { sightlineSegmentsMm: [] }, { extras: {} },
  ])('rejects an unsafe backdrop %j in both prop and blueprint schemas', patch => {
    const prop = { ...tree(), ...patch }
    expect(propSchema.safeParse(prop).success).toBe(false)
    expect(() => parseWorldBlueprint({ ...emptyWorld(), props: [prop] })).toThrow()
  })

  it('checks the entire space chain even when a command reuses a previously validated prop', () => {
    const doc = createBlankWorld()
    doc.excavations = [cave]
    doc.props = [tree({ spaceId: cave.id })]
    expect(() => parseWorldBlueprint(doc)).toThrow(/私密空间/)
    doc.excavations = [{ ...cave, visibility: 'public', spaceId: 'base-ground' }]
    const store = new WorldStore(doc), before = store.getSnapshot()
    expect(store.updateExcavation(cave.id, { visibility: 'gm' })).toBe(false)
    expect(store.updateTerrainArea('base-ground', { visibility: 'gm' })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })
})

function overSecretRoom(): WorldDocumentV2 {
  const doc = emptyWorld()
  doc.rooms = [{
    id: 'vault', floorId, visibility: 'gm', elevationMm: 0, name: 'Secret', purpose: 'vault',
    floorMaterial: 'stone-floor', polygonMm: square(3000),
  }]
  doc.props = [tree()]
  return doc
}

describe('public backdrop edits and player projection', () => {
  it('keeps the same public tree over a secret room and hides ordinary occupants, lights, labels and their media', () => {
    const doc = overSecretRoom()
    const baseline = filterWorldForAudience({ ...doc, rooms: [] }, 'player')
    doc.assets = { image: { id: 'image', mimeType: 'image/png' } }
    doc.props.push(tree({ id: 'ordinary', publicBackdrop: undefined }),
      tree({ id: 'furniture', category: 'stool', publicBackdrop: undefined, roomId: 'vault', textureAssetId: 'image' }))
    doc.lights = [{ ...glow, id: 'hidden-light', floorId, positionMm, visibility: 'public', elevationMm: 0 }]
    doc.notes = [{ id: 'hidden-note', floorId, positionMm, visibility: 'public', kind: 'label', text: 'Secret' }]
    const player = filterWorldForAudience(parseWorldBlueprint(doc), 'player')
    expect(player.props.map(p => p.id)).toEqual(['pine'])
    expect(player).toEqual(baseline)
    // In GM view, trusted public backdrops over a secret room are suppressed for clarity without editing doc.props.
    expect(filterWorldForAudience(doc, 'gm').props.map(p => p.id)).toEqual(['ordinary', 'furniture'])
    expect(doc.props).toHaveLength(3)
    // Even a caller bypassing the parser cannot obtain the exemption with an unsafe flag.
    doc.props = [tree({ extras: { secret: true } }), tree({ id: 'custom', nameOrigin: 'custom' })]
    doc.lights = [{ ...tree(), ...doc.lights[0] }]
    doc.notes = [{ ...tree(), ...doc.notes[0] }]
    expect(filterWorldForAudience(doc, 'player')).toMatchObject({ props: [], lights: [], notes: [] })
  })

  it('respects both opaque floor masks and the elevation range of explicit volumes', () => {
    const doc = overSecretRoom()
    const mask = { id: 'mask', floorId, polygonMm: square(2500), preservePublicRooms: false }
    doc.privacyMasks = [mask]
    expect(filterWorldForAudience(doc, 'player').props).toEqual([])
    expect(filterWorldForAudience(doc, 'gm').props).toEqual([])
    doc.rooms = []
    expect(filterWorldForAudience(doc, 'gm').props).toHaveLength(1)
    doc.privacyMasks = [{ ...mask, bottomElevationMm: -250, topElevationMm: 500 }]
    doc.props.push(tree({ id: 'above', elevationMm: 600 }))
    expect(filterWorldForAudience(doc, 'player').props.map(p => p.id)).toEqual(['above'])
  })

  it('skips private caves for generated scenery while retaining ordinary cave ownership', () => {
    const doc = emptyWorld()
    doc.excavations = [cave]
    const store = new WorldStore(doc, { districtPlanner: planForest })
    expect(store.createDistrict(forest())).toBe(true)
    const generated = store.getSnapshot().props[0]
    expect(generated.spaceId).toBeUndefined()
    expect(generated.elevationMm).toBe(0)
    expect(store.addProp(tree({ id: 'ordinary', publicBackdrop: undefined }))).toBe('ordinary')
    expect(store.getSnapshot().props[1]).toMatchObject({ spaceId: cave.id, elevationMm: cave.bottomElevationMm })
    expect(store.updateProp('ordinary', { publicBackdrop: true })).toBe(false)
    expect(store.addProp(tree(), undefined, cave.id)).toBeNull()
    expect(filterWorldForAudience(store.getSnapshot(), 'player').props).toEqual([generated])
  })

  const edits: Parameters<WorldStore['updateProp']>[1][] = [
    { name: 'Hidden entrance' }, { nameOrigin: 'user' }, { glow }, { sightlineSegmentsMm },
    { visibility: 'gm' }, { isDecoration: false }, { modelAssetId: 'model' }, { textureAssetId: 'image' },
    { roomId: 'vault' }, { category: 'crate' },
  ]
  it.each(edits)('downgrades an edited backdrop %j and restores full privacy in the same snapshot', patch => {
    const store = new WorldStore(overSecretRoom()), before = store.getSnapshot()
    expect(store.updateProp('pine', patch)).toBe(true)
    const saved = store.getSnapshot()
    expect(saved.props[0]).not.toHaveProperty('publicBackdrop')
    expect(saved.props[0]).toMatchObject(patch.nameOrigin === 'user' ? { nameOrigin: 'custom' } : patch)
    expect(filterWorldForAudience(saved, 'player').props).toEqual([])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })

  it('retains trust for a transform and removes it when using the dedicated sightline command', () => {
    const store = new WorldStore(overSecretRoom())
    expect(store.updateProp('pine', { rotationDeg: 25 })).toBe(true)
    expect(store.getSnapshot().props[0].publicBackdrop).toBe(true)
    expect(store.setPropSightlines('pine', sightlineSegmentsMm)).toBe(true)
    expect(store.getSnapshot().props[0]).not.toHaveProperty('publicBackdrop')
    expect(filterWorldForAudience(store.getSnapshot(), 'player').props).toEqual([])
  })
})
