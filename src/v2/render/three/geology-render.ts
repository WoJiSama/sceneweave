import * as THREE from 'three'
import {
  createEscarpmentProfile, createGroundSamplerMm, resolveFluidSettings, type EscarpmentV2,
  type AudienceSceneV2, type MaterialTriple, type PointMm, type TerrainAreaV2, type TerrainExcavationV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { A4_PORTAL_USERDATA_KEY, extractExcavationApertures, geologyForView, geologyMeshKey, naturalNoise, rockEdgeIndex, unpairedRockEdges, usesNaturalSurfaceColor,
  type GeologyFacetV2, type GeologyTileV2, type RockSurfaceMeshV3 } from '@sceneweave/terrain'
import { addMesh, meshGeometry, resolveSurfaceAssetMaterial, surfaceMaterial } from './architecture.js'
import type { SurfaceTextureMode } from './engine.js'
import type { NaturalGround } from './natural-ground.js'
import type { PackResolver } from './pack-context.js'
import { rockNormalSteps, weldTable, type RockFaceKind } from './rock-normals.js'
import { type TerrainRockDetails, beginRockBake, mountTerrainRocksSteps, rockPlanForView, rockSceneForView, rockSurfaceMesh } from './rock-mass-render.js'
import { mineralSurface, plannedLithologies, registerRockFinish, resolveRockAppearance, rockFinish, rockPaint, type RockMassSurface } from './rock-finish.js'
import { acquireRockPbrLease } from './rock-pbr.js'
import { updateSurfaceNormals } from './surface-normals.js'
import { setGeometryBounds } from './geometry-bounds.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'

type RockPart = 'ground' | 'slope' | 'floating-rock' | 'excavation' | 'rock'
interface Piece {
  positions: Float32Array
  uv: Float32Array
  colors?: Float32Array
  folded?: Uint8Array
  indices: Uint32Array
  faceKinds?: RockFaceKind[]
}
interface TileBuffers {
  piece?: Piece
  repeat?: string
  sides?: Uint32Array
}
type Batch<Axes extends ArrayLike<number> = ArrayLike<number>> = {
  part: RockPart; entityId?: string; paintId?: string; faces: GeologyFacetV2[]; axes: Axes; buffers: TileBuffers
}
const packed = new WeakMap<GeologyTileV2, Batch[]>()
// The lineage only identifies an exact numeric restore. Keep every face,
// rim, material and live geometry local to the projection that owns it.
type Layout = { part: RockPart; runs: Uint32Array; axes: Uint8Array; buffers: TileBuffers }
const publishedBuffers = new WeakMap<object, Layout[]>()
const halfGroundSlopeSq = Math.tan(Math.PI / 8) ** 2

/** Limit the relaxed crease to actual turns. A long straight run on the
 * same cliff can still have a sharp, nearly vertical fracture. */
function guideBends(cliff: EscarpmentV2) {
  const points = cliff.guideMm, n = points.length
  if (n < 3) return
  const profile = createEscarpmentProfile(cliff)
  const turns: { b: PointMm; outward: PointMm; low: number; high: number }[] = []
  for (let i = cliff.closed ? 0 : 1; i < (cliff.closed ? n : n - 1); i++) {
    const a = points[(i + n - 1) % n], b = points[i], c = points[(i + 1) % n]
    const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y
    const angle = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy))
    if (angle < .06 || angle > .71) continue
    const { outward, offsetMm, overhangMm, recessMm } = profile.at(profile.vertexDistancesMm[i])
    turns.push({ b, outward, low: offsetMm + Math.min(0, overhangMm) - recessMm - 900,
      high: offsetMm + Math.max(0, overhangMm) + 900 })
  }
  if (turns.length) return (x: number, z: number) => turns.some(({ b, outward, low, high }) => {
    const dx = x * 1000 - b.x, dy = z * 1000 - b.y
    const depth = dx * outward.x + dy * outward.y
    return depth >= low && depth <= high && Math.abs(dx * outward.y - dy * outward.x) <= 1000
  })
}

// Project a face too steep for turf along its dominant axis. The welded
// vertices stay put, including the intersections with the cave ceiling.
function sideAxis({ a, b, c }: GeologyFacetV2) {
  if (a.elevationMm === b.elevationMm && a.elevationMm === c.elevationMm) return 0
  const x = b.x - a.x, y = b.y - a.y, z = b.elevationMm - a.elevationMm
  const u = c.x - a.x, v = c.y - a.y, w = c.elevationMm - a.elevationMm
  const nx = y * w - z * v, ny = z * u - x * w, nz = x * v - y * u
  if (nx * nx + ny * ny <= 2.04 * nz * nz) return 0
  return Math.abs(nx) > Math.abs(ny) ? 1 : 2
}

function samePoint(a: WorldPointMm, b: WorldPointMm) {
  return a === b || a.x === b.x && a.y === b.y && a.elevationMm === b.elevationMm
}

