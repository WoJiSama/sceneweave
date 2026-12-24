import { describe, expect, it, vi } from 'vitest'
import { collectViewPackIds, filterWorldForAudience, pointInPolygonMm } from './audience.js'
import { WorldStore } from './commands.js'
import type { ExporterPlugin, ThemePack3D } from './pack.js'
import { PackRegistry } from './registry.js'
import { sameJsonValue } from './safe-json.js'
import { environmentSchema, parseWorldBlueprint, serializeWorldBlueprint } from './validate.js'
import { ATMOSPHERE_MOODS, defaultWeatheringForPack, LIGHTING_LOOKS, moodEnvironmentPatch, resolveLookStyle, resolveMood, resolveWeathering } from './world.js'
import type { LightV2, OpeningV2, PointMm, PropV2, ResolvedMaskPolygonV2, WallV2, WorldDocumentV2 } from './world.js'

const floorId = 'ground'
it('compares snapshots independently of key order and omitted optional fields while keeping array order', () => {
  const before = { grid: undefined, assets: { paper: { id: 'paper', pixelWidth: undefined } }, rooms: ['inn', 'stable'] }
  expect(sameJsonValue(before, { rooms: ['inn', 'stable'], assets: { paper: { id: 'paper' } } })).toBe(true)
  expect(sameJsonValue(before, { ...before, rooms: ['stable', 'inn'] })).toBe(false)
  expect(sameJsonValue(before, { ...before, grid: null })).toBe(false)
  expect(sameJsonValue(before, { ...before, assets: { paper: { id: 'paper', pixelWidth: 4 } } })).toBe(false)
})

const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

function prop(id: string, x: number, patch: Partial<PropV2> = {}): PropV2 {
  return {
    id, floorId, name: id, category: 'generic', positionMm: { x, y: 700 }, elevationMm: 0, rotationDeg: 0,
    sizeMm: { width: 300, depth: 300, height: 600 }, layer: 'object', visibility: 'public', ...patch,
  }
}

function light(id: string, x: number, patch: Partial<LightV2> = {}): LightV2 {
  return { id, floorId, positionMm: { x, y: 700 }, color: '#fff', radiusMm: 1200, intensity: 1, elevationMm: 700, visibility: 'public', ...patch }
}

function opening(id: string, offset: number, patch: Partial<OpeningV2> = {}): OpeningV2 {
  return {
    id, wallId: 'shared', kind: 'door', centerOffsetMm: offset, widthMm: 400,
    sillMm: 0, heightMm: 2000, state: 'closed', locked: false, secret: false, revealed: false, ...patch,
  }
}

function wall(id: string, roomIds: string[], openings: OpeningV2[] = []): WallV2 {
  return {
    id, floorId, style: 'tavern-masonry', startMm: { x: 4000, y: 0 }, endMm: { x: 4000, y: 4000 },
    thicknessMm: 260, heightMm: 2500, elevationMm: 0, roomIds, blocksSight: true, blocksMovement: true, openings,
  }
}

