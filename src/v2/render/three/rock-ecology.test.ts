import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterSceneForAudience, filterWorldForAudience, type WorldViewV2 } from '@sceneweave/core'
import { compileRockContacts, type EdgeRunoffV3, type RockContactFieldV3 } from '@sceneweave/terrain'
import { ResourceTracker } from './resource-tracker.js'
import { attachGroundContact, bindRockContactAtlas, realizeRockContactAtlas, rockContactAtlas } from './rock-contact-atlas.js'
import {
  getRockEcologyRunoffs, MAX_ROCK_ECOLOGY_RUNOFFS, registerRockEcologyRunoffs, rockEcologyUniforms,
} from './rock-ecology.js'
import { collectRockCustomTextures, rockPbrGpuBytes } from './rock-pbr.js'

function projection() {
  const view = filterWorldForAudience(createBlankWorld({ widthMm: 12000, heightMm: 10000 }), 'player')
  view.floor = { ...view.floor, terrainDomain: 'patches' }
  return view
}

function runoff(options: Partial<EdgeRunoffV3> = {}): EdgeRunoffV3 {
  return { id: 'spring', pocketId: 'rim', ecologyClass: 'lush', centerMm: { x: 5000, y: 5000 },
    crownElevationMm: 8000, radiusMm: 1200, reachMm: 2500, intensity: .8,
    activeSpray: false, mossRgb: [.1,.18,.06], ...options }
}

function twoRows(view: WorldViewV2): RockContactFieldV3 {
  const width = 97, height = 2
  const pixels = Uint8Array.from({ length: width * height * 16 }, (_, i) => (i * 37) % 256)
  for (let i = 0; i < width * height; i++) pixels[4*i + 3] = i < width ? 0 : 255
  const range = { minMm: -1000, spanMm: 12000 }
  return { sourceId: view.sourceId, floorId: view.floor.id, audience: view.audience,
    boundsMm: { x: -50000, y: -6000, width: width * 1000, height: 2000 },
    width, height, layerOrder: ['toe','pigment','moisture','shelter'], layerCount: 4,
    pixels, byteLength: pixels.byteLength, toeRangeMm: range, moistureRangeMm: range, shelterRangeMm: range,
    hasToe: true, hasPigment: true, hasMoisture: true, hasShelter: true, signature: 'cpu' }
}

