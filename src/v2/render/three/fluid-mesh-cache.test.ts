import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { createFluidField } from '@sceneweave/terrain'
import { createFluidRendering } from './fluid.js'
import { cancelBuild, finishBuild } from './build-steps.js'
import { FluidMeshCache } from './fluid-mesh-cache.js'
import { ResourceTracker } from './resource-tracker.js'
import type { ThreeQuality } from './prop-adapter.js'

function pond(id: string, x: number): TerrainAreaV2 {
  return { id, floorId: 'ground', kind: 'water', visibility: 'public', priority: 1, elevationMm: -500, material: 'water-stream',
    polygonMm: [{ x, y: 1000 }, { x: x + 3000, y: 1000 }, { x: x + 3000, y: 3400 }, { x, y: 3400 }] }
}

function setup() {
  const doc = createBlankWorld({ widthMm: 30000, heightMm: 8000 })
  const left = pond('left', 1000), right = pond('right', 20000)
  doc.terrainAreas.push(left, right)
  const cache = new FluidMeshCache()
  const render = (audience: WorldViewV2['audience'] = 'gm', quality: ThreeQuality = 'balanced') => {
    const view = filterWorldForAudience(doc, audience)
    const field = createFluidField(view)
    cache.begin(view, new Set(field.areas.map(a => a.id)))
    return field.areas.map(area => finishBuild(cache.mesh(field.profile(area)!, [[area.polygonMm.map(p => [p.x / 1000, p.y / 1000])]], quality, 1)))
  }
  return { doc, left, render }
}