function world(): WorldDocumentV2 {
  const roof = { style: 'gable', material: 'terracotta', overhangMm: 420, pitchDeg: 33, ridgeAxis: 'auto' } as const
  return {
    format: 'sceneweave-world', schemaVersion: 2, id: 'example', name: 'Example', packId: 'pack',
    environment: { timeOfDay: 'dusk', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 12 },
    floors: [
      { id: floorId, name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: -1000, y: -1000, width: 14000, height: 7000 } },
      { id: 'upper', name: 'Upper', index: 1, elevationMm: 2500, boundsMm: { x: 0, y: 0, width: 0, height: 0 } },
    ],
    buildings: [
      { id: 'inn', floorId, name: 'Inn', roomIds: ['lobby', 'vault'], wallStyle: 'tavern-masonry',
        roof: { ...roof, hasChimney: true, chimneyPositionMm: { x: 4500, y: 2000 } }, visibility: 'public' },
      { id: 'private-building', floorId, name: 'Private', roomIds: ['annex'], wallStyle: 'tavern-masonry', roof, visibility: 'gm' },
    ],
    rooms: [
      { id: 'lobby', floorId, buildingId: 'inn', name: 'Lobby', purpose: 'hall', polygonMm: rect(0, 0, 4000, 4000),
        visibility: 'public', elevationMm: 0, floorMaterial: 'wood-floor', floorTextureAssetId: 'wood' },
      { id: 'vault', floorId, buildingId: 'inn', name: 'Vault', purpose: 'vault', polygonMm: rect(4000, 0, 6800, 4000),
        visibility: 'gm', elevationMm: 0, floorMaterial: 'stone-floor', floorTextureAssetId: 'private-floor' },
      { id: 'annex', floorId, buildingId: 'private-building', name: 'Annex', purpose: 'vault', polygonMm: rect(10000, 0, 12000, 4000),
        visibility: 'gm', elevationMm: 0, floorMaterial: 'basalt-floor' },
    ],
    walls: [
      wall('shared', ['lobby', 'vault'], [opening('ordinary-door', 600), opening('secret-door', 1600, { secret: true, locked: true }),
        opening('found-door', 2600, { secret: true, revealed: true })]),
      wall('vault-wall', ['vault']),
      { ...wall('annex-wall', ['annex']), buildingId: 'private-building' },
      { ...wall('free-wall', []), buildingId: 'private-building' },
    ],
    terrainAreas: [
      { id: 'grass', floorId, kind: 'ground', polygonMm: rect(0, 0, 13000, 5000), priority: 0,
        elevationMm: 0, material: 'ground-grass', visibility: 'public', textureAssetId: 'grass-texture' },
      { id: 'secret-water', floorId, kind: 'water', polygonMm: rect(9000, 0, 10000, 4000), priority: 1,
        elevationMm: -300, material: 'water-stream', visibility: 'gm', textureAssetId: 'private-water' },
    ],
    paths: [{ id: 'secret-road', floorId, kind: 'road', centerlineMm: [{ x: 5000, y: 0 }, { x: 6000, y: 1000 }],
      widthMm: 700, elevationMm: 0, material: 'path-gravel', visibility: 'gm' }],
    props: [prop('visible-prop', 1000, { roomId: 'lobby', textureAssetId: 'art', sideTextureAssetId: 'side', modelAssetId: 'model',
      extras: { privatePackData: 'private data' } }), prop('on-threshold', 4000), prop('private-prop', 1000, { visibility: 'gm' }),
    prop('wrong-room-reference', 1200, { roomId: 'vault', textureAssetId: 'private-prop-art' }),
    prop('inside-vault', 4500, { roomId: 'lobby', textureAssetId: 'private-prop-art' }), prop('unassigned-vault-prop', 5000),
    prop('upstairs', 17000, { floorId: 'upper' })],
    lights: [light('visible-light', 1200), light('private-light', 1200, { visibility: 'gm' }),
      light('inside-vault-light', 5500), light('wrong-room-light', 1500, { roomId: 'vault' })],
    privacyMasks: [
      { id: 'mask-private-name', floorId, polygonMm: rect(-1000, -1000, 6000, 5000), preservePublicRooms: true },
      { id: 'mask-second', floorId, polygonMm: rect(3500, -500, 7500, 4500), preservePublicRooms: false },
    ],
    notes: [
      { id: 'player-note', floorId, positionMm: { x: 1000, y: 1000 }, kind: 'label', text: 'Welcome', visibility: 'public' },
      { id: 'private-note', floorId, positionMm: { x: 5500, y: 1000 }, kind: 'clue', text: 'Vault coordinates', visibility: 'gm' },
    ],
    assets: Object.fromEntries(['wood', 'grass-texture', 'art', 'side', 'model', 'private-floor', 'private-water', 'private-prop-art', 'unused']
      .map(id => [id, { id, mimeType: id === 'model' ? 'model/gltf-binary' : 'image/png' }])),
  }
}

function maskContains(masks: ResolvedMaskPolygonV2[], p: PointMm): boolean {
  return masks.some(mask => pointInPolygonMm(p, mask.outerMm) && !mask.holesMm.some(hole => pointInPolygonMm(p, hole)))
}

