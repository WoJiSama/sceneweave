import type { DirectionalLightShadow } from 'three'

/** Runtime-only. The authored world, collision data, masks and export pixels
 * never depend on this governor. Windows measure presented frames, including
 * GPU back pressure, without a synchronous readback or a renderer fingerprint. */
const steps = [
  // Mirror coverage is a fraction of the viewport. Refresh intervals apply
  // only to animation, never to an edit, a new audience or a new projection.
  { ratio: 1, detail: 1, pixelCap: 4_000_000, sun: 2048, sunMs: 42, mirrorArea: .002, mirrorMs: 80, ao: 18, tiles: 40_000 },
  { ratio: .9, detail: .85, pixelCap: 2_700_000, sun: 2048, sunMs: 58, mirrorArea: .005, mirrorMs: 112, ao: 16, tiles: 28_000 },
  { ratio: .8, detail: .7, pixelCap: 1_850_000, sun: 1536, sunMs: 80, mirrorArea: .015, mirrorMs: 166, ao: 12, tiles: 14_000 },
  { ratio: .72, detail: .55, pixelCap: 1_350_000, sun: 1024, sunMs: 110, mirrorArea: .045, mirrorMs: 250, ao: 6, tiles: 4_000 },
  { ratio: .64, detail: .4, pixelCap: 960_000, sun: 768, sunMs: 150, mirrorArea: Infinity, mirrorMs: 0, ao: 0, tiles: 0 },
] as const

const defaultFrameMs = 1000 / 60

export function passBudget(detail = 1) {
  return steps.find(step => detail >= step.detail) ?? steps[steps.length - 1]
}

/** Keep the user's fixed setting as the upper bound. Three r187 resizes the
 * existing depth target on its next shadow draw without remounting the map. */
export function applySunShadowBudget(shadow: DirectionalLightShadow, maximum: number, detail = 1) {
  const size = Math.min(maximum, passBudget(detail).sun)
  if (size === shadow.mapSize.x && size === shadow.mapSize.y) return
  shadow.mapSize.set(size, size)
  shadow.needsUpdate = true
}

export class AdaptiveQuality {
  private frames: number[] = []
  private frameBudgetMs = defaultFrameMs
  private candidateMs = 0
  private missingCadence = 0
  private sampledFrames = 0
  private slowFrames = 0
  private duration = 0
  private late = 0
  private spare = 0
  private readonly recovery: { ms: number; count: number; aboveMedianLimit: number; aboveP95Limit: number }[] = []
  private cooldown = 0
  private enabled = false
  private index = 0
  private warmup = 0
  private previousFailure = -1
  private retry = 0
  private p95 = 0
  private p99 = 0
  private switches = 0

  setAutomatic(enabled: boolean) {
    if (this.enabled === enabled) return false
    this.enabled = enabled
    this.index = this.switches = 0
    this.previousFailure = -1
    this.retry = this.p95 = this.p99 = 0
    this.resetSample()
    return true
  }

  resetSample() {
    this.frames.length = this.duration = this.late = this.spare = 0
    this.candidateMs = this.missingCadence = this.sampledFrames = this.slowFrames = 0
    this.frameBudgetMs = defaultFrameMs
    this.p95 = this.p99 = 0
    this.recovery.length = 0
    this.warmup = 500
    this.cooldown = 0
  }

