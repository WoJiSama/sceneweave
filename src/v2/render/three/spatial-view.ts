import * as THREE from 'three'
import { isLayerHidden, propFixtureGlow, propModuleKind, sameJsonValue, type PointMm, type SpatialQueryV2, type WorldPointMm, type WorldViewV2 } from '@sceneweave/core'
import { bindGeologyToView, geologyForView, isWindTree, propContactChanges, type RoofShelter } from '@sceneweave/terrain'
import type { ThemePackLoadOptions } from './pack-context.js'
import { bindRockMassScene, hasEdgeEcologyHost } from './rock-mass-render.js'
import { spatialRoofShelter } from './weather-shelter.js'

type Context = NonNullable<ThemePackLoadOptions['spatial']>

export function worldPointMm(v: THREE.Vector3): WorldPointMm {
  return { x: Math.round(v.x * 1000), y: Math.round(v.z * 1000), elevationMm: Math.round(v.y * 1000) }
}

export function spaceVector(p: WorldPointMm) {
  return new THREE.Vector3(p.x / 1000, p.elevationMm / 1000, p.y / 1000)
}

/** The host may pass a layer-filtered copy. Never bind a GM field to a player floor. */
export function spatialViews(view: WorldViewV2, context?: Context, overviewOnly = false) {
  if (!context) return { view, siblings: [] as WorldViewV2[] }
  const { scene, composition } = context
  if (scene.audience !== view.audience || scene.sourceId !== view.sourceId
    || !scene.floors.some(v => v.floor.id === view.floor.id)
    || scene.floors.some(v => v.sourceId !== view.sourceId || v.audience !== view.audience)) {
    throw new Error('不能跨受众或工程合并楼层')
  }
  const world = composition === 'world'
  const enclosures = (world ? scene.enclosures : view.enclosures ?? []).filter(e => !isLayerHidden(view.layers, e.layerId))
  const geology = !overviewOnly && geologyForView(scene.floors.find(v => v.floor.id === view.floor.id)!)
  function bind(copy: WorldViewV2) {
    if (!geology) return
    bindGeologyToView(copy, geology)
    bindRockMassScene(copy, scene)
  }
  const siblings = world ? scene.floors.filter(v => v.floor.id !== view.floor.id).map(v => {
    // The active layer owns the only copy of each mask and shell.
    const copy = { ...v, enclosures, privacyVolumes: [], privacyMasks: v.privacyMasks }
    bind(copy)
    return copy
  }) : []
  const copy = { ...view, enclosures, ...(world && { privacyVolumes: [...scene.privacyVolumes] }) }
  bind(copy)
  return { view: copy, siblings }
}

/** Compare visibility at both ends before allowing a previous GM frame to
 * remain interactive. A new object need not invalidate an entire floor, but
 * a change of the disclosure of an existing object always does. */
export function sameFloorPrivacy(a: WorldViewV2, b: WorldViewV2) {
  if (a === b) return true
  if (a.audience !== b.audience || a.sourceId !== b.sourceId || a.floor.id !== b.floor.id ||
    a.floor.visibility !== b.floor.visibility || !sameJsonValue(a.layers, b.layers) ||
    !sameJsonValue(a.privacyVolumes, b.privacyVolumes) || !sameJsonValue(a.privacyMasks, b.privacyMasks)) return false
  for (const key of ['buildings', 'rooms', 'props', 'lights', 'paths', 'terrainAreas', 'excavations', 'escarpments', 'enclosures', 'notes'] as const) {
    if (a[key] === b[key]) continue
    const before = new Map<string, { visibility: string; layerId?: string }>()
    for (const item of a[key] ?? []) before.set(item.id, item)
    for (const item of b[key] ?? []) {
      const old = before.get(item.id)
      if (old && (old.visibility !== item.visibility || old.layerId !== ('layerId' in item ? item.layerId : undefined))) return false
    }
  }
  if (a.walls !== b.walls) {
    const secrets = (view: WorldViewV2) => view.walls.flatMap(w => w.openings.filter(o => o.secret && !o.revealed).map(o => [w.id, o.id]))
    if (!sameJsonValue(secrets(a), secrets(b))) return false
  }
  return true
}

