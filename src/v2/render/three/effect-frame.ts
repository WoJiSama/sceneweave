import type { ThreeQuality } from './prop-adapter.js'

/** Shared decisions for one presented frame. CSS pixels drive distance detail,
 * physical pixels drive render targets. No part of this state is persisted. */
export interface EffectFrame {
  readonly quality: ThreeQuality
  readonly fast: boolean
  readonly purpose: 'viewport' | 'capture' | 'export'
  readonly generation: number
  readonly allowNeighbourSamples: boolean
  readonly allowReflection: boolean
  readonly elapsed: number
  readonly heightPx: number
  readonly widthPx: number
}

export interface RenderEffectMetrics {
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

  ratio(quality: ThreeQuality, deviceRatio: number, fast: boolean) {
    const target = Math.min(deviceRatio || 1, quality === 'high' ? 2 : 1)
    return fast ? Math.min(.9, target * .78) : target
  }
}
