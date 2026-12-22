import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import {
  resolveFluidSettings, type MaterialTriple, type TerrainAreaV2, type TerrainExcavationV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { geologyForView, naturalNoise, rockEdgeIndex, rockVertexIndex, unpairedRockEdges, usesNaturalSurfaceColor, type GeologyFacetV2, type GeologyTileV2 } from '@sceneweave/terrain'
import { addMesh, meshGeometry, resolveSurfaceAssetMaterial, surfaceMaterial } from './architecture.js'
import type { SurfaceTextureMode } from './engine.js'
import type { NaturalGround } from './natural-ground.js'
import type { PackResolver } from './pack-context.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'

type RockPart = 'ground' | 'slope' | 'floating-rock' | 'excavation' | 'rock'
type Batch = { part: RockPart; entityId?: string; faces: GeologyFacetV2[]; geometry?: THREE.BufferGeometry; repeat?: string }
const packed = new WeakMap<GeologyTileV2, Batch[]>()

// Project a face too steep for turf along its dominant axis. The welded
// vertices stay put, including the intersections with the cave ceiling.
function sideAxis({ a, b, c }: GeologyFacetV2, vertical = false) {
  const x = b.x - a.x, y = b.y - a.y, z = b.elevationMm - a.elevationMm
  const u = c.x - a.x, v = c.y - a.y, w = c.elevationMm - a.elevationMm
  const nx = y * w - z * v, ny = z * u - x * w, nz = x * v - y * u
  if (!vertical && nx * nx + ny * ny <= 2.04 * nz * nz) return 0
  return Math.abs(nx) > Math.abs(ny) ? 1 : 2
}

function groups(tile: GeologyTileV2) {
  const cached = packed.get(tile)
  if (cached) return cached
  const byId = new Map<string, Batch>()
  for (const face of tile.facets) {
    const part: RockPart = face.spaceId ? 'excavation' : face.kind === 'ground' ?
      (tile.castsShadow && sideAxis(face) ? 'slope' : 'ground') :
      face.kind === 'floating-rock' ? 'floating-rock' : 'rock'
    const key = part + '/' + (face.entityId ?? '')
    let batch = byId.get(key)
    if (!batch) byId.set(key, batch = { part, entityId: face.entityId, faces: [] })
    batch.faces.push(face)
  }
  const batches = [...byId.values()]
  packed.set(tile, batches)
  return batches
}

function coords(p: WorldPointMm) {
  return Math.round(p.x * 10000) + ':' + Math.round(p.y * 10000) + ':' + Math.round(p.elevationMm * 10000)
}

function* geometryFor(batch: Batch, repeat: [number, number] = [1, 1], collectRim = false, cave?: TerrainExcavationV2) {
  const seed = cave?.seed ?? 0
  const textureOffset = ((Math.imul(seed, 0x9e3779b1) >>> 0) / 4294967296) * 19
  const natural = cave && (cave.ceiling?.kind ?? 'natural') === 'natural'
  const signature = repeat.join(',') + '/' + seed + '/' + !!natural
  if (batch.geometry && batch.repeat === signature) return batch.geometry.clone()
  const positions: number[] = [], indices: number[] = [], uv: number[] = [], colors: number[] = []
  const id = rockVertexIndex(1e-4)
  const known = new Map<number, number>()
  const rim = collectRim && batch.part === 'excavation' && !rims.has(batch) ? rockEdgeIndex() : undefined
  function vertex(q: WorldPointMm, axis: number, position: number, ceiling: boolean, lip: number, plane: number) {
    const key = position * 90 + axis + (ceiling ? 3 : 0) + lip * 6 + plane * 18
    const found = known.get(key)
    if (found !== undefined) return found
    const x = q.x / 1000, y = q.elevationMm / 1000, z = q.y / 1000
    const i = positions.length / 3
    positions.push(x, y, z)
    const u = axis === 1 ? z : x, v = axis ? y : z
    // Natural ceilings use the pack's rock detail, with a seeded, locally
    // varying texture projection. Collision and the welded plane never move.
    const grain = ceiling && natural ? naturalNoise(x * .94, z * .94, seed ^ 0x73ab) - .5 : 0
    if (batch.part === 'ground') uv.push(u / repeat[0], v / repeat[1])
    else if (ceiling && cave?.ceiling?.kind === 'flat') uv.push((u + textureOffset) / repeat[0], v / repeat[1])
    else {
      // Low-frequency offsets keep a large rock face from repeating
      // the same mineral grain in straight rows. Identical coordinates
      // and projection axes agree across independently rebuilt tiles.
      const drift = Math.sin(u * .25 + v * .24) * .51 + Math.sin(u * .57 - v * .16) * .31 + textureOffset + grain * .32
      uv.push((u + drift + .17 * v) / (repeat[0] * 1.86), (v + drift - .08 * u) / (repeat[1] * 1.26))
    }
    if (batch.part !== 'ground') {
      if (batch.part === 'floating-rock' && lip) {
        // Split at the actual upper rim. Thin pieces of sod and soil read
        // independently of the very blue ambient light below an overhang.
        const soil = .85 + naturalNoise(x / 3, z / 3, seed) * .56
        if (lip === 2) colors.push(1.48 * soil, 1.74 * soil, .31 * soil)
        else colors.push(1.32 * soil, .83 * soil, .43 * soil)
      } else {
        const [r, g, b] = mineralTint(x, y, z, seed, batch.part === 'floating-rock')
        // Ambient occlusion on the downward planes and warm bounce on the
        // exposed edges. Quantising the facet slope keeps large rock planes
        // legible in diffuse light without separating the welded positions.
        const value = plane ? .32 + plane * .31 : (ceiling ? .72 : 1) + grain * .38
        colors.push(r * value, g * value, b * value * (plane ? 1.36 - plane * .14 : 1))
      }
    }
    known.set(key, i)
    return i
  }
  let count = 0
  for (const face of batch.faces) {
    if (++count % 1024 === 0) yield
    const { a, b, c, kind } = face
    const axis = batch.part === 'ground' ? 0 : sideAxis(face, kind === 'rock')
    const ia = id(a), ib = id(b), ic = id(c)
    rim?.triangle(count - 1, ia, ib, ic)
    // Vertical is Z in the kernel, Y in Three. Reverse the winding once.
    const ceiling = kind === 'excavation-ceiling'
    const suspended = kind === 'floating-rock'
    const cross = suspended ? (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) : 0
    const wall = suspended && axis && Math.abs(cross) < 1e-4
    let plane = 0
    if (suspended && !wall) {
      const dy = b.elevationMm - a.elevationMm, dv = c.elevationMm - a.elevationMm
      const nx = (b.y - a.y) * dv - dy * (c.y - a.y), nz = dy * (c.x - a.x) - (b.x - a.x) * dv
      const facing = (.84 * nx + .53 * nz - .84 * Math.abs(cross)) / (Math.hypot(nx, nz, cross) || 1)
      plane = facing < -.51 ? 1 : facing < -.06 ? 2 : facing < .58 ? 3 : 4
    }
    const mid = wall ? (Math.max(a.elevationMm, b.elevationMm, c.elevationMm) +
      Math.min(a.elevationMm, b.elevationMm, c.elevationMm)) / 2 : 0
    indices.push(vertex(a, axis, ia, ceiling, wall ? a.elevationMm > mid ? 2 : 1 : 0, plane),
      vertex(c, axis, ic, ceiling, wall ? c.elevationMm > mid ? 2 : 1 : 0, plane),
      vertex(b, axis, ib, ceiling, wall ? b.elevationMm > mid ? 2 : 1 : 0, plane))
  }
  if (rim) retainRim(batch, rim.unmatched)
  const geometry = meshGeometry(positions, uv, indices)
  if (colors.length) geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  batch.repeat = signature
  batch.geometry = geometry.clone()
  return geometry
}

/** Continuous 3D strata. No world-height band or projection seam can
 * restart the noise, including where a tile meets the horizon apron. */
export function mineralTint(x: number, y: number, z: number, seed = 0, suspended = false) {
  const seam = naturalNoise(x * .096 + y * .023, z * .106 - y * .046, seed ^ 361)
  const block = naturalNoise(x * .255 - z * .169 + y * .034, y * .127 + z * .089, seed ^ 719)
  const fold = y + seam * 4.3 + block * 1.6 + x * .13 - z * .18
  const beds = naturalNoise(fold * .51, x * .093 + z * .13, seed ^ 2372)
  const crack = Math.max(0, 1 - Math.abs(block - .47) * 14) * (.36 + .64 * seam)
  const light = .64 + block * .37 + beds * .33 - crack * .24
  if (suspended) {
    const facet = naturalNoise(x / 1.7 + z / 2.8, y / 2.3 - z / 2, seed ^ 982)
    const sun = .1 + .38 * seam + .59 * facet
    const level = light * (.48 + 1.54 * facet)
    return [level * (.66 + .94 * sun), level * (.85 + .61 * sun), level * (1.29 - .52 * sun)]
  }
  return [light * (.93 + seam * .15), light * (.9 + beds * .15), light * (1.09 - seam * .21)]
}

function lineBatch() {
  const positions: number[] = [], indices: number[] = [], uv: number[] = [], colors: number[] = []
  const from = new THREE.Vector3(), to = new THREE.Vector3(), line = new THREE.Vector3(), side = new THREE.Vector3()
  const across = new THREE.Vector3(), up = new THREE.Vector3(), vertex = new THREE.Vector3()
  function push(a: WorldPointMm, b: WorldPointMm, r0: number, r1: number, sides: number, color?: THREE.Color) {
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
      const angle = (j + .5) * Math.PI * 2 / sides, radius = i === 0 ? r0 : r1
      vertex.copy(i === 0 ? from : to)
        .addScaledVector(across, Math.cos(angle) * radius).addScaledVector(up, Math.sin(angle) * radius)
      positions.push(vertex.x, vertex.y, vertex.z)
      if (color) colors.push(color.r, color.g, color.b)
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
    const geometry = meshGeometry(positions, uv, indices)
    if (colors.length) geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    return geometry
  } }
}