export function sameSpatialPrivacy(a?: Context, b?: Context) {
  if (!a || !b) return !a && !b
  const p = a.scene, q = b.scene
  return p === q || (p.sourceId === q.sourceId && p.audience === q.audience && p.floors.length === q.floors.length &&
    sameJsonValue(p.privacyVolumes, q.privacyVolumes) && p.floors.every((v, i) => sameFloorPrivacy(v, q.floors[i])))
}

/** The first sculpt on a legacy map can introduce a spatial projection.
 * Keep the current GM frame while preparing that projection or its undo,
 * only when the one visible floor has exactly the same disclosure rules. */
export function sameSingleFloorPrivacy(before: WorldViewV2, after: WorldViewV2, a?: Context, b?: Context) {
  const context = a ?? b
  if (!context || (a && b) || context.staticExport || context.composition !== 'single' ||
    before.audience !== 'gm' || after.audience !== 'gm' || before.privacyMasks.length || after.privacyMasks.length ||
    before.privacyVolumes?.length || after.privacyVolumes?.length) return false
  const { scene } = context
  return scene.audience === 'gm' && scene.sourceId === before.sourceId && !scene.privacyVolumes.length &&
    scene.floors.length === 1 && sameFloorPrivacy(before, after) && sameFloorPrivacy(before, scene.floors[0])
}

function plainLights(before: WorldViewV2, after: WorldViewV2) {
  const old = new Map(before.lights.map(l => [l.id, l]))
  const independent = (l: WorldViewV2['lights'][number]) => !l.roomId && !l.spaceId && l.supportElevationMm === undefined &&
    !isLayerHidden(after.layers, l.layerId)
  for (const light of after.lights) {
    const previous = old.get(light.id)
    old.delete(light.id)
    if (sameJsonValue(previous, light)) continue
    if (!independent(light) || previous && (!independent(previous) || previous.visibility !== light.visibility)) return false
  }
  return [...old.values()].every(independent)
}

/** Only rigid transforms of independent, already mounted objects qualify.
 * Full structural and runoff results still need comparing on rock hosts. */
function plainPoses(before: WorldViewV2, after: WorldViewV2) {
  if (before.props.length !== after.props.length || geologyForView(before) !== geologyForView(after)) return false
  for (let i = 0; i < after.props.length; i++) {
    const a = before.props[i], b = after.props[i]
    if (sameJsonValue(a, b)) continue
    const { positionMm, elevationMm, rotationDeg } = b
    if (!sameJsonValue({ ...a, positionMm, elevationMm, rotationDeg }, b) ||
      b.roomId || b.spaceId || b.supportElevationMm !== undefined || b.mount || b.mountSource || b.pinnedMount ||
      b.pinnedGrowth || b.growth || b.joint || b.bakedJoinGroup || b.autoJoin || b.autoMount || b.autoVegetation ||
      b.fluidContact || b.sightlineSegmentsMm || b.token || b.extras || b.publicBackdrop || b.modelAssetId || b.glow ||
      b.category === 'bridge-rail' || b.volumeKind === 'rail' || b.volumeKind === 'lamp' || propModuleKind(b) === 'lamp' ||
      propFixtureGlow(b) || isWindTree(b) || isLayerHidden(after.layers, b.layerId)) return false
  }
  return propContactChanges(before, after)?.length === 0
}

/** Keep presentation edits local. X-ray shares the active floor and query
 * with single mode. Never cross audience or world boundaries. Geometry carrying privacy,
 * spill landings, landscape or host changes always fails this check. */
