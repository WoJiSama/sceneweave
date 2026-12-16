import type { ArtStyle2D, NaturalGrassV2 } from '@sceneweave/core'
import { grassBend, grassPhase, naturalNoise, type groundWind } from '@sceneweave/terrain'

export interface GrassTuft {
  x: number
  y: number
  height: number
  lean: number
  variation: number
}

// Jitter in world space, independently of the viewport, the tile cache and time.
export function addGrassTuft(tufts: GrassTuft[], x: number, y: number, step: number, seed: number,
  cover: number, grass: NaturalGrassV2) {
  const cell = Math.max(256, step)
  const left = Math.floor(x / cell) * cell, top = Math.floor(y / cell) * cell
  const center = step === cell ? cell / 2 : (cell + step) / 2
  if (x - left !== center || y - top !== center || cover < 0.05) return
  let hash = Math.imul(left / cell, 0x1f123bb5) ^ Math.imul(top / cell, 0x5f356495) ^ Math.imul(seed, 0x6c8e9cf5)
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d)
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b)
  hash ^= hash >>> 16
  const colony = naturalNoise(left / 880, top / 880, seed + 77)
  const density = cover * grass.density * Math.max(0.05, 1 + grass.clumping * (colony - 0.5) * 4.5)
  if ((hash & 255) >= density * 134) return
  const variation = (hash >>> 24) / 255
  const jitter = Math.min(0.88 * cell, 330)
  tufts.push({
    x: Math.round(left + cell / 2 + jitter * (((hash >>> 8) & 255) / 255 - 0.5)),
    y: Math.round(top + cell / 2 + jitter * (((hash >>> 16) & 255) / 255 - 0.5)),
    height: (0.43 + 0.64 * variation + 0.33 * colony) * Math.min(460, grass.heightMm) * (0.68 + 0.32 * cover),
    lean: ((hash >>> 4) % 471 / 470 - 0.5) * 1.36, variation,
  })
}

/** Project a few tapered leaves per patch. Roots stay planted even under strong gusts. */
export function grassPainter(tufts: GrassTuft[], grass: NaturalGrassV2, style: ArtStyle2D, pixel: number,
  local?: import('@sceneweave/terrain').LocalEnvironment) {
  const exposed = local && tufts.map(t => 1 - local.shelter(t.x, t.y))
  const phases = new Float32Array(tufts.length)
  const tips = new Float32Array(tufts.length * 2)
  let lastX = NaN, lastY = NaN
  const alpha = (style === 'original' ? 1 : style === 'tea' ? 0.52 : 0.71) * Math.min(1, 82 / pixel)
  const pen = Math.max(11, pixel * 0.78)
  return (ctx: CanvasRenderingContext2D, wind: ReturnType<typeof groundWind>, seconds: number) => {
    const changed = lastX !== wind.x || lastY !== wind.y
    lastX = wind.x
    lastY = wind.y
    ctx.save()
    ctx.lineCap = 'round'
    ctx.strokeStyle = grass.rootColor
    ctx.lineWidth = pen * 1.28
    ctx.globalAlpha = alpha * 0.56
    ctx.beginPath()
    for (let i = 0; i < tufts.length; i++) {
      const { x, y, lean, height, variation } = tufts[i]
      if (changed) phases[i] = grassPhase(x, y, wind)
      const bend = grassBend(phases[i], grass.gust, seconds) * grass.windStrength * (exposed?.[i] ?? 1)
      const dx = tips[2 * i] = height * (lean * 0.52 + wind.x * bend * 1.42)
      const dy = tips[2 * i + 1] = height * (-0.67 + wind.y * bend * 1.04)
      ctx.moveTo(x - height * 0.16, y)
      ctx.quadraticCurveTo(x + dx * 0.24, y - height * 0.38, x + dx, y + dy)
      ctx.moveTo(x, y)
      ctx.quadraticCurveTo(x + dx * 0.33, y + dy * 0.63, x + dx * 0.60 + height * (0.30 + variation * 0.35), y + dy * 0.56)
      if (pixel < 36 && variation > 0.31) {
        ctx.moveTo(x - height * 0.19, y + height * 0.07)
        ctx.quadraticCurveTo(x - height * 0.25 + dx * 0.52, y + dy * 0.50, x - height * 0.54 + dx * 0.79, y + dy * 0.84)
      }
    }
    ctx.stroke()
    ctx.strokeStyle = grass.tipColor
    ctx.lineWidth = pen
    ctx.globalAlpha = alpha * (0.46 + grass.sheen * 0.42)
    ctx.beginPath()
    for (let i = 0; i < tufts.length; i++) {
      const { x, y, height, variation } = tufts[i]
      const dx = tips[2 * i], dy = tips[2 * i + 1]
      ctx.moveTo(x, y - height * 0.14)
      ctx.quadraticCurveTo(x + dx * 0.24, y - height * 0.49, x + dx, y + dy - height * 0.22)
      if (variation > 0.45) {
        ctx.moveTo(x - height * 0.13, y)
        ctx.quadraticCurveTo(x - height * 0.21 + dx * 0.38, y + dy * 0.64, x + dx * 0.76 - height * 0.51, y + dy * 0.81)
      }
      if (pixel < 36 && variation > 0.25) {
        ctx.moveTo(x + height * 0.04, y)
        ctx.quadraticCurveTo(x + dx * 0.38, y + dy * 0.68, x + dx * 0.84 + height * 0.38, y + dy * 0.91)
      }
    }
    ctx.stroke()
    ctx.restore()
  }
}