function groups(tile: GeologyTileV2): Batch[] {
  const cached = packed.get(tile)
  if (cached) return cached
  const key = geologyMeshKey(tile)
  const layout = key && publishedBuffers.get(key)
  if (layout) {
    const batches = layout.map(({ part, runs, axes, buffers }) => {
      const faces: GeologyFacetV2[] = new Array(axes.length)
      let offset = 0
      for (let i = 0; i < runs.length; i += 2) {
        for (let j = runs[i]; j < runs[i + 1]; j++) faces[offset++] = tile.facets[j]
      }
      return { part, entityId: faces[0].entityId, faces, axes, buffers }
    })
    packed.set(tile, batches)
    return batches
  }
  const runs = key ? new Map<Batch, number[]>() : undefined
  const byId = new Map<string, Batch<number[]>>()
  let batch: Batch<number[]> | undefined
  let current: number[] | undefined
  for (let i = 0; i < tile.facets.length; i++) {
    const face = tile.facets[i]
    const axis = sideAxis(face)
    const part: RockPart = face.spaceId ? 'excavation' : face.kind === 'ground' ?
      (axis ? 'slope' : 'ground') :
      face.kind === 'floating-rock' ? 'floating-rock' : 'rock'
    if (!batch || batch.part !== part || batch.entityId !== face.entityId) {
      const key = part + '/' + (face.entityId ?? '')
      batch = byId.get(key)
      if (!batch) byId.set(key, batch = { part, entityId: face.entityId, faces: [], axes: [], buffers: {} })
      if (runs) {
        current?.push(i)
        current = runs.get(batch)
        if (!current) runs.set(batch, current = [])
        current.push(i)
      }
    }
    batch.faces.push(face)
    batch.axes.push(axis)
  }
  const batches = [...byId.values()]
  if (key && runs) {
    current?.push(tile.facets.length)
    publishedBuffers.set(key, batches.map(b => ({ part: b.part, buffers: b.buffers,
      axes: Uint8Array.from(b.axes), runs: Uint32Array.from(runs.get(b)!) })))
  }
  packed.set(tile, batches)
  return batches
}

// A painted cliff used to disable immutable tile reuse for the entire floor.
// Re-evaluate only the affected faces against this view's current paint.
function paintedBatches(batch: Batch, paint: (face: GeologyFacetV2) => string | undefined) {
  const parts = new Map<string | undefined, Batch<number[]>>()
  for (let i = 0; i < batch.faces.length; i++) {
    const face = batch.faces[i], paintId = paint(face)
    let part = parts.get(paintId)
    if (!part) parts.set(paintId, part = { part: batch.part, entityId: batch.entityId, paintId, faces: [], axes: [], buffers: {} })
    part.faces.push(face)
    part.axes.push(batch.axes[i])
  }
  return parts.size === 1 && parts.has(undefined) ? [batch] : [...parts.values()]
}

function coords(p: WorldPointMm) {
  return Math.round(p.x * 10000) + ':' + Math.round(p.y * 10000) + ':' + Math.round(p.elevationMm * 10000)
}

/** Cache only immutable tile data. A mount owns its normals, split vertices,
 * natural UVs and colours, even for a region made from a single tile. */
