import { sameJsonValue, type AudienceSceneV2, type WorldViewV2 } from '@sceneweave/core'
import {
  compileRockMassPlanSteps, geologyForView, hasRockMassHosts, prepareSpatialScene,
  type bakeSkyVisibility, type EdgeEcologyPlanV3, type GeologyV2, type RockContactFieldV3, type RockMassPlanV3,
  type RockSurfaceSetV3, type SkyVisibilityInput,
} from '@sceneweave/terrain'
import type { BuildSteps } from './build-steps.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import { participatesInRockContacts, rockContactBudget } from './rock-contact-atlas.js'
import { matchesRockProjection } from './rock-ecology.js'

type Sky = ReturnType<typeof bakeSkyVisibility>
type Limits = { floorId: string; maxBytes: number }[]
export type RockBakeRequest =
  | { kind: 'prepare'; scene: AudienceSceneV2; quality: ThreeQuality; limits: Limits; useMainPlan: boolean }
  | { kind: 'plans'; plans: RockMassPlanV3[] }
  | { kind: 'sky'; id: number; input: SkyVisibilityInput }
  | { kind: 'ecology'; id: number; surfaces: RockSurfaceSetV3 }
export type RockBakeResponse =
  | { kind: 'plans'; plans: RockMassPlanV3[] | null; exact: boolean }
  | { kind: 'contacts'; floorId: string; field: RockContactFieldV3 | null }
  | { kind: 'sky'; id: number; result: Sky }
  | { kind: 'ecology'; id: number; plan: EdgeEcologyPlanV3 }

interface PreparedFloor {
  plan?: RockMassPlanV3
  geology: WeakRef<GeologyV2>
  quality: ThreeQuality
  contacts?: RockContactFieldV3 | null
}
const prepared = new WeakMap<AudienceSceneV2, WeakMap<WorldViewV2, PreparedFloor>>()
const building = new WeakMap<AudienceSceneV2, RockBake>()

// Only the same prepared floor can consume a worker result. A world layout
// may rebox enclosures and volumes. Never match a layer override by floor ID.
function source(view: WorldViewV2, scene: AudienceSceneV2) {
  const original = scene.floors.find(v => v.floor === view.floor)
  if (original === view) return view
  if (!original || !sameJsonValue(original.enclosures ?? [], view.enclosures ?? []) ||
    !sameJsonValue(original.privacyVolumes ?? [], view.privacyVolumes ?? [])) return
  for (const key of Object.keys(view) as (keyof WorldViewV2)[]) {
    if (key !== 'enclosures' && key !== 'privacyVolumes' && original[key] !== view[key]) return
  }
  if (Object.keys(original).every(key => key in view)) return original
}

function validContact(field: RockContactFieldV3 | null, view: WorldViewV2, maxBytes: number) {
  if (!field) return field === null
  const { width, height, layerCount, pixels } = field
  const bytes = width * height * 4 * layerCount
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
    layerCount === 4 && Number.isSafeInteger(bytes) && pixels instanceof Uint8Array &&
    pixels.length === bytes && field.byteLength === bytes && bytes <= maxBytes && matchesRockProjection(field, view)
}

export function preparedRockFloor(view: WorldViewV2, scene?: AudienceSceneV2) {
  if (!scene) return
  const floor = source(view, scene)
  if (floor) return prepared.get(scene)?.get(floor)
}

