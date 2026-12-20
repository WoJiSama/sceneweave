import { resolveVisuals, type EnvironmentV2, type TimeOfDay } from '@sceneweave/core'

export const timeAnchors: Record<TimeOfDay, [minute: number, azimuth: number, elevation: number]> = {
  dawn: [360, 300, 21], noon: [720, 233, 58], dusk: [1080, 64, 22], night: [1320, 135, 42],
}

const periods: TimeOfDay[] = ['dawn', 'noon', 'dusk', 'night']

/** Keep an older map's explicit angles until its clock is first scrubbed. */
export function daylightTime(env: EnvironmentV2, minute: number) {
  if (minute < 0) return { from: env.timeOfDay, to: env.timeOfDay, t: 0, azimuth: env.sunAzimuthDeg,
    elevation: env.sunElevationDeg > 0 ? env.sunElevationDeg : 42 }
  const i = periods.findLastIndex(key => minute >= timeAnchors[key][0])
  const from = periods[i < 0 ? 3 : i], to = periods[(i + 1) % 4]
  const [a, az, el] = timeAnchors[from], [b, nextAz, nextEl] = timeAnchors[to]
  const fraction = ((minute - a + 1440) % 1440) / ((b - a + 1440) % 1440)
  const t = fraction * fraction * (3 - 2 * fraction)
  const dip = from === 'dusk' || to === 'dawn' ? 16 * Math.sin(t * Math.PI) : 0
  return { from, to, t, azimuth: az + (nextAz - az) * t, elevation: el + (nextEl - el) * t - dip }
}

/** Formats with four named periods use the nearer lighting stop. Keep the
 * authored period and custom angles intact for bypass and undo. */
export function mapClock(environment: EnvironmentV2) {
  const { light } = resolveVisuals(environment)
  const clock = daylightTime(environment, light.minute)
  return { ...clock, light, minute: light.minute, period: clock.t < 0.5 ? clock.from : clock.to }
}

export function windowLights(view: Pick<import('@sceneweave/core').WorldViewV2, 'walls'>) {
  return view.walls.flatMap(wall => {
    const dx = wall.endMm.x - wall.startMm.x, dy = wall.endMm.y - wall.startMm.y
    const len = Math.hypot(dx, dy)
    if (!len || wall.roomIds.length > 1) return []
    return wall.openings.filter(o => o.kind === 'window' && (!o.secret || o.revealed)).map(o => ({
      openingId: o.id,
      positionMm: { x: Math.round(wall.startMm.x + dx * o.centerOffsetMm / len), y: Math.round(wall.startMm.y + dy * o.centerOffsetMm / len) },
      elevationMm: wall.elevationMm + o.sillMm + Math.round(o.heightMm * 0.4),
      radiusMm: Math.round(Math.min(3300, Math.max(1600, o.widthMm * 2.3))),
    }))
  })
}
