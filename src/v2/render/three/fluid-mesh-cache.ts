import type { BoundsMm, WorldViewV2 } from '@sceneweave/core'
import type { FluidProfile, FluidSample } from '@sceneweave/terrain'
import type { PlanRing } from './architecture.js'
import type { BuildSteps } from './build-steps.js'
import { fluidTessellation, type FluidBedCache, type FluidGeometryData } from './fluid-bed.js'
import type { FluidDecorationCache } from './fluid-decorations.js'
import type { ThreeQuality } from './prop-adapter.js'

interface Wake { key: string; bounds: BoundsMm }
type Insets = Map<number, [number, number]>
type WakeUpdate = NonNullable<ReturnType<NonNullable<FluidProfile['sampleInputs']>>>['updateWake']

/** Compare in the same order used for overlapping obstacles. Removing
 * or moving a pier invalidates its old wake as well as its new one. */
function changedWakes(before: readonly Wake[], after: readonly Wake[]) {
  let first = 0, oldEnd = before.length, end = after.length
  while (first < oldEnd && first < end && before[first].key === after[first].key) first++
  if (first === oldEnd && first === end) return
  while (first < oldEnd && first < end && before[oldEnd - 1].key === after[end - 1].key) {
    oldEnd--
    end--
  }
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  function include({ bounds: { x, y, width, height } }: Wake) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + width)
    bottom = Math.max(bottom, y + height)
  }
  for (let i = first; i < oldEnd; i++) include(before[i])
  for (let i = first; i < end; i++) include(after[i])
  const spans = oldEnd - first + end - first
  const candidates = spans > 1 && spans <= 8 ? before.slice(first, oldEnd).concat(after.slice(first, end)) : undefined
  return (x: number, y: number) => {
    if (x < left || x > right || y < top || y > bottom) return false
    if (!candidates) return true
    for (const { bounds: b } of candidates) {
      if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) return true
    }
    return false
  }
}

function* sampleTessellation(profile: FluidProfile, tessellation: ReturnType<typeof fluidTessellation>,
  insets: Insets, local?: { samples: FluidSample[]; affected(x: number, y: number): boolean; update: WakeUpdate }): BuildSteps<FluidSample[]> {
  const { points, indices } = tessellation
  if (local) {
    // The field owns visibility and hence the original inset choice. Never
    // apply a new wake at the rounded vertex of a clipped triangle.
    const samples = local.samples.slice()
    for (let i = 0; i < samples.length; i++) {
      if (i % 512 === 0) yield
      const inset = insets.get(i)
      const x = inset ? inset[0] : points[i][0] * 1000
      const y = inset ? inset[1] : points[i][1] * 1000
      if (local.affected(x, y)) samples[i] = local.update(x, y, samples[i])
    }
    return samples
  }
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
      const px = (x + (cx - x) * inset) * 1000, py = (z + (cz - z) * inset) * 1000
      const interior = profile.sample(px, py)
      if (interior.visible || !samples[vertex].inside && interior.inside) {
        samples[vertex] = interior
        insets.set(vertex, [px, py])
      }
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
    wakes: readonly Wake[]
    samples: FluidSample[]
    insets: Insets
    size: number
    probes: Probe[]
    shore: Probe[]
    bed: FluidBedCache
    decorations: FluidDecorationCache
    surface: FluidSurfaceCache
  }
}

/** The owner already checks the clipped tessellation, field and audience.
 * These are private copies, independent of mounted attributes and draw state. */
