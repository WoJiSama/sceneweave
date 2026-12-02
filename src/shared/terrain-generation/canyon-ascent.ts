import { distanceToSegment, terrainPoints } from '../geometry/geometry.js'
import { straightRockStairRoute } from '../geometry/connection-route.js'
import { createSupportQuery } from '../geometry/support-sample.js'
import { reliefBounds, reliefGridPoint } from '../geometry/terrain-relief.js'
import { checkRouteOnValidScene } from '../geometry/terrain-travel.js'
import { isCanyonMaterial } from '../visual/canyon-detail-art.js'
import type { PointMm, SceneDocument, SurfaceStyle } from '../model/scene.js'
import type { ExecutionBudget } from '../budget/task-budget.js'
import { cloneJson } from '../validation/json.js'
import { smoothRange, type InlandLandform } from './inland-landform.js'
import { DETAILS, FLOOR, inlandPaint, terrainEntity } from './inland-surfaces.js'

const length = (a: PointMm, b: PointMm) => Math.hypot(b.x - a.x, b.y - a.y)
const point = (a: PointMm, b: PointMm, t: number) => ({ x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t) })
const ref = (id: string) => ({ kind: 'terrainArea' as const, id })

function firstBankCrossing(from: PointMm, to: PointMm, ring: PointMm[]) {
  let crossing = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], x = b.x - a.x, y = b.y - a.y
    const dx = to.x - from.x, dy = to.y - from.y, det = dx * y - dy * x
    if (!det) continue
    const u = ((a.x - from.x) * dy - (a.y - from.y) * dx) / det
    const t = ((a.x - from.x) * y - (a.y - from.y) * x) / det
    if (u >= 0 && u <= 1 && t > 0 && t < 1) crossing = Math.min(crossing, t)
  }
  return crossing
}

/** The two stair flights cross real support boundaries. Between them the footpath rests
 * on the exposed shelf. Store the branch on the existing road so it is recoverable after import. */
