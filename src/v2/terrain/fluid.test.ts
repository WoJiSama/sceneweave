import { describe, expect, it } from 'vitest'
import {
  buildFluidFootprintMm, createBlankWorld, filterWorldForAudience, parseWorldBlueprint, strokeFluidFootprintMm, WorldStore, type Audience, type FluidSettingsV2,
  type PathV2, type PropV2, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import {
  createFluidField, createFluidProfile, createTerrainProvider, fluidBankOverrideSegments, getFluidSurfaceElevationMm, measureFluidBridgeDeckMm, paintFluidBankOverride,
  type FluidProfile,
} from './index.js'

const p = (x: number, y: number) => ({ x, y })
const rectangle = (left: number, top: number, right: number, bottom: number) => [p(left, top), p(right, top), p(right, bottom), p(left, bottom)]

function area(id: string, polygonMm = rectangle(1000, 3400, 9500, 5600), fluid: FluidSettingsV2 | undefined = {
  liquid: 'water', mode: 'river', bank: 'auto', centerlineMm: [p(1000, 4500), p(9500, 4500)],
}): TerrainAreaV2 {
  return { id, polygonMm, fluid, kind: 'water', elevationMm: -380, material: 'water-stream', visibility: 'public', floorId: 'ground', priority: 2 }
}

function world(...areas: TerrainAreaV2[]) {
  const doc = createBlankWorld({ theme: 'outdoor', widthMm: 12_000, heightMm: 10_000 })
  doc.terrainAreas.push(...areas)
  return doc
}

function region(doc: WorldDocumentV2, id: string, audience: Audience = 'gm'): FluidProfile {
  const view = filterWorldForAudience(doc, audience)
  const result = createFluidProfile(view, doc.terrainAreas.find(item => item.id === id)!)
  if (!result) throw new Error(`Fluid ${id} is missing from ${audience} view`)
  return result
}

function ground(id: string, polygonMm: TerrainAreaV2['polygonMm'], fluidContact: TerrainAreaV2['fluidContact']): TerrainAreaV2 {
  return { id, polygonMm, kind: 'ground', material: 'ground-rock', fluidContact, elevationMm: 0, floorId: 'ground', priority: 1, visibility: 'public' }
}

function boulder(id: string, x: number, y: number, patch: Partial<PropV2> = {}): PropV2 {
  return { id, floorId: 'ground', positionMm: p(x, y), category: 'boulder', name: id, elevationMm: -450,
    sizeMm: { width: 450, depth: 400, height: 950 }, volumeKind: 'rock', layer: 'object', rotationDeg: 17, visibility: 'public', ...patch }
}

function byBoundary(profile: FluidProfile) {
  return profile.boundaries.map(({ kind, bank, startMm, endMm, bankWidthMm, wetWidthMm }) => ({ kind, bank, startMm, endMm, bankWidthMm, wetWidthMm }))
}

describe('shared fluid geometry', () => {
  it.each(['sculpt', 'grade', 'excavate', 'clear'])('preserves implicit water levels across %s, save and undo without editing locked water', action => {
    const pool = { ...area('pool'), layerId: 'locked', elevationMm: -320, fluid: undefined }
    const pond = { ...area('other', rectangle(2000, 7000, 4000, 9000)), fluid: undefined }
    const fixed = { ...area('explicit', rectangle(6000, 7000, 9000, 9000)), fluid: {
      liquid: 'water' as const, mode: 'still' as const, bank: 'auto' as const, surfaceElevationMm: -80,
    } }
    const doc = world(pool, pond, fixed)
    doc.layers = [{ id: 'locked', name: 'Locked', locked: true, visible: true, order: 0 }]
    const smallHill = { originMm: p(0, 0), cellSizeMm: 1000, cols: 13, rows: 11, rleMm: [1, 450, 142, 0] }
    if (action === 'clear') doc.floors[0].heightfield = smallHill
    const store = new WorldStore(doc)
    const before = store.getSnapshot()
    const expected = action === 'clear' ? -320 : -160
    expect(region(before, pool.id).surfaceElevationMm).toBe(expected)
    if (action === 'grade') {
      expect(store.addGradedRoad({ floorId: 'ground', visibility: 'public', kind: 'road', widthMm: 1000, elevationMm: 0,
        centerlineMm: [p(0, 0), p(2000, 0)], material: 'path-gravel' }, smallHill)).toBeTruthy()
    } else if (action === 'excavate') {
      expect(store.excavateWaterBed(pond.id, -220, 1000, smallHill)).toBe(true)
    } else expect(store.setFloorHeightfield('ground', action === 'clear' ? undefined : smallHill)).toBe(true)
    const after = store.getSnapshot()
    const saved = parseWorldBlueprint(JSON.stringify(after))
    expect(saved.terrainAreas[1]).toEqual(before.terrainAreas[1])
    expect(region(saved, pool.id, 'player').surfaceElevationMm).toBe(expected)
    expect(getFluidSurfaceElevationMm(filterWorldForAudience(saved, 'gm'), pool)).toBe(expected)
    expect(region(saved, fixed.id).surfaceElevationMm).toBe(-80)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
  })

  it('uses one safe visual level, with explicit and sculpted levels independent of the collision bed', () => {
    const plain = { ...area('pool'), elevationMm: 0, fluid: undefined }
    const doc = world(plain)
    const view = filterWorldForAudience(doc, 'gm')
    expect(region(doc, plain.id).settings).toMatchObject({ liquid: 'water', mode: 'still', speedMmPerSec: 0 })
    expect(getFluidSurfaceElevationMm(view, plain)).toBe(-20)
    const terrain = createTerrainProvider(view)
    const custom = { ...plain, fluid: { liquid: 'lava', mode: 'still', bank: 'rock', surfaceElevationMm: 300, depthMm: 4000 } as const }
    doc.terrainAreas[1] = custom
    const customView = filterWorldForAudience(doc, 'gm')
    const lava = createTerrainProvider(customView)
    expect(getFluidSurfaceElevationMm(customView, custom)).toBe(300)
    expect(lava.getHeightAt(4, 4.5)).toBe(terrain.getHeightAt(4, 4.5))
    expect(lava.isInsidePlayable(4, 4.5)).toBe(terrain.isInsidePlayable(4, 4.5))
    doc.floors[0].heightfield = { originMm: p(0, 0), cellSizeMm: 1000, rows: 2, cols: 2, rleMm: [4, -100] }
    expect(getFluidSurfaceElevationMm(filterWorldForAudience(doc, 'gm'), { ...plain, elevationMm: -320 })).toBe(-320)
  })

  it('keeps different shore types, wet bands and natural versus hard depths without any decoration', () => {
    const river = area('river')
    const doc = world(river, ground('sand', rectangle(1000, 2800, 3600, 3400), 'sand'), ground('rock', rectangle(3600, 2800, 5900, 3400), 'rock'))
    const profile = region(doc, river.id)
    const sand = profile.sample(2300, 3400), rock = profile.sample(4400, 3400), soil = profile.sample(2300, 5600)
    expect(sand).toMatchObject({ bank: 'sand', bankHard: false, depthMm: 0 })
    expect(soil).toMatchObject({ bank: 'soil', bankHard: false, depthMm: 0 })
    expect(rock).toMatchObject({ bank: 'rock', bankHard: true })
    expect(rock.depth01).toBeGreaterThan(0.5)
    expect(sand.bankWidthMm).toBeGreaterThan(soil.bankWidthMm)
    expect(sand.wetWidthMm).toBeGreaterThan(rock.wetWidthMm)
    expect(profile.sample(2300, 3420).depthMm).toBeLessThan(profile.sample(2300, 3800).depthMm)
    expect(profile.sample(2300, 3300)).toMatchObject({ inside: false, visible: false, bankPointMm: p(2300, 3400) })
  })

  it('leaves a real flowing outlet open regardless of crop, while a closed basin keeps its end wall', () => {
    const doc = world(area('river', rectangle(0, 3400, 12_000, 5600), {
      liquid: 'water', mode: 'river', bank: 'soil', centerlineMm: [p(0, 4500), p(12_000, 4500)],
    }))
    const view = filterWorldForAudience(doc, 'gm')
    const river = view.terrainAreas.find(terrain => terrain.id === 'river')!
    const flowing = createFluidProfile(view, river)!
    expect(flowing.boundaries.filter(segment => segment.kind === 'open').reduce((total, segment) => total + segment.lengthMm, 0)).toBeCloseTo(4400)
    expect(flowing.sample(40, 4510).distanceToBankMm).toBeGreaterThan(1000)
    const crop = { ...view, boundsMm: { x: 1500, y: 1500, width: 8000, height: 6500 } }
    expect(byBoundary(createFluidProfile(crop, river)!)).toEqual(byBoundary(flowing))
    doc.terrainAreas[1] = { ...river, fluid: { liquid: 'water', mode: 'still', bank: 'metal' } }
    const still = region(doc, river.id)
    expect(still.boundaries.every(segment => segment.kind === 'shore' && segment.bank === 'metal')).toBe(true)
    expect(still.sample(40, 4510).distanceToBankMm).toBe(40)
  })

  it('eliminates equal-water seams and retains independently ordered fluid interfaces', () => {
    const settings = { liquid: 'water', mode: 'still', bank: 'soil' } as const
    const left = area('left', rectangle(1000, 3000, 5000, 6000), settings)
    const right = area('right', rectangle(5000, 3000, 9000, 6000), settings)
    const doc = world(left, right)
    const two = region(doc, left.id)
    expect(two.boundaries.some(segment => segment.kind === 'seam')).toBe(true)
    expect(two.sample(4999, 4200).distanceToBankMm).toBeCloseTo(1200)
    doc.terrainAreas[2] = { ...right, priority: 5, fluid: { ...settings, liquid: 'coolant' } }
    const separated = region(doc, left.id)
    expect(separated.boundaries.some(segment => segment.kind === 'interface')).toBe(true)
    expect(separated.sample(4999, 4200)).toMatchObject({ distanceToBankMm: 1, bankHard: true })
    doc.terrainAreas[2] = { ...doc.terrainAreas[2], polygonMm: rectangle(4300, 3000, 9000, 6000), elevationMm: -420 }
    const field = createFluidField(filterWorldForAudience(doc, 'gm'))
    expect(field.areas.map(entry => entry.id)).toEqual(['right', 'left'])
    expect(field.profile(left)?.sample(4500, 4200)).toMatchObject({ inside: true, visible: false })
    expect(field.profile(right)?.sample(4500, 4200)).toMatchObject({ inside: true, visible: true })
  })

  it('locks a narrow bank stroke to its first side, resets only its interval and reprojects after width changes', () => {
    const centerlineMm = [p(1000, 4200), p(9500, 4200)]
    const initial = strokeFluidFootprintMm(centerlineMm, 400)
    if ('reason' in initial) throw new Error(initial.reason)
    const fluid: FluidSettingsV2 = { liquid: 'water', mode: 'river', bank: 'soil', footprint: 'stroke', centerlineMm, widthMm: 400 }
    const creek = area('creek', initial.polygonMm, fluid)
    const doc = world(creek)
    const profile = region(doc, creek.id)
    const draw = [p(2000, 4000), p(2600, 4140), p(3130, 4370), p(3600, 4410)]
    const paint = paintFluidBankOverride(profile, draw, { bank: 'masonry', decorative: false }, 300)!
    expect(paint.start.guideSide).toBe(-1)
    expect(paint.end.guideSide).toBe(-1)
    const segments = fluidBankOverrideSegments(profile, paint)
    expect(segments.length).toBeGreaterThan(0)
    expect(segments.every(segment => segment.startMm.y === 4000 && segment.endMm.y === 4000)).toBe(true)
    creek.fluid = { ...fluid, bankOverrides: [paint], reversed: true }
    const painted = region(doc, creek.id)
    expect(painted.sample(2800, 4000).bank).toBe('masonry')
    expect(painted.sample(2800, 4400).bank).toBe('soil')
    const erase = paintFluidBankOverride(painted, [p(2800, 4000)], {}, 150)!
    creek.fluid.bankOverrides = [paint, erase]
    const partlyReset = region(doc, creek.id)
    expect(partlyReset.sample(2800, 4000).bank).toBe('soil')
    expect(partlyReset.sample(3200, 4000).bank).toBe('masonry')
    creek.fluid = { ...fluid, widthMm: 1800, bankOverrides: [paint] }
    const widened = buildFluidFootprintMm(creek.fluid)
    if ('reason' in widened) throw new Error(widened.reason)
    creek.polygonMm = widened.polygonMm
    const reprojected = region(doc, creek.id)
    expect(reprojected.unmatchedBankOverrides).toEqual([])
    expect(reprojected.sample(2800, 3300).bank).toBe('masonry')
    expect(reprojected.sample(2800, 5100).bank).toBe('soil')
    creek.polygonMm = rectangle(500, 7900, 9600, 9700)
    creek.fluid.centerlineMm = [p(1000, 8800), p(9500, 8800)]
    expect(region(doc, creek.id).unmatchedBankOverrides).toEqual([0])
  })

  it('follows both arms of a return bend and changes only motion when reversed', () => {
    const centerlineMm = [p(2000, 2100), p(8000, 2100), p(8750, 3000), p(8050, 4000), p(2050, 4000)]
    const stroke = strokeFluidFootprintMm(centerlineMm, 1200)
    if ('reason' in stroke) throw new Error(stroke.reason)
    const arc = area('bend', stroke.polygonMm, { liquid: 'water', mode: 'river', bank: 'soil', centerlineMm: stroke.centerlineMm, widthMm: 1200 })
    const doc = world(arc)
    const flowing = region(doc, arc.id)
    const upper = flowing.sample(4000, 2140), lower = flowing.sample(4000, 4040)
    expect(upper.flow.x).toBeGreaterThan(0.9)
    expect(lower.flow.x).toBeLessThan(-0.9)
    expect(upper.alongMm).toBe(2000)
    expect(lower.alongMm).toBeGreaterThan(10_000)
    arc.fluid!.reversed = true
    const reversed = region(doc, arc.id), reverseUpper = reversed.sample(4000, 2140)
    expect(reverseUpper.flow.x).toBe(-upper.flow.x)
    expect(reverseUpper.acrossMm).toBe(-upper.acrossMm)
    expect(reverseUpper.alongMm).toBeGreaterThan(10_000)
    expect(reverseUpper.depthMm).toBe(upper.depthMm)
    expect(byBoundary(reversed)).toEqual(byBoundary(flowing))
  })

  it('keeps flow coordinates continuous beside an angled bend and slows across the submerged bank', () => {
    const rotate = ({ x, y }: ReturnType<typeof p>) => p(14_000 + x - y, 1000 + x + y)
    const line = [p(2400, 0), p(3100, 3000), p(1600, 6000), p(1850, 9000), p(3600, 12_000)].map(rotate)
    const stroke = strokeFluidFootprintMm(line, 4900)
    if ('reason' in stroke) throw new Error(stroke.reason)
    const river = area('rotated', stroke.polygonMm, { liquid: 'water', mode: 'river', bank: 'soil', centerlineMm: line, widthMm: 4900,
      erosion: 0, speedMmPerSec: 780 })
    const profile = region(world(river), river.id)
    const at = (y: number, x = 3000) => { const point = rotate(p(x, y)); return profile.sample(point.x, point.y) }
    for (let y = 4973; y <= 7027; y += 37) {
      const here = at(y), next = at(y + 1)
      if (!here.inside || !next.inside) continue
      expect(Math.abs(here.alongMm - next.alongMm)).toBeLessThan(5)
      expect(Math.abs(here.acrossMm - next.acrossMm)).toBeLessThan(5)
      const lateral = at(y, 3001)
      if (!lateral.inside) continue
      const determinant = (lateral.alongMm - here.alongMm) * (next.acrossMm - here.acrossMm)
        - (lateral.acrossMm - here.acrossMm) * (next.alongMm - here.alongMm)
      expect(determinant).toBeGreaterThan(0.25)
    }
    const shore = profile.boundaries.find(segment => segment.kind === 'shore' && segment.lengthMm > 200 && segment.bedReachMm > 1200)!
    const midpoint = p((shore.startMm.x + shore.endMm.x) / 2, (shore.startMm.y + shore.endMm.y) / 2)
    const atDepth = (distance: number) => profile.sample(midpoint.x - shore.outward.x * distance, midpoint.y - shore.outward.y * distance)
    const shallow = atDepth(shore.bankWidthMm * 0.8), current = atDepth(shore.bedReachMm * 0.90)
    expect(shallow.depth01).toBeLessThan(0.5)
    expect(shallow.speedMmPerSec).toBeLessThan(current.speedMmPerSec * 0.5)
    expect(shallow.speedMmPerSec).toBeGreaterThan(0)
    expect(current.depth01).toBeGreaterThan(0.8)
  })

  it('narrows a soft bank inside its outline and limits control data on large polygons', () => {
    const sand = area('thin', rectangle(500, 3000, 9500, 3270), { liquid: 'water', mode: 'still', bank: 'sand' })
    const pristine = region(world(sand), sand.id)
    expect(pristine.sample(5000, 3010).bankWidthMm).toBeLessThan(135)
    expect(pristine.sample(5000, 3135).depth01).toBe(1)
    const large = area('large', rectangle(-2_000_000, -3_000_000, 2_000_000, 3_000_000), { liquid: 'water', mode: 'still', bank: 'masonry' })
    const bounded = region(world(large), large.id)
    expect(bounded.boundaries.length).toBeLessThan(2100)
    expect(bounded.sample(0, 0).distanceToBankMm).toBe(2_000_000)
  })
})

describe('fluid contacts and audience', () => {
  it('rounds rotated rock obstacle fields while preserving their authored solid footprint', () => {
    const river = area('river')
    const doc = world(river)
    const center = p(4600, 4500), angle = 37 * Math.PI / 180
    const rock = boulder('oval', center.x, center.y, { category: 'generic', volumeKind: 'rock', rotationDeg: 37, scale: 1.5,
      sizeMm: { width: 1200, depth: 480, height: 650 } })
    const rotated = (x: number, y: number) => p(center.x + Math.cos(angle) * x - Math.sin(angle) * y,
      center.y + Math.sin(angle) * x + Math.cos(angle) * y)
    const longSide = rotated(850, 0), corner = rotated(850, 345)
    expect(region(doc, river.id).canDecorate(corner.x, corner.y)).toBe(true)
    doc.props.push(rock)
    const round = region(doc, river.id)
    expect(round.sample(longSide.x, longSide.y).obstacle01).toBe(1)
    const cornerResponse = round.sample(corner.x, corner.y).obstacle01
    expect(cornerResponse).toBeGreaterThan(0)
    expect(cornerResponse).toBeLessThan(0.75)
    expect(round.canDecorate(corner.x, corner.y)).toBe(false)
    doc.props[0] = { ...rock, category: 'boulder', volumeKind: undefined }
    expect(region(doc, river.id).sample(corner.x, corner.y).obstacle01).toBeCloseTo(cornerResponse)
    doc.props[0] = { ...rock, volumeKind: 'box', fluidContact: 'rock' }
    expect(region(doc, river.id).sample(corner.x, corner.y).obstacle01).toBe(1)
  })

  it('sizes the downstream wake to the projected width and scale of an elongated rock', () => {
    const river = area('river')
    const doc = world(river)
    const rock = boulder('long-rock', 3600, 4500, { rotationDeg: 0,
      sizeMm: { width: 1800, depth: 360, height: 900 } })
    doc.props.push(rock)
    expect(region(doc, river.id).sample(5300, 5000).wake01).toBe(0)
    doc.props[0] = { ...rock, rotationDeg: 90 }
    const broad = region(doc, river.id)
    expect(broad.sample(5300, 5000).wake01).toBeGreaterThan(0.12)
    expect(broad.sample(1900, 5000).wake01).toBe(0)
    doc.props[0] = { ...doc.props[0], scale: 0.5 }
    expect(region(doc, river.id).sample(5300, 5000).wake01).toBeLessThan(broad.sample(5300, 5000).wake01 / 3)
  })

  it('attenuates rock and pier wakes while leaving fully submerged obstacles and a raised deck continuous', () => {
    const river = area('river')
    const doc = world(river)
    const bridge: PathV2 = { id: 'bridge', floorId: 'ground', kind: 'bridge', centerlineMm: [p(6500, 2300), p(6500, 6700)],
      widthMm: 1100, elevationMm: 1000, material: 'bridge-timber', visibility: 'public' }
    doc.paths.push(bridge)
    doc.props.push(boulder('pier-rock', 3600, 4500), boulder('flooded', 8300, 4500, { elevationMm: -1250 }))
    const profile = region(doc, river.id)
    const inside = profile.sample(3600, 4500), after = profile.sample(4350, 4500), before = profile.sample(2850, 4500)
    expect(inside.obstacle01).toBe(1)
    expect(inside.speedMmPerSec).toBeLessThan(before.speedMmPerSec / 4)
    expect(after.wake01).toBeGreaterThan(0.3)
    expect(before.wake01).toBe(0)
    expect(profile.sample(6500, 4500)).toMatchObject({ visible: true, obstacle01: 0 })
    expect(profile.sample(6071, 3576).obstacle01).toBe(1)
    expect(profile.sample(8300, 4500)).toMatchObject({ obstacle01: 0, wake01: 0 })
    expect(profile.canDecorate(3600, 4500, 100)).toBe(false)
  })

  it('finds rounded bridge piers on both banks of a corner and retains the actual arch of a low bridge', () => {
    const water = area('pool', rectangle(1000, 1800, 11000, 9700), { liquid: 'water', mode: 'still', bank: 'soil' })
    const doc = world(water)
    const bridge: PathV2 = { id: 'bent-deck', floorId: 'ground', kind: 'bridge', widthMm: 2100, elevationMm: -900,
      material: 'bridge-timber', centerlineMm: [p(3000, 1500), p(3000, 3980), p(5700, 3980), p(5700, 6570)], visibility: 'public' }
    doc.paths.push(bridge)
    const profile = region(doc, water.id)
    const deck = measureFluidBridgeDeckMm(bridge, () => 0)!
    // Measured bridge-pier mesh centers on the two rounded corners of this fixture.
    const rendered = [p(3819.801, 3328.725), p(6478.680, 4302.307), p(2269.743, 3858.221), p(4876.722, 4644.030)]
    expect(deck.lengthMm).toBeCloseTo(7234.206, 3)
    for (const [index, center] of rendered.entries()) {
      expect(deck.piers[index]).toMatchObject({ centerMm: { x: expect.closeTo(center.x, 3), y: expect.closeTo(center.y, 3) },
        topMm: expect.closeTo(237.562, 3), widthMm: 270 })
      expect(profile.sample(center.x, center.y).obstacle01).toBe(1)
    }
    expect(profile.sample(3819, 3753.3).obstacle01).toBe(0)
    bridge.centerlineMm = [p(5500, 1300), p(5500, 10_100)]
    const low = region(doc, water.id)
    expect(measureFluidBridgeDeckMm(bridge, () => 0)?.piers[0].topMm).toBeCloseTo(326.642, 3)
    expect(low.sample(6319, 3852).obstacle01).toBe(1)
    expect(low.sample(5500, 5700)).toMatchObject({ visible: true, obstacle01: 0 })
    bridge.visibility = 'gm'
    expect(region(doc, water.id, 'player').sample(6319, 3852).obstacle01).toBe(0)
  })

  it('adds a wooden shore contact only where the water plane reaches the bridge planks', () => {
    const water = area('pool', rectangle(1000, 4500, 9500, 6000), { liquid: 'water', mode: 'still', bank: 'auto', surfaceElevationMm: 300 })
    const doc = world(water)
    doc.paths.push({ id: 'low-bridge', floorId: 'ground', kind: 'bridge', centerlineMm: [p(6500, 2300), p(6500, 6700)],
      widthMm: 1100, elevationMm: -900, material: 'bridge-timber', visibility: 'public' })
    const view = filterWorldForAudience(doc, 'gm')
    const crossing = createFluidProfile(view, water, { bridgeGroundHeightMm: () => 0 })!
    expect(crossing.sample(6500, 4500)).toMatchObject({ bank: 'wood', bankHard: true, obstacle01: 0 })
    expect(crossing.canDecorate(6500, 4505, 12)).toBe(false)
    const raised = createFluidProfile(view, water, { bridgeGroundHeightMm: () => 650 })!
    expect(raised.sample(6500, 4500)).toMatchObject({ bank: 'soil', bankHard: false, obstacle01: 0 })
    expect(raised.canDecorate(6500, 4505, 12)).toBe(true)
  })

  it('uses the same bank and motion for players after adding GM or fully masked contacts', () => {
    const river = area('river')
    const doc = world(river)
    doc.privacyMasks.push({ id: 'screen', floorId: 'ground', polygonMm: rectangle(2800, 1800, 5400, 3400), preservePublicRooms: false })
    const initial = region(doc, river.id, 'player')
    doc.props.push(boulder('secret-rock', 3400, 4520, { visibility: 'gm' }), boulder('masked-rock', 4100, 3370))
    const secret = area('private', rectangle(1000, 2600, 2700, 3400), { liquid: 'water', mode: 'still', bank: 'auto' })
    doc.terrainAreas.push({ ...secret, visibility: 'gm' }, ground('masked-bank', rectangle(2950, 2600, 5200, 3400), 'metal'))
    const final = region(doc, river.id, 'player')
    expect(byBoundary(final)).toEqual(byBoundary(initial))
    expect(final.sample(4000, 4520)).toEqual(initial.sample(4000, 4520))
    expect(final.sample(4100, 3500)).toEqual(initial.sample(4100, 3500))
    expect(region(doc, river.id, 'gm').sample(3450, 4520).obstacle01).toBe(1)
  })

  it('uses liquid defaults for the same artificial trough and suppresses its vegetation', () => {
    const base = area('channel', rectangle(1000, 3400, 9500, 5600), { liquid: 'coolant', mode: 'canal', bank: 'auto', centerlineMm: [p(1000, 4500), p(9500, 4500)] })
    const doc = world(base)
    const coolant = region(doc, base.id)
    expect(coolant.sample(4000, 3400).bank).toBe('metal')
    base.fluid = { ...base.fluid!, liquid: 'lava', mode: 'river', bank: 'rock' }
    const lava = region(doc, base.id)
    expect(lava.settings).toMatchObject({ opacity: 1, foam: 0, decorationDensity: 0 })
    expect(lava.sample(4000, 4500).speedMmPerSec).toBeLessThan(coolant.sample(4000, 4500).speedMmPerSec)
    expect(lava.canDecorate(4000, 3420)).toBe(false)
  })
})
