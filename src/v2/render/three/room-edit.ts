import * as THREE from 'three'
import { sameJsonValue, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { fluidContactMarginMm, type RoofShelter } from '@sceneweave/terrain'
import type { ArchitectureScene } from './architecture.js'
import type { MountedArchitecture } from './floor-mount.js'

function extent(ring: readonly PointMm[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { x, y } of ring) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  return { left, top, right, bottom }
}

/** A shared wall or an overlapping roof requires a full architecture solve,
 * but does not by itself invalidate a level floor. Compare the same ordered
 * set of room and wall contacts that the water builder can actually see. */
export function sameFlatGround(before: WorldViewV2, view: WorldViewV2) {
  if (view.audience !== 'gm' || view.relations?.enabled || view.derivedRelations || view.floor.nature ||
    view.privacyMasks.length || view.privacyVolumes?.length || view.paths.length || view.enclosures?.length ||
    view.excavations?.length || view.escarpments?.length || view.floor.terrainDomain || view.floor.surfaceHostFloorId ||
    view.environment.landscape || view.environment.stageMode === 'landscape' ||
    // An empty rectangular floor may enable the first-stroke sculpt grid.
    !view.rooms.length && view.terrainAreas.length === 1 ||
    !sameJsonValue({ ...view, rooms: before.rooms, buildings: before.buildings, walls: before.walls }, before)) return false
  const banks = view.terrainAreas.filter(a => a.kind === 'water').map(a => extent(a.polygonMm))
  const near = (ring: readonly PointMm[], pad = 0) => {
    const box = extent(ring)
    const margin = fluidContactMarginMm + pad
    return banks.some(b => box.left <= b.right + margin && box.right >= b.left - margin &&
      box.top <= b.bottom + margin && box.bottom >= b.top - margin)
  }
  const base = (v: WorldViewV2) => {
    let lowest = v.floor.elevationMm
    for (const room of v.rooms) lowest = Math.min(lowest, room.elevationMm)
    for (const wall of v.walls) lowest = Math.min(lowest, wall.elevationMm)
    return lowest
  }
  if (base(before) !== base(view)) return false
  if (!banks.length) return true
  const contacts = (v: WorldViewV2) => [
    v.rooms.filter(room => near(room.polygonMm)),
    v.walls.filter(wall => near([wall.startMm, wall.endMm], wall.thicknessMm / 2)),
  ]
  return sameJsonValue(contacts(before), contacts(view))
}

/** Only append a freestanding building. Touching roofs, shared walls,
 * relation geometry and nearby banks need the ordinary whole-floor solve. */
export function isolatedRoom(before: WorldViewV2, view: WorldViewV2) {
  const room = view.rooms.at(-1), building = view.buildings.at(-1)
  if (!room || !building || before.audience !== 'gm' || view.rooms.length !== before.rooms.length + 1 ||
    view.buildings.length !== before.buildings.length + 1 || building.roomIds.length !== 1 ||
    room.buildingId !== building.id || building.roomIds[0] !== room.id || room.frontage || room.tower ||
    room.storeySection || building.profile || view.relations?.enabled || view.derivedRelations ||
    view.privacyMasks.length || view.privacyVolumes?.length || view.paths.length || view.enclosures?.length ||
    view.terrainAreas.some(a => a.townSurface) || room.elevationMm < view.floor.elevationMm ||
    !sameJsonValue({ ...view, rooms: view.rooms.slice(0, -1), buildings: view.buildings.slice(0, -1), walls: before.walls }, before)) return
  const walls = view.walls.filter(w => w.roomIds.includes(room.id))
  if (!walls.length || walls.some(w => w.roomIds.length !== 1 || w.elevationMm < view.floor.elevationMm) ||
    !sameJsonValue(before.walls, view.walls.filter(w => !w.roomIds.includes(room.id)))) return
  const box = extent(room.polygonMm)
  const near = (ring: readonly PointMm[], margin: number) => {
    const b = extent(ring)
    return box.left <= b.right + margin && box.right >= b.left - margin &&
      box.top <= b.bottom + margin && box.bottom >= b.top - margin
  }
  const margin = 1 + Math.max(building.roof.overhangMm, ...walls.map(w => w.thicknessMm))
  const roofs = new Map(before.buildings.map(b => [b.id, b.roof.overhangMm]))
  if (before.rooms.some(r => r.frontage || r.tower || r.storeySection ||
      near(r.polygonMm, margin + (r.buildingId && roofs.get(r.buildingId) || 0))) ||
    before.walls.some(w => near([w.startMm, w.endMm], margin + w.thicknessMm)) ||
    view.terrainAreas.some(a => a.kind === 'water' && near(a.polygonMm, margin + fluidContactMarginMm))) return
  return { ...view, buildings: [building], rooms: [room], walls }
}

function shelter(a?: RoofShelter, b?: RoofShelter): RoofShelter | undefined {
  if (!a || !b) return a ?? b
  return {
    maxHeight: Math.max(a.maxHeight, b.maxHeight),
    contains: (...p) => a.contains(...p) || b.contains(...p),
    exposedFraction: (...p) => Math.min(a.exposedFraction(...p), b.exposedFraction(...p)),
  }
}

/** Keep the street's draw batches. The new room renders its own source
 * meshes until the next structural rebuild. Only one addition is retained. */
export function joinRoom(base: MountedArchitecture, extra: MountedArchitecture) {
  const a = base.architecture, b = extra.architecture
  const group = new THREE.Group()
  group.name = 'architecture'
  const architecture: ArchitectureScene = {
    group, roofShelter: shelter(a.roofShelter, b.roofShelter),
    exteriorLights: [...a.exteriorLights ?? [], ...b.exteriorLights ?? []],
    applyRoofMode(...args) { a.applyRoofMode(...args); b.applyRoofMode(...args) },
    setWindowLighting(...args) { a.setWindowLighting(...args); b.setWindowLighting(...args) },
    updateWind(...args) { a.updateWind(...args); b.updateWind(...args) },
    updateDetails: a.updateDetails && b.updateDetails ? (camera, frame) => {
      const first = a.updateDetails!(camera, frame), last = b.updateDetails!(camera, frame)
      return { tileInstances: first.tileInstances + last.tileInstances, clippedTiles: first.clippedTiles + last.clippedTiles,
        nearBuildings: first.nearBuildings + last.nearBuildings, pending: first.pending || last.pending,
        revision: first.revision + last.revision }
    } : a.updateDetails ?? b.updateDetails,
  }
  const applyArchitecture: MountedArchitecture['applyArchitecture'] = (...args) => {
    base.applyArchitecture(...args)
    extra.applyArchitecture(...args)
  }
  return { architecture, applyArchitecture }
}
