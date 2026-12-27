import type { RenderFeatures } from '@sceneweave/core'
import type * as THREE from 'three'
import { ReflectionPass } from './reflection.js'
import { RefractionPass } from './refraction.js'
import { SceneVisualPass } from './volumetric-fog.js'

export function isDirectForwardEligible(features: RenderFeatures, spatial: boolean) {
  return !features.clay && !(spatial && features.worldMedium === 'full')
    && !Object.values(features.postFx).some(Boolean)
}

/** The display path and the off-screen water captures are independent. */
export function planRenderFrame(features: RenderFeatures, spatial: boolean) {
  const medium = spatial && features.worldMedium === 'full' && !features.clay
  const directForward = isDirectForwardEligible(features, spatial)
  return {
    path: features.clay ? 'clay' : directForward ? 'directForward' : 'composedHDR',
    directForward, medium, shadows: features.shadows !== 'off',
    reflection: !features.clay && features.waterOptics === 'full',
    refraction: !features.clay && features.waterOptics !== 'flat',
    composed: !features.clay && !directForward,
  } as const
}

export type RenderFramePlan = ReturnType<typeof planRenderFrame>

/** One set of bindings per renderer. Keep uniform identities across display
 * transitions, but never keep a dormant framebuffer or stale capture bound. */
export class RenderPipeline {
  readonly captureScope = {}
  readonly reflection = new ReflectionPass()
  readonly refraction = new RefractionPass()
  private visuals?: SceneVisualPass
  private active = false
  get pass() { return this.active ? this.visuals : undefined }
  set pass(next: SceneVisualPass | undefined) {
    if (next !== this.visuals) this.visuals?.dispose()
    this.visuals = next
    this.active = !!next
  }

  configure(renderer: THREE.WebGLRenderer, plan: RenderFramePlan, features: RenderFeatures) {
    if (!plan.reflection) this.reflection.release()
    if (!plan.refraction || plan.medium) this.refraction.release()
    if (plan.composed) {
      this.visuals ??= new SceneVisualPass(renderer, this.captureScope)
      this.visuals.applyFeatures(features, plan.medium)
    } else if (this.active) this.visuals?.releaseTargets()
    this.active = plan.composed
  }

  get targetBytes() {
    return (this.visuals?.targetBytes ?? 0) + this.refraction.targetBytes + this.reflection.targetBytes
  }

  dispose() {
    this.pass = undefined
    this.refraction.release()
    this.reflection.release()
  }
}
