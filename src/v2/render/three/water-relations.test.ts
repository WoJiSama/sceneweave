import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type PointMm, type TerrainAreaV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { createModernUrbanPack } from '@sceneweave/pack-modern-urban'
import { compileColliders, createFluidField, createTerrainProvider, measureFluidBridgeDeckMm } from '@sceneweave/terrain'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'
import { mountWaterfalls } from './waterfalls.js'

const rect = (x: number, y: number, x2: number, y2: number): PointMm[] => [{ x, y }, { x: x2, y }, { x: x2, y: y2 }, { x, y: y2 }]
const pond = (id: string, polygonMm: PointMm[], surfaceElevationMm = 250): TerrainAreaV2 => ({
  id, floorId: 'ground', kind: 'water', visibility: 'public', priority: 1, elevationMm: surfaceElevationMm - 1000,
  material: 'water-stream', polygonMm, fluid: { liquid: 'water', mode: 'still', bank: 'rock', depthMm: 820, surfaceElevationMm },
})

describe('derived water consumers', () => {
  it('uses the same union for clipped water meshes, physical shores, and playable island terrain', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    doc.relations = { enabled: true }
    doc.terrainAreas.push(
      pond('bar-a', rect(3000, 3000, 13000, 5500)), pond('bar-b', rect(3000, 10500, 13000, 13000)),
      pond('side-a', rect(3000, 5000, 5500, 11000)), pond('side-b', rect(10500, 5000, 13000, 11000)),
    )
    const view = filterWorldForAudience(doc, 'gm')
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    const terrain = buildTerrain(view, pack, tracker, 'blend-2d', false)
    try {
      expect(terrain.fluidSurfaces).toHaveLength(4)
      expect(terrain.fluidEffects).toEqual([])
      expect(view.derivedRelations?.waterRegions).toHaveLength(1)
      terrain.group.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(8, 4, 8), new THREE.Vector3(0, -1, 0))
      expect(ray.intersectObjects([...terrain.fluidSurfaces], false)).toEqual([])
      ray.ray.origin.set(4, 4, 5.28)
      expect(new Set(ray.intersectObjects([...terrain.fluidSurfaces], false).map(hit => hit.object)).size).toBe(1)
      const provider = createTerrainProvider(view)
      expect(provider.getSurfaceType(8, 8)).toBe('ground')
      expect(provider.isInsidePlayable(8, 8)).toBe(true)
      expect(provider.getSurfaceType(4, 5.28)).toBe('water')
      expect(provider.isInsidePlayable(4, 5.28)).toBe(false)
      const profile = createFluidField(view).profile(view.terrainAreas.find(area => area.id === 'side-a')!)!
      const join = profile.boundaries.find(edge => edge.startMm.y === 5000 && edge.endMm.y === 5000 && edge.kind === 'seam')
      expect(join?.decorationDensity).toBe(0)
      expect(profile.sample(4150, 5300).distanceToBankMm).toBeGreaterThan(900)
    } finally { tracker.disposeAll(); pack.disposeTextures() }
  })

  it('creates a static exportable curtain at the two effective levels without counting or sampling it as a source surface', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    doc.relations = { enabled: true }
    doc.terrainAreas.push(pond('high', rect(3000, 3000, 7600, 10000), 1200), pond('low', rect(7600, 4000, 11600, 9000), -500))
    const view = filterWorldForAudience(doc, 'gm')
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    const terrain = buildTerrain(view, pack, tracker, 'blend-2d', false)
    try {
      expect(terrain.fluidSurfaces).toHaveLength(2)
      expect(terrain.fluidEffects).toHaveLength(2)
      const [curtain, foam] = terrain.fluidEffects
      expect(curtain.name).toBe('waterfall-curtain')
      expect(foam.name).toBe('waterfall-foam')
      expect(curtain.userData.pickTarget).toEqual({ kind: 'terrainArea', id: 'high' })
      expect(foam.userData.pickTarget).toEqual({ kind: 'terrainArea', id: 'low' })
      expect(curtain.userData.reflectionExclude).toBe(true)
      expect(curtain.userData.exportExclude).toBeUndefined()
      curtain.geometry.computeBoundingBox()
      foam.geometry.computeBoundingBox()
      expect(curtain.geometry.boundingBox?.max.y).toBeCloseTo(1.2)
      expect(curtain.geometry.boundingBox?.min.y).toBeLessThan(-.5)
      expect(foam.geometry.boundingBox?.min.y).toBeCloseTo(-.489)
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader } as Parameters<THREE.Material['onBeforeCompile']>[0]
      const material = curtain.material as THREE.MeshStandardMaterial
      expect(material.vertexColors).toBe(true)
      const colors = curtain.geometry.getAttribute('color')
      expect(new Set(colors.array).size).toBeGreaterThan(8)
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      const clock = shader.uniforms.swFallClock
      terrain.animate(2.45)
      expect(clock.value).toBe(2.45)

      const foamShader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader } as Parameters<THREE.Material['onBeforeCompile']>[0]
      const foamMaterial = foam.material as THREE.MeshStandardMaterial
      expect(foamMaterial.transparent).toBe(true)
      expect(foamMaterial.depthWrite).toBe(false)
      const map = foamMaterial.map as THREE.DataTexture
      expect(map.name).toBe('waterfall-foam-coverage')
      const counts = new Set<number>()
      for (let index = 3; index < map.image.data!.length; index += 4) counts.add(map.image.data![index])
      expect(counts.size).toBeGreaterThan(32)
      expect(Math.min(...counts)).toBeLessThan(15)
      expect(Math.max(...counts)).toBeGreaterThan(115)
      foamMaterial.onBeforeCompile(foamShader, {} as THREE.WebGLRenderer)
      expect(foamShader.uniforms.swFallDownstream.value).toEqual(new THREE.Vector2(1, 0))
      expect(foamShader.uniforms.swFallClock).toBe(clock)
      terrain.animate(3.4)
      expect(foamShader.uniforms.swFallClock.value).toBe(3.4)
    } finally { tracker.disposeAll(); pack.disposeTextures() }
  })

  it('bakes soft edges and a splash into one tall water curtain without changing short spills or lava', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    try {
      for (const [liquid, drop, foam, cascades] of [
        ['water', 18000, .7, true], ['water', 4000, 0, true], ['water', 3999, .5, false], ['lava', 18000, .5, false],
      ] as const) {
        const source = pond('source', rect(2000, 2000, 6000, 6000), drop + 1000)
        source.fluid = { ...source.fluid!, liquid, foam }
        const view = filterWorldForAudience({ ...doc, terrainAreas: [source] }, 'player')
        view.spills = [{ sourceFloorId: source.floorId, sourceAreaId: source.id, sourceElevationMm: drop + 1000,
          edgeMm: source.polygonMm.slice(1, 3), landingKind: 'water', landingElevationMm: 1000 }]
        const group = new THREE.Group()
        for (const _ of mountWaterfalls(group, view, () => pack, tracker)) void _
        const sheet = group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
        expect(group.children).toHaveLength(foam ? 2 : 1)
        expect(sheet.userData.pickTarget).toEqual({ kind: 'terrainArea', id: source.id })
        expect(sheet.userData.exportExclude).toBeUndefined()
        const color = sheet.geometry.getAttribute('color'), uv = sheet.geometry.getAttribute('uv')
        expect(color.itemSize).toBe(cascades ? 4 : 3)
        expect(sheet.material.depthWrite).toBe(!cascades)
        expect(sheet.material.customProgramCacheKey()).toBe(cascades ? 'waterfall-cascade' : 'waterfall-sheet')
        const vs = Array.from({ length: uv.count }, (_, i) => uv.getY(i))
        expect(Math.min(...vs) < 0).toBe(cascades && !!foam)
        if (cascades) {
          expect(sheet.material.forceSinglePass).toBe(true)
          expect(Math.max(...vs)).toBeCloseTo(Math.sqrt(2 * drop / 9810))
          const alpha = vs.map((_, i) => color.getW(i))
          expect(Math.min(...alpha)).toBe(0)
          expect(Math.max(...alpha)).toBeGreaterThan(.8)
        }
      }
    } finally { tracker.disposeAll(); pack.disposeTextures() }
  })

  it('aligns the curved falling core, surrounding spray and animated water rings with the downstream collision', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    const source = pond('source', rect(2000, 2000, 6000, 6000), 22000)
    const view = filterWorldForAudience({ ...doc, terrainAreas: [source] }, 'gm')
    view.spills = [{ sourceFloorId: source.floorId, sourceAreaId: source.id, sourceElevationMm: 22000,
      edgeMm: source.polygonMm.slice(1, 3), landingOffsetMm: { x: 3300, y: 1000 }, landingKind: 'water', landingElevationMm: 0 }]
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker(), group = new THREE.Group()
    try {
      for (const _ of mountWaterfalls(group, view, () => pack, tracker)) void _
      const [curtain, foam] = group.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
      const { position, uv } = curtain.geometry.attributes
      const seconds = Math.sqrt(44 / 9.81)
      const midFlight = Array.from({ length: uv.count }, (_, i) => i)
        .filter(i => Math.abs(uv.getY(i) / seconds - .48) < .001)
      expect(midFlight.length).toBeGreaterThan(0)
      const first = midFlight.find(i => uv.getX(i) < 4)!
      const veil = midFlight.find(i => uv.getX(i) > 4)!
      expect(position.getY(first)).toBeCloseTo(22 * (1 - .48 ** 2), 2)
      expect(Math.abs(position.getX(first) - (6 + 3.3 * .48))).toBeLessThan(.04)
      expect(position.getX(veil)).toBeGreaterThan(position.getX(first) + .05)
      const center = new THREE.Box3().setFromObject(foam).getCenter(new THREE.Vector3())
      expect(center.toArray().map(x => Math.round(x * 1000))).toEqual([9300, 11, 5000])
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader } as Parameters<THREE.Material['onBeforeCompile']>[0]
      foam.material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      expect(shader.uniforms.swFallPool.value.toArray().slice(0, 2)).toEqual([9.3, 5])
    } finally { tracker.disposeAll(); pack.disposeTextures() }
  })

  it('preserves clipped holes in the foam mesh and fades towards their edges', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
    doc.relations = { enabled: true }
    doc.terrainAreas.push(pond('high', rect(3000, 3000, 7600, 10000), 1200), pond('low', rect(7600, 4000, 11600, 9000), -500))
    const view = filterWorldForAudience(doc, 'gm'), group = new THREE.Group()
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    const derived = view.derivedRelations!, fall = derived.falls![0]
    const withHole = { ...fall, foamPolygons: [{ outerMm: rect(7600, 4000, 8500, 9000), holesMm: [rect(7920, 5500, 8200, 6700)] }] }
    try {
      for (const _ of mountWaterfalls(group, { ...view, derivedRelations: { ...derived, falls: [withHole] } }, () => pack, tracker)) void _
      const foam = group.getObjectByName('waterfall-foam') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      const ray = new THREE.Raycaster(new THREE.Vector3(8.05, 2, 6.1), new THREE.Vector3(0, -1, 0))
      expect(ray.intersectObject(foam)).toEqual([])
      ray.ray.origin.x = 7.8
      expect(ray.intersectObject(foam).length).toBeGreaterThan(0)
      const { width, height, data } = (foam.material.map as THREE.DataTexture).image
      const alpha = (x: number, z: number) => data![(Math.floor((z - 4) / 5 * height) * width + Math.floor((x - 7.6) / .9 * width)) * 4 + 3]
      expect(alpha(7.916, 6.0)).toBeLessThan(alpha(7.78, 6.0) * .25)
    } finally { tracker.disposeAll(); pack.disposeTextures() }
  })

  it('matches the themed deck, raised entry steps and bed-driven support height across rendering and collision', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
    doc.relations = { enabled: true }
    doc.rooms.push({ id: 'boat-house', floorId: 'ground', name: 'Boathouse', purpose: 'house', polygonMm: rect(3500, 2400, 7000, 6400),
      elevationMm: 1000, floorMaterial: 'wood-floor', visibility: 'public', packId: 'modern-urban' })
    doc.walls.push({ id: 'door-wall', floorId: 'ground', startMm: { x: 7000, y: 2400 }, endMm: { x: 7000, y: 6400 },
      roomIds: ['boat-house'], style: 'timber-cabin', thicknessMm: 160, elevationMm: 1000, heightMm: 2600, blocksSight: true, blocksMovement: true,
      openings: [{ id: 'door', wallId: 'door-wall', kind: 'door', state: 'open', locked: false, secret: false, revealed: true,
        centerOffsetMm: 2000, heightMm: 2100, widthMm: 1050, sillMm: 280 }] })
    doc.terrainAreas.push(pond('low', rect(4800, 1200, 13600, 10000), 150))
    const view = filterWorldForAudience(doc, 'gm')
    const provider = createTerrainProvider(view)
    const tracker = new ResourceTracker(), pack = createFantasyMedievalPack(), modern = createModernUrbanPack()
    const terrain = buildTerrain(view, pack, tracker, 'blend-2d', false, provider, 'balanced', undefined, undefined,
      id => id === 'modern-urban' ? modern : pack)
    try {
      const [pier] = view.derivedRelations!.waterfronts!
      expect(pier.steps?.map(step => step.elevationMm)).toEqual([1280, 1140])
      expect(provider.getHeightAt(7.12, 4.4)).toBe(1.28)
      expect(provider.getHeightAt(7.4, 4.4)).toBe(1.14)
      expect(provider.getHeightAt(8.1, 4.4)).toBe(1)
      expect(provider.isInsidePlayable(8.1, 4.4)).toBe(true)
      expect(provider.isInsidePlayable(9.4, 4.4)).toBe(false)
      const colliders = compileColliders(view, { terrain: provider })
      const threshold = colliders.find(box => box.id.includes('threshold') && box.maxY === 1.28)!
      const dock = colliders.find(box => box.id.includes(':deck:') && box.maxY === 1)!
      const support = colliders.find(box => box.id.includes(':support:'))!
      expect(threshold.tag).toBe('stairs')
      expect(dock.tag).toBe('bridge')
      expect(support.minY).toBeLessThan(.15)
      const model = terrain.group.getObjectByName('waterfront-glass')
      expect(model?.userData.pickTarget).toEqual({ kind: 'room', id: pier.roomId })
      expect(model?.children.every(part => part instanceof THREE.Mesh && part.geometry.index!.count > 0)).toBe(true)
      const drawn = new THREE.Box3().setFromObject(model!)
      const colliderBottom = Math.min(...colliders.filter(box => box.id.includes(':support:')).map(box => box.minY))
      expect(drawn.min.y).toBeCloseTo(colliderBottom, 4)

      const pierOnlyView = filterWorldForAudience({ ...doc, walls: [] }, 'gm')
      expect(pierOnlyView.derivedRelations!.waterfronts![0].platforms).toEqual([])
      const pierOnly = buildTerrain(pierOnlyView, pack, tracker, 'blend-2d', false)
      const piling = pierOnly.group.getObjectByName('waterfront-timber')
      expect(piling?.children.length).toBeGreaterThan(0)
      const pilingBounds = new THREE.Box3().setFromObject(piling!)
      expect(pilingBounds.min.y).toBeLessThan(.15)
      expect(pilingBounds.max.y).toBeCloseTo(.86, 4)
    } finally { tracker.disposeAll(); pack.disposeTextures(); modern.disposeTextures() }
  })

  it('uses the arch profile on derived bridges without flattening jetties into the riverbed', () => {
    const doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
    doc.relations = { enabled: true }
    doc.terrainAreas.push(pond('water', rect(5500, 2200, 11000, 9300), 350))
    for (const [id, a, b] of [['cross', { x: 3000, y: 3400 }, { x: 14000, y: 3400 }],
      ['land', { x: 3000, y: 7600 }, { x: 9500, y: 7600 }]] as const) {
      doc.paths.push({ id, floorId: 'ground', kind: 'road', centerlineMm: [a, b],
        widthMm: 1000, material: 'path-cobble', elevationMm: 0, visibility: 'public' })
    }
    const view = filterWorldForAudience(doc, 'gm')
    const terrain = createTerrainProvider(view)
    const bridges = view.paths.filter(path => path.kind === 'bridge')
    expect(bridges).toHaveLength(2)
    const colliders = compileColliders(view, { terrain })
    for (const bridge of bridges) {
      const jetty = view.derivedRelations!.byEntityId[bridge.id].kind === 'path-water-jetty'
      const measured = measureFluidBridgeDeckMm(bridge, point => terrain.getGroundHeightAt(point.x / 1000, point.y / 1000) * 1000, jetty)!
      const middle = measured.pointAt(measured.lengthMm / 2)
      expect(terrain.getHeightAt(middle.x / 1000, middle.y / 1000)).toBeCloseTo(middle.elevationMm / 1000, 2)
      const nearby = colliders.find(box => box.id.startsWith(`bridge:${bridge.id}:`) &&
        box.minX <= middle.x / 1000 && box.maxX >= middle.x / 1000)
      expect(nearby?.maxY).toBeCloseTo(middle.elevationMm / 1000, 2)
    }
  })
})
