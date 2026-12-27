import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, createNaturalSurface, filterWorldForAudience, RENDER_PRESETS, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { compileGeology, compileRockMassPlan, createEmptyHeightfield, encodeHeightfieldRle, geologyForView, type GeologyFacetV2 } from '@sceneweave/terrain'
import * as terrainPlanner from '@sceneweave/terrain'
import { mountGeologicalGround } from './geology-render.js'
import { finishBuild } from './build-steps.js'
import { createNaturalGround } from './natural-ground.js'
import { sampleSize } from './natural-samples.js'
import * as edgeFoliage from './edge-foliage.js'
import * as atlasBinding from './rock-contact-atlas.js'
import * as rockEcology from './rock-ecology.js'
import * as rockSurface from './rock-surface.js'
import { rockContactAtlas } from './rock-contact-atlas.js'
import type { RockBakeRequest, RockBakeResponse } from './rock-bake.js'
import { rockPbrGpuBytes } from './rock-pbr.js'
import { rockFinish } from './rock-finish.js'
import { mountSurfaceDetails } from './surface-visuals.js'
import { ResourceTracker } from './resource-tracker.js'
import { pickPropPlacement3D } from './placement.js'
import { tintLandscape } from './geology-landscape.js'
import { buildTerrain, buildTerrainSteps, setFluidShelter } from './terrain.js'
import { A4_INSTANCE_SKY_VIS_ATTR, A4_SKY_VIS_ATTR } from './a4-contract.js'

const p = (x: number, y: number) => ({ x, y })
const rect = (a: number, b: number, c: number, d: number) => [p(a, b), p(c, b), p(c, d), p(a, d)]

function view() {
  return filterWorldForAudience(createBlankWorld({ widthMm: 12000, heightMm: 10000 }), 'gm')
}

function render(v: WorldViewV2, run: (group: THREE.Group, surfaces: readonly THREE.Mesh[]) => void) {
  const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
  try {
    const terrain = buildTerrain(v, pack, tracker)
    terrain.group.updateMatrixWorld(true)
    terrain.animate(.5)
    run(terrain.group, terrain.fluidSurfaces)
  } finally {
    tracker.disposeAll()
    pack.disposeTextures?.()
  }
}

function raised(v: WorldViewV2, fn: (x: number, y: number) => number) {
  v.floor = { ...v.floor, heightfield: { cellSizeMm: 1000, originMm: p(0, 0), cols: 13, rows: 11,
    rleMm: encodeHeightfieldRle(Array.from({ length: 143 }, (_, i) => fn(i % 13, Math.floor(i / 13)))) } }
}

function covers(geometry: THREE.BufferGeometry, x: number, y: number, z: number) {
  const a = geometry.getAttribute('position')
  for (let i = 0; i < a.count; i++) if (Math.abs(a.getX(i) - x) + Math.abs(a.getY(i) - y) + Math.abs(a.getZ(i) - z) < .001) return true
  return false
}