describe('audience filtering', () => {
  it('treats vertices, shared edges and closed-ring end points as outside the interior', () => {
    const polygon = rect(0, 0, 200, 200)
    polygon.push(polygon[0])
    expect(pointInPolygonMm({ x: 100, y: 100 }, polygon)).toBe(true)
    expect(pointInPolygonMm({ x: 0, y: 100 }, polygon)).toBe(false)
    expect(pointInPolygonMm({ x: 200, y: 200 }, polygon)).toBe(false)
    expect(pointInPolygonMm({ x: -1, y: 100 }, polygon)).toBe(false)
    expect(pointInPolygonMm({ x: 100, y: 100 }, [...polygon].reverse())).toBe(true)
  })

  it('removes private topology, occupants, extras and unreferenced assets before derivation', () => {
    const doc = world()
    const gm = filterWorldForAudience(doc, 'gm')
    const player = filterWorldForAudience(doc, 'player')

    expect(gm.rooms).toHaveLength(3)
    expect(gm.walls[0].openings).toHaveLength(3)
    expect(gm.props).toHaveLength(6)
    expect(gm.lights).toHaveLength(4)
    expect(gm.notes).toHaveLength(2)
    expect(gm.privacyMasks[0].holesMm).toHaveLength(1)
    expect(player.rooms.map(room => room.id)).toEqual(['lobby'])
    expect(player.buildings).toMatchObject([{ id: 'inn', roomIds: ['lobby'], roof: { hasChimney: false } }])
    expect(player.buildings[0].roof.chimneyPositionMm).toBeUndefined()
    expect(player.walls.map(wall => wall.id)).toEqual(['shared', 'free-wall'])
    expect(player.walls[1].buildingId).toBeUndefined()
    expect(player.walls[0]).toMatchObject({ roomIds: ['lobby'], startMm: doc.walls[0].startMm, endMm: doc.walls[0].endMm })
    expect(player.walls[0].openings.map(opening => opening.id)).toEqual(['ordinary-door', 'found-door'])
    expect(player.props.map(prop => prop.id)).toEqual(['visible-prop', 'on-threshold'])
    expect(player.props[0].extras).toBeUndefined()
    expect(player.lights.map(light => light.id)).toEqual(['visible-light'])
    expect(player.notes.map(note => note.id)).toEqual(['player-note'])
    expect(player.terrainAreas.map(area => area.id)).toEqual(['grass'])
    expect(player.paths).toEqual([])
    expect(Object.keys(player.assets).sort()).toEqual(['art', 'grass-texture', 'model', 'side', 'wood'])
    expect(doc.walls[0].openings).toHaveLength(3)
    expect(doc.props[0].extras).toBeDefined()
  })

  it('unions masks, retains holes for public rooms and covers rooms missing manual masks', () => {
    const doc = world()
    const { privacyMasks } = filterWorldForAudience(doc, 'player')
    expect(privacyMasks).toHaveLength(2)
    expect(privacyMasks[0].holesMm).toHaveLength(1)
    expect(privacyMasks.map(mask => mask.id)).toEqual(['mask:0', 'mask:1'])
    expect(maskContains(privacyMasks, { x: 3750, y: 2000 })).toBe(false)
    expect(maskContains(privacyMasks, { x: 6500, y: 2000 })).toBe(true)
    expect(maskContains(privacyMasks, { x: 11000, y: 2000 })).toBe(true)
    expect(filterWorldForAudience({ ...doc, privacyMasks: [] }, 'player').privacyMasks).toEqual([])
  })

  it('excludes masked token data, assets and lights and labels inside a secret room from player deliveries', () => {
    const doc = world()
    doc.props.push(prop('masked-beast', 8400, { textureAssetId: 'unused',
      token: { footprint: { mode: 'cells', columns: 1, rows: 1 } } }))
    doc.lights.push(light('covered-light', 8400))
    doc.privacyMasks.push({ id: 'cover', floorId, polygonMm: rect(8200, 0, 8700, 1300), preservePublicRooms: false })
    doc.notes.push({ id: 'backup', floorId, positionMm: { x: 5000, y: 700 }, kind: 'label', text: 'Secret stash', visibility: 'public' })
    const hidden = /masked-beast|unused|covered-light|Secret stash/
    expect(JSON.stringify(filterWorldForAudience(doc, 'gm'))).toMatch(hidden)
    expect(JSON.stringify(filterWorldForAudience(doc, 'player'))).not.toMatch(hidden)
    doc.privacyMasks = []
    doc.floors[0].underlay = { assetId: 'wood', boundsMm: doc.floors[0].boundsMm, visibility: 'public', opacity: 1 }
    const covered = filterWorldForAudience(doc, 'player')
    expect(maskContains(covered.privacyMasks, { x: 5000, y: 700 })).toBe(true)
    expect(covered.notes.map(note => note.text)).not.toContain('Secret stash')
  })

  it('does not expose pack IDs carried only by a hidden room, its occupant or its shared wall', () => {
    const doc = world()
    doc.packId = 'fantasy-medieval'
    const hiddenRoom = doc.rooms.find(room => room.id === 'vault')!
    hiddenRoom.packId = 'cyberpunk-industrial'
    doc.walls.find(item => item.id === 'shared')!.packId = 'cyberpunk-industrial'
    doc.props.push(prop('cyber-vault-prop', 5000, { roomId: hiddenRoom.id, packId: 'cyberpunk-industrial' }))

    const playerView = filterWorldForAudience(doc, 'player')
    const playerSharedWall = playerView.walls.find(item => item.id === 'shared')!
    expect(playerView.rooms.map(room => room.id)).not.toContain(hiddenRoom.id)
    expect(playerView.props.map(item => item.id)).not.toContain('cyber-vault-prop')
    expect(playerSharedWall.roomIds).toEqual(['lobby'])
    expect(playerSharedWall.packId).toBeUndefined()
    expect(collectViewPackIds([playerView])).toContain('fantasy-medieval')
    expect(collectViewPackIds([playerView])).not.toContain('cyberpunk-industrial')
    expect(collectViewPackIds([filterWorldForAudience(doc, 'gm')])).toContain('cyberpunk-industrial')
  })

  it('isolates an explicit floor and uses geometry when its stored bounds are empty', () => {
    const doc = world()
    expect(filterWorldForAudience(doc, 'player').boundsMm).toEqual(doc.floors[0].boundsMm)
    const view = filterWorldForAudience(doc, 'player', 'upper')
    expect(view.floor.id).toBe('upper')
    expect(view.props.map(prop => prop.id)).toEqual(['upstairs'])
    expect(view.boundsMm).toEqual({ x: 17000, y: 700, width: 1, height: 1 })
    expect(view.privacyMasks).toEqual([])
    expect(() => filterWorldForAudience(doc, 'player', 'missing')).toThrow(/floor not found/)
  })
})

