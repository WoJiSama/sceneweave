import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, RENDER_PRESETS, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { createFluidField, createTerrainProvider, fluidHeightSampler } from '@sceneweave/terrain'
import { createFluidRendering } from './fluid.js'
import { addFluidDecorations } from './fluid-decorations.js'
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
    const host = cache.begin(view, ids)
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
    const lateHost = finishBuild(cache.mesh(profile, [[ring]], 'high', 0.8, host))
    expect(lateHost.samples).not.toBe(player.samples)
    expect(lateHost.decorations).toBeUndefined()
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
          surface.attributes.fluidDecorationFlow, surface.attributes.color, stones.instanceMatrix, surface.attributes.position,
          surface.attributes.normal, surface.attributes.uv, surface.attributes.fluidFlow, surface.index!].map(a => a.array)
      } finally { tracker.disposeAll() }
    }
    const same = (a: ReturnType<typeof render>, b: ReturnType<typeof render>) => {
      for (const [index, values] of a.entries()) {
        expect(values.length).toBe(b[index].length)
        expect(values.every((value, i) => value === b[index][i]), 'buffer ' + index).toBe(true)
      }
    }
    try {
      const initial = render(0.12, cache)
      const warm = render(0.12, cache)
      same(warm, initial)
      for (const attribute of warm.slice(3)) attribute[0] = 777
      same(render(0.12, cache), initial)
      const raised = render(0.91, cache)
      expect(raised[0].some((h, i) => h !== initial[0][i])).toBe(true)
      expect(raised[4].some((v, i) => v !== initial[4][i])).toBe(true)
      same(raised, render(0.91))
      same(render(0.91, cache), raised)
      same(render(0.12, cache), initial)
      doc.props = [{ id: 'pile', name: 'Pile', category: 'generic', floorId: 'ground', layer: 'object', visibility: 'public',
        positionMm: { x: 2210, y: 2240 }, sizeMm: { width: 320, depth: 380, height: 600 }, elevationMm: 100, rotationDeg: 25 }]
      const dry = render(0.12, cache)
      doc.props[0].elevationMm = -100
      const wet = render(0.12, cache)
      expect(wet[10].some((n, i) => n !== dry[10][i])).toBe(true)
      same(wet, render(0.12))
      doc.props[0].positionMm.x += 700
      same(render(0.12, cache), render(0.12))
      doc.props.length = 0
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

  it('keeps exact stage cuts, elevations, texture repeats and palettes across sampled land edits', () => {
    const { doc, left } = setup()
    left.fluid = { mode: 'still', liquid: 'water', bank: 'soil', surfaceElevationMm: 0, decorationDensity: 1, seed: 13 }
    const land: TerrainAreaV2 = { ...pond('land', 900), kind: 'ground', elevationMm: 0, material: 'ground-grass' }
    doc.terrainAreas = [left, land]
    doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 2000, rows: 3, cols: 3, rleMm: [9, 90] }
    const original = createFantasyMedievalPack(), cache = new FluidMeshCache()
    let repeat = 1, tint = '#bfcc11', extra = 1.831
    function build(reuse?: FluidMeshCache) {
      const tracker = new ResourceTracker(), group = new THREE.Group()
      const view = filterWorldForAudience(doc, 'gm')
      const areas = view.terrainAreas.filter(a => a.kind === 'ground')
      const ground = createTerrainProvider(view).getGroundHeightAt
      const shore = createTerrainProvider({ ...view, paths: [], derivedRelations: undefined, terrainAreas: areas }).getGroundHeightAt
      const edges: [number, number][] = []
      let reads = 0
      try {
        const fluid = createFluidRendering(view, [{ area: left, ring: left.polygonMm.map(p => [p.x / 1000, p.y / 1000]) }], {
          ...original,
          fluidStyle: { shallow: tint, deep: '#216545', foam: '#eeeeee', stone: [tint], foliage: [tint] },
          getSurfaceMaterial: (three, category) => ({ ...original.getSurfaceMaterial(three, category), repeatMeters: [repeat, 2] }),
        }, tracker, 'balanced', (x, z) => ground(x, z), reuse)
        finishBuild(fluid.mount(group, ground, {
          x: [0, 1, 2, 3, 4], z: [0, 1, 2.3, 3.4, 4], boundaryPoints: [[extra, 1]],
          recordStageEdge: (x, z) => { edges.push([x, z]) },
        }, (x, z) => { reads++; return shore(x, z) }, areas))
        tracker.trackObject(group)
        const data: unknown[] = [edges]
        group.traverse(node => {
          if (!(node instanceof THREE.Mesh)) return
          const geometry = node.geometry as THREE.BufferGeometry
          data.push(node.name, geometry.index?.array, ...Object.values(geometry.attributes).map(v => v.array))
          if (node instanceof THREE.InstancedMesh) data.push(node.instanceMatrix.array, node.instanceColor?.array)
        })
        return { reads, data }
      } finally { tracker.disposeAll() }
    }
    const compare = () => {
      const actual = build(cache)
      expect(actual.data).toEqual(build().data)
      return actual
    }
    try {
      const initial = compare()
      expect(initial.reads).toBeGreaterThan(0)
      expect(compare().reads).toBe(0)
      repeat = 2.34
      tint = '#aa3232'
      expect(compare().data).not.toEqual(initial.data)
      extra = 2.492
      expect(compare().reads).toBeGreaterThan(0)
      expect(compare().reads).toBe(0)
      doc.floors[0].heightfield.rleMm = [4, 90, 1, 740, 4, 90]
      expect(compare().reads).toBeGreaterThan(0)
      expect(compare().reads).toBe(0)
      land.elevationMm = 733
      expect(compare().reads).toBeGreaterThan(0)
      land.material = 'ground-rock'
      compare()
      left.fluid.bank = 'rock'
      compare()
      compare()
      repeat = 0.83
      compare()
    } finally { original.disposeTextures() }
  })

  it('replays only identical decoration inputs, including dry blockers, sculpting, materials and audience', () => {
    const { doc, left } = setup()
    left.fluid = { mode: 'river', liquid: 'water', bank: 'soil', surfaceElevationMm: 0, speedMmPerSec: 950,
      centerlineMm: [{ x: 1000, y: 2200 }, { x: 4000, y: 2200 }], decorationDensity: 1, seed: 31 }
    const pack = createFantasyMedievalPack(), cache = new FluidMeshCache()
    const shape = left.polygonMm.map(p => [p.x / 1000, p.y / 1000] as [number, number])
    let rise = 0.1, exterior = 0.05
    function render(audience: WorldViewV2['audience'], reuse = new FluidMeshCache()) {
      const view = filterWorldForAudience(doc, audience)
      const profile = createFluidField(view).profile(left)!
      reuse.begin(view, new Set([left.id]))
      const { geometry, samples, sampleDecoration, decorations } = finishBuild(reuse.mesh(profile, [[shape]], 'balanced', 1))
      const height = fluidHeightSampler(profile, (x, z) => x < 2.5 && z < 2.1 ? rise : 0.12)
      const before = decorations?.placement
      const tracker = new ResourceTracker(), parent = new THREE.Group()
      try {
        const attachment = finishBuild(addFluidDecorations(parent, profile, height, () => exterior, pack,
          'balanced', 1, sampleDecoration, decorations))
        tracker.trackObject(parent)
        const flow = attachment.flow(geometry.points, samples)
        const instances = attachment.group.children.map(node => {
          const mesh = node as THREE.InstancedMesh
          const { center, radius } = mesh.boundingSphere!
          return { name: mesh.name, matrix: new Float32Array(mesh.instanceMatrix.array), tint: new Float32Array(mesh.instanceColor!.array),
            sphere: [...center.toArray(), radius] }
        })
        // A mounted geometry can be modified independently of the retained CPU data.
        const first = attachment.group.children[0] as THREE.InstancedMesh
        if (first) first.instanceMatrix.array[0] = -500
        return { reused: !!before && decorations?.placement === before, samples, data: { flow, instances } }
      } finally { tracker.disposeAll() }
    }
    function compare(reused: boolean, audience: WorldViewV2['audience'] = 'gm') {
      const result = render(audience, cache)
      expect(result.reused).toBe(reused)
      expect(result.data).toEqual(render(audience).data)
      return result
    }
    try {
      const initial = compare(false)
      compare(true)
      const pebble = initial.data.instances.find(item => item.name === 'riverbed-pebbles')!.matrix
      doc.props.push({ id: 'dry', category: 'crate', name: 'Dry', floorId: 'ground', layer: 'object', visibility: 'gm',
        positionMm: { x: Math.round(pebble[12] * 1000), y: Math.round(pebble[14] * 1000) }, elevationMm: 1500,
        sizeMm: { width: 350, depth: 350, height: 200 }, rotationDeg: 0 })
      const blocked = compare(false)
      expect(blocked.samples).toBe(initial.samples)
      expect(blocked.data.instances).not.toEqual(initial.data.instances)
      compare(true)
      expect(compare(false, 'player').data).toEqual(initial.data)
      compare(true, 'player')
      compare(false)
      doc.props[0].positionMm.x = 13500
      expect(compare(false).data).toEqual(initial.data)
      doc.props[0].positionMm.x = 15000
      compare(true)
      rise = 0.96
      expect(compare(false).data).not.toEqual(initial.data)
      compare(true)
      exterior = 1.88
      compare(false)
      rise = 0.1
      exterior = 0.05
      expect(compare(false).data).toEqual(initial.data)
      left.fluid.bank = 'sand'
      compare(false)
      compare(true)
      left.fluid.decorationDensity = 0.45
      compare(false)
      compare(true)
    } finally { pack.disposeTextures() }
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

  it('updates only local wakes on a long river, preserving clipped edges and overlap order across cancellation', () => {
    const { doc, left } = setup()
    left.polygonMm[1].x = left.polygonMm[2].x = 18103
    left.polygonMm[1].y = 1367
    left.fluid = { mode: 'river', liquid: 'water', bank: 'soil', surfaceElevationMm: 0, speedMmPerSec: 940,
      centerlineMm: [{ x: 1000, y: 2200 }, { x: 18103, y: 2220 }], seed: 11 }
    const ring = left.polygonMm.map(p => [p.x / 1000, p.y / 1000] as [number, number])
    const cache = new FluidMeshCache()
    const build = (target = cache) => {
      const view = filterWorldForAudience(doc, 'gm')
      target.begin(view, new Set([left.id]))
      return target.mesh(createFluidField(view).profile(left)!, [[ring]], 'balanced', 1)
    }
    const sample = (target?: FluidMeshCache) => {
      const { samples, sampleDecoration, sampleShore } = finishBuild(build(target))
      return { samples, near: sampleDecoration(3300, 2200), far: sampleShore(9400, 2200) }
    }
    const start = sample()
    const compare = (before: typeof start) => {
      const after = sample()
      expect(after).toEqual(sample(new FluidMeshCache()))
      const changed = after.samples.filter((s, i) => s !== before.samples[i]).length
      expect(changed).toBeGreaterThan(0)
      expect(changed).toBeLessThan(after.samples.length / 2)
      expect(after.far).toBe(start.far)
      return after
    }
    const post = { id: 'post', name: 'Post', category: 'generic', floorId: 'ground', layer: 'object', visibility: 'public',
      positionMm: { x: 3160, y: 2190 }, sizeMm: { width: 490, depth: 420, height: 600 }, elevationMm: -180, rotationDeg: 0 } as const
    doc.props = [post]
    const cancelled = build()
    expect(cancelled.next().done).toBe(false)
    cancelBuild(cancelled)
    doc.props = []
    expect(sample().samples).toBe(start.samples)
    doc.props = [post]
    const entering = compare(start)
    expect(entering.near.obstacle01).toBeGreaterThan(0)
    const other = { ...post, id: 'other', positionMm: { x: 3200, y: 2370 } }
    doc.props.push(other)
    const overlapped = compare(entering)
    doc.props.reverse()
    const reversed = compare(overlapped)
    doc.props = [other]
    const interrupted = build()
    expect(interrupted.next().done).toBe(false)
    doc.props = [{ ...post, positionMm: { x: 15100, y: 2273 } }]
    const moved = compare(reversed)
    expect(finishBuild(interrupted).decorations).toBeUndefined()
    expect(sample().samples).toBe(moved.samples)
    doc.props = []
    expect(compare(moved)).toEqual(start)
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

it('switches fluid optics and simple sea clipping on the mounted surface', async () => {
  const { doc, left } = setup()
  doc.environment.globalWaterLevelMm = 500
  const view = filterWorldForAudience(doc, 'gm')
  const tracker = new ResourceTracker()
  const group = new THREE.Group()
  const pack = createFantasyMedievalPack()
  const draft = RENDER_PRESETS.draft
  const ground = () => 0
  try {
    const fluid = createFluidRendering(view, [{ area: left, ring: left.polygonMm.map(p => [p.x / 1000, p.y / 1000]) }],
      pack, tracker, 'balanced', ground, undefined, undefined, false, draft)
    finishBuild(fluid.mount(group, ground))
    tracker.trackObject(group)
    const surface = fluid.surfaces[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const bed = group.getObjectByName('riverbed-floor')
    const compile = () => {
      const shader = { vertexShader: '#include <common>\n#include <project_vertex>',
        fragmentShader: '#include <common>\n#include <normal_fragment_maps>\n#include <opaque_fragment>',
        uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
      surface.material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      return shader
    }
    const flat = compile()
    expect(flat.uniforms.swFluidOcean.value.toArray()).toEqual([1, .5])
    expect(flat.fragmentShader).not.toContain('#define SW_FLUID_REFRACTION\n')
    expect(flat.fragmentShader).not.toContain('#define SW_FLUID_REFLECTION\n')
    expect(group.getObjectByName('fluid-bank-decorations')).toBeUndefined()
    const flatKey = surface.material.customProgramCacheKey()
    fluid.setFeatures({ ...draft, waterOptics: 'refraction' })
    expect(fluid.hasRefraction).toBe(true)
    expect(fluid.hasReflection).toBe(false)
    expect(surface.material.customProgramCacheKey()).not.toBe(flatKey)
    expect(compile().fragmentShader).toContain('#define SW_FLUID_REFRACTION\n')
    expect(compile().fragmentShader).not.toContain('#define SW_FLUID_REFLECTION\n')
    fluid.setFeatures({ ...draft, worldMedium: 'full', waterOptics: 'full' })
    expect(fluid.hasReflection).toBe(true)
    expect(compile().fragmentShader).toContain('#define SW_FLUID_REFLECTION\n')
    expect(compile().uniforms.swFluidOcean.value.x).toBe(0)
    fluid.setFeatures({ ...draft, waterOptics: 'full' }, false)
    expect(fluid.hasRefraction).toBe(false)
    expect(fluid.hasReflection).toBe(false)
    expect(fluid.surfaces[0]).toBe(surface)
    expect(group.getObjectByName('riverbed-floor')).toBe(bed)
    expect(surface.material.customProgramCacheKey()).toBe(flatKey)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0))
    fluid.setFeatures({ ...draft, detail: { ...draft.detail, waterDecorations: 'full' } })
    expect(fluid.pendingDetails).toBe(true)
    await vi.waitFor(() => expect(fluid.pendingDetails).toBe(false))
    expect(fluid.surfaces[0]).toBe(surface)
    fluid.setFeatures(draft)
    expect(fluid.pendingDetails).toBe(false)
    expect(group.getObjectByName('fluid-bank-decorations')).toBeUndefined()
  } finally {
    vi.unstubAllGlobals()
    tracker.disposeAll()
  }
})
