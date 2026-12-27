import type * as THREE from 'three'
import type { RenderFeatures } from '@sceneweave/core'
import { DualScaleAoPass, aoTaps } from './dual-scale-ao.js'
import { StaticFrameCache } from './static-frame.js'
import { WarmHighlights } from './warm-highlights.js'
import { warmA4Programs } from './a4-warmup.js'
import type { A4WarmupJob } from './a4-contract.js'
import type { ThreeQuality } from './prop-adapter.js'

/** Optional screen-space passes and their retained targets. The medium can
 * continue drawing against its own depth buffer with this stack disabled. */
export class PostProcessStack {
  readonly ao: DualScaleAoPass
  readonly highlights: WarmHighlights
  readonly cache: StaticFrameCache

  constructor(geometry: THREE.BufferGeometry) {
    this.ao = new DualScaleAoPass(geometry)
    this.highlights = new WarmHighlights(geometry)
    this.cache = new StaticFrameCache(geometry)
  }

  get bytes() { return this.highlights.bytes + this.cache.bytes + this.ao.bytes }

  warm(renderer: THREE.WebGLRenderer, jobs: A4WarmupJob[], hdr: boolean, fx?: RenderFeatures['postFx']) {
    if (hdr && fx?.ao !== false) jobs.push(this.ao.warmup)
    if (hdr && fx?.bloom !== false) jobs.push(this.highlights.warmup)
    return warmA4Programs(renderer, jobs) ?? Promise.resolve()
  }

  plan(fx: RenderFeatures['postFx'] | undefined, hdr: boolean, neighbours: boolean,
    phase: ReturnType<StaticFrameCache['step']>, quality: ThreeQuality, budget: number | undefined,
    ambientOcclusion: number | undefined, halo: number) {
    const taps = aoTaps(quality, budget)
    const aoSamples = fx?.ao !== false && hdr && phase !== 'reuse' && neighbours && ambientOcclusion
      ? taps[0] + taps[1] : 0
    const bloom = fx?.bloom !== false && hdr && neighbours ? halo : 0
    if (!aoSamples && phase === 'live') this.ao.release()
    if (!bloom) this.highlights.release()
    return {
      taps, aoSamples, bloom, volume: fx?.volumetrics !== false,
      grade: fx?.colorGrading !== false, glow: fx?.bloom !== false && neighbours,
      dof: fx?.dof !== false && neighbours,
    }
  }

  reset() {
    this.cache.invalidate(true)
    this.ao.release()
    this.highlights.release()
  }

  dispose() {
    this.cache.dispose()
    this.ao.dispose()
    this.highlights.dispose()
  }
}
