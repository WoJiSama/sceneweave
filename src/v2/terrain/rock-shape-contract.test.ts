import { describe, expect, it } from 'vitest'
import type { RockMassArchetype } from './rock-mass-types.js'
import {
  ROCK_SHAPE_CONTRACTS, rockActualCrownMm, rockActualToeMm, rockNominalHeightForPhysicalRatio, rockPhysicalSizeMm,
} from './rock-shape-contract.js'

const spans = {
  'sedimentary-pillar': [1, 1, .80],
  'fault-ledge': [1, .78, .86],
  'overhang-brow': [1, .80, .94],
  'fissured-block': [1, .96, .86],
  'weathered-shoulder': [1, .78, .88],
  'island-spine': [.96, 1, .90],
  'talus-boulder': [1, .84, .90],
  'talus-scree': [1, .72, .82],
} satisfies Record<RockMassArchetype, [number, number, number]>

const size = [7319, 2047, 4031] as const
const names = Object.keys(spans) as RockMassArchetype[]

describe.each(names)('%s physical envelope', name => {
  const shape = ROCK_SHAPE_CONTRACTS[name]
  const [sx, sy, sz] = spans[name]
  const [w, d, h] = size

  it('centres the six supports and keeps distinct anchors on both flanks', () => {
    expect(shape.span).toEqual(spans[name])
    expect([shape.crownY, shape.toeY, shape.frontZ, shape.rearZ]).toEqual([sy / 2, -sy / 2, sz / 2, -sz / 2])
    const roots = shape.rootContacts
    expect(new Set(roots.map(p => p.join(','))).size).toBe(roots.length)
    expect(roots.some(([x]) => x < 0)).toBe(true)
    expect(roots.some(([x]) => x > 0)).toBe(true)
    for (const [x, y, z] of roots) {
      expect(Math.abs(x)).toBeLessThan(sx / 2)
      expect(Math.abs(y)).toBeLessThan(sy / 2)
      expect(Math.abs(z)).toBeLessThan(sz / 2)
    }
  })

  it('converts map width, depth and height without rounding before fitting', () => {
    expect(rockPhysicalSizeMm(name, size)).toEqual([w * sx, d * sz, h * sy])
    for (const ratio of [.30, .55, 1.05]) {
      const target = rockNominalHeightForPhysicalRatio(name, w, ratio)
      const [width, , height] = rockPhysicalSizeMm(name, [w, d, target])
      expect(height / width).toBeCloseTo(ratio, 12)
      expect(Math.ceil(target) * sy).toBeGreaterThanOrEqual(ratio * width)
    }
  })

  it('reaches each axis exactly when upright, tipped, rolled or inverted', () => {
    const quarter = Math.PI / 2
    for (const [pitch, roll, distance] of [
      [0, 0, h * sy], [Math.PI, 0, h * sy], [0, Math.PI, h * sy],
      [quarter, .3, d * sz], [-quarter, -.2, d * sz], [0, quarter, w * sx], [0, -quarter, w * sx],
    ]) {
      expect(rockActualCrownMm(name, size, pitch, roll)).toBeCloseTo(distance / 2, 8)
      expect(rockActualToeMm(name, size, pitch, roll)).toBeCloseTo(-distance / 2, 8)
    }
  })

  it('encloses every rotated root within the projected physical box', () => {
    for (const pitch of [-1.05, -.14, .06, .81, 2.3]) {
      for (const roll of [-.14, -.04, .04, .27]) {
        const u = w * Math.cos(pitch) * Math.sin(roll)
        const v = h * Math.cos(pitch) * Math.cos(roll)
        const t = -d * Math.sin(pitch)
        const box = (Math.abs(u) * sx + Math.abs(v) * sy + Math.abs(t) * sz) / 2
        const high = rockActualCrownMm(name, size, pitch, roll)
        const low = rockActualToeMm(name, size, pitch, roll)
        expect(high).toBeLessThanOrEqual(box + 1e-6)
        expect(low).toBeGreaterThanOrEqual(-box - 1e-6)
        for (const [x, y, z] of shape.rootContacts) {
          const elevation = u * x + v * y + t * z
          expect(elevation).toBeLessThan(high)
          expect(elevation).toBeGreaterThan(low)
        }
      }
    }
  })
})

it('retains the roll direction of the left-hand keel tip and shoulder crown', () => {
  const roll = 2.5 * Math.PI / 180
  expect(rockActualToeMm('island-spine', size, 0, roll)).toBeLessThan(rockActualToeMm('island-spine', size, 0, -roll))
  expect(rockActualCrownMm('weathered-shoulder', size, 0, roll))
    .toBeLessThan(rockActualCrownMm('weathered-shoulder', size, 0, -roll))
})
