import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OpeningV2, PathV2, PropV2, RoomV2, TerrainAreaV2, WallV2, WorldViewV2 } from '@sceneweave/core'
import { buildArchitecture, resolveSurfaceAssetMaterial, type ThreeThemePack } from './architecture.js'
import { resolvePickHits3D } from './engine.js'
import { PLACEMENT_REJECT_REASONS, pickPropPlacement3D, resolveSurfacePlacementWithReason } from './placement.js'
import {
  applyTintToModel,
  clearBuiltinHeroModelCache,
  parsePackAssetId,
  resolveBuiltinHeroModelUrl,
  resolveExplicitModelUrl,
  resolvePackOverlayModelUrl,
  setInstalledAssetPacksForTesting,
  type HeroModelManifest,
  type PackAssetManifest,
} from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'

const boundsMm = { x: 0, y: 0, width: 10000, height: 10000 }

function makeView(overrides: Partial<WorldViewV2> = {}): WorldViewV2 {
  return {
    sourceId: 'wave2c',
    name: 'Wave 2C fixture',
    packId: 'fantasy-medieval',
    audience: 'gm',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 45, sunElevationDeg: 50 },
    floor: { id: 'f1', name: 'Floor 1', index: 0, elevationMm: 0, boundsMm },
    boundsMm,
    buildings: [],
    rooms: [],
    walls: [],
    terrainAreas: [],
    paths: [],
    props: [],
    lights: [],
    privacyMasks: [],
    notes: [],
    assets: {},
    ...overrides,
  }
}

function makePack(): ThreeThemePack {
  const surface = { color: '#9c8c78', roughness: 0.85, metalness: 0, repeatMeters: [2, 2] as [number, number] }
  return {
    id: 'fantasy-medieval',
    name: 'Fixture',
    description: 'Wave 2C fixture',
    getAtmosphere: () => ({
      lighting: {
        skyTop: '#88b0d8',
        skyHorizon: '#d8e4ec',
        skyBottom: '#b0b8c0',
        fogColor: '#d0d8e0',
        fogNearM: 18,
        fogFarM: 90,
        sunColor: '#fff5e0',
        sunIntensity: 1.2,
        sunPosition: [10, 20, 10],
        hemiSkyColor: '#d8e8ff',
        hemiGroundColor: '#7a7064',
        hemiIntensity: 0.6,
        ambientColor: '#ffffff',
        ambientIntensity: 0.6,
        exposure: 1,
        windowEmissiveColor: '#ffcf88',
        windowEmissiveIntensity: 0.4,
        pointLightMultiplier: 1,
      },
      weather: {
        fogDensityMultiplier: 1,
        sunMultiplier: 1,
        particleKind: 'none',
        particleCount: 0,
        particleColor: '#ffffff',
      },
    }),
    getSurfaceMaterial: () => surface,
    getRoofMaterial: () => surface,
    getWallMaterials: () => ({ exterior: surface, interior: surface, cap: surface, trimColor: '#5a4332' }),
    buildProp: () => null,
    disposeTextures() {},
  }
}

function makeWallWithOpening(opening: Partial<OpeningV2>): WallV2 {
  return {
    id: 'w1',
    floorId: 'f1',
    startMm: { x: 1000, y: 2000 },
    endMm: { x: 7000, y: 2000 },
    thicknessMm: 220,
    heightMm: 2800,
    elevationMm: 0,
    style: 'tavern-masonry',
    roomIds: ['r1'],
    blocksSight: true,
    blocksMovement: true,
    openings: [
      {
        id: 'op1',
        wallId: 'w1',
        kind: 'door',
        centerOffsetMm: 3000,
        widthMm: 1400,
        sillMm: 0,
        heightMm: 2200,
        state: 'closed',
        locked: false,
        secret: false,
        revealed: true,
        ...opening,
      },
    ],
  }
}

const room1: RoomV2 = {
  id: 'r1',
  floorId: 'f1',
  name: 'Hall',
  purpose: 'interior',
  polygonMm: [{ x: 1000, y: 2000 }, { x: 7000, y: 2000 }, { x: 7000, y: 7000 }, { x: 1000, y: 7000 }],
  elevationMm: 0,
  floorMaterial: 'stone-floor',
  visibility: 'public',
}

const trackers: ResourceTracker[] = []
function newTracker() {
  const t = new ResourceTracker()
  trackers.push(t)
  return t
}

