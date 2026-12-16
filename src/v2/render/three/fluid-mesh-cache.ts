import type { WorldViewV2 } from '@sceneweave/core'
import type { FluidProfile, FluidSample } from '@sceneweave/terrain'
import type { PlanRing } from './architecture.js'
import { fluidTessellation } from './fluid-bed.js'
import type { ThreeQuality } from './prop-adapter.js'

function sampleTessellation(profile: FluidProfile, tessellation: ReturnType<typeof fluidTessellation>): FluidSample[] {
  const { points, indices } = tessellation
  const samples = points.map(([x, z]) => profile.sample(x * 1000, z * 1000))
  // Vertices are Float32 in the mesh. Probe a fraction of a millimetre inside the clipped face
  // when a rounded point falls just across a shared boundary.
  for (let i = 0; i < indices.length; i += 3) {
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
  key: string
  shape: string
  geometry: ReturnType<typeof fluidTessellation>
  samples: FluidSample[]
}

/** Only the CPU field and triangulation survive edits. Never retain the view, materials or scene objects. */
export class FluidMeshCache {
  private scope?: string
  private readonly entries = new Map<string, CachedMesh>()
  private vertices = 0

  clear() {
    this.entries.clear()
    this.vertices = 0
    this.scope = undefined
  }

  begin(view: WorldViewV2, ids: ReadonlySet<string>) {
    const scope = JSON.stringify([view.sourceId, view.audience, view.floor.id])
    if (scope !== this.scope || !ids.size || view.privacyMasks.length) this.clear()
    this.scope = scope
    for (const [slot, entry] of this.entries) if (!ids.has(entry.areaId)) this.forget(slot)
  }

  private forget(slot: string) {
    const previous = this.entries.get(slot)
    if (previous) {
      this.vertices -= previous.samples.length
      this.entries.delete(slot)
    }
  }

  mesh(profile: FluidProfile, polygons: PlanRing[][], quality: ThreeQuality, budget: number) {
    const areaId = profile.area.id
    const slot = quality + '/' + areaId
    const key = this.scope && profile.sampleKey()
    // A moved pier can change bank contacts and flow without changing a
    // single triangle. Only reuse the exact clipped footprint and grid.
    const shape = key && JSON.stringify([budget, profile.boundsMm, polygons])
    const previous = this.entries.get(slot)
    const matching = previous && previous.shape === shape ? previous : undefined
    if (matching && matching.key === key) return matching
    this.forget(slot)
    const geometry = matching?.geometry ?? fluidTessellation(profile, polygons, quality, budget)
    const samples = sampleTessellation(profile, geometry)
    if (key && shape && this.vertices + samples.length <= 32_000 && this.entries.size < 32 && key.length + shape.length < 180_000) {
      this.entries.set(slot, { areaId, key, shape, geometry, samples })
      this.vertices += samples.length
    }
    return { geometry, samples }
  }
}
