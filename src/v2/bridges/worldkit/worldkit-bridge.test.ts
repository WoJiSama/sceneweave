import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { strFromU8, unzipSync } from 'fflate'
import { createBlankWorld, ExtensionRegistry, filterWorldForAudience, type PropV2, type WorldDocumentV2, type WorldViewV2 } from '@sceneweave/core'
import { applyTerrainBrush, compileColliders, createEmptyHeightfield, createTerrainProvider } from '@sceneweave/terrain'
import { compileWorldKitZoneBundle, exportWorldKitPackZip, WORLDKIT_CORE_REF, WORLDKIT_DIRECTOR_REF } from './index.js'

const center = { x: 3500, y: 6200 }
const point = (x: number, z: number) => ({ x: center.x + x * 1000, y: center.y + z * 1000 })
const rect = (l: number, b: number, r: number, f: number) => [point(l,b), point(r,b), point(r,f), point(l,f)]
const directorScript = {
  schemaVersion: 1, id: 'gm-film', title: 'GM screening', duration: 8,
  paths: { flight: { type: 'catmullrom', points: [[2.5, 4, 8.2], { t: 4, pos: [5.5, 3, 9.2], roll: 0.2 }] } },
  actors: [{ id: 'actor', type: 'beacon', position: [3.5, 1, 6.2], rotation: [0, 1, 0] }],
  shots: [{ rig: 'dolly', path: 'flight', start: 0, end: 5, lookAt: [3.5, 1, 6.2] },
    { rig: 'chase', target: { actor: 'actor', offset: [1, 2, 3] }, start: 5, end: 8, offset: [0, 3, -2] }],
  tracks: [{ type: 'subtitle', start: 0, end: 4, text: 'Arrival' }, { type: 'event', at: 3, name: 'bell', payload: { pos: [3, 2, 1] } }],
}

function mapDocument(): WorldDocumentV2 {
  const doc = createBlankWorld({ name: 'Hill & Hall', widthMm: 12000, heightMm: 10000 })
  const floor = doc.floors[0], floorId = floor.id
  floor.boundsMm = { x: -2500, y: 1200, width: 12000, height: 10000 }
  doc.terrainAreas[0].polygonMm = rect(-6, -5, 6, 5)
  floor.heightfield = applyTerrainBrush(createEmptyHeightfield(floor.boundsMm), {
    mode: 'raise', centerMm: point(-3, -2), radiusMm: 4000, strengthMm: 2850,
  })
  doc.environment = { ...doc.environment, stageMode: 'landscape', timeOfDay: 'night', weather: 'snow' }
  doc.rooms = [{ id: 'hall', name: 'Hall', floorId, purpose: '', elevationMm: 600, polygonMm: rect(-3, -1, -1, 1), floorMaterial: 'wood-floor', visibility: 'public' },
    { id: 'gm-vault', name: 'Locked treasure', floorId, purpose: '', elevationMm: 2600, polygonMm: rect(3, 2, 4, 3), floorMaterial: 'stone-floor', visibility: 'gm' }]
  const door = { id: 'closed-door', wallId: 'hall-wall', kind: 'door' as const, state: 'closed' as const,
    centerOffsetMm: 1000, widthMm: 800, sillMm: 0, heightMm: 2000, secret: false, revealed: false, locked: false }
  doc.walls = [{ id: 'hall-wall', floorId, roomIds: ['hall'], startMm: point(-4, 1), endMm: point(2, 1), thicknessMm: 200,
    elevationMm: 600, heightMm: 2500, style: 'ruins-stone', blocksSight: true, blocksMovement: true, openings: [door,
      { ...door, id: 'open-door', state: 'open', centerOffsetMm: 3000 }, { ...door, id: 'secret-door', secret: true, centerOffsetMm: 4800 }] }]
  doc.terrainAreas.push({ id: 'pool', floorId, kind: 'water', priority: 2, polygonMm: rect(0.5, -4, 2.5, 4),
    elevationMm: -650, material: 'water-stream', visibility: 'public' })
  const path = { floorId, elevationMm: 0, widthMm: 600, material: 'path-cobble' as const, visibility: 'public' as const }
  doc.paths = [{ ...path, id: 'steps', kind: 'stairs', centerlineMm: [point(-5, -4), point(-3, -4), point(-2, -3)], toElevationMm: 3200, stepCount: 5 },
    { ...path, id: 'bridge', kind: 'bridge', centerlineMm: [point(0, 0), point(3, 0)], fromElevationMm: 400, toElevationMm: 900 },
    { ...path, id: 'ramp', kind: 'ramp', centerlineMm: [point(-4, 3), point(-2, 4), point(-1, 4)], toElevationMm: 1250 },
    { ...path, id: 'road', kind: 'road', centerlineMm: [point(-6, 0), point(5, 0)] }]
  const prop: PropV2 = { id: 'spinner', name: 'Spinner', floorId, category: 'lantern', positionMm: point(0, -1), elevationMm: 400,
    rotationDeg: 45, scale: 1.5, sizeMm: { width: 500, depth: 400, height: 800 }, layer: 'object', visibility: 'public' }
  doc.props = [prop, { ...prop, id: 'still', name: 'Still' }, { ...prop, id: 'gm-prop', name: 'Vault treasure', visibility: 'gm' }]
  const marker = { id: 'gate', xMm: point(-2, 1).x, yMm: point(-2, 1).y, radiusMm: 875, label: 'Garden', targetZoneId: 'garden' }
  const trigger = { ...marker, id: 'bell', message: 'Welcome', once: true }
  doc.extensions = {
    'worldkit-gameplay': { portals: [marker, { ...marker, id: 'secret-portal', targetZoneId: 'gm-island', secret: true }],
      triggers: [trigger, { ...trigger, id: 'gm-trigger', message: 'Secret words', gmOnly: true }],
      physics: { enabled: true, gravity: 12, jumpHeight: 2, jumpSpeed: 7, stepHeight: 0.3, ceilingHeight: 15, moveSpeed: 4 } },
    'atmosphere-plus': { season: 'winter', skyEffect: 'aurora', weatherConfig: { enabled: true, type: 'snow', speed: -1.5, density: 2 },
      propMotions: { spinner: 'spin', still: 'none', 'gm-prop': 'float' }, skyTextureDataUrl: 'private-image-payload' },
    'surface-materials': { roadStyle: 'planks', grassStyle: 'snow', slots: { ground: { color: '#abc', textureDataUrl: 'private-texture-payload' } } },
    director: { script: structuredClone(directorScript), publishToPlayer: false },
  }
  return doc
}

