import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { mineralGLSL, projectionFrames, projectionWeights, reorientNormal, sampleMineralGLSL } from './rock-projection.js'

const up = new Vector3(0, 1, 0)
const flat = new Vector3(0, 0, 1)
const directions = [new Vector3(1,0,0), up, flat, new Vector3(1,1,1), new Vector3(-2,1,3), new Vector3(3,-1,2)]
  .flatMap(v => [v.clone().normalize(), v.clone().normalize().negate()])

describe('signed world mineral projections', () => {
  it.each(directions.map(n => [n]))('preserves the geometric normal on %j', n => {
    const weighted = new Vector3()
    const weights = projectionWeights(n, 1)
    expect(weights.reduce((sum, w) => sum + w)).toBeCloseTo(1)
    for (const [i, frame] of projectionFrames(n).entries()) {
      expect(frame.determinant()).toBe(1)
      if (i !== 1) expect(up.clone().applyMatrix3(frame)).toEqual(up)
      const b = n.clone().applyMatrix3(frame.clone().transpose())
      expect(b.z).toBeGreaterThanOrEqual(0)
      const world = reorientNormal(b, flat).applyMatrix3(frame)
      expect(world.distanceTo(n)).toBeLessThan(1e-12)
      weighted.addScaledVector(world, weights[i])
    }
    expect(weighted.distanceTo(n)).toBeLessThan(1e-12)
  })

  it('keeps texture up on both opposed walls, and cancels rotated tangent detail', () => {
    const detail = new Vector3(.31,.27,.85).normalize()
    const sample = detail.clone().applyAxisAngle(flat, Math.atan2(.6,.8))
    const restored = sample.clone().applyAxisAngle(flat, -Math.atan2(.6,.8))
    expect(reorientNormal(flat, restored).distanceTo(detail)).toBeLessThan(1e-12)
    for (const n of directions.filter(v => v.y === 0)) {
      const wall = projectionFrames(n)[n.x ? 0 : 2]
      expect(detail.clone().applyMatrix3(wall).y).toBeCloseTo(detail.y)
    }
    expect(mineralGLSL).toContain('transpose(turn) * m.xy')
  })

  it('fades the retiring axis continuously including triple ties', () => {
    for (const x of [.72, 1, 1.005, 1.3]) {
      const sample = (t: number) => projectionWeights(new Vector3(x, 1+t, 1-t), .55)
      for (const t of [0, .001, .005, .03, .07]) {
        const a = sample(t-1e-7), b = sample(t+1e-7)
        expect(a.filter(Boolean).length).toBeLessThanOrEqual(2)
        expect(Math.max(...a.map((v, i) => Math.abs(v-b[i])))).toBeLessThan(1e-4)
      }
    }
  })

  it('bounds textureGrad reads before and after each distance and quality cutoff', () => {
    const axis = mineralGLSL.split('void swRockAxis')[1]
    const [coarse, rest] = axis.split('if (swRockFrame.x < .5) return;')
    const [macro, micro] = rest.split('if (fine > 0.)')
    const count = (s: string) => s.match(/textureGrad\(/g)?.length ?? 0
    expect([coarse, macro, micro].map(count)).toEqual([1,2,1])
    expect(sampleMineralGLSL.indexOf('dFdx(swField)')).toBeLessThan(sampleMineralGLSL.indexOf('swReducedAxes('))
    expect(sampleMineralGLSL).toContain('swRockFrame.x >= .8 ? 1.-smoothstep(.008,.045,pixel)')
    expect(sampleMineralGLSL.match(/swRockAxis\(/g)).toHaveLength(3)
    for (const [level, pixel, expected] of [[1, .008, 12], [1, .045, 9], [.7, .01, 6], [.55, .01, 6], [.4, .01, 1], [0, 0, 0]]) {
      const axes = projectionWeights(new Vector3(1,.85,.45), level).filter(Boolean).length
      const reads = count(coarse) + (level < .5 ? 0 : count(macro)) + (level >= .8 && pixel < .045 ? count(micro) : 0)
      expect(axes * reads).toBe(expected)
    }
  })
})
