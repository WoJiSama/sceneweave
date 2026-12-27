import type { ThreeQuality } from './prop-adapter.js'
import type { RenderFeatures, RenderPresetId } from '@sceneweave/core'

/** Shared decisions for one presented frame. CSS pixels drive distance detail,
 * physical pixels drive render targets. No part of this state is persisted. */
export interface EffectFrame {
  readonly features?: RenderFeatures
  readonly quality: ThreeQuality
  readonly fast: boolean
  /** Density for secondary outdoor details only. Structural geometry and
   * all authored surfaces, picking, occlusion and export remain unchanged. */
  readonly detailScale?: number
  readonly purpose: 'viewport' | 'capture' | 'export'
  readonly generation: number
  readonly allowNeighbourSamples: boolean
  readonly allowReflection: boolean
  readonly elapsed: number
  readonly heightPx: number
  readonly widthPx: number
}

export interface StartupTiming {
  /** Model requests overlap the other intervals. All durations include cooperative yields. */
  modelsMs: number
  mountMs: number
  installMs: number
  warmupMs: number
  firstFrameMs: number
  /** Progressive viewports expose these two boundaries explicitly. */
  interactiveMs?: number
  completeMs?: number
}

interface DrawCount { calls: number; triangles: number }

export interface RenderEffectMetrics {
  features?: RenderFeatures
  preset?: RenderPresetId
  directForward?: boolean
  planTargetBytes?: number
  shadowBytes?: number
  rockPbrGpuBytes?: number
  pendingResources?: number
  profileTiming?: { responseMs: number; firstFrameMs?: number; completeMs?: number }
  /** Three owns physical transmission targets. They are outside targetBytes. */
  transmissionAllowed?: boolean
  composition?: import('@sceneweave/core').FloorCompositionV2
  passes?: Record<'shadow' | 'reflection' | 'refraction' | 'scene' | 'transparent' | 'composite', DrawCount>
  performance?: { automatic: boolean; level: number; changes: number; p95Ms: number; p99Ms: number
    frameBudgetMs?: number; sampledFrames?: number; slowFrames?: number
    installations: number; floorActivations: number; viewpointChanges: number; startup?: StartupTiming
    bufferWidth: number; bufferHeight: number; setupMs: number; detailScale: number; medium: boolean; bubbles: number;
    sunShadowReuses: number; sunShadowSize: number; mirrorBytes: number }
  fast: boolean
  activeLocalLights: number
  reflectionDraws: number
  aoSamples: number
  tileInstances: number
  clippedTiles: number
  nearBuildings: number
  treesWithLeaves: number
  particles: number
  staticCaptureCount: number
  staticReuseCount: number
  targetBytes: number
  aoWidth?: number
  aoHeight?: number
  portalCount?: number
  skyVisBakeMs?: number
  a4Bytes?: number
}

export function effectPermissions(audience: 'gm' | 'player', masked: boolean, stacked: boolean, fast: boolean,
  debug: boolean) {
  const allowNeighbourSamples = !debug && !fast && (audience === 'gm' || !masked)
  return { allowNeighbourSamples, allowReflection: allowNeighbourSamples && !stacked }
}

/** The short tail covers wheel bursts, inertia and missing pointerup events.
 * A single click never lowers the resolution. */
export class InteractiveQuality {
  private until = -Infinity

  motion(elapsed: number) { this.until = elapsed + .14 }
  finish() { this.until = -Infinity }
  fast(elapsed: number) { return elapsed < this.until }

  ratio(quality: ThreeQuality, deviceRatio: number, fast: boolean, cap = quality === 'high' ? 2 : 1) {
    const target = Math.min(deviceRatio || 1, cap)
    return fast ? Math.min(.9, target * .78) : target
  }
}