describe('world blueprints', () => {
  it('round trips valid v2 data and retains JSON extras while skipping unknown schema fields', () => {
    const doc = world()
    doc.extras = { future: [false, { tuning: 0.45, tags: ['x', null] }] }
    const parsed = parseWorldBlueprint({ ...doc, futureField: 1 })
    expect(parsed).toEqual(doc)
    expect(parseWorldBlueprint(serializeWorldBlueprint(parsed))).toEqual(doc)
  })

  it.each(['__proto__', 'constructor', 'prototype'])('rejects the raw key %s even in an unknown branch', key => {
    const raw = serializeWorldBlueprint(world())
    const json = raw.replace(/}$/, `,"unknown":[{"${key}":{"polluted":true}}]}`)
    expect(() => parseWorldBlueprint(json)).toThrow(/Unsafe JSON key/)
  })

  it('rejects poisoned objects, other versions and malformed physical geometry', () => {
    const doc = world()
    const poisoned: unknown = JSON.parse('{"nested":{"__proto__":{"polluted":true}}}')
    expect(() => parseWorldBlueprint({ ...doc, extras: poisoned })).toThrow(/Unsafe JSON key/)
    expect(() => parseWorldBlueprint({ ...doc, extras: { __proto__: { polluted: true } } })).toThrow(/plain JSON/)
    expect(() => parseWorldBlueprint({ ...doc, schemaVersion: 3 })).toThrow()
    expect(() => parseWorldBlueprint({ ...doc, props: [prop('fractional', 0.5)] })).toThrow()
    expect(() => parseWorldBlueprint({ ...doc, walls: [wall('wrong', ['lobby'], [opening('door', 500)])] })).toThrow(/containing wall/)
  })
})

