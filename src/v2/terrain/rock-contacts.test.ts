import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, filterWorldForAudience, parseWorldBlueprint, pointInPolygonMm, WorldStore,
  type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { compileGeology, geologyForView } from './geology.js'
import { encodeHeightfieldRle } from './heightfield.js'
import { contactFootprint, contactRaster, perimeterDistance, segmentDistance } from './rock-contact-raster.js'
import { compileRockContacts, type RockContactFieldV3 } from './rock-contacts.js'
import { compileRockMassPlan } from './rock-mass.js'
import type { RockMassPlanV3 } from './rock-mass-types.js'
import { prepareSpatialScene } from './spatial-query.js'

const p = (x: number, y: number) => ({ x, y })
const box = (x: number, y: number, w: number, h: number) => [p(x,y),p(x+w,y),p(x+w,y+h),p(x,y+h)]
const blank = () => createBlankWorld({ widthMm: 24000, heightMm: 18000 })
const view = () => filterWorldForAudience(blank(), 'player')

function ridge(overhangMm = 0) {
  const v = view()
  v.escarpments = [{ id: 'cliff', floorId: v.floor.id, highSide: 'left', visibility: 'public',
    guideMm: [p(0,9000), p(24000,9000)], stations: [0,24000].map(distanceMm => ({
      distanceMm, bottomElevationMm: 0, topElevationMm: 9000, overhangMm,
    })) }]
  return v
}
function pool(floorId: string, id = 'water', level = 0, x = 3000): TerrainAreaV2 {
  return { id, floorId, visibility: 'public', priority: 1, kind: 'water', material: 'water-stream',
    elevationMm: level-500, polygonMm: box(x,2000,4000,3000),
    fluid: { mode: 'still', bank: 'auto', liquid: 'water', surfaceElevationMm: level } }
}
function pixel(field: RockContactFieldV3, x: number, y: number) {
  const { pixels, width, height, boundsMm: bounds } = field
  const col = Math.floor((x-bounds.x)*width/bounds.width), row = Math.floor((y-bounds.y)*height/bounds.height)
  const rgba = (layer: number) => {
    const i = ((layer*height + row)*width + col)*4
    return [...pixels.slice(i,i+4)]
  }
  const t = rgba(0), pigment = rgba(1), wet = rgba(2), shelter = rgba(3)
  const [low, high, peak] = wet.map(b => field.moistureRangeMm.minMm + field.moistureRangeMm.spanMm*b/255)
  const [base, top] = shelter.map(b => field.shelterRangeMm.minMm + field.shelterRangeMm.spanMm*b/255)
  return { t, pigment, wet, shelter, low, high, peak, base, top,
    ground: field.toeRangeMm.minMm + field.toeRangeMm.spanMm*(256*t[0]+t[1])/65535,
    wetAt: (z: number) => z > low && z < high ? wet[3] : 0,
    shelterAt: (z: number) => z > base && z < top ? shelter[3] : 0 }
}

