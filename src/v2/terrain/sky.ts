import type { EnvironmentV2, resolveVisuals } from '@sceneweave/core'
import { daylightTime } from './clock.js'
import { naturalNoise } from './natural-noise.js'

/** World axes are east, up and south. A negative sun altitude uses a high
 * moon over the authored azimuth, including on a plan with no theme loaded. */
export function mapLight(environment: EnvironmentV2, light: ReturnType<typeof resolveVisuals>['light']) {
  const clock = daylightTime(environment, light.minute)
  const azimuth = (clock.azimuth + light.azimuth) * Math.PI / 180
  const altitude = clock.elevation
  const night = (clock.from === 'night' ? 1 - clock.t : 0) + (clock.to === 'night' ? clock.t : 0)
  const elevation = Math.max(0.04, Math.min(1.54, (altitude + light.elevation) * Math.PI / 180))
  const dx = Math.sin(azimuth), dz = -Math.cos(azimuth)
  const horizontal = Math.cos(elevation)
  return {
    azimuthDeg: clock.azimuth + light.azimuth, elevationDeg: elevation * 180 / Math.PI,
    x: dx * horizontal, y: Math.sin(elevation), z: dz * horizontal,
    shadowX: -dx, shadowY: -dz, length: 1 / Math.tan(elevation),
    opacity: light.shadow / 100 * Math.min(1.15, light.sun / 100) * (1 - night * 0.5),
  }
}

export const cloudSize = 1024
export const cloudSpanMm = 768000
let density: Uint8Array | undefined

// Wrap the noise lattice itself, so the largest shapes cross the tile seam.
// Interpolate rows from the knots instead of hashing every output texel.
function addCloudLayer(field: Float32Array, period: number, weight: number) {
  const knots = new Float32Array(period * period)
  for (let i = 0; i < knots.length; i++) knots[i] = naturalNoise(i % period, Math.floor(i / period), 1343 + period)
  const row = new Float32Array(period + 1)
  const index = new Uint16Array(cloudSize)
  const blend = new Float32Array(cloudSize)
  for (let i = 0; i < cloudSize; i++) {
    const u = i * period / cloudSize
    index[i] = Math.floor(u)
    const t = u - index[i]
    blend[i] = t * t * (3 - 2 * t)
  }
  for (let y = 0; y < cloudSize; y++) {
    const a = index[y] * period, b = (index[y] + 1) % period * period
    for (let i = 0; i < period; i++) row[i] = knots[a + i] + blend[y] * (knots[b + i] - knots[a + i])
    row[period] = row[0]
    for (let x = 0; x < cloudSize; x++) {
      const i = index[x]
      field[y * cloudSize + x] += weight * (row[i] + blend[x] * (row[i + 1] - row[i]))
    }
  }
}

/** Shared world-space light and shade from broad fronts down to metre-scale gaps. */
export function cloudDensity() {
  if (!density) {
    const field = new Float32Array(cloudSize ** 2)
    addCloudLayer(field, 7, 0.25)
    addCloudLayer(field, 19, 0.18)
    addCloudLayer(field, 60, 0.34)
    addCloudLayer(field, 132, 0.16)
    addCloudLayer(field, 324, 0.07)
    density = new Uint8Array(field.length)
    // Put a cloud edge near the world origin. Even a 12 m room or a small
    // outdoor floor sees both light and shade without a camera-relative offset.
    for (let y = 0; y < cloudSize; y++) {
      const row = ((y + 144) % cloudSize) * cloudSize
      for (let x = 0; x < cloudSize; x++) {
        const value = field[row + (x + 616) % cloudSize]
        const t = Math.min(1, Math.max(0, (value - 0.37) / 0.26))
        density[y * cloudSize + x] = Math.round(255 * t * t * (3 - 2 * t))
      }
    }
  }
  return density.slice()
}

export function cloudOffset(grassAngle: number | undefined, settings: ReturnType<typeof resolveVisuals>, seconds: number) {
  const angle = ((grassAngle ?? -26) + settings.wind.angle) * Math.PI / 180
  const travel = settings.air.drift * 14 * seconds
  return { x: Math.round(Math.cos(angle) * travel) % cloudSpanMm, y: Math.round(Math.sin(angle) * travel) % cloudSpanMm }
}