describe('atmosphere mood and weathering', () => {
  it('accepts and round-trips the four moods through the environment schema', () => {
    expect(ATMOSPHERE_MOODS).toEqual(['bright', 'warm', 'grim', 'night'])
    for (const mood of ATMOSPHERE_MOODS) {
      const doc = world()
      doc.environment.mood = mood
      expect(environmentSchema.parse(doc.environment)).toStrictEqual(doc.environment)
      expect(parseWorldBlueprint(serializeWorldBlueprint(doc)).environment).toStrictEqual(doc.environment)
    }
  })

  it.each(['sunny', 'Bright', null, 1])('rejects invalid mood %s', mood => {
    const doc = world()
    const environment = { ...doc.environment, mood }
    expect(environmentSchema.safeParse(environment).success).toBe(false)
    expect(() => parseWorldBlueprint({ ...doc, environment })).toThrow()
  })

  it('keeps omitted mood, weathering and stage fields absent in legacy blueprints', () => {
    const doc = world()
    const parsed = parseWorldBlueprint(serializeWorldBlueprint(doc))
    expect(environmentSchema.parse(doc.environment)).toStrictEqual(doc.environment)
    expect(parsed.environment).toStrictEqual(doc.environment)
    expect(parsed.environment).not.toHaveProperty('mood')
    expect(parsed.environment).not.toHaveProperty('weathering')
    expect(parsed.environment).not.toHaveProperty('stageMode')
    expect(resolveMood(parsed.environment, parsed.packId)).toBe('warm')
    expect(resolveWeathering(parsed.environment, parsed.packId)).toBe('lived-in')
  })

  it.each([
    ['night', 'fog', 'cthulhu-investigation', 'night'],
    ['night', 'fog', 'fantasy-medieval', 'night'],
    ['noon', 'clear', 'cthulhu-investigation', 'grim'],
    ['dusk', 'fog', 'fantasy-medieval', 'grim'],
    ['dusk', 'fog', 'fairytale-riverside', 'warm'],
    ['dawn', 'clear', 'modern-urban', 'warm'],
    ['noon', 'clear', 'fantasy-medieval', 'bright'],
    ['noon', 'fog', undefined, 'bright'],
  ] as const)('infers mood from legacy %s, %s and %s', (timeOfDay, weather, packId, expected) => {
    expect(resolveMood({ timeOfDay, weather }, packId)).toBe(expected)
  })

  it('uses explicit mood before legacy lighting, weather and pack rules', () => {
    expect(resolveMood({ mood: 'bright', timeOfDay: 'night', weather: 'fog' }, 'cthulhu-investigation')).toBe('bright')
    expect(resolveMood({ mood: 'night', timeOfDay: 'noon', weather: 'clear' }, 'fairytale-riverside')).toBe('night')
  })

  it.each([
    ['bright', 'noon', 'clear', 48, 'lived-in', 'clean'],
    ['warm', 'dusk', 'clear', 18, 'lived-in', 'clean'],
    ['grim', 'dusk', 'fog', 22, 'weathered', 'weathered'],
    ['night', 'night', 'clear', 12, 'lived-in', 'clean'],
  ] as const)('builds the %s environment patch', (mood, timeOfDay, weather, sunElevationDeg, weathering, fairytaleWeathering) => {
    const expected = { mood, timeOfDay, weather, sunElevationDeg, weathering }
    expect(moodEnvironmentPatch(mood)).toStrictEqual(expected)
    expect(moodEnvironmentPatch(mood, 'fantasy-medieval')).toStrictEqual(expected)
    expect(moodEnvironmentPatch(mood, 'modern-urban')).toStrictEqual(expected)
    expect(moodEnvironmentPatch(mood, 'fairytale-riverside')).toStrictEqual({ ...expected, weathering: fairytaleWeathering })
  })

  it.each([
    ['fairytale-riverside', 'clean', { bright: 'clean', warm: 'clean', grim: 'weathered', night: 'clean' }],
    ['modern-urban', 'lived-in', { bright: 'clean', warm: 'lived-in', grim: 'weathered', night: 'lived-in' }],
    ['fantasy-medieval', 'lived-in', { bright: 'lived-in', warm: 'lived-in', grim: 'weathered', night: 'lived-in' }],
    ['cthulhu-investigation', 'weathered', { bright: 'weathered', warm: 'weathered', grim: 'weathered', night: 'weathered' }],
    ['cyberpunk-industrial', 'lived-in', { bright: 'lived-in', warm: 'lived-in', grim: 'weathered', night: 'lived-in' }],
    ['ocean-archipelago', 'lived-in', { bright: 'lived-in', warm: 'lived-in', grim: 'weathered', night: 'lived-in' }],
    ['custom-pack', 'lived-in', { bright: 'lived-in', warm: 'lived-in', grim: 'weathered', night: 'lived-in' }],
  ] as const)('defaults weathering for %s with and without a mood', (packId, legacy, byMood) => {
    expect(defaultWeatheringForPack(packId)).toBe(legacy)
    expect(resolveWeathering({}, packId)).toBe(legacy)
    for (const mood of ATMOSPHERE_MOODS) {
      expect(defaultWeatheringForPack(packId, mood)).toBe(byMood[mood])
      expect(resolveWeathering({ mood }, packId)).toBe(byMood[mood])
    }
  })

  it('uses explicit weathering and keeps inferred legacy moods independent of weathering defaults', () => {
    expect(resolveWeathering({ mood: 'grim', weathering: 'clean' }, 'fantasy-medieval')).toBe('clean')
    expect(resolveWeathering({ weathering: 'ruined' }, 'fairytale-riverside')).toBe('ruined')
    const doc = world()
    doc.packId = 'fantasy-medieval'
    doc.environment.weather = 'fog'
    const legacy = parseWorldBlueprint(serializeWorldBlueprint(doc))
    expect(resolveMood(legacy.environment, legacy.packId)).toBe('grim')
    expect(resolveWeathering(legacy.environment, legacy.packId)).toBe('lived-in')
  })
})

