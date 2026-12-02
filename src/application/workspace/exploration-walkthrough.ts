import { pointInPolygon, segmentCuts } from '../../shared/geometry/geometry.js'
import { checkRouteOnValidScene, type TerrainTravelIssue } from '../../shared/geometry/terrain-travel.js'
import type { ExplorationDesign, ExplorationRecipe } from '../../shared/generation/exploration.js'
import { explorationFailure, type ExplorationPassagePlan, type ExplorationSpacePlan } from '../../shared/generation/exploration-layout.js'
import type { Floor, PointMm, SceneDocument } from '../../shared/model/scene.js'
import type { Projection } from '../../shared/projection/types.js'
import { projectedSightOccluders } from '../../shared/visual/projection.js'

type Planned = { spaces: ExplorationSpacePlan[]; passages: ExplorationPassagePlan[] }
type Endpoint = keyof Pick<ExplorationPassagePlan, 'from' | 'to'>
interface Step { passage: ExplorationPassagePlan; forward: boolean }
type RouteGeometry = Pick<WalkthroughPlan, 'spaces' | 'steps'>
export interface WalkthroughPlan {
  input: ExplorationDesign['walkthroughs'][number]
  spaces: ExplorationSpacePlan[]
  steps: Step[]
}
export type ExploreRouteCheck = (scene: SceneDocument, points: PointMm[], widthMm: number) => ReturnType<typeof checkRouteOnValidScene>
const ACCESS_WIDTH_MM = 650

export function plannedWalkthroughs(plan: Planned, design: ExplorationDesign): WalkthroughPlan[] {
  const passages = new Map(plan.passages.map(row => [row.input.id, row]))
  const spaces = new Map(plan.spaces.map(row => [row.input.id, row]))
  return design.walkthroughs.map(input => {
    let current = spaces.get(input.from)!
    const visits = [current]
    const steps = input.passages.map(id => {
      const passage = passages.get(id)!, forward = passage.from.space === current
      current = passage[forward ? 'to' : 'from'].space
      visits.push(current)
      return { passage, forward }
    })
    return { input, spaces: visits, steps }
  })
}

const endPoint = (row: ExplorationPassagePlan, end: Endpoint) => end === 'from' ? row.route[0] : row.route.at(-1)!
const same = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y
const compact = (points: PointMm[]) => points.filter((point, index) => !index || !same(point, points[index - 1]))
const length = (points: PointMm[]) => points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0)

function joins(space: ExplorationSpacePlan, start: PointMm, end: PointMm): PointMm[][] {
  if (same(start, end)) return [[start]]
  const points = space.ring.length > 4 ? [space.center, { x: start.x, y: end.y }, { x: end.x, y: start.y },
    ...[.27, .5, .73].flatMap(x => [.28, .5, .72].map(y => ({ x: Math.round(space.bounds.x + x * space.bounds.width),
      y: Math.round(space.bounds.y + y * space.bounds.height) })))] : [
    { x: start.x, y: end.y }, { x: end.x, y: start.y }, space.center,
  ]
  return [[start, end], ...points.filter(point => !same(start, point) && !same(end, point) && pointInPolygon(point, space.ring, false))
    .map(point => compact([start, point, end]))].sort((a, b) => length(a) - length(b))
}

function reachable(starts: string[], rows: ExplorationPassagePlan[], opened = new Set<string>()) {
  const seen = new Set(starts), queue = [...starts]
  const available = rows.filter(row => !row.private && row.input.condition !== 'secret' && row.input.condition !== 'collapsed'
    && (row.input.condition !== 'barred' || opened.has(row.input.id)))
  for (const at of queue) for (const row of available) {
    const next = row.input.from === at ? row.input.to : row.input.to === at ? row.input.from : undefined
    if (next && !seen.has(next)) { seen.add(next); queue.push(next) }
  }
  return seen
}

export function explorationKeyPosition(space: ExplorationSpacePlan, passages: ExplorationPassagePlan[]) {
  const approaches = passages.flatMap(row => row.private || row.input.condition === 'collapsed' || row.input.condition === 'secret' ? []
    : row.from.space === space ? [{ row, point: endPoint(row, 'from') }]
      : row.to.space === space ? [{ row, point: endPoint(row, 'to') }] : [])
  return approaches.find(({ row }) => row.input.condition !== 'barred')?.point ?? space.center
}