afterEach(() => {
  while (trackers.length) trackers.pop()!.disposeAll()
  clearBuiltinHeroModelCache()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Wave 2C — prop-adapter packAssetId, modelVariant & tint', () => {
  const packManifest: PackAssetManifest = {
    format: 'sceneweave-pack-assets',
    schemaVersion: 1,
    packId: 'fantasy-medieval',
    version: 'v1',
    license: 'CC0-1.0',
    attribution: 'Test',
    models: [
      {
        id: 'crate',
        category: 'crate',
        file: 'models/crate-0.glb',
        variants: ['models/crate-0.glb', 'models/crate-1.glb', 'models/crate-2.glb'],
        license: 'CC0-1.0',
      },
    ],
    architecture: {
      chimney: ['models/chimney-a.glb', 'models/chimney-b.glb'],
    },
  }

  const builtinManifest: HeroModelManifest = {
    format: 'sceneweave-hero-models',
    schemaVersion: 1,
    license: 'MIT',
    attribution: 'Sceneweave',
    models: [
      {
        id: 'hero-barrel',
        category: 'barrel',
        file: 'barrel.glb',
        variants: ['barrel.glb', 'barrel-alt.glb'],
        license: 'MIT',
        defaultSizeMm: { width: 600, depth: 600, height: 900 },
      },
    ],
  }

  it('parses pack-model, arch-slot, and builtin packAssetId formats and rejects traversal', () => {
    expect(parsePackAssetId('fantasy-medieval:models/props-crate-apple.glb')).toEqual({
      source: 'pack-model',
      packId: 'fantasy-medieval',
      file: 'models/props-crate-apple.glb',
    })
    expect(parsePackAssetId('fantasy-medieval:arch/chimney:1')).toEqual({
      source: 'arch',
      packId: 'fantasy-medieval',
      slot: 'chimney',
      index: 1,
    })
    expect(parsePackAssetId('builtin:barrel')).toEqual({ source: 'builtin', heroId: 'barrel' })
    expect(parsePackAssetId('fantasy-medieval:../secret.glb')).toBeNull()
    expect(parsePackAssetId('Bad Pack!:models/x.glb')).toBeNull()
  })

  it('resolves explicit model URLs and deterministic modelVariant modulo wrapping', () => {
    const map = new Map<string, PackAssetManifest | null>([['fantasy-medieval', packManifest]])
    expect(resolveExplicitModelUrl(
      { id: 'p1', packAssetId: 'fantasy-medieval:models/props-crate-apple.glb' },
      map, builtinManifest,
    )).toMatch(/assets\/packs\/fantasy-medieval\/models\/props-crate-apple\.glb$/)

    expect(resolveExplicitModelUrl(
      { id: 'p2', packAssetId: 'fantasy-medieval:arch/chimney:3' },
      map, builtinManifest,
    )).toMatch(/assets\/packs\/fantasy-medieval\/models\/chimney-b\.glb$/)

    expect(resolveExplicitModelUrl(
      { id: 'p3', packAssetId: 'builtin:barrel', modelVariant: 1 },
      map, builtinManifest,
    )).toMatch(/assets\/models\/barrel-alt\.glb$/)

    expect(resolvePackOverlayModelUrl('crate', 'fantasy-medieval', packManifest, 'seed-a', 2))
      .toMatch(/models\/crate-2\.glb$/)
    expect(resolvePackOverlayModelUrl('crate', 'fantasy-medieval', packManifest, 'seed-b', 4))
      .toMatch(/models\/crate-1\.glb$/)
    expect(resolveBuiltinHeroModelUrl('barrel', 'fantasy-medieval', builtinManifest, 'seed-x', 1))
      .toMatch(/barrel-alt\.glb$/)
    expect(resolveBuiltinHeroModelUrl('barrel', 'fantasy-medieval', builtinManifest, 'seed-x', 2))
      .toMatch(/barrel\.glb$/)
  })

  it('applies tint onto cloned mesh materials without mutating the source material', () => {
    const tracker = newTracker()
    const sourceMat = new THREE.MeshStandardMaterial({ color: '#ffffff' })
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), sourceMat)
    const model = new THREE.Group().add(mesh)
    applyTintToModel(model, '#ff0000', tracker)
    expect(mesh.material).not.toBe(sourceMat)
    expect((mesh.material as THREE.MeshStandardMaterial).color.getHexString()).toBe('ff0000')
    expect(sourceMat.color.getHexString()).toBe('ffffff')
    expect((mesh.material as THREE.MeshStandardMaterial).userData.tinted).toBe(true)
  })
})