describe('lighting looks', () => {
  it('validates and round-trips both explicit looks', () => {
    expect(LIGHTING_LOOKS).toEqual(['miniature', 'monumental'])
    for (const lookStyle of LIGHTING_LOOKS) {
      const doc = world()
      doc.environment.lookStyle = lookStyle
      expect(environmentSchema.parse(doc.environment)).toStrictEqual(doc.environment)
      const restored = parseWorldBlueprint(serializeWorldBlueprint(doc))
      expect(restored.environment).toStrictEqual(doc.environment)
      expect(resolveLookStyle(restored.environment)).toBe(lookStyle)
    }
  })

  it.each(['Miniature', 'grim', '', null, 1])('rejects invalid lookStyle %s', lookStyle => {
    const doc = world()
    const environment = { ...doc.environment, lookStyle }
    expect(environmentSchema.safeParse(environment).success).toBe(false)
    expect(() => parseWorldBlueprint({ ...doc, environment })).toThrow()
  })

  it('keeps the legacy field absent and resolves miniature independently of atmosphere', () => {
    const doc = world()
    doc.packId = 'cthulhu-investigation'
    doc.environment = { ...doc.environment, timeOfDay: 'night', weather: 'fog', mood: 'grim', weathering: 'ruined' }
    expect(environmentSchema.parse(doc.environment)).not.toHaveProperty('lookStyle')
    const parsed = parseWorldBlueprint(doc)
    expect(parsed.environment).not.toHaveProperty('lookStyle')
    const restored = parseWorldBlueprint(serializeWorldBlueprint(parsed))
    expect(restored.environment).toStrictEqual(doc.environment)
    expect(restored.environment).not.toHaveProperty('lookStyle')
    expect(resolveLookStyle(restored.environment)).toBe('miniature')
  })
})

