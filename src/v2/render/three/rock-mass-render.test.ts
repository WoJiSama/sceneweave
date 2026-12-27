import * as THREE from 'three'
import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, filterWorldForAudience, parseWorldBlueprint,
  type Audience, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { A4_PORTAL_USERDATA_KEY, bakeSkyVisibility, compileRockMassPlan, extractExcavationApertures, geologyForView,
  planEdgeEcology, prepareSpatialScene, type EdgeEcologyPlanV3, type EdgeRunoffV3,
  type RockMassInstanceV3 } from '@sceneweave/terrain'
import { resolvePickHits3D, SceneweaveThreeEngine } from './engine.js'
import * as archetypes from './rock-archetypes.js'
import { bindRockMassScene, mountRockMasses, mountTerrainRocks, mountTerrainRocksSteps, rockPlanForView, TerrainRockDetails } from './rock-mass-render.js'
import { prepareRockBakes, startRockBakes, type RockBakeRequest, type RockBakeResponse } from './rock-bake.js'
import { finishBuild } from './build-steps.js'
import { rockContactAtlas } from './rock-contact-atlas.js'
import { getRockEcologyRunoffs, rockEcologyUniforms } from './rock-ecology.js'
import { rockFinish } from './rock-finish.js'
import { buildTerrain } from './terrain.js'
import { makePackResolver } from './pack-context.js'
import * as rockSurface from './rock-surface.js'
import { ResourceTracker } from './resource-tracker.js'
import { SceneVisualPass } from './volumetric-fog.js'
import { A4_INSTANCE_SKY_VIS_ATTR, A4_SKY_VIS_ATTR } from './a4-contract.js'

vi.mock('three', async importOriginal => ({ ...await importOriginal<typeof THREE>(), WebGLRenderer: vi.fn() }))
vi.mock('@sceneweave/terrain', async importOriginal => {
  const terrain = await importOriginal<typeof import('@sceneweave/terrain')>()
  return { ...terrain, compileRockMassPlan: vi.fn(terrain.compileRockMassPlan), planEdgeEcology: vi.fn(terrain.planEdgeEcology) }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(compileRockMassPlan).mockReset()
  vi.mocked(planEdgeEcology).mockReset()
  vi.unstubAllGlobals()
})

function instance(view: WorldViewV2, overrides: Partial<RockMassInstanceV3> = {}): RockMassInstanceV3 {
  return {
    id: 'rock-a', floorId: view.floor.id, hostKind: 'escarpment', hostId: 'cliff-a', archetype: 'sedimentary-pillar',
    lithology: 'basalt', role: 'structural', positionMm: { x: 4200, y: 5600, elevationMm: 2700 },
    rotationRad: [.15, .42, -.21], scaleM: [2, .8, 3], shade: .82, seed: 7, tileKey: '0:0',
    proxyMm: { minX: 0, minY: 0, maxX: 8000, maxY: 8000, minElevationMm: 0, maxElevationMm: 6000 },
    ...overrides,
  }
}

function usePlan(view: WorldViewV2, instances: RockMassInstanceV3[]) {
  vi.mocked(compileRockMassPlan).mockReturnValue({ floorId: view.floor.id, audience: view.audience, instances, protections: [], rejectedCount: 0 })
}

function slopeWorld() {
  const world = createBlankWorld({ widthMm: 24000, heightMm: 18000 })
  const rows = 19, cols = 25
  world.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cols, rows, cellSizeMm: 1000,
    rleMm: [cols * 9, 8000, cols * 10, 0] }
  return world
}

function publishedScene(name: string, audience: Audience) {
  const zip = readFileSync(new URL(`../../../../public/assets/home-scenes/projects/${name}.sceneweave2.zip`, import.meta.url))
  const doc = parseWorldBlueprint(strFromU8(unzipSync(zip)['world.json']))
  return prepareSpatialScene(filterSceneForAudience(doc, audience))
}

function mountedSlot(view: WorldViewV2, tracker: ResourceTracker) {
  const atlas = rockContactAtlas(view,tracker)!
  const { data, width, height, depth } = atlas.swRockContact.value.image
  const rect = atlas.swRockContactRect.value
  expect(depth).toBe(4)
  return ({ x, y }: PointMm) => {
    const col = Math.floor((x / 1000 - rect.x) * rect.z * width)
    const row = Math.floor((y / 1000 - rect.y) * rect.w * height)
    const alpha = data![4 * (row * width + col) + 3]
    return Math.min(alpha,255-alpha)
  }
}

function buildTestEngine() {
  let animate: FrameRequestCallback
  const browser = Object.assign(new EventTarget(), { devicePixelRatio: 1, requestAnimationFrame: (fn: FrameRequestCallback) => { animate = fn; return 1 },
    cancelAnimationFrame: vi.fn() })
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: browser })
  const domElement = Object.assign(new EventTarget(), { ownerDocument,
    style: { filter: '', touchAction: '' }, width: 800, height: 600, remove: vi.fn(),
    toDataURL: vi.fn(() => 'data:image/png;base64,') })
  const container = { ownerDocument, clientWidth: 800, clientHeight: 600, appendChild: vi.fn() } as unknown as HTMLElement
  const renderer = {
    domElement, initTexture: vi.fn(), extensions: { has: () => true }, renderLists: { dispose: vi.fn() },
    shadowMap: { enabled: false, type: THREE.BasicShadowMap, autoUpdate: false, needsUpdate: false },
    toneMappingExposure: 1, setSize: vi.fn(), getPixelRatio: () => 1, setPixelRatio: vi.fn(), getRenderTarget: () => null,
    getContext: () => ({ getInternalformatParameter: () => Int32Array.of(4) }),
    render: vi.fn((_scene: THREE.Scene, _camera: THREE.Camera) => {}), dispose: vi.fn(), forceContextLoss: vi.fn(),
  }
  vi.mocked(THREE.WebGLRenderer).mockImplementation(function () { return renderer as unknown as THREE.WebGLRenderer })
  const composite = vi.spyOn(SceneVisualPass.prototype, 'render').mockImplementation((_renderer, _camera, _frame, draw) => draw())
  return { engine: new SceneweaveThreeEngine(container, { interactive: true }), renderer, composite, frame: () => animate(0) }
}

