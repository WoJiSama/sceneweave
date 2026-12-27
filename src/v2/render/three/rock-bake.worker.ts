import { freezeGroundPolygons, sameJsonValue, type AudienceSceneV2 } from '@sceneweave/core'
import {
  bakeSkyVisibility, compileGeology, compileRockContacts, compileRockMassPlan, detailedGeologyTiles, hasRockMassHosts,
  planEdgeEcology, prepareSpatialScene, restoreGroundRuns, type RockContactFieldV3, type RockMassPlanV3,
} from '@sceneweave/terrain'
import type { RockBakeRequest, RockBakeResponse } from './rock-bake.js'
import { bytesPerFacet, packTile, tileTransferBudget } from './geology-transfer.js'
import { restoreSupportHeights } from './support-heights.js'

// One filtered scene per worker. Contacts share the column solver with
// placement and ecology. No Three objects or render buffers cross this port.
let scene: AudienceSceneV2
let quality: 'high' | 'balanced'
const plans = new Map<string, RockMassPlanV3>()
const contacts = new Map<string, RockContactFieldV3>()
let limits: { floorId: string; maxBytes: number }[]

function reply(message: RockBakeResponse, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer })
}

function bakeContacts() {
  const geology = compileGeology(scene)
  for (const { floorId, maxBytes } of limits) {
    const view = scene.floors.find(v => v.floor.id === floorId)!
    const field = compileRockContacts(view, scene, geology, plans.get(floorId), { quality, maxBytes })
    if (field) contacts.set(floorId, field)
    // Retain the original for biome probes, transfer an independent upload.
    const copy = field && { ...field, pixels: field.pixels.slice() }
    reply({ kind: 'contacts', floorId, field: copy ?? null }, copy ? [copy.pixels.buffer] : [])
  }
}

// The main thread consumes dense cliff tiles before it can request the
// contact atlas. Once placement arrives, let the worker finish a bounded
// head start on those tiles, then overlap contacts with the mesh assembly.
// Any request for the actual results always ends speculation immediately.
let tileBake: ReturnType<typeof startTiles>
function startTiles() {
  const cliffs = scene.floors.filter(view => view.escarpments?.length && view.floor.terrainDomain !== 'none')
  if (!cliffs.length) return
  function* candidates() {
    const geology = compileGeology(scene)
    for (const view of cliffs) yield* detailedGeologyTiles(geology, view.floor.id)
  }
  const jobs = candidates()
  let remaining = tileTransferBudget, active = true, deadline = Infinity
  const scheduler = (globalThis as { scheduler?: { postTask(action: () => void): Promise<void> } }).scheduler
  function stop(immediate = false) {
    if (!active) return
    active = false
    jobs.return()
    // Run mandatory work outside the speculative error handler so a
    // contact failure reaches the owner's normal worker fallback.
    if (deadline !== Infinity) {
      if (immediate) bakeContacts()
      else queueMicrotask(bakeContacts)
    }
  }
  function slice() {
    if (!active) return
    try {
      const until = performance.now() + 6
      do {
        const step = jobs.next()
        if (step.done) return stop()
        if (!step.value) continue
        const bytes = step.value.tile.facets.length * bytesPerFacet
        if (bytes > remaining) return stop()
        remaining -= bytes
        const packet = packTile(step.value)
        reply({ kind: 'tile', packet }, [packet.coordinates.buffer, packet.ids.buffer])
      } while (performance.now() < until)
      if (performance.now() >= deadline) return stop()
      if (scheduler?.postTask) void scheduler.postTask(slice).catch(() => stop())
      else setTimeout(slice, 0)
    } catch {
      // An optional tile failure must not retire contacts or ecology.
      stop()
    }
  }
  slice()
  return {
    stop,
    contacts() {
      if (!active) return bakeContacts()
      deadline = performance.now() + 150
    },
  }
}

self.onmessage = ({ data }: MessageEvent<RockBakeRequest>) => {
  if (data.kind === 'prepare') {
    plans.clear()
    contacts.clear()
    quality = data.quality
    limits = data.limits
    restoreGroundRuns(data)
    scene = data.scene
    // Structured cloning creates mutable copies. These ordered rings are
    // read-only inputs to both the host and the worker's sample index.
    for (const view of scene.floors) freezeGroundPolygons(view)
    // Structured cloning loses prepared-scene identity. Reapply foundation
    // lifts once from the filtered editor inputs when available. Retain
    // inverse projection for other callers and require an exact match.
    const { authored } = data
    let prepared = prepareSpatialScene(authored
      ? { ...scene, floors: scene.floors.map((view, i) => ({ ...view, ...authored[i] })) }
      : scene)
    let exact = sameJsonValue(prepared, scene)
    if (!exact && !authored) {
      prepared = prepareSpatialScene({ ...scene, floors: restoreSupportHeights(scene.floors, prepared) })
      exact = sameJsonValue(prepared, scene)
    }
    if (exact) scene = prepared
    if (!exact || data.useMainPlan) {
      reply({ kind: 'plans', plans: null, exact })
      if (exact) tileBake = startTiles()
      return
    }
    for (const view of scene.floors) {
      if (data.local && !limits.some(limit => limit.floorId === view.floor.id)) continue
      if (hasRockMassHosts(view)) plans.set(view.floor.id, compileRockMassPlan(view, scene))
    }
    reply({ kind: 'plans', plans: [...plans.values()], exact })
    bakeContacts()
  } else if (data.kind === 'plans') {
    for (const plan of data.plans) plans.set(plan.floorId, plan)
    if (tileBake) tileBake.contacts()
    else bakeContacts()
  } else if (data.kind === 'contacts') {
    tileBake?.stop(true)
  } else if (data.kind === 'sky') {
    tileBake?.stop(true)
    const result = bakeSkyVisibility(data.input, { quality: data.quality }, () => performance.now())
    reply({ kind: 'sky', id: data.id, result }, [result.visibility.buffer])
  } else {
    tileBake?.stop(true)
    const { floorId } = data.surfaces
    const view = scene.floors.find(v => v.floor.id === floorId)!
    const plan = planEdgeEcology({ view, scene, geology: compileGeology(scene), quality,
      rockPlan: plans.get(floorId), contacts: contacts.get(floorId), surfaces: data.surfaces })
    reply({ kind: 'ecology', id: data.id, plan })
  }
}
