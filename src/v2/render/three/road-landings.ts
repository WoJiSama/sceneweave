import * as THREE from 'three'
import type { PathV2, WorldViewV2 } from '@sceneweave/core'
import { projectRoadEndsMm, roadEdgeWidthMm, roadEndSectionsMm, roadLandingsMm, type RoadJoinMm } from '@sceneweave/terrain'
import type { PathCurve } from './path-profile.js'

export interface RoadJoin extends RoadJoinMm {
  center: THREE.Vector2
}

export type RoadJoins = [start: RoadJoin | undefined, end: RoadJoin | undefined]

export const roadEdgeWidth = roadEdgeWidthMm / 1000

export function roadLandings(view: WorldViewV2, bridges: readonly { path: PathV2 }[]): ReturnType<typeof roadLandingsMm> {
  return roadLandingsMm(view, bridges.map(bridge => bridge.path))
}

function joinInMeters(join: RoadJoinMm | undefined): RoadJoin | undefined {
  if (join) return { ...join, center: new THREE.Vector2(join.centerMm.x / 1000, join.centerMm.y / 1000) }
}

export function matchRoadLandings(path: PathV2, _curve: PathCurve, landings: ReturnType<typeof roadLandingsMm>): RoadJoins {
  const ends = projectRoadEndsMm(path, landings)
  return [joinInMeters(ends?.[0].join), joinInMeters(ends?.[1].join)]
}

export function roadEndStations(center: THREE.Vector2, direction: THREE.Vector2, halfWidth: number, spacing: number, sign: number, join?: RoadJoin) {
  const end = { centerMm: { x: center.x * 1000, y: center.y * 1000 }, across: { x: -direction.y, y: direction.x },
    outward: { x: direction.x * sign, y: direction.y * sign }, join }
  return roadEndSectionsMm(end, halfWidth * 1000, spacing * 1000).map(section => ({
    center: new THREE.Vector2(section.centerMm.x / 1000, section.centerMm.y / 1000),
    across: new THREE.Vector2(section.across.x, section.across.y),
    halfWidth: section.halfWidthMm / 1000,
    travel: section.travelMm / 1000,
  }))
}