  sample(gap: number, ignore = false): boolean {
    if (ignore || !Number.isFinite(gap) || gap <= 0 || gap >= 1000) {
      this.frames.length = this.duration = this.late = this.spare = 0
      this.candidateMs = this.missingCadence = 0
      this.recovery.length = 0
      return false
    }
    if (this.warmup > 0) {
      this.warmup -= gap
      return false
    }
    this.cooldown = Math.max(0, this.cooldown - gap)
    this.retry = Math.max(0, this.retry - gap)
    this.frames.push(gap)
    this.duration += gap
    if (this.duration < 500 || this.frames.length < 5) return false
    const frames = this.frames.sort((a, b) => a - b)
    const percentile = (q: number) => frames[Math.ceil(frames.length * q) - 1]
    const time = this.duration
    this.p95 = percentile(.95)
    this.p99 = percentile(.99)
    this.observeCadence(frames, percentile(.2))
    const scale = this.frameBudgetMs / defaultFrameMs
    this.sampledFrames = frames.length
    this.slowFrames = 0
    for (const ms of frames) if (ms > 20 * scale) this.slowFrames++
    const p80 = percentile(.8), median = percentile(.5)
    // One pipeline compilation or a single save hiccup is not a trend.
    const slow = p80 > 23 * scale || median > 20 * scale
    const recover = this.enabled && !this.cooldown && !this.retry && this.index > 0
      && this.hasHeadroom(frames, time, scale) && !slow
    this.frames.length = this.duration = 0
    if (!this.enabled || this.cooldown) return false
    this.late = slow ? this.late + time : 0
    if (this.late >= 2000 && this.index < steps.length - 1) {
      if (this.previousFailure === this.index) this.retry = 60_000
      this.previousFailure = this.index++
    } else if (recover) this.index--
    else return false
    this.late = this.spare = 0
    this.recovery.length = 0
    this.cooldown = 2000
    this.switches++
    return true
  }

  /** Require a repeatable cluster of fast RAF intervals in two successive
   * windows. A few unusually early callbacks must not change a 60 Hz budget.
   * Forget an absent cadence before downgrading on a slower display. */
  private observeCadence(frames: number[], fast: number) {
    const previous = this.frameBudgetMs
    if (previous < defaultFrameMs) {
      const observed = frames.some(ms => Math.abs(ms - previous) < previous * .08)
      this.missingCadence = observed ? 0 : this.missingCadence + 1
      if (this.missingCadence >= 3) this.frameBudgetMs = defaultFrameMs
    }
    let count = 0, total = 0
    if (fast >= 2.5 && fast <= 14) {
      for (const ms of frames) {
        if (Math.abs(ms - fast) > fast * .06) continue
        total += ms
        count++
      }
    }
    const candidate = count >= frames.length * .25 ? total / count : 0
    if (candidate && Math.abs(candidate - this.candidateMs) <= candidate * .05 &&
      Math.abs(candidate - previous) > previous * .08) this.frameBudgetMs = (candidate + this.candidateMs) / 2
    this.candidateMs = candidate
    if (previous !== this.frameBudgetMs) {
      this.missingCadence = this.late = this.spare = 0
      this.recovery.length = 0
    }
  }

  /** Leave the same fraction of the frame for the compositor at high refresh. */
  get workBudgetMs() { return 14 * (this.frameBudgetMs / defaultFrameMs) }

  /** Apply the same p50 / p95 limits to the complete trailing 8 s. At 60 Hz
   * two dropped frames can distort the p95 of a single half-second bucket. */
  private hasHeadroom(frames: number[], ms: number, scale: number) {
    let aboveMedianLimit = 0, aboveP95Limit = 0
    for (const gap of frames) {
      if (gap > 17 * scale) aboveMedianLimit++
      if (gap > 18 * scale) aboveP95Limit++
    }
    this.recovery.push({ ms, count: frames.length, aboveMedianLimit, aboveP95Limit })
    this.spare += ms
    if (this.spare < 8000) return false
    while (this.spare - this.recovery[0].ms >= 8000) this.spare -= this.recovery.shift()!.ms
    let count = 0
    aboveMedianLimit = aboveP95Limit = 0
    for (const bucket of this.recovery) {
      count += bucket.count
      aboveMedianLimit += bucket.aboveMedianLimit
      aboveP95Limit += bucket.aboveP95Limit
    }
    return aboveMedianLimit * 2 <= count && aboveP95Limit * 20 <= count
  }

  get detail() { return this.enabled ? steps[this.index].detail : 1 }

  ratio(base: number, width: number, height: number) {
    if (!this.enabled) return base
    const step = steps[this.index]
    const cap = Math.sqrt(step.pixelCap / Math.max(1, width * height))
    return Math.min(base, cap, Math.max(.5, base * step.ratio))
  }

  metrics() {
    return { automatic: this.enabled, detailScale: this.detail, level: this.index, changes: this.switches, p95Ms: this.p95, p99Ms: this.p99,
      frameBudgetMs: this.frameBudgetMs, sampledFrames: this.sampledFrames, slowFrames: this.slowFrames }
  }
}