describe('mounted rock ecology', () => {
  it('hands off crowded host pockets and independent spray before binding the player atlas', () => {
    const scene = filterSceneForAudience(createBlankWorld({ widthMm: 20000, heightMm: 10000 }), 'player')
    const view = scene.floors[0], tracker = new ResourceTracker()
    view.floor = { ...view.floor, terrainDomain: 'patches' }
    const point = (x: number) => ({ x, y: 5000 })
    const first: EdgeRunoffV3 = { id: 'head', hostId: 'right', pocketId: 'crown', sourceKind: 'cascade',
      ecologyClass: 'lush', centerMm: point(10000), crownElevationMm: 8000, radiusMm: 1000, reachMm: 2000,
      intensity: .1, activeSpray: false, mossRgb: [.08,.16,.05] }
    const spray: EdgeRunoffV3 = { ...first, id: 'spray', pocketId: 'spill', activeSpray: true,
      sourceKind: 'spray', centerMm: point(14000), intensity: .9 }
    const runoffs = Array.from({ length: 34 }, (_, i) => ({ ...first, id: 'main-' + i, hostId: 'main',
      sourceKind: 'pocket' as const, centerMm: point(2000), intensity: 1 }))
    vi.mocked(planEdgeEcology).mockReturnValueOnce({
      sourceId: view.sourceId, floorId: view.floor.id, audience: view.audience, pockets: [], cascades: [],
      runoffs: [...runoffs,first,{ ...first, id: 'left', hostId: 'left', sourceKind: 'pocket', centerMm: point(6000) }],
      sprayRunoffs: [spray,{ ...spray, id: 'private', centerMm: point(18000), intensity: 1 }],
      needsBotanicalAtlas: false, signature: 'multi-host', rejectedCount: 0,
    })
    const cover = { id: 'below', floorId: view.floor.id, holesMm: [], bottomElevationMm: 5500, topElevationMm: 6000,
      outerMm: [{x:17000,y:4000},{x:19000,y:4000},{x:19000,y:6000},{x:17000,y:6000}] }
    try {
      mountTerrainRocks(new THREE.Group(),view,{ ...scene, privacyVolumes: [cover] },vi.fn(),tracker,'high','pure-3d',{})
      const slot = mountedSlot(view,tracker)
      expect([10000,2000,6000,14000,18000].map(x => slot(point(x)))).toEqual([1,2,3,65,0])
      expect(rockEcologyUniforms(tracker,view).swRockEcoFlags.value.toArray()).toEqual([33,32,0,0])
      expect(getRockEcologyRunoffs(tracker,view).filter(r => r.activeSpray)).toEqual([spray])
    } finally { tracker.disposeAll() }
  })

  it.each(['player','gm'] as const)('encodes both Sky Island waterfall lips and every right-island cascade for %s', audience => {
    const scene = publishedScene('sky-island',audience)
    const view = scene.floors.find(v => v.floor.terrainDomain === 'patches')!
    const tracker = new ResourceTracker(), pack = createFantasyMedievalPack()
    vi.spyOn(pack,'getSurfaceMaterial').mockReturnValue({ color: '#929295', roughness: .82, metalness: 0 })
    try {
      bindRockMassScene(view,scene)
      const { group } = buildTerrain(view,pack,tracker,'pure-3d',false,undefined,'high')
      const plan: EdgeEcologyPlanV3 = vi.mocked(planEdgeEcology).mock.results[0].value
      const registered = getRockEcologyRunoffs(tracker,view), slot = mountedSlot(view,tracker)
      const uniforms = rockEcologyUniforms(tracker,view)
      const fall = view.spills!.find(s => s.sourceAreaId === 'area-149')!
      const spray = registered.filter(r => r.activeSpray)
      expect(spray.length).toBeGreaterThanOrEqual(2)
      expect(new Set(fall.edgeMm.map(slot)).size).toBe(2)
      for (const lip of fall.edgeMm) {
        const q = slot(lip)
        expect(q).toBeGreaterThanOrEqual(65)
        expect(q).toBeLessThanOrEqual(96)
        const r = spray[q-65]
        expect(r).toMatchObject({ sourceKind: 'spray', crownElevationMm: fall.sourceElevationMm })
        expect(plan.sprayRunoffs).toContainEqual(r)
        expect(Math.hypot(lip.x-r.centerMm.x,lip.y-r.centerMm.y)).toBeLessThan(r.radiusMm)
        expect(uniforms.swRockEcoMeta.value[q-1].z).toBe(2)
      }
      const heads = plan.cascades.filter(c => c.hostId === 'area-148')
      const front = heads.filter(c => c.branches.find(b => b.primary)!.stations[0].outward.y > .5)
      expect(front.length).toBeGreaterThanOrEqual(3)
      for (const head of heads) {
        const r = registered.find(r => r.pocketId === head.pocketId)!
        expect(r).toMatchObject({ hostId: head.hostId, sourceKind: 'cascade', activeSpray: false, ecologyClass: 'lush' })
        const q = slot(r.centerMm)
        expect(q).toBeGreaterThanOrEqual(1)
        expect(q).toBeLessThanOrEqual(32)
        expect(registered[q-1]).toBe(r)
      }
      const faces = group.children.filter(m => m.name === 'floating-rock')
      const materials = new Set(faces.map(m => (m as THREE.Mesh).material as THREE.MeshStandardMaterial))
      expect(new Set(faces.map(m => m.userData.terrainId)).size).toBe(3)
      expect(materials.size).toBe(2)
      for (const material of materials) {
        const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
        material.onBeforeCompile(shader,{} as THREE.WebGLRenderer)
        expect(shader.uniforms.swRockContact).toBe(rockContactAtlas(view,tracker)!.swRockContact)
        expect(shader.uniforms.swRockEcoMeta).toBe(uniforms.swRockEcoMeta)
      }
    } finally { tracker.disposeAll(); pack.disposeTextures?.() }
  }, 20000)

  it.each([['canyon-city','dry'],['cliff-fortress','coastal']] as const)('keeps %s exclusively in the hardy range', (name, biome) => {
    const scene = publishedScene(name,'player'), view = scene.floors.find(v => v.escarpments?.length)!
    const tracker = new ResourceTracker(), pack = createFantasyMedievalPack()
    vi.spyOn(pack,'getSurfaceMaterial').mockReturnValue({ color: '#929295', roughness: .82, metalness: 0 })
    try {
      bindRockMassScene(view,scene)
      buildTerrain(view,pack,tracker,'pure-3d',false,undefined,'high')
      const records = getRockEcologyRunoffs(tracker,view), slot = mountedSlot(view,tracker)
      expect(records.length).toBeGreaterThan(0)
      const flags = rockEcologyUniforms(tracker,view).swRockEcoFlags.value
      expect(flags.toArray()).toEqual([records.length,0,biome === 'dry' ? records.length : 0,biome === 'coastal' ? records.length : 0])
      for (const r of records) {
        expect(r).toMatchObject({ ecologyClass: biome, activeSpray: false })
        expect(slot(r.centerMm)).toBeGreaterThanOrEqual(33)
        expect(slot(r.centerMm)).toBeLessThanOrEqual(64)
      }
    } finally { tracker.disposeAll(); pack.disposeTextures?.() }
  }, 20000)
})

