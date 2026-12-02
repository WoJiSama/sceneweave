import { describe, expect, it } from 'vitest'
import { createVisualBlankDocument } from '../../platform/browser/content/visual-samples.js'
import { createShoreBlankDocument } from '../../platform/browser/content/shore-blank.js'
import { applyCommands } from '../commands/commands.js'
import { WATER_PRESETS } from '../ocean/contracts.js'
import { projectEditorScene, projectScene } from '../projection/projection.js'
import { validateSceneDocument } from '../validation/scene.js'
import { generateTerrainDocumentV5 } from '../terrain-generation/surface-generation.js'
import { generateTerrainDocumentV13 } from '../terrain-generation/coastal-generation.js'
import { edgeSegmentRange, naturalEdgeStyle, resolvedNaturalEdge, terrainEdgeAppearanceCommands } from './natural-edge-finish.js'
import { naturalEdgeSection, weatheredLedgeCover } from './natural-edge-profile.js'
import { planTerrainCliffs } from './terrain-cliff-plan.js'

function fixture() {
  const empty = createVisualBlankDocument({ title: '可编辑岩层', widthMm: 24000, heightMm: 18000, preset: 'narrative' })
  const floorId = Object.keys(empty.floors)[0]
  let ids = 0
  const runtime = { ids: { nextId: () => `test-${++ids}` }, clock: { now: () => '2026-11-28T00:00:00.000Z' } }
  const rectangle = (left: number, right: number) =>
    [{ x: left, y: 1000 }, { x: right, y: 1000 }, { x: right, y: 7000 }, { x: left, y: 7000 }]
  const scene = applyCommands(empty, [
    { type: 'createTerrainArea', id: 'ridge', floorId, boundaryMm: rectangle(2000, 8000), groundElevationMm: 2100 },
    { type: 'createTerrainArea', id: 'bank', floorId, layerId: Object.keys(empty.userLayers)[1], boundaryMm: rectangle(8000, 14000) },
  ], runtime)
  return { scene, floorId, runtime }
}

