import { cleanPointsMm, roundPointMm } from './drawing.js'
import type { PointMm } from './world.js'

export interface LinearStrokeFrameOptions {
  /** Maximum perpendicular offset jitter in millimetres (deterministic when seeded). */
  jitterMm?: number
  /** Maximum rotation angle jitter in degrees (deterministic when seeded). */
  angleJitterDeg?: number
  /** Seed for deterministic jitter (uint32). */
  seed?: number
  /** Maximum number of sampled frames to emit. */
  maxCount?: number
}

export interface LinearStrokeFrame {
  positionMm: PointMm
  rotationDeg: number
  index: number
}

const DEFAULT_MAX_COUNT = 256
const EPSILON = 1e-6

function mulberry32(seed: number): () => number {
  if (!Number.isFinite(seed)) throw new RangeError('Expected a finite seed')
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let bits = Math.imul(state ^ (state >>> 15), state | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

function normalizeAngleDeg(deg: number): number {
  const normalized = ((deg % 360) + 360) % 360
  const rounded = Math.round(normalized * 1000) / 1000
  return rounded >= 360 ? 0 : rounded + 0
}

/**
 * Sample integer-millimetre placement frames along a polyline at exact arc-length intervals.
 * Each frame carries its segment tangent rotation in degrees and sequential index.
 */
export function sampleLinearStrokeFrames(
  pointsMm: readonly PointMm[],
  spacingMm: number,
  options?: LinearStrokeFrameOptions,
): LinearStrokeFrame[] {
  if (!Number.isFinite(spacingMm) || spacingMm <= 0) {
    throw new RangeError('Expected a positive, finite spacing in millimetres')
  }
  const maxCount = options?.maxCount ?? DEFAULT_MAX_COUNT
  if (!Number.isSafeInteger(maxCount) || maxCount < 0) {
    throw new RangeError('Expected a non-negative integer maxCount')
  }
  const jitterMm = options?.jitterMm ?? 0
  const angleJitterDeg = options?.angleJitterDeg ?? 0
  if (!Number.isFinite(jitterMm) || jitterMm < 0) {
    throw new RangeError('Expected a finite, non-negative jitterMm')
  }
  if (!Number.isFinite(angleJitterDeg) || angleJitterDeg < 0) {
    throw new RangeError('Expected a finite, non-negative angleJitterDeg')
  }

  const line = cleanPointsMm(pointsMm, false)
  if (!line.length || maxCount === 0) return []

  const hasJitter = jitterMm > 0 || angleJitterDeg > 0
  const random = hasJitter ? mulberry32(options?.seed ?? 0) : null

  if (line.length === 1) {
    const angleOffset = random && angleJitterDeg > 0 ? (random() * 2 - 1) * angleJitterDeg : 0
    return [{
      positionMm: line[0],
      rotationDeg: normalizeAngleDeg(angleOffset),
      index: 0,
    }]
  }

  const cumulative: number[] = [0]
  for (let i = 1; i < line.length; i++) {
    const dx = line[i].x - line[i - 1].x
    const dy = line[i].y - line[i - 1].y
    cumulative.push(cumulative[i - 1] + Math.hypot(dx, dy))
  }
  const totalLength = cumulative[cumulative.length - 1]
  if (totalLength <= EPSILON) {
    const angleOffset = random && angleJitterDeg > 0 ? (random() * 2 - 1) * angleJitterDeg : 0
    return [{
      positionMm: line[0],
      rotationDeg: normalizeAngleDeg(angleOffset),
      index: 0,
    }]
  }

  const frames: LinearStrokeFrame[] = []
  let segIndex = 0
  for (let index = 0; index < maxCount; index++) {
    const dist = index * spacingMm
    if (dist > totalLength + EPSILON) break
    const clampedDist = Math.min(dist, totalLength)
    while (segIndex < cumulative.length - 2 && clampedDist > cumulative[segIndex + 1] + EPSILON) {
      segIndex++
    }
    const a = line[segIndex]
    const b = line[segIndex + 1]
    const segStart = cumulative[segIndex]
    const segLen = cumulative[segIndex + 1] - segStart
    const t = segLen > EPSILON ? Math.max(0, Math.min(1, (clampedDist - segStart) / segLen)) : 0
    const ux = segLen > EPSILON ? (b.x - a.x) / segLen : 1
    const uy = segLen > EPSILON ? (b.y - a.y) / segLen : 0

    let x = a.x + (b.x - a.x) * t
    let y = a.y + (b.y - a.y) * t
    if (random && jitterMm > 0) {
      const lateral = (random() * 2 - 1) * jitterMm
      x += -uy * lateral
      y += ux * lateral
    }
    let rotationDeg = Math.atan2(uy, ux) * 180 / Math.PI
    if (random && angleJitterDeg > 0) {
      rotationDeg += (random() * 2 - 1) * angleJitterDeg
    }

    frames.push({
      positionMm: roundPointMm({ x, y }),
      rotationDeg: normalizeAngleDeg(rotationDeg),
      index,
    })
  }

  return frames
}
