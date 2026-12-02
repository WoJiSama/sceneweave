import { describe, expect, it } from 'vitest'
import { planExploration } from '../../shared/generation/exploration-layout.js'
import { mapDimensions, parseMapGenerate, resolveMapGenerate } from '../../shared/generation/map-authoring.js'
import { assertExplorationDesign } from './exploration-walkthrough.js'

describe('exploration key order', () => {
  it('requires a way to the key before opening the only gate to the crypt', () => {
    const brief = resolveMapGenerate(parseMapGenerate({ title: '地城', recipe: { kind: 'exploration-brief', setting: 'dungeon', alternateRoute: false } }))
    const { recipe } = brief, { widthMm: width, heightMm: height } = mapDimensions(brief)
    if (recipe.kind !== 'exploration') throw new Error('Expected a resolved exploration recipe')
    const bounds = { x: 0, y: 0, width, height }
    expect(() => assertExplorationDesign(recipe, planExploration(recipe, bounds))).not.toThrow()

    const inaccessible = { ...recipe, passages: recipe.passages.map(row => row.id === 'crypt-door' ? { ...row, keyAt: 'crypt' } : row) }
    expect(() => assertExplorationDesign(inaccessible, planExploration(inaccessible, bounds))).toThrow('钥匙位于锁闭路线之后')
  })
})