describe('elevation-conditioned geological contact', () => {
  it('keeps exact perimeter distances within the requested reach, including oblique and repeated edges', () => {
    const polygon = [p(-455,201), p(1000,400), p(1000,400), p(4050,12), p(1600,1400), p(2,1800)]
    for (const x of [-2000, 0, 1000, 2600, 4400]) for (const y of [-300, 400, 800, 1900]) {
      const q = p(x,y)
      const nearest = Math.min(...polygon.map((a, i) => segmentDistance(q, a, polygon[(i+1) % polygon.length])))
      expect(perimeterDistance(q, polygon)).toBe(nearest)
      expect(perimeterDistance(q, polygon, 400)).toBe(Math.min(nearest, 400))
    }
  })

  it('matches a full polygon scan around narrow bays, shared rows and boundary vertices in both windings', () => {
    const ring = [p(-800,50), p(-500,-300), p(100,-350), p(250,-350), p(250,-350), p(580,300),
      p(580,400), p(150,400), p(150,50), p(50,50), p(50,550), p(-500,400)]
    for (const polygon of [ring, ring.toReversed()]) {
      const probe = contactFootprint(polygon, 140)
      for (const y of [-750, -350, -300, -175, 50, 51, 300, 400, 550, 750, 50]) {
        for (const x of [-1000, -800, -500, -400, 0, 50, 100, 150, 250, 495, 580, 680, 1100]) {
          const q = p(x,y)
          const expected = pointInPolygonMm(q, polygon) ? 0 : perimeterDistance(q, polygon, 140)
          expect(probe(q)).toBe(expected)
        }
      }
    }
  })

  it('rejects only toe deposits that cannot beat the current complete interval', () => {
    const raster = contactRaster(view(), { maxDimension: 8 }, () => false)!
    const q = p(0,0)
    raster.deposit(0, q, 1200, 0, .5)
    expect(raster.toeProximity(0, 0, .5)).toBe(0)
    expect(raster.toeProximity(0, 100, .5)).toBe(0)
    expect(raster.toeProximity(0, 100, 1)).toBeGreaterThan(0)
    raster.deposit(0, q, 3400, 100, 1)
    raster.deposit(0, q, 7900, 2000, 1)
    expect(raster.finish()?.toeRangeMm.minMm).toBe(3400)
  })

  it.each([0,3000])('traces the cliff foot, including a %i mm overhang above a lower bench', overhang => {
    const v = ridge(overhang), atlas = compileRockContacts(v)!
    expect(atlas.layerOrder).toEqual(['toe','pigment','moisture','shelter'])
    const at = (y: number) => pixel(atlas,12000,y)
    const foot = at(9125)
    expect(foot.t[3]).toBe(255)
    expect(foot.ground).toBeCloseTo(0)
    expect(foot.pigment.every(c => c > 0)).toBe(true)
    expect(foot.t[2]).toBeGreaterThan(at(9750).t[2])
    expect(at(9750).t[2]).toBeGreaterThan(at(10300).t[2])
    expect(at(12250).t).toEqual([0,0,0,0])
  })

  it('finds the bench below a diagonal slope with individually sub-threshold grid edges', () => {
    const v = view(), cols = 25, rows = 19
    v.floor = { ...v.floor, heightfield: { originMm: p(0,0), cols, rows, cellSizeMm: 1000,
      rleMm: encodeHeightfieldRle(Array.from({ length: cols * rows }, (_, i) =>
        Math.max(0, Math.min(6000, 600 * (i % cols - Math.floor(i / cols)))))) } }
    const field = compileRockContacts(v)!
    // A wrapped geology has no fast host and uses full excavated intervals.
    const reference = compileRockContacts(v, undefined, { ...geologyForView(v) })!
    expect(field.signature).toBe(reference.signature)
    expect(field.pixels.every((byte, i) => byte === reference.pixels[i])).toBe(true)
    expect(pixel(field, 9875, 10125).t[2]).toBeGreaterThan(220)
    expect(pixel(field, 9125, 10125).t[2]).toBeGreaterThan(0)
    expect(pixel(field, 6125, 10125).t[3]).toBe(0)
    expect(pixel(field, 14125, 10125).t[3]).toBe(0)
  })

  it('distinguishes a diagonal half-buried talus footprint from a bounding rectangle or suspended rock', () => {
    const v = view(), floorId = v.floor.id
    const plan: RockMassPlanV3 = { audience: v.audience, floorId, protections: [], rejectedCount: 0, instances: [{
      id: 'stone', floorId, hostId: floorId, hostKind: 'talus', archetype: 'talus-boulder', role: 'structural',
      shade: .96, seed: 18, tileKey: '0:0', lithology: 'granite', scaleM: [5,1,1.2], rotationRad: [0,Math.PI/4,0],
      positionMm: { x: 9000, y: 9000, elevationMm: 175 },
      proxyMm: { minX: 6500, maxX: 11500, minY: 6500, maxY: 11500, minElevationMm: -425, maxElevationMm: 775 },
    }] }
    const field = compileRockContacts(v,undefined,undefined,plan)!
    expect(pixel(field,10375,7625).t[2]).toBeGreaterThan(240)
    expect(pixel(field,10375,10375).t[3]).toBe(0)
    const raised = { ...plan.instances[0], positionMm: { x: 9000, y: 9000, elevationMm: 3600 } }
    expect(compileRockContacts(v,undefined,undefined,{ ...plan, instances: [raised] })).toBeUndefined()
  })

  it('encodes only the cut floor at a stacked floor, ceiling and exterior', () => {
    const v = ridge(), id = v.floor.id
    v.excavations = [{ id: 'cave', floorId: id, terrainFloorId: id, visibility: 'public',
      bottomElevationMm: 1400, clearHeightMm: 3500, polygonMm: box(5000,3000,8500,5000), ceiling: { kind: 'flat' } }]
    const field = compileRockContacts(v)!
    const rim = pixel(field,5125,5000), inner = pixel(field,9000,5000)
    expect(rim.t[3]).toBe(255)
    expect(rim.ground).toBeCloseTo(1400,0)
    expect(inner.shelterAt(2900)).toBeGreaterThan(rim.shelterAt(2900))
    expect(inner.shelterAt(9000)).toBe(0)
    expect(inner.top).toBeCloseTo(5020,0)
    expect(inner.t[3]).toBe(0)
  })

  it('separates a raised deck and a visible neighbouring storey from open ground', () => {
    const v = view()
    const other = { ...v, floor: { ...v.floor, id: 'upper', index: 1, elevationMm: 10000 } }
    other.paths = [{ id: 'bridge', floorId: 'upper', visibility: 'public', kind: 'bridge',
      material: 'bridge-timber', centerlineMm: [p(2000,8000),p(20000,8000)], widthMm: 2200, elevationMm: 10000 }]
    other.walls = [{ id: 'pier', floorId: 'upper', startMm: p(5000,2000), endMm: p(5000,6000), thicknessMm: 230,
      heightMm: 2800, elevationMm: 7000, style: 'ruins-stone', roomIds: [], openings: [], blocksMovement: true, blocksSight: true }]
    const scene = { ...filterSceneForAudience(blank(),'player'), sourceId: v.sourceId, floors: [v,other] }
    const field = compileRockContacts(v,scene)!
    const deck = pixel(field,11000,8000)
    expect(deck.shelterAt(9600)).toBeGreaterThan(0)
    expect(deck.shelterAt(0)).toBe(0)
    expect(deck.t[3]).toBe(0)
    expect(pixel(field,5125,4000).shelterAt(8000)).toBeGreaterThan(0)
    expect(pixel(field,6125,4000).shelterAt(8000)).toBe(0)
    // A volume belonging to the other floor must eliminate the source
    // before its outward falloff reaches a visible pixel across the edge.
    other.privacyVolumes = [{ id: 'upper-screen', floorId: 'upper', outerMm: box(4950,1800,100,4400),
      holesMm: [], bottomElevationMm: 6800, topElevationMm: 10000 }]
    const masked = compileRockContacts(v,scene)!
    const projected = compileRockContacts(v,{ ...scene, floors: [v, { ...other, walls: [] }] })!
    expect(masked.pixels).toEqual(projected.pixels)
    expect(pixel(masked,5125,4000).shelterAt(8000)).toBe(0)
    other.privacyVolumes[0] = { ...other.privacyVolumes[0], bottomElevationMm: 11500, topElevationMm: 15000 }
    expect(compileRockContacts(v,scene)!.signature).toBe(field.signature)
  })

  it('places a displaced ballistic sheet at sqrt(drop), retires wetness behind it and wets its landing', () => {
    const v = view(), floorId = v.floor.id
    v.terrainAreas = [pool(floorId,'water',20000)]
    v.spills = [{ sourceAreaId: 'water', sourceFloorId: floorId, sourceElevationMm: 20000, landingElevationMm: 0,
      edgeMm: [p(3000,5000),p(7000,5000)], landingOffsetMm: p(0,10000), landingKind: 'ground', landingFloorId: floorId }]
    const field = compileRockContacts(v)!
    const lip = pixel(field,5125,5125), mid = pixel(field,5125,10125), splash = pixel(field,5125,15125)
    expect(lip.wetAt(19950)).toBeGreaterThan(0)
    expect(lip.wetAt(15000)).toBe(0)
    expect(mid.wetAt(15000)).toBeGreaterThan(100)
    expect(Math.abs(mid.peak-15000)).toBeLessThan(600)
    expect(mid.wetAt(10000)).toBe(0)
    expect(splash.wetAt(150)).toBeGreaterThan(0)
    expect(pixel(field,10000,10125).wet[3]).toBe(0)
    expect(compileRockContacts({ ...v, terrainAreas: [] })).toBeUndefined()
  })

  it('supports ordinary derived falls and excludes lava at their source', () => {
    const v = view(), floorId = v.floor.id
    v.terrainAreas = [pool(floorId,'hi',7000),pool(floorId,'lo',0,12000)]
    v.derivedRelations = { records: [], byEntityId: {}, junctions: [], foundations: [], fenceWallIds: [], falls: [{
      id: 'fall', floorId, highRegionId: 'a', lowRegionId: 'b', highSourceId: 'hi', lowSourceId: 'lo', liquid: 'water',
      pointsMm: [p(8000,8000),p(13000,8000)], topElevationMm: 7000, bottomElevationMm: 0,
      downstreamUnit: p(0,1), foamWidthMm: 1200, foamPolygons: [{ outerMm: box(8000,8000,5000,1200), holesMm: [] }],
    }] }
    expect(pixel(compileRockContacts(v)!,11200,8100).wetAt(3800)).toBeGreaterThan(0)
    const lava = { ...v, terrainAreas: v.terrainAreas.map(a => ({ ...a, fluid: { ...a.fluid!, liquid: 'lava' as const } })) }
    expect(compileRockContacts(lava)).toBeUndefined()
  })

  it('includes the ocean without polygons and excludes sealed submerged interiors', () => {
    const v = view()
    v.environment = { ...v.environment, globalWaterLevelMm: 0 }
    v.enclosures = [{ id:'dry', floorId:v.floor.id, visibility:'public', sealMedium:true, centerMm:p(8000,5000),
      baseElevationMm:-4400, rotationDeg:0, frame:'minimal', shape:{kind:'dome',heightMm:5000,radiusMm:3400} }]
    const field = compileRockContacts(v)!
    expect(pixel(field,12000,5000).wetAt(0)).toBeGreaterThan(160)
    expect(pixel(field,12000,5000).wetAt(2000)).toBe(0)
    expect(pixel(field,8000,5000).wet[3]).toBe(0)
    const dome = v.enclosures[0]
    const at = (baseElevationMm: number) => compileRockContacts({ ...v, enclosures: [{ ...dome, baseElevationMm }] })!
    const open = compileRockContacts({ ...v, enclosures: [] })!
    expect(at(-5851).signature).toBe(open.signature)
    expect(at(851).signature).toBe(open.signature)
    // A chamber away from the exact waterline can still intersect its wet band.
    expect(pixel(at(-5700),8000,5000).wet[3]).toBe(0)
    expect(pixel(at(849),8000,5000).wet[3]).toBe(0)
  })

  it('filters masked, hidden-layer, private and cross-floor sources before any proximity expansion', () => {
    const v = ridge(), floorId = v.floor.id
    const mask = { id:'screen', floorId, outerMm:box(2400,1400,5200,4200), holesMm:[] }
    v.privacyMasks = [mask]
    v.privacyVolumes = [{ ...mask, floorId:'upstairs', bottomElevationMm:-3000, topElevationMm:13000 }]
    v.layers = [{ id:'off', order:1, visible:false, locked:false, name:'invisible' }]
    const changed: WorldViewV2 = { ...v, terrainAreas:[...v.terrainAreas,pool(floorId),
      { ...pool(floorId,'private',9000,12000), visibility:'gm' },{ ...pool(floorId,'hidden',12000,14000), layerId:'off' }],
      spills:[{ sourceFloorId:floorId,sourceAreaId:'water',sourceElevationMm:8000,landingElevationMm:0,
        edgeMm:[p(3100,4000),p(6900,4000)],landingOffsetMm:p(7000,0),landingKind:'ground' }],
      excavations:[{ id:'cave',floorId,terrainFloorId:floorId,visibility:'public',polygonMm:box(3200,2200,2200,1700),
        bottomElevationMm:300,clearHeightMm:3000 }],
      walls:[{ id:'secret',floorId,startMm:p(3600,1800),endMm:p(3600,5300),thicknessMm:280,heightMm:2500,
        elevationMm:0,roomIds:[],blocksSight:true,blocksMovement:true,style:'ruins-stone',openings:[] }] }
    for (const privacyMasks of [[mask],[]]) {
      const before = compileRockContacts({ ...v,privacyMasks })!
      const after = compileRockContacts({ ...changed,privacyMasks })!
      expect(after.signature).toBe(before.signature)
      expect(after.pixels).toEqual(before.pixels)
      expect(after.pixels).not.toBe(before.pixels)
    }
    const gm = compileRockContacts({ ...changed,audience:'gm' })!
    expect(gm.hasMoisture).toBe(true)
    expect(gm.hasShelter).toBe(true)
    expect(gm.signature).not.toBe(compileRockContacts(changed)!.signature)
  })

  it('rejects mixed audience, document, geology and plan inputs', () => {
    const doc = blank(), scene = filterSceneForAudience(doc, 'player'), v = scene.floors[0]
    const gm = filterSceneForAudience(doc,'gm')
    expect(() => compileRockContacts(v,gm)).toThrow()
    expect(() => compileRockContacts(v,{ ...scene, sourceId:'unrelated' })).toThrow()
    expect(() => compileRockContacts(v,{ ...scene, floors:gm.floors })).toThrow()
    expect(() => compileRockContacts(v,scene,compileGeology(gm))).toThrow()
    expect(() => compileRockContacts(v,scene,geologyForView(v),compileRockMassPlan(gm.floors[0],gm))).toThrow()
    const incompatible = { ...compileRockMassPlan(v, scene), sourceId: 'unrelated' }
    expect(() => compileRockContacts(v,scene,geologyForView(v),incompatible)).toThrow()
  })

  it('replaces immutable bytes on a water edit and exactly replays them through undo and redo', () => {
    const doc = blank()
    doc.terrainAreas.push(pool(doc.floors[0].id))
    const store = new WorldStore(doc)
    const solve = () => compileRockContacts(filterWorldForAudience(store.getSnapshot(),'player'))!
    const before = solve(), copy = before.pixels.slice()
    expect(store.setEnvironment({ globalWaterLevelMm: -3000 })).toBe(true)
    const edited = solve()
    expect(edited.signature).not.toBe(before.signature)
    expect(before.pixels).toEqual(copy)
    expect(store.undo()).toBe(true)
    expect(solve().pixels).toEqual(copy)
    expect(store.redo()).toBe(true)
    expect(solve().pixels).toEqual(edited.pixels)
  })

  it('caps dimensions, aggregate RGBA8 bytes and caller-supplied budgets', () => {
    const v = view()
    v.environment = { ...v.environment, globalWaterLevelMm: 0 }
    v.boundsMm = { x:-550000, y:-300000, width:1400000, height:1400000 }
    for (const maxBytes of [16, 65536, 4194304, 1e8]) {
      const field = compileRockContacts(v,undefined,undefined,undefined,{ maxDimension:4096, maxBytes })!
      expect(field.width).toBeLessThanOrEqual(512)
      expect(field.height).toBeLessThanOrEqual(512)
      expect(field.byteLength).toBe(field.pixels.byteLength)
      expect(field.byteLength).toBe(field.width*field.height*16)
      expect(field.byteLength).toBeLessThanOrEqual(Math.min(maxBytes,4194304))
    }
  })

  it.each(['canyon-city','sky-island','cliff-fortress'])('fits both quality tiers on the published %s projection', key => {
    const url = new URL('../../../public/assets/home-scenes/projects/'+key+'.sceneweave2.zip',import.meta.url)
    const doc = parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
    const scene = prepareSpatialScene(filterSceneForAudience(doc,'player'))
    const v = scene.floors.find(f => f.escarpments?.length || f.floor.terrainDomain === 'patches')!
    const geology = compileGeology(scene), plan = compileRockMassPlan(v,scene)
    for (const quality of ['high','balanced'] as const) {
      const atlas = compileRockContacts(v,scene,geology,plan,{ quality })!
      const step = quality === 'high' ? 250 : 400
      expect([atlas.width,atlas.height]).toEqual([Math.ceil(v.boundsMm.width/step),Math.ceil(v.boundsMm.height/step)])
      expect(atlas.byteLength).toBeLessThanOrEqual(4194304)
      expect(atlas.hasShelter).toBe(true)
      expect(atlas.hasMoisture).toBe(true)
      if (key !== 'sky-island') expect(atlas.hasToe).toBe(true)
      else expect(atlas.moistureRangeMm.spanMm).toBeGreaterThan(22000)
      if (quality === 'high') {
        const repeated = compileRockContacts(v,scene,undefined,plan,{ quality })!
        expect(repeated.signature).toBe(atlas.signature)
        expect(repeated.pixels.every((value, i) => value === atlas.pixels[i])).toBe(true)
      }
    }
  }, 25000)
})