describe('instanced rock masses', () => {
  it('sends only mounted triangles and quality for a dense landscape without rock contacts', () => {
    const scene = publishedScene('atlantis', 'gm')
    const view = scene.floors[0], group = new THREE.Group(), tracker = new ResourceTracker()
    const calls: string[] = []
    const ground = tracker.trackGeometry(new THREE.BoxGeometry())
    let expected!: Uint8Array
    vi.stubGlobal('Worker', class {
      onmessage!: (event: { data: RockBakeResponse }) => void
      terminate() {}
      postMessage(task: RockBakeRequest, transfer: Transferable[]) {
        calls.push(task.kind)
        if (task.kind !== 'sky') return
        const input = structuredClone(task.input, { transfer })
        if (task.quality === 'high' && !('scene' in task) && !task.input.positionsMm.length) calls.push('transferred')
        const result = bakeSkyVisibility(input, { quality: task.quality })
        expected = result.visibility
        this.onmessage({ data: { kind: 'sky', id: task.id, result } })
      }
    })
    expect(startRockBakes(scene, 'high')).toBeUndefined()
    const release = startRockBakes(scene, 'high', undefined, true)
    try {
      const prepare = prepareRockBakes(scene, 'high', false)
      while (!prepare.next().done) { /* no rock plan required */ }
      const build = mountTerrainRocksSteps(group, view, scene, vi.fn(), tracker, 'high', 'pure-3d',
        { geology: geologyForView(view), skySurfaces: [ground] })
      for (let next = build.next(); !next.done; next = build.next()) expect(next.value).toBeUndefined()
      expect(calls).toEqual(['sky', 'transferred'])
      expect(ground.getAttribute(A4_SKY_VIS_ATTR).array).toEqual(expected)
    } finally { release?.(); tracker.disposeAll() }
  })

  it.each(['worker', 'flush'])('builds rock batches during the sky transfer and rejoins their exact lighting on %s', mode => {
    const scene = prepareSpatialScene(filterSceneForAudience(slopeWorld(), 'gm'))
    const view = scene.floors[0], group = new THREE.Group(), tracker = new ResourceTracker()
    const rock = instance(view)
    const plan = { audience: view.audience, floorId: view.floor.id, instances: [rock], protections: [], rejectedCount: 0 }
    const ground = tracker.trackGeometry(new THREE.BoxGeometry())
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const calls: string[] = []
    let sky!: Extract<RockBakeResponse, { kind: 'sky' }>
    let reply!: (message: RockBakeResponse) => void
    vi.stubGlobal('Worker', class {
      onmessage!: (event: { data: RockBakeResponse }) => void
      terminate() {}
      postMessage(task: RockBakeRequest, transfer: Transferable[]) {
        calls.push(task.kind)
        reply = data => this.onmessage({ data })
        if (task.kind === 'prepare') {
          reply({ kind: 'plans', exact: true, plans: [plan] })
          reply({ kind: 'contacts', floorId: view.floor.id, field: null })
        } else if (task.kind === 'sky') {
          const input = structuredClone(task.input, { transfer })
          sky = { kind: 'sky', id: task.id, result: bakeSkyVisibility(input, { quality: 'balanced' }) }
          calls.push(task.input.positionsMm.length ? 'copied' : 'transferred')
        } else if (task.kind === 'ecology') {
          reply({ kind: 'ecology', id: task.id, plan: { sourceId: view.sourceId, floorId: view.floor.id,
            audience: view.audience, pockets: [], cascades: [], runoffs: [], needsBotanicalAtlas: false,
            signature: 'test', rejectedCount: 0 } })
        }
      }
    })
    const release = startRockBakes(scene, 'balanced')
    try {
      const prepare = prepareRockBakes(scene, 'balanced')
      while (!prepare.next().done) { /* no frame wait for the staged plan */ }
      expect(rockPlanForView(view, scene)).toBe(plan)
      const build = mountTerrainRocksSteps(group, view, scene, vi.fn(), tracker, 'balanced', 'pure-3d', {
        geology: geologyForView(view), plan, skySurfaces: [ground], resolveMaterial: () => ({ material, repeat: [1, 1] }),
      })
      let step = build.next()
      while (!step.done && step.value !== 'frame') step = build.next()
      expect(calls).toEqual(['prepare', 'sky', 'transferred', 'ecology'])
      const mesh = group.getObjectByName(rock.archetype) as THREE.InstancedMesh
      expect(mesh.geometry.getAttribute(A4_INSTANCE_SKY_VIS_ATTR)).toBeUndefined()
      if (mode === 'worker') reply(sky)
      else build.next(true)
      finishBuild(build)
      const lighting = sky.result.visibility
      expect(ground.getAttribute(A4_SKY_VIS_ATTR).array).toEqual(lighting.slice(0, -1))
      expect(mesh.geometry.getAttribute(A4_INSTANCE_SKY_VIS_ATTR).array).toEqual(lighting.slice(-1))
      expect(group.userData.swSkyVisStats.receiverCount).toBe(lighting.length)
    } finally { release?.(); tracker.disposeAll() }
  })

  it('shades exposed instance faces independently and excludes their own structural boxes', () => {
    const view = filterWorldForAudience(createBlankWorld({ widthMm: 24000, heightMm: 18000 }), 'player')
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker(), group = new THREE.Group()
    const rocks = [6000,18000].map((x,i) => instance(view, {
      id: 'pillar' + i, rotationRad: [0,0,0], positionMm: { x, y: 6000, elevationMm: 1000 },
      proxyMm: { minX: x-1500, maxX: x+1500, minY: 4500, maxY: 7500, minElevationMm: 0, maxElevationMm: 3000 },
    }))
    const canopy = instance(view, { id: 'ledge', archetype: 'overhang-brow', rotationRad: [0,0,0],
      positionMm: { x: 6000, y: 6000, elevationMm: 3800 },
      proxyMm: { minX: 1000, maxX: 11000, minY: 1000, maxY: 11000, minElevationMm: 3300, maxElevationMm: 4300 } })
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    try {
      mountRockMasses(group,view,undefined,() => pack,tracker,'high','pure-3d',() => ({ material, repeat: [1,1] }),
        { audience: view.audience, floorId: view.floor.id, instances: [...rocks,canopy], protections: [], rejectedCount: 0 })
      const mesh = group.getObjectByName(rocks[0].archetype) as THREE.InstancedMesh
      expect([...mesh.geometry.getAttribute(A4_INSTANCE_SKY_VIS_ATTR).array]).toEqual([0,128])
    } finally { tracker.disposeAll(); pack.disposeTextures?.() }
  })

  it.each(['canyon-city','sky-island','cliff-fortress'])('keeps the complete %s player sky attributes under one MiB', name => {
    const scene = publishedScene(name,'player')
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    vi.spyOn(pack,'getSurfaceMaterial').mockReturnValue({ color: '#929295', roughness: .82, metalness: 0 })
    let bytes = 0, instances = 0
    try {
      for (const view of scene.floors) {
        if (view.floor.terrainDomain === 'none') continue
        bindRockMassScene(view,scene)
        const { group } = buildTerrain(view,pack,tracker,'pure-3d',false,undefined,'high')
        expect(group.userData[A4_PORTAL_USERDATA_KEY]).toEqual(extractExcavationApertures(view,geologyForView(view),scene))
        const stats = group.userData.swSkyVisStats
        const attributes = new Set<THREE.BufferAttribute>()
        group.traverse(node => {
          if (!(node instanceof THREE.Mesh)) return
          const geometry: THREE.BufferGeometry = node.geometry
          for (const [key,attr] of Object.entries(geometry.attributes)) {
            if (key !== A4_SKY_VIS_ATTR && !key.startsWith(A4_INSTANCE_SKY_VIS_ATTR)) continue
            expect(attr.normalized).toBe(true)
            expect(attr.itemSize).toBe(1)
            expect(attr.array).toBeInstanceOf(Uint8Array)
            attributes.add(attr as THREE.BufferAttribute)
          }
          if (node instanceof THREE.InstancedMesh && node.parent?.name === 'rock-masses') instances += node.count
        })
        const size = [...attributes].reduce((n,a) => n + a.array.byteLength,0)
        expect(size).toBe(stats.receiverCount)
        expect(stats.resolution).toBe(320)
        expect(stats.triangleCount).toBeGreaterThan(50000)
        bytes += size
      }
      expect(instances).toBeGreaterThan(0)
      expect(bytes).toBeGreaterThan(instances)
      expect(bytes).toBeLessThanOrEqual(1024 * 1024)
    } finally { tracker.disposeAll(); pack.disposeTextures?.() }
  }, 25000)

  it('preserves the unsplit Sky Island triangle allocation and matches each mounted host', () => {
    const scene = publishedScene('sky-island','player')
    const view = scene.floors.find(v => v.floor.terrainDomain === 'patches')!
    const tracker = new ResourceTracker(), pack = createFantasyMedievalPack()
    vi.spyOn(pack, 'getSurfaceMaterial').mockReturnValue({ color: '#929295', roughness: .82, metalness: 0 })
    try {
      bindRockMassScene(view, scene)
      const expected = new Map(compileRockMassPlan(view,scene).instances.map(i => [i.hostId, i.lithology]))
      const baseline = new THREE.Group(), material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
      mountRockMasses(baseline,view,scene,() => pack,tracker,'high','pure-3d',() => ({ material, repeat: [1,1] }))
      const { group } = buildTerrain(view,pack,tracker,'pure-3d',false,undefined,'high')
      const draws = (root: THREE.Group) => root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      const triangles = (meshes: THREE.InstancedMesh[]) => meshes.reduce((n, m) => n + m.geometry.index!.count*m.count/3, 0)
      const mounts = draws(group)
      expect(triangles(mounts)).toBe(triangles(draws(baseline)))
      expect(triangles(mounts)).toBe(179304)
      const blocks = mounts.filter(m => m.name === 'fissured-block')
      expect(triangles(blocks)).toBe(99584)
      expect(blocks.filter(m => m.geometry.index!.count / 3 === 1048).reduce((n,m) => n + m.count,0)).toBe(8)
      const hosts = new Map(group.children.filter(m => m.name === 'floating-rock')
        .map(m => [m.userData.terrainId, (m as THREE.Mesh).material as THREE.MeshStandardMaterial]))
      expect(hosts.size).toBe(3)
      expect(new Set(hosts.values()).size).toBe(2)
      for (const [id, host] of hosts) expect(rockFinish(host)?.lithology).toBe(expected.get(id))
      for (const batch of mounts) {
        expect(batch.castShadow).toBe(true)
        for (const { id } of batch.userData.rockMassHosts ?? []) expect(batch.material).toBe(hosts.get(id))
      }
    } finally { tracker.disposeAll(); pack.disposeTextures?.() }
  }, 20000)

  it.each([false, true])('leaves resources untouched for an empty plan, with a possible host: %s', eligible => {
    const scene = filterSceneForAudience(eligible ? slopeWorld() : createBlankWorld(), 'player'), view = scene.floors[0]
    usePlan(view, [])
    const tracker = new ResourceTracker(), group = new THREE.Group()
    const build = vi.spyOn(archetypes, 'buildRockArchetypeGeometry')
    const packFor = vi.fn(), resolveMaterial = vi.fn()
    mountRockMasses(group, view, scene, packFor, tracker, 'balanced', 'pure-3d', resolveMaterial)
    if (eligible) expect(compileRockMassPlan).toHaveBeenCalledExactlyOnceWith(view, scene)
    else expect(compileRockMassPlan).not.toHaveBeenCalled()
    expect([build, packFor, resolveMaterial].map(mock => mock.mock.calls.length)).toEqual([0, 0, 0])
    expect(group.children).toHaveLength(0)
    expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
    tracker.disposeAll()
  })

  it('shares archetypes between batches, bounds the transformed instances and picks the closest structural host', () => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    view.terrainAreas = view.terrainAreas.map(area => ({ ...area, id: 'island' }))
    const rock = instance(view, { hostId: view.floor.id + '|cliff-a' })
    const island = instance(view, { id: 'rock-b', hostKind: 'floating-island', hostId: 'island',
      positionMm: { x: 38000, y: 8000, elevationMm: 3100 }, rotationRad: [0, 0, 0] })
    const detail = { ...island, id: 'rock-c', role: 'detail' as const, positionMm: { ...island.positionMm, elevationMm: 8200 } }
    const granite = { ...rock, id: 'rock-d', lithology: 'granite' as const, positionMm: { ...rock.positionMm, x: 20000 } }
    const painted = { ...rock, id: 'rock-e', hostId: 'painted-cliff', positionMm: { ...rock.positionMm, x: 28000 } }
    usePlan(view, [rock, island, detail, granite, painted])
    const box = new THREE.BoxGeometry()
    box.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(72).fill(.7), 3))
    const build = vi.spyOn(archetypes, 'buildRockArchetypeGeometry').mockReturnValue(box)
    const attach = vi.spyOn(rockSurface, 'attachRockSurface')
    const computeBoundingSphere = THREE.InstancedMesh.prototype.computeBoundingSphere
    const computeBounds = vi.spyOn(THREE.InstancedMesh.prototype, 'computeBoundingSphere').mockImplementation(function (this: THREE.InstancedMesh) {
      expect(this.instanceMatrix.version).toBe(1)
      expect(this.instanceColor?.version).toBe(1)
      computeBoundingSphere.call(this)
    })
    const tracker = new ResourceTracker(), root = new THREE.Group()
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const paint = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const packFor = vi.fn()
    try {
      mountRockMasses(root, view, undefined, packFor, tracker, 'balanced', 'pure-3d', r => ({
        material: r.hostId === painted.hostId ? paint : material, repeat: [2, 2],
      }))
      const meshes = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      const structures = meshes.find(m => m.count === 3)!
      const debris = meshes.find(m => !m.userData.rockMassHosts)!
      const paintedBatch = meshes.find(m => m.material === paint)!
      expect(meshes.map(m => m.count)).toEqual([3, 1, 1])
      expect(build).toHaveBeenCalledExactlyOnceWith('sedimentary-pillar', 'low')
      expect(attach.mock.calls.map(([finish]) => finish)).toEqual([material, paint])
      expect(computeBounds).toHaveBeenCalledTimes(meshes.length)
      expect(meshes.every(m => m.geometry === box && m.frustumCulled && m.receiveShadow)).toBe(true)
      const selected = new Set<THREE.InstancedBufferAttribute>()
      const initial = box.getAttribute(A4_INSTANCE_SKY_VIS_ATTR)
      for (const batch of meshes) {
        const args = [{} as THREE.WebGLRenderer, new THREE.Scene(), new THREE.Camera(), box, material, new THREE.Group()] as const
        batch.onBeforeRender(...args)
        const attr = box.getAttribute(A4_INSTANCE_SKY_VIS_ATTR) as THREE.InstancedBufferAttribute
        expect(attr).toBeInstanceOf(THREE.InstancedBufferAttribute)
        expect(attr.normalized).toBe(true)
        expect(attr.array.byteLength).toBe(batch.count)
        selected.add(attr)
        batch.onAfterRender(...args)
        expect(box.getAttribute(A4_INSTANCE_SKY_VIS_ATTR)).toBe(initial)
      }
      expect(selected.size).toBe(meshes.length)
      expect([structures.material, debris.material, paintedBatch.material]).toEqual([material, material, paint])
      expect(paintedBatch.userData.rockMassHosts).toEqual([{ kind: 'escarpment', id: painted.hostId }])
      expect(material.vertexColors).toBe(true)
      expect([structures.castShadow, debris.castShadow, paintedBatch.castShadow]).toEqual([true, false, true])
      expect(structures.userData.rockMassHosts).toEqual([
        { kind: 'escarpment', id: 'cliff-a' }, { kind: 'terrain-area', id: 'island' }, { kind: 'escarpment', id: 'cliff-a' },
      ])
      expect(debris.userData.rockMassHosts).toBeUndefined()

      const matrix = new THREE.Matrix4()
      const position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3()
      structures.getMatrixAt(0, matrix)
      matrix.decompose(position, rotation, scale)
      for (const [i, target] of [4.2, 2.7, 5.6].entries()) expect(position.getComponent(i)).toBeCloseTo(target)
      for (const [i, target] of [2, 3, .8].entries()) expect(scale.getComponent(i)).toBeCloseTo(target)
      expect(rotation.angleTo(new THREE.Quaternion().setFromEuler(new THREE.Euler(...rock.rotationRad, 'YXZ')))).toBeCloseTo(0)
      const color = new THREE.Color()
      structures.getColorAt(0, color)
      for (const channel of color.toArray()) expect(channel).toBeCloseTo(rock.shade)
      const first = box.boundingSphere!.clone().applyMatrix4(matrix)
      structures.getMatrixAt(1, matrix)
      const combined = first.union(box.boundingSphere!.clone().applyMatrix4(matrix))
      structures.getMatrixAt(2, matrix)
      combined.union(box.boundingSphere!.clone().applyMatrix4(matrix))
      expect(structures.boundingSphere).toEqual(combined)

      root.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(38, 20, 8), new THREE.Vector3(0, -1, 0))
      const hits = ray.intersectObject(root)
      expect(hits[0]).toMatchObject({ object: structures, instanceId: 1 })
      expect(ray.intersectObject(debris)).toEqual([])
      expect(resolvePickHits3D(hits, { audience: 'gm' })).toEqual({ kind: 'terrainArea', id: 'island' })
      ray.ray.origin.set(4.2, 20, 5.6)
      const cliffHits = ray.intersectObject(root)
      const ground = new THREE.Object3D()
      ground.userData.pickTarget = { kind: 'terrainArea', id: 'ground' }
      expect(resolvePickHits3D([...cliffHits, { object: ground, distance: 20, point: new THREE.Vector3() }], { audience: 'gm' }))
        .toEqual({ kind: 'escarpment', id: 'cliff-a' })
      const wall = new THREE.Object3D()
      wall.userData.pickTarget = { kind: 'wall', id: 'wall' }
      expect(resolvePickHits3D([...cliffHits, { object: wall, distance: 1, point: new THREE.Vector3() }], { audience: 'gm' }))
        .toEqual({ kind: 'wall', id: 'wall' })
      const meshDispose = vi.spyOn(structures, 'dispose'), geometryDispose = vi.spyOn(box, 'dispose')
      tracker.disposeAll()
      expect(meshDispose).toHaveBeenCalledOnce()
      expect(geometryDispose).toHaveBeenCalledOnce()
    } finally {
      tracker.disposeAll()
    }
  })

  it('uses local paint or floor rock for heightfields and only picks authored terrain areas', () => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    const paint = { ...view.terrainAreas[0], id: 'paint', priority: 1, material: 'stone-floor' as const, packId: 'paint-pack' }
    view.terrainAreas = [paint, { ...paint, id: 'other-paint' }]
    const placed = (x: number, hostId: string, lithology: RockMassInstanceV3['lithology']) => instance(view, {
      id: 'outcrop-' + x, hostKind: 'heightfield', hostId, lithology,
      positionMm: { x, y: 5000, elevationMm: 4000 }, rotationRad: [0, 0, 0],
    })
    usePlan(view, [placed(4000, view.floor.id + '|paint', 'basalt'), placed(9000, 'other-paint', 'granite'),
      placed(14000, view.floor.id, 'basalt')])
    const base = createFantasyMedievalPack()
    const baseSurface = vi.fn(() => ({ color: '#505057', roughness: .94, metalness: 0 }))
    const paintSurface = vi.fn(() => ({ color: '#a85b48', roughness: .82, metalness: 0 }))
    const packFor = makePackResolver({ ...base, getSurfaceMaterial: baseSurface }, new Map([
      ['paint-pack', { ...base, id: 'paint-pack', getSurfaceMaterial: paintSurface }],
    ]))
    const tracker = new ResourceTracker(), root = new THREE.Group()
    const attach = vi.spyOn(rockSurface, 'attachRockSurface')
    try {
      mountRockMasses(root, view, undefined, packFor, tracker, 'balanced', 'pure-3d')
      const [painted, unpainted] = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
      expect([painted.count, unpainted.count]).toEqual([2, 1])
      expect(painted.material.color.getHexString()).toBe('a85b48')
      expect(unpainted.material.color.getHexString()).toBe('505057')
      expect(paintSurface).toHaveBeenCalledExactlyOnceWith(THREE, 'stone-floor')
      expect(baseSurface).toHaveBeenCalledExactlyOnceWith(THREE, 'ground-rock')
      expect(attach.mock.calls.map(([finish]) => finish)).toEqual([painted.material, unpainted.material])
      expect(painted.userData.rockMassHosts).toEqual([{ kind: 'terrain-area', id: 'paint' }, { kind: 'terrain-area', id: 'other-paint' }])

      root.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(4, 20, 5), new THREE.Vector3(0, -1, 0))
      const paintedHits = ray.intersectObject(root)
      expect(paintedHits[0]).toMatchObject({ object: painted, instanceId: 0 })
      expect(resolvePickHits3D(paintedHits, { audience: 'gm' })).toEqual({ kind: 'terrainArea', id: 'paint' })
      ray.ray.origin.x = 14
      const fallback = ray.intersectObject(root)
      expect(fallback[0]).toMatchObject({ object: unpainted, instanceId: 0 })
      expect(resolvePickHits3D(fallback, { audience: 'gm' })).toBeNull()
    } finally {
      tracker.disposeAll()
      base.disposeTextures?.()
    }
  })

  it.each(['balanced', 'high'] as const)('selects the %s archetype and debris shadow budgets', quality => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    const small = instance(view, { role: 'detail', archetype: 'talus-boulder', scaleM: [.7, .55, .4] })
    const large = { ...small, id: 'large', scaleM: [1.3, .9, .8] as const }
    const scree = { ...small, id: 'scree', archetype: 'talus-scree' as const }
    usePlan(view, [small, large, scree])
    const tracker = new ResourceTracker(), material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const root = new THREE.Group(), build = vi.spyOn(archetypes, 'buildRockArchetypeGeometry')
    try {
      mountRockMasses(root, view, undefined, vi.fn(), tracker, quality, 'blend-2d', () => ({ material, repeat: [1, 1] }))
      const meshes = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      expect(meshes.map(m => [m.count, m.castShadow])).toEqual(quality === 'high' ? [[2, true], [1, true]] : [[1, false], [1, true], [1, false]])
      expect(build.mock.calls).toEqual([['talus-boulder', quality === 'high' ? 'high' : 'low'], ['talus-scree', quality === 'high' ? 'high' : 'low']])
    } finally {
      tracker.disposeAll()
    }
  })

  it('keeps the largest rocks detailed while limiting triangle submissions for dense instances', () => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    const instances = Array.from({ length: 308 }, (_, i) => instance(view, {
      id: 'rock-' + i, archetype: 'fissured-block', positionMm: { x: i * 100, y: 5000, elevationMm: 4000 },
      scaleM: i === 307 ? [12, 6, 8] : [2, 1, 3],
    }))
    usePlan(view, instances)
    const tracker = new ResourceTracker(), root = new THREE.Group()
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    try {
      root.position.set(1.25, .5, -.75)
      const surfaces = mountRockMasses(root, view, undefined, vi.fn(), tracker, 'high', 'pure-3d', () => ({ material, repeat: [1, 1] }))
      const batches = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      expect(batches).toHaveLength(2)
      const [fine, coarse] = batches
      expect(fine.count + coarse.count).toBe(instances.length)
      expect(fine.geometry.index!.count).toBeGreaterThan(coarse.geometry.index!.count)
      const triangles = (fine.geometry.index!.count * fine.count + coarse.geometry.index!.count * coarse.count) / 3
      expect(triangles).toBeLessThanOrEqual(100_000)
      const matrix = new THREE.Matrix4()
      fine.getMatrixAt(0, matrix)
      expect(new THREE.Vector3().setFromMatrixScale(matrix).toArray()).toEqual([12, 8, 6].map(x => expect.closeTo(x)))
      expect(surfaces).toMatchObject({ sourceId: view.sourceId, floorId: view.floor.id, audience: 'gm', quality: 'high' })
      expect(surfaces.meshes).toHaveLength(instances.length)
      const first = surfaces.meshes[0]
      expect(first).toMatchObject({ id: 'rock-307', hostId: 'cliff-a', hostKind: 'escarpment' })
      expect(first.indices).toEqual(fine.geometry.index!.array)
      expect(first.indices).not.toBe(fine.geometry.index!.array)
      expect(surfaces.meshes[fine.count].indices).toEqual(coarse.geometry.index!.array)
      fine.updateWorldMatrix(true, false)
      matrix.premultiply(fine.matrixWorld)
      const p = new THREE.Vector3()
      const vertices = fine.geometry.getAttribute('position')
      const exact = Array.from({ length: vertices.count }, (_, i) => {
        p.fromBufferAttribute(vertices, i).applyMatrix4(matrix)
        return [p.x, p.z, p.y].map(metres => Math.round(metres * 1000))
      })
      expect(Array.from(first.positionsMm)).toEqual(exact.flat())
      expect(first.boundsMm).toEqual({
        minX: Math.min(...exact.map(p => p[0])), maxX: Math.max(...exact.map(p => p[0])),
        minY: Math.min(...exact.map(p => p[1])), maxY: Math.max(...exact.map(p => p[1])),
        minElevationMm: Math.min(...exact.map(p => p[2])), maxElevationMm: Math.max(...exact.map(p => p[2])),
      })
    } finally { tracker.disposeAll() }
  })

  it('charges both finishes returned by an external resolver to the original rock cohort', () => {
    const view = filterWorldForAudience(slopeWorld(), 'gm')
    const instances = Array.from({ length: 312 }, (_, i) => instance(view, {
      id: 'block-' + i, hostId: i < 88 ? 'host-a' : 'host-b', archetype: 'fissured-block',
      lithology: i < 88 ? 'basalt' : 'granite', scaleM: i >= 304 ? [6, 3, 4] : [2, 1, 3],
    }))
    usePlan(view, instances)
    const tracker = new ResourceTracker(), root = new THREE.Group()
    const a = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const b = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    try {
      mountRockMasses(root, view, undefined, vi.fn(), tracker, 'high', 'pure-3d', rock => ({
        material: rock.lithology === 'basalt' ? a : b, repeat: [1, 1],
      }))
      const draws = root.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      expect([rockFinish(a)?.lithology, rockFinish(b)?.lithology]).toEqual(['basalt', 'granite'])
      expect(draws.reduce((sum, mesh) => sum + mesh.geometry.index!.count * mesh.count / 3, 0)).toBe(99584)
      expect(draws.find(m => m.geometry.index!.count === 1048 * 3)).toMatchObject({ count: 8, material: b })
      for (const mesh of draws) expect(mesh.userData.rockMassHosts).toEqual(Array(mesh.count).fill({
        kind: 'escarpment', id: mesh.material === a ? 'host-a' : 'host-b',
      }))
    } finally { tracker.disposeAll() }
  })

  it('uses Three’s instance-aware normal transform and projects positions through the instance matrix', () => {
    const view = filterWorldForAudience(createBlankWorld(), 'gm'), tracker = new ResourceTracker()
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    material.customProgramCacheKey = () => 'host-material'
    try {
      rockSurface.attachRockSurface(material, view, tracker, 'high', [1, 1])
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      expect(shader.vertexShader).toContain('#ifdef USE_INSTANCING\n  swWorldPos = instanceMatrix * swWorldPos;\n#endif')
      expect(shader.vertexShader).toContain('swRockPosition = (modelMatrix * swWorldPos).xyz;')
      expect(shader.vertexShader).toContain('#include <defaultnormal_vertex>')
      expect(THREE.ShaderChunk.defaultnormal_vertex).toContain('transformedNormal /= vec3( dot( im[ 0 ], im[ 0 ] )')
      expect(shader.fragmentShader).toContain('normalize(vNormal * mat3(viewMatrix))')
      expect(material.customProgramCacheKey()).toBe('host-material/rock/sw-indirect')
    } finally {
      tracker.disposeAll()
    }
  })

  it('mounts real sculpted rocks beside the geology and shares the welded host finish', () => {
    const world = createBlankWorld({ widthMm: 14000, heightMm: 10000 })
    const floorId = world.floors[0].id
    world.escarpments = [{ id: 'cliff', floorId, highSide: 'left', visibility: 'public', seed: 19,
      guideMm: [{ x: 0, y: 4800 }, { x: 14000, y: 4800 }],
      stations: [0, 14000].map(distanceMm => ({ distanceMm, topElevationMm: 7500, bottomElevationMm: 0 })) }]
    const scene = filterSceneForAudience(world, 'gm'), pack = createFantasyMedievalPack()
    const { engine } = buildTestEngine()
    try {
      engine.loadView(scene.floors[0], pack, { spatial: { scene, composition: 'single' } })
      const terrain = engine.getViewportRoot()!.getObjectByName('terrain')!
      const cliff = terrain.children.find(node => node.userData.pickTarget?.id === 'cliff') as THREE.Mesh
      const rocks = terrain.getObjectByName('rock-masses')!.children as THREE.InstancedMesh[]
      expect(compileRockMassPlan).toHaveBeenCalledWith(expect.objectContaining({ audience: 'gm' }), scene)
      expect(rocks.length).toBeGreaterThan(0)
      expect(rocks.length).toBeLessThanOrEqual(16)
      expect(rocks.every(rock => rock.material === cliff.material && rock.geometry.hasAttribute('color'))).toBe(true)
      expect(rocks.flatMap(rock => rock.userData.rockMassHosts ?? [])).toContainEqual({ kind: 'escarpment', id: 'cliff' })
    } finally {
      engine.dispose()
      pack.disposeTextures?.()
    }
  })
})

