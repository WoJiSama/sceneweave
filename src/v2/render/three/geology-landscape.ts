import * as THREE from 'three'
import { createGroundSamplerMm, pointInResolvedMask, resolveFluidSettings, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { geologyForView, naturalNoise, usesNaturalSurfaceColor, type GeologyFacetV2 } from '@sceneweave/terrain'
import { addMesh, meshGeometry } from './architecture.js'
import { mineralTint, type EdgeFinish } from './geology-render.js'
import { registerRockFinish } from './rock-finish.js'
import type { NaturalGround } from './natural-ground.js'
import type { PackResolver } from './pack-context.js'
import type { ResourceTracker } from './resource-tracker.js'
import { gridInterval } from './terrain-grid.js'

type Edges = { north: number[]; east: number[]; south: number[]; west: number[] }
interface Sample { height: number; tint: THREE.Color; drowned: boolean; steep: number; finish?: string }
type EdgePoint = GeologyFacetV2['a']
type Section = { a: EdgePoint; b: EdgePoint; cliff?: string }

// Preserve directed boundaries. In particular a vertical ledge has two
// stations at one XY, while an undercut reverses the direction of travel.
function edgeSections(view: WorldViewV2, geology: ReturnType<typeof geologyForView>) {
  const result: Record<keyof Edges, Section[]> = { north: [], east: [], south: [], west: [] }
  if (!view.escarpments?.length && !view.excavations?.length) return result
  const { x, y, width, height } = view.boundsMm
  const active = new Set<keyof Edges>()
  function segment(side: keyof Edges, a: EdgePoint, b: EdgePoint, f: GeologyFacetV2) {
    const cliff = f.kind === 'rock' && !f.spaceId ? f.cliffId ?? f.entityId : undefined
    if (f.spaceId || f.cliffId || cliff) active.add(side)
    result[side].push({ a, b, cliff })
  }
  function emit(a: EdgePoint, b: EdgePoint, c: EdgePoint, f: GeologyFacetV2) {
    if (a.x === b.x && c.x !== a.x) {
      if (a.x === x) segment('west', a, b, f)
      if (a.x === x + width) segment('east', a, b, f)
    }
    if (a.y === b.y && c.y !== a.y) {
      if (a.y === y) segment('north', a, b, f)
      if (a.y === y + height) segment('south', a, b, f)
    }
  }
  for (const tile of geology.tiles(view.floor.id)) {
    const box = tile.boundsMm
    if (box.x > x && box.y > y && box.x + box.width < x + width && box.y + box.height < y + height) continue
    for (const f of tile.facets) {
      emit(f.a, f.b, f.c, f)
      emit(f.b, f.c, f.a, f)
      emit(f.c, f.a, f.b, f)
    }
  }
  for (const key of Object.keys(result) as (keyof Edges)[]) {
    const hidden = view.audience === 'player' && view.privacyMasks.some(mask =>
      result[key].some(({ a, b }) => pointInResolvedMask(mask, a) || pointInResolvedMask(mask, b)))
    if (hidden || !active.has(key)) result[key] = []
  }
  return result
}
const lastHorizon = new WeakMap<ReturnType<PackResolver>, { signature: string; geometry: WeakRef<THREE.BufferGeometry> }>()
interface HorizonColors { base: Float32Array; weights: Float32Array; tint: THREE.Color; painted: Map<string, number[]> }
const horizonColors = new WeakMap<THREE.BufferGeometry, HorizonColors>()

/** A sky edit does not rebuild the topography. Reblend from the authored
 * edge colours so repeated day/night changes cannot accumulate a tint. */
export function tintLandscape(group: THREE.Group, color: THREE.Color) {
  const layer = group.children.find(child => child.name === 'distant-landscape')
  if (!(layer instanceof THREE.Mesh)) return
  const state = horizonColors.get(layer.geometry)
  if (!state || state.tint.equals(color)) return
  const { base, weights } = state
  const attribute = layer.geometry.getAttribute('color')
  for (let i = 0; i < weights.length; i++) {
    const t = weights[i], j = i * 3
    attribute.setXYZ(i, Math.min(1, base[j] + color.r * t), Math.min(1, base[j + 1] + color.g * t),
      Math.min(1, base[j + 2] + color.b * t))
  }
  state.tint.copy(color)
  attribute.needsUpdate = true
}

/** Extend each genuine edge separately. The four corner aprons share their
 * boundary vertices with both strips. No theme, sea-level or opposing edge
 * is allowed to change the actual height at the edge. */
export function* mountLandscape(group: THREE.Group, view: WorldViewV2, edges: Edges, tracker: ResourceTracker,
  packFor: PackResolver, natural: NaturalGround | undefined,
  swatch: (area?: TerrainAreaV2, finish?: THREE.MeshStandardMaterial) => THREE.Color, rock: THREE.Color,
  finishes?: Map<string, EdgeFinish>) {
  const options = view.environment.landscape
  if (!options || options.baseFloorId !== view.floor.id || view.floor.terrainDomain === 'patches' || view.floor.terrainDomain === 'none') return
  const { x, y, width, height } = view.boundsMm
  const minX = x / 1000, maxX = (x + width) / 1000, minZ = y / 1000, maxZ = (y + height) / 1000
  const { clamp, smoothstep, lerp } = THREE.MathUtils
  const extent = (options.extentMm ?? 650000) / 1000
  const decay = (options.reliefDecayMm ?? 180000) / 1000
  const relief = options.reliefStrength ?? 1, horizon = options.horizon ?? 'auto'
  const seed = options.seed ?? 491
  const sea = view.environment.globalWaterLevelMm
  const { areaAt } = createGroundSamplerMm(view)
  const geology = geologyForView(view)
  const pack = packFor()
  const horizonTint = new THREE.Color(view.environment.sky?.horizonMist?.color ??
    pack.getAtmosphere(view.environment.timeOfDay, view.environment.weather).lighting.fogColor)
  const colours = new Map<string | undefined, THREE.Color>()
  const sources = new Map<string, { finish: EdgeFinish; area?: TerrainAreaV2 }>()
  const sections = edgeSections(view, geology)
  for (const [id, finish] of finishes ?? []) if (id.startsWith('cliff/')) sources.set(finish.key, { finish })
  const samples = new Map<string, Sample>()
  const nearest = (xM: number, zM: number) => {
    const q = { x: clamp(xM * 1000, x, x + width), y: clamp(zM * 1000, y, y + height) }
    const key = q.x + '/' + q.y
    const cached = samples.get(key)
    if (cached) return cached
    const hidden = view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, q))
    const area = hidden ? undefined : areaAt(q)
    const source = area?.kind === 'ground' && (area.textureAssetId || area.surfaceAssetRef)
      ? finishes?.get(Math.fround(q.x / 1000) + '/' + Math.fround(q.y / 1000)) : undefined
    const finish = source && source.areaId === area?.id ? source.key : undefined
    if (source && finish && area) sources.set(finish, { finish: source, area })
    const h = hidden ? view.floor.elevationMm : geology.groundAt(view.floor.id, q) ?? view.floor.elevationMm
    let tint = colours.get(area?.id)
    if (!tint) {
      tint = swatch(area?.kind === 'water' ? { ...area, material: resolveFluidSettings(area).bedMaterial } : area)
      colours.set(area?.id, tint)
    }
    if (!hidden && !finish && natural && (!area || (!area.surfaceAssetRef && !area.textureAssetId && usesNaturalSurfaceColor(area)))) {
      tint = new THREE.Color(natural.field.sample(Math.round(q.x), Math.round(q.y)).color)
    }
    let steep = 0
    if (!hidden) {
      const up = geology.terrainSurfaceAt(view.floor.id, q)?.normal.z ?? 1
      steep = 1 - smoothstep(up, .42, .76)
      if (steep && (!area || (!area.textureAssetId && !area.surfaceAssetRef && usesNaturalSurfaceColor(area)))) {
        tint = tint.clone().lerp(rock, steep)
      }
    }
    const result = { height: h / 1000, tint, drowned: h < (sea ?? view.floor.elevationMm) &&
      (sea !== undefined || horizon === 'ocean'), steep, finish }
    samples.set(key, result)
    return result
  }

  // Sample actual edge stations once. Between consecutive stations the
  // terrain mesh is linear, so smoothing a far ridge needs no new queries.
  function profile(edge: number[], min: number, max: number, at: (value: number) => Sample) {
    const axis = [...new Set([min, ...edge.slice(1, -1).map(v => clamp(v, min, max)), max])].sort((a, b) => a - b)
    const heights = axis.map(v => at(v).height)
    function sample(value: number) {
      const t = clamp(value, min, max), i = gridInterval(axis, t)
      return lerp(heights[i], heights[i + 1], (t - axis[i]) / (axis[i + 1] - axis[i]))
    }
    return { axis, sample }
  }
  const north = profile(edges.north, minX, maxX, t => nearest(t, minZ))
  const south = profile(edges.south, minX, maxX, t => nearest(t, maxZ))
  const west = profile(edges.west, minZ, maxZ, t => nearest(minX, t))
  const east = profile(edges.east, minZ, maxZ, t => nearest(maxX, t))
  const signature = JSON.stringify([view.sourceId, view.audience, options, sea, sections, [...sources.keys()],
    [...samples].map(([station, { height, tint, steep, finish }]) => [station, height, tint.r, tint.g, tint.b, steep, finish])])
  function mount(geometry: THREE.BufferGeometry, base: Float32Array, weights: Float32Array, painted: Map<string, number[]>) {
    lastHorizon.set(pack, { signature, geometry: new WeakRef(geometry) })
    const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({ roughness: .96, vertexColors: true }))
    const landscape = addMesh(group, 'distant-landscape', tracker.trackGeometry(geometry), material)
    landscape.castShadow = false
    landscape.receiveShadow = false
    landscape.userData.reflectionExclude = true
    landscape.userData.hideInStaticExport = true
    landscape.userData.rockSurface = true
    landscape.userData.rockRepeat = [1, 1]
    registerRockFinish({ material, repeat: [1, 1] }, { paint: 'landscape' })
    landscape.raycast = () => {}
    const tint = new THREE.Color(-1, -1, -1)
    horizonColors.set(geometry, { base, weights, tint, painted })
    tintLandscape(group, horizonTint)
    // A cached mesh carries station indices and lighting weights only. Read
    // the current view's material again, including after asynchronous decode.
    for (const [key, entries] of painted) {
      const { finish, area } = sources.get(key)!
      const update = () => {
        if (tracker.isDisposed()) return
        const value = swatch(area, finish.material)
        const attribute = geometry.getAttribute('color')
        for (let k = 0; k < entries.length; k += 2) {
          const i = entries[k], j = i * 3, scale = entries[k + 1], haze = weights[i]
          base[j] = value.r * scale
          base[j + 1] = value.g * scale
          base[j + 2] = value.b * scale
          attribute.setXYZ(i, Math.min(1, base[j] + tint.r * haze), Math.min(1, base[j + 1] + tint.g * haze),
            Math.min(1, base[j + 2] + tint.b * haze))
        }
        attribute.needsUpdate = true
      }
      finish.updated = update
      update()
    }
  }
  const last = lastHorizon.get(pack)
  const previous = last?.signature === signature ? last.geometry.deref() : undefined
  const state = previous && horizonColors.get(previous)
  if (previous && state) return mount(previous.clone(), state.painted.size ? state.base.slice() : state.base, state.weights, state.painted)
  yield
  const positions: number[] = [], indices: number[] = [], uv: number[] = [], colors: number[] = []
  const weights: number[] = []
  const painted = new Map<string, number[]>()
  const vertices = new Map<string, number>()
  const tint = new THREE.Color()
  function vertex(xM: number, zM: number, station?: EdgePoint, cliff?: string) {
    // Both side strips and the corner grid must reference the same point,
    // including underwater borders where the apron gradually deepens.
    if (station && (station.x === x || station.x === x + width) && (station.y === y || station.y === y + height)
      && Math.abs(station.elevationMm - nearest(xM, zM).height * 1000) < 1e-5) station = undefined
    const key = xM + '/' + zM + (station ? '/' + station.elevationMm + '/' + (cliff ?? '') : '')
    const existing = vertices.get(key)
    if (existing !== undefined) return existing
    const px = clamp(xM, minX, maxX), pz = clamp(zM, minZ, maxZ)
    const d = Math.hypot(xM - px, zM - pz)
    let edge = nearest(px, pz)
    if (station) {
      edge = { ...edge, height: station.elevationMm / 1000 }
      if (cliff) {
        edge.steep = 1
        edge.tint = rock
        edge.finish = finishes?.get('cliff/' + cliff)?.key
      }
    }
    const far = smoothstep(d, 32, Math.max(33, decay))
    const shoulder = smoothstep(d, 1.8, 32)
    const long = naturalNoise(xM / 55, zM / 55, seed)
    const short = naturalNoise(xM / 15, zM / 15, seed + 1)
    const ridge = (long * .79 + short * .21)
    // Reduce small horizontal details only. Broad plateaux preserve their
    // local datum as they recede instead of converging on world elevation 0.
    const spread = station ? 0 : Math.min(Math.min(width, height) * .00018, Math.max(0, d - 32) * .11)
    const alongX = pz === minZ || pz === maxZ
    let h = edge.height
    if (spread && px > minX && px < maxX && alongX) {
      const { sample } = pz === minZ ? north : south
      h = lerp(h, (sample(px - spread) + sample(px + spread)) / 2, .65 * far)
    } else if (spread && pz > minZ && pz < maxZ && !alongX) {
      const { sample } = px === minX ? west : east
      h = lerp(h, (sample(pz - spread) + sample(pz + spread)) / 2, .65 * far)
    }
    // Bend the strip along the local normal. At a fixed distance every
    // station receives the same shift except for a bounded corner taper,
    // so even a vertical fault keeps the original order of its samples.
    const along = alongX ? px : pz, lo = alongX ? minX : minZ, hi = alongX ? maxX : maxZ
    const across = (alongX ? pz : px) / 9
    const shift = Math.min(1, relief) * smoothstep(d, 1.8, 12) * (1 - far * .5)
      * (.74 * naturalNoise(d / 21, across, seed + 4) + .26 * naturalNoise(d / 7, across, seed + 8) - .5)
      * Math.min(29, Math.min(along - lo, hi - along) * 1.38)
    if (alongX) xM += shift
    else zM += shift
    const scale = horizon === 'mountains' ? 57 : horizon === 'meadow' ? 2.8 : 24
    const spur = naturalNoise(xM / 6 + edge.height / 16, zM / 7 - edge.height / 13, seed + 3)
    const rockAmount = smoothstep(d, 1.8, 10) * edge.steep
    const roll = relief * (.8 * shoulder * (short - .38) + far * scale * ridge * ridge +
      (station ? 0 : rockAmount * (3.7 * (spur - .45) + 5.4 * (short - .38))))
    if (station) {
      // Translate the entire stack together. Per-face perturbation here
      // would tear the lip away from the plateau or invert narrow intervals.
      const water = (sea ?? view.floor.elevationMm) / 1000
      h += sea === undefined ? roll : Math.max(0, roll) * smoothstep(h, water, water + 3)
    } else if (edge.drowned) {
      const basin = (sea ?? view.floor.elevationMm) / 1000 - 5
      h = lerp(edge.height, Math.min(h, basin) - Math.max(0, roll), far)
    } else h += roll
    const haze = smoothstep(d, 32, extent) * .88
    weights.push(haze)
    const gain = (1 + (.26 * short - .11) * shoulder + rockAmount * .37 * (spur - .5)) * (1 - haze)
    tint.copy(edge.tint).multiplyScalar(gain)
    if (edge.steep && !edge.finish) {
      const [r, g, b] = mineralTint(xM, h, zM)
      // At d=0 use precisely the edge's mineral palette. Fade in only
      // the extra variation belonging to the distant relief.
      const shade = 1 + (.31 * spur - .155) * rockAmount
      tint.r *= lerp(1, r * shade, edge.steep)
      tint.g *= lerp(1, g * shade, edge.steep)
      tint.b *= lerp(1, b * shade, edge.steep)
    }
    const index = positions.length / 3
    if (edge.finish) {
      let row = painted.get(edge.finish)
      if (!row) painted.set(edge.finish, row = [])
      row.push(index, gain)
    }
    positions.push(xM, h, zM)
    uv.push(xM, zM)
    colors.push(tint.r, tint.g, tint.b)
    vertices.set(key, index)
    return index
  }
  function strip(xs: number[], zs: number[]) {
    let previous: number[] = []
    for (const z of zs) {
      const row = xs.map(x => vertex(x, z))
      if (previous.length) for (let i = 1; i < row.length; i++) {
        indices.push(previous[i - 1], row[i - 1], row[i], previous[i - 1], row[i], previous[i])
      }
      previous = row
    }
  }
  const reach = [0, 1, 2.5, 5, 9, 15, 19, 23, 32, 46, 64, 88, 120, 150, 180, 228, 296, 382, 490, 610, 760, 950, 1200, 1500, 1800]
    .filter(value => value < extent)
  reach.push(extent)
  const left = reach.map(d => minX - d).reverse(), right = reach.map(d => maxX + d)
  const back = reach.map(d => minZ - d).reverse(), front = reach.map(d => maxZ + d)
  function extend(section: Section[], dx: number, dz: number, xs: number[], zs: number[]) {
    if (!section.length) return strip(xs, zs)
    for (const { a, b, cliff } of section) {
      let u = -1, v = -1
      for (const d of reach) {
        const i = vertex(a.x / 1000 + dx * d, a.y / 1000 + dz * d, a, cliff)
        const j = vertex(b.x / 1000 + dx * d, b.y / 1000 + dz * d, b, cliff)
        if (u >= 0) indices.push(u, v, j, u, j, i)
        u = i
        v = j
      }
    }
  }
  extend(sections.north, 0, -1, north.axis, back)
  yield
  extend(sections.south, 0, 1, south.axis, front)
  yield
  extend(sections.west, -1, 0, left, west.axis)
  yield
  extend(sections.east, 1, 0, right, east.axis)
  yield
  for (const xs of [left, right]) for (const zs of [back, front]) strip(xs, zs)
  const geometry = meshGeometry(positions, uv, indices)
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  mount(geometry, new Float32Array(colors), new Float32Array(weights), painted)
}