function playerView(doc: WorldDocumentV2) {
  // Exercise the independently split bridge with the four wire namespaces, including an overly permissive extension hook.
  const registry = new ExtensionRegistry()
  for (const id of Object.keys(doc.extensions ?? {})) registry.register({ id, version: 1, filterForAudience: data => data })
  return filterWorldForAudience(doc, 'player', registry)
}

const host = (overrides = {}) => ({ loadModel: vi.fn(async () => ({ scene: new THREE.Group(), animations: [] })), toast: vi.fn(), ...overrides })
function evaluateModule(source: string, EI = host(), three: Partial<typeof THREE> = THREE) {
  const script = source.replace('export function createSceneweaveZonePack', 'function createSceneweaveZonePack')
  return new Function('THREE', 'EI', script + '\nreturn createSceneweaveZonePack({ THREE, EI })')(three, EI)
}
function exportBody(html: string) {
  const match = /<script\b[^>]*type=["']ei\/export["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)
  if (!match) throw new Error('Missing ei/export block')
  return match[1]
}
const gm = () => filterWorldForAudience(mapDocument(), 'gm')

describe('WorldKit publisher', () => {
  it('starts at the closest clock period including the interval across midnight', () => {
    const view = gm()
    view.environment.visuals3D = { light: { minute: 245 } }
    const pack = evaluateModule(compileWorldKitZoneBundle(view).zonePackJs)
    expect(pack.atmosphere.timeOfDay).toBe('dawn')
    expect(view.environment.timeOfDay).toBe('night')
  })

  it('executes the standalone ESM factory and the isolated Echois export block within both HTML budgets', () => {
    const compiled = compileWorldKitZoneBundle(gm())
    expect(compiled.lintReport).toEqual({ echoisPackHtmlBytes: new TextEncoder().encode(compiled.echoisPackHtml).length,
      under400KiB: true, forbiddenApiHits: [], warnings: [] })
    expect(compiled.lintReport.echoisPackHtmlBytes).toBeLessThan(35 * 1024)
    for (const html of [compiled.echoisPackHtml, compiled.starterRoomHtml]) {
      expect(html).not.toMatch(/import\s*['"]three|fetch\s*\(|localStorage|sessionStorage/)
      expect(new TextEncoder().encode(html).length).toBeLessThan(400 * 1024)
    }
    expect(compiled.echoisPackHtml).not.toMatch(/private-(image|texture)-payload/)
    const pack = new Function('EI', 'THREE', exportBody(compiled.echoisPackHtml))(host(), { ...THREE })
    expect(pack.id).toBe(evaluateModule(compiled.zonePackJs).id)
    expect(pack.animatedProps.map((p: PropV2) => p.id)).toEqual(['spinner', 'gm-prop'])
    expect(pack.animatedProps[0]).toMatchObject({ x: 0, z: -1, an: 'spin', r: -45, sc: 1.5 })
    expect(pack.surfaceMaterials.slots).toEqual({ ground: { color: '#abc' } })
    expect(pack.atmosphere).toMatchObject({ timeOfDay: 'night', weather: 'snow', season: 'winter', skyEffect: 'aurora', stageMode: 'landscape' })
    const world = { setTime: vi.fn(), setWeather: vi.fn(), setSeason: vi.fn(), setSkyEffect: vi.fn(), setWeatherConfig: vi.fn(),
      setPhysicsConfig: vi.fn(), setSurfaceStyle: vi.fn(), setProps: vi.fn() }
    pack.applySceneweaveExtras(world)
    expect(world.setTime).toHaveBeenCalledWith('night', { immediate: true })
    expect(world.setWeather).toHaveBeenCalledWith('snow', { immediate: true })
    expect(world.setSeason).toHaveBeenCalledWith('winter')
    expect(world.setSkyEffect).toHaveBeenCalledWith('aurora')
    expect(world.setWeatherConfig).toHaveBeenCalledWith(expect.objectContaining({ type: 'snow', speed: -1.5 }))
    expect(world.setPhysicsConfig).toHaveBeenCalledWith(pack.physics)
    expect(world.setSurfaceStyle).toHaveBeenCalledWith({ road: 'planks', grass: 'snow' })
    expect(world.setProps).toHaveBeenCalledWith(pack.animatedProps)
  })

  it('keeps the physical 300 mm ford threshold and bridge passability independent of visual liquid settings', () => {
    const doc = mapDocument()
    const pool = doc.terrainAreas.find(area => area.id === 'pool')!
    for (const depth of [300, 301]) {
      pool.elevationMm = -depth
      pool.fluid = { liquid: 'lava', mode: 'river', bank: 'rock', depthMm: 1200, surfaceElevationMm: -30,
        centerlineMm: [point(1.5,-4), point(1.5,4)], seed: 654345 }
      const view = filterWorldForAudience(doc, 'player')
      const source = compileWorldKitZoneBundle(view).zonePackJs
      expect(source).not.toMatch(/centerlineMm|654345|bankOverrides|surfaceElevationMm/)
      const zone = evaluateModule(source, host(), {}).zones[0]
      for (const provider of [createTerrainProvider(view, { centered: true }), zone.terrain]) {
        expect(provider.isInsidePlayable(1.5, 0.65)).toBe(depth === 300)
        expect(provider.getSurfaceType(1.5, 0.65)).toBe('water')
        expect(provider.isInsidePlayable(1.5, 0)).toBe(true)
        expect(provider.getSurfaceType(1.5, 0)).toBe('bridge')
      }
    }
  })

  it('matches native millimetre sampling across relief, foundation bands, water, bends, stair edges, and map bounds', () => {
    const view = gm(), reference = createTerrainProvider(view, { centered: true })
    const terrain = evaluateModule(compileWorldKitZoneBundle(view).zonePackJs, host(), {}).zones[0].terrain
    expect(terrain.getBounds()).toEqual(reference.getBounds())
    const points = [[-6,-5], [6,5], [-7,0], [0,5.001], [-3.4,0.2], [-3,-1], [-2,-4], [-2.62,-3.62],
      [-3.25,1.25], [1.5,0], [1.5,0.3], [1.5,0.301], [2.5,-4], [2.501,-4], [-2.2,3.9], [-1,4]]
    for (let x = -6.25; x <= 6.25; x += 0.375) for (let z = -5.25; z <= 5.25; z += 0.375) points.push([x,z])
    for (const [x,z] of points) {
      expect(Math.abs(terrain.getHeightAt(x,z) - reference.getHeightAt(x,z)), 'height at ' + [x,z]).toBeLessThan(0.000001)
      expect(terrain.getSurfaceType(x,z), 'surface at ' + [x,z]).toBe(reference.getSurfaceType(x,z))
      expect(terrain.isInsidePlayable(x,z), 'playable at ' + [x,z]).toBe(reference.isInsidePlayable(x,z))
    }
    expect(terrain.isInsidePlayable(NaN,0)).toBe(false)
  })

  it('mounts synchronously, centers a loaded GLB, shares fog uniforms, and implements single-use trigger entry', async () => {
    const model = new THREE.Group(), water = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.ShaderMaterial())
    model.add(water)
    const EI = host({ loadModel: vi.fn(async () => ({ scene: model, animations: [] })) })
    const view = gm(), compiled = compileWorldKitZoneBundle(view), pack = evaluateModule(compiled.zonePackJs, EI)
    const fog = { uFowEnabled: { value: 1 } }, scene = new THREE.Scene()
    scene.userData.worldkitFow = fog
    const zone = pack.zones[0].build({ world: { scene, bus: { emit: vi.fn() } } })
    expect(zone.root.isObject3D).toBe(true)
    expect(zone.colliders).toEqual(compileColliders(view, { centered: true }))
    expect(zone.root.userData.colliders).toBe(zone.colliders)
    expect(zone.colliders.some((b: { id: string }) => b.id.includes('closed-door'))).toBe(true)
    expect(zone.colliders.some((b: { id: string }) => b.id.includes('open-door'))).toBe(false)
    expect(zone.portals[0]).toMatchObject({ x: -2, z: 1, radiusM: 0.875, radius: 0.875, targetZoneId: 'garden' })
    zone.triggers[0].onEnter({ entityId: 'walker' }); zone.triggers[0].onEnter({ entityId: 'walker' })
    expect(EI.toast.mock.calls).toEqual([['Welcome']])
    await zone.ready
    expect(EI.loadModel).toHaveBeenCalledWith('echois-hill-hall-static.glb')
    expect(model.parent).toBe(zone.root)
    expect(model.position.toArray()).toEqual([-3.5,0,-6.2])
    expect(water.material.uniforms.uFowEnabled).toBe(fog.uFowEnabled)
  })

  it('mounts the offline plane and collider guide, and releases a model that arrives after unmount', async () => {
    const { zonePackJs } = compileWorldKitZoneBundle(gm())
    const offline = evaluateModule(zonePackJs, host({ loadModel() { throw new Error('offline') } })).zones[0].build({})
    await offline.ready
    expect(offline.root.getObjectByName('guide-ground').isMesh).toBe(true)
    expect(offline.root.getObjectByName('collider-guide').count).toBe(offline.colliders.length)
    const model = new THREE.Group(), dispose = vi.fn()
    const zone = evaluateModule(zonePackJs, host({ loadModel: async () => ({ scene: model }) })).zones[0].build({ resources: { dispose } })
    zone.unmount(); await zone.ready
    expect(zone.root.children).not.toContain(model)
    expect(dispose).toHaveBeenCalledWith(model)
  })

  it('draws closed opaque player masks in the offline guide while leaving public room holes open', async () => {
    const doc = mapDocument()
    doc.floors[0].elevationMm = 375
    doc.privacyMasks = [{ id: 'private-mask-source', floorId: doc.floors[0].id, polygonMm: rect(-5,-3,5,4), preservePublicRooms: true }]
    const view = playerView(doc), compiled = compileWorldKitZoneBundle(view)
    expect(view.privacyMasks[0].holesMm).toHaveLength(1)
    expect(compiled.zonePackJs).not.toContain('private-mask-source')
    const zone = evaluateModule(compiled.zonePackJs, host({ loadModel: async () => null })).zones[0].build({})
    await zone.ready
    const mask = zone.root.getObjectByName('player-privacy-mask') as THREE.Mesh
    expect(mask.userData.privacyMask).toBe(true)
    expect(mask.material).toMatchObject({ transparent: false, opacity: 1, depthWrite: true, side: THREE.DoubleSide })
    mask.updateWorldMatrix(true, false)
    const down = new THREE.Vector3(0,-1,0)
    const intersections = (x: number, z: number, fromBelow = false) => new THREE.Raycaster(
      new THREE.Vector3(x,fromBelow ? -5 : 10,z), fromBelow ? down.clone().negate() : down).intersectObject(mask)
    expect(intersections(-4.25,1.75)[0].point.y).toBeCloseTo(0.375 + 2.65)
    expect(intersections(-4.25,1.75,true)[0].point.y).toBeCloseTo(0.375)
    expect(intersections(-2,0)).toHaveLength(0)
    expect(intersections(5.5,0)).toHaveLength(0)
    expect(zone.terrain.getHeightAt(-2,0)).toBe(createTerrainProvider(view, { centered: true }).getHeightAt(-2,0))
  })

  it('moves an authored prop mesh to its native animated holder exactly once and restores resources on unmount', async () => {
    const model = new THREE.Group(), node = new THREE.Group(), still = new THREE.Group()
    node.name = 'prop'; still.name = 'prop_1'; model.add(node, still)
    const view = playerView(mapDocument()), pack = evaluateModule(compileWorldKitZoneBundle(view).zonePackJs,
      host({ loadModel: async () => ({ scene: model, animations: [] }) }))
    const p = pack.animatedProps[0], holder = pack.assets[p.k].build(), dispose = vi.fn()
    const zone = pack.zones[0].build({ world: { getPropObject: (id: string) => id === p.id ? holder : null }, resources: { dispose } })
    await zone.ready
    zone.update(0.1); zone.update(0.2)
    expect(node.parent).toBe(holder)
    expect(node.position.y).toBeCloseTo(p.lift / p.sc)
    expect(holder.getObjectByName('sceneweave-prop-guide').visible).toBe(false)
    expect(still.parent).toBe(model)
    zone.unmount(); zone.unmount()
    expect(dispose.mock.calls).toEqual([[node]])
  })

  it('boots the starter room, plays the centered script on click and releases frame callbacks', async () => {
    const compiled = compileWorldKitZoneBundle(gm()), pack = evaluateModule(compiled.zonePackJs)
    const world = { setTime: vi.fn(), setWeather: vi.fn(), setSeason: vi.fn(), setSkyEffect: vi.fn(), setWeatherConfig: vi.fn(),
      setSurfaceStyle: vi.fn(), setProps: vi.fn(), setPhysicsConfig: vi.fn(), dispose: vi.fn(), onBeforeRender: vi.fn(() => vi.fn()), on: vi.fn(() => vi.fn()) }
    const director = { play: vi.fn(), update: vi.fn(), dispose: vi.fn(), audio: { unlock: vi.fn() } }
    const createWorld = vi.fn(() => world), createDirector = vi.fn(() => director)
    const modules = new Map<string, unknown>([['worldkit', { createWorld }], ['director', { createDirector }], ['sceneweave-pack', pack]])
    const EI = { ready: Promise.resolve(), use: vi.fn(async (id: string) => modules.get(id)) }
    const play = { disabled: true, onclick: undefined as (() => Promise<void>) | undefined }, stage = {}, status = { textContent: '' }
    const mockDocument = { getElementById: (id: string) => ({ stage, play, status })[id as 'stage' | 'play' | 'status'] }
    const mockWindow = { addEventListener: vi.fn<(name: string, callback: () => void) => void>() }
    const code = /<script type="module">([\s\S]*?)<\/script>/.exec(compiled.starterRoomHtml)![1]
    const runRoom = new Function('EI','document','window','return (async () => {' + code + '})()')
    await runRoom(EI, mockDocument, mockWindow)
    expect(status.textContent).toBe('')
    expect(EI.use.mock.calls.flat()).toEqual(['worldkit', 'sceneweave-pack', 'director'])
    expect(createWorld).toHaveBeenCalledWith(stage, { pack, zone: pack.zones[0].id })
    expect(play.disabled).toBe(false)
    await play.onclick!()
    expect(director.audio.unlock).toHaveBeenCalledOnce()
    expect(director.play).toHaveBeenCalledWith(JSON.parse(compiled.directorScriptJson!))
    mockWindow.addEventListener.mock.calls[0][1]()
    expect(director.dispose).toHaveBeenCalledOnce()
    expect(world.dispose).toHaveBeenCalledOnce()

    modules.set('sceneweave_pack', pack)
    EI.use.mockClear().mockImplementation(async id => {
      if (id === 'sceneweave-pack') throw Object.assign(new Error('Alias unavailable'), { code: 'NOT_DECLARED' })
      return modules.get(id)
    })
    await runRoom(EI, mockDocument, mockWindow)
    expect(EI.use.mock.calls.flat()).toEqual(['worldkit', 'sceneweave-pack', 'sceneweave_pack', 'director'])
    expect(status.textContent).toBe('')
    mockWindow.addEventListener.mock.calls[1][1]()
  })

  it('exports only visible geometry, marker fields, animated props and explicitly published cinematics', async () => {
    const doc = mapDocument(), view = playerView(doc)
    expect(view.rooms.map(room => room.id)).toEqual(['hall'])
    const result = await exportWorldKitPackZip(view)
    const entries = unzipSync(result.bytes)
    expect(entries['director-script.json']).toBeUndefined()
    const allText = Object.values(entries).map(bytes => strFromU8(bytes)).join(' ')
    for (const secret of ['gm-vault', 'Locked treasure', 'secret-door', 'secret-portal', 'gm-island', 'gm-trigger', 'Secret words',
      'gm-prop', 'Vault treasure', 'gm-film', 'GM screening', 'private-image-payload', 'private-texture-payload']) expect(allText).not.toContain(secret)
    expect(JSON.parse(result.compiled.echoisJson).uses.director).toBeUndefined()
    expect(result.compiled.starterRoomHtml).not.toContain("EI.use('director')")
    const pack = evaluateModule(result.compiled.zonePackJs), zone = pack.zones[0].build({})
    expect(zone.portals.map((p: { id: string }) => p.id)).toEqual(['gate'])
    expect(zone.triggers.map((t: { id: string }) => t.id)).toEqual(['bell'])
    expect(pack.animatedProps.map((p: PropV2) => p.id)).toEqual(['spinner'])
    const unknown = compileWorldKitZoneBundle(filterWorldForAudience(doc, 'player'))
    expect(evaluateModule(unknown.zonePackJs).zones[0].build({}).portals).toEqual([])
    doc.extensions!.director = { script: directorScript, publishToPlayer: true }
    expect(compileWorldKitZoneBundle(playerView(doc)).directorScriptJson).toContain('gm-film')
    await zone.ready
  })

  it('centers Director paths, actors and absolute camera targets while preserving time, offsets and cue payloads', () => {
    const view = gm(), before = structuredClone(view.extensions!.director)
    const compiled = compileWorldKitZoneBundle(view), script = JSON.parse(compiled.directorScriptJson!)
    expect(script).toMatchObject({ schemaVersion: 1, duration: 8, paths: { flight: { type: 'catmullrom' } } })
    expect(script.paths.flight.points[0][0]).toBe(-1)
    expect(script.paths.flight.points[0][1]).toBe(4)
    expect(script.paths.flight.points[0][2]).toBeCloseTo(2, 12)
    expect(script.paths.flight.points[1]).toMatchObject({ t: 4, roll: 0.2 })
    expect(script.actors[0]).toMatchObject({ position: [0,1,0], rotation: [0,1,0] })
    expect(script.shots[0]).toMatchObject({ rig: 'dolly', path: 'flight', lookAt: [0,1,0] })
    expect(script.shots[1]).toMatchObject({ offset: [0,3,-2], target: { actor: 'actor', offset: [1,2,3] }, fallbackLookAt: [-3.5,0,-6.2] })
    expect(script.tracks).toEqual(directorScript.tracks)
    expect(view.extensions!.director).toEqual(before)
    expect(compiled.starterRoomHtml).toContain("EI.use('director')")
    expect(JSON.parse(compiled.echoisJson).uses).toMatchObject({ worldkit: WORLDKIT_CORE_REF, director: WORLDKIT_DIRECTOR_REF })
  })

  it('validates every optional namespace and both HTML budgets before creating a ZIP', async () => {
    const view = gm()
    view.extensions = { 'worldkit-gameplay': { triggers: [{ xMm: 'bad' }] }, 'surface-materials': { roadStyle: 'invalid' },
      'atmosphere-plus': { propMotions: { spinner: 'invalid' } }, director: { script: { ...directorScript, shots: [{ rig: 'dolly', path: 'missing', start: 7, end: 9 }] } } }
    const rejected = compileWorldKitZoneBundle(view)
    expect(rejected.lintReport.warnings).toHaveLength(4)
    expect(rejected.directorScriptJson).toBeUndefined()
    expect(evaluateModule(rejected.zonePackJs).animatedProps).toEqual([])
    view.extensions = { director: { script: { ...directorScript, title: '山'.repeat(140000) } } }
    await expect(exportWorldKitPackZip(view)).rejects.toThrow(/starter-room.html.*409600/)
    view.name = '山'.repeat(140000)
    expect(() => compileWorldKitZoneBundle(view)).toThrow(/echois-pack.html.*409600/)
    view.extensions = {}
    for (const [sample, api] of [['new WebSocket()', 'WebSocket'], ['indexedDB', 'indexedDB'], ['navigator.sendBeacon', 'navigator.sendBeacon']]) {
      view.name = sample
      expect(() => compileWorldKitZoneBundle(view)).toThrow(api)
    }
    view.name = 'literal </ScRiPt><span>marker</span>'
    const escaped = compileWorldKitZoneBundle(view)
    expect(escaped.echoisPackHtml.match(/<\/script>/gi)).toHaveLength(1)
    expect(evaluateModule(escaped.zonePackJs).name).toBe(view.name)
  })

  it('packages exact model bytes, filenames and templates, with optional Director and separately uploaded clip assets', async () => {
    const view = gm(), bytes = tinyGlb()
    const { filename, compiled, bytes: zip, warnings } = await exportWorldKitPackZip(view, { staticGlbBytes: bytes })
    const entries = unzipSync(zip)
    expect(filename).toBe('hill-hall.worldkit-pack.zip')
    expect(Object.keys(entries).sort()).toEqual(['README.md', 'echois-pack.html', 'zone-pack.js', 'starter-room.html', 'echois.json', 'director-script.json', 'echois-hill-hall-static.glb'].sort())
    expect(entries[compiled.staticGlbAssetName]).toEqual(bytes)
    expect(strFromU8(entries['README.md'])).toContain(compiled.staticGlbAssetName)
    expect(strFromU8(entries['echois-pack.html'])).toBe(compiled.echoisPackHtml)
    expect(warnings).toEqual([])
    const noMesh = await exportWorldKitPackZip(view)
    expect(unzipSync(noMesh.bytes)[compiled.staticGlbAssetName]).toBeUndefined()
    expect(noMesh.warnings).toEqual([expect.stringContaining(compiled.staticGlbAssetName)])
    const prop = view.props[0], id = 'animated-model'
    prop.modelAssetId = id
    view.assets[id] = { id, mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,' + btoa(String.fromCharCode(...bytes)) }
    view.extensions!['atmosphere-plus'] = { propClips: { spinner: 'Walk' } }
    const clip = await exportWorldKitPackZip(view, { staticGlbBytes: bytes })
    const [asset] = clip.compiled.clipAssets
    expect(unzipSync(clip.bytes)[asset.filename]).toEqual(bytes)
    const pack = evaluateModule(clip.compiled.zonePackJs)
    expect(pack.animatedProps).toHaveLength(1)
    expect(pack.assets[pack.animatedProps[0].k]).toMatchObject({ type: 'glb', src: asset.filename, defaultClip: 'Walk' })
    expect(clip.compiled.readmeMd).toContain(asset.filename)
  })

  it('generates a real GLB from a supplied root, and gives supplied bytes precedence', async () => {
    vi.stubGlobal('FileReader', class {
      result?: ArrayBuffer
      onloadend?: () => void
      readAsArrayBuffer(blob: Blob) { void blob.arrayBuffer().then(bytes => { this.result = bytes; this.onloadend?.() }) }
    })
    try {
      const root = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()))
      const view = playerView(mapDocument()), result = await exportWorldKitPackZip(view, { rootObject: root })
      const glb = unzipSync(result.bytes)[result.compiled.staticGlbAssetName]
      const header = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
      expect(header.getUint32(0,true)).toBe(0x46546c67)
      expect(header.getUint32(8,true)).toBe(glb.length)
      expect(root.children).toHaveLength(1)
      const provided = await exportWorldKitPackZip(view, { rootObject: root, staticGlbBytes: tinyGlb() })
      expect(unzipSync(provided.bytes)[provided.compiled.staticGlbAssetName]).toEqual(tinyGlb())
    } finally { vi.unstubAllGlobals() }
  })
})