describe('per-view CPU fluid samples', () => {
  it('yields during sampling without publishing interrupted or superseded water to another audience', () => {
    const { doc, left } = setup()
    left.polygonMm[1].x = left.polygonMm[2].x = 17000
    const cache = new FluidMeshCache()
    const ids = new Set([left.id])
    const view = filterWorldForAudience(doc, 'gm')
    const profile = createFluidField(view).profile(left)!
    const ring = left.polygonMm.map(p => [p.x / 1000, p.y / 1000] as [number, number])
    const build = (budget = 1) => cache.mesh(profile, [[ring]], 'high', budget)
    cache.begin(view, ids)
    const first = finishBuild(build())
    const interrupted = build(0.9)
    expect(interrupted.next().done).toBe(false)
    expect(interrupted.next().done).toBe(false)
    cancelBuild(interrupted)
    expect(finishBuild(build()).samples).toBe(first.samples)
    const old = build(0.8)
    expect(old.next().done).toBe(false)
    cache.begin(filterWorldForAudience(doc, 'player'), ids)
    const player = finishBuild(build(0.8))
    expect(finishBuild(old).samples).toEqual(player.samples)
    expect(finishBuild(build(0.8)).samples).toBe(player.samples)
  })

  it('matches a fresh bed, bank, obstacles and flow after localized height edits, undo and a material change', () => {
    const { left, doc } = setup()
    left.fluid = { mode: 'river', liquid: 'water', bank: 'soil', surfaceElevationMm: 0, speedMmPerSec: 950,
      centerlineMm: [{ x: 1000, y: 2200 }, { x: 4000, y: 2200 }], decorationDensity: 1, seed: 31 }
    const cache = new FluidMeshCache(), pack = createFantasyMedievalPack()
    const render = (rise: number, reuse?: FluidMeshCache) => {
      const tracker = new ResourceTracker(), group = new THREE.Group()
      try {
        const view = filterWorldForAudience(doc, 'gm')
        const area = view.terrainAreas.find(area => area.id === left.id)!
        const ground = (x: number, z: number) => x < 2.6 && z < 2.3 ? rise : 0.12
        const fluid = createFluidRendering(view, [{ area, ring: area.polygonMm.map(p => [p.x / 1000, p.y / 1000]) }],
          pack, tracker, 'balanced', ground, reuse)
        finishBuild(fluid.mount(group, ground))
        tracker.trackObject(group)
        const bed = (group.getObjectByName('riverbed-floor') as THREE.Mesh).geometry
        const surface = fluid.surfaces[0].geometry
        const stones = group.getObjectByName('bank-stones') as THREE.InstancedMesh
        return [bed.attributes.position, bed.attributes.normal, bed.attributes.color, surface.attributes.fluidControl,
          surface.attributes.fluidDecorationFlow, surface.attributes.color, stones.instanceMatrix].map(a => a.array)
      } finally { tracker.disposeAll() }
    }
    const same = (a: ReturnType<typeof render>, b: ReturnType<typeof render>) => {
      for (const [index, values] of a.entries()) {
        expect(values.length).toBe(b[index].length)
        expect(values.every((value, i) => value === b[index][i]), 'buffer ' + index).toBe(true)
      }
    }
    try {
      const initial = render(0.12, cache), raised = render(0.91, cache)
      expect(raised[0].some((h, i) => h !== initial[0][i])).toBe(true)
      expect(raised[4].some((v, i) => v !== initial[4][i])).toBe(true)
      same(raised, render(0.91))
      same(render(0.12, cache), initial)
      left.fluid.erosion = 0
      same(render(0.12, cache), render(0.12))
      left.fluid.liquid = 'coolant'
      same(render(0.12, cache), render(0.12))
    } finally { pack.disposeTextures() }
  })

  it('reuses shore and decoration probes independently at exact coordinates in an unchanged field', () => {
    const { left, render } = setup()
    const [first] = render()
    const a = first.sampleDecoration(1800, 1750)
    const b = first.sampleDecoration(2200, 1450)
    const shore = first.sampleShore(1000, 1100)
    const edge = first.sampleShore(1000, 2000)
    const [second] = render()
    expect(second.sampleShore(1000, 1100)).toBe(shore)
    expect(second.sampleShore(1000, 2000.01)).not.toBe(edge)
    expect(second.sampleDecoration(1800, 1750)).toBe(a)
    expect(second.sampleDecoration(2200, 1450.01)).not.toBe(b)
    left.fluid = { liquid: 'water', mode: 'still', bank: 'rock' }
    const [changed] = render()
    expect(changed.sampleShore(1000, 1100)).not.toBe(shore)
    expect(changed.sampleDecoration(1800, 1750)).not.toBe(a)
    expect(render('player')[0].sampleDecoration(1800, 1750)).not.toBe(a)
  })

  it('keeps dry props out of the flow key and refreshes wakes as they enter or leave water', () => {
    const { render, doc, left } = setup()
    left.fluid = { liquid: 'water', mode: 'still', bank: 'soil', surfaceElevationMm: 0 }
    const rock = { id: 'stone', category: 'boulder', name: 'Stone', floorId: 'ground', layer: 'object', visibility: 'public',
      positionMm: { x: 2400, y: 2100 }, sizeMm: { width: 800, depth: 800, height: 700 }, elevationMm: 100, rotationDeg: 0 } as const
    const at = (elevationMm: number) => {
      doc.props = [{ ...rock, elevationMm }]
      return render()[0].samples
    }
    const dry = at(100)
    expect(at(500)).toBe(dry)
    const wet = at(-100)
    expect(wet).not.toBe(dry)
    expect(wet.some(s => s.obstacle01 === 1)).toBe(true)
    expect(at(-200)).toBe(wet)
    expect(at(-700)).toEqual(dry)
    expect(at(-100)).toEqual(wet)
    expect(at(100)).toEqual(dry)
  })

  it('resamples only the affected pond as a rock moves through water, including its wake range', () => {
    const { render, doc, left } = setup()
    const [a, b] = render()
    doc.props.push({ id: 'rock', category: 'boulder', name: 'Rock', floorId: 'ground', layer: 'object', visibility: 'public',
      positionMm: { x: 2500, y: 2200 }, elevationMm: -680, sizeMm: { width: 840, depth: 900, height: 760 }, rotationDeg: 12 })
    const [changed, same] = render()
    expect(changed.geometry).toBe(a.geometry)
    expect(changed.samples).not.toBe(a.samples)
    expect(changed.samples.some(p => p.obstacle01 > 0.97)).toBe(true)
    expect(same.samples).toBe(b.samples)
    doc.props[0].positionMm.x += 50
    expect(render()[0].samples).not.toBe(changed.samples)
    left.fluid = { mode: 'still', liquid: 'water', bank: 'metal' }
    const updated = render()
    expect(updated[0].samples.some(p => p.bank === 'metal')).toBe(true)
    expect(updated[1].samples).toBe(b.samples)
    // A bank edit inside the old bounds still changes tessellation.
    left.polygonMm.splice(1, 0, { x: 2500, y: 1650 })
    const [cut] = render()
    expect(cut.geometry).not.toBe(updated[0].geometry)
    expect(cut.samples).not.toBe(updated[0].samples)
  })

  it('keeps the river grid but moves the pier wakes exactly like a fresh build', () => {
    const { doc, left, render } = setup()
    left.polygonMm[1].x = left.polygonMm[2].x = 9500
    left.fluid = { liquid: 'water', mode: 'river', bank: 'soil',
      centerlineMm: [{ x: 1000, y: 2200 }, { x: 9500, y: 2200 }] }
    const deck = (x: number) => [{ x, y: 0 }, { x, y: 4400 }]
    doc.paths.push({ id: 'bridge', floorId: 'ground', visibility: 'public', kind: 'bridge', material: 'bridge-timber',
      widthMm: 1100, elevationMm: 1000, centerlineMm: deck(3300) })
    const [before] = render()
    doc.paths[0].centerlineMm = deck(6700)
    const [after] = render()
    expect(after.geometry).toBe(before.geometry)
    const oldWake = before.samples.flatMap((s, i) => s.wake01 > 0.1 ? [i] : [])
    expect(oldWake.length).toBeGreaterThan(0)
    expect(oldWake.every(i => !after.samples[i].wake01 && !after.samples[i].obstacle01)).toBe(true)
    expect(after.samples.some(s => s.wake01 > 0.1)).toBe(true)
    const view = filterWorldForAudience(doc, 'gm')
    const profile = createFluidField(view).profile(left)!
    const rebuilt = finishBuild(new FluidMeshCache().mesh(profile, [[left.polygonMm.map(p => [p.x / 1000, p.y / 1000])]], 'balanced', 1))
    expect(after.samples).toEqual(rebuilt.samples)
    doc.paths[0].centerlineMm = deck(3300)
    expect(render()[0].samples).toEqual(before.samples)
  })

  it('invalidates on quality, audience and floor content changes and skips masked water', () => {
    const { doc, render } = setup()
    const [first] = render()
    expect(render('player')[0].samples).not.toBe(first.samples)
    const [next] = render()
    expect(next.samples).not.toBe(first.samples)
    expect(render('gm', 'high')[0].samples).not.toBe(next.samples)
    expect(render()[0].samples).toBe(next.samples)
    doc.privacyMasks.push({ id: 'cover', floorId: 'ground', preservePublicRooms: false, polygonMm: pond('mask', 21800).polygonMm })
    const [, masked] = render('player')
    expect(render('player')[1].samples).not.toBe(masked.samples)
    const [gm] = render()
    expect(render()[0].samples).not.toBe(gm.samples)
  })

  it('keeps joined samples until a neighbouring shore, seam or overlap changes', () => {
    const { doc, render } = setup()
    const next = pond('next', 4000)
    doc.terrainAreas.push(next)
    const [joined, distant] = render()
    expect(render()[0].samples).toBe(joined.samples)
    next.fluid = { liquid: 'water', mode: 'still', bank: 'metal' }
    const [metal, same] = render()
    expect(metal.geometry).toBe(joined.geometry)
    expect(metal.samples).not.toBe(joined.samples)
    expect(same.samples).toBe(distant.samples)
    expect(render()[0].samples).toBe(metal.samples)
    next.elevationMm = -800
    const [lowered] = render()
    expect(lowered.samples).not.toBe(metal.samples)
    next.polygonMm = pond('overlap', 3200).polygonMm
    next.priority = 2
    // The newly higher-priority pond is now drawn first.
    const [, covered] = render()
    expect(covered.samples).not.toBe(lowered.samples)
    expect(covered.samples.some(s => !s.visible)).toBe(true)
    expect(render()[1].samples).toBe(covered.samples)
    next.priority = 0
    const [uncovered] = render()
    expect(uncovered.samples).not.toBe(covered.samples)
    const fresh = setup()
    fresh.doc.terrainAreas.push(next)
    expect(uncovered.samples).toEqual(fresh.render()[0].samples)
  })
})