/** Reachability before opening a gate uses the spaces and connections in the design alone. */
export function assertExplorationDesign(recipe: ExplorationRecipe, plan: Planned) {
  if (!recipe.design) return
  const entries = plan.spaces.filter(space => space.input.visibility === 'public' && space.input.entry).map(space => space.input.id)
  const open = new Set<string>()
  // Repeatedly acquire keys only from space already reached. A cycle of two
  // locked rooms cannot unlock itself.
  for (;;) {
    const seen = reachable(entries, plan.passages, open)
    const next = plan.passages.filter(row => row.input.keyAt && seen.has(row.input.keyAt) && !open.has(row.input.id))
    if (!next.length) {
      if (plan.passages.some(row => row.input.keyAt && !open.has(row.input.id))) throw explorationFailure('有钥匙位于锁闭路线之后，玩家无法先拿到。')
      if (recipe.design.requiredSpaces.some(id => !seen.has(id))) throw explorationFailure('仍有必达空间无法从公开入口到达。')
      return
    }
    for (const row of next) open.add(row.input.id)
  }
}

export function gateOpeningIds(scene: SceneDocument, passage: ExplorationPassagePlan) {
  return [1, 2].map(slot => `${passage.id}:opening:${slot}`).filter(id => {
    const opening = scene.openings[id]
    return opening?.state === 'closed' && opening.locked
  })
}

function withGatesOpen(scene: SceneDocument, ids: string[]): SceneDocument {
  return { ...scene, openings: { ...scene.openings, ...Object.fromEntries(ids.map(id => [id, { ...scene.openings[id], state: 'open', locked: false }])) } }
}

function lineVisible(a: PointMm, b: PointMm, rings: PointMm[][], lines: PointMm[][]) {
  const edges: [PointMm, PointMm][] = rings.flatMap(ring => ring.map((point, i): [PointMm, PointMm] => [point, ring[(i + 1) % ring.length]]))
  const strokes = lines.flatMap(line => line.slice(1).map((point, index): [PointMm, PointMm] => [line[index], point]))
  if (segmentCuts(a, b, strokes).length > 2) return false
  const cuts = segmentCuts(a, b, edges)
  return cuts.slice(1).every((end, i) => {
    const t = (end + cuts[i]) / 2
    const probe = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
    return !rings.some(ring => pointInPolygon(probe, ring, false))
  })
}

function sightReview(plan: Planned, scene: SceneDocument, check: ExploreRouteCheck, usable: Set<string>, projection?: Projection) {
  if (!projection) return () => 0
  const { occluderRings, occluderLines = [] } = projectedSightOccluders(projection)
  const observers = plan.spaces.filter(space => space.input.visibility === 'public' && space.input.role === 'watch').flatMap(space => {
    const station = marker(scene, space)
    const posts = plan.passages.filter(row => usable.has(row.input.id) && row.input.condition === 'exposed')
      .flatMap(row => row.from.space === space ? [endPoint(row, 'from')] : row.to.space === space ? [endPoint(row, 'to')] : [])
    return [station, ...posts.filter(post => !same(station, post) && check(scene, [station, post], ACCESS_WIDTH_MM).ok)]
      .filter(post => !occluderRings.some(ring => pointInPolygon(post, ring)))
  })
  return (route: RouteGeometry) => route.steps.filter(step => step.passage.input.kind === 'bridge' && observers.some(observer => {
    const a = step.passage.from.point, b = step.passage.to.point
    return lineVisible(observer, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, occluderRings, occluderLines)
  })).length
}

function marker(scene: SceneDocument, space: ExplorationSpacePlan) {
  const entry = Object.values(scene.props).find(prop => prop.id.startsWith(space.id + ':fixture:')
    && /-(?:hatch|grate)$/u.test(prop.definitionRef?.id ?? ''))
  return entry?.positionMm ?? space.center
}

function routeParts(scene: SceneDocument, plan: RouteGeometry, target?: PointMm) {
  const { spaces, steps } = plan
  const oriented = steps.map(({ passage, forward }) => forward ? passage.route : passage.route.slice().reverse())
  return spaces.map((space, i) => {
    const start = oriented[i - 1]?.at(-1) ?? marker(scene, space)
    // The arriving route clears the final opening by more than half its width.
    // End there so a useful room fixture may occupy the room's centre.
    const end = oriented[i]?.[0] ?? target ?? start
    return { choices: joins(space, start, end), passage: oriented[i]?.slice(1) ?? [] }
  })
}

