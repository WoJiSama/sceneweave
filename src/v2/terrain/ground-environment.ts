import type { NaturalGrassV2, PropV2, resolveVisuals, WeatherKind } from '@sceneweave/core'

type Wind = ReturnType<typeof resolveVisuals>['wind']

/** Plan Y is world Z in the perspective view. A northward breeze has a negative Y. */
export function groundWind(grass: NaturalGrassV2 | undefined, wind: Wind) {
  const angle = ((grass?.windAngleDeg ?? -26) + wind.angle) * Math.PI / 180
  const strength = wind.strength / 100
  return { x: Math.cos(angle) * strength, y: Math.sin(angle) * strength }
}

// Wave numbers are in radians per metre. Both views evaluate a travelling
// gust at a fixed world root, so moving a camera never moves the pattern.
export const grassWave = { frequency: 1.48, speed: 2.1, periodM: 4096 } as const

export function grassPhase(xMm: number, yMm: number, wind: { x: number; y: number }): number {
  const wrap = (mm: number) => {
    const m = mm / 1000
    return m - Math.floor(m / grassWave.periodM + 0.5) * grassWave.periodM
  }
  const length = Math.hypot(wind.x, wind.y)
  return length ? (wrap(xMm) * wind.x + wrap(yMm) * wind.y) * grassWave.frequency / length : 0
}

/** The centre blade of the same gust used in the grass vertex shader. */
export function grassBend(phase: number, gust: number, seconds: number): number {
  const p = phase - seconds * grassWave.speed
  const broad = 0.46 + 0.54 * Math.sin(p * 0.44 + Math.sin(p * 0.18) * 1.1)
  return 0.25 + Math.sin(p) * (0.32 + gust * 0.53 * broad) + broad * 0.36 * gust
}

/** Older pack trees may only have a category. Flat stamps and playing pieces stay put. */
export function isWindTree(prop: PropV2): boolean {
  if (prop.token || prop.sizeMm.height <= 0 || prop.volumeKind === 'flat') return false
  return prop.volumeKind === 'tree' || prop.category === 'pine-tree' || prop.category === 'broadleaf-tree'
    || prop.category === 'willow-tree' || prop.category === 'dead-tree'
}

/** Trunk angle in radians at full sway and unit wind. Taller trees respond later.
 * Sample the same gust as the grass with a short lag, independent of frame rate.
 * Limit the peak response so high winds do not lay the canopy on its side. */
export function treeBend(phase: number, seconds: number, heightMm: number, gust = 0.30): number {
  const lag = 0.12 + Math.min(0.28, heightMm / 20000)
  const pressure = grassBend(phase, gust, seconds - lag)
  return 0.058 * Math.tanh((pressure - 0.13) * 1.36)
}

/** A reversible film on exposed ground. Does not rewrite the floor or its paint. */
export function groundRain(weather: WeatherKind): number {
  return weather === 'rain' ? 0.68 : 0
}
