import type { AudienceSceneV2, WorldViewV2 } from '@sceneweave/core'
import { finishTerrain } from './steps.js'
import { compileGeology, geologyForView, type GeologyV2 } from './geology.js'
import { collectCliffRockCandidates } from './rock-mass-cliffs.js'
import { hasRockMassHosts } from './rock-mass-eligibility.js'
import { collectIslandRockCandidates } from './rock-mass-islands.js'
import { rockProtectionIndex, rockScene, type RockMassProtectionIndex } from './rock-mass-protection.js'
import {
  ROCK_PLAN_LIMIT, rockBoxAttached, rockHash, rockNoise, rockProxyBox, rockShallowDip, rockTileKey,
  type RockAttempt, type RockCandidate, type RockRotationRad,
} from './rock-mass-shared.js'
import { slopeRockSteps } from './rock-mass-slopes.js'
import type { RockMassInstanceV3, RockMassPlanV3 } from './rock-mass-types.js'
import { rockNominalHeightForPhysicalRatio } from './rock-shape-contract.js'
import { sourceFloor } from './terrain-projection.js'

// Custom fits can propose several pieces. Every retry has to seat the final
// integer dimensions and clear the same conservative YXZ box as collision.
function place(c: RockCandidate, protection: RockMassProtectionIndex, geology: GeologyV2): RockMassInstanceV3[] {
  const { id, hostId, hostKind, floorId, field } = c
  const attempt: RockAttempt = (dimensions, fit = {}) => {
    const size = dimensions.map(Math.round) as [number, number, number]
    if (!size.every(n => Number.isSafeInteger(n) && n >= 140)) return
    const archetype = fit.archetype ?? c.archetype
    if (hostKind === 'escarpment' && archetype === 'fault-ledge'
      && size[2] < rockNominalHeightForPhysicalRatio(archetype, size[0], .30)) return
    const seat = c.seat(size, fit)
    if (!seat) return
    const { point, pitch, yaw } = seat
    const positionMm = { x: Math.round(point.x), y: Math.round(point.y), elevationMm: Math.round(point.elevationMm) }
    const rotationRad: RockRotationRad = [pitch, yaw, seat.roll ?? (fit.part ? rockShallowDip(field.roll) : field.roll)]
    if (!Object.values(positionMm).every(Number.isSafeInteger) || !rotationRad.every(Number.isFinite)) return
    const proxyMm = rockProxyBox(positionMm, size, rotationRad)
    if (proxyMm.minElevationMm < (seat.minimum ?? -Infinity) || proxyMm.maxElevationMm > (seat.maximum ?? Infinity)
      || protection.intersects(proxyMm) || !rockBoxAttached(geology, floorId, positionMm, proxyMm)) return
    const role = Math.max(...size) < 1000 ? 'detail' : 'structural'
    const seed = fit.part ? rockHash(c.seed, fit.part) : c.seed
    return { id: id + (fit.part ?? ''), hostId, hostKind, floorId, seed, archetype,
      role, lithology: field.lithology, positionMm, rotationRad, tileKey: rockTileKey(positionMm),
      scaleM: [size[0] / 1000, size[1] / 1000, size[2] / 1000], proxyMm,
      shade: Math.round((field.shade + (rockNoise(seed, 7) - .5) * .11) * 1000) / 1000 }
  }
  const custom = c.placeCustom?.(attempt, geology)
  if (custom) return custom
  const sign = c.seed & 1 ? 1 : -1
  for (const slide of [0, 650 * sign, -650 * sign, 1300 * sign, -1300 * sign]) {
    const rock = attempt(c.size, { slide })
    if (rock) return [rock]
  }
  const [w, d, h] = c.size
  const smaller = attempt([w * .72, d * .72, h * .72])
  return smaller ? [smaller] : []
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const compiled = new WeakMap<AudienceSceneV2, WeakMap<WorldViewV2, RockMassPlanV3>>()
type StructuralBox = Pick<RockMassInstanceV3, 'id' | 'floorId' | 'proxyMm'>
const boxes = new WeakMap<RockMassPlanV3, StructuralBox[]>()

/** Pure collision input detached at solve time. A renderer can retain or
 * modify its plan without affecting the coordinates used for light rays. */
export function solvedStructuralBoxes(scene: AudienceSceneV2) {
  const plans = compiled.get(scene)
  if (!plans) return
  const result: StructuralBox[] = []
  for (const view of scene.floors) {
    if (!hasRockMassHosts(view)) continue
    const plan = plans.get(view)
    const snapshot = plan && boxes.get(plan)
    if (!snapshot) return
    result.push(...snapshot)
  }
  return result
}

// Freeze the allocation before any seat is tested. Even a completely
// blocked bay keeps its quota. Splits can displace only local accents.
function budget(candidates: RockCandidate[]) {
  const bays = new Map<string, { slots: number; layers: RockCandidate[][] }>()
  let free = ROCK_PLAN_LIMIT
  for (const priority of [0, 1, 2, 3]) {
    const group = candidates.filter(c => c.priority === priority)
    const count = Math.min(free, group.length)
    for (let j = 0; j < count; j++) {
      const c = group[Math.floor((j + .5) * group.length / count)]
      // A collector may group a whole island or hillside under one bay.
      // Keep any repairs on those hosts at their original anchor.
      const key = c.hostKind === 'talus' || c.hostKind === 'escarpment' ? c.bay : c.id
      let bay = bays.get(key)
      if (!bay) {
        bay = { slots: 0, layers: [[], [], [], []] }
        bays.set(key, bay)
      }
      bay.layers[priority].push(c)
      bay.slots++
    }
    free -= count
    if (!free) break
  }
  const repairs = [...bays.values()].filter(b => b.layers[0].some(c => c.placeCustom))
  for (const [j, bay] of repairs.entries()) {
    const extra = Math.floor(free / (repairs.length - j))
    bay.slots += extra
    free -= extra
  }
  return bays.values()
}

/** Compile only the supplied audience projection. Picking, collision and
 * rendering share a plan for the lifetime of an immutable prepared scene. */
export function compileRockMassPlan(view: WorldViewV2, scene?: AudienceSceneV2): RockMassPlanV3 {
  return finishTerrain(compileRockMassPlanSteps(view, scene))
}

/** Yield between candidate groups and placement attempts. A cancelled
 * viewport must never publish an incomplete collision or lighting plan. */
export function* compileRockMassPlanSteps(view: WorldViewV2, scene?: AudienceSceneV2): Generator<void, RockMassPlanV3> {
  const { floor: { id: floorId }, audience } = view
  if (!hasRockMassHosts(view)) return { floorId, audience, instances: [], protections: [], rejectedCount: 0 }
  const projection = rockScene(view, scene)
  // A caller may pass a copy of the unshifted view. Keep it distinct
  // from a supported floor if foundation projection changed its inputs.
  const source = projection && scene ? sourceFloor(sourceFloor(view, scene), projection) : view
  const previous = projection && compiled.get(projection)?.get(source)
  if (previous) return previous
  yield
  const protection = rockProtectionIndex(view, projection)
  const geology = projection ? compileGeology(projection) : geologyForView(view)
  function* generate(scale: number) {
    const candidates: RockCandidate[] = []
    yield
    collectCliffRockCandidates(view, geology, candidates, scale, protection, projection)
    yield
    collectIslandRockCandidates(view, geology, candidates, scale, protection, projection)
    yield
    yield* slopeRockSteps(view, geology, candidates, scale, protection, projection)
    return candidates
  }

  // Enlarge oversized runs together before solving, using the number of
  // structural stations, independent of their eventual clearance.
  let scale = 1, candidates = yield* generate(scale)
  for (let pass = 0; pass < 4; pass++) {
    const primary = candidates.filter(c => c.priority === 0).length
    if (primary <= ROCK_PLAN_LIMIT) break
    scale *= 1.05 * primary / ROCK_PLAN_LIMIT
    candidates = yield* generate(scale)
  }
  const instances: RockMassInstanceV3[] = []
  let rejectedCount = candidates.length
  let attempts = 0
  for (const { slots, layers } of budget(candidates)) {
    const end = instances.length + slots
    for (const layer of layers) {
      const repairs: RockMassInstanceV3[] = []
      for (const c of layer) {
        if (instances.length >= end) break
        if (attempts++ % 4 === 0) yield
        const [first, ...rest] = place(c, protection, geology)
        if (!first) continue
        rejectedCount--
        instances.push(first)
        repairs.push(...rest)
      }
      instances.push(...repairs.slice(0, end - instances.length))
    }
  }
  instances.sort((a, b) => compare(a.tileKey, b.tileKey) || compare(a.id, b.id))
  const plan = { floorId, audience, instances, protections: protection.volumes, rejectedCount }
  if (projection) {
    const plans = compiled.get(projection) ?? new WeakMap<WorldViewV2, RockMassPlanV3>()
    const completed = plans.get(source)
    if (completed) return completed
    if (audience === 'gm' && Object.isFrozen(projection) && projection.floors.includes(source)) {
      boxes.set(plan, instances.filter(rock => rock.role === 'structural')
        .map(({ id, floorId, proxyMm }) => ({ id, floorId, proxyMm: { ...proxyMm } })))
    }
    plans.set(source, plan)
    compiled.set(projection, plans)
  }
  return plan
}