export function spatialEdit(a: Context, b: Context, floorId: string) {
  if (a.staticExport || b.staticExport || (a.composition === 'world') !== (b.composition === 'world')
    || a.scene.sourceId !== b.scene.sourceId || a.scene.audience !== b.scene.audience) return
  if (a.scene === b.scene) return 'same'
  const p = a.scene, q = b.scene
  if (p.floors.length !== q.floors.length || !sameJsonValue(p.privacyVolumes, q.privacyVolumes) ||
    !sameJsonValue(p.escarpments, q.escarpments)) return
  const environment = !sameJsonValue(p.environment, q.environment)
  if (environment && (p.environment.globalWaterLevelMm !== q.environment.globalWaterLevelMm
    || p.environment.stageMode !== q.environment.stageMode || !sameJsonValue(p.environment.landscape, q.environment.landscape))) return
  if ((!sameJsonValue(p.cameraViewpoints, q.cameraViewpoints) ||
    environment && !sameJsonValue(p.environment.sky?.lowClouds, q.environment.sky?.lowClouds)) &&
    (p.floors.some(hasEdgeEcologyHost) || q.floors.some(hasEdgeEcologyHost))) return
  const shells = !sameJsonValue(p.enclosures, q.enclosures)
  const cuts = !sameJsonValue(p.excavations, q.excavations)
  let props = false, lights = false
  for (let i = 0; i < p.floors.length; i++) {
    const before = p.floors[i], after = q.floors[i]
    if (before === after) continue
    if (before.floor.id !== after.floor.id || after.audience !== q.audience || after.sourceId !== q.sourceId) return
    const main = after.floor.id === floorId && after.audience === 'gm'
    if (main && !sameJsonValue(before.props, after.props)) props = true
    if (!sameJsonValue({ ...before, environment: after.environment, enclosures: after.enclosures,
      ...(main && { props: after.props, notes: after.notes, lights: after.lights, ...(cuts && { excavations: after.excavations }) }) }, after)) return
    if (main && !sameJsonValue(before.lights, after.lights)) lights = true
  }
  // Any floor can contribute headroom, shelter or a runoff source to another
  // floor's ecology, even in the single-floor projection.
  const ecology = p.floors.some(hasEdgeEcologyHost) || q.floors.some(hasEdgeEcologyHost)
  if (shells && ecology) return
  if (cuts) {
    // A cut can change a roof garden, foundation, spill, mounted light or
    // the ground height of a neighbour. Narrow the swap to the active
    // terrain only when every other support consumer will remain valid.
    if (environment || shells || props || lights || q.audience !== 'gm' || q.floors.some(v => v.floor.surfaceHostFloorId === floorId)) return
    const main = q.floors.find(v => v.floor.id === floorId)
    if (!main) return
    const otherHosts = (scene: Context['scene']) => scene.excavations.filter(c => c.terrainFloorId !== floorId || c.floorId !== floorId)
    if (!sameJsonValue(otherHosts(p), otherHosts(q))) return
    const previous = p.floors.find(v => v.floor.id === floorId)!
    // The engine also excludes resident sibling ecology before swapping a
    // local surface. Test the host itself here, and both outlines below.
    if (hasEdgeEcologyHost(previous) || hasEdgeEcologyHost(main)) return
    const columns = changedExcavationBounds(previous, main)
    if (affectsConstruction(main, columns)) return
    const old = geologyForView(previous)
    const next = geologyForView(main)
    if (b.composition === 'world') {
      const moved = (from: Context['scene'], to: Context['scene']) => from.excavations.some(c =>
        c.terrainFloorId === floorId && !to.excavations.some(other => c.id === other.id && sameJsonValue(c, other))
        && next.supportsPatchAbove(floorId, c.polygonMm))
      if (moved(p, q) || moved(q, p)) return
    }
    // Local cuts only subtract rock inside their footprint. Explicit space
    // references still need checking, as do activation and removal of a host.
    const probe = new THREE.Vector3()
    for (const { positionMm: point, spaceId, supportElevationMm } of main.props) {
      if (columns?.length && !spaceId) {
        probe.set(point.x / 1000, 0, point.y / 1000)
        if (!columns.some(column => column.containsPoint(probe))) continue
      }
      if (old.groundAt(floorId, point, spaceId, supportElevationMm) !== next.groundAt(floorId, point, spaceId, supportElevationMm)) return
    }
    return 'terrain'
  }
  if (props || lights) {
    if (environment || shells || !sameJsonValue(p.cameraViewpoints, q.cameraViewpoints)) return
    const i = q.floors.findIndex(v => v.floor.id === floorId)
    if (lights && !plainLights(p.floors[i], q.floors[i])) return
    if (!props) return 'lights'
    if (!lights && plainPoses(p.floors[i], q.floors[i])) return 'pose'
    if (!ecology) return 'props'
    return
  }
  if (shells) return 'shells'
  return environment ? 'atmosphere' : 'same'
}

/** Both ends of an edit matter. A distant house need not re-upload every
 * storey, but a first/last cut can switch the entire ground sampler. Include
 * mitred footings, their 500 mm blend band and projecting facade lights.
 * Keep the test conservative in plan, even for a cut far below the roof. */