type Rim = { face: GeologyFacetV2; a: WorldPointMm; b: WorldPointMm }
const rims = new WeakMap<Batch, Map<string, Rim>>()

/** In a welded shell only unpaired cave edges can meet the outside. Cancel
 * the floor as well, or an invisible transverse beam can cross a gallery. */
function retainRim(batch: Batch, unmatched: Map<number, number>) {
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

function portalCollector(cuts: Map<string, TerrainExcavationV2>) {
  if (![...cuts.values()].some(cut => cut.entranceFrame && cut.entranceFrame !== 'none')) return
  const edges = new Map<string, Rim>()
  return {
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
        batch.push(a, b, radius, radius, cut.entranceFrame === 'rock' ? 6 : 4)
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

function hangingRoots(view: WorldViewV2, quality: ThreeQuality, tracker: ResourceTracker, group: THREE.Group) {
  if (view.floor.terrainDomain !== 'patches') return
  const lines = lineBatch(), geology = geologyForView(view)
  const areas = new Map(view.terrainAreas.map(area => [area.id, area]))
  const wood = new THREE.Color('#886432')
  const greens = ['#274f27', '#437738', '#5c913b', '#8bad42'].map(s => new THREE.Color(s))
  const outlines = geology.patchOutlines(view.floor.id)
  const perimeter = outlines.reduce((sum, [points]) => sum + points.reduce((s, p, i) => {
    const b = points[(i + 1) % points.length]
    return s + Math.hypot(b.x - p.x, b.y - p.y)
  }, 0), 0)
  // Walk by arc length, not by edge count. A densely sampled first island
  // must not spend the entire budget before reaching the opposite shore.
  const interval = Math.max(1820, perimeter / (quality === 'high' ? 112 : 74))
  let station = interval * .235
  for (const [points] of outlines) {
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length]
      const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
      if (!length) continue
      for (; station < length; station += interval) {
        const t = station / length
        const nx = dy / length, nz = -dx / length
        const p = { x: a.x + dx * t - nx * 115, y: a.y + dy * t - nz * 115 }
        const span = geology.terrainIntervalsAt(view.floor.id, p, 'excavated')[0]
        if (!span || span.bottom !== 'floating-rock') continue
        const id = span.bottomEntityId ?? span.entityId
        const support = id ? areas.get(id)?.groundSupport : { mode: 'auto' as const }
        if (!support || (support.mode !== 'floating' && support.mode !== 'auto')) continue
        const n = naturalNoise(p.x * .0032, p.y * .0032, support.seed ?? 19)
        const cluster = naturalNoise(p.x / 4050, p.y / 4050, support.seed ?? 77)
        if (n * .34 + cluster * .66 >= (support.rootDensity ?? .48)) continue
        const fall = naturalNoise(p.x / 810, p.y / 730, support.seed ?? 37)
        const depth = 1160 + (1 - cluster) ** 2 * 5770 + fall * fall * 3750
        const origin = { ...p, elevationMm: span.topElevationMm - Math.min(340, (span.topElevationMm - span.bottomElevationMm) * .34) }
        const radius = .084 + .19 * (1 - cluster)
        const shoots = cluster > .52 ? 1 : quality === 'high' && n > .36 ? 3 : 2
        for (let branch = 0; branch < shoots; branch++) {
          let last = origin
          const spread = (branch === 1 ? -1 : branch === 2 ? 1 : 0) * (330 + 420 * n)
          for (let k = 1; k <= 4; k++) {
            const side = spread * Math.min(1, k / 2) + Math.sin(k * 1.36 + n * 17) * 156 + (fall - .5) * k * 261
            const out = 380 + 175 * Math.cos(k + branch * 3 + cluster * 14)
            const next = { x: p.x + nx * out - nz * side, y: p.y + nz * out + nx * side,
              elevationMm: origin.elevationMm - depth * (branch ? .42 + .46 * n : 1) * k / 4 }
            const r = radius * (branch ? .46 : 1)
            lines.push(last, next, r * (1.23 - k * .23), r * (1 - k * .23), branch ? 3 : 5,
              branch ? greens[k % 2] : wood)
            if (k <= (branch ? 3 : 2)) {
              // Paired tapered fronds, baked into the same coloured draw.
              for (const dir of [-1, 1]) {
                if (branch && k > 1 && dir === (n > .5 ? 1 : -1)) continue
                const width = dir * (285 + 288 * n - 47 * k)
                const tip = { x: next.x + nx * 230 - nz * width, y: next.y + nz * 230 + nx * width,
                  elevationMm: next.elevationMm - 386 - 540 * fall + k * 55 }
                lines.push(next, tip, .224 - .021 * k, .014, 3, greens[(branch + k + dir) % greens.length])
              }
            }
            last = next
          }
        }
      }
      station -= length
    }
  }
  const geometry = lines.geometry()
  if (!geometry) return
  const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .97, flatShading: true }))
  const roots = addMesh(group, 'hanging-roots', tracker.trackGeometry(geometry), material)
  roots.castShadow = false
  roots.raycast = () => {}
}