function launch(scene: AudienceSceneV2, quality: ThreeQuality, limits: Limits, useMainPlan: boolean) {
  const floors = new WeakMap<WorldViewV2, PreparedFloor>()
  for (const view of scene.floors) floors.set(view, { quality, geology: new WeakRef(geologyForView(view)) })
  const worker = new Worker(new URL('./rock-bake.worker.ts', import.meta.url), { type: 'module' })
  const replies = new Map<number, RockBakeResponse>()
  let plans: RockMassPlanV3[] | null | undefined = useMainPlan ? null : undefined
  let done = 0, serial = 0, stopped = false
  function stop() {
    if (stopped) return
    stopped = true
    worker.terminate()
    replies.clear()
    // The atlas now owns its upload. Never retain a second copy under a
    // scene that may remain in undo history, or publish a cancelled batch.
    if (prepared.get(scene) === floors) prepared.delete(scene)
  }
  function post(task: RockBakeRequest) {
    if (!stopped) try { worker.postMessage(task) } catch { stop() }
  }
  worker.onmessage = ({ data }: MessageEvent<RockBakeResponse>) => {
    if (stopped) return
    if (!data) return stop()
    if (data.kind === 'plans') {
      // The reply can arrive after a cold open has already posted its
      // canonical plans. A failed reprojection invalidates all later jobs.
      if (!data.exact) return stop()
      if (useMainPlan) return
      if (!Array.isArray(data.plans)) return stop()
      plans = data.plans
      for (const view of scene.floors) {
        const plan = plans.find(p => p?.floorId === view.floor.id)
        if (hasRockMassHosts(view) !== !!plan || plan && plan.audience !== view.audience) return stop()
        floors.get(view)!.plan = plan
      }
    } else if (data.kind === 'contacts') {
      const { floorId, field } = data
      const view = scene.floors.find(v => v.floor.id === floorId)
      const target = view && floors.get(view)
      const limit = limits[done]
      if (!view || !target || !limit || limit.floorId !== floorId || !validContact(field, view, limit.maxBytes)) return stop()
      target.contacts = field
      done++
    } else replies.set(data.id, data)
  }
  worker.onerror = event => { event.preventDefault(); stop() }
  worker.onmessageerror = stop
  // Strip binary content, extension payloads, lights and notes. Geometry, support,
  // masks and sibling information are from this one audience projection.
  const inputs = scene.floors.map(view => ({ ...view, assets: {}, notes: [], lights: [], extensions: undefined }))
  post({ kind: 'prepare', quality, limits, useMainPlan, scene: { ...scene, floors: inputs } })

  function* wait(ready: () => boolean): BuildSteps<boolean> {
    const deadline = performance.now() + 5000
    while (!ready()) {
      if (stopped) return false
      if (performance.now() > deadline || (yield 'frame')) {
        stop()
        return false
      }
    }
    return !stopped
  }
  function* prepare(contacts: boolean): BuildSteps<void> {
    if (!(yield* wait(() => plans !== undefined))) return
    if (plans === null) {
      const solved: RockMassPlanV3[] = []
      for (const view of scene.floors) {
        if (!hasRockMassHosts(view)) continue
        yield
        if (stopped) return
        const plan = yield* compileRockMassPlanSteps(view, scene)
        if (stopped) return
        floors.get(view)!.plan = plan
        solved.push(plan)
      }
      plans = solved
      post({ kind: 'plans', plans })
    }
    if (contacts && !(yield* wait(() => done === limits.length))) return
    if (!stopped) prepared.set(scene, floors)
  }
  function* sky(input: SkyVisibilityInput): BuildSteps<Sky | undefined> {
    const id = ++serial
    // Structured cloning here deliberately leaves the scratch arrays intact
    // so an interrupted capture or unsupported worker can use the same input.
    post({ kind: 'sky', id, input })
    if (!(yield* wait(() => replies.has(id)))) return
    const message = replies.get(id)
    replies.delete(id)
    if (message?.kind === 'sky' && message.result?.visibility instanceof Uint8Array &&
      message.result.visibility.length === input.positionsMm.length / 3) return message.result
  }
  function* ecology(surfaces: RockSurfaceSetV3): BuildSteps<EdgeEcologyPlanV3 | undefined> {
    const id = ++serial
    post({ kind: 'ecology', id, surfaces })
    if (!(yield* wait(() => replies.has(id)))) return
    const message = replies.get(id)
    replies.delete(id)
    if (message?.kind === 'ecology' && message.plan && message.plan.sourceId === surfaces.sourceId &&
      message.plan.floorId === surfaces.floorId && message.plan.audience === surfaces.audience) return message.plan
  }
  return { quality, prepare, stop, sky, ecology }
}

type RockBake = ReturnType<typeof launch>

/** One worker for all mounted floors, leaving a second slot for ground
 * rasters. Its lifetime ends at installation, interruption or context loss.
 * Only a cold open opts into a main-thread plan so the terrain query and
 * early PBR demand can share the very same solve. Edits run it off-thread. */
export function startRockBakes(scene: AudienceSceneV2, quality: ThreeQuality, signal?: AbortSignal, useMainPlan = false) {
  if (typeof Worker === 'undefined' || signal?.aborted || building.has(scene) ||
    scene.floors.some(v => v.audience !== scene.audience || v.sourceId !== scene.sourceId)) return
  const views = scene.floors.filter(participatesInRockContacts)
  if (!views.length) return
  // A host may wrap a supported scene in a new projection, changing the
  // solver's treatment of foundation offsets or spill targets. Keep such
  // overrides on the canonical path unless preparation is a true no-op.
  const projection = prepareSpatialScene(scene)
  if (projection !== scene && !sameJsonValue(projection, scene)) return
  const limits = views.map(v => ({ floorId: v.floor.id, maxBytes: rockContactBudget(v, scene) }))
  let job: RockBake
  try { job = launch(scene, quality, limits, useMainPlan) } catch { return }
  building.set(scene, job)
  function release() {
    signal?.removeEventListener('abort', release)
    if (building.get(scene) === job) building.delete(scene)
    job.stop()
  }
  signal?.addEventListener('abort', release, { once: true })
  return release
}

export function* prepareRockBakes(scene: AudienceSceneV2, quality: ThreeQuality, waitForContacts = true): BuildSteps<void> {
  if (typeof Worker === 'undefined' || (yield)) return
  const job = building.get(scene)
  if (job?.quality === quality) yield* job.prepare(waitForContacts)
}

export function beginRockBake(view: WorldViewV2, scene: AudienceSceneV2 | undefined, geology: GeologyV2,
  plan: RockMassPlanV3 | undefined, quality: ThreeQuality, tracker: ResourceTracker) {
  if (!scene || tracker.isDisposed() || tracker.staticScene) return
  const job = building.get(scene)
  if (!job || job.quality !== quality) return
  const original = source(view, scene)
  if (!original) return
  const floor = prepared.get(scene)?.get(original)
  if (!floor || floor.plan !== plan || floor.geology.deref() !== geology && geologyForView(original) !== geology) return
  return job
}