describe('runtime terrain detail', () => {
  it.each(['draft', 'clay'] as const)('keeps a %s cold mount structural and upgrades it in place', preset => {
    const v = filterWorldForAudience(createBlankWorld({ widthMm: 64000, heightMm: 32000 }), 'gm')
    const field = createEmptyHeightfield(v.boundsMm)
    v.floor = { ...v.floor, nature: createNaturalSurface(), heightfield: { ...field,
      rleMm: encodeHeightfieldRle(Array.from({ length: field.cols * field.rows }, (_, i) =>
        Math.min(8000, Math.max(0, 2 * (19000 - Math.floor(i / field.cols) * field.cellSizeMm))))) } }
    v.environment = { ...v.environment, landscape: { baseFloorId: v.floor.id } }
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    const planEcology = vi.spyOn(terrainPlanner, 'planEdgeEcology')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('createImageBitmap', vi.fn())
    vi.stubGlobal('OffscreenCanvas', vi.fn())
    try {
      const low = RENDER_PRESETS[preset]
      const terrain = buildTerrain(v, pack, tracker, 'pure-3d', true, undefined, 'balanced',
        undefined, undefined, undefined, true, { features: low })
      mountSurfaceDetails(terrain.group, v, tracker, { pack, quality: 'balanced' }, terrain)
      const ground = terrain.group.getObjectByName('terrain-ground') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof ground.material.onBeforeCompile>[0]
      ground.material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      expect(shader.uniforms.naturalDetail.value).toBeNull()
      expect(ground.material.map?.name).toBe('Natural ground albedo')
      const rocks = terrain.group.getObjectByName('rock-masses')
      expect(rocks?.children.length).toBeGreaterThan(0)
      expect(terrain.pendingDetails).toBe(false)
      expect(terrain.grass).toBeUndefined()
      expect(terrain.edgeEcology).toBeUndefined()
      expect(ground.geometry.hasAttribute(A4_SKY_VIS_ATTR)).toBe(false)
      expect(rockPbrGpuBytes(tracker)).toBe(0)
      expect(fetch).not.toHaveBeenCalled()
      expect(planEcology).not.toHaveBeenCalled()
      vi.unstubAllGlobals()

      const terminate = vi.fn()
      const messages: RockBakeRequest[] = []
      let reply: ((data: RockBakeResponse) => void) | undefined
      vi.stubGlobal('Worker', class {
        onmessage!: (event: { data: RockBakeResponse }) => void
        terminate = terminate
        postMessage(data: RockBakeRequest) {
          messages.push(data)
          reply = data => this.onmessage({ data })
        }
      })
      terrain.applyRenderFeatures!(RENDER_PRESETS.high)
      expect(terrain.pendingDetails).toBe(true)
      expect(terrain.hasActiveDetailWorker).toBe(false)
      for (let frame = 0; frame < 20 && !messages.length; frame++) expect(terrain.advanceDetails!()).toBe(true)
      expect(messages[0]).toMatchObject({ kind: 'prepare', local: true })
      expect(terrain.hasActiveDetailWorker).toBe(true)
      terrain.applyRenderFeatures!(low)
      expect(terminate).toHaveBeenCalledOnce()
      expect(terrain.hasActiveDetailWorker).toBe(false)
      reply?.({ kind: 'plans', exact: true, plans: [compileRockMassPlan(v)] })
      expect(terrain.advanceDetails!()).toBe(false)
      expect(planEcology).not.toHaveBeenCalled()

      terrain.applyRenderFeatures!(RENDER_PRESETS.high)
      expect(terrain.advanceDetails!(true)).toBe(false)
      expect(terrain.grass?.group.parent).toBe(terrain.group)
      expect(planEcology).toHaveBeenCalledOnce()
      expect(shader.uniforms.naturalDetail.value).toBeInstanceOf(THREE.DataArrayTexture)
      expect(ground.geometry.hasAttribute(A4_SKY_VIS_ATTR)).toBe(true)
      const atlas = rockContactAtlas(v, tracker)
      expect(atlas).toBeDefined()
      const disposed = vi.fn()
      atlas!.swRockContact.value.addEventListener('dispose', disposed)
      terrain.applyRenderFeatures!(low)
      expect(disposed).toHaveBeenCalledOnce()
      expect(shader.uniforms.naturalDetail.value).toBeNull()
      expect(terrain.grass).toBeUndefined()
      expect(terrain.edgeEcology).toBeUndefined()
      expect(ground.geometry.hasAttribute(A4_SKY_VIS_ATTR)).toBe(false)
      expect(rockPbrGpuBytes(tracker)).toBe(0)
      expect(terrain.group.getObjectByName('terrain-ground')).toBe(ground)
      expect(terrain.group.getObjectByName('rock-masses')).toBe(rocks)
    } finally {
      tracker.disposeAll()
      pack.disposeTextures?.()
      planEcology.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})

describe('spatial terrain in the ordinary Three scene', () => {
  it.each(['sampled', 'geological'])('applies sky visibility without toe paint on custom %s ground', path => {
    const v = view()
    raised(v, () => 100)
    if (path === 'geological') v.environment = { ...v.environment, landscape: { baseFloorId: v.floor.id } }
    v.terrainAreas[0].surfaceAssetRef = { source: 'pack', packId: 'test', surfaceKey: 'paint' }
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    try {
      const terrain = buildTerrain(v,pack,tracker,'pure-3d',false)
      mountSurfaceDetails(terrain.group,v,tracker,{ pack, quality: 'balanced' },terrain)
      const mesh = terrain.group.getObjectByName('terrain-ground') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      const attribute = mesh.geometry.getAttribute(A4_SKY_VIS_ATTR)
      expect(attribute.count).toBe(mesh.geometry.getAttribute('position').count)
      expect(attribute.getX(0)).toBe(1)
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof mesh.material.onBeforeCompile>[0]
      mesh.material.onBeforeCompile(shader,{} as THREE.WebGLRenderer)
      expect(shader.uniforms.swSkyVisStrength).toBeDefined()
      expect(shader.uniforms.swIndirectCapture).toBeDefined()
      expect(shader.fragmentShader.match(/reflectedLight.indirectDiffuse \*=/g)).toHaveLength(1)
      expect(shader.fragmentShader).not.toContain('swGroundPigment')
    } finally { tracker.disposeAll(); pack.disposeTextures?.() }
  })

  it('mounts a public unframed opening and split vertex visibility only in the live projection', () => {
    const v = view(), floorId = v.floor.id
    v.escarpments = [{ id: 'ridge', floorId, visibility: 'public', highSide: 'left',
      guideMm: [p(0,6500),p(12000,6500)], stations: [0,12000].map(distanceMm => ({
        distanceMm, topElevationMm: 9000, bottomElevationMm: 0,
      })) }]
    v.excavations = [1500,7000].map((x,i) => ({
      id: 'tunnel' + i, floorId, terrainFloorId: floorId, visibility: i ? 'gm' : 'public', entranceFrame: 'none',
      polygonMm: rect(x,2500,x+3000,7600), bottomElevationMm: 100, clearHeightMm: 4000, ceiling: { kind: 'flat' },
    }))
    const pack = createFantasyMedievalPack()
    const dynamic = new ResourceTracker(), isolated = ResourceTracker.buildStatic(() => new ResourceTracker())
    try {
      const live = buildTerrain(v,pack,dynamic,'pure-3d',false)
      const frozen = buildTerrain(v,pack,isolated,'pure-3d',false)
      const portals = live.group.userData[terrainPlanner.A4_PORTAL_USERDATA_KEY]
      expect(portals.length).toBeGreaterThan(0)
      expect(portals).toEqual(terrainPlanner.extractExcavationApertures(v))
      expect(portals.every((a: terrainPlanner.PortalApertureV3) => a.spaceId === 'tunnel0')).toBe(true)
      expect(live.group.getObjectByName('excavation-frame')).toBeUndefined()
      expect(frozen.group.userData[terrainPlanner.A4_PORTAL_USERDATA_KEY]).toBeUndefined()
      expect(frozen.group.userData.swSkyVisStats).toBeUndefined()
      frozen.group.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return
        expect(node.geometry.hasAttribute(A4_SKY_VIS_ATTR)).toBe(false)
        expect(node.geometry.hasAttribute(A4_INSTANCE_SKY_VIS_ATTR)).toBe(false)
      })
      let bytes = 0
      for (const mesh of live.group.children) {
        if (!(mesh instanceof THREE.Mesh) || !mesh.userData.weldedTerrain) continue
        const attribute = mesh.geometry.getAttribute(A4_SKY_VIS_ATTR)
        expect(attribute).toBeInstanceOf(THREE.Uint8BufferAttribute)
        expect(attribute.normalized).toBe(true)
        expect(attribute.array.byteLength).toBe(mesh.geometry.getAttribute('position').count)
        bytes += attribute.array.byteLength
        if (mesh.name === 'excavation-shell') expect(attribute.array.some((n: number) => n <= 120)).toBe(true)
      }
      expect(bytes).toBeGreaterThan(0)
      expect(live.group.userData.swSkyVisStats.resolution).toBe(192)
    } finally {
      dynamic.disposeAll()
      isolated.disposeAll()
      pack.disposeTextures?.()
    }
  })

  it('uploads both natural control layers even when the worker finishes after ground construction', () => {
    const v = view(), tracker = new ResourceTracker()
    v.floor.nature = createNaturalSurface()
    const bounds = { minX: 0, minZ: 0, maxX: 12, maxZ: 10 }
    const { width, height } = sampleSize(bounds)
    const channels = () => new Uint8Array(width * height * 4)
    const previous = { view: v, colors: channels(), biomes: channels(), controls: channels() }
    try {
      const ground = finishBuild(createNaturalGround(v, bounds, tracker, previous))!
      const material = ground.apply(tracker.trackGeometry(new THREE.PlaneGeometry()))
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      previous.biomes.fill(57)
      previous.controls.fill(136)
      const layers = shader.uniforms.naturalLayers.value as THREE.DataArrayTexture
      expect(layers.image.depth).toBe(2)
      const data = layers.image.data!
      expect(data[0]).toBe(57)
      expect(data[previous.biomes.length]).toBe(136)
    } finally { tracker.disposeAll() }
  })

  it.each(['sampled', 'geological'] as const)('mounts the heightfield rock plan once on %s ground', path => {
    const v = filterWorldForAudience(createBlankWorld({ widthMm: 64000, heightMm: 32000 }), 'gm')
    const field = createEmptyHeightfield(v.boundsMm)
    v.floor = { ...v.floor, heightfield: { ...field,
      rleMm: encodeHeightfieldRle(Array.from({ length: field.cols * field.rows }, (_, i) =>
        Math.min(8000, Math.max(0, 2 * (19000 - Math.floor(i / field.cols) * field.cellSizeMm))))) } }
    if (path === 'geological') v.environment = { ...v.environment, landscape: { baseFloorId: v.floor.id } }
    const plan = compileRockMassPlan(v)
    expect(plan.instances.some(instance => instance.hostKind === 'heightfield')).toBe(true)
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    const runoff: terrainPlanner.EdgeRunoffV3 = { id: 'test-runoff', pocketId: 'test-pocket', ecologyClass: 'dry',
      centerMm: p(24000, 12000), crownElevationMm: 6700, radiusMm: 4000, reachMm: 1500, intensity: .8,
      activeSpray: false, mossRgb: [.12, .19, .08] }
    const planEcology = vi.spyOn(terrainPlanner, 'planEdgeEcology').mockImplementation(input => ({
      sourceId: input.view.sourceId, audience: input.view.audience, floorId: input.view.floor.id,
      pockets: [], cascades: [], runoffs: [runoff], needsBotanicalAtlas: false, rejectedCount: 0, signature: 'test',
    }))
    const register = vi.spyOn(rockEcology, 'registerRockEcologyRunoffs')
    const bind = vi.spyOn(atlasBinding, 'bindRockContactAtlas')
    const shade = vi.spyOn(rockSurface, 'attachRockSurface')
    const mount = vi.spyOn(edgeFoliage, 'mountEdgeEcology')
    try {
      const terrain = buildTerrain(v, pack, tracker, 'pure-3d', false)
      const { group } = terrain
      mountSurfaceDetails(group, v, tracker, { pack, quality: 'balanced' }, terrain)
      const [rocks] = group.getObjectsByProperty('name', 'rock-masses')
      expect(group.getObjectsByProperty('name', 'rock-masses')).toEqual([rocks])
      const batches = rocks.children as THREE.InstancedMesh[]
      expect(batches.every(batch => batch instanceof THREE.InstancedMesh)).toBe(true)
      expect(batches.reduce((count, batch) => count + batch.count, 0)).toBe(plan.instances.length)
      expect(batches.length).toBeLessThanOrEqual(16)
      const input = planEcology.mock.calls[0][0]
      expect(planEcology).toHaveBeenCalledOnce()
      expect(input.rockPlan?.instances).toEqual(plan.instances)
      expect(input.surfaces!.meshes.some(m => m.hostKind === 'host-cliff')).toBe(true)
      const structural = plan.instances.filter(rock => rock.role === 'structural')
      expect(input.surfaces!.meshes.filter(m => m.hostKind === 'heightfield').map(m => m.id).sort())
        .toEqual(structural.filter(rock => rock.hostKind === 'heightfield').map(rock => rock.id).sort())
      const order = [planEcology, register, bind, shade, mount].map(spy => spy.mock.invocationCallOrder[0])
      expect(order).toEqual(order.toSorted((a, b) => a - b))
      expect(mount.mock.calls[0][0].getObjectByName('rock-masses')).toBe(rocks)
      expect(rockEcology.getRockEcologyRunoffs(tracker, v)).toEqual([runoff])
      expect(bind.mock.calls[0][6]).toBe(input.contacts)
      const atlas = rockContactAtlas(v, tracker)!
      expect(atlas.swRockContactFlags.value.x).toBe(1)
      expect(atlas.swRockContact.value.image.data).not.toEqual(input.contacts!.pixels)
      const ground = group.getObjectByName('terrain-ground') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      expect(ground.geometry.getAttribute(A4_SKY_VIS_ATTR).count).toBe(ground.geometry.getAttribute('position').count)
      for (const m of [ground.material, batches[0].material as THREE.MeshStandardMaterial]) {
        const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof m.onBeforeCompile>[0]
        m.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
        expect(shader.uniforms.swRockContact).toBe(atlas.swRockContact)
        expect(shader.fragmentShader.match(/uniform highp sampler2DArray swRockContact;/g)).toHaveLength(1)
        expect(shader.fragmentShader.match(/uniform vec4 swRockFrame;/g)).toHaveLength(1)
        if (m === ground.material) {
          expect(shader.fragmentShader).toContain('swHeightBlend(tg,substrate,sediment)')
          expect(shader.fragmentShader).toContain('swSedimentSlope(swGroundWorld.xz,sediment.y)')
          if (path === 'sampled') {
            expect(shader.fragmentShader).toContain('max(.62,swRockAO*swGroundAO)')
            expect(shader.fragmentShader.match(/reflectedLight.indirectDiffuse \*=/g)).toHaveLength(1)
          }
        }
      }
      if (path === 'geological') {
        const slope = group.getObjectByName('exposed-rock') as THREE.Mesh
        expect(slope.userData.rockSurface).toBe(true)
        expect(batches.every(batch => batch.material === slope.material)).toBe(true)
      } else {
        expect(group.getObjectByName('terrain-ground')).toBeDefined()
        expect(group.getObjectByName('exposed-rock')).toBeUndefined()
      }
    } finally {
      for (const spy of [planEcology, register, bind, shade, mount]) spy.mockRestore()
      tracker.disposeAll()
      pack.disposeTextures?.()
    }
  })

  it('inherits the painted cliff finish inside an unpainted cut and retains an explicit cut colour', () => {
    const v = view(), floorId = v.floor.id
    v.escarpments = [{ id: 'host', floorId, visibility: 'public', highSide: 'left',
      surfaceAssetRef: { source: 'pack', packId: 'test', surfaceKey: 'opaque' },
      guideMm: [p(0,6500),p(12000,6500)], stations: [0,12000].map(distanceMm => ({
        distanceMm, topElevationMm: 10000, bottomElevationMm: 0,
      })) }]
    v.excavations = [1000,7000].map((x, i) => ({
      id: 'chamber-' + i, floorId, terrainFloorId: floorId, visibility: 'public',
      polygonMm: rect(x,2500,x+3000,7600), bottomElevationMm: 100, clearHeightMm: 4000,
      ...(i && { cutColor: '#873638' }),
    }))
    render(v, group => {
      const material = (id: string) => (group.children.find(m => m.userData.terrainId === id) as THREE.Mesh)
        .material as THREE.MeshStandardMaterial
      const host = material('host')
      expect(rockFinish(host)).toMatchObject({ paint: 'pbr', library: false })
      expect(material('chamber-0')).toBe(host)
      expect(material('chamber-1')).not.toBe(host)
      expect(material('chamber-1').color.getHexString()).toBe('873638')
    })
  })

  it('recognizes a symmetric 53° turf ridge even when its area-weighted normals point up', () => {
    const v = view()
    v.environment = { ...v.environment, landscape: { baseFloorId: v.floor.id } }
    raised(v, x => 3000 - Math.abs(x - 6) * 500)
    render(v, group => {
      const ground = group.getObjectByName('terrain-ground') as THREE.Mesh<THREE.BufferGeometry>
      const p = ground.geometry.getAttribute('position'), n = ground.geometry.getAttribute('normal')
      const sides = new Set<number>()
      for (let i = 0; i < p.count; i++) {
        if (p.getX(i) === 6 && p.getZ(i) === 5) sides.add(Math.sign(n.getX(i)))
      }
      expect(sides).toEqual(new Set([-1, 1]))
      expect(group.getObjectByName('exposed-rock')).toBeUndefined()
    })
  })

  it('retains cave face roles through Float32 culling and regional packing without sharing writable buffers', () => {
    const v = view(), id = 'gallery', floorId = v.floor.id
    v.excavations = [{ id, floorId, terrainFloorId: floorId, polygonMm: rect(0,0,10000,8000),
      bottomElevationMm: 0, clearHeightMm: 3000, visibility: 'public' }]
    const point = (x: number, y: number, elevationMm: number) => ({ x, y, elevationMm })
    const a = point(2000,3000,3000), b = point(6000,3000,3000)
    const c = point(2000,1000,3000), d = point(2000,5000,2000)
    const common = { spaceId: id, entityId: id }
    const facets: GeologyFacetV2[] = [
      { ...common, kind: 'rock', a, b, c: point(2000,3000,3000.0001) },
      { ...common, kind: 'excavation-ceiling', a, b, c },
      { ...common, kind: 'excavation-ceiling', a: b, b: a, c: d },
      { ...common, kind: 'rock', a: c, b, c: point(2000,1000,0) },
      { ...common, kind: 'excavation-floor', a: point(2000,3000,0), b: point(6000,3000,0), c: point(2000,5000,0) },
    ]
    const tiles = [facets.slice(0,2),facets.slice(2)].map(faces => ({
      facets: faces, boundsMm: v.boundsMm, castsShadow: true, minElevationMm: 0, maxElevationMm: 3000,
    }))
    const steps = vi.spyOn(geologyForView(v), 'tileSteps').mockReturnValue(tiles)
    const tracker = new ResourceTracker(), pack = createFantasyMedievalPack()
    const triple = { color: '#99836e', metalness: 0, roughness: .85 }
    const paint = vi.spyOn(pack, 'getSurfaceMaterial').mockReturnValue(triple)
    function mount() {
      const group = new THREE.Group()
      const stages = mountGeologicalGround(group, v, () => pack, tracker, 'pure-3d', 'high', undefined,
        () => triple, () => {}, () => {})
      while (!stages.next().done) { /* drain tile steps */ }
      expect(group.children).toHaveLength(1)
      const shell = group.children[0] as THREE.Mesh<THREE.BufferGeometry>
      expect(shell.userData.pickTarget).toEqual({ kind: 'excavation', id })
      expect(shell.geometry.index!.count).toBe(12)
      return shell.geometry
    }
    try {
      const geometry = mount(), index = geometry.index!, normal = geometry.getAttribute('normal')
      // Adjacent, differently tiled facets meet at ~26.57 degrees.
      const shared = new THREE.Vector3().fromBufferAttribute(normal, index.getX(0))
      expect(shared.y).toBeLessThan(-.9)
      expect(shared.y).toBeGreaterThan(-1)
      expect(new THREE.Vector3().fromBufferAttribute(normal, index.getX(5))).toEqual(shared)
      const color = geometry.getAttribute('color').array.slice()
      geometry.getAttribute('color').setXYZ(0, 0, 0, 0)
      geometry.getAttribute('position').setY(0, 91)
      index.setX(0, 3)
      const restored = mount()
      expect(restored.getAttribute('position').getY(restored.index!.getX(0))).toBe(3)
      expect(restored.getAttribute('color').array).toEqual(color)
    } finally {
      paint.mockRestore()
      steps.mockRestore()
      tracker.disposeAll()
      pack.disposeTextures?.()
    }
  })

  it('places on the actual cave floor and distinguishes the host rock above the same XY', () => {
    const v = view(), floorId = v.floor.id
    raised(v, () => 7000)
    v.excavations = [{ id: 'mine', floorId, terrainFloorId: floorId, polygonMm: rect(1000, 1000, 10000, 9000),
      bottomElevationMm: -3500, clearHeightMm: 4400, visibility: 'gm' }]
    render(v, group => {
      const shoot = (y: number, sculpt = false) => pickPropPlacement3D(
        new THREE.Raycaster(new THREE.Vector3(4.2, y, 3.1), new THREE.Vector3(0, -1, 0)),
        group, v, { getGroundHeightAt: () => 7 }, { mode: 'ground', sculpt })
      expect(shoot(0)).toMatchObject({ site: 'mine', worldElevationMm: -3500, elevationMm: -3500 })
      expect(shoot(9)).toMatchObject({ site: null, worldElevationMm: 7000, elevationMm: 0 })
      expect(shoot(0, true)).toBeNull()
    })
  })

  it('changes seeded ceiling grain without moving any vertex or hiding a newly framed opening', () => {
    const host = view(), floorId = host.floor.id
    raised(host, x => x < 3 ? 0 : 8500)
    function sample(kind: 'flat' | 'natural', seed: number, framed: boolean) {
      const v = { ...host, excavations: [{ id: 'cut', floorId, terrainFloorId: floorId, visibility: 'public' as const,
        polygonMm: rect(1000, 1000, 10000, 9000), bottomElevationMm: 1000, clearHeightMm: 2800, seed,
        ceiling: { kind }, entranceFrame: framed ? 'masonry' as const : 'none' as const }] }
      let result!: { positions: number[]; uv: number[] }
      render(v, group => {
        const mesh = group.getObjectByName('excavation-shell') as THREE.Mesh
        expect(!!group.getObjectByName('excavation-frame')).toBe(framed)
        result = { positions: Array.from(mesh.geometry.getAttribute('position').array),
          uv: Array.from(mesh.geometry.getAttribute('uv').array) }
      })
      return result
    }
    const stone = sample('natural', 3, false)
    expect(sample('natural', 3, true)).toEqual(stone)
    for (const variant of [sample('flat', 3, false), sample('natural', 5, true)]) {
      expect(variant.positions).toEqual(stone.positions)
      expect(variant.uv).not.toEqual(stone.uv)
    }
  })

  it('keeps large editable terrain sliced while streaming and remounting', () => {
    const ground = filterWorldForAudience(createBlankWorld({ widthMm: 112000, heightMm: 92000 }), 'gm')
    const floorId = ground.floor.id
    const cols = 225, rows = 185
    const heights = Array.from({ length: cols * rows }, (_, i) =>
      Math.round(Math.min(26000, Math.max(0, (Math.floor(i / cols) - 87) * 2600)) + 320 * Math.sin(i % cols / 16)))
    ground.floor.heightfield = { originMm: p(0, 0), cols, rows, cellSizeMm: 500, rleMm: encodeHeightfieldRle(heights) }
    ground.environment = { ...ground.environment, landscape: { baseFloorId: floorId } }
    ground.excavations = [{ id: 'cut', floorId, terrainFloorId: floorId, polygonMm: rect(36200, 34100, 77500, 53900),
      bottomElevationMm: 1000, clearHeightMm: 2400, visibility: 'public', entranceFrame: 'timber',
      ceiling: { kind: 'arch', axisDeg: 90, riseMm: 5300 } }]
    const sky = { ...ground, floor: { ...ground.floor, id: 'sky', elevationMm: 36000, terrainDomain: 'patches' as const, heightfield: undefined },
      terrainAreas: [{ ...ground.terrainAreas[0], floorId: 'sky', polygonMm: rect(7200, 4300, 78400, 72300),
        elevationMm: 36000, groundSupport: { mode: 'auto' as const } }] }
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    try {
      function mount(v: WorldViewV2) {
        const steps = buildTerrainSteps(v, pack, tracker)
        let pauses = 0
        let result = steps.next()
        while (!result.done) {
          pauses++
          result = steps.next()
        }
        const root = result.value.group
        const tris = root.children.reduce((n, o) => n + ((o as THREE.Mesh).geometry?.index?.count ?? 0) / 3, 0)
        expect(root.children.length).toBeLessThan(60)
        expect(tris).toBeGreaterThan(80000)
        expect(tris).toBeLessThan(150000)
        return { tris, pauses }
      }
      const before = compileGeology({ floors: [ground, sky], excavations: ground.excavations })
      const a = mount(ground), b = mount(sky)
      const original = [...before.tiles(floorId), ...before.tiles('sky')]
      const sweep = (geology: typeof before) => Array.from({ length: 192 }, (_, j) => {
        const phi = j * Math.PI / 96
        return geology.traceSegment({ x: 56600, y: 39200, elevationMm: 4100 },
          { x: 56600 + Math.cos(phi) * 48000, y: 39200 + Math.sin(phi) * 48000, elevationMm: 4100 })?.t
      })
      const hit = sweep(before)
      expect(hit.some(Boolean)).toBe(true)
      heights[10 * cols + 10] += 300
      const edited = { ...ground, floor: { ...ground.floor, heightfield: { ...ground.floor.heightfield, rleMm: encodeHeightfieldRle(heights) } } }
      const after = compileGeology({ floors: [edited, sky], excavations: ground.excavations })
      const remounted = [mount(edited), mount(sky)]
      expect(remounted.map(m => m.tris)).toEqual([a.tris, b.tris])
      expect(remounted[0].pauses).toBeLessThan(a.pauses)
      expect(remounted[1].pauses).toBeLessThan(b.pauses)
      expect([...after.tiles(floorId), ...after.tiles('sky')].filter((t, i) => t !== original[i])).toHaveLength(1)
      expect(sweep(after)).toEqual(hit)
    } finally {
      tracker.disposeAll()
      pack.disposeTextures?.()
    }
  })

  it('keeps an exposed portal open and agrees with the kernel on the inside of the arch', () => {
    const v = view(), floorId = v.floor.id
    raised(v, x => Math.max(0, Math.min(10000, (x - 4) * 5000)))
    v.excavations = [{ id: 'cut', floorId, terrainFloorId: floorId, polygonMm: rect(2300, 1700, 9700, 6900),
      bottomElevationMm: 1000, clearHeightMm: 2400, visibility: 'public', cutColor: '#755644',
      ceiling: { kind: 'arch', axisDeg: 0, riseMm: 1000 }, entranceFrame: 'timber' }]
    render(v, group => {
      const slope = group.getObjectByName('exposed-rock') as THREE.Mesh
      expect(slope.castShadow).toBe(true)
      const uv = slope.geometry.getAttribute('uv')
      const v = Array.from({ length: uv.count }, (_, i) => uv.getY(i))
      expect(Math.max(...v) - Math.min(...v)).toBeGreaterThan(1)
      const cave = group.getObjectByName('excavation-shell') as THREE.Mesh
      expect(cave.castShadow).toBe(true)
      expect(cave.userData.pickTarget).toEqual({ kind: 'excavation', id: 'cut' })
      expect(group.getObjectByName('excavation-frame')).toBeTruthy()
      const eye = new THREE.Vector3(6.9, 2.4, 4.3)
      const ceiling = new THREE.Raycaster(eye, new THREE.Vector3(0, 1, 0)).intersectObject(cave, false)[0]
      expect(ceiling.point.y).toBeCloseTo(4.4, 5)
      const out = new THREE.Raycaster(eye, new THREE.Vector3(-1, 0, 0), 0, 4)
      expect(out.intersectObjects(group.children, false)).toEqual([])
      const ground = new THREE.Raycaster(new THREE.Vector3(7, 12, 4.3), new THREE.Vector3(0, -1, 0))
      expect(ground.intersectObjects(group.children, false)[0].point.y).toBeCloseTo(10)
    })
  })

  it('clips the river to the finite rim and draws one curtain and one foam impact without a floor-wide plinth', () => {
    const v = view(), floorId = v.floor.id
    v.floor = { ...v.floor, elevationMm: 22000, terrainDomain: 'patches' }
    const patch: TerrainAreaV2 = { ...v.terrainAreas[0], groundSupport: { mode: 'floating', rootDensity: 1 },
      polygonMm: rect(1200, 1000, 10800, 9000), elevationMm: 22000 }
    const river: TerrainAreaV2 = { id: 'river', floorId, kind: 'water', material: 'water-stream', priority: 2,
      visibility: 'public', elevationMm: 21800, polygonMm: rect(5000, 4000, 11500, 6000),
      fluid: { mode: 'river', bank: 'open', liquid: 'water', centerlineMm: [p(5500, 5000), p(11400, 5000)], surfaceElevationMm: 22000 } }
    v.terrainAreas = [patch, river]
    v.spills = [{ sourceAreaId: river.id, sourceFloorId: floorId, sourceElevationMm: 22000,
      edgeMm: [p(10800, 4000), p(10800, 6000)], landingKind: 'ocean', landingElevationMm: 0 }]
    render(v, (group, surfaces) => {
      expect(group.getObjectByName('diorama-plinth')).toBeUndefined()
      expect(group.getObjectByName('hanging-roots')).toBeUndefined()
      expect(group.getObjectByName('floating-rock')?.castShadow).toBe(true)
      expect(group.getObjectByName('riverbed-floor')).toBeUndefined()
      expect(surfaces).toHaveLength(1)
      expect(new THREE.Box3().setFromObject(surfaces[0]).max.x).toBeCloseTo(10.8, 5)
      const curtain = group.getObjectByName('waterfall-curtain')!
      expect(curtain.userData.pickTarget.id).toBe(river.id)
      expect(new THREE.Box3().setFromObject(curtain).max.y).toBe(22)
      expect(new THREE.Box3().setFromObject(group.getObjectByName('waterfall-foam')!).max.y).toBeCloseTo(.011)
      const above = new THREE.Raycaster(new THREE.Vector3(2, 0, 3), new THREE.Vector3(0, 1, 0))
      const level = geologyForView(v).terrainIntervalsAt(floorId, p(2000, 3000), 'excavated')[0].bottomElevationMm
      expect(above.intersectObjects(group.children, false)[0].point.y).toBeCloseTo(level / 1000)
    })
  })

  it.each([false, true])('leaves headroom below fixed-height stairs and joins each riser (descending %s)', descending => {
    const v = view(), floorId = v.floor.id
    v.floor = { ...v.floor, elevationMm: 8400, terrainDomain: 'none' }
    v.terrainAreas = []
    v.paths = [{ id: 'flight', floorId, kind: 'stairs', widthMm: 1400, material: 'stone-floor', visibility: 'public',
      centerlineMm: [p(1000, 3000), p(11000, 3000)], stepCount: 5, elevationMm: 400, railing: false,
      fromElevationMm: descending ? 8400 : 400, toElevationMm: descending ? 400 : 8400 }]
    render(v, group => {
      const flight = group.getObjectByName('stairs')!
      const side = descending ? -1 : 1
      const at = (x: number) => descending ? 12 - x : x
      for (let i = 0; i < 5; i++) {
        const x = at(2 + i * 2)
        const above = new THREE.Raycaster(new THREE.Vector3(x, 12, 3), new THREE.Vector3(0, -1, 0))
        const below = new THREE.Raycaster(new THREE.Vector3(x, -1, 3), new THREE.Vector3(0, 1, 0))
        expect(above.intersectObject(flight)[0].point.y).toBeCloseTo(.4 + i * 2, 5)
        expect(below.intersectObject(flight)[0].point.y).toBeCloseTo(.3 + i * 2, 5)
        if (i) {
          const nose = new THREE.Raycaster(new THREE.Vector3(at(i * 2), i * 2, 3), new THREE.Vector3(side, 0, 0))
          expect(nose.intersectObject(flight)[0].point.x).toBeCloseTo(at(i * 2 + 1))
        }
      }
      const passage = new THREE.Raycaster(new THREE.Vector3(at(10), 2, 1), new THREE.Vector3(0, 0, 1))
      expect(passage.intersectObject(flight)).toHaveLength(0)
    })
  })

  it('matches the underside of a suspended ramp to both halves of its bend', () => {
    const v = view(), floorId = v.floor.id
    v.floor = { ...v.floor, elevationMm: 3000, terrainDomain: 'none' }
    v.paths = [{ id: 'ramp', floorId, kind: 'ramp', widthMm: 2000, material: 'stone-floor', visibility: 'public',
      centerlineMm: [p(1000, 3000), p(7000, 3000), p(7000, 8000)], elevationMm: 3000,
      fromElevationMm: 3000, toElevationMm: 8000 }]
    render(v, group => {
      const ramp = group.getObjectByName('ramp-wedge')!
      for (const [x, z] of [[5, 2.6], [5, 3.4], [6.5, 4.25], [7.5, 4.25]]) {
        const above = new THREE.Raycaster(new THREE.Vector3(x, 12, z), new THREE.Vector3(0, -1, 0))
        const below = new THREE.Raycaster(new THREE.Vector3(x, 0, z), new THREE.Vector3(0, 1, 0))
        expect(above.intersectObject(ramp)[0].point.y - below.intersectObject(ramp)[0].point.y).toBeCloseTo(.1, 5)
      }
    })
  })

  it('keeps both road caps and soft edges off the opening between a cave floor and its roof', () => {
    const host = view(), upper = view(), floorId = host.floor.id
    raised(host, x => x < 6 ? 0 : 8000)
    host.excavations = [{ id: 'tunnel', floorId, terrainFloorId: floorId, polygonMm: rect(4000, 1000, 9000, 9000),
      bottomElevationMm: 0, clearHeightMm: 5000, ceiling: { kind: 'flat' }, visibility: 'public' }]
    upper.sourceId = host.sourceId
    upper.floor = { ...upper.floor, id: 'roof', terrainDomain: 'none', surfaceHostFloorId: floorId, elevationMm: 8000 }
    upper.terrainAreas = []
    host.paths = [{ id: 'approach', floorId, kind: 'road', widthMm: 1400, material: 'path-gravel', visibility: 'public',
      centerlineMm: [p(2000, 4000), p(5350, 4000)], elevationMm: 0 }]
    upper.paths = [{ ...host.paths[0], id: 'ridge', floorId: 'roof', elevationMm: 8000, centerlineMm: [p(5950, 4000), p(10800, 4000)] }]
    compileGeology({ floors: [host, upper], excavations: host.excavations })
    for (const v of [host, upper]) render(v, group => {
      const road = group.getObjectByName('road-ribbon')!, edge = group.getObjectByName('road-soft-edges')!
      const ray = new THREE.Raycaster(new THREE.Vector3(3, 2, 4), new THREE.Vector3(1, 0, 0))
      expect(ray.intersectObjects([road, edge])).toHaveLength(0)
      const down = new THREE.Raycaster(new THREE.Vector3(v === host ? 5.4 : 6.5, 10, 4), new THREE.Vector3(0, -1, 0))
      expect(down.intersectObject(road)[0].point.y).toBeCloseTo(v === host ? .016 : 8.016, 5)
      down.ray.origin.set(5.8, 4, 4)
      expect(down.intersectObjects([road, edge])).toHaveLength(0)
    })
  })

  it('borrows only the chosen ridge under painted ground and a path on a terrain-free storey', () => {
    const host = view(), v = view()
    raised(host, x => 26000 + 100 * x)
    const floorId = 'upper'
    v.floor = { ...v.floor, id: floorId, elevationMm: 26000, terrainDomain: 'none', surfaceHostFloorId: host.floor.id }
    v.sourceId = host.sourceId
    v.terrainAreas = [{ ...v.terrainAreas[0], floorId, polygonMm: rect(600, 1500, 10800, 7400), elevationMm: 26000 }]
    v.paths = [{ id: 'path', floorId, kind: 'road', material: 'path-gravel', widthMm: 800, visibility: 'public',
      centerlineMm: [p(1000, 3000), p(10000, 3000)], elevationMm: 26000 }]
    compileGeology({ floors: [host, v], excavations: [] })
    render(v, group => {
      expect(group.getObjectByName('diorama-plinth')).toBeUndefined()
      const road = group.getObjectByName('road-ribbon')!, ground = group.getObjectByName('terrain-ground')!
      const ray = new THREE.Raycaster(new THREE.Vector3(5.1, 40, 3), new THREE.Vector3(0, -1, 0))
      expect(ray.intersectObject(road)[0].point.y).toBeCloseTo(26.526)
      expect(ray.intersectObject(ground)[0].point.y).toBeCloseTo(26.513)
    })
  })

  it('keeps only the sheltered end of a submerged pond in a static export', () => {
    const v = view(), floorId = v.floor.id
    v.environment = { ...v.environment, globalWaterLevelMm: 3200 }
    v.terrainAreas = [...v.terrainAreas, { id: 'pond', floorId, kind: 'water', material: 'water-stream', priority: 8,
      visibility: 'public', elevationMm: -200, polygonMm: rect(500, 4100, 11000, 5700),
      fluid: { mode: 'river', bank: 'open', liquid: 'water', centerlineMm: [p(550, 4900), p(10950, 4900)], surfaceElevationMm: 0 } }]
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    const capture = () => buildTerrain(v, pack, tracker, 'blend-2d', false, undefined, 'balanced', undefined, undefined,
      undefined, false, { staticExport: true })
    try {
      const bare = capture()
      expect(bare.fluidSurfaces).toHaveLength(0)
      expect(bare.group.getObjectByName('riverbed-floor')).toBeTruthy()
      v.enclosures = [{ id: 'atrium', floorId, visibility: 'public', sealMedium: true, rotationDeg: 0,
        baseElevationMm: -1000, centerMm: p(2000, 5000), frame: 'minimal',
        shape: { kind: 'glass-pavilion', widthMm: 2000, depthMm: 4000, heightMm: 3000 } }]
      const clipped = capture().fluidSurfaces
      expect(clipped).toHaveLength(1)
      expect(new THREE.Box3().setFromObject(clipped[0]).min.x).toBeCloseTo(1)
      expect(new THREE.Box3().setFromObject(clipped[0]).max.x).toBeCloseTo(3)
      const active = buildTerrain(v, pack, tracker)
      const dynamic = active.fluidSurfaces
      expect(new THREE.Box3().setFromObject(dynamic[0]).max.x).toBeCloseTo(11)
      expect((dynamic[0].material as THREE.Material).userData.globalWaterClip).toBe(true)
      setFluidShelter(active)
      const exposure = dynamic[0].geometry.getAttribute('fluidOutdoor')
      expect(exposure.array.every(n => n === 1)).toBe(true)
      setFluidShelter(active, { contains: x => x >= 1 && x <= 3 })
      expect(exposure.array.some(n => n === 1)).toBe(true)
      expect(exposure.array.some(n => n === 0)).toBe(true)
      const cover = new THREE.Box3(new THREE.Vector3(14, -Infinity, 3), new THREE.Vector3(18, Infinity, 8))
      setFluidShelter(active, undefined, [cover])
      expect(exposure.array.some(n => n === 0)).toBe(true)
      setFluidShelter(active, undefined, [cover.translate(new THREE.Vector3(-5, 0, 0))])
      expect(exposure.array.every(n => n === 1)).toBe(true)
      v.enclosures[0].sealMedium = false
      expect(capture().fluidSurfaces).toHaveLength(0)
    } finally {
      tracker.disposeAll()
      pack.disposeTextures?.()
    }
  })

  it('keeps dry highlands above the ocean and varies the continuation of a sharp side profile', () => {
    const v = view()
    raised(v, (_, z) => z < 4 ? 38000 : z < 6 ? 16000 : -3400)
    v.environment = { ...v.environment, globalWaterLevelMm: 0, landscape: { baseFloorId: v.floor.id, horizon: 'ocean' } }
    render(v, group => {
      const mesh = group.getObjectByName('distant-landscape') as THREE.Mesh
      const p = mesh.geometry.getAttribute('position')
      expect(covers(mesh.geometry, 0, 16, 5)).toBe(true)
      const ids = Array.from({ length: p.count }, (_, i) => i)
      const north = ids.filter(i => p.getZ(i) === -180 && p.getX(i) >= 0 && p.getX(i) <= 12)
      expect(north.length).toBeGreaterThan(5)
      expect(north.every(i => p.getY(i) >= 37)).toBe(true)
      expect(ids.some(i => p.getZ(i) === 190 && p.getY(i) < -3)).toBe(true)
      expect(ids.some(i => p.getX(i) === -23 && p.getZ(i) > 0 && p.getZ(i) < 10 &&
        Math.abs(p.getZ(i) - Math.round(p.getZ(i))) > .02)).toBe(true)
    })
  })

  it('extends all four profiles into one non-pickable, non-shadow-casting 650 metre horizon', () => {
    const v = view(), floorId = v.floor.id
    raised(v, (_, y) => y < 4 ? 26000 : y < 6 ? 11000 : -3600)
    v.environment = { ...v.environment, globalWaterLevelMm: 0, landscape: { baseFloorId: floorId, reliefStrength: 0 } }
    render(v, group => {
      const horizon = group.getObjectByName('distant-landscape') as THREE.Mesh
      expect(horizon.castShadow).toBe(false)
      expect(horizon.receiveShadow).toBe(false)
      expect(group.getObjectByName('diorama-plinth')).toBeUndefined()
      expect(new THREE.Box3().setFromObject(horizon).min.x).toBe(-650)
      const ray = new THREE.Raycaster(new THREE.Vector3(6, 120, -15), new THREE.Vector3(0, -1, 0))
      expect(ray.intersectObject(horizon)).toEqual([])
      expect(covers(horizon.geometry, 6, 26, -32)).toBe(true)
      expect(covers(horizon.geometry, 6, 26, -180)).toBe(true)
      expect(covers(horizon.geometry, 6, -3.6, 42)).toBe(true)
      expect(covers(horizon.geometry, -15, 11, 5)).toBe(true)
      expect(covers(horizon.geometry, 27, 11, 5)).toBe(true)
      const attribute = horizon.geometry.getAttribute('color')
      tintLandscape(group, new THREE.Color('#fff1c1'))
      const sunset = attribute.array.slice()
      tintLandscape(group, new THREE.Color('#21305b'))
      expect(attribute.array).not.toEqual(sunset)
      tintLandscape(group, new THREE.Color('#fff1c1'))
      expect(attribute.array).toEqual(sunset)
    })
  })

  it('preserves a painted rock ledge between steep faces when the meadow is enabled', () => {
    const v = view()
    raised(v, (_, z) => z < 3 ? 34000 : z < 6 ? 17000 : 0)
    v.floor.nature = createNaturalSurface()
    v.environment = { ...v.environment, landscape: { baseFloorId: v.floor.id } }
    v.terrainAreas[0].material = 'ground-rock'
    v.terrainAreas[0].surfaceAssetRef = { source: 'embedded', assetId: 'stone' }
    render(v, group => {
      const ledge = group.getObjectByName('terrain-ground') as THREE.Mesh
      expect(ledge.userData.terrainId).toBe(v.terrainAreas[0].id)
      expect(ledge.userData.naturalSurface).toBeUndefined()
      expect(group.getObjectByName('exposed-rock')?.userData.terrainId).toBe(v.terrainAreas[0].id)
    })
  })

  it.each(['embedded', 'legacy'])('extends the decoded %s slope albedo once across remounts, respecting masks and texture modes', source => {
    const v = view(), tracker = new ResourceTracker()
    raised(v, (_, z) => z < 5 ? 16000 : 0)
    v.environment = { ...v.environment, landscape: { baseFloorId: v.floor.id } }
    v.assets = { paint: { id: 'paint', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' } }
    if (source === 'embedded') v.terrainAreas[0].surfaceAssetRef = { source: 'embedded', assetId: 'paint' }
    else v.terrainAreas[0].textureAssetId = 'paint'
    const pack = createFantasyMedievalPack()
    vi.spyOn(pack, 'getSurfaceMaterial').mockReturnValue({ color: '#665544', roughness: .9, metalness: 0 })
    const texture = new THREE.Texture<HTMLImageElement>()
    const load = vi.spyOn(THREE.TextureLoader.prototype, 'load').mockReturnValue(texture)
    const read = vi.fn(() => ({ data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]) }))
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: read }) }) })
    function mount(view: WorldViewV2, mode: 'blend-2d' | 'pure-3d' = 'blend-2d') {
      const { group } = buildTerrain(view, pack, tracker, mode)
      const geometry = (group.getObjectByName('distant-landscape') as THREE.Mesh).geometry
      const position = geometry.getAttribute('position'), color = geometry.getAttribute('color')
      const sample = (z: number) => {
        for (let i = 0; i < position.count; i++) if (position.getX(i) === -1 && position.getZ(i) === z) {
          return new THREE.Color().fromBufferAttribute(color, i)
        }
        throw new Error('No western edge sample')
      }
      return { group, color, sample }
    }
    try {
      const a = mount(v), b = mount(v)
      const pure = mount(v, 'pure-3d')
      const player = mount({ ...v, audience: 'player', privacyMasks: [
        { id: 'cover', floorId: v.floor.id, outerMm: rect(-100, 3100, 1100, 5900), holesMm: [] }] })
      const fallback = new THREE.Color('#665544').getHex()
      expect(a.sample(4).getHex()).toBe(fallback)
      expect(read).not.toHaveBeenCalled()
      expect(load).toHaveBeenCalledTimes(1)
      const sky = new THREE.Color('#392947')
      tintLandscape(a.group, sky)
      texture.image = {} as HTMLImageElement
      load.mock.calls[0][1]?.(texture)
      const painted = new THREE.Color(.5, .5, 0).getHex()
      expect(a.sample(4).getHex()).toBe(painted)
      expect(b.sample(4).getHex()).toBe(painted)
      expect(pure.sample(4).getHex()).toBe(source === 'legacy' ? fallback : painted)
      expect(player.sample(4).getHex()).toBe(fallback)
      expect(player.sample(7).getHex()).toBe(painted)
      const warm = mount(v)
      tintLandscape(warm.group, sky)
      expect(warm.color.array).toEqual(a.color.array)
      expect(load).toHaveBeenCalledTimes(1)
      // Replacing the image need not change either the area id or profile.
      // A failed replacement must not reuse the previous decoded colours.
      const failed = new THREE.Texture<HTMLImageElement>()
      load.mockReturnValueOnce(failed)
      const replacement = mount({ ...v, assets: { paint: { ...v.assets.paint, dataUrl: 'data:image/png;base64,AQAB' } } })
      load.mock.calls[1][3]?.(new Error('Failed to decode replacement'))
      expect(replacement.sample(4).getHex()).toBe(fallback)
      tintLandscape(warm.group, new THREE.Color('#fff'))
      expect(warm.sample(4).getHex()).toBe(painted)
      expect(read).toHaveBeenCalledTimes(1)
    } finally {
      tracker.disposeAll()
      pack.disposeTextures?.()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('invalidates a cached horizon after an edge edit or audience switch while retaining the opposite datum', () => {
    const v = view()
    v.environment = { ...v.environment, landscape: { baseFloorId: v.floor.id, reliefStrength: 0 } }
    raised(v, (_, z) => z < 7 ? 27000 : 1200)
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    const horizon = (v: WorldViewV2) => {
      const mesh = buildTerrain(v, pack, tracker).group.getObjectByName('distant-landscape') as THREE.Mesh
      return mesh.geometry
    }
    try {
      const initial = horizon(v)
      const edited = { ...v }
      raised(edited, (_, z) => z < 7 ? 31000 : 1200)
      const updated = horizon(edited)
      expect(covers(initial, 6, 27, -32)).toBe(true)
      expect(covers(updated, 6, 31, -32)).toBe(true)
      expect(covers(updated, 6, 1.2, 42)).toBe(true)
      const player = { ...edited, audience: 'player' as const, privacyMasks: [
        { id: 'edge', floorId: v.floor.id, outerMm: rect(3700, -20, 8500, 1100), holesMm: [] }] }
      const hidden = horizon(player)
      expect(covers(hidden, 6, 31, -32)).toBe(false)
      expect(covers(hidden, 6, 0, -32)).toBe(true)
      expect(covers(hidden, 9, 31, -32)).toBe(true)
      expect(covers(horizon(edited), 6, 31, -32)).toBe(true)
    } finally {
      tracker.disposeAll()
      pack.disposeTextures?.()
    }
  })
})