describe('Wave 2C — placement.ts detailed Chinese rejection reasons', () => {
  it('returns specific Chinese reasons for out-of-bounds, roof/water, steep ground, tilted prop, and mode mismatch', () => {
    const view = makeView()
    const makeRay = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) =>
      new THREE.Raycaster(new THREE.Vector3(ox, oy, oz), new THREE.Vector3(dx, dy, dz).normalize())

    // Out of bounds
    const oobRoot = new THREE.Group()
    const oobFloor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial())
    oobFloor.rotation.x = -Math.PI / 2
    oobFloor.name = 'terrain-ground'
    oobRoot.add(oobFloor)
    oobRoot.updateMatrixWorld(true)
    const oobRes = resolveSurfacePlacementWithReason(makeRay(15, 5, 15, 0, -1, 0), oobRoot, view, undefined)
    expect(oobRes.placement).toBeNull()
    expect(oobRes.reason).toBe(PLACEMENT_REJECT_REASONS.outOfBounds)
    expect(pickPropPlacement3D(makeRay(15, 5, 15, 0, -1, 0), oobRoot, view, undefined)).toBeNull()

    // Water hit
    const waterRoot = new THREE.Group()
    const water = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial())
    water.rotation.x = -Math.PI / 2
    water.position.set(5, 0, 5)
    water.name = 'water-surface'
    waterRoot.add(water)
    waterRoot.updateMatrixWorld(true)
    const waterRes = resolveSurfacePlacementWithReason(makeRay(5, 5, 5, 0, -1, 0), waterRoot, view, undefined)
    expect(waterRes.placement).toBeNull()
    expect(waterRes.reason).toBe(PLACEMENT_REJECT_REASONS.roofOrWater)

    // Steep ground (normal.y < 0.35)
    const steepRoot = new THREE.Group()
    const steep = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial())
    steep.position.set(5, 2, 5)
    steep.rotation.x = -0.2 // ~11 deg from vertical -> normal.y ~ 0.198
    steep.name = 'terrain-ground'
    steepRoot.add(steep)
    steepRoot.updateMatrixWorld(true)
    const steepRes = resolveSurfacePlacementWithReason(makeRay(5, 3, 10, 0, -0.2, -1), steepRoot, view, undefined)
    expect(steepRes.placement).toBeNull()
    expect(steepRes.reason).toBe(PLACEMENT_REJECT_REASONS.steepGround)

    // Tilted prop top (normal.y < 0.72)
    const propRoot = new THREE.Group()
    const propGroup = new THREE.Group()
    propGroup.userData.entity = { kind: 'prop', id: 'table-1' }
    const tiltedTop = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial())
    tiltedTop.position.set(5, 1, 5)
    tiltedTop.rotation.x = -Math.PI / 5 // normal.y ~ 0.587 < 0.72
    propGroup.add(tiltedTop)
    propRoot.add(propGroup)
    propRoot.updateMatrixWorld(true)
    const propRes = resolveSurfacePlacementWithReason(makeRay(5, 6, 6, 0, -1, -0.2), propRoot, view, undefined, { mode: 'surface' })
    expect(propRes.placement).toBeNull()
    expect(propRes.reason).toBe(PLACEMENT_REJECT_REASONS.tiltedPropTop)

    // Mode mismatch: pointing at flat ground in wall mode
    const floorRoot = new THREE.Group()
    const flatFloor = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial())
    flatFloor.rotation.x = -Math.PI / 2
    flatFloor.position.set(5, 0, 5)
    flatFloor.name = 'room-floor'
    floorRoot.add(flatFloor)
    floorRoot.updateMatrixWorld(true)
    const mismatchRes = resolveSurfacePlacementWithReason(makeRay(5, 5, 5, 0, -1, 0), floorRoot, view, undefined, { mode: 'wall' })
    expect(mismatchRes.placement).toBeNull()
    expect(mismatchRes.reason).toBe(PLACEMENT_REJECT_REASONS.modeMismatch)
  })
})

