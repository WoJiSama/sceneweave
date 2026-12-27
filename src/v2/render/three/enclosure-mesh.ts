import earcut from 'earcut'
import clipping, { type MultiPolygon } from 'polygon-clipping'
import * as THREE from 'three'
import { enclosureInterval, sameJsonValue, type BoundsMm, type EnclosureV2, type EnvironmentV2, type WorldViewV2 } from '@sceneweave/core'
import { geologyForView } from '@sceneweave/terrain'
import { enclosureBounds, exteriorGlass, hullSection, makeHull, pavilionFrame, type GlassHull } from './enclosure-geometry.js'
import { finishBuild, type BuildSteps } from './build-steps.js'
import type { ResourceTracker } from './resource-tracker.js'

type Point = THREE.Vector3
function world(p: Point) {
  return { x: p.x * 1000, y: p.z * 1000, elevationMm: p.y * 1000 }
}

// A connector's lengthwise generators meet the exterior of its neighbour
// along a curved seam. Join their analytic entry and exit points, once per
// pair. No internal panel is introduced, and a third seal still clips it.
function junctionRibs(item: EnclosureV2, other: EnclosureV2, beam: (a: Point, b: Point) => void) {
  const { shape } = item
  if (shape.kind === 'dome') return
  if (other.shape.kind === 'vault' && shape.kind !== 'vault') return
  if (shape.kind === other.shape.kind && item.id > other.id) return
  const angle = THREE.MathUtils.degToRad(item.rotationDeg), s = Math.sin(angle), c = Math.cos(angle)
  const w = shape.widthMm * .0005, h = shape.heightMm * .001
  const d = (shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) * .0005
  const axis = new THREE.Vector3(-s, 0, c).multiplyScalar(d)
  let enter: Point | undefined, exit: Point | undefined
  function sample(x: number, y: number) {
    const center = new THREE.Vector3(item.centerMm.x * .001 + c * x, item.baseElevationMm * .001 + y,
      item.centerMm.y * .001 + s * x)
    const a = center.clone().sub(axis), b = center.add(axis)
    const hit = enclosureInterval(other, world(a), world(b))
    const from = hit && hit.tEnter > 1e-6 ? a.clone().lerp(b, hit.tEnter) : undefined
    const to = hit && hit.tExit < 1 - 1e-6 ? a.clone().lerp(b, hit.tExit) : undefined
    if (enter && from) beam(enter, from)
    if (exit && to) beam(exit, to)
    enter = from
    exit = to
  }
  if (shape.kind === 'vault') {
    for (let i = 0; i <= 28; i++) sample(w * Math.cos(Math.PI * i / 28), h * Math.sin(Math.PI * i / 28))
  } else {
    for (let i = 0; i < 10; i++) sample(-w, h * i / 10)
    for (let i = 0; i < 14; i++) sample(w * (i / 7 - 1), h)
    for (let i = 10; i >= 0; i--) sample(w, h * i / 10)
  }
}