function affectsConstruction({ rooms, walls, paths, lights }: WorldViewV2, columns?: THREE.Box3[]) {
  if (!rooms.length && !walls.length && !paths.length && !lights.length) return false
  if (!columns?.length) return true
  const box = new THREE.Box3(), point = new THREE.Vector3()
  const touches = (points: PointMm[], marginMm: number) => {
    box.makeEmpty()
    for (const p of points) box.expandByPoint(point.set(p.x / 1000, 0, p.y / 1000))
    box.expandByScalar(marginMm / 1000)
    return columns.some(column => box.intersectsBox(column))
  }
  const facade = 2000
  let inset = facade
  for (const wall of walls) {
    inset = Math.max(inset, wall.thicknessMm + facade)
    if (touches([wall.startMm, wall.endMm], wall.thicknessMm + facade)) return true
  }
  return rooms.some(room => touches(room.polygonMm, inset))
    || paths.some(path => touches(path.centerlineMm, 2 * path.widthMm + 500))
    || lights.some(light => touches([light.positionMm], 0))
}

/** After spatialEdit has proven a local excavation edit, only the old and
 * new vertical columns can change the rain cover of existing water on other
 * floors. The first/last cut may also enable or disable the entire host. */
export function changedExcavationBounds(before: WorldViewV2, after: WorldViewV2) {
  const cuts = (v: WorldViewV2) => v.excavations?.filter(c => c.terrainFloorId === v.floor.id)
  const old = cuts(before), next = cuts(after)
  if (!old?.length || !next?.length) return
  const bounds: THREE.Box3[] = []
  for (const [from, to] of [[old, next], [next, old]]) for (const cut of from) {
    if (to.some(other => other.id === cut.id && sameJsonValue(other, cut))) continue
    const region = new THREE.Box3()
    for (const p of cut.polygonMm) region.expandByPoint(new THREE.Vector3(p.x / 1000, 0, p.y / 1000))
    region.min.y = -Infinity
    region.max.y = Infinity
    bounds.push(region.expandByScalar(.25)) // include the weather sampling cell
  }
  return bounds
}

/** Only the weather attribute on water intersecting a changed seal
 * depends on this edit. Both the former and new cover must be tested. */
export function changedSealBounds(before: WorldViewV2, after: WorldViewV2) {
  const previous = before.enclosures ?? [], next = after.enclosures ?? []
  const bounds: THREE.Box3[] = []
  for (const [from, to] of [[previous, next], [next, previous]]) {
    for (const item of from) {
      if (!item.sealMedium || to.some(other => item.id === other.id && sameJsonValue(item, other))) continue
      const { shape, centerMm, baseElevationMm: y } = item
      const radius = shape.kind === 'dome' ? shape.radiusMm
        : Math.hypot(shape.widthMm, shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) / 2
      bounds.push(new THREE.Box3(
        new THREE.Vector3(centerMm.x - radius, y, centerMm.y - radius).multiplyScalar(.001),
        new THREE.Vector3(centerMm.x + radius, y + shape.heightMm, centerMm.y + radius).multiplyScalar(.001),
      ).expandByScalar(.005))
    }
  }
  return bounds
}

export function spatialShelter(view: WorldViewV2, query: SpatialQueryV2 | undefined, roofs: (RoofShelter | undefined)[], layers: readonly WorldViewV2[] = [view]) {
  const active = roofs.filter((r): r is RoofShelter => !!r)
  const roof = active.length < 2 ? active[0] : {
    maxHeight: Math.max(...active.map(part => part.maxHeight)),
    contains: (x: number, y: number, z: number) => active.some(r => r.contains(x, y, z)),
    exposedFraction(a: number, b: number, c: number, d: number, e: number, f: number) {
      let exposed = 1
      for (const part of active) {
        exposed = Math.min(exposed, part.exposedFraction(a, b, c, d, e, f))
        if (!exposed) return 0
      }
      return exposed
    },
  }
  return spatialRoofShelter(roof, query, view.enclosures ?? [], view.environment.globalWaterLevelMm, layers)
}

function soften(value: number, previous: number, lo: number, hi: number) {
  if (previous > lo && previous < hi && value !== previous) {
    const remaining = value > previous ? hi - previous : previous - lo
    const speed = .08 + .92 * THREE.MathUtils.smoothstep(remaining, 0, Math.min(1.4, (hi - lo) / 4))
    value = THREE.MathUtils.lerp(previous, value, speed)
  }
  return THREE.MathUtils.clamp(value, lo, hi)
}