function tinyGlb() {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, scenes: [{}], scene: 0 }))
  const size = Math.ceil(json.length / 4) * 4, bytes = new Uint8Array(20 + size).fill(0x20)
  const header = new DataView(bytes.buffer)
  for (const [i,n] of [0x46546c67, 2, bytes.length, size, 0x4e4f534a].entries()) header.setUint32(i * 4, n, true)
  bytes.set(json,20)
  return bytes
}

// Optional local upstream release bundles supplied via env vars without vendoring either engine.
const coreFixture = process.env.SCENEWEAVE_WORLDKIT_CORE_FIXTURE
const coreRelease = process.env.SCENEWEAVE_WORLDKIT_CORE_VERSION ?? '2.9.0'
const directorFixture = process.env.SCENEWEAVE_WORLDKIT_DIRECTOR_FIXTURE
const hasCoreFixture = Boolean(coreFixture && existsSync(coreFixture))
const hasDirectorFixture = Boolean(directorFixture && existsSync(directorFixture))
function loadRelease(file: string, EI = host()) {
  const source = readFileSync(file, 'utf8'), scope = { THREE, EI }
  // The upstream v2.9 regression fixture stores its before/after releases together as oldKit/newKit.
  const body = file.endsWith('.html') ? exportBody(source) : source + '\nreturn globalThis.newKit'
  return new Function('THREE', 'EI', 'globalThis', body)(THREE, EI, scope)
}

