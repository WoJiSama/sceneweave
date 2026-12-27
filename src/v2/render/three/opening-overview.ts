import * as THREE from 'three'
import earcut from 'earcut'
import { createEscarpmentProfile, hasAbsolutePropElevation, resolveBuildingProfile, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { decodeHeightfieldRle, getFluidSurfaceElevationMm, isWindTree, sampleHeightfieldMm } from '@sceneweave/terrain'
import { addPrivacyMasks } from './architecture.js'
import { makeHull } from './enclosure-geometry.js'
import { ResourceTracker } from './resource-tracker.js'

type Vertex = [number, number, number]
const point = (p: PointMm, elevation: number): Vertex => [p.x, elevation, p.y]
const limit = 48_000

/** A disposable navigation mesh while the detailed world is built.
 * Consume only the already filtered views. Never approximate an opaque mask,
 * attach pick targets, or use the coarse mesh for physics or publication. */
export function openingOverview(views: readonly WorldViewV2[]) {
  const first = views[0]
  if (!first || views.some(v => v.sourceId !== first.sourceId || v.audience !== first.audience)) return
  // Clipping a coarse solid against hidden rooms can reveal a boundary.
  // Use only the full published geometry for masked player views.
  if (first.audience === 'player' && views.some(v => v.privacyMasks.length || v.privacyVolumes?.length)) return
  const pos: number[] = [], colors: number[] = []
  const palette = new Map<number, THREE.Color>()
  const full = () => pos.length >= limit * 9
  const triangle = (a: Vertex, b: Vertex, c: Vertex, tint: number) => {
    if (full()) return
    let color = palette.get(tint)
    if (!color) palette.set(tint, color = new THREE.Color(tint))
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
    colors.push(color.r, color.g, color.b, color.r, color.g, color.b, color.r, color.g, color.b)
  }
  const quad = (a: Vertex, b: Vertex, c: Vertex, d: Vertex, tint: number) => {
    triangle(a, b, c, tint)
    triangle(a, c, d, tint)
  }
  const face = (ring: PointMm[], y: number, tint: number) => {
    if (full() || ring.length < 3 || ring.length > 2048) return
    const indices = earcut(ring.flatMap(p => [p.x, p.y]))
    for (let i = 0; i < indices.length; i += 3) {
      triangle(point(ring[indices[i]], y), point(ring[indices[i + 1]], y), point(ring[indices[i + 2]], y), tint)
    }
  }
  const night = first.environment.timeOfDay === 'night'
  const ocean = first.environment.globalWaterLevelMm
  const water = night ? 0x34546a : 0x4b97a6
  const submerged = ocean !== undefined && ocean > first.floor.elevationMm
  const land = submerged ? 0x507d87 : night ? 0x526569 : 0x93a57b
  const stone = submerged ? 0x8ebcbb : night ? 0x596477 : 0xad9075
  if (ocean !== undefined && !submerged) {
    const { x, y, width, height } = first.boundsMm
    quad([x - width, ocean, y - height], [x + 2 * width, ocean, y - height],
      [x + 2 * width, ocean, y + 2 * height], [x - width, ocean, y + 2 * height], water)
  }
  for (const view of views) {
    if (full()) break
    const { floor, boundsMm: { x, y, width, height } } = view
    const hf = floor.heightfield
    const samples = hf && decodeHeightfieldRle(hf)
    const ground = (x: number, y: number) => floor.elevationMm + (hf ? sampleHeightfieldMm(hf, x, y, samples) : 0)
    if (floor.terrainDomain !== 'none' && floor.terrainDomain !== 'patches') {
      const steps = hf ? Math.min(44, Math.ceil(64 / Math.sqrt(views.length))) : 1
      const row: Vertex[] = []
      for (let j = 0; j <= steps && !full(); j++) {
        let previous: Vertex | undefined
        for (let i = 0; i <= steps; i++) {
          const u = x + width * i / steps, v = y + height * j / steps
          const corner: Vertex = [u, ground(u, v) - 20, v]
          if (previous) quad(previous, row[i - 1], corner, row[i], land)
          previous = row[i]
          row[i] = corner
        }
      }
    }
    for (const area of view.terrainAreas) {
      const ring = area.polygonMm
      if (full()) break
      if (ring.length > 2048) continue
      if (area.kind === 'water') {
        face(ring, getFluidSurfaceElevationMm(view, area) + 10, water)
        continue
      }
      const tint = area.townSurface ? stone : land
      if (floor.terrainDomain === 'patches' && hf) {
        const indices = earcut(ring.flatMap(p => [p.x, p.y]))
        const raised = ring.map(p => point(p, ground(p.x, p.y)))
        for (let i = 0; i < indices.length; i += 3) triangle(raised[indices[i]], raised[indices[i + 1]], raised[indices[i + 2]], tint)
      } else if (!hf || area.elevationMm !== floor.elevationMm || area.townSurface) face(ring, area.elevationMm, tint)
      const support = area.groundSupport
      if (!support || support.mode === 'grounded' || !support.depthMm) continue
      const depth = support.depthMm
      const center: Vertex = [0, area.elevationMm - depth, 0]
      for (const p of ring) { center[0] += p.x / ring.length; center[2] += p.y / ring.length }
      const edge = (p: PointMm) => point(p, ground(p.x, p.y))
      const ledge = (p: PointMm): Vertex => [.76 * p.x + .24 * center[0], area.elevationMm - depth * .57, .76 * p.y + .24 * center[2]]
      for (let i = 0; i < ring.length && !full(); i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length]
        quad(edge(p), edge(q), ledge(q), ledge(p), stone)
        triangle(ledge(p), ledge(q), center, 0x806e66)
      }
    }
    for (const cliff of view.escarpments ?? []) {
      if (full()) break
      const profile = createEscarpmentProfile(cliff)
      const samples = [...profile.vertexDistancesMm, ...cliff.stations.map(s => s.distanceMm)].sort((a, b) => a - b)
      let last: Vertex[] | undefined
      for (const distance of samples) {
        if (full()) break
        const { pointMm: p, outward, offsetMm, overhangMm, recessMm, bottomElevationMm, topElevationMm } = profile.at(distance)
        const ridge = (t: number): Vertex => {
          const d = offsetMm + t * overhangMm - 4 * t * (1 - t) * recessMm
          return [p.x + d * outward.x, bottomElevationMm + (topElevationMm - bottomElevationMm) * t, p.y + d * outward.y]
        }
        const next = [ridge(0), ridge(.5), ridge(1)]
        if (last) for (let i = 1; i < 3; i++) quad(last[i - 1], last[i], next[i], next[i - 1], stone)
        last = next
      }
    }
    for (const path of view.paths) for (let i = 1; i < path.centerlineMm.length && !full(); i++) {
      const a = path.centerlineMm[i - 1], b = path.centerlineMm[i]
      const scale = path.widthMm / (2 * (Math.hypot(b.x - a.x, b.y - a.y) || 1))
      const dx = (b.y - a.y) * scale, dy = (a.x - b.x) * scale
      const h = path.elevationMm + 40
      quad([a.x - dx, h, a.y - dy], [b.x - dx, h, b.y - dy], [b.x + dx, h, b.y + dy], [a.x + dx, h, a.y + dy], 0xbca782)
    }
    const heights = new Map<string, number>()
    for (const w of view.walls) {
      if (full()) break
      const top = w.elevationMm + w.heightMm
      for (const id of w.roomIds) heights.set(id, Math.max(heights.get(id) ?? -Infinity, top))
      quad(point(w.startMm, w.elevationMm), point(w.endMm, w.elevationMm), point(w.endMm, top), point(w.startMm, top), 0xd8c3a2)
    }
    if (full()) break
    const buildings = new Map(view.buildings.map(b => [b.id, b]))
    for (const room of view.rooms) {
      if (full()) break
      const base = heights.get(room.id) ?? room.elevationMm
      const building = room.buildingId && buildings.get(room.buildingId)
      const { storeys, storeyHeightMm } = resolveBuildingProfile(building || undefined, room)
      const top = base + (storeys - 1) * storeyHeightMm
      const ring = room.polygonMm
      const facade = submerged ? 0xc0e0e0 : night ? 0x938579 : 0xe9c99e
      for (let i = 0; i < ring.length && !full(); i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length]
        if (top > base) quad(point(a, base), point(b, base), point(b, top), point(a, top), facade)
        for (let level = 1; level < storeys && !full(); level++) {
          const h = base + (level - 1) * storeyHeightMm
          quad(point(a, h), point(b, h), point(b, h + 240), point(a, h + 240), 0x654c3b)
        }
      }
      const roof = room.frontage?.roof ?? (building || undefined)?.roof
      const tint = submerged || room.frontage?.roofTone === 'teal' ? 0x428588 : 0x995b48
      if (roof && roof.style !== 'flat' && roof.style !== 'none' && ring.length >= 3 && ring.length < 128) {
        const peak: Vertex = [0, top + 1600, 0]
        for (const p of ring) { peak[0] += p.x / ring.length; peak[2] += p.y / ring.length }
        for (let i = 0; i < ring.length; i++) triangle(point(ring[i], top), point(ring[(i + 1) % ring.length], top), peak, tint)
      } else face(ring, top, tint)
    }
    // Bound large forests by sampling the entire floor, not just one corner.
    const stride = Math.max(1, Math.ceil(view.props.length * views.length / 2200))
    for (let i = 0; i < view.props.length && !full(); i += stride) {
      const p = view.props[i], { x, y } = p.positionMm
      const scale = p.scale ?? 1
      if ((p.isDecoration || p.airborne) && p.modelAssetId) continue
      const base = p.elevationMm + (p.roomId || hasAbsolutePropElevation(p) ? 0 : ground(x, y) - floor.elevationMm)
      const top = base + p.sizeMm.height * scale
      const dx = p.sizeMm.width * scale / 2, dy = p.sizeMm.depth * scale / 2
      const tree = isWindTree(p)
      const angle = p.rotationDeg * Math.PI / 180
      const cos = Math.cos(angle), sin = Math.sin(angle)
      const corner = (i: number, h: number): Vertex => {
        const u = i & 2 ? -dx : dx, v = (i + 1) & 2 ? -dy : dy
        return [x + u * cos - v * sin, h, y + u * sin + v * cos]
      }
      for (let j = 0; j < 4; j++) {
        const a = corner(j, base), b = corner(j + 1, base)
        if (tree) triangle(a, b, [x, top, y], 0x407861)
        else quad(a, b, corner(j + 1, top), corner(j, top), p.glow ? 0xffc867 : stone)
      }
      if (!tree) quad(corner(0, top), corner(1, top), corner(2, top), corner(3, top), 0xc9b895)
    }
  }
  if (!pos.length) return
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.scale(.001, .001, .001)
  geometry.computeBoundingBox()
  const bounds = geometry.boundingBox!
  const material = new THREE.MeshPhongMaterial({ flatShading: true, vertexColors: true, side: THREE.DoubleSide,
    specular: 0x000000, toneMapped: false })
  const scene = new THREE.Scene()
  const sky = submerged ? 0x346688 : night ? 0x273345 : first.environment.timeOfDay === 'dusk' ? 0xf5c49a : 0xb4d6df
  scene.background = new THREE.Color(sky)
  scene.fog = new THREE.FogExp2(sky, .48 / Math.max(1, bounds.getSize(new THREE.Vector3()).length()))
  const sun = new THREE.DirectionalLight(night ? 0xd0eaff : 0xffeed0, 2.1)
  sun.position.set(-.7, 1, .45)
  scene.add(new THREE.Mesh(geometry, material), sun, new THREE.HemisphereLight(0xffffff, 0xc5ae9c, 1.6))
  const tracker = new ResourceTracker()
  const masks = new THREE.Group()
  addPrivacyMasks(masks, first, tracker)
  if (masks.children.length) scene.add(masks)
  const ribs: THREE.Vector3[] = []
  for (const shell of first.enclosures ?? []) {
    if (ribs.length >= 8192) break
    for (const [a, b] of makeHull(shell, false).ribs) ribs.push(a, b)
  }
  if (ribs.length) scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(ribs),
    new THREE.LineBasicMaterial({ color: 0xbcdce1 })))
  tracker.trackObject(scene)
  return { scene, bounds, dispose() { tracker.disposeAll() } }
}
