import { expect, it } from 'vitest'
import * as THREE from 'three'
import { AdaptiveQuality, applySunShadowBudget, passBudget } from './adaptive-quality.js'

it('reduces the cost of the individual passes without changing the mounted scene or its authored quality', () => {
  const quality = new AdaptiveQuality()
  const { shadow } = new THREE.DirectionalLight()
  quality.setAutomatic(true)
  const budgets: [number, number, number][] = []
  for (let i = 0; i < 540 && budgets.length < 5; i++) {
    if (i && !quality.sample(45)) continue
    const { ao, tiles } = passBudget(quality.detail)
    applySunShadowBudget(shadow, 2048, quality.detail)
    budgets.push([shadow.mapSize.x, ao, tiles])
    shadow.needsUpdate = false
    applySunShadowBudget(shadow, 2048, quality.detail)
    expect(shadow.needsUpdate).toBe(false)
  }
  expect(budgets).toEqual([[2048, 18, 40_000], [2048, 16, 28_000], [1536, 12, 14_000], [1024, 6, 4_000], [768, 0, 0]])
  quality.setAutomatic(false)
  applySunShadowBudget(shadow, 1024, quality.detail)
  expect(shadow.needsUpdate).toBe(true)
  expect(shadow.mapSize.toArray()).toEqual([1024, 1024])
})

it('ignores isolated hitches and hidden tabs, scales one step at a time and waits for sustained headroom', () => {
  const qa = new AdaptiveQuality()
  qa.setAutomatic(true)
  const frames = (n: number, gap: number, hide = false) => {
    for (let i = 0; i < n; i++) qa.sample(gap, hide)
  }
  frames(90, 16)
  frames(2, 150)
  frames(80, 16)
  frames(80, 80, true)
  expect(qa.detail).toBe(1)
  frames(55, 32)
  expect(qa.detail).toBe(1)
  frames(15, 32)
  expect(qa.metrics().level).toBe(1)
  frames(470, 16)
  expect(qa.metrics().level).toBe(1)
  frames(220, 16)
  expect(qa.metrics().level).toBe(0)
  expect(qa.metrics().changes).toBe(2)
})

it('judges the full recovery interval when an occasional frame misses vsync', () => {
  for (const [period, level] of [[110, 0], [28, 1]]) {
    const qa = new AdaptiveQuality()
    qa.setAutomatic(true)
    for (let i = 0; i < 82; i++) qa.sample(33.3)
    expect(qa.metrics().level).toBe(1)
    // Two late frames a few seconds apart are within budget. Two in
    // every 28 are above 5% for the whole interval and must not upshift.
    for (let i = 0; i < 750; i++) qa.sample(i % period < 2 ? 33.3 : 16.7)
    expect(qa.metrics().level).toBe(level)
  }
})

it('counts a short slow burst against the rolling budget without erasing earlier fast frames', () => {
  const qa = new AdaptiveQuality()
  qa.setAutomatic(true)
  for (let i = 0; i < 82; i++) qa.sample(33.3)
  for (let i = 0; i < 724; i++) qa.sample(i > 345 && i < 360 ? 33.3 : 16.7)
  expect(qa.metrics().level).toBe(0)
})

it('caps allocations on high DPI screens and leaves a fixed quality selection alone', () => {
  const qa = new AdaptiveQuality()
  expect(qa.ratio(2, 3200, 1800)).toBe(2)
  qa.setAutomatic(true)
  expect(qa.ratio(2, 3200, 1800) ** 2 * 3200 * 1800).toBeLessThanOrEqual(4_000_001)
  for (let i = 0; i < 560; i++) qa.sample(45)
  expect(qa.detail).toBe(.4)
  expect(qa.ratio(1, 1280, 800)).toBe(.64)
  expect(qa.ratio(1, 3840, 2160) ** 2 * 3840 * 2160).toBeLessThanOrEqual(960_001)
  qa.setAutomatic(false)
  expect(qa.detail).toBe(1)
  expect(qa.ratio(1, 1280, 800)).toBe(1)
})

it('protects a high refresh frame even at a fixed quality without reducing its resolution', () => {
  const qa = new AdaptiveQuality()
  for (let i = 0; i < 200; i++) qa.sample(i % 3 ? 6.9 : 7)
  expect(qa.workBudgetMs).toBeCloseTo(5.82, 1)
  expect(qa.metrics().frameBudgetMs).toBeCloseTo(1000 / 144, 1)
  for (let i = 0; i < 360; i++) qa.sample(i % 3 ? 6.9 : 13.9)
  const metrics = qa.metrics()
  expect(metrics.sampledFrames).toBeGreaterThan(50)
  expect(metrics.slowFrames / metrics.sampledFrames).toBeCloseTo(1 / 3, 1)
  expect(metrics.level).toBe(0)
  expect(qa.ratio(2, 1920, 1080)).toBe(2)
})

it('uses the confirmed cadence for both automatic pressure and recovery', () => {
  const qa = new AdaptiveQuality()
  qa.setAutomatic(true)
  for (let i = 0; i < 200; i++) qa.sample(1000 / 120)
  expect(qa.workBudgetMs).toBeCloseTo(7)
  for (let i = 0; i < 230; i++) qa.sample(i % 3 ? 1000 / 120 : 1000 / 60)
  expect(qa.metrics().level).toBe(1)
  for (let i = 0; i < 1200; i++) qa.sample(i % 10 ? 1000 / 120 : 1000 / 60)
  expect(qa.metrics().level).toBe(1)
  for (let i = 0; i < 1100; i++) qa.sample(1000 / 120)
  expect(qa.metrics().level).toBe(0)
})

it('does not mistake a burst, an ignored scene switch or a different display for sustained pressure', () => {
  const qa = new AdaptiveQuality()
  qa.setAutomatic(true)
  for (let i = 0; i < 700; i++) qa.sample(i % 11 ? 16.7 : 7)
  for (let i = 0; i < 360; i++) qa.sample(7, true)
  expect(qa.workBudgetMs).toBe(14)
  for (let i = 0; i < 200; i++) qa.sample(7)
  expect(qa.workBudgetMs).toBeLessThan(6)
  for (let i = 0; i < 220; i++) qa.sample(16.7)
  expect(qa.workBudgetMs).toBe(14)
  expect(qa.metrics()).toMatchObject({ slowFrames: 0, level: 0, changes: 0 })
})
