import { describe, expect, it } from 'vitest'
import { normalizeStaticSvg } from '../ai/svg.js'
import { pointInPolygon } from '../geometry/geometry.js'
import { explorationBedrock, explorationMaterialArt, explorationMaterialId, explorationPropArt } from '../visual/exploration-art.js'
import { explorationMood, explorationRecipeSchema, type ExplorationRecipe } from './exploration.js'
import { mineExploration, sewerExploration } from './exploration-examples.js'
import { planExploration } from './exploration-layout.js'
import { mapAuthoringExample, mapDimensions, parseMapGenerate, resolveMapGenerate } from './map-authoring.js'

describe('exploration map brief', () => {
  it('preserves the coordinate recipe defaults and accepts each themed planning option', () => {
    const coordinate = parseMapGenerate(sewerExploration)
    expect(resolveMapGenerate(coordinate)).toBe(coordinate)
    expect(coordinate.recipe).toMatchObject({ kind: 'exploration', finish: 'ink', mood: 'auto' })
    expect(coordinate.recipe).not.toHaveProperty('design')
    expect(coordinate.recipe).not.toHaveProperty('style')

    for (const setting of ['sewer', 'mine', 'dungeon'] as const) {
      const sample = mapAuthoringExample(`exploration-${setting}-brief`)
      const size = mapDimensions(parseMapGenerate(sample))
      for (const alternateRoute of [true, false]) for (const keyedShortcut of [true, false]) for (const secretRoom of [true, false]) {
        const input = resolveMapGenerate(parseMapGenerate({ ...sample, recipe: { kind: 'exploration-brief', setting, alternateRoute, keyedShortcut, secretRoom } }))
        if (input.recipe.kind !== 'exploration') throw new Error('Expected resolved exploration recipe')
        const { recipe } = input
        expect(recipe.style).toBe('handDrawn')
        expect(recipe.spaces.some(row => row.visibility === 'gm')).toBe(secretRoom)
        expect(recipe.passages.some(row => row.keyAt)).toBe(keyedShortcut)
        expect(recipe.passages.some(row => row.id === ({ sewer: 'south-bridge', mine: 'service-descent', dungeon: 'cave-stair' })[setting])).toBe(alternateRoute)
        expect(planExploration(recipe, { x: 0, y: 0, width: size.widthMm, height: size.heightMm }).passages).toHaveLength(recipe.passages.length)
        if (setting === 'dungeon') expect(recipe.design?.walkthroughs.some(row => row.passages.includes('crypt-door'))).toBe(true)
      }
    }
  })

  it('adds canvas margin without rescaling bridges, water levels or horizontal and vertical alignments', () => {
    const sample = mapAuthoringExample('exploration-sewer-brief')
    const base = resolveMapGenerate(parseMapGenerate(sample))
    const framed = resolveMapGenerate(parseMapGenerate({ ...sample, widthMm: 40000, heightMm: 30000 }))
    if (base.recipe.kind !== 'exploration' || framed.recipe.kind !== 'exploration') throw new Error('Expected resolved exploration recipes')
    const link = (recipe: ExplorationRecipe, id: string) => recipe.passages.find(row => row.id === id)!
    expect(link(framed.recipe, 'watch-tools').alignmentMm).toBe(link(base.recipe, 'watch-tools').alignmentMm! + 2000)
    expect(link(framed.recipe, 'north-bridge')).toMatchObject({ widthMm: link(base.recipe, 'north-bridge').widthMm,
      alignmentMm: link(base.recipe, 'north-bridge').alignmentMm! + 1000 })
    expect(framed.recipe.channels[0].dropMm).toBe(base.recipe.channels[0].dropMm)
    expect(() => parseMapGenerate({ ...sample, widthMm: 34000 })).toThrow('保留现有通路')
  })

  it('rejects an interrupted walkthrough and comparisons without common endpoints', () => {
    const { recipe } = resolveMapGenerate(parseMapGenerate(mapAuthoringExample('exploration-mine-brief')))
    if (recipe.kind !== 'exploration' || !recipe.design) throw new Error('Expected a designed exploration recipe')
    expect(explorationRecipeSchema.safeParse({ ...recipe, design: { ...recipe.design, walkthroughs: [
      { ...recipe.design.walkthroughs[0], passages: ['haul', 'lift-storage'] },
    ], compare: [] } }).success).toBe(false)
    expect(explorationRecipeSchema.safeParse({ ...recipe, design: { ...recipe.design, compare: [
      { routes: ['haul-road', 'store-key'], by: 'width' },
    ] } }).success).toBe(false)
  })

  it('fits two independent briefs with native crossing types and keeps private terrain separate', () => {
    for (const example of [sewerExploration, mineExploration]) {
      const recipe = explorationRecipeSchema.parse(example.recipe)
      const plan = planExploration(recipe, { x: 0, y: 0, width: example.widthMm, height: example.heightMm })
      expect(plan.passages).toHaveLength(recipe.passages.length)
      expect(plan.passages.some(row => row.input.kind === 'stairs')).toBe(true)
      const privateLink = plan.passages.find(row => row.input.condition === 'secret')
      if (privateLink) expect(privateLink.private).toBe(true)
    }
    expect(explorationMood(explorationRecipeSchema.parse(sewerExploration.recipe))).toBe('damp')
    expect(explorationMood(explorationRecipeSchema.parse(mineExploration.recipe))).toBe('abandoned')
  })

  it('fails a public link that would expose a host-only room before producing geometry', () => {
    const recipe = structuredClone(sewerExploration.recipe)
    const passages = recipe.passages.map(row => row.id === 'hidden-tunnel' ? { ...row, condition: 'open' } : row)
    expect(explorationRecipeSchema.safeParse({ ...recipe, passages }).success).toBe(false)
  })

  it('fits a shaped cave approach and locally widens a channel without widening its bridge reach', () => {
    const recipe = explorationRecipeSchema.parse(sewerExploration.recipe)
    const bounds = { x: 0, y: 0, width: sewerExploration.widthMm, height: sewerExploration.heightMm }
    const plan = planExploration(recipe, bounds)
    const approach = plan.passages.find(row => row.input.id === 'archive-chapel')!
    expect(approach.natural).toBe(true)
    expect(approach.width).toBe(1200)
    expect(approach.centerline.slice(1, -1).some(point => point.x !== approach.from.point.x)).toBe(true)
    expect(approach.ring.length).toBeGreaterThan(4)

    const wide = { x: 19300, y: 2200 }, nextToBridge = { x: 19300, y: 5200 }
    expect(pointInPolygon(wide, plan.channels[0].ring)).toBe(true)
    expect(pointInPolygon(nextToBridge, plan.channels[0].ring)).toBe(false)
    const uniform = planExploration({ ...recipe, channels: recipe.channels.map(row => ({ ...row,
      points: row.points.map(({ x, y }) => ({ x, y })),
    })) }, bounds)
    expect(pointInPolygon(wide, uniform.channels[0].ring)).toBe(false)
  })

  it('fits an authored corridor to the matching side segment and rejects a gap across the clear width', () => {
    const points = (rows: [number, number][]) => rows.map(([x, y]) => ({ x, y }))
    const outlineMm = points([[6500, 1300], [8500, 1200], [8500, 3000], [7400, 3070], [6500, 3000]])
    const recipe = explorationRecipeSchema.parse({ kind: 'exploration', spaces: [
      { id: 'west', name: '西侧步道', role: 'walkway', at: { x: 3500, y: 4000 },
        outlineMm: points([[1000, 1000], [6500, 1000], [6500, 3100], [5500, 3100], [5500, 5900], [1000, 5900]]) },
      { id: 'east', name: '东侧步道', role: 'walkway', at: { x: 10500, y: 4000 },
        outlineMm: points([[8500, 1000], [12000, 1000], [12000, 5900], [8500, 5900]]).reverse() },
    ], passages: [{ id: 'walk', from: 'west', to: 'east', kind: 'corridor', fromSide: 'east', toSide: 'west',
      widthMm: 950, alignmentMm: 2150, outlineMm }] })
    const bounds = { x: 0, y: 0, width: 13000, height: 7000 }
    const [walk] = planExploration(recipe, bounds).passages
    expect(walk.from.point).toEqual({ x: 6500, y: 2150 })
    expect(walk.to.point).toEqual({ x: 8500, y: 2150 })
    expect(walk.ring).toEqual(outlineMm)
    expect(() => planExploration({ ...recipe, passages: [{ ...recipe.passages[0],
      outlineMm: points([[6500, 2000], [8500, 2000], [8500, 2300], [6500, 2300]]) }] }, bounds)).toThrow('净宽')
  })

  it('accepts all original assets in the fixed scene source validator', () => {
    for (const asset of [...explorationMaterialArt('ink'), ...explorationMaterialArt('lit'), ...explorationPropArt]) {
      expect(() => normalizeStaticSvg(asset.sourceSvg), asset.key).not.toThrow()
    }
  })

  it('recognizes saved rock materials and enables the edge brush for the new texture identity', () => {
    for (const finish of ['ink', 'lit'] as const) {
      expect(explorationBedrock({ id: `exploration-material-v1-${finish}-bedrock`, version: 1 })).toEqual({ finish, edgeBrush: false })
      expect(explorationBedrock({ id: explorationMaterialId(finish, 'bedrock'), version: 1 })).toEqual({ finish, edgeBrush: true })
      expect(explorationBedrock({ id: explorationMaterialId(finish, 'cave'), version: 1 })).toBeUndefined()
    }
  })
})