export function addCanyonAscent(scene: SceneDocument, form: InlandLandform, activity: { boundaryMm: PointMm[]; supportRef: { id: string } }, meter: ExecutionBudget) {
  const trail = scene.paths['terrain-east-trail'], base = scene.terrainAreas['terrain-east-trail-bench']
  const bluff = scene.terrainAreas['terrain-east-bluff'], cap = scene.terrainAreas[activity.supportRef.id]
  const crown = cap && terrainPoints(cap), shoulder = terrainPoints(bluff)
  if (!crown || cap.id !== 'terrain-high') return false
  const query = createSupportQuery(scene, FLOOR), goal = point(activity.boundaryMm[0], activity.boundaryMm[2], .5)
  const widthMm = Math.min(trail.widthMm, Math.round(1080 * Math.sqrt(form.scale)))
  const source = trail.centerlineMm
  const steps = ['terrain-east-bluff-steps', 'terrain-summit-steps']
  const rockRoute = (from: PointMm, to: PointMm, id: string, tread: number, style: SurfaceStyle) => {
    const route = straightRockStairRoute(from, to, id, tread)
    if (isCanyonMaterial(style.base.materialRef.id, 'stone')) route.renderProfile = 'naturalRockSteps10'
    return route
  }
  let bentAttempts = 0
  const tryRoute = (approach: PointMm, turn: PointMm | undefined, longFlight: boolean) => {
    const route = turn ? [approach, turn, goal] : [approach, goal]
    const firstLeg = length(approach, route[1]), lastLeg = turn ? length(turn, goal) : 0, span = firstLeg + lastLeg
    const first = firstBankCrossing(approach, route[1], shoulder) * firstLeg
    const second = turn ? firstLeg + firstBankCrossing(turn, goal, crown) * lastLeg : firstBankCrossing(approach, goal, crown) * span
    if (!Number.isFinite(second) || first < widthMm * .43 || second - first < widthMm * 1.40) return false
    const at = (d: number) => turn && d > firstLeg ? point(turn, goal, (d - firstLeg) / lastLeg) : point(approach, route[1], d / firstLeg)
    const landing = Math.min((longFlight ? 2700 : 1480) * form.scale, (second - first) * (longFlight ? .455 : .39))
    const turningClearance = widthMm * .67
    const lowerLanding = turn ? Math.min(landing, firstLeg - first - turningClearance) : landing
    const upperLanding = turn ? Math.min(landing, second - firstLeg - turningClearance) : landing
    if (turn && Math.min(lowerLanding, upperLanding) < widthMm * .58) return false
    const targets = [first - Math.min((longFlight ? 2000 : 1320) * form.scale, first * .91), first + lowerLanding,
      second - upperLanding, second + Math.min((longFlight ? 2900 : 1480) * form.scale, (span - second) * .77)].map(at)
    const ground = [base, bluff, bluff, cap]
    if (targets.some((p,i) => query.rootAt(p)?.id !== ground[i].id)) return false
    if (turn) bentAttempts++
    // Affixed landings meet the saved groundElevationMm. Grade the complete walking
    // width, including every grid vertex used to interpolate the two sides of a tread.
    const backups = [base, bluff, cap].map(area => {
      const grid = area.relief!, heights = grid.offsetsMm, bounds = reliefBounds(terrainPoints(area))
      const pitch = Math.hypot(bounds.width / (grid.columns - 1), bounds.height / (grid.rows - 1))
      const bed = widthMm * .64 + pitch
      grid.offsetsMm = heights.map((z,i) => {
        const site = reliefGridPoint(grid, bounds, i % grid.columns, Math.floor(i / grid.columns))
        const distance = turn ? Math.min(distanceToSegment(site, approach, turn), distanceToSegment(site, turn, goal)) : distanceToSegment(site, approach, goal)
        return Math.round(z * smoothRange(bed, bed + Math.max(1150 * form.scale, pitch * 2), distance))
      })
      meter.charge({ fieldEvaluations: heights.length })
      return () => { grid.offsetsMm = heights }
    })
    const ways = [0, 2].map((j, i) => {
      const from = targets[j], to = targets[j + 1], id = steps[i]
      const rise = Math.abs(ground[j+1].groundElevationMm - ground[j].groundElevationMm)
      const tread = Math.max(200, Math.min(420, Math.round(length(from, to) / Math.max(4, Math.ceil(rise / 175)))))
      const support = ground[j+1].surfaceStyle
      const rock = support && isCanyonMaterial(support.base.materialRef.id, 'stone') ? { base: cloneJson(support.base), overlays: [] }
        : inlandPaint(scene, 'rockDry', '#BAAA91')
      return { ...terrainEntity(id), kind: 'stairs' as const, from: { surfaceRef: ref(ground[j].id), positionMm: from },
        to: { surfaceRef: ref(ground[j+1].id), positionMm: to }, widthMm: widthMm + (longFlight ? 350 : 150), openingId: null, blocksMovement: false,
        movementCostMultiplier: 1.2, surfaceStyle: rock, route: rockRoute(from, to, id + '-flight', tread, rock) }
    })
    for (const connection of ways) { scene.terrainConnections[connection.id] = connection; scene.entityLayers[connection.id] = DETAILS }
    const fitsFlight = (way: typeof ways[number]) => checkRouteOnValidScene(scene, {
      floorId: FLOOR, pointsMm: [way.from.positionMm, way.to.positionMm], widthMm: way.widthMm,
    }).ok
    const upper = ways[1]
    if (!fitsFlight(upper)) {
      const previous = upper.to.positionMm
      const depth = Math.min(360 * Math.sqrt(form.scale), length(previous, goal) * .8)
      const beyond = point(previous, goal, depth / (length(previous, goal) || 1))
      if (query.rootAt(beyond)?.id === cap.id) {
        upper.to.positionMm = beyond
        upper.route = rockRoute(upper.from.positionMm, beyond, upper.id + '-flight',
          Math.max(200, Math.min(420, Math.round(length(upper.from.positionMm, beyond) /
            Math.max(4, Math.ceil(Math.abs(cap.groundElevationMm - bluff.groundElevationMm) / 175))))), upper.surfaceStyle)
      }
    }
    const travel = checkRouteOnValidScene(scene, { floorId: FLOOR, pointsMm: route, widthMm })
    meter.charge({ intersectionPairs: (crown.length + shoulder.length) * 6 })
    if (travel.ok && ways.every(fitsFlight)) {
      const id = 'terrain-summit-trail'
      scene.paths[id] = { ...terrainEntity(id), centerlineMm: route, widthMm, supportRefs: travel.supportRefs, renderOrder: 0,
        // Carry the same road surface around the turn, with a wider visible
        // tread between the stone flights and a softer, narrow shoulder.
        movementCostMultiplier: 1, boundaryBlendMm: Math.round(widthMm * .25), surfaceStyle: cloneJson(trail.surfaceStyle) }
      scene.entityLayers[id] = DETAILS
      return true
    }
    for (const id of steps) { delete scene.terrainConnections[id]; delete scene.entityLayers[id] }
    for (const restore of backups) restore()
    return false
  }
  const approaches = [[.74,0], [.81,0], [.67,0], [.88,0], [.61,0], [.54,0], [.94,0], [.88,1], [.74,1], [.64,1], [.94,1]].map(([v, longFlight]) => {
    const anchor = form.bankPoint(1, v, form.trailT(1, v))
    let nearest = Infinity, approach = source[0]
    for (let i = 1; i < source.length; i++) {
      const a = source[i - 1], b = source[i], d = distanceToSegment(anchor, a, b)
      if (d >= nearest) continue
      nearest = d
      const fraction = ((anchor.x - a.x) * (b.x - a.x) + (anchor.y - a.y) * (b.y - a.y)) / length(a, b) ** 2
      approach = point(a, b, Math.max(0, Math.min(1, fraction)))
    }
    return { approach, longFlight: !!longFlight, alongRoad: length(approach, source[0]) }
  })
  if (form.tracedRiver) for (const { approach, longFlight } of approaches.toSorted((a, b) => a.alongRoad - b.alongRoad)) {
    if (bentAttempts >= 7) break
    const span = length(approach, goal)
    const first = firstBankCrossing(approach, goal, shoulder), second = firstBankCrossing(approach, goal, crown)
    if (!Number.isFinite(second) || (second - first) * span < widthMm * 2.35) continue
    const bearing = { x: (approach.y - goal.y) / span, y: (goal.x - approach.x) / span }
    for (const fraction of [.35, .54, .66]) for (const offset of [.60, -.60, .85, -.85, .38, -.38]) {
      if (bentAttempts >= 7) break
      const center = point(approach, goal, first + (second - first) * fraction)
      const turn = { x: Math.round(center.x + widthMm * offset * bearing.x), y: Math.round(center.y + widthMm * offset * bearing.y) }
      if (query.rootAt(turn)?.id !== bluff.id) continue
      if (tryRoute(approach, turn, longFlight)) return true
    }
  }
  for (const { approach, longFlight } of approaches) {
    if (tryRoute(approach, undefined, longFlight)) return true
  }
  return false
}