describe('upstream Echois release contracts', () => {
  it.skipIf(!hasCoreFixture)(`mounts the pack in WorldKit-Core ${coreRelease} ZoneManager and exercises real terrain, collisions and triggers`, async () => {
    const EI = host(), kit = loadRelease(coreFixture!, EI)
    expect(['2.9.0', '2.12.0']).toContain(coreRelease)
    expect(kit.version).toBe(coreRelease)
    const view = gm(), compiled = compileWorldKitZoneBundle(view)
    const pack = new Function('THREE','EI',exportBody(compiled.echoisPackHtml))(THREE, EI)
    const bus = new kit.core.EventBus(), root = new THREE.Group(), scene = new THREE.Scene()
    const terrain = new kit.core.TerrainProvider(), resources = new kit.core.ResourceTracker()
    const interaction = new kit.core.Interaction({ terrain, bus, resources })
    const assets = new kit.core.AssetRegistry({ resources, bus, extendContext: () => ({ world: { scene, bus } }) })
    const collision = new kit.core.CollisionEngine({ scene, terrain, bus, resources })
    const zones = new kit.core.ZoneManager({ root, resources, assets, terrain, interaction, bus })
    assets.registerPack(pack); assets.setActivePack(pack.id); zones.setPack(pack)
    const event = zones.switchZone(pack.zones[0].id)
    const reference = createTerrainProvider(view, { centered: true })
    expect(root.children).toContain(event.root)
    expect(terrain.getBounds()).toEqual(reference.getBounds())
    expect(terrain.getHeightAt(-3.35,-1)).toBeCloseTo(reference.getHeightAt(-3.35,-1), 8)
    expect(terrain.getSurfaceType(1.5,0)).toBe('bridge')
    expect(terrain.isInsidePlayable(1.5,0.6)).toBe(false)
    collision.addCollider(event.root.userData.colliders)
    expect(collision.listColliders()).toHaveLength(compileColliders(view, { centered: true }).length)
    expect(zones.getPortalAt(-2,1)).toMatchObject({ id: 'gate', targetZoneId: 'garden' })
    expect(assets.createInstance(pack.animatedProps[0].k).isObject3D).toBe(true)
    interaction.checkEntity('pc', -2,1); interaction.checkEntity('pc', 5,4); interaction.checkEntity('pc', -2,1)
    expect(EI.toast.mock.calls.filter(([message]) => message === 'Welcome')).toHaveLength(1)
    await Promise.resolve()
    zones.unmount(); resources.disposeAll()
    expect(root.children).toHaveLength(0)
  })

  it.skipIf(!hasDirectorFixture)('accepts the script in Director 1.0.0 and samples its actual spline and timeline', () => {
    const kit = loadRelease(directorFixture!)
    expect(kit.version).toBe('1.0.0')
    const view = gm(), script = JSON.parse(compileWorldKitZoneBundle(view).directorScriptJson!)
    expect(kit.validateScript(script)).toEqual({ ok: true })
    const normalized = new kit.core.TimelineEngine().load(script)
    expect(normalized.shots.map((s: { rig: string }) => s.rig)).toEqual(['dolly', 'chase'])
    expect(normalized.tracks).toEqual(directorScript.tracks)
    const path = kit.core.createSplinePath(script.paths.flight, THREE)
    expect(path.sample(0).position.distanceTo(new THREE.Vector3(-1,4,2))).toBeLessThan(1e-10)
    expect(path.sample(1).position.distanceTo(new THREE.Vector3(2,3,3))).toBeLessThan(1e-10)
    view.extensions!.director = { script: kit.DEMO_SCRIPT }
    const demo = JSON.parse(compileWorldKitZoneBundle(view).directorScriptJson!)
    expect(kit.validateScript(demo)).toEqual({ ok: true })
    expect(demo.tracks).toHaveLength(kit.DEMO_SCRIPT.tracks.length)
  })
})
