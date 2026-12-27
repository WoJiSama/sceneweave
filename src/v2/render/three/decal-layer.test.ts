import { describe, expect, it, vi, afterEach } from 'vitest'
import * as THREE from 'three'
import type { DecalKind, DecalV2, WorldViewV2 } from '@sceneweave/core'
import { buildThreeDecalLayer } from './decal-layer.js'

const ALL_DECAL_KINDS: DecalKind[] = [
  'bloodstain',
  'scorch',
  'floor-crack',
  'arcane-circle',
  'woven-rug',
  'footprints',
  'wagon-ruts',
  'rubble',
  'oil-puddle',
  'chalk-sigil',
]

function makeDecal(overrides: Partial<DecalV2> & { id: string; kind: DecalKind }): DecalV2 {
  return {
    floorId: 'f1',
    positionMm: { x: 2000, y: 3000 },
    widthMm: 1600,
    depthMm: 1200,
    rotationDeg: 45,
    opacity: 0.72,
    seed: 101,
    visibility: 'public',
    ...overrides,
  }
}

function makeView(overrides: Partial<WorldViewV2> = {}): WorldViewV2 {
  return {
    sourceId: 'w1',
    name: 'Test World',
    packId: 'fantasy-medieval',
    audience: 'gm',
    environment: {} as WorldViewV2['environment'],
    floor: {
      id: 'f1',
      name: 'Ground',
      index: 0,
      elevationMm: 0,
      boundsMm: { x: 0, y: 0, width: 10000, height: 10000 },
    },
    boundsMm: { x: 0, y: 0, width: 10000, height: 10000 },
    buildings: [],
    rooms: [],
    walls: [],
    terrainAreas: [],
    paths: [],
    props: [],
    lights: [],
    privacyMasks: [],
    notes: [],
    decals: [],
    assets: {},
    ...overrides,
  }
}

function makeMockCanvasContext(): CanvasRenderingContext2D {
  const noop = vi.fn()
  const grad = { addColorStop: noop }
  return {
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    fill: noop,
    stroke: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    createRadialGradient: vi.fn(() => grad),
    createLinearGradient: vi.fn(() => grad),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  } as unknown as CanvasRenderingContext2D
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('buildThreeDecalLayer', () => {
  it('builds horizontal decal meshes for all 10 DecalKinds with headless fallback materials', () => {
    const decals = ALL_DECAL_KINDS.map((kind, idx) =>
      makeDecal({
        id: `d-${idx}`,
        kind,
        positionMm: { x: idx * 1000, y: 2000 },
        widthMm: 1500,
        depthMm: 900,
        rotationDeg: 30,
        opacity: 0.72,
        seed: idx + 1,
      }),
    )

    const { group, dispose } = buildThreeDecalLayer(makeView({ decals }), {
      sampleElevationMm: x => (x === 0 ? 500 : 1200),
    })

    expect(group.name).toBe('story-decals')
    expect(group.children).toHaveLength(10)

    const first = group.children[0] as THREE.Mesh
    expect(first.userData).toEqual({ entityKind: 'decal', entityId: 'd-0' })
    expect(first.position.x).toBeCloseTo(0)
    expect(first.position.y).toBeCloseTo(0.5 + 0.018)
    expect(first.position.z).toBeCloseTo(2)
    expect(first.rotation.x).toBeCloseTo(-Math.PI / 2)
    expect(first.rotation.z).toBeCloseTo((-30 * Math.PI) / 180)

    const geo = first.geometry as THREE.PlaneGeometry
    expect(geo.parameters.width).toBeCloseTo(1.5)
    expect(geo.parameters.height).toBeCloseTo(0.9)

    const mat = first.material as THREE.MeshBasicMaterial
    expect(mat.transparent).toBe(true)
    expect(mat.opacity).toBeCloseTo(0.72)
    expect(mat.depthWrite).toBe(false)
    expect(mat.polygonOffset).toBe(true)
    expect(mat.polygonOffsetFactor).toBe(-2)
    expect(mat.polygonOffsetUnits).toBe(-2)

    const second = group.children[1] as THREE.Mesh
    expect(second.position.y).toBeCloseTo(1.2 + 0.018)

    const geoSpy = vi.spyOn(geo, 'dispose')
    const matSpy = vi.spyOn(mat, 'dispose')
    dispose()
    expect(geoSpy).toHaveBeenCalledTimes(1)
    expect(matSpy).toHaveBeenCalledTimes(1)
    expect(group.children).toHaveLength(0)
  })

  it('skips decals inside privacy masks and gm-only decals for player audience', () => {
    const mask = {
      id: 'mask-1',
      floorId: 'f1',
      outerMm: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 4000 },
        { x: 0, y: 4000 },
      ],
      holesMm: [],
    }
    const decals = [
      makeDecal({ id: 'masked-public', kind: 'bloodstain', positionMm: { x: 1000, y: 1000 }, visibility: 'public' }),
      makeDecal({ id: 'gm-secret', kind: 'chalk-sigil', positionMm: { x: 6000, y: 6000 }, visibility: 'gm' }),
      makeDecal({ id: 'visible-public', kind: 'woven-rug', positionMm: { x: 6000, y: 6000 }, visibility: 'public' }),
    ]

    const gmLayer = buildThreeDecalLayer(makeView({ audience: 'gm', privacyMasks: [mask], decals }))
    expect(gmLayer.group.children).toHaveLength(3)
    gmLayer.dispose()

    const playerLayer = buildThreeDecalLayer(makeView({ audience: 'player', privacyMasks: [mask], decals }))
    expect(playerLayer.group.children).toHaveLength(1)
    expect(playerLayer.group.children[0].userData).toEqual({ entityKind: 'decal', entityId: 'visible-public' })
    playerLayer.dispose()
  })

  it('generates and caches CanvasTextures when document exists and disposes them cleanly', () => {
    const mockCtx = makeMockCanvasContext()
    const createElement = vi.fn(() => ({
      width: 0,
      height: 0,
      getContext: vi.fn(() => mockCtx),
    }))
    vi.stubGlobal('document', { createElement })

    const decals = ALL_DECAL_KINDS.map((kind, i) =>
      makeDecal({ id: `t-${i}`, kind, seed: 7, tint: '#aa3344' }),
    )
    // Duplicate first decal kind/seed/tint to verify cache hit.
    decals.push(makeDecal({ id: 't-dup', kind: 'bloodstain', seed: 7, tint: '#aa3344' }))

    const layer = buildThreeDecalLayer(makeView({ decals }))
    expect(layer.group.children).toHaveLength(11)
    expect(createElement).toHaveBeenCalledTimes(10)

    const m0 = (layer.group.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial
    const mDup = (layer.group.children[10] as THREE.Mesh).material as THREE.MeshBasicMaterial
    expect(m0.map).toBeInstanceOf(THREE.CanvasTexture)
    expect(m0.map).toBe(mDup.map)

    const texDispose = vi.spyOn(m0.map!, 'dispose')
    layer.dispose()
    layer.dispose() // idempotent
    expect(texDispose).toHaveBeenCalledTimes(1)
  })
})