function findWalk(scene: SceneDocument, plan: RouteGeometry, width: number, check: ExploreRouteCheck, target?: PointMm) {
  const parts = routeParts(scene, plan, target)
  let candidates: PointMm[][] = [[]]
  let failure: { points: PointMm[]; result: ReturnType<ExploreRouteCheck> } | undefined
  const clear = (points: PointMm[]) => {
    if (points.length === 1) return true
    const result = check(scene, points, width)
    if (!result.ok && !failure) failure = { points, result }
    return result.ok
  }
  for (const { choices, passage } of parts) {
    failure = undefined
    const available: PointMm[][] = []
    for (const points of choices) {
      if (clear(points)) available.push(points)
      if (available.length >= 3) break
    }
    const next: PointMm[][] = []
    for (const previous of candidates) for (const join of available) {
      const route = compact([...previous, ...join, ...passage])
      if (clear(route)) next.push(route)
    }
    if (!next.length) return { points: failure!.points, ...failure!.result }
    candidates = next.sort((a, b) => length(a) - length(b)).slice(0, 2)
  }
  const points = candidates[0]
  if (points.length === 1) return { points, ...check(scene, [points[0], { ...points[0], x: points[0].x + 1 }], width) }
  return { points, ...check(scene, points, width) }
}

function* pathsTo(start: ExplorationSpacePlan, destination: string, rows: ExplorationPassagePlan[], opened: Set<string>) {
  const usable = rows.filter(row => row.input.condition !== 'collapsed' && (row.input.condition !== 'barred' || opened.has(row.input.id)))
  const queue: RouteGeometry[] = [{ spaces: [start], steps: [] }], visits = new Map<ExplorationSpacePlan, number>()
  for (const route of queue) {
    const space = route.spaces.at(-1)!
    const alternatives = visits.get(space) ?? 0
    if (alternatives >= 3) continue
    visits.set(space, alternatives + 1)
    if (space.input.id === destination) { yield route; continue }
    for (const passage of usable) {
      const forward = passage.from.space === space
      if (!forward && passage.to.space !== space) continue
      const next = passage[forward ? 'to' : 'from'].space
      if (!route.spaces.includes(next)) queue.push({ spaces: [...route.spaces, next], steps: [...route.steps, { passage, forward }] })
    }
  }
}

