import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { createFluidField } from '@sceneweave/terrain'
import { FluidMeshCache } from './fluid-mesh-cache.js'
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
    return field.areas.map(area => cache.mesh(field.profile(area)!, [[area.polygonMm.map(p => [p.x / 1000, p.y / 1000])]], quality, 1))
  }
  return { doc, left, render }
}

describe('per-view CPU fluid samples', () => {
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
    const rebuilt = new FluidMeshCache().mesh(profile, [[left.polygonMm.map(p => [p.x / 1000, p.y / 1000])]], 'balanced', 1)
    expect(after.samples).toEqual(rebuilt.samples)
    doc.paths[0].centerlineMm = deck(3300)
    expect(render()[0].samples).toEqual(before.samples)
  })

  it('invalidates on quality, audience and floor content changes and skips joined or masked water', () => {
    const { doc, render } = setup()
    const [first] = render()
    expect(render('player')[0].samples).not.toBe(first.samples)
    const [next] = render()
    expect(next.samples).not.toBe(first.samples)
    expect(render('gm', 'high')[0].samples).not.toBe(next.samples)
    expect(render()[0].samples).toBe(next.samples)
    doc.terrainAreas.push(pond('touch', 4000))
    const [joined] = render()
    expect(render()[0].samples).not.toBe(joined.samples)
    doc.privacyMasks.push({ id: 'cover', floorId: 'ground', preservePublicRooms: false, polygonMm: pond('mask', 21800).polygonMm })
    const [, masked] = render('player')
    expect(render('player')[1].samples).not.toBe(masked.samples)
  })
})