describe('Wave 2C — 3D picking priority & InstancedMesh resolution', () => {
  const mkHit = (object: THREE.Object3D, distance: number, instanceId?: number): THREE.Intersection => ({
    distance,
    point: new THREE.Vector3(),
    object,
    instanceId,
  })

  it('resolves strict priority opening > prop > light > path > wall > room > terrainArea', () => {
    const mk = (target: unknown) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
      m.userData.pickTarget = target
      return m
    }
    const opening = mk({ kind: 'opening', id: 'o1', wallId: 'w1' })
    const prop = mk({ kind: 'prop', id: 'p1' })
    const light = mk({ kind: 'light', id: 'l1' })
    light.userData.lightProxy = true
    light.userData.ignorePlacement = true
    const path = mk({ kind: 'path', id: 'pa1' })
    const wall = mk({ kind: 'wall', id: 'w1' })
    const room = mk({ kind: 'room', id: 'r1' })
    const terrain = mk({ kind: 'terrainArea', id: 't1' })

    // Even when lower-priority items are closer, higher-priority wins
    expect(resolvePickHits3D([mkHit(terrain, 1), mkHit(room, 2), mkHit(wall, 3), mkHit(path, 4), mkHit(light, 5), mkHit(prop, 6), mkHit(opening, 7)], { audience: 'gm' }))
      .toEqual({ kind: 'opening', id: 'o1', wallId: 'w1' })
    expect(resolvePickHits3D([mkHit(terrain, 1), mkHit(room, 2), mkHit(wall, 3), mkHit(path, 4), mkHit(light, 5), mkHit(prop, 6)], { audience: 'gm' }))
      .toEqual({ kind: 'prop', id: 'p1' })
    expect(resolvePickHits3D([mkHit(terrain, 1), mkHit(room, 2), mkHit(wall, 3), mkHit(path, 4), mkHit(light, 5)], { audience: 'gm' }))
      .toEqual({ kind: 'light', id: 'l1' })
    // Player audience never picks lights
    expect(resolvePickHits3D([mkHit(path, 4), mkHit(light, 1)], { audience: 'player' }))
      .toEqual({ kind: 'path', id: 'pa1' })
    expect(resolvePickHits3D([mkHit(terrain, 1), mkHit(room, 2), mkHit(wall, 3)], { audience: 'gm' }))
      .toEqual({ kind: 'wall', id: 'w1' })
    expect(resolvePickHits3D([mkHit(terrain, 1), mkHit(room, 2)], { audience: 'gm' }))
      .toEqual({ kind: 'room', id: 'r1' })
    expect(resolvePickHits3D([mkHit(terrain, 1)], { audience: 'gm' }))
      .toEqual({ kind: 'terrainArea', id: 't1' })

    // Tie-break by nearest distance within same priority tier
    const wall2 = mk({ kind: 'wall', id: 'w2' })
    expect(resolvePickHits3D([mkHit(wall, 5), mkHit(wall2, 2)], { audience: 'gm' }))
      .toEqual({ kind: 'wall', id: 'w2' })
  })

  it('resolves batched InstancedMesh hits via userData.pickInstances', () => {
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 3)
    inst.userData.pickInstances = [
      { kind: 'wall', id: 'wall-0' },
      { kind: 'wall', id: 'wall-1' },
      { kind: 'wall', id: 'wall-2' },
    ]
    expect(resolvePickHits3D([mkHit(inst, 4, 2)], { audience: 'gm' })).toEqual({ kind: 'wall', id: 'wall-2' })
  })
})