function* geometryFor(batch: Batch, repeat: [number, number] = [1, 1], collectRim = false, cave?: TerrainExcavationV2,
  untextured = false): Generator<void, Piece> {
  const seed = cave?.seed ?? 0
  const natural = cave && (cave.ceiling?.kind ?? 'natural') === 'natural'
  const returns = untextured && cave
  const signature = repeat.join(',') + '/' + seed + '/' + !!natural +
    (returns ? '/' + returns.bottomElevationMm + '/' + returns.clearHeightMm + '/' + !!returns.cutColor : '')
  const { buffers } = batch
  if (collectRim && buffers.sides && !rims.has(batch)) retainRim(batch, buffers.sides)
  if (buffers.piece && buffers.repeat === signature) return buffers.piece
  const textureOffset = ((Math.imul(seed, 0x9e3779b1) >>> 0) / 4294967296) * 19 + .37
  const count = batch.faces.length
  const id = weldTable(count * 3, 1e-4)
  const points: WorldPointMm[] = [], indices = new Uint32Array(count * 3)
  const axes = batch.part === 'ground' ? undefined : new Uint8Array(count * 3)
  // Vertical is Z in the kernel, Y in Three. Reverse the winding once.
  if (!axes) {
    // Turf has no UV seams or portals. In draw order the dense weld IDs are
    // already the final indices. Adjacent triangles often share an entire edge.
    const ground = (q: WorldPointMm) => {
      const index = id(q.x, q.y, q.elevationMm)
      if (index === points.length) points.push(q)
      return index
    }
    for (let i = 0; i < count; i++) {
      if ((i & 1023) === 1023) yield
      const { a, b, c } = batch.faces[i], previous = batch.faces[i - 1]
      const k = i * 3
      indices[k] = previous && samePoint(a, previous.a) ? indices[k - 3] : ground(a)
      indices[k + 1] = previous && samePoint(c, previous.b) ? indices[k - 1] : ground(c)
      indices[k + 2] = previous && samePoint(b, previous.c) ? indices[k - 2] : ground(b)
    }
  } else {
    const stride = batch.part === 'excavation' ? 6 : 3
    const known = new Uint32Array(count * 3 * stride)
    const rim = collectRim && batch.part === 'excavation' && !rims.has(batch) ? rockEdgeIndex(count) : undefined
    const vertex = (q: WorldPointMm, position: number, axis: number) => {
      const key = position * stride + axis
      const found = known[key]
      if (found) return found - 1
      const index = points.length
      axes[index] = axis
      points.push(q)
      known[key] = index + 1
      return index
    }
    let ia = 0, ib = 0, ic = 0
    for (let i = 0; i < count; i++) {
      if ((i & 1023) === 1023) yield
      const { a, b, c, kind } = batch.faces[i]
      const axis = batch.axes[i] + (kind === 'excavation-ceiling' ? 3 : 0)
      const previous = batch.faces[i - 1], prevB = ib
      ia = previous && samePoint(a, previous.a) ? ia : id(a.x, a.y, a.elevationMm)
      ib = previous && samePoint(b, previous.c) ? ic : id(b.x, b.y, b.elevationMm)
      ic = previous && samePoint(c, previous.b) ? prevB : id(c.x, c.y, c.elevationMm)
      rim?.triangle(i, ia, ib, ic)
      indices[i * 3] = vertex(a, ia, axis)
      indices[i * 3 + 1] = vertex(c, ic, axis)
      indices[i * 3 + 2] = vertex(b, ib, axis)
    }
    if (rim) retainRim(batch, rim.unmatched)
  }
  const positions = new Float32Array(points.length * 3), uv = new Float32Array(points.length * 2)
  const colors = batch.part === 'ground' ? undefined : new Float32Array(positions.length)
  for (let i = 0; i < points.length; i++) {
    if ((i & 2047) === 2047) yield
    const q = points[i], direction = axes?.[i] ?? 0, axis = direction % 3
    const x = q.x / 1000, y = q.elevationMm / 1000, z = q.y / 1000
    positions[i * 3] = x
    positions[i * 3 + 1] = y
    positions[i * 3 + 2] = z
    // A cavity's seed shifts the glTF UV phase, never the world strata.
    const shift = direction >= 3 && natural ? textureOffset : 0
    uv[i * 2] = ((axis === 1 ? z : x) + shift) / repeat[0]
    uv[i * 2 + 1] = (axis ? y : z) / repeat[1]
    if (colors) {
      // Keep the floor and inherited texture finishes unchanged. The same
      // value field crosses tile, UV and arch boundaries. Explicit paint
      // supplies the entire hue, automatic rock keeps its mineral variation.
      const wallOrCeiling = direction && returns
      const shade = wallOrCeiling ? returnValue(x, y, z, wallOrCeiling) : 1
      const [r, g, b] = wallOrCeiling && wallOrCeiling.cutColor ? [1, 1, 1] : mineralTint(x, y, z, seed, batch.part === 'floating-rock')
      colors[i * 3] = r * shade
      colors[i * 3 + 1] = g * shade
      colors[i * 3 + 2] = b * shade
    }
  }
  // Cull the same Float32 collapses as meshGeometry. Face metadata must
  // follow surviving triangles, including the kernel's space-owned rock walls.
  const faceKinds: RockFaceKind[] | undefined = batch.part === 'excavation' ? [] : undefined
  let folded: Uint8Array | undefined
  let used = 0
  for (let i = 0; i < indices.length; i += 3) {
    if (i && (i & 4095) === 0) yield
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const bx = positions[b] - positions[a], by = positions[b + 1] - positions[a + 1], bz = positions[b + 2] - positions[a + 2]
    const cx = positions[c] - positions[a], cy = positions[c + 1] - positions[a + 1], cz = positions[c + 2] - positions[a + 2]
    const ny = bz * cx - bx * cz
    if (!ny && by * cz === bz * cy && bx * cy === by * cx) continue
    // The average vertex normal on a symmetric ridge can point straight up.
    // Mark both ends of every potentially sharp edge before averaging.
    if (!colors && (by || cy) && (by * cz - bz * cy) ** 2 + (bx * cy - by * cx) ** 2 > halfGroundSlopeSq * ny * ny) {
      folded ??= new Uint8Array(points.length)
      folded[indices[i]] = folded[indices[i + 1]] = folded[indices[i + 2]] = 1
    }
    if (faceKinds) {
      const kind = batch.faces[i / 3].kind
      faceKinds.push(kind === 'excavation-ceiling' || kind === 'excavation-floor' ? kind : 'excavation-wall')
    }
    if (used !== i) {
      indices[used] = indices[i]
      indices[used + 1] = indices[i + 1]
      indices[used + 2] = indices[i + 2]
    }
    used += 3
  }
  buffers.repeat = signature
  return buffers.piece = { positions, uv, colors, indices: indices.subarray(0, used), faceKinds, folded }
}

