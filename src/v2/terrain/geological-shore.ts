import { createGroundSamplerMm, type WorldViewV2 } from '@sceneweave/core'
import { createFluidField } from './fluid.js'
import { clamp01, difference, mix, segmentBounds, spatialIndex } from './fluid-geometry.js'

type GroundSampler = ReturnType<typeof createGroundSamplerMm>

/** Keep the waterline aligned with an oblique bank between grid stations.
 * A uniform cross-slope through the waterline interpolates signed distance,
 * whereas sampling a height discontinuity turns every cell into a notch. */
export function gradeGeologicalShore(view: WorldViewV2, sample: GroundSampler) {
  const terrainAreas = view.terrainAreas.filter(area => area.kind !== 'water')
  if (terrainAreas.length === view.terrainAreas.length) return
  const { areas, profile } = createFluidField(view)
  const shores = areas.flatMap(area => {
    const body = profile(area)
    if (!body || body.settings.liquid !== 'water') return []
    return body.boundaries.filter(segment => segment.visible)
      .map(segment => ({ segment, area, level: body.surfaceElevationMm }))
  })
  if (!shores.some(({ segment }) => segment.kind === 'shore' && !segment.hard)) return
  const dry = createGroundSamplerMm({ ...view, terrainAreas, derivedRelations: undefined })
  const index = spatialIndex(shores, ({ segment }) => segmentBounds(segment.startMm, segment.endMm))
  const { width, height } = view.boundsMm
  const reachMm = Math.max(view.floor.heightfield?.cellSizeMm ?? 500, Math.ceil(Math.max(width, height) / 256))
  type Point = Parameters<GroundSampler>[0]
  function nearestBank(point: Point) {
    const nearest = index.nearest(point, shore => {
      const { segment } = shore
      const offset = difference(point, segment.startMm)
      const t = clamp01((-offset.x * segment.outward.y + offset.y * segment.outward.x) / segment.lengthMm)
      const bank = { x: mix(segment.startMm.x, segment.endMm.x, t), y: mix(segment.startMm.y, segment.endMm.y, t) }
      const delta = difference(point, bank)
      return { shore, bank, separationMm: Math.hypot(delta.x, delta.y) }
    }, reachMm * 1.5)
    if (nearest?.shore.segment.kind === 'shore' && !nearest.shore.segment.hard) return nearest
  }
  function shoreGrade({ shore: { area, level }, bank }: NonNullable<ReturnType<typeof nearestBank>>) {
    const bankRise = dry(bank) - level
    const depth = level - area.elevationMm
    if (bankRise > 0 && depth > 0 && bankRise <= depth * 2) return Math.min(bankRise, depth) / reachMm
    return 0
  }
  function ground(point: Point) {
    const elevation = sample(point)
    const nearest = nearestBank(point)
    if (!nearest || nearest.separationMm >= reachMm) return elevation
    const { shore: { area, level }, separationMm } = nearest
    const owner = sample.areaAt(point)
    if ((owner?.kind === 'water' && owner.id !== area.id) || sample.roomAt(point)) return elevation
    const grade = shoreGrade(nearest)
    if (!grade) return elevation
    const inside = owner?.id === area.id
    const target = level + (inside ? -1 : 1) * separationMm * grade
    return Math.round(mix(target, elevation, clamp01(2 * (separationMm / reachMm - 0.5))))
  }
  const levels = new Map(shores.filter(({ segment }) => segment.kind === 'shore' && !segment.hard)
    .map(({ area, level }) => [area.id, level]))
  function groundFinish(point: Point, areaId: string | undefined, highestMm: number) {
    if (!areaId) return areaId
    const level = levels.get(areaId)
    if (level === undefined || highestMm <= level) return areaId
    const nearest = nearestBank(point)
    if (nearest?.shore.area.id !== areaId || !shoreGrade(nearest)) return areaId
    return dry.areaAt(point)?.id
  }
  return { ground, groundFinish }
}
