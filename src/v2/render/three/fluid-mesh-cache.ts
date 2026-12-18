import type { WorldViewV2 } from '@sceneweave/core'
import type { FluidProfile, FluidSample } from '@sceneweave/terrain'
import type { PlanRing } from './architecture.js'
import type { BuildSteps } from './build-steps.js'
import { fluidTessellation, type FluidBedCache } from './fluid-bed.js'
import type { DecorationFlowCache } from './fluid-decorations.js'
import type { ThreeQuality } from './prop-adapter.js'

function* sampleTessellation(profile: FluidProfile, tessellation: ReturnType<typeof fluidTessellation>): BuildSteps<FluidSample[]> {
  const { points, indices } = tessellation
  // A single winding river can fill the entire point budget. Let the
  // viewport scheduler split both the interior and the clipped edge pass.
  const samples = new Array<FluidSample>(points.length)
  for (let i = 0; i < points.length; i++) {
    if (i % 256 === 0) yield
    const [x, z] = points[i]
    samples[i] = profile.sample(x * 1000, z * 1000)
  }
  // Vertices are Float32 in the mesh. Probe a fraction of a millimetre inside the clipped face
  // when a rounded point falls just across a shared boundary.
  for (let i = 0; i < indices.length; i += 3) {
    if (i % (3 * 512) === 0) yield
    const a = indices[i], b = indices[i + 1], c = indices[i + 2]
    if (samples[a].visible && samples[b].visible && samples[c].visible) continue
    const cx = (points[a][0] + points[b][0] + points[c][0]) / 3
    const cz = (points[a][1] + points[b][1] + points[c][1]) / 3
    for (const vertex of [a, b, c]) {
      if (samples[vertex].visible) continue
      const [x, z] = points[vertex]
      const distance = Math.hypot(cx - x, cz - z)
      if (!distance) continue
      const inset = Math.min(0.35, 0.0008 / distance)
      const interior = profile.sample((x + (cx - x) * inset) * 1000, (z + (cz - z) * inset) * 1000)
      if (interior.visible || !samples[vertex].inside && interior.inside) samples[vertex] = interior
    }
  }
  return samples
}

interface CachedMesh {
  areaId: string
  shape: string
  geometry: ReturnType<typeof fluidTessellation>
  field?: {
    key: readonly string[]
    samples: FluidSample[]
    size: number
    probes: Probe[]
    shore: Probe[]
    bed: FluidBedCache
    flow: DecorationFlowCache
  }
}

interface Probe { x: number; z: number; sample: FluidSample }

/** Terrain edits can change both the shoreline cuts and the sequence of
 * decoration candidates. Never reuse by ordinal alone, or cache a height. */
function pointSampler(profile: FluidProfile, probes: Probe[], capacity: number) {
  let next = 0
  return (x: number, z: number) => {
    const index = next++
    const probe = probes[index]
    if (probe && probe.x === x && probe.z === z) return probe.sample
    const sample = profile.sample(x, z)
    if (index < capacity) probes[index] = { x, z, sample }
    return sample
  }
}

function samplers(profile: FluidProfile, field?: CachedMesh['field']) {
  if (!field) return { sampleDecoration: profile.sample, sampleShore: profile.sample }
  return {
    sampleDecoration: pointSampler(profile, field.probes, field.samples.length),
    sampleShore: pointSampler(profile, field.shore, Math.min(4096, field.samples.length)),
  }
}

/** Only the CPU field and triangulation survive edits. Never retain the view, materials or scene objects. */
export class FluidMeshCache {
  private scope?: string
  private readonly entries = new Map<string, CachedMesh>()
  private vertices = 0
  private keyChars = 0
  private generation = 0

  clear() {
    this.generation++
    this.entries.clear()
    this.vertices = 0
    this.keyChars = 0
    this.scope = undefined
  }

  begin(view: WorldViewV2, ids: ReadonlySet<string>) {
    this.generation++
    const scope = JSON.stringify([view.sourceId, view.audience, view.floor.id])
    if (!ids.size || view.privacyMasks.length) return this.clear()
    if (scope !== this.scope) this.clear()
    this.scope = scope
    for (const [slot, entry] of this.entries) if (!ids.has(entry.areaId)) this.forget(slot)
  }

  private forget(slot: string) {
    const previous = this.entries.get(slot)
    if (previous) {
      this.vertices -= previous.geometry.points.length
      this.keyChars -= previous.shape.length + (previous.field?.size ?? 0)
      this.entries.delete(slot)
    }
  }

  *mesh(profile: FluidProfile, polygons: PlanRing[][], quality: ThreeQuality, budget: number) {
    const generation = this.generation
    const areaId = profile.area.id
    const slot = quality + '/' + areaId
    const key = this.scope ? profile.sampleKey() : undefined
    // A moved pier can change bank contacts and flow without changing a
    // single triangle. Only reuse the exact clipped footprint and grid.
    const shape = this.scope && JSON.stringify([budget, profile.boundsMm, polygons])
    const previous = this.entries.get(slot)
    const matching = previous && previous.shape === shape ? previous : undefined
    const hit = matching?.field
    if (matching && hit && key && hit.key.length === key.length && key.every((part, i) => part === hit.key[i])) {
      return { geometry: matching.geometry, samples: hit.samples, bed: hit.bed, flow: hit.flow, ...samplers(profile, hit) }
    }
    const geometry = matching?.geometry ?? fluidTessellation(profile, polygons, quality, budget)
    const samples = yield* sampleTessellation(profile, geometry)
    // Publish only a complete result. A cancelled build must leave the last
    // valid entry intact and a superseded one must not populate a new view.
    if (generation !== this.generation) return { geometry, samples, ...samplers(profile), bed: undefined, flow: undefined }
    this.forget(slot)
    // Bound all keys together so a main channel can borrow several banks.
    // Even without a cacheable field the horizontal cuts are reusable.
    const available = 3_000_000 - this.keyChars
    let field: CachedMesh['field']
    if (shape && shape.length < Math.min(180_000, available) && this.vertices + samples.length <= 32_000 && this.entries.size < 32) {
      const size = key?.reduce((sum, part) => sum + part.length, 0) ?? 0
      if (key && size + shape.length <= available) field = { key, samples, size, probes: [], shore: [], bed: {}, flow: {} }
      this.entries.set(slot, { areaId, shape, geometry, field })
      this.keyChars += shape.length + (field?.size ?? 0)
      this.vertices += samples.length
    }
    return { geometry, samples, ...samplers(profile, field), bed: field?.bed, flow: field?.flow }
  }
}