describe('renderer-only rock runoff encoding', () => {
  it('round-trips all 97 codes on both toe states, preserving contact RGBA, proximity and CPU bytes', () => {
    const view = projection(), tracker = new ResourceTracker()
    const field = twoRows(view), before = field.pixels.slice()
    const runoffs = Array.from({ length: 96 }, (_, i) => {
      const q = i + 1
      return runoff({ id: String(q).padStart(2, '0'), centerMm: { x: q * 1000 - 49500, y: -5000 }, radiusMm: 450,
        ecologyClass: q <= 32 || q > 64 ? 'lush' : q <= 48 ? 'dry' : 'coastal', activeSpray: q > 64 })
    })
    try {
      registerRockEcologyRunoffs(tracker, view, runoffs.reverse())
      const atlas = realizeRockContactAtlas(field, tracker, view)
      const texture = atlas.swRockContact.value
      const pixels = texture.image.data!
      expect(pixels).not.toBe(field.pixels)
      expect(texture.magFilter).toBe(THREE.NearestFilter)
      expect(texture.minFilter).toBe(THREE.NearestFilter)
      expect(texture.image.depth).toBe(4)
      expect(rockPbrGpuBytes(tracker)).toBe(before.byteLength)
      const uniforms = rockEcologyUniforms(tracker, view)
      expect(MAX_ROCK_ECOLOGY_RUNOFFS).toBe(96)
      expect(uniforms.swRockEcoFlags.value.toArray()).toEqual([96,32,16,16])
      const expected = before.slice()
      for (let q = 0; q <= 96; q++) {
        if (q) {
          expect(uniforms.swRockEcoPos.value[q-1].toArray()).toEqual([q-49.5,-5,8,.45])
          expect(uniforms.swRockEcoMeta.value[q-1].toArray()).toEqual([2.5,.8,Math.floor((q-1)/32),1])
        }
        for (const valid of [false,true]) {
          const i = (q + Number(valid) * field.width) * 4
          expected[i+3] = valid ? 255-q : q
          const alpha = Math.fround(pixels[i+3]/255), byte = Math.round(alpha*255)
          expect(alpha >= .5).toBe(valid)
          expect(Math.min(byte,255-byte)).toBe(q)
          expect(pixels[i+2] * Number(alpha >= .5)).toBe(before[i+2] * before[i+3] / 255)
        }
      }
      expect(pixels).toEqual(expected)
      expect(field.pixels).toEqual(before)
      expect(field.signature).toBe('cpu')
    } finally { tracker.disposeAll() }
  })

  it('chooses the strongest local footprint, bounds each class and reproduces codes regardless of input order', () => {
    const view = projection(), tracker = new ResourceTracker(), field = twoRows(view)
    const r = (id: string, x: number, intensity: number) => runoff({ id, centerMm: { x, y: -5000 }, intensity, radiusMm: 3000 })
    const candidates = [r('left',500,.7), r('right',2500,1),
      ...Array.from({ length: 35 }, (_, i) => r('small-' + i,500,.1)),
      runoff({ activeSpray: true, centerMm: { x: -3000, y: -5000 } })]
    try {
      function upload(list: EdgeRunoffV3[]) {
        registerRockEcologyRunoffs(tracker, view, list)
        expect(getRockEcologyRunoffs(tracker, view)).toHaveLength(33)
        const uniforms = rockEcologyUniforms(tracker, view)
        expect(uniforms.swRockEcoMeta.value[32].toArray()).toEqual([0,0,0,0])
        expect(uniforms.swRockEcoMeta.value[64].toArray()).toEqual([2.5,.8,2,1])
        return realizeRockContactAtlas(field, tracker, view).swRockContact.value.image.data!
      }
      const pixels = upload(candidates)
      expect(pixels[4*47+3]).toBe(65)
      expect(pixels[4*50+3]).toBe(2)
      expect(pixels[4*51+3]).toBe(1)
      expect(pixels[4*52+3]).toBe(1)
      expect(upload(candidates.reverse())).toEqual(pixels)
    } finally { tracker.disposeAll() }
  })

  it('reserves cascade heads and shares each crowded range across hosts in deterministic rounds', () => {
    const view = projection(), tracker = new ResourceTracker()
    const heads = ['main','main','right'].map((hostId, i) => runoff({
      hostId, id: 'head-' + i, sourceKind: 'cascade', intensity: [.3,.2,.01][i],
    }))
    const pockets = ['main','left','right'].flatMap((hostId, h) =>
      Array.from({ length: 34 }, (_, i) => runoff({ hostId, id: hostId + String(i).padStart(2,'0'),
        sourceKind: 'pocket', intensity: [.95,.65,.35][h] })))
    const hardy = pockets.filter(r => r.hostId !== 'right').map(r => runoff({ ...r, id: 'cliff-' + r.id,
      ecologyClass: r.hostId === 'main' ? 'coastal' : 'dry' }))
    const spray = pockets.filter(r => r.hostId !== 'left').map(r => runoff({ ...r, id: 'fall-' + r.id,
      sourceKind: 'spray', activeSpray: true }))
    const all = [...pockets,...hardy,...spray,...heads]
    try {
      registerRockEcologyRunoffs(tracker,view,all)
      const selected = getRockEcologyRunoffs(tracker,view)
      expect(selected).toHaveLength(96)
      expect(selected.slice(0,3)).toEqual([heads[0],heads[2],heads[1]])
      const lush = selected.slice(0,32)
      expect(['main','left','right'].map(host => lush.filter(r => r.hostId === host).length)).toEqual([11,11,10])
      expect(lush.filter(r => r.hostId === 'right').at(-1)?.id).toBe('right08')
      expect(selected.slice(32,48).every(r => r.ecologyClass === 'dry')).toBe(true)
      expect(selected.slice(48,64).every(r => r.ecologyClass === 'coastal')).toBe(true)
      expect(selected.slice(64).every(r => r.activeSpray)).toBe(true)
      expect(selected.slice(64).filter(r => r.hostId === 'right')).toHaveLength(16)
      expect(rockEcologyUniforms(tracker,view).swRockEcoFlags.value.toArray()).toEqual([96,32,16,16])
      registerRockEcologyRunoffs(tracker,view,all.reverse())
      expect(getRockEcologyRunoffs(tracker,view)).toEqual(selected)
    } finally { tracker.disposeAll() }
  })

  it('keeps legacy intensity and id ordering for unlabelled overflow', () => {
    const view = projection(), tracker = new ResourceTracker()
    const candidates = Array.from({ length: 40 }, (_, i) => runoff({ id: 'rim-' + (10+i), intensity: i < 38 ? .4 : .9 }))
    try {
      registerRockEcologyRunoffs(tracker,view,candidates.toReversed())
      expect(getRockEcologyRunoffs(tracker,view)).toEqual([...candidates.slice(38),...candidates.slice(0,30)])
    } finally { tracker.disposeAll() }
  })

  it('encodes both flanks over a distant pocket but keeps the locally stronger pocket between them', () => {
    const view = projection(), tracker = new ResourceTracker(), field = twoRows(view)
    const pocket = runoff({ sourceKind: 'cascade', centerMm: { x: 500, y: -5000 }, radiusMm: 3600, intensity: 1 })
    const flanks = [3500,-2500].map(x => runoff({ id: 'fall-' + x, centerMm: { x, y: -5000 },
      radiusMm: 1600, intensity: x > 0 ? .6 : .55, activeSpray: true, sourceKind: 'spray' }))
    try {
      registerRockEcologyRunoffs(tracker,view,[...flanks,pocket])
      const texture = realizeRockContactAtlas(field,tracker,view).swRockContact.value
      expect(texture.image.depth).toBe(4)
      for (const row of [0,1]) {
        const alpha = (col: number) => texture.image.data![4 * (row * field.width + col) + 3]
        expect([47,48,50,52,53].map(alpha)).toEqual([66,1,1,1,65].map(q => row ? 255-q : q))
      }
    } finally { tracker.disposeAll() }
  })

  it('reuses a compiled field without a copy until runoff needs T, even when the field has no toes', () => {
    const view = projection(), plain = new ResourceTracker(), planted = new ResourceTracker()
    view.environment = { ...view.environment, globalWaterLevelMm: 0 }
    const field = compileRockContacts(view)!
    const before = field.pixels.slice()
    try {
      expect(field.hasToe).toBe(false)
      expect(field.hasMoisture).toBe(true)
      bindRockContactAtlas(view, plain, 'high', undefined, undefined, undefined, field)
      expect(rockContactAtlas(view, plain)!.swRockContact.value.image.data).toBe(field.pixels)
      registerRockEcologyRunoffs(planted, view, [runoff()])
      bindRockContactAtlas(view, planted, 'high', undefined, undefined, undefined, field)
      const atlas = rockContactAtlas(view, planted)!
      const pixels = atlas.swRockContact.value.image.data!
      expect(atlas.swRockContactFlags.value.toArray()).toEqual([1,0,1,0])
      expect(pixels).not.toBe(field.pixels)
      const toeSize = field.width * field.height * 4
      expect(pixels.slice(0,toeSize).some(v => v === 1)).toBe(true)
      expect(pixels.slice(toeSize)).toEqual(before.slice(toeSize))
      expect(field.pixels).toEqual(before)
      const ground = planted.trackMaterial(new THREE.MeshStandardMaterial())
      const key = ground.customProgramCacheKey()
      attachGroundContact(ground, view, planted)
      expect(ground.customProgramCacheKey()).toBe(key)
      expect(collectRockCustomTextures(planted)).toHaveLength(1)
    } finally { plain.disposeAll(); planted.disposeAll() }
  })

  it('keeps empty floors allocation-free and shares the 4 MiB cap between suspended rims and real contacts', () => {
    const doc = createBlankWorld({ widthMm: 128000, heightMm: 128000 })
    const scene = filterSceneForAudience(doc, 'player'), view = scene.floors[0]
    view.floor = { ...view.floor, terrainDomain: 'patches' }
    const sibling = { ...view, floor: { ...view.floor, id: 'lower', index: 1 },
      environment: { ...view.environment, globalWaterLevelMm: 0 } }
    const both = { ...scene, floors: [view, sibling] }
    const tracker = new ResourceTracker()
    try {
      registerRockEcologyRunoffs(tracker, view, [])
      bindRockContactAtlas(view, tracker, 'high', both)
      expect(rockContactAtlas(view, tracker)).toBeUndefined()
      expect(tracker.getStats().textures).toBe(0)
      registerRockEcologyRunoffs(tracker, view, [runoff({ activeSpray: true })])
      for (const floor of both.floors) bindRockContactAtlas(floor, tracker, 'high', both)
      const atlas = rockContactAtlas(view, tracker)!
      expect(atlas.swRockContactFlags.value.toArray()).toEqual([1,0,0,0])
      expect(atlas.swRockContact.value.image.data!.some(v => v === 65)).toBe(true)
      expect(rockContactAtlas(sibling, tracker)!.swRockContactFlags.value.toArray()).toEqual([0,0,1,0])
      expect(collectRockCustomTextures(tracker)).toHaveLength(2)
      expect(rockPbrGpuBytes(tracker)).toBeLessThanOrEqual(4 * 1024 * 1024)
      expect(getRockEcologyRunoffs(tracker, sibling)).toEqual([])
    } finally { tracker.disposeAll() }
  })

  it('isolates snapshots, uniforms and uploads across audiences, scene revisions, floors and trackers', () => {
    const player = projection(), gm: WorldViewV2 = { ...player, audience: 'gm' }
    const other = new ResourceTracker(), tracker = new ResourceTracker()
    const source = runoff()
    try {
      registerRockEcologyRunoffs(tracker, gm, [source])
      expect(getRockEcologyRunoffs(tracker, player)).toEqual([])
      registerRockEcologyRunoffs(tracker, player, [source])
      source.centerMm.x = 1
      for (const view of [gm,player]) bindRockContactAtlas(view, tracker, 'balanced')
      const a = rockEcologyUniforms(tracker, gm), b = rockEcologyUniforms(tracker, player)
      expect(b).toBe(rockEcologyUniforms(tracker, player))
      expect(a.swRockEcoMeta.value[0]).not.toBe(b.swRockEcoMeta.value[0])
      expect(a.swRockEcoTint.value).not.toBe(b.swRockEcoTint.value)
      a.swRockEcoPos.value[0].x = 42
      expect(b.swRockEcoPos.value[0].x).toBe(5)
      expect(getRockEcologyRunoffs(tracker, player)[0].centerMm.x).toBe(5000)
      expect(rockContactAtlas(gm, tracker)!.swRockContact.value.image.data)
        .not.toBe(rockContactAtlas(player, tracker)!.swRockContact.value.image.data)
      expect(getRockEcologyRunoffs(other, player)).toEqual([])
      expect(getRockEcologyRunoffs(tracker, { ...player })).toEqual([])
      gm.audience = 'player'
      expect(rockContactAtlas(gm, tracker)).toBeUndefined()
      expect(getRockEcologyRunoffs(tracker, gm)).toEqual([])
      gm.audience = 'gm'
      const field = twoRows(player)
      for (const wrong of [gm, { ...player, sourceId: 'other' }, { ...player, floor: { ...player.floor, id: 'other' } }]) {
        expect(() => bindRockContactAtlas(wrong, other, 'high', undefined, undefined, undefined, field)).toThrow()
      }
      expect(other.getStats().textures).toBe(0)
      tracker.disposeAll()
      expect(getRockEcologyRunoffs(tracker, player)).toEqual([])
      expect(rockContactAtlas(player, tracker)).toBeUndefined()
    } finally { tracker.disposeAll(); other.disposeAll() }
  })

  it('leaves coarse texels touching a privacy boundary unencoded even if the disk itself ends outside', () => {
    const view = projection(), tracker = new ResourceTracker()
    const field = twoRows(view)
    view.privacyMasks = [{ id: 'thin', floorId: view.floor.id, holesMm: [], outerMm: [
      { x: 900, y: -6000 }, { x: 950, y: -6000 }, { x: 950, y: -4000 }, { x: 900, y: -4000 },
    ] }]
    try {
      registerRockEcologyRunoffs(tracker, view, [runoff({ centerMm: { x: -500, y: -5000 }, radiusMm: 1300 })])
      const pixels = realizeRockContactAtlas(field, tracker, view).swRockContact.value.image.data!
      expect(pixels[4*49+3]).toBe(1)
      expect(pixels[4*50+3]).toBe(0)
      expect(pixels[4*(field.width+50)+3]).toBe(255)
    } finally { tracker.disposeAll() }
  })

  it('excludes both pocket and spray columns inside or tangent to player masks and volume caps', () => {
    const scene = filterSceneForAudience(createBlankWorld({ widthMm: 14000, heightMm: 10000 }), 'player')
    const view = scene.floors[0], tracker = new ResourceTracker()
    view.floor = { ...view.floor, terrainDomain: 'patches' }
    const region = (x: number) => ({ id: 'cover-' + x, floorId: view.floor.id, holesMm: [], outerMm: [
      { x, y: 4000 }, { x: x+2000, y: 4000 }, { x: x+2000, y: 6000 }, { x, y: 6000 },
    ] })
    view.privacyMasks = [region(0)]
    const volumes = [
      { ...region(4000), bottomElevationMm: 5000, topElevationMm: 5500 },
      { ...region(8000), bottomElevationMm: 8180, topElevationMm: 9000 },
    ]
    // The lower volume just touches the foot, the upper just touches the crown fade.
    const candidates = [false,true].flatMap(activeSpray => [1000,3000,5000,7000,9000,12000].map(x =>
      runoff({ id: String(activeSpray) + '-' + x, centerMm: { x, y: 5000 }, radiusMm: 1000,
        sourceKind: activeSpray ? 'spray' : 'cascade', activeSpray })))
    try {
      registerRockEcologyRunoffs(tracker,view,candidates,{ ...scene, privacyVolumes: volumes })
      expect(getRockEcologyRunoffs(tracker,view)).toEqual(candidates.filter(r => r.centerMm.x === 12000))
      const meta = rockEcologyUniforms(tracker,view).swRockEcoMeta.value
      expect(meta.flatMap((m,i) => m.w ? [i+1] : [])).toEqual([1,65])
    } finally { tracker.disposeAll() }
  })

  it('respects mask holes and boundaries, scene volumes, hidden floors and the static export boundary', () => {
    const scene = filterSceneForAudience(createBlankWorld(), 'player'), view = scene.floors[0]
    view.floor = { ...view.floor, terrainDomain: 'patches' }
    const square = (a: number, b: number) => [{x:a,y:a},{x:b,y:a},{x:b,y:b},{x:a,y:b}]
    const mask = { id: 'cover', floorId: view.floor.id, outerMm: square(0,10000), holesMm: [square(2000,8000)] }
    view.privacyMasks = [mask]
    const below = { ...mask, holesMm: [], bottomElevationMm: 100, topElevationMm: 5499 }
    view.privacyVolumes = [below]
    const tracker = new ResourceTracker(), exported = ResourceTracker.buildStatic(() => new ResourceTracker())
    try {
      const pockets = [runoff(), runoff({ id: 'rim', radiusMm: 3000 }),
        runoff({ id: 'hidden', centerMm: { x: 1000, y: 1000 }, activeSpray: true })]
      registerRockEcologyRunoffs(tracker, view, pockets)
      expect(getRockEcologyRunoffs(tracker, view)).toEqual([pockets[0]])
      bindRockContactAtlas(view, tracker, 'high', { ...scene, privacyVolumes: [{ ...below, topElevationMm: 5500 }] })
      expect(getRockEcologyRunoffs(tracker, view)).toEqual([])
      expect(rockContactAtlas(view, tracker)).toBeUndefined()
      const hidden = { ...view, floor: { ...view.floor, visibility: 'gm' as const } }
      registerRockEcologyRunoffs(tracker, hidden, pockets)
      expect(getRockEcologyRunoffs(tracker, hidden)).toEqual([])
      registerRockEcologyRunoffs(exported, view, pockets)
      bindRockContactAtlas(view, exported, 'high')
      expect(getRockEcologyRunoffs(exported, view)).toEqual([])
      expect(exported.getStats().textures).toBe(0)
    } finally { tracker.disposeAll(); exported.disposeAll() }
  })
})
