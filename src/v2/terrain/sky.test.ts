import { createBlankWorld, resolveVisuals } from '@sceneweave/core'
import { describe, expect, it } from 'vitest'
import { cloudDensity, cloudOffset, cloudSize, cloudSpanMm, mapLight } from './sky.js'

describe('outdoor lighting in plan and perspective', () => {
  const env = { ...createBlankWorld().environment, sunAzimuthDeg: 0, sunElevationDeg: 45 }
  const settings = resolveVisuals(env)

  it('rotates the projected shadow away from the sun in east/south coordinates', () => {
    const north = mapLight(env, settings.light)
    const east = mapLight(env, { ...settings.light, azimuth: 90, elevation: -20 })
    expect(north.z).toBeCloseTo(-Math.SQRT1_2)
    expect(north.shadowY * north.length).toBeCloseTo(1)
    expect(east.shadowX).toBeCloseTo(-1)
    expect(east.shadowY).toBeCloseTo(0)
    expect(east.length).toBeGreaterThan(north.length)
    expect(east.x / east.y).toBeCloseTo(-east.shadowX * east.length)
    expect(mapLight(env, { ...settings.light, sun: 0 }).opacity).toBe(0)
  })

  it('has distinct sunlit and shaded patches even in the opening view of a small floor', () => {
    const field = cloudDensity()
    const step = cloudSpanMm / cloudSize
    const samples: number[] = []
    for (let y = 0; y < 8000; y += step) for (let x = 0; x < 12000; x += step) {
      samples.push(field[Math.floor(y / step) * cloudSize + Math.floor(x / step)])
    }
    expect(samples.filter(t => t < 64).length).toBeGreaterThan(samples.length / 6)
    expect(samples.filter(t => t > 160).length).toBeGreaterThan(samples.length / 6)
  })

  it('has a deterministic periodic cloud field at both scales, independent of tree motion', () => {
    const tile = cloudDensity()
    expect(tile.length).toBe(cloudSize ** 2)
    expect(cloudDensity().every((v, i) => v === tile[i])).toBe(true)
    expect(tile.some(v => v === 0)).toBe(true)
    expect(tile.some(v => v === 255)).toBe(true)
    const step = cloudSpanMm / cloudSize
    const oldRepeat = Math.round(64000 / step)
    let difference = 0, seam = 0
    for (let y = 0; y < cloudSize; y++) {
      const row = y * cloudSize
      difference += Math.abs(tile[row] - tile[row + oldRepeat])
      seam += Math.abs(tile[row] - tile[row + cloudSize - 1])
    }
    expect(cloudSpanMm).toBeGreaterThan(650000)
    expect(difference / cloudSize).toBeGreaterThan(40)
    expect(seam / cloudSize).toBeLessThan(20)
    const calm = { ...settings, wind: { ...settings.wind, strength: 0 } }
    expect(cloudOffset(0, calm, 10)).toEqual({ x: 14000, y: 0 })
    expect(cloudOffset(0, calm, 10 + cloudSpanMm / 1400)).toEqual(cloudOffset(0, settings, 10))
    expect(cloudOffset(90, { ...settings, air: { ...settings.air, drift: 0 } }, 10)).toEqual({ x: 0, y: 0 })
  })
})