it.each(['balanced', 'high'] as const)('upgrades only managed rock display geometry after a %s mount', quality => {
  const view = filterWorldForAudience(createBlankWorld(), 'gm')
  const tracker = new ResourceTracker(), group = new THREE.Group()
  const details = new TerrainRockDetails()
  const structural = instance(view, { positionMm: { x: 4000, y: 6000, elevationMm: 2700 } })
  const debris = instance(view, { id: 'debris', role: 'detail', positionMm: { x: 8000, y: 6000, elevationMm: 2700 } })
  const material = tracker.trackMaterial(new THREE.MeshStandardMaterial())
  const sculpt = vi.spyOn(archetypes, 'buildRockArchetypeGeometry')
  try {
    mountTerrainRocks(group, view, undefined, vi.fn(), tracker, quality, 'pure-3d', {
      plan: { audience: view.audience, floorId: view.floor.id, instances: [structural, debris], protections: [], rejectedCount: 0 },
      resolveMaterial: () => ({ material, repeat: [1, 1] }), details,
    })
    details.apply?.({ rockDetail: 'basic', edgeFoliage: false })
    const root = group.getObjectByName('rock-masses')!
    const [rock, loose] = root.children as THREE.InstancedMesh[]
    const original = rock.geometry
    const ray = new THREE.Raycaster(new THREE.Vector3(4, 10, 6), new THREE.Vector3(0, -1, 0))
    group.updateMatrixWorld(true)
    const hit = ray.intersectObject(rock)[0]
    expect(hit?.instanceId).toBe(0)
    expect(sculpt.mock.calls.map(([, lod]) => lod)).toEqual(['low'])
    expect(loose.castShadow).toBe(false)

    details.apply?.({ rockDetail: 'full', edgeFoliage: false })
    expect(loose.castShadow).toBe(true)
    expect(rock.geometry).toBe(original)
    details.advance(true)
    expect(root.children[0]).toBe(rock)
    expect(rock.geometry).not.toBe(original)
    expect(rock.geometry.hasAttribute(A4_INSTANCE_SKY_VIS_ATTR)).toBe(true)
    expect(ray.intersectObject(rock)[0].distance).toBe(hit.distance)
    const release = vi.fn()
    rock.geometry.addEventListener('dispose', release)

    details.apply?.({ rockDetail: 'standard', edgeFoliage: false })
    expect(release).toHaveBeenCalled()
    expect(rock.geometry).toBe(original)
    expect(loose.castShadow).toBe(false)
    expect(ray.intersectObject(rock)[0].distance).toBe(hit.distance)
    details.advance(true)
    expect(original.hasAttribute(A4_INSTANCE_SKY_VIS_ATTR)).toBe(true)
  } finally { tracker.disposeAll() }
})