/** Remember the *presented* eye. OrbitControls also moves on input events,
 * before the animation tick. Explicit presets and arrivals reset the sweep. */
export class OrbitBoundary {
  private eye = new THREE.Vector3()
  private aim = new THREE.Vector3()
  private valid = false

  remember(position: THREE.Vector3, target: THREE.Vector3) {
    this.eye.copy(position)
    this.aim.copy(target)
    this.valid = true
  }

  reset() { this.valid = false }

  constrain(position: THREE.Vector3, target: THREE.Vector3, query: SpatialQueryV2, top: number, orbiting = false) {
    if (this.valid && this.eye.distanceToSquared(position) < 1e-12 && this.aim.distanceToSquared(target) < 1e-12) return
    const b = query.boundsMm
    const left = b.x / 1000, front = b.y / 1000
    const right = (b.x + b.width) / 1000, back = (b.y + b.height) / 1000
    const extent = Math.max(b.width, b.height) / 1000
    const x = soften(target.x, this.valid ? this.aim.x : target.x, left, right)
    const z = soften(target.z, this.valid ? this.aim.z : target.z, front, back)
    position.x += x - target.x
    position.z += z - target.z
    target.set(x, target.y, z)
    // Back away to frame the map from above, without gaining permission
    // to walk the camera off the map at ground level.
    const distance = position.distanceTo(target)
    const apron = Math.max(0, distance - extent * .38) * 1.5
      * THREE.MathUtils.smoothstep(position.y - target.y, 0, Math.max(1, extent * .25))
    // Let the orbit arm sweep outside the footprint. The target still stays
    // on the map, and the swept eye slides against solid surfaces.
    if (!orbiting) {
      // Preserve room for an arm which a preceding rotation took outside.
      const margin = this.valid ? this.eye.distanceTo(this.aim) : 0
      const wasOutside = this.valid && (this.eye.x < left || this.eye.x > right || this.eye.z < front || this.eye.z > back)
      const limit = wasOutside ? Math.max(apron, margin) : apron
      position.x = soften(position.x, this.valid ? this.eye.x : position.x, left - limit, right + limit)
      position.z = soften(position.z, this.valid ? this.eye.z : position.z, front - limit, back + limit)
    }
    if (this.valid && Math.min(position.y, this.eye.y) < top + 1) this.slide(position, query)
    if (position.y < top + 1) {
      // Only raise the eye to a nearby floor. Do not snap to the top of
      // the island or the roof of a cave directly overhead.
      const floor = query.supportBelow(worldPointMm(position), { maxRiseMm: 160, maxDropMm: 500 })
      if (floor) position.y = Math.max(position.y, floor.pointMm.elevationMm / 1000 + .1)
    }
    this.remember(position, target)
  }

  private slide(position: THREE.Vector3, query: SpatialQueryV2) {
    const start = this.eye.clone()
    const shift = new THREE.Vector3(), normal = new THREE.Vector3()
    const sphere = { radiusMm: 100, heightMm: 200 }
    for (let i = 0; i < 2; i++) {
      const distance = start.distanceTo(position)
      if (distance < .0005) return
      const a = worldPointMm(start), b = worldPointMm(position)
      // A long zoom can cross an entire map. Use the indexed ray in that
      // case rather than testing every triangle inside a diagonal rectangle.
      const near = distance <= 2
      if (near) { a.elevationMm -= sphere.radiusMm; b.elevationMm -= sphere.radiusMm }
      const hit = near ? query.sweepCapsule(a, b, sphere) : query.traceSegment(a, b, 'camera')
      if (!hit) return
      normal.set(hit.normal.x, hit.normal.z, hit.normal.y)
      shift.subVectors(position, start)
      const skin = near ? .002 : .102 / Math.max(.1, Math.abs(normal.dot(shift)) / distance)
      start.addScaledVector(shift, Math.max(0, hit.t - skin / distance))
      if (i === 1) { position.copy(start); return }
      // Preserve motion parallel to the wall, with one bounded corner check.
      shift.subVectors(position, start).projectOnPlane(normal)
      position.copy(start).add(shift)
    }
  }
}