// A narrow hexagonal rib can miss every sample when the interactive target
// shrinks. Give it just over one pixel across the flats in the colour pass.
// Never expand the authored positions, shadow depth, picking or export mesh.
function coverThinRibs(material: THREE.MeshStandardMaterial, radius: number) {
  const viewport = new THREE.Vector4()
  const coverage = { value: new THREE.Vector2(radius, 0) }
  material.onBeforeRender = renderer => {
    coverage.value.y = 1.24 / Math.max(1, renderer.getCurrentViewport(viewport).w)
  }
  material.customProgramCacheKey = () => 'sw-rib-coverage-1'
  material.onBeforeCompile = shader => {
    shader.uniforms.swRibCoverage = coverage
    shader.vertexShader = 'attribute vec4 swRibDirection;\nuniform vec2 swRibCoverage;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `
        #include <begin_vertex>
        vec3 swRibCentre = position - swRibDirection.xyz * swRibCoverage.x;
        float swRibZ = (modelViewMatrix * vec4(swRibCentre, 1.0)).z;
        float swRibW = projectionMatrix[2][3] * swRibZ + projectionMatrix[3][3];
        float swRibRadius = swRibW * swRibCoverage.y / max(0.0001, abs(projectionMatrix[1][1]));
        transformed += swRibDirection.xyz * clamp(swRibRadius - swRibCoverage.x, 0.0, 0.11) * (1.0 - swRibDirection.w);
      `)
  }
}

// Tangent planes enclose the analytic neighbour. Expanding each plane by
// the support of the complete cross-section trims jambs even when only a
// corner enters an oblique or curved opening. Both cuts get a closed end cap.
function memberCutter(hull: GlassHull) {
  const { shape, rotationDeg, centerMm, baseElevationMm } = hull.item
  const origin = new THREE.Vector3(centerMm.x, baseElevationMm, centerMm.y).multiplyScalar(.001)
  const angle = THREE.MathUtils.degToRad(rotationDeg)
  const c = Math.cos(angle), s = Math.sin(angle)
  const planes = (hull.faces.length ? hull : makeHull(hull.item)).faces.map(({ plane }) => {
    if (shape.kind === 'glass-pavilion') return plane
    const { normal: n } = plane
    const x = n.x * c + n.z * s, z = n.z * c - n.x * s
    const y = Math.max(0, n.y) * shape.heightMm
    const offset = shape.kind === 'dome'
      ? Math.hypot(x * shape.radiusMm, z * shape.radiusMm, y)
      : Math.hypot(x * shape.widthMm / 2, y) + Math.abs(z) * shape.lengthMm / 2
    return new THREE.Plane(n, -origin.dot(n) - offset / 1000)
  })
  return (a: Point, b: Point, u: Point, v: Point) => {
    let tEnter = 0, tExit = 1
    for (const plane of planes) {
      const half = Math.abs(plane.normal.dot(u)) + Math.abs(plane.normal.dot(v))
      const low = plane.distanceToPoint(a) - half, high = plane.distanceToPoint(b) - half
      if (low > 1e-7 && high > 1e-7) return
      if (low > 1e-7) tEnter = Math.max(tEnter, low / (low - high))
      if (high > 1e-7) tExit = Math.min(tExit, low / (low - high))
      if (tEnter >= tExit) return
    }
    return { tEnter, tExit }
  }
}

// All the ribs, columns, plinths and cornices share a single opaque draw.
function structuralFrame(hull: GlassHull, neighbours: readonly GlassHull[], staticGlass: boolean) {
  const positions: number[] = [], indices: number[] = []
  const colors: number[] | undefined = hull.item.shape.kind === 'glass-pavilion' ? [] : undefined
  // Four packed bytes per vertex keep the attribute aligned on both ANGLE backends.
  const radial: number[] | undefined = staticGlass ? undefined : []
  const u = new THREE.Vector3(), v = new THREE.Vector3(), axis = new THREE.Vector3()
  const radius = THREE.MathUtils.clamp(hull.item.shape.heightMm * .000004, .021, .118)
    * (hull.item.frame === 'minimal' ? .78 : 1)
  function beam(a: Point, b: Point) {
    if (a.distanceToSquared(b) < 1e-8) return
    const index = positions.length / 3
    axis.subVectors(b, a).normalize()
    if (Math.abs(axis.y) >= .95) u.set(1, 0, 0)
    else u.set(0, 1, 0)
    u.cross(axis).normalize().multiplyScalar(radius)
    v.crossVectors(axis, u)
    for (const p of [a, b]) {
      for (let side = 0; side < 6; side++) {
        const c = Math.cos(side * Math.PI / 3), s = Math.sin(side * Math.PI / 3)
        const dx = u.x * c + v.x * s, dy = u.y * c + v.y * s, dz = u.z * c + v.z * s
        positions.push(p.x + dx, p.y + dy, p.z + dz)
        colors?.push(255, 255, 255)
        radial?.push(Math.round(dx * 127 / radius), Math.round(dy * 127 / radius), Math.round(dz * 127 / radius), 0)
      }
    }
    for (let side = 0; side < 6; side++) {
      const i = index + side, j = index + (side + 1) % 6
      indices.push(i, j, j + 6, j + 6, i + 6, i)
    }
    for (let k = index + 1; k < index + 5; k++) indices.push(index, k + 1, k, index + 6, k + 6, k + 7)
  }
  function box(a: Point, b: Point, u: Point, v: Point, shade: number) {
    if (a.distanceToSquared(b) < 1e-8) return
    if (axis.crossVectors(u, v).dot(b.clone().sub(a)) < 0) [u, v] = [v, u]
    const ring = (p: Point) => [p.clone().sub(u).sub(v), p.clone().add(u).sub(v),
      p.clone().add(u).add(v), p.clone().sub(u).add(v)]
    const start = ring(a), end = ring(b)
    const value = Math.round(255 * shade)
    function face(...points: Point[]) {
      const i = positions.length / 3
      for (const p of points) {
        positions.push(p.x, p.y, p.z)
        colors!.push(value, value, value)
        radial?.push(0, 127, 0, 127) // rigid, never widened by the coverage shader
      }
      indices.push(i, i + 1, i + 2, i, i + 2, i + 3)
    }
    for (let k = 0; k < 4; k++) {
      const j = (k + 1) % 4
      face(start[k], start[j], end[j], end[k])
    }
    face(start[3], start[2], start[1], start[0])
    face(...end)
  }
  function remaining(a: Point, b: Point, spans: { tEnter: number; tExit: number }[], emit: typeof beam) {
    spans.sort((a, b) => a.tEnter - b.tEnter)
    let t = 0
    for (const { tEnter, tExit } of spans) {
      if (tEnter > t) emit(a.clone().lerp(b, t), a.clone().lerp(b, tEnter))
      t = Math.max(t, tExit)
    }
    if (t < 1) emit(t > 0 ? a.clone().lerp(b, t) : a, b)
  }
  function clipBeam(a: Point, b: Point, cutters: readonly GlassHull[]) {
    if (!cutters.length) return beam(a, b)
    const start = world(a), end = world(b)
    const spans = cutters.flatMap(other => {
      const hit = enclosureInterval(other.item, start, end)
      if (!hit) return []
      return [hit]
    })
    remaining(a, b, spans, beam)
  }
  for (const [a, b] of hull.ribs) clipBeam(a, b, neighbours)
  if (colors) {
    const cutters = neighbours.map(memberCutter)
    for (const { a, b, u, v, shade } of pavilionFrame(hull.item)) {
      const spans = cutters.flatMap(cut => cut(a, b, u, v) ?? [])
      remaining(a, b, spans, (from, to) => box(from, to, u, v, shade))
    }
  }
  for (const other of neighbours) {
    const rest = neighbours.filter(n => n !== other)
    junctionRibs(hull.item, other.item, (a, b) => clipBeam(a, b, rest))
  }
  if (!indices.length) return
  const geometry = new THREE.BufferGeometry().setIndex(indices)
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  if (colors) geometry.setAttribute('color', new THREE.Uint8BufferAttribute(colors, 3, true))
  if (radial) geometry.setAttribute('swRibDirection', new THREE.Int8BufferAttribute(radial, 4, true))
  geometry.computeVertexNormals()
  return { geometry, radius }
}

// One handoff within the same mounted projection. Never keep a project-wide
// cache or put a neighbouring (possibly private) volume in exported userData.
type PreviousShell = { key: string; meshes: THREE.Mesh[] }
const mounts = new WeakMap<THREE.Group, { tracker: ResourceTracker; shells: Map<string, PreviousShell> }>()

/** Runtime sealed glass is integrated in ray order by SceneVisualPass.
 * Static export gets a separate clipped shell with ordinary glTF materials. */
export function buildEnclosureGroup(items: readonly EnclosureV2[], tracker: ResourceTracker, staticGlass = false,
  previous?: THREE.Group) {
  const group = new THREE.Group()
  group.name = 'enclosures'
  const old = !staticGlass && previous && !tracker.isDisposed() ? mounts.get(previous) : undefined
  const shells = new Map<string, PreviousShell>()
  // Two identical seals would cut every member off each other. Use the
  // same stable owner as coincident faces in the static glass exporter.
  const seals = items.filter(item => item.sealMedium)
  const distinct = items.filter(item => !item.sealMedium || !seals.some(other => other.id < item.id
    && item.baseElevationMm === other.baseElevationMm && item.rotationDeg === other.rotationDeg
    && sameJsonValue(item.centerMm, other.centerMm) && sameJsonValue(item.shape, other.shape)))
  const hulls: GlassHull[] = distinct.map(item => staticGlass ? makeHull(item)
    : { item, bounds: enclosureBounds(item), faces: [], ribs: [] })
  for (const entry of hulls) {
    const { item } = entry
    const neighbours = item.sealMedium
      ? hulls.filter(n => n !== entry && n.item.sealMedium && n.bounds.intersectsBox(entry.bounds)) : []
    const target = { kind: 'enclosure', id: item.id, floorId: item.floorId }
    const key = staticGlass ? '' : JSON.stringify([item, ...neighbours.map(n => n.item)])
    const cached = old?.tracker === tracker ? old.shells.get(item.id) : undefined
    const meshes: THREE.Mesh[] = []
    if (!staticGlass) shells.set(item.id, { key, meshes })
    function add(mesh: THREE.Mesh) {
      mesh.userData.pickTarget = target
      group.add(mesh)
      meshes.push(mesh)
    }
    if (previous?.visible && cached?.key === key && cached.meshes.every(m => m.parent === previous && m.visible
      && (m.name === 'enclosure-frame' || m.name === 'enclosure-glass')
      && !Array.isArray(m.material) && m.material.visible)) {
      // Fresh objects leave layer masks and preview transforms behind. The
      // tracker releases only resources no longer referenced by the new root.
      for (const source of cached.meshes) {
        const mesh = new THREE.Mesh(source.geometry, source.material)
        mesh.name = source.name
        mesh.castShadow = mesh.receiveShadow = source.name === 'enclosure-frame'
        add(mesh)
      }
      continue
    }
    const hull = staticGlass ? entry : makeHull(item, !item.sealMedium)
    const frame = structuralFrame(hull, neighbours, staticGlass)
    if (frame) {
      const mesh = new THREE.Mesh(frame.geometry, new THREE.MeshStandardMaterial({
        color: item.frameColor ?? '#a99c85', roughness: .38, metalness: .34, vertexColors: frame.geometry.hasAttribute('color'),
      }))
      if (!staticGlass) coverThinRibs(mesh.material, frame.radius)
      mesh.name = 'enclosure-frame'
      mesh.castShadow = mesh.receiveShadow = true
      add(mesh)
    }
    if (!item.sealMedium || staticGlass) {
      const glass = exteriorGlass(hull, neighbours)
      if (!glass) continue
      add(glassMesh(item, glass))
    }
  }
  if (!staticGlass) {
    if (previous && old?.tracker === tracker) mounts.delete(previous)
    mounts.set(group, { tracker, shells })
  }
  return tracker.trackObject(group)
}

function glassMesh(item: EnclosureV2, glass: THREE.BufferGeometry) {
  const material = new THREE.MeshStandardMaterial({
    color: item.glassColor ?? '#c7edf4', transparent: true, opacity: item.glassOpacity ?? .12,
    roughness: .16, metalness: .09, depthWrite: false, side: THREE.DoubleSide,
  })
  const mesh = new THREE.Mesh(glass, material)
  mesh.name = 'enclosure-glass'
  mesh.userData.pickTarget = { kind: 'enclosure', id: item.id, floorId: item.floorId }
  return mesh
}

/** One clipped mesh per seal; the opaque frames remain in the ordinary enclosure group. */
export function* buildSimpleSealedGlassSteps(items: readonly EnclosureV2[], group: THREE.Group, tracker: ResourceTracker,
  current = () => true): BuildSteps<void> {
  const shells = items.filter(item => item.sealMedium)
  const hulls: GlassHull[] = []
  for (const item of shells) {
    if (!current()) return
    hulls.push(makeHull(item))
    yield
  }
  for (const hull of hulls) {
    if (!current()) return
    const neighbours = hulls.filter(other => other !== hull && other.bounds.intersectsBox(hull.bounds))
    const glass = exteriorGlass(hull, neighbours)
    if (glass) group.add(tracker.trackObject(glassMesh(hull.item, glass)))
    yield
  }
}

/** Static export is clipped to the authored footprint and the actual
 * horizontal sections of rock and sealed hulls, including half-filled caves. */
export function buildStaticOcean(env: EnvironmentV2, bounds: BoundsMm, items: readonly EnclosureV2[],
  tracker: ResourceTracker, views: readonly WorldViewV2[] = []) {
  return finishBuild(buildStaticOceanSteps(env, bounds, items, tracker, views))
}

export function* buildStaticOceanSteps(env: EnvironmentV2, bounds: BoundsMm, items: readonly EnclosureV2[],
  tracker: ResourceTracker, views: readonly WorldViewV2[] = [], current = () => true): BuildSteps<THREE.Group> {
  const group = new THREE.Group()
  group.name = 'ocean'
  const level = env.globalWaterLevelMm
  if (level === undefined) return group
  const { x, y, width, height } = bounds
  const footprint: MultiPolygon = [[[[x, y], [x + width, y], [x + width, y + height], [x, y + height]]]]
  const excluded: MultiPolygon[] = []
  for (const item of items) {
    if (!current()) return group
    if (!item.sealMedium || level < item.baseElevationMm || level > item.baseElevationMm + item.shape.heightMm) continue
    const ring = hullSection(makeHull(item), level)
    if (ring) excluded.push([[ring]])
    yield
  }
  for (const view of views) {
    if (!current()) return group
    if (view.floor.terrainDomain === 'none') continue
    const rock = geologyForView(view).solidSlice(view.floor.id, level)
    if (rock.length) excluded.push(rock)
    yield
  }
  if (!current()) return group
  const open = excluded.length ? clipping.difference(footprint, ...excluded) : footprint
  const positions: number[] = [], indices: number[] = []
  for (const polygon of open) {
    yield
    if (!current()) return group
    const offset = positions.length / 3
    const coords: number[] = [], holes: number[] = []
    for (const ring of polygon) {
      if (coords.length) holes.push(coords.length / 2)
      for (const [px, py] of ring) {
        coords.push(px, py)
        positions.push(px / 1000, level / 1000, py / 1000)
      }
    }
    const tri = earcut(coords, holes)
    for (let i = 0; i < tri.length; i += 3) indices.push(offset + tri[i], offset + tri[i + 2], offset + tri[i + 1])
  }
  if (!indices.length) return group
  const geometry = new THREE.BufferGeometry().setIndex(indices)
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: env.underwater?.shallowColor ?? '#63c6cf', roughness: .19, metalness: .12,
    side: THREE.DoubleSide, transparent: true, depthWrite: false, opacity: .54,
  }))
  mesh.name = 'ocean-surface'
  group.add(mesh)
  return tracker.trackObject(group)
}