function returnValue(x: number, y: number, z: number, cut: TerrainExcavationV2) {
  const h = y - cut.bottomElevationMm / 1000
  const heel = 1 - THREE.MathUtils.smoothstep(h, 0, .65)
  const recess = THREE.MathUtils.smoothstep(h / Math.max(.001, cut.clearHeightMm / 1000), .62, 1.18)
  const bedding = naturalNoise(.39 * x - .21 * z, .17 * x + .089 * z + 1.13 * y, (cut.seed ?? 0) ^ 1283)
  return .985 - .108 * bedding - .103 * heel - .074 * recess
}

function regionGeometry(pieces: Piece[], natural: boolean) {
  let vertices = 0, corners = 0
  for (const piece of pieces) {
    vertices += piece.positions.length / 3
    corners += piece.indices.length
  }
  const positions = new Float32Array(vertices * 3)
  const uv = natural ? undefined : new Float32Array(vertices * 2)
  const colors = pieces[0].colors && new Float32Array(vertices * 3)
  const indices = vertices <= 65535 ? new Uint16Array(corners) : new Uint32Array(corners)
  const faceKinds = pieces[0].faceKinds && new Array<RockFaceKind>(corners / 3)
  let folded: Uint8Array | undefined
  let offset = 0, start = 0
  for (const piece of pieces) {
    positions.set(piece.positions, offset * 3)
    uv?.set(piece.uv, offset * 2)
    if (colors && piece.colors) colors.set(piece.colors, offset * 3)
    if (piece.folded) {
      folded ??= new Uint8Array(vertices)
      folded.set(piece.folded, offset)
    }
    if (faceKinds && piece.faceKinds) {
      for (let i = 0; i < piece.faceKinds.length; i++) faceKinds[start / 3 + i] = piece.faceKinds[i]
    }
    for (let i = 0; i < piece.indices.length; i++) indices[start + i] = piece.indices[i] + offset
    offset += piece.positions.length / 3
    start += piece.indices.length
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  if (uv) geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  if (colors) geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  setGeometryBounds(geometry, positions)
  // Only turf needs initial normals for tint and the gentle-interior shortcut.
  if (!colors) updateSurfaceNormals(geometry)
  return { geometry, faceKinds, folded }
}

/** Low-frequency mineral colour survives static export and the fast frame.
 * The same dipped beds continue over the apron. Suspended rock favours blocks. */
export function mineralTint(x: number, y: number, z: number, seed = 0, suspended = false) {
  // Match the fragment dip and both folds even on the horizon apron.
  const fold = .46 * Math.sin(x * .139 - z * .082) + .21 * Math.sin(x * .118 + z * .277)
  const level = y + x * .073 + z * .041 + fold
  const bed = naturalNoise(level / 6.2, (x - .7 * z) / 23, 719)
  const block = naturalNoise(x * .211 - z * .137 + y * .053, y * .139 + z * .113, seed ^ 487)
  const light = .865 + (suspended ? .035 : .107) * bed + (suspended ? .143 : .072) * block
  const warmth = suspended ? .045 + (block - .5) * .084 : (bed - .5) * .075
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  return [clamp(light * (1 + warmth)), clamp(light), clamp(light * (1 - warmth))]
}

function lineBatch() {
  const positions: number[] = [], indices: number[] = [], uv: number[] = []
  const from = new THREE.Vector3(), to = new THREE.Vector3(), line = new THREE.Vector3(), side = new THREE.Vector3()
  const across = new THREE.Vector3(), up = new THREE.Vector3(), vertex = new THREE.Vector3()
  function push(a: WorldPointMm, b: WorldPointMm, radius: number, sides: number) {
    from.set(a.x, a.elevationMm, a.y).multiplyScalar(.001)
    to.set(b.x, b.elevationMm, b.y).multiplyScalar(.001)
    line.subVectors(to, from)
    const length = line.length()
    if (length < .00001) return
    line.normalize()
    if (Math.abs(line.y) > .93) side.set(1, 0, 0)
    else side.set(0, 1, 0)
    across.crossVectors(line, side).normalize()
    up.crossVectors(line, across)
    const start = positions.length / 3
    for (let i = 0; i < 2; i++) for (let j = 0; j < sides; j++) {
      const angle = (j + .5) * Math.PI * 2 / sides
      vertex.copy(i === 0 ? from : to)
        .addScaledVector(across, Math.cos(angle) * radius).addScaledVector(up, Math.sin(angle) * radius)
      positions.push(vertex.x, vertex.y, vertex.z)
      uv.push(j / sides, i * length)
    }
    for (let i = 0; i < sides; i++) {
      const a = start + i, b = start + (i + 1) % sides
      indices.push(a, b, a + sides, b, b + sides, a + sides)
    }
    for (let j = 2; j < sides; j++) indices.push(start, start + j, start + j - 1,
      start + sides, start + j - 1 + sides, start + j + sides)
  }
  return { push, geometry: () => {
    if (!indices.length) return
    return meshGeometry(positions, uv, indices)
  } }
}

type Rim = { face: GeologyFacetV2; a: WorldPointMm; b: WorldPointMm }
const rims = new WeakMap<Batch, Map<string, Rim>>()

/** In a welded shell only unpaired cave edges can meet the outside. Cancel
 * the floor as well, or an invisible transverse beam can cross a gallery. */
function retainRim(batch: Batch, unmatched: Map<number, number> | Uint32Array) {
  batch.buffers.sides ??= Uint32Array.from(unmatched.values())
  const edges = new Map<string, Rim>()
  for (const side of unmatched.values()) {
    const face = batch.faces[Math.floor(side / 3)]
    const i = side % 3
    const a = i === 0 ? face.a : i === 1 ? face.b : face.c
    const b = i === 0 ? face.b : i === 1 ? face.c : face.a
    const u = coords(a), v = coords(b)
    edges.set(u < v ? u + ' ' + v : v + ' ' + u, { face, a, b })
  }
  rims.set(batch, edges)
  return edges
}

function portalCollector(cuts: Map<string, TerrainExcavationV2>, exportStatic: boolean) {
  if (![...cuts.values()].some(cut => !exportStatic && cut.visibility === 'public' ||
    cut.entranceFrame && cut.entranceFrame !== 'none')) return
  const edges = new Map<string, Rim>()
  return {
    edges,
    *collect(batch: Batch) {
      if (batch.part !== 'excavation') return
      // A finish-only edit can add a frame to already cached rock.
      const boundary = rims.get(batch) ?? retainRim(batch, (yield* unpairedRockEdges(batch.faces, 1e-4)).unmatched)
      for (const [k, edge] of boundary) if (!edges.delete(k)) edges.set(k, edge)
    },
    finish(group: THREE.Group, packFor: PackResolver, tracker: ResourceTracker) {
      const lines = new Map<string, ReturnType<typeof lineBatch>>()
      for (const { face, a, b } of edges.values()) {
        if (face.kind === 'excavation-floor') continue
        const cut = cuts.get(face.spaceId!)
        if (!cut?.entranceFrame || cut.entranceFrame === 'none') continue
        let batch = lines.get(cut.id)
        if (!batch) lines.set(cut.id, batch = lineBatch())
        const radius = cut.entranceFrame === 'timber' ? .105 : cut.entranceFrame === 'rock' ? .21 : .15
        batch.push(a, b, radius, cut.entranceFrame === 'rock' ? 6 : 4)
      }
      for (const [id, batch] of lines) {
        const geometry = batch.geometry()
        if (!geometry) continue
        const cut = cuts.get(id)!
        const material = cut.entranceFrame === 'timber' ? 'bridge-timber' : cut.entranceFrame === 'rock' ? 'ground-rock' : 'stone-floor'
        const surface = surfaceMaterial(packFor().getSurfaceMaterial(THREE, material), tracker)
        surface.flatShading = true
        const mesh = addMesh(group, 'excavation-frame', tracker.trackGeometry(geometry), surface)
        mesh.userData.pickTarget = { kind: 'excavation', id }
      }
    },
  }
}

export interface EdgeFinish {
  key: string
  areaId?: string
  material: THREE.MeshStandardMaterial
  updated?: () => void
}

type GeologicalFinish = EdgeFinish & RockMassSurface

function rockFinishKey(cliff: EscarpmentV2 | undefined, area: TerrainAreaV2 | undefined, packId: string): string {
  return cliff?.surfaceAssetRef || area?.surfaceAssetRef || area?.textureAssetId
    ? JSON.stringify(['rock-host', cliff?.id, area?.id])
    : 'rock-host/' + packId
}

/** Keep the 16m editable topology and face indices. Only the GPU geometry
 * is coalesced, by region, pick owner, finish and shadow eligibility. */
export function* mountGeologicalGround(group: THREE.Group, view: WorldViewV2, packFor: PackResolver, tracker: ResourceTracker,
  mode: SurfaceTextureMode, quality: ThreeQuality, natural: NaturalGround | undefined,
  lookup: (area?: TerrainAreaV2) => MaterialTriple<THREE.Texture>,
  tint: (geometry: THREE.BufferGeometry, datum: number) => void,
  recordEdge: (x: number, z: number, h: number) => void,
  swatch: (surface: MaterialTriple<THREE.Texture>) => THREE.Color = s => new THREE.Color(s.color),
  scene?: AudienceSceneV2, exportStatic = tracker.staticScene, details?: TerrainRockDetails) {
  const geology = geologyForView(view)
  scene = rockSceneForView(view, scene)
  const plan = rockPlanForView(view, scene)
  const synchronous: boolean | void = yield
  const bake = exportStatic || synchronous || details ? undefined : beginRockBake(view, scene, geology, plan, quality, tracker)
  const lithologies = plannedLithologies(plan)
  const groundContacts = new Map<THREE.MeshStandardMaterial, boolean>()
  const areas = new Map(view.terrainAreas.map(area => [area.id, area]))
  const cuts = new Map(view.excavations?.filter(cut => cut.terrainFloorId === view.floor.id).map(cut => [cut.id, cut]))
  const cliffs = new Map(view.escarpments?.map(c => [c.id, c]))
  const cutHosts = new Map<string, { id: string; point: PointMm }>()
  for (const cut of cuts.values()) {
    if (cut.cutColor) continue
    const ring = cut.polygonMm
    const top = cut.bottomElevationMm + cut.clearHeightMm + (cut.ceiling?.kind === 'arch' ? cut.ceiling.riseMm : 0)
    // A cut can pass right through the wall with every authored corner
    // outside the rock. Probe its edges before settling on the floor paint.
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const steps = cliffs.size ? Math.max(1, Math.min(256, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 650))) : 1
      for (let k = 0; k < steps; k++) {
        const point = { x: Math.round(a.x + (b.x - a.x) * k / steps), y: Math.round(a.y + (b.y - a.y) * k / steps) }
        const span = geology.terrainIntervalsAt(view.floor.id, point, 'host').find(s =>
          s.bottomElevationMm < top && s.topElevationMm > cut.bottomElevationMm)
        const id = span?.topCliffId ?? span?.bottomCliffId ?? span?.bottomEntityId ?? span?.entityId
        if (!id) continue
        if (!cutHosts.has(cut.id) || cliffs.has(id)) cutHosts.set(cut.id, { id, point })
        if (cliffs.has(id)) break
      }
      if (cliffs.has(cutHosts.get(cut.id)?.id ?? '')) break
    }
  }
  const bends = new Map([...cliffs].map(([id, cliff]) => [id, guideBends(cliff)]))
  const sampler = [...cliffs.values()].some(c => !c.surfaceAssetRef) && view.terrainAreas.some(a => a.surfaceAssetRef || a.textureAssetId)
    ? createGroundSamplerMm(view) : undefined
  const paintedAreaAt = sampler && ((point: PointMm) => {
    const sample = sampler.areaAt(point)
    if (sample?.kind === 'ground' && (sample.surfaceAssetRef || sample.textureAssetId)) return sample
  })
  const paint = paintedAreaAt && (({ a, b, c }: GeologyFacetV2) =>
    paintedAreaAt({ x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 })?.id)
  const normals: Parameters<typeof rockNormalSteps>[0] = []
  const portals = portalCollector(cuts, exportStatic)
  const surfaces = new Map<string, GeologicalFinish>()
  const hostFinishes = new Map<string, Map<string, GeologicalFinish>>()
  const slopeFinishes = new Map<string, GeologicalFinish>()
  const minerals = new Map<MaterialTriple<THREE.Texture>, MaterialTriple<THREE.Texture>>()
  // Preserve the pack's palette and roughness without repeating its gravel or mortar.
  function mineral(base: MaterialTriple<THREE.Texture>) {
    let palette = minerals.get(base)
    if (!palette) {
      palette = mineralSurface(base, swatch(base))
      minerals.set(base, palette)
    }
    return palette
  }
  const finishes = view.environment.landscape?.baseFloorId === view.floor.id ? new Map<string, EdgeFinish>() : undefined
  const regions = new Map<string, { material?: THREE.MeshStandardMaterial; id?: string; part: RockPart;
    shadow: boolean; pieces: Piece[]; repeat?: number[] }>()
  const { x, y, width, height } = view.boundsMm
  const minX = Math.fround(x / 1000), maxX = Math.fround((x + width) / 1000)
  const minZ = Math.fround(y / 1000), maxZ = Math.fround((y + height) / 1000)
  for (const tile of geology.tileSteps(view.floor.id)) {
    if (!tile) { yield; continue }
    if (tile.castsShadow && tile.facets.length > 2500) yield
    const cached = groups(tile)
    const batches = paint ? cached.flatMap(batch => batch.part === 'rock' && batch.entityId &&
      cliffs.has(batch.entityId) && !cliffs.get(batch.entityId)?.surfaceAssetRef ? paintedBatches(batch, paint) : batch) : cached
    const box = tile.boundsMm
    const edge = box.x === x || box.y === y || box.x + box.width === x + width || box.y + box.height === y + height
    for (const batch of batches) {
      const { entityId, part } = batch
      const exterior = part === 'ground' || part === 'slope'
      const cutHost = part === 'excavation' && entityId ? cutHosts.get(entityId) : undefined
      const hostId = part === 'excavation' ? cutHost?.id : entityId
      const cliff = (part === 'rock' || part === 'excavation') && hostId ? cliffs.get(hostId) : undefined
      const owner = cliff ? batch.paintId ?? (cutHost && !cliff.surfaceAssetRef ? paintedAreaAt?.(cutHost.point)?.id : undefined) : hostId
      const area = owner ? areas.get(owner) : undefined
      const ref = cliff?.surfaceAssetRef ?? area?.surfaceAssetRef
      const cave = part === 'excavation' && entityId ? cuts.get(entityId) : undefined
      const colour = cave?.cutColor
      // The user's paint is continuous across the slope threshold. A shelf
      // cut out of a painted rock face must not pick up the default meadow.
      const automatic = !area || (!area.townSurface && !area.surfaceAssetRef && !area.textureAssetId && usesNaturalSurfaceColor(area))
      const useNature = natural && part === 'ground' && automatic
      const stone = part === 'slope' && automatic
      const rockPack = !exterior || stone ? packFor(area?.packId) : undefined
      const surface = rockPack ? rockPack.getSurfaceMaterial(THREE, 'ground-rock') :
        area?.kind === 'water' ? packFor(area.packId).getSurfaceMaterial(THREE, resolveFluidSettings(area).bedMaterial) : lookup(area)
      const triple = !exterior || stone || area?.material === 'ground-rock' ? mineral(surface) : surface
      const piece = yield* geometryFor(batch, triple.repeatMeters, tile.castsShadow && !!portals, cave, !ref && !area?.textureAssetId)
      if (tile.castsShadow && portals) yield* portals.collect(batch)
      const rockHost = !!cliff || part === 'floating-rock' || part === 'excavation' && !colour
      const cohort = rockHost || stone ? rockFinishKey(cliff, area, rockPack!.id) : part + '//' + (area?.id ?? colour ?? '')
      const input = { ...rockPaint(ref, area, !!colour || part === 'slope' && !automatic && area?.material !== 'ground-rock'),
        planner: lithologies.get(hostId ?? view.floor.id) }
      // A steep triangle at a shallow water bank does not by itself constitute
      // a geological host. Keep the macro field without leasing a third family.
      if (stone && !plan && !cliffs.size) input.paint = 'landscape'
      const materialKey = part === 'ground' ? cohort : JSON.stringify([cohort, input.paint, resolveRockAppearance(input).lithology])
      const painted = finishes && (ref || area?.textureAssetId) && !useNature
      let finish = surfaces.get(materialKey)
      let material = finish?.material
      if (!useNature && !material) {
        material = cliff || ref || area?.textureAssetId || exterior && !stone && area?.kind !== 'water' ?
          resolveSurfaceAssetMaterial(triple, ref, view, tracker, mode, area?.textureAssetId, [3, 3], .5,
            () => {
              if (finish) rockFinish(finish.material)?.refresh()
              finish?.updated?.()
            }) :
          surfaceMaterial(triple, tracker)
        if (colour) material.color.set(colour)
        material.vertexColors = true
        material.flatShading = false
        finish = { key: materialKey, areaId: area?.id, material, repeat: triple.repeatMeters ?? [1, 1], cohort }
        if (part !== 'ground') {
          const registered = registerRockFinish(finish, input)
          // The host already knows its finish. Decode its library maps while
          // the remaining tiles, normals, sky and ecology are still building.
          // A painted surface must first resolve its actual colour swatch.
          if (!details && !exportStatic && !tracker.staticScene && registered.library && typeof createImageBitmap === 'function') {
            const preload = () => {
              if (!tracker.isDisposed() && registered.library && !registered.pending) acquireRockPbrLease(registered.lithology, tracker)
            }
            if (registered.pending) registered.onResolved = preload
            else preload()
          }
        } else if (automatic) groundContacts.set(material, false)
        surfaces.set(materialKey, finish)
      }
      if (rockHost && entityId && finish) {
        let variants = hostFinishes.get(entityId)
        if (!variants) hostFinishes.set(entityId, variants = new Map())
        // One projected host supplies one effective mineral per painted area.
        // Look it up by host and paint even if the planner guessed a different family.
        variants.set(cohort, finish)
      }
      if (part === 'slope' && finish) slopeFinishes.set(entityId ?? view.floor.id, finish)
      const key = JSON.stringify([Math.floor((box.x - x) / 48000), Math.floor((box.y - y) / 48000),
        part, material?.id, entityId, tile.castsShadow])
      let region = regions.get(key)
      if (!region) regions.set(key, region = { material, id: entityId, part, shadow: tile.castsShadow, pieces: [],
        repeat: part !== 'ground' ? triple.repeatMeters ?? [1, 1] : undefined })
      if (cliff && painted && finish) finishes.set('cliff/' + cliff.id, finish)
      region.pieces.push(piece)
      if (exterior && edge) {
        const pos = piece.positions
        for (let i = 0; i < pos.length; i += 3) {
          const xM = pos[i], zM = pos[i + 2]
          if (xM !== minX && xM !== maxX && zM !== minZ && zM !== maxZ) continue
          recordEdge(xM, zM, pos[i + 1])
          // Slopes and turf can share one area. Only the faces that really
          // use a custom finish can extend it beyond this station.
          if (painted && finish) finishes.set(xM + '/' + zM, finish)
        }
      }
    }
    yield
  }
  const hostMeshes: { mesh: THREE.Mesh; id: string; hostKind: 'host-shell' | 'host-cliff' }[] = []
  for (const { material, id, pieces, part, shadow, repeat } of regions.values()) {
    const { geometry, faceKinds, folded } = regionGeometry(pieces, !material)
    if (part === 'ground' && material) tint(geometry, view.floor.elevationMm / 1000)
    const cliff = part === 'rock' && id ? cliffs.get(id) : undefined
    const name = part === 'ground' ? 'terrain-ground' : part === 'excavation' ? 'excavation-shell' :
      part === 'floating-rock' ? 'floating-rock' : part === 'slope' || cliff ? 'exposed-rock' : 'patch-base'
    const finish = material ?? natural!.apply(geometry)
    const mesh = addMesh(group, name, tracker.trackGeometry(geometry), finish)
    mesh.userData.weldedTerrain = true
    if (!exportStatic) {
      mesh.userData.planSectionHost = view.floor.id
      if (part === 'excavation') mesh.userData.planExcavationFloor = id && cuts.get(id)?.floorId
    }
    mesh.castShadow = shadow
    if (!material) {
      mesh.userData.naturalSurface = true
      groundContacts.set(finish, true)
    }
    if (repeat) {
      mesh.userData.rockRepeat = repeat
      mesh.userData.rockSurface = true
    }
    normals.push({ geometry, rock: !!repeat, turf: part === 'ground', faceKinds, folded,
      kind: part === 'excavation' ? undefined : part, curvedGuide: cliff && bends.get(cliff.id) })
    if (id) {
      mesh.userData.terrainId = id
      mesh.userData.pickTarget = { kind: cliff ? 'escarpment' : part === 'excavation' ? 'excavation' : 'terrainArea', id }
    }
    if (part === 'floating-rock' || cliff || part === 'slope' && plan) {
      hostMeshes.push({ mesh, id: id ?? view.floor.id, hostKind: part === 'floating-rock' ? 'host-shell' : 'host-cliff' })
    }
    yield
  }
  if (normals.some(s => s.rock || s.folded)) yield* rockNormalSteps(normals, exportStatic, exportStatic ? undefined : {
    pieces: Array.from(regions.values(), region => region.pieces),
    guides: JSON.stringify(view.escarpments ?? []),
  })
  portals?.finish(group, packFor, tracker)
  if (!exportStatic) {
    yield
    group.userData[A4_PORTAL_USERDATA_KEY] = extractExcavationApertures(view, geology, scene, portals?.edges.values())
  }
  function* captureHosts(surfaces: RockSurfaceMeshV3[], local = false) {
    if (!local) group.updateWorldMatrix(true, true)
    for (const { mesh, id, hostKind } of hostMeshes) {
      if (local) mesh.updateMatrix()
      surfaces.push(rockSurfaceMesh(mesh.geometry, { id: `${id}/face/${surfaces.length}`, hostId: id, hostKind },
        local ? mesh.matrix : mesh.matrixWorld))
      yield
    }
  }
  const edgeEcology = yield* mountTerrainRocksSteps(group, view, scene, packFor, tracker, quality, mode, {
    geology, plan, captureHosts, groundContacts, exportStatic,
    details,
    skySurfaces: exportStatic ? undefined : normals.map(s => s.geometry), bake,
    resolveMaterial(instance, resolvePack) {
      const cliff = cliffs.get(instance.hostId)
      if (instance.hostKind === 'heightfield' || instance.hostKind === 'talus' && !cliff && view.floor.terrainDomain !== 'patches') {
        return slopeFinishes.get(instance.hostId)
      }
      const area = cliff ? (!cliff.surfaceAssetRef ? paintedAreaAt?.(instance.positionMm) : undefined) : areas.get(instance.hostId)
      const pack = resolvePack(area?.packId)
      const variants = hostFinishes.get(instance.hostId)
      const cohort = rockFinishKey(cliff, area, pack.id)
      const host = variants?.get(cohort) ?? variants?.values().next().value
      if (host) return host
      // Use the existing mineral palette for deposits outside a painted shell.
      const base = rockFinishKey(undefined, undefined, pack.id)
      const key = JSON.stringify([base, 'automatic', instance.lithology])
      let finish = surfaces.get(key)
      if (!finish) {
        const triple = mineral(pack.getSurfaceMaterial(THREE, 'ground-rock'))
        finish = { key, material: surfaceMaterial(triple, tracker), repeat: triple.repeatMeters ?? [1, 1], cohort: base }
        registerRockFinish(finish, { planner: instance.lithology })
        surfaces.set(key, finish)
      }
      return finish
    },
  })
  return { finishes, edgeEcology }
}