export interface EdgeFinish {
  key: string
  areaId?: string
  material: THREE.MeshStandardMaterial
  updated?: () => void
}

/** Keep the 16m editable topology and face indices. Only the GPU geometry
 * is coalesced, by region, pick owner, finish and shadow eligibility. */
export function* mountGeologicalGround(group: THREE.Group, view: WorldViewV2, packFor: PackResolver, tracker: ResourceTracker,
  mode: SurfaceTextureMode, quality: ThreeQuality, natural: NaturalGround | undefined,
  lookup: (area?: TerrainAreaV2) => MaterialTriple<THREE.Texture>,
  tint: (geometry: THREE.BufferGeometry, datum: number) => void,
  recordEdge: (x: number, z: number, h: number) => void) {
  const geology = geologyForView(view)
  const areas = new Map(view.terrainAreas.map(area => [area.id, area]))
  const cuts = new Map(view.excavations?.filter(cut => cut.terrainFloorId === view.floor.id).map(cut => [cut.id, cut]))
  const portals = portalCollector(cuts)
  const surfaces = new Map<string, EdgeFinish>()
  const finishes = view.environment.landscape?.baseFloorId === view.floor.id ? new Map<string, EdgeFinish>() : undefined
  const regions = new Map<string, { material: THREE.MeshStandardMaterial; id?: string; part: RockPart;
    shadow: boolean; natural: boolean; pieces: THREE.BufferGeometry[] }>()
  const { x, y, width, height } = view.boundsMm
  for (const tile of geology.tileSteps(view.floor.id)) {
    if (!tile) { yield; continue }
    if (tile.castsShadow && tile.facets.length > 2500) yield
    const batches = groups(tile)
    const box = tile.boundsMm
    const edge = box.x === x || box.y === y || box.x + box.width === x + width || box.y + box.height === y + height
    for (const batch of batches) {
      const { entityId, part } = batch
      const exterior = part === 'ground' || part === 'slope'
      const area = exterior && entityId ? areas.get(entityId) : undefined
      const cave = part === 'excavation' && entityId ? cuts.get(entityId) : undefined
      const colour = cave?.cutColor
      // The user's paint is continuous across the slope threshold. A shelf
      // cut out of a painted rock face must not pick up the default meadow.
      const automatic = !area || (!area.surfaceAssetRef && !area.textureAssetId && usesNaturalSurfaceColor(area))
      const useNature = natural && part === 'ground' && automatic
      const stone = part === 'slope' && automatic
      const triple = !exterior || stone ? packFor(area?.packId).getSurfaceMaterial(THREE, 'ground-rock') :
        area?.kind === 'water' ? packFor(area.packId).getSurfaceMaterial(THREE, resolveFluidSettings(area).bedMaterial) : lookup(area)
      const geometry = yield* geometryFor(batch, triple.repeatMeters, tile.castsShadow && !!portals, cave)
      if (tile.castsShadow && portals) yield* portals.collect(batch)
      const materialKey = part + '/' + (area?.id ?? colour ?? '')
      const painted = finishes && area?.kind === 'ground' && (area.surfaceAssetRef || area.textureAssetId) && !useNature
      let finish = surfaces.get(materialKey)
      let material = finish?.material
      if (useNature) material = natural.apply(geometry)
      else if (!material) {
        material = exterior && !stone && area?.kind !== 'water' ?
          resolveSurfaceAssetMaterial(triple, area?.surfaceAssetRef, view, tracker, mode, area?.textureAssetId, [3, 3], .5,
            painted ? () => finish?.updated?.() : undefined) :
          surfaceMaterial(triple, tracker)
        if (colour) material.color.set(colour)
        material.vertexColors = true
        material.flatShading = part !== 'ground'
        finish = { key: materialKey, areaId: area?.id, material }
        surfaces.set(materialKey, finish)
      }
      if (part === 'ground' && !useNature) tint(geometry, view.floor.elevationMm / 1000)
      const key = JSON.stringify([Math.floor((box.x - x) / 48000), Math.floor((box.y - y) / 48000),
        part, material.id, entityId, tile.castsShadow])
      let region = regions.get(key)
      if (!region) regions.set(key, region = { material, id: entityId, part, natural: !!useNature, shadow: tile.castsShadow, pieces: [] })
      region.pieces.push(geometry)
      if (exterior && edge) {
        const pos = geometry.getAttribute('position')
        const minX = Math.fround(x / 1000), maxX = Math.fround((x + width) / 1000)
        const minZ = Math.fround(y / 1000), maxZ = Math.fround((y + height) / 1000)
        for (let i = 0; i < pos.count; i++) {
          const xM = pos.getX(i), zM = pos.getZ(i)
          if (xM !== minX && xM !== maxX && zM !== minZ && zM !== maxZ) continue
          recordEdge(xM, zM, pos.getY(i))
          // Slopes and turf can share one area. Only the faces that really
          // use a custom finish can extend it beyond this station.
          if (painted && finish) finishes.set(xM + '/' + zM, finish)
        }
      }
    }
    yield
  }
  for (const { material, id, pieces, part, natural, shadow } of regions.values()) {
    const geometry = pieces.length === 1 ? pieces[0] : mergeGeometries(pieces)
    const name = part === 'ground' ? 'terrain-ground' : part === 'excavation' ? 'excavation-shell' :
      part === 'floating-rock' ? 'floating-rock' : part === 'slope' ? 'exposed-rock' : 'patch-base'
    const mesh = addMesh(group, name, tracker.trackGeometry(geometry), material)
    mesh.castShadow = shadow
    if (natural) mesh.userData.naturalSurface = true
    if (id) {
      mesh.userData.terrainId = id
      mesh.userData.pickTarget = { kind: part === 'excavation' ? 'excavation' : 'terrainArea', id }
    }
    yield
  }
  portals?.finish(group, packFor, tracker)
  hangingRoots(view, quality, tracker, group)
  return finishes
}