describe('clay inspection', () => {
  it('draws a neutral shadow pass and restores materials, transparency, visibility, lighting and postprocessing', () => {
    const { engine, renderer, composite, frame } = buildTestEngine()
    const pack = createFantasyMedievalPack(), view = filterWorldForAudience(createBlankWorld(), 'player')
    const tracker = new ResourceTracker(), layer = tracker.trackObject(new THREE.Group())
    const box = tracker.trackGeometry(new THREE.BoxGeometry())
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({ color: '#828e70', vertexColors: true }))
    const glass = tracker.trackMaterial(new THREE.MeshPhysicalMaterial({ transmission: .5 }))
    const cutout = tracker.trackMaterial(new THREE.MeshStandardMaterial({ alphaTest: .5, alphaToCoverage: true }))
    const vineMaterial = tracker.trackMaterial(new THREE.MeshStandardMaterial())
    const hiddenMaterial = tracker.trackMaterial(new THREE.MeshBasicMaterial({ visible: false }))
    const cover = tracker.trackMaterial(new THREE.MeshBasicMaterial({ color: '#15181c' }))
    const rocks = new THREE.InstancedMesh(box, material, 1)
    rocks.setColorAt(0, new THREE.Color(.7, .8, .9))
    tracker.trackInstance(rocks)
    const roots = new THREE.Mesh(box, material), water = new THREE.Mesh(box, material)
    roots.name = 'hanging-roots'
    water.name = 'water-surface'
    const vegetation = ['natural-grass', 'nearby-canopy-leaves', 'contact-foliage-vine'].map(name => {
      const mesh = new THREE.InstancedMesh(box, material, 1)
      mesh.name = name
      mesh.castShadow = true
      tracker.trackInstance(mesh)
      return mesh
    })
    const card = new THREE.Mesh(box, cutout)
    card.castShadow = true
    const facadeVine = new THREE.Mesh(box, vineMaterial)
    facadeVine.name = 'facade-ivy-stem'
    const mask = new THREE.Group().add(new THREE.Mesh(box, cover))
    mask.userData.privacyMask = true
    const hidden = new THREE.Mesh(box, material)
    hidden.visible = false
    const panes = new THREE.Mesh(box, [material, glass, cutout, hiddenMaterial, vineMaterial, material])
    const paneMaterials = panes.material
    const lamp = new THREE.PointLight('#ffa800', 2)
    layer.add(rocks, roots, water, mask, hidden, panes, card, facadeVine, lamp, ...vegetation)
    let scene!: THREE.Scene
    engine.registerLayer(ctx => {
      scene = ctx.scene
      scene.add(layer)
      return { preservesStaticMeshes: true, sync() {}, dispose() { layer.removeFromParent() } }
    })
    try {
      engine.setRenderProfile({ preset: 'high', overrides: { shadows: 'off' } })
      engine.loadView(view, pack)
      engine.setArtStyle2D('tea')
      const normalFilter = renderer.domElement.style.filter
      const normalFog = scene.fog, normalLights = scene.children.filter(node => node instanceof THREE.Light)
      const normalSun = normalLights.find(light => light instanceof THREE.DirectionalLight) as THREE.DirectionalLight
      const normalShadowSize = normalSun.shadow.mapSize.clone()
      const normalEnvironment = tracker.trackTexture(new THREE.Texture())
      scene.environment = normalEnvironment
      frame()
      expect(scene.overrideMaterial).toBeNull()
      expect(composite).toHaveBeenCalled()
      expect(renderer.domElement.style.filter).toBe(normalFilter)
      const normalExposure = renderer.toneMappingExposure
      const color = rocks.instanceColor
      const { enabled, type, autoUpdate } = renderer.shadowMap
      composite.mockClear()
      let clay!: THREE.MeshStandardMaterial
      renderer.render.mockImplementationOnce(active => {
        clay = active.overrideMaterial as THREE.MeshStandardMaterial
        expect(clay).toMatchObject({ roughness: .9, metalness: 0, vertexColors: false, map: null })
        expect(clay.color.getHexString()).toBe('b8b4ae')
        expect((active.background as THREE.Color).getHexString()).toBe('d8dde4')
        expect(active.fog).toBeNull()
        expect(active.environment).toBeNull()
        const lights: THREE.Light[] = []
        active.traverseVisible(node => { if (node instanceof THREE.Light) lights.push(node) })
        const [sun, fill] = lights as [THREE.DirectionalLight, THREE.HemisphereLight, THREE.AmbientLight]
        const direction = sun.getWorldPosition(new THREE.Vector3()).sub(sun.target.getWorldPosition(new THREE.Vector3())).normalize()
        expect(direction.z).toBeGreaterThan(.6)
        expect(direction.y).toBeGreaterThan(.3)
        expect(direction.y).toBeLessThan(.5)
        expect(fill.groundColor.getHexString()).toBe('c5c0b9')
        expect(fill.intensity).toBe(.9)
        expect(sun.shadow.mapSize.toArray()).toEqual([1024, 1024])
        expect(sun.castShadow).toBe(true)
        expect(renderer.shadowMap).toMatchObject({ enabled: true, type: THREE.PCFShadowMap, autoUpdate: true })
        expect(renderer.toneMappingExposure).toBe(1)
        expect([roots, water, hidden, glass, cutout, vineMaterial, hiddenMaterial, lamp, ...vegetation].every(node => !node.visible)).toBe(true)
        expect(panes.material).toBe(paneMaterials)
        expect(material.visible).toBe(true)
        expect([mask.visible, cover.visible, cover.allowOverride, cover.transparent]).toEqual([true, true, false, false])
        expect(rocks.material).toBe(material)
        expect(rocks.instanceColor).toBe(color)
        const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof clay.onBeforeCompile>[0]
        clay.onBeforeCompile(shader, renderer as unknown as THREE.WebGLRenderer)
        expect(shader.vertexShader).toContain('vColor = vec4(1.0);')
        expect(shader.fragmentShader).toBe(THREE.ShaderLib.standard.fragmentShader)
        expect(shader.uniforms.swRockEcoTint).toBeUndefined()
      })
      engine.setClayInspectionMode(true)
      expect(composite).not.toHaveBeenCalled()
      expect(renderer.domElement.style.filter).toBe('')
      const dispose = vi.spyOn(clay, 'dispose')
      expect(scene.overrideMaterial).toBeNull()
      expect(scene.fog).toBe(normalFog)
      expect(scene.environment).toBe(normalEnvironment)
      expect(scene.background).toBeNull()
      expect(scene.children.filter(node => node instanceof THREE.Light)).toEqual(normalLights)
      expect(normalSun.shadow.mapSize).toEqual(normalShadowSize)
      expect([roots, water, glass, cutout, vineMaterial, lamp, ...vegetation].every(node => node.visible)).toBe(true)
      expect([hidden.visible, hiddenMaterial.visible, cover.allowOverride]).toEqual([false, false, true])

      renderer.render.mockImplementationOnce(() => { throw new Error('draw failed') })
      expect(() => engine.capturePng()).toThrow('draw failed')
      expect(scene.overrideMaterial).toBeNull()
      expect(scene.environment).toBe(normalEnvironment)
      expect([glass.visible, cutout.visible, roots.visible, normalSun.visible, cover.allowOverride]).toEqual([true, true, true, true, true])
      engine.setArtStyle2D('lineArt')
      engine.setClayInspectionMode(false)
      expect(renderer.shadowMap).toMatchObject({ enabled, type, autoUpdate })
      expect(renderer.toneMappingExposure).toBeCloseTo(normalExposure)
      expect(renderer.domElement.style.filter).toContain('grayscale')
      expect(dispose).toHaveBeenCalledOnce()
      expect(composite).toHaveBeenCalledOnce()
      expect(rocks.material).toBe(material)
      expect(rocks.instanceColor).toBe(color)
    } finally {
      engine.dispose()
      tracker.disposeAll()
      pack.disposeTextures?.()
    }
  })

  it.each([['?clay=1', true], ['?clay=0', false]])('reads %s during initialization', (search, enabled) => {
    vi.stubGlobal('window', { location: { search } })
    const { engine, renderer, frame } = buildTestEngine()
    try {
      renderer.render.mockImplementationOnce(scene => { expect(!!scene.overrideMaterial).toBe(enabled) })
      frame()
      expect(renderer.render).toHaveBeenCalledOnce()
    } finally {
      engine.dispose()
    }
  })
})
