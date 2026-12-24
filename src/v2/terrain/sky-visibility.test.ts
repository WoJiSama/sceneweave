import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterSceneForAudience, parseWorldBlueprint, WorldStore } from '@sceneweave/core'
import { rockVertexIndex } from './excavation-weld.js'
import { compileGeology } from './geology.js'
import { compileRockMassPlan } from './rock-mass.js'
import { bakeSkyVisibility, skyOccluderTriangles } from './sky-visibility.js'
import { prepareSpatialScene } from './spatial-query.js'

const high = { quality: 'high' } as const
const origin = [0, 0, 0]
const p = (x: number, y: number) => ({ x, y })

function deck(x: number, y: number, z: number, w: number, h: number) {
  const a = [x-w,y-h,z], b = [x+w,y-h,z], c = [x+w,y+h,z], d = [x-w,y+h,z]
  return [...a,...b,...c, ...a,...c,...d]
}

describe('directional sky depth in absolute millimetres', () => {
  it.each(['high','balanced'] as const)('resolves open ground, an alcove, a raised deck and stacked ceilings on %s', quality => {
    const positionsMm = new Float32Array([0,0,0, 0,0,3000, 0,0,6000, 8000,0,0, 18000,0,0, -18000,0,0])
    const input = { positionsMm, trianglesMm: new Float32Array([
      ...deck(0,0,3000,5000,5000), ...deck(0,0,6000,4700,4700),
      ...deck(8000,0,2000,4000,1200), ...deck(-18000,-2000,2000,5000,3000),
    ]) }
    const { visibility, stats } = bakeSkyVisibility(input, { quality })
    expect(stats).toEqual({ receiverCount: 6, triangleCount: 8, resolution: quality === 'high' ? 320 : 192, bakeMs: 0 })
    for (const i of [0,1,3,5]) expect(visibility[i]).toBeLessThanOrEqual(120)
    for (const i of [2,4]) expect(visibility[i]).toBeGreaterThanOrEqual(245)
    expect(bakeSkyVisibility(input, { quality }).visibility).toEqual(visibility)
  })

  it('measures all four oblique rays at slope 1.2 and the vertical ray with 3/16 and 4/16 weights', () => {
    const sample = (x: number, y: number) => bakeSkyVisibility({
      trianglesMm: deck(x,y,2000,75,75), positionsMm: origin,
    }, { ...high, resolution: 64 })
    expect(sample(0,0).visibility[0]).toBe(191)
    for (const sign of [-1,1]) for (const [x,y] of [[0,sign*2400],[sign*2400,0]]) {
      expect(sample(x,y).visibility[0]).toBe(207)
    }
    expect(sample(1600,0).stats.resolution).toBe(64)
    expect(sample(1600,0).visibility[0]).toBe(255)
  })

  it('rasterizes both windings and horizontal edge endpoints at negative coordinates', () => {
    const a = [-7000,-4000,3000], b = [5000,-4000,3000], c = [-7000,8000,3000]
    const sample = (trianglesMm: number[]) => bakeSkyVisibility({
      trianglesMm, positionsMm: [...origin, -7000,-4000,0, -5000,-2000,0, 5000,8000,0],
    }, { ...high, resolution: 25 }).visibility
    const first = sample([...a,...b,...c])
    expect(first).toEqual(sample([...c,...b,...a]))
    expect(first).toEqual(sample([...b,...c,...a]))
    expect(first[1]).toBeLessThanOrEqual(191)
    expect(first[2]).toBeLessThanOrEqual(120)
    expect(first[3]).toBe(255)
  })

  it('weights an island belly and cliff hemisphere, and biases a coplanar receiver without ignoring the roof', () => {
    const input = { trianglesMm: deck(0,0,30,6000,6000), positionsMm: [...origin,...origin,...origin,...origin],
      normals: [0,0,1, 0,0,-1, 0,1,0, 0,0,0] }
    const clear = bakeSkyVisibility(input, { ...high, receiverBiasMm: 40 })
    expect([...clear.visibility]).toEqual([255,0,128,255])
    expect(bakeSkyVisibility(input, { ...high, receiverBiasMm: 10 }).visibility.every(v => !v)).toBe(true)
  })

  it('excludes only the receiving proxy and preserves overlapping neighbours and the real overhang', () => {
    const box = { minX: -5000, maxX: 5000, minY: -5000, maxY: 5000, minElevationMm: -2000, maxElevationMm: 2000 }
    const input = { trianglesMm: [], positionsMm: [...origin,...origin], proxies: [{ box, receiver: 0 }] }
    expect([...bakeSkyVisibility(input, high).visibility]).toEqual([255,0])
    const behind = { ...box, minElevationMm: 400, maxElevationMm: 500 }
    expect(bakeSkyVisibility({ ...input, proxies: [...input.proxies,{ box: behind }] }, high).visibility[0]).toBe(0)
    expect(bakeSkyVisibility({ ...input, trianglesMm: deck(0,0,1000,3000,3000) }, high).visibility[0]).toBe(0)
  })

  it('keeps an exact owner-ray hit when a narrow neighbour falls between raster samples', () => {
    const box = { minX: 800, maxX: 900, minY: 800, maxY: 900, minElevationMm: 0, maxElevationMm: 1200 }
    const neighbour = { minX: 990, maxX: 1010, minY: 990, maxY: 1010, minElevationMm: 2000, maxElevationMm: 3000 }
    const input = { trianglesMm: [], positionsMm: [1000,1000,0, ...origin, 10000,10000,0],
      proxies: [{ box, receiver: 0 }, { box: neighbour }] }
    expect(bakeSkyVisibility(input, { ...high, resolution: 8 }).visibility[0]).toBe(191)
  })

  it('filters private ceilings before rasterization and rejects cross-audience or unrelated inputs', () => {
    const doc = createBlankWorld({ widthMm: 18000, heightMm: 16000 })
    doc.rooms.push({ id: 'hidden', floorId: doc.floors[0].id, name: '', purpose: '', elevationMm: 0, visibility: 'gm',
      floorMaterial: 'stone-floor', polygonMm: [p(2000,2000),p(16000,2000),p(16000,14000),p(2000,14000)],
      frontage: { storeys: 1, roofTone: 'slate', wallStyle: 'ruins-stone', roof: { style: 'gable',
        material: 'slate', overhangMm: 0, pitchDeg: 30, ridgeAxis: 'auto' } } })
    const gm = filterSceneForAudience(doc, 'gm'), player = filterSceneForAudience(doc, 'player')
    const measure = (scene: typeof gm) => bakeSkyVisibility({ positionsMm: [9000,8000,0],
      trianglesMm: skyOccluderTriangles(scene.floors[0], compileGeology(scene), scene) }, high).visibility
    expect(measure(gm)[0]).toBeLessThanOrEqual(120)
    expect(measure(player)[0]).toBe(255)
    doc.rooms = []
    expect(measure(filterSceneForAudience(doc,'player'))).toEqual(measure(player))
    expect(() => skyOccluderTriangles(player.floors[0],compileGeology(gm))).toThrow()
    expect(() => skyOccluderTriangles(player.floors[0],compileGeology(player),{ ...player, sourceId: 'other' })).toThrow()
  })

  it('keeps masked roof facets out of player sky depth and respects vertical bounds and public holes', () => {
    const scene = filterSceneForAudience(createBlankWorld({ widthMm: 18000, heightMm: 16000 }), 'player')
    const v = scene.floors[0], floorId = v.floor.id
    const rect = (x: number, y: number, w: number, h: number) => [p(x,y),p(x+w,y),p(x+w,y+h),p(x,y+h)]
    v.rooms = [{ id: 'hall', floorId, name: '', purpose: '', elevationMm: 0, visibility: 'public',
      floorMaterial: 'stone-floor', polygonMm: rect(2000,2000,14000,12000),
      frontage: { storeys: 1, roofTone: 'slate', wallStyle: 'ruins-stone', roof: { style: 'gable',
        material: 'slate', overhangMm: 0, pitchDeg: 30, ridgeAxis: 'auto' } } }]
    const mask = { id: 'mask', floorId, outerMm: rect(8800,6500,10,2500), holesMm: [],
      bottomElevationMm: 2800, topElevationMm: 3400 }
    const sample = (privacyVolumes: typeof scene.privacyVolumes) => bakeSkyVisibility({
      positionsMm: [9000,8000,0], trianglesMm: skyOccluderTriangles(v,compileGeology(scene),{ ...scene, privacyVolumes }),
    }, high).visibility[0]
    expect(sample([])).toBe(0)
    expect(sample([mask])).toBe(255)
    expect(sample([{ ...mask, topElevationMm: 2900 }])).toBe(0)
    expect(sample([{ ...mask, outerMm: rect(0,0,18000,16000), holesMm: [rect(1000,1000,16000,14000)] }])).toBe(0)
    v.privacyMasks = [mask]
    expect(sample([])).toBe(255)
  })

  it('replays exactly the same bytes after a bridge edit, undo and redo', () => {
    const doc = createBlankWorld({ widthMm: 30000, heightMm: 20000 })
    const store = new WorldStore(doc)
    const sample = () => {
      const scene = filterSceneForAudience(store.getSnapshot(),'player')
      const trianglesMm = skyOccluderTriangles(scene.floors[0], compileGeology(scene), scene)
      return bakeSkyVisibility({ trianglesMm, positionsMm: [12000,9500,0, 11000,3000,0] }, high).visibility
    }
    const open = sample()
    expect(store.addPath({ kind: 'bridge', floorId: doc.floors[0].id, centerlineMm: [p(2000,9500),p(24000,9500)],
      elevationMm: 3000, widthMm: 3200, visibility: 'public', material: 'bridge-timber' })).toBeTruthy()
    const deck = sample()
    expect(deck[0]).toBeLessThanOrEqual(120)
    expect(deck[1]).toBe(255)
    expect(store.undo()).toBe(true)
    expect(sample()).toEqual(open)
    expect(store.redo()).toBe(true)
    expect(sample()).toEqual(deck)
  })

  it('rejects malformed strides and unsafe raster sizes before allocation', () => {
    const empty = { trianglesMm: [], positionsMm: [] }
    expect(bakeSkyVisibility(empty,high).visibility.byteLength).toBe(0)
    expect(() => bakeSkyVisibility({ ...empty, trianglesMm: [1] },high)).toThrow(RangeError)
    expect(() => bakeSkyVisibility({ ...empty, normals: [1] },high)).toThrow(RangeError)
    for (const resolution of [-1, 1.5, Infinity, 1e6]) {
      expect(() => bakeSkyVisibility(empty,{ ...high, resolution })).toThrow(RangeError)
    }
    for (const receiverBiasMm of [-1, Infinity, NaN]) {
      expect(() => bakeSkyVisibility(empty,{ ...high, receiverBiasMm })).toThrow(RangeError)
    }
  })

  it.each(['canyon-city','sky-island','cliff-fortress'])('bounds the full player bake on %s', name => {
    const url = new URL('../../../public/assets/home-scenes/projects/' + name + '.sceneweave2.zip', import.meta.url)
    const doc = parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
    const scene = prepareSpatialScene(filterSceneForAudience(doc,'player')), geology = compileGeology(scene)
    const trianglesMm = skyOccluderTriangles(scene.floors[0],geology,scene)
    const points: number[] = [], vertex = rockVertexIndex(1e-4)
    for (const v of scene.floors) for (const tile of geology.tiles(v.floor.id)) for (const face of tile.facets) {
      for (const q of [face.a,face.b,face.c]) if (vertex(q) === points.length / 3) points.push(q.x,q.y,q.elevationMm)
    }
    const proxies = scene.floors.flatMap(v => compileRockMassPlan(v,scene).instances.flatMap(instance => {
      const receiver = points.length / 3
      const { x, y, elevationMm } = instance.positionMm
      points.push(x,y,elevationMm)
      return instance.role === 'structural' ? [{ box: instance.proxyMm, receiver }] : []
    }))
    const input = { trianglesMm, positionsMm: new Float32Array(points), proxies }
    for (const quality of ['high','balanced'] as const) {
      const first = bakeSkyVisibility(input,{ quality })
      const { visibility, stats } = bakeSkyVisibility(input,{ quality }, () => performance.now())
      expect(stats.bakeMs).toBeGreaterThan(0)
      expect(stats.bakeMs).toBeLessThan(1000)
      expect(stats.triangleCount).toBeGreaterThan(50000)
      expect(stats.receiverCount).toBe(visibility.byteLength)
      expect(visibility.byteLength).toBeLessThanOrEqual(1024 * 1024)
      expect(stats.resolution ** 2 * Float32Array.BYTES_PER_ELEMENT).toBe(quality === 'high' ? 409600 : 147456)
      expect(visibility.some(value => value <= 120)).toBe(true)
      expect(visibility.some(value => value >= 245)).toBe(true)
      expect(visibility.every((value,i) => first.visibility[i] === value)).toBe(true)
    }
  }, 25000)
})