export interface FluidSurfaceCache {
  previous?: {
    key: string
    heights: Float64Array
    geometry: FluidGeometryData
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

function meshInputs(profile: FluidProfile, field?: CachedMesh['field']) {
  return {
    sampleDecoration: field ? pointSampler(profile, field.probes, field.samples.length) : profile.sample,
    sampleShore: field ? pointSampler(profile, field.shore, Math.min(4096, field.samples.length)) : profile.sample,
    bed: field?.bed, decorations: field?.decorations, surface: field?.surface,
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
    if (!ids.size || view.privacyMasks.length || view.privacyVolumes?.length) {
      this.clear()
      return this.generation
    }
    if (scope !== this.scope) this.clear()
    this.scope = scope
    for (const [slot, entry] of this.entries) if (!ids.has(entry.areaId)) this.forget(slot)
    return this.generation
  }

  private forget(slot: string) {
    const previous = this.entries.get(slot)
    if (previous) {
      this.vertices -= previous.geometry.points.length
      this.keyChars -= previous.shape.length + (previous.field?.size ?? 0)
      this.entries.delete(slot)
    }
  }

  *mesh(profile: FluidProfile, polygons: PlanRing[][], quality: ThreeQuality, budget: number, generation = this.generation) {
    const areaId = profile.area.id
    const slot = quality + '/' + areaId
    // The owner can be superseded before the first step, or between two
    // basins. Neither read nor publish data belonging to the newer view.
    const active = this.scope !== undefined && generation === this.generation
    const inputs = active ? profile.sampleInputs?.() : undefined
    const key = active && !profile.sampleInputs ? profile.sampleKey() : inputs?.field
    const wakes = inputs?.wakes ?? []
    // A moved pier can change bank contacts and flow without changing a
    // single triangle. Only reuse the exact clipped footprint and grid.
    const shape = active ? JSON.stringify([budget, profile.boundsMm, polygons]) : undefined
    const previous = active ? this.entries.get(slot) : undefined
    const matching = previous && previous.shape === shape ? previous : undefined
    const known = matching?.field
    const hit = known && key && known.key.length === key.length && key.every((part, i) => part === known.key[i]) ? known : undefined
    const affected = hit && changedWakes(hit.wakes, wakes)
    if (matching && hit && !affected) {
      return { geometry: matching.geometry, samples: hit.samples, ...meshInputs(profile, hit) }
    }
    const geometry = matching?.geometry ?? fluidTessellation(profile, polygons, quality, budget)
    const insets: Insets = hit?.insets ?? new Map()
    const local = hit && affected && inputs ? { samples: hit.samples, affected, update: inputs.updateWake } : undefined
    const samples = yield* sampleTessellation(profile, geometry, insets, local)
    // Publish only a complete result. A cancelled build must leave the last
    // valid entry intact and a superseded one must not populate a new view.
    if (generation !== this.generation) return { geometry, samples, ...meshInputs(profile) }
    this.forget(slot)
    // Bound all keys together so a main channel can borrow several banks.
    // Even without a cacheable field the horizontal cuts are reusable.
    const available = 3_000_000 - this.keyChars
    let field: CachedMesh['field']
    if (shape && shape.length < Math.min(180_000, available) && this.vertices + samples.length <= 32_000 && this.entries.size < 32) {
      const size = (key?.reduce((sum, part) => sum + part.length, 0) ?? 0) + wakes.reduce((sum, wake) => sum + wake.key.length, 0)
      // Current affects the surface and decoration flow. Bed vertices and
      // stone placement read only depth, bank and independently checked
      // ground heights. No old flow texture can survive a changed wake.
      const retain = (probes?: Probe[]) => local && probes ? probes.map(probe => {
        const { x, z, sample } = probe
        if (!local.affected(x, z)) return probe
        const updated = local.update(x, z, sample)
        return updated === sample ? probe : { x, z, sample: updated }
      }) : []
      if (key && size + shape.length <= available) field = { key, wakes, samples, insets, size,
        probes: retain(hit?.probes), shore: retain(hit?.shore),
        bed: { ...hit?.bed }, decorations: { placement: hit?.decorations.placement }, surface: {} }
      this.entries.set(slot, { areaId, shape, geometry, field })
      this.keyChars += shape.length + (field?.size ?? 0)
      this.vertices += samples.length
    }
    return { geometry, samples, ...meshInputs(profile, field) }
  }
}