export function reviewWalkthroughs(scene: SceneDocument, floor: Floor, recipe: ExplorationRecipe, plan: Planned,
  usable: Set<string>, projection: Projection | undefined, check: ExploreRouteCheck = (doc, pointsMm, widthMm) =>
    checkRouteOnValidScene(doc, { floorId: floor.id, pointsMm, widthMm })) {
  const design = recipe.design!
  const publicLinks = plan.passages.filter(row => usable.has(row.input.id)), gateRows = plan.passages.filter(row => row.input.keyAt)
  const entries = plan.spaces.filter(row => row.input.visibility === 'public' && row.input.entry)
  const reached = new Set(entries.map(row => row.input.id)), unlockedByEntry = new Map<string, Set<string>>()
  const gateReviews = gateRows.map(row => {
    const openingIds = gateOpeningIds(scene, row), keyAt = row.input.keyAt!, space = plan.spaces.find(space => space.input.id === keyAt)!
    const keyNote = scene.notes[`${space.id}:keys`]
    const key = keyNote?.visibility === 'gm' && keyNote.anchor.type === 'point' && pointInPolygon(keyNote.anchor.positionMm, space.ring, false)
      ? keyNote.anchor.positionMm : undefined
    const result = usable.has(row.input.id) && openingIds.length ? check(withGatesOpen(scene, openingIds), row.route, row.width) : undefined
    const issues = result?.issues ?? [{ code: 'EXPLORATION_KEY_GATE', atMm: row.from.point, message: '钥匙对应的实体栅门缺失或锁闭状态不符。' }]
    if (!key) issues.push({ code: 'EXPLORATION_KEY_LOCATION', atMm: space.center, message: '保存工程里缺少房间内的钥匙注记。' })
    return { row, keyAt, key, openingIds, issues, fromEntries: [] as string[] }
  })
  const openScene = (opened: Set<string>) => opened.size ? withGatesOpen(scene, gateReviews.filter(gate => opened.has(gate.row.input.id)).flatMap(gate => gate.openingIds)) : scene
  const reach = (entry: ExplorationSpacePlan, destination: string, opened: Set<string>, target?: PointMm) => {
    const view = openScene(opened)
    for (const route of pathsTo(entry, destination, publicLinks, opened)) {
      if (findWalk(view, route, ACCESS_WIDTH_MM, check, target).ok) {
        for (const item of route.spaces) reached.add(item.input.id)
        return true
      }
    }
    return false
  }
  for (const entry of entries) {
    const opened = new Set<string>()
    while (gateReviews.some(gate => {
      const id = gate.row.input.id
      if (opened.has(id) || gate.issues.length || !gate.key || !reach(entry, gate.keyAt, opened, gate.key)) return false
      if (![gate.row.from, gate.row.to].some((portal, index) => reach(entry, portal.space.input.id, opened, endPoint(gate.row, index ? 'to' : 'from')))) return false
      gate.fromEntries.push(entry.input.id); opened.add(id)
      return true
    })) { /* Newly accessible keys can open later gates. */ }
    unlockedByEntry.set(entry.input.id, opened)
  }
  const exposedStations = sightReview(plan, scene, check, usable, projection)
  const walkthroughs = plannedWalkthroughs(plan, design).map(route => {
    const { input } = route, after = input.afterUnlock ?? []
    const blocked = after.some(id => !unlockedByEntry.get(input.from)?.has(id))
    const widthMm = Math.min(...route.steps.map(step => step.passage.width))
    const result = blocked || input.widthMm > widthMm ? undefined : findWalk(openScene(new Set(after)), route, input.widthMm, check)
    if (result?.ok) for (const space of route.spaces) reached.add(space.input.id)
    return { id: input.id, name: input.name, from: input.from, to: route.spaces.at(-1)!.input.id, widthMm,
      testedWidthMm: input.widthMm, ok: !!result?.ok, pointsMm: result?.points ?? [], afterUnlock: after,
      lengthMm: result?.lengthMm ?? 0, movementCostMm: result?.movementCostMm ?? 0,
      exposedCrossings: result?.ok ? exposedStations(route) : 0,
      issues: result?.issues ?? [{ code: 'EXPLORATION_WALKTHROUGH', atMm: route.spaces[0].center,
        message: blocked ? '从这条路线的入口无法先取得所需钥匙。' : '通路净宽小于整条走查所需净宽。' }] }
  })
  const inaccessible = design.requiredSpaces.filter(id => !reached.has(id) && !entries.some(entry => reach(entry, id, unlockedByEntry.get(entry.input.id)!)))
    .map(id => ({ id, ok: false as const, issues: [{ code: 'EXPLORATION_SPACE_ACCESS', atMm: plan.spaces.find(space => space.input.id === id)!.center,
      message: '没有从公开入口到达这处必达空间的完整路线。' }] satisfies TerrainTravelIssue[] }))
  const gates = gateReviews.map(({ row, key, keyAt, issues, fromEntries }) => ({ id: row.input.id, keyAt, fromEntries,
    ok: !issues.length && !!fromEntries.length, issues: !issues.length && !fromEntries.length
      ? [{ code: 'EXPLORATION_KEY_ACCESS', atMm: key, message: '从公开入口无法在开锁前取得钥匙并走到对应栅门。' }] satisfies TerrainTravelIssue[] : issues }))
  const routeById = new Map(walkthroughs.map(row => [row.id, row]))
  const comparisons = design.compare.map(({ routes, by }) => {
    const [a, b] = routes.map(id => routeById.get(id)!)
    const difference = by === 'distance' ? Math.abs(a.lengthMm - b.lengthMm) >= 1000 : by === 'width' ? Math.min(a.widthMm, b.widthMm) < Math.max(a.testedWidthMm, b.testedWidthMm)
      : by === 'movement' ? Math.abs(a.movementCostMm / a.lengthMm - b.movementCostMm / b.lengthMm) >= .04
      : by === 'access' ? a.afterUnlock.length !== b.afterUnlock.length || a.afterUnlock.some(gate => !b.afterUnlock.includes(gate))
        : a.exposedCrossings !== b.exposedCrossings
    const ok = a.ok && b.ok && difference
    return { id: `${routes.join('-')}-${by}`, routes, by, ok, issues: ok ? [] : [{ code: 'EXPLORATION_ROUTE_COMPARISON',
      atMm: plan.spaces.find(space => space.input.id === a.from)!.center, message: '两条走查未通过，或未满足声明的路线差异。' }] satisfies TerrainTravelIssue[] }
  })
  return { activity: design.activity, walkthroughs, gates, inaccessible, comparisons,
    ok: !inaccessible.length && gates.every(row => row.ok) && walkthroughs.every(row => row.ok) && comparisons.every(row => row.ok) }
}
