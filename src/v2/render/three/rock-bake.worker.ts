import { sameJsonValue, type AudienceSceneV2 } from '@sceneweave/core'
import {
  bakeSkyVisibility, compileGeology, compileRockContacts, compileRockMassPlan, hasRockMassHosts,
  planEdgeEcology, prepareSpatialScene, type RockContactFieldV3, type RockMassPlanV3,
} from '@sceneweave/terrain'
import type { RockBakeRequest, RockBakeResponse } from './rock-bake.js'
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

self.onmessage = ({ data }: MessageEvent<RockBakeRequest>) => {
  if (data.kind === 'prepare') {
    plans.clear()
    contacts.clear()
    quality = data.quality
    limits = data.limits
    scene = data.scene
    // A structured clone loses the terrain package's prepared-scene identity.
    // Some supported rooms would be offset a second time. Recover their
    // authored heights, then require exact reprojection. Otherwise the
    // owner falls back to the authoritative main-thread kernels.
    let prepared = prepareSpatialScene(scene)
    if (!sameJsonValue(prepared, scene)) {
      prepared = prepareSpatialScene({ ...scene, floors: restoreSupportHeights(scene.floors, prepared) })
    }
    const exact = sameJsonValue(prepared, scene)
    if (exact) scene = prepared
    if (!exact || data.useMainPlan) return reply({ kind: 'plans', plans: null, exact })
    for (const view of scene.floors) {
      if (hasRockMassHosts(view)) plans.set(view.floor.id, compileRockMassPlan(view, scene))
    }
    reply({ kind: 'plans', plans: [...plans.values()], exact })
    bakeContacts()
  } else if (data.kind === 'plans') {
    for (const plan of data.plans) plans.set(plan.floorId, plan)
    bakeContacts()
  } else if (data.kind === 'sky') {
    const result = bakeSkyVisibility(data.input, { quality }, () => performance.now())
    reply({ kind: 'sky', id: data.id, result }, [result.visibility.buffer])
  } else {
    const { floorId } = data.surfaces
    const view = scene.floors.find(v => v.floor.id === floorId)!
    const plan = planEdgeEcology({ view, scene, geology: compileGeology(scene), quality,
      rockPlan: plans.get(floorId), contacts: contacts.get(floorId), surfaces: data.surfaces })
    reply({ kind: 'ecology', id: data.id, plan })
  }
}