describe('natural terrain edge presets and local changes', () => {
  it('keeps weathered profiles ordered and limits cover to suitable ledges', () => {
    const ordinary = naturalEdgeStyle('layered-bank'), style = naturalEdgeStyle('weathered-ledge')
    const samples = Array.from({ length: 40 }, (_, i) => ({ x: i * 491, y: i * 283 + 63 }))
    expect(naturalEdgeSection({ ...ordinary, weathering: 0 }, samples[0], 2100))
      .toEqual(naturalEdgeSection(ordinary, samples[0], 2100))
    const ledgeWidths: number[] = []
    const cover = samples.flatMap(at => {
      const section = naturalEdgeSection(style, at, 2100)
      expect(section.rows[0]).toEqual({ reach: 0, fall: 0 })
      expect(section.rows.at(-1)).toEqual({ reach: section.reach, fall: 1 })
      return section.rows.slice(1).map((row, i) => {
        expect(row.reach).toBeGreaterThan(section.rows[i].reach)
        expect(row.fall).toBeGreaterThan(section.rows[i].fall)
        if (i === 2) ledgeWidths.push(row.reach - section.rows[i].reach)
        const grass = weatheredLedgeCover(style, at, section, i, 2100, true)
        if (!section.ledges.includes(i) || section.rows[i].fall > .70) expect(grass).toBe(0)
        expect(weatheredLedgeCover(style, at, section, i, 2100, true, 20)).toBe(0)
        return grass
      })
    })
    expect(cover.some(amount => amount > .3)).toBe(true)
    expect(Math.max(...ledgeWidths)).toBeGreaterThan(5 * Math.min(...ledgeWidths))
  })
  it('changes a broad preset without losing local fields, with identical physical supports', () => {
    const { scene, runtime, floorId } = fixture()
    const set = (base: typeof scene, ids: string[], edit: Parameters<typeof terrainEdgeAppearanceCommands>[2]) =>
      applyCommands(base, terrainEdgeAppearanceCommands(base, ids, edit), runtime)
    const dressed = set(scene, ['ridge', 'bank'], { kind: 'base', style: 'layered-bank' })
    const ridge = dressed.terrainAreas.ridge, segment = ridge.boundaryMm[1].segmentId
    const local = set(dressed, ['ridge'], { kind: 'local', segments: [segment], patch: { grass: .35 } })
    const narrower = set(local, ['ridge', 'bank'], { kind: 'base', patch: { widthMm: 1500, grainMm: 900 } })
    const finish = narrower.terrainAreas.ridge.edgeFinish!
    expect(finish.local).toEqual({ [segment]: { grass: .35 } })
    expect(resolvedNaturalEdge(finish, segment)).toMatchObject({ form: 'layered', widthMm: 1500, grainMm: 900, grass: .35 })
    const shared = projectScene(narrower, 'player', undefined, { floorId }).edges.filter(edge => edge.start.x === 8000 && edge.end.x === 8000)
    expect(shared).toHaveLength(1)
    expect(shared[0].naturalFinish?.grass).toBe(.35)
    expect(narrower.terrainAreas.ridge.boundaryMm).toEqual(scene.terrainAreas.ridge.boundaryMm)
    expect(narrower.terrainAreas.ridge.groundElevationMm).toBe(2100)
    expect(narrower.terrainEdges).toEqual(scene.terrainEdges)
    const cleared = set(narrower, ['ridge'], { kind: 'local', segments: [segment], reset: ['grass'] })
    expect(resolvedNaturalEdge(cleared.terrainAreas.ridge.edgeFinish, segment)?.grass).toBe(.66)
  })

  it('paints continuous bedding on hand-sculpted ground with the same weathered preset', () => {
    const { scene, runtime, floorId } = fixture()
    const relief = { version: 1 as const, columns: 3, rows: 3, offsetsMm: [0, 0, 0, 0, 530, 0, 0, 0, 0] }
    const shaped = applyCommands(scene, [{ type: 'updateTerrainArea', id: 'ridge', changes: { relief } }], runtime)
    const wrap = (base: typeof scene, audience: 'gm' | 'player') =>
      projectScene(base, audience, undefined, { floorId }).terrain.find(area => area.id === 'ridge')
    expect(wrap(shaped, 'player')?.naturalFinish).toBeUndefined()
    const styled = applyCommands(shaped, terrainEdgeAppearanceCommands(shaped, ['ridge'], { kind: 'base', style: 'weathered-ledge' }), runtime)
    expect(wrap(styled, 'player')).toMatchObject({ relief, naturalFinish: naturalEdgeStyle('weathered-ledge') })
    const bare = applyCommands(styled, terrainEdgeAppearanceCommands(styled, ['ridge'], { kind: 'base', style: 'bare-stone' }), runtime)
    expect(wrap(bare, 'gm')?.naturalFinish).toBeUndefined()
    expect(bare.terrainAreas.ridge.relief).toEqual(relief)
  })

  it('follows a cyclic span and retains a painted section across a collinear split', () => {
    const { scene, runtime } = fixture(), ridge = scene.terrainAreas.ridge
    const ids = ridge.boundaryMm.map(row => row.segmentId)
    expect(edgeSegmentRange(ridge, ids[3], ids[0])).toEqual([ids[3], ids[0]])
    const styled = applyCommands(scene, terrainEdgeAppearanceCommands(scene, ['ridge'], {
      kind: 'local', segments: [ids[0]], patch: { form: 'stone', grass: 0 },
    }), runtime)
    const [a, b, ...rest] = ridge.boundaryMm
    const split = applyCommands(styled, [{ type: 'updateTerrainArea', id: 'ridge', changes: { boundaryMm: [
      { ...a, segmentId: 'left-split' }, { id: 'split-point', segmentId: 'right-split', positionMm: { x: 4000, y: 1000 } }, b, ...rest,
    ] } }], runtime)
    expect(split.terrainAreas.ridge.edgeFinish?.local).toEqual({
      'left-split': { form: 'stone', grass: 0 }, 'right-split': { form: 'stone', grass: 0 },
    })
    const malformed = structuredClone(split)
    malformed.terrainAreas.ridge.edgeFinish!.local['unrelated-segment'] = { grass: 1 }
    expect(validateSceneDocument(malformed).ok).toBe(false)
  })

  it('projects a waterfall only at a real shared step between visible water surfaces', () => {
    const { scene, runtime, floorId } = fixture()
    const setup = applyCommands(scene, [
      { type: 'setWaterSurface', id: 'ridge', settings: { ...WATER_PRESETS.rough, flow: 'stream' } },
      { type: 'setWaterSurface', id: 'bank', settings: WATER_PRESETS.calm },
      ...terrainEdgeAppearanceCommands(scene, ['ridge'], { kind: 'base', style: 'waterfall' }),
    ], runtime)
    const view = projectScene(setup, 'gm', undefined, { floorId, spatial: true })
    const falls = view.edges.filter(row => row.naturalFinish?.form === 'waterfall')
    expect(falls).toHaveLength(1)
    expect(falls[0].wetFoot).toBe(true)
    expect(view.terrain.find(row => row.id === 'ridge')?.waterSurface?.flow).toBe('stream')
    const hidden = projectEditorScene(setup, { floorId, hiddenLayerIds: new Set([setup.entityLayers.bank]) })
    expect(hidden.edges.some(row => row.naturalFinish?.form === 'waterfall')).toBe(false)
  })

  it('lets the ordinary terrain generator opt into an editable preset without changing ground or crossings', () => {
    const base = createShoreBlankDocument('island', {
      title: '河谷大样', widthMm: 24000, heightMm: 18000, preset: 'narrative',
    })
    const input = { sceneId: base.sceneId, seed: 'terrain-v1-0', kind: 'river', algorithmVersion: 5,
      widthMm: 24000, heightMm: 18000, quality: 'standard', budgetProfileId: 'standard' }
    const old = generateTerrainDocumentV5(base, input)
    const styled = generateTerrainDocumentV5(base, { ...input, edgeFinish: 'layered-bank' })
    expect(styled.document.terrainAreas['terrain-high'].edgeFinish?.base?.form).toBe('layered')
    const physical = Object.fromEntries(Object.entries(styled.document.terrainAreas).map(([id, { edgeFinish: _, ...area }]) => [id, area]))
    expect(physical).toEqual(old.document.terrainAreas)
    expect(styled.document.terrainConnections).toEqual(old.document.terrainConnections)
    expect(projectScene(styled.document, 'player').visual?.boundaries.find(row => row.terrainAreaIds.includes('terrain-high'))?.replacedCliffSpans?.length).toBeGreaterThan(0)
  })

  it.each(['island', 'coast'] as const)('paints the chosen %s edge without stacking the generated cliff underneath', kind => {
    const size = { widthMm: 24000, heightMm: 18000 }
    const base = createShoreBlankDocument(kind, { ...size, title: '已有崖面', preset: 'narrative' }, false, false, 'naturalStone')
    const input = { ...size, sceneId: base.sceneId, kind, seed: 'terrain-v1-0', algorithmVersion: 13,
      quality: 'standard', budgetProfileId: 'standard' }
    const original = generateTerrainDocumentV13(base, input).document
    const styled = generateTerrainDocumentV13(base, { ...input, edgeFinish: 'earth-bank' }).document
    const boundaryId = 'terrain-bench-curve'
    const originalView = projectScene(original, 'player')
    const styledView = projectScene(styled, 'player')
    expect(originalView.visual?.edgeLooks.some(row => row.boundaryId === boundaryId && row.kind === 'cliff')).toBe(true)
    expect(styled.visual).toEqual(original.visual)
    expect(styled.terrainConnections).toEqual(original.terrainConnections)
    const boundary = styledView.visual!.boundaries.find(row => row.id === boundaryId)!
    expect(boundary.replacedCliffSpans).toHaveLength(boundary.points.length)
    expect(styledView.edges.some(row => row.sourceAreaId === 'terrain-bench' && row.naturalFinish?.form === 'earth')).toBe(true)
    expect(planTerrainCliffs(styledView).some(row => row.look.boundaryId === boundaryId)).toBe(false)
  }, 30_000)
})
