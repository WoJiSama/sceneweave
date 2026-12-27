import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { RENDER_PRESETS, resolveRenderFeatures } from '@sceneweave/core'
import { PostProcessStack } from './post-process-stack.js'
import { QualityGovernor, type RenderConstraints } from './quality-governor.js'
import { planRenderFrame } from './render-pipeline.js'

const viewport: RenderConstraints = {
  purpose: 'viewport', orthographic: false, masked: false, stacked: false,
  mediumSupported: true, hdrSupported: true,
}

describe('render frame selection', () => {
  it('reserves spatial transport for visible spatial effects and allows simple glass without targets', () => {
    for (const preset of ['balanced', 'draft'] as const) {
      for (const worldMedium of ['simple', 'off', 'full'] as const) {
        const features = resolveRenderFeatures({ preset, overrides: { worldMedium } })
        expect(planRenderFrame(features, false).path).toBe('directForward')
        expect(planRenderFrame(features, true)).toMatchObject({
          path: worldMedium === 'full' ? 'composedHDR' : 'directForward',
          medium: worldMedium === 'full', reflection: false, refraction: false,
        })
      }
    }
    expect(planRenderFrame(RENDER_PRESETS.clay, true)).toMatchObject({ path: 'clay', composed: false })
    expect(planRenderFrame(RENDER_PRESETS.draft, true)).toMatchObject({ shadows: false, composed: false })
  })

  it.each(['ao', 'volumetrics', 'bloom', 'dof', 'colorGrading'] as const)('can run %s alone', key => {
    const features = resolveRenderFeatures({ preset: 'draft', overrides: { postFx: { [key]: true } } })
    expect(planRenderFrame(features, false).composed).toBe(true)
    const geometry = new THREE.PlaneGeometry()
    const stack = new PostProcessStack(geometry)
    try {
      const post = stack.plan(features.postFx, true, true, 'live', 'high', 1, 1, 1)
      expect(post.aoSamples > 0).toBe(key === 'ao')
      expect(post.bloom > 0).toBe(key === 'bloom')
      expect(post.glow).toBe(key === 'bloom')
      expect(post.dof).toBe(key === 'dof')
      expect(post.volume).toBe(key === 'volumetrics')
      expect(post.grade).toBe(key === 'colorGrading')
    } finally { stack.dispose(); geometry.dispose() }
  })

  it('limits sampling across masked floors, orthographic views, and hardware fallbacks without changing the preference', () => {
    const governor = new QualityGovernor()
    const resolve = (constraints: Partial<RenderConstraints>) =>
      governor.resolve(RENDER_PRESETS.high, { ...viewport, ...constraints })
    const masked = resolve({ masked: true })
    expect(masked).toMatchObject({ postFx: { ao: false, bloom: false, dof: false }, waterOptics: 'flat' })
    expect(Object.isFrozen(masked.postFx)).toBe(true)
    expect(resolve({ orthographic: true }).postFx.dof).toBe(false)
    const fallback = resolve({ mediumSupported: false, hdrSupported: false, stacked: true })
    expect(fallback).toMatchObject({ postFx: RENDER_PRESETS.draft.postFx, worldMedium: 'simple', waterOptics: 'flat' })
    expect(planRenderFrame(fallback, true).directForward).toBe(true)
    expect(resolve({})).toEqual(RENDER_PRESETS.high)
    expect(governor.resolve(RENDER_PRESETS.clay, { ...viewport, purpose: 'capture' }))
      .toEqual({ ...RENDER_PRESETS.high, motion: 'off' })
  })
})
