import type * as THREE from 'three'
import { distancePointToSegmentMm, type SolidIntervalV2, type WorldViewV2 } from '@sceneweave/core'
import { geologyForView, planEdgeEcology } from '@sceneweave/terrain'
import { mountEdgeEcology } from './edge-foliage.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'

interface Cluster {
  arcMm: number
  perimeterMm: number
  widthMm: number
  spacingMm: number
  anchors: {
    x: number
    y: number
    nx: number
    ny: number
    elevationMm: number
    thickness: number
    seed: number
    density: number
    turf?: number
  }[]
}

/** Compatibility for clients inspecting excavated island columns. */
export function connectedLip(host: readonly SolidIntervalV2[], visible: readonly SolidIntervalV2[], owner?: string) {
  const patch = host.findLast(s => s.bottom === 'floating-rock' && s.bottomEntityId === owner && s.top === 'ground')
  if (!patch) return
  return visible.findLast(s => s.top === patch.top && s.entityId === patch.entityId &&
    Math.abs(s.topElevationMm - patch.topElevationMm) < .001 &&
    (s.bottom === 'excavation-ceiling' || s.bottom === 'floating-rock' && s.bottomEntityId === owner))
}

/** Project accepted floating cascades into the original diagnostic shape.
 * Outline distances supply metadata only. All placement belongs to terrain. */
export function planHangingRoots(view: WorldViewV2): Cluster[] {
  if (view.floor.terrainDomain !== 'patches') return []
  const geology = geologyForView(view)
  const plan = planEdgeEcology({ view, geology })
  const rims = geology.patchOutlines(view.floor.id).map(([ring]) => {
    const edges = ring.map((a, i) => ({ a, b: ring[(i + 1) % ring.length] }))
    const perimeter = edges.reduce((d, { a, b }) => d + Math.hypot(b.x - a.x, b.y - a.y), 0)
    return { edges, perimeter }
  })
  const clusters: Cluster[] = []
  for (const cascade of plan.cascades) {
    const pocket = plan.pockets.find(p => p.id === cascade.pocketId)
    if (pocket?.hostKind !== 'floating-island') continue
    const area = view.terrainAreas.find(a => a.id === pocket.hostId)
    const support = area?.groundSupport
    const anchors = cascade.branches.map(b => {
      const { positionMm: p, outward } = b.stations[0]
      const lip = connectedLip(geology.terrainIntervalsAt(view.floor.id, p, 'host'),
        geology.terrainIntervalsAt(view.floor.id, p, 'excavated'), pocket.hostId)
      return {
        x: p.x, y: p.y, nx: outward.x, ny: outward.y, elevationMm: lip?.topElevationMm ?? p.elevationMm,
        thickness: lip ? lip.topElevationMm - lip.bottomElevationMm : pocket.sections[0].thicknessMm,
        seed: support && 'seed' in support ? support.seed ?? b.seed : b.seed,
        density: support && 'rootDensity' in support ? support.rootDensity ?? .48 : .48, turf: pocket.lushness,
      }
    })
    let perimeterMm = 0, distance = Infinity
    for (const rim of rims) for (const { a, b } of rim.edges) {
      const d = distancePointToSegmentMm(anchors[0], a, b).distMm
      if (d < distance) {
        distance = d
        perimeterMm = rim.perimeter
      }
    }
    const center = pocket.arcStartMm + pocket.arcLengthMm / 2
    clusters.push({
      arcMm: perimeterMm ? center % perimeterMm : center, perimeterMm, widthMm: cascade.widthMm,
      spacingMm: pocket.arcLengthMm / 2, anchors,
    })
  }
  return clusters
}

export function hangingRoots(view: WorldViewV2, quality: ThreeQuality, tracker: ResourceTracker, group: THREE.Group) {
  if (view.floor.terrainDomain !== 'patches') return
  const plan = planEdgeEcology({ view, quality })
  mountEdgeEcology(group, plan, view, tracker, quality)
}
