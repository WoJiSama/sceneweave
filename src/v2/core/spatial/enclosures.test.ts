import { describe, expect, it } from 'vitest'
import { compileEnclosures, enclosureContains, enclosureInterval } from './enclosures.js'
import type { EnclosureV2 } from './types.js'

const p = (x: number, elevationMm = 1000, y = 0) => ({ x, y, elevationMm })
const hall: EnclosureV2 = {
  id: 'hall', floorId: 'floor', visibility: 'public', sealMedium: true, rotationDeg: 0,
  baseElevationMm: 0, centerMm: { x: 0, y: 0 }, frame: 'minimal',
  shape: { kind: 'glass-pavilion', widthMm: 6000, depthMm: 4000, heightMm: 3000 },
}
const dome: EnclosureV2 = { ...hall, id: 'dome', shape: { kind: 'dome', radiusMm: 4000, heightMm: 5000 } }
const tunnel: EnclosureV2 = {
  ...hall, id: 'tunnel', centerMm: { x: 5000, y: 0 }, rotationDeg: 90,
  shape: { kind: 'vault', widthMm: 3000, lengthMm: 8000, heightMm: 3000 },
}
const capsule = { radiusMm: 360, heightMm: 1700 }

describe('analytic enclosure field', () => {
  it('solves the actual half ellipsoid, finite rotated vault, box and closed base', () => {
    expect(enclosureContains(dome, p(3200, 3000))).toBe(true)
    expect(enclosureContains(dome, p(3200, 3001))).toBe(false)
    expect(enclosureContains(dome, p(0, -1))).toBe(false)
    expect(enclosureContains(tunnel, p(4700, 2400, 901))).toBe(false)
    expect(enclosureContains(tunnel, p(4700, 2400, 899))).toBe(true)
    expect(enclosureContains(tunnel, p(9001, 0))).toBe(false)
    expect(enclosureContains(hall, p(3000), -1)).toBe(false)
    expect(enclosureContains(hall, p(3001), 1)).toBe(true)
    expect(enclosureInterval(dome, p(-5000, 3000), p(5000, 3000))?.tEnter).toBeCloseTo(.18, 9)
    expect(enclosureInterval(dome, p(0, -1000), p(0, 6000))?.tExit).toBeCloseTo(6 / 7, 9)
    expect(enclosureInterval(tunnel, p(0, 1000), p(10000, 1000))?.tExit).toBeCloseTo(.9)
    expect(enclosureInterval(hall, p(0), p(1))).toEqual({ tEnter: 0, tExit: 1 })
    expect(enclosureInterval(dome, p(-5000, 5000), p(5000, 5000))).toBeUndefined()
  })

  it('integrates only the exterior part of a submerged ray and supports sea level zero', () => {
    const field = compileEnclosures([hall, tunnel, dome], 2200)
    const horizontal = field.mediumIntervals(p(-5000, 1200), p(10000, 1200))
    expect(horizontal.map(i => i.medium)).toEqual(['water', 'sealed-air', 'water'])
    expect(horizontal[2].lengthMm).toBeCloseTo(1000)
    expect(horizontal.reduce((s, i) => s + i.lengthMm, 0)).toBeCloseTo(15000)
    const vertical = field.mediumIntervals(p(0, -1000), p(0, 6000))
    expect(vertical.map(i => i.medium)).toEqual(['water', 'sealed-air', 'air'])
    expect(vertical.map(i => Math.round(i.lengthMm))).toEqual([1000, 5000, 1000])
    const sea = compileEnclosures([], 0)
    expect(sea.mediumAt(p(0, -1))).toBe('water')
    expect(sea.mediumIntervals(p(0, 100), p(0, -300))).toEqual([
      { medium: 'air', lengthMm: 100, tEnter: 0, tExit: .25 },
      { medium: 'water', lengthMm: 300, tEnter: .25, tExit: 1 },
    ])
    expect(sea.mediumIntervals(p(0), p(0))).toEqual([])
  })

  it('supports dry shelters without an ocean and keeps decorative glazing independent', () => {
    const open = { ...hall, sealMedium: false }
    const field = compileEnclosures([open])
    expect(field.isSheltered(p(0))).toBe(false)
    expect(field.mediumAt(p(0))).toBe('air')
    expect(field.traceSegment(p(0), p(6000))?.t).toBe(.5)
    expect(field.traceSegment(p(0), p(6000), { floorId: 'another' })).toBeUndefined()
    expect(field.traceSegment(p(0), p(6000), { excludeEntityId: open.id })).toBeUndefined()
    expect(compileEnclosures([hall]).isSheltered(p(0))).toBe(true)
    expect(compileEnclosures([hall]).mediumAt(p(0))).toBe('sealed-air')
  })

  it('does not invent internal walls at overlapping glass boundaries or a coplanar floor', () => {
    const field = compileEnclosures([hall, tunnel, dome])
    const hit = field.traceSegment(p(0), p(10000))
    expect(hit?.entityId).toBe('tunnel')
    expect(hit?.t).toBeCloseTo(.9)
    expect(hit?.normal.x).toBeCloseTo(1)
    expect(field.traceSegment(p(0), p(0, -1000))?.normal.z).toBe(-1)
    expect(field.traceSegment(p(0, 0), p(0, 10000))).toMatchObject({ entityId: 'dome', t: .5 })
    expect(field.traceSegment(p(0, 0), p(0, 1000))).toBeUndefined()
    expect(field.sweepCapsule(p(0, 0), p(8000, 0), capsule)).toBeUndefined()
    expect(field.intersectsCapsule(p(3000, 0), capsule)).toBe(false)
    expect(field.intersectsCapsule(p(8800, 0), capsule)).toBe(true)
    expect(field.sweepCapsule(p(8000, 0), p(10000, 0), capsule)?.t).toBeCloseTo(.32)
    expect(field.sweepCapsule(p(10000, 0), p(8000, 0), capsule)?.t).toBeCloseTo(.32)
    const rotated = compileEnclosures([{ ...hall, rotationDeg: 17 }])
    expect(rotated.sweepCapsule(p(0, 0), p(5000, 0), capsule)?.t).toBeCloseTo(2640 / Math.cos(17 * Math.PI / 180) / 5000, 7)
  })
})