describe('Wave 2C — architecture opening styles, surfaceAssetRef & terrain picking tags', () => {
  it('builds double doors swinging symmetrically, archways with hitbox, and hingeSide/swingDirection pivots', () => {
    const pack = makePack()
    // Double door open
    const dbl = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'double', state: 'open' })] }), pack, newTracker())
    const leftLeaf = dbl.group.getObjectByName('door-leaf')!
    const rightLeaf = dbl.group.getObjectByName('door-leaf-right')!
    expect(leftLeaf).toBeDefined()
    expect(rightLeaf).toBeDefined()
    expect(Math.abs(leftLeaf.rotation.y)).toBeCloseTo(THREE.MathUtils.degToRad(72), 4)
    expect(leftLeaf.rotation.y).toBeCloseTo(-rightLeaf.rotation.y, 4)

    // Archway has no door leaf and has clickable hitbox tagged opening
    const arch = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'archway', state: 'open' })] }), pack, newTracker())
    expect(arch.group.getObjectByName('door-leaf')).toBeUndefined()
    const hitbox = arch.group.getObjectByName('archway-hitbox')!
    expect(hitbox).toBeDefined()
    expect(hitbox.userData.pickTarget).toEqual({ kind: 'opening', id: 'op1', wallId: 'w1' })

    // Single door hingeSide right vs left, inward vs outward
    const rightOut = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'single', state: 'open', hingeSide: 'right', swingDirection: 'outward' })] }), pack, newTracker())
    const rightIn = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'single', state: 'open', hingeSide: 'right', swingDirection: 'inward' })] }), pack, newTracker())
    const rOutLeaf = rightOut.group.getObjectByName('door-leaf')!
    const rInLeaf = rightIn.group.getObjectByName('door-leaf')!
    expect(rOutLeaf.position.x).toBeGreaterThan(3)
    expect(rOutLeaf.rotation.y).toBeCloseTo(-rInLeaf.rotation.y, 4)

    // Sliding door translates when open
    const slideClosed = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'sliding', state: 'closed' })] }), pack, newTracker())
    const slideOpen = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'sliding', state: 'open' })] }), pack, newTracker())
    expect(slideClosed.group.getObjectByName('sliding-track')).toBeDefined()
    expect(slideOpen.group.getObjectByName('door-leaf')!.position.x).not.toBeCloseTo(
      slideClosed.group.getObjectByName('door-leaf')!.position.x, 2,
    )

    // Gate & glass doors
    const gate = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'iron-bars' })] }), pack, newTracker())
    expect(gate.group.getObjectByName('gate-bar')).toBeDefined()
    const glass = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'glass' })] }), pack, newTracker())
    expect(glass.group.getObjectByName('glass-door-pane')).toBeDefined()
  })

  it('visibly swings shuttered windows and casements between open and closed states', () => {
    const pack = makePack()
    const closedWin = buildArchitecture(
      makeView({ rooms: [room1], walls: [makeWallWithOpening({ kind: 'window', style: 'shuttered', sillMm: 900, heightMm: 1200, state: 'closed' })] }),
      pack, newTracker(),
    )
    const openWin = buildArchitecture(
      makeView({ rooms: [room1], walls: [makeWallWithOpening({ kind: 'window', style: 'shuttered', sillMm: 900, heightMm: 1200, state: 'open' })] }),
      pack, newTracker(),
    )
    expect(closedWin.group.getObjectByName('window-shutter-left')!.rotation.y).toBe(0)
    expect(closedWin.group.getObjectByName('window-shutter-right')!.rotation.y).toBe(0)
    expect(Math.abs(openWin.group.getObjectByName('window-shutter-left')!.rotation.y)).toBeCloseTo(THREE.MathUtils.degToRad(155), 4)
    expect(Math.abs(openWin.group.getObjectByName('window-shutter-right')!.rotation.y)).toBeCloseTo(THREE.MathUtils.degToRad(155), 4)

    const openMullion = buildArchitecture(
      makeView({ rooms: [room1], walls: [makeWallWithOpening({ kind: 'window', style: 'mullion', sillMm: 900, heightMm: 1200, state: 'open' })] }),
      pack, newTracker(),
    )
    expect(openMullion.group.getObjectByName('window-casement-left')).toBeDefined()
    expect(openMullion.group.getObjectByName('window-casement-right')).toBeDefined()
  })

  it('tags room, wall, terrainArea, and path meshes for full 3D picking', () => {
    const pack = makePack()
    const arch = buildArchitecture(makeView({ rooms: [room1], walls: [makeWallWithOpening({ style: 'single' })] }), pack, newTracker())
    expect(arch.group.getObjectByName('room-floor')!.userData.pickTarget).toEqual({ kind: 'room', id: 'r1' })
    const wallSolid = arch.group.getObjectByName('wall-solid') ?? arch.group.getObjectByName('wall-lintel')
    expect(wallSolid?.userData.pickTarget).toEqual({ kind: 'wall', id: 'w1' })

    const area: TerrainAreaV2 = {
      id: 'ta1', floorId: 'f1', kind: 'ground',
      polygonMm: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 8000 }, { x: 0, y: 8000 }],
      elevationMm: 0, priority: 0, material: 'ground-grass', visibility: 'public',
    }
    const road: PathV2 = {
      id: 'path1', floorId: 'f1', kind: 'road',
      centerlineMm: [{ x: 500, y: 1000 }, { x: 6000, y: 1000 }],
      widthMm: 1400, elevationMm: 0, material: 'path-gravel', visibility: 'public',
    }
    const terrain = buildTerrain(makeView({ terrainAreas: [area], paths: [road] }), pack, newTracker())
    expect(terrain.group.getObjectByName('terrain-ground')!.userData.pickTarget).toEqual({ kind: 'terrainArea', id: 'ta1' })
    expect(terrain.group.getObjectByName('road-ribbon')!.userData.pickTarget).toEqual({ kind: 'path', id: 'path1' })
  })

  it('falls back cleanly without fetching when pack surfaceAssetRef is not installed', () => {
    setInstalledAssetPacksForTesting([])
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const triple = { color: '#998877', roughness: 0.85, metalness: 0, repeatMeters: [2, 2] as [number, number] }
    const mat = resolveSurfaceAssetMaterial(
      triple,
      { source: 'pack', packId: 'fantasy-medieval', surfaceKey: 'red-brick', tileSizeMm: 2000 },
      makeView(),
      newTracker(),
      'blend-2d',
    )
    expect(mat.color.getHexString()).toBe('998877')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
