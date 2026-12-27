import { createExportRenderFeatures, type RenderFeatures } from '@sceneweave/core'
import { AdaptiveQuality } from './adaptive-quality.js'
import type { EffectFrame } from './effect-frame.js'

export type EffectiveRenderFeatures = RenderFeatures

export interface RenderConstraints {
  purpose: EffectFrame['purpose']
  orthographic: boolean
  masked: boolean
  stacked: boolean
  mediumSupported: boolean
  hdrSupported: boolean
}

/** Clamp user choices without mutating them. The adaptive controller only changes
 * sampling budgets and pixel density, never the user's enabled effects. */
export class QualityGovernor extends AdaptiveQuality {
  private previous?: { requested: RenderFeatures; key: number; result: RenderFeatures }

  resolve(requested: RenderFeatures, c: RenderConstraints): EffectiveRenderFeatures {
    if (c.purpose !== 'viewport') requested = createExportRenderFeatures()
    const key = Number(c.masked) + 2 * Number(c.orthographic) + 4 * Number(c.stacked)
      + 8 * Number(c.mediumSupported) + 16 * Number(c.hdrSupported)
    if (this.previous?.requested === requested && this.previous.key === key) return this.previous.result
    const post = requested.postFx
    const sample = !c.masked
    const result: RenderFeatures = Object.freeze({
      ...requested,
      worldMedium: requested.worldMedium === 'full' && !c.mediumSupported ? 'simple' : requested.worldMedium,
      waterOptics: sample && !c.stacked ? requested.waterOptics : 'flat',
      postFx: Object.freeze({
        ao: post.ao && sample && c.hdrSupported,
        bloom: post.bloom && sample && c.hdrSupported,
        dof: post.dof && sample && !c.orthographic && c.hdrSupported,
        volumetrics: post.volumetrics && c.hdrSupported,
        colorGrading: post.colorGrading && c.hdrSupported,
      }),
    })
    this.previous = { requested, key, result }
    return result
  }
}

export function lightingBudget(features: RenderFeatures) {
  const { localLights, shadows } = features
  return {
    pointLights: localLights === 'full' ? 24 : localLights === 'low' ? 12 : 0,
    localLights: localLights === 'full' ? 32 as const : localLights === 'low' ? 16 as const : 0 as const,
    shadowSize: shadows === 'high' ? 2048 : shadows === 'low' ? 1024 : 0,
  }
}