describe('world commands', () => {
  it('publishes atomic frozen snapshots and supports undo, redo and divergent edits', () => {
    const initial = world()
    const store = new WorldStore(initial)
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    const snapshot = store.getSnapshot()
    const pos = { x: 1500, y: 1700 }

    expect(store.canUndo()).toBe(false)
    expect(store.setEnvironment({ timeOfDay: 'night' })).toBe(true)
    expect(store.updateProp('visible-prop', { positionMm: pos, elevationMm: 780, rotationDeg: 20 })).toBe(true)
    const raised = store.getSnapshot()
    pos.x = 2200
    expect(raised.props[0]).toMatchObject({ positionMm: { x: 1500, y: 1700 }, elevationMm: 780, rotationDeg: 20 })
    expect(Object.isFrozen(raised.props[0].positionMm)).toBe(true)
    expect(raised.rooms).toBe(snapshot.rooms)
    expect(store.updateBuildingRoof('inn', { style: 'hip' })).toBe(true)
    expect(store.toggleOpeningState('shared', 'ordinary-door')).toBe(true)
    const edited = store.getSnapshot()
    expect(edited.walls[0].openings[0].state).toBe('open')
    expect(edited.buildings[0].roof.style).toBe('hip')
    expect(store.toggleOpeningState('shared', 'secret-door')).toBe(false)
    expect(store.updateProp('missing', { rotationDeg: 10 })).toBe(false)
    expect(() => store.updateProp('visible-prop', { positionMm: { x: 1.2, y: 0 } })).toThrow()
    expect(store.getSnapshot()).toBe(edited)
    expect(listener).toHaveBeenCalledTimes(4)

    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().walls[0].openings[0].state).toBe('closed')
    expect(store.setEnvironment({ timeOfDay: 'night' })).toBe(false)
    expect(store.canRedo()).toBe(true)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(edited)
    unsubscribe()
    expect(store.undo()).toBe(true)
    expect(store.updateBuildingRoof('inn', { style: 'flat' })).toBe(true)
    expect(store.canRedo()).toBe(false)
    expect(listener).toHaveBeenCalledTimes(6)
    expect(initial.props[0].positionMm).toEqual({ x: 1000, y: 700 })
  })
})

describe('pack registry', () => {
  it('resolves packs and exporters by ID and disposes each pack once', () => {
    const registry = new PackRegistry()
    const pack: ThemePack3D = {
      id: 'pack', name: 'Pack', description: 'Test pack',
      getAtmosphere: vi.fn(), getSurfaceMaterial: vi.fn(), getRoofMaterial: vi.fn(), getWallMaterials: vi.fn(),
      buildProp: () => null, disposeTextures: vi.fn(),
    }
    const exporter: ExporterPlugin = { id: 'json', name: 'JSON', extension: 'json',
      exportView: view => ({ filename: 'view.json', mimeType: 'application/json', data: JSON.stringify(view) }) }
    registry.registerPack(pack)
    registry.registerExporter(exporter)
    expect(() => registry.registerPack(pack)).toThrow(/already registered/)
    expect(() => registry.registerExporter(exporter)).toThrow(/already registered/)
    expect(registry.listPacks()).toEqual([pack])
    expect(registry.listExporters()).toEqual([exporter])
    expect(registry.getPack(pack.id)).toBe(pack)
    expect(registry.getExporter(exporter.id)).toBe(exporter)
    registry.disposeAll()
    registry.disposeAll()
    expect(pack.disposeTextures).toHaveBeenCalledOnce()
    expect(registry.getPack(pack.id)).toBeUndefined()
    expect(registry.listExporters()).toEqual([])
  })
})
