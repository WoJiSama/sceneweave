import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { resolveFluidSettings, type EnclosureV2, type PathV2, type RenderFeatures, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { createFluidField, fluidHeightSampler, geologyForView, getFluidSurfaceElevationMm, hasSpatialGround,
  type FluidField, type FluidHeightSampler, type FluidProfile, type FluidSample } from '@sceneweave/terrain'
import { addMesh, footprintRing, meshGeometry, openRing } from './architecture.js'
import type { PlanRing, ThreeThemePack } from './architecture.js'
import { addFluidBed, addFluidCliffs, captureFluidGeometry, restoreFluidGeometry, sampleFluidOpening, shoreInputs, type FluidGroundGrid } from './fluid-bed.js'
import { hullSection, makeHull } from './enclosure-geometry.js'
import { FluidMeshCache, type FluidSurfaceCache } from './fluid-mesh-cache.js'
import { setGeometryBounds } from './geometry-bounds.js'
import { prepareBuild } from './build-steps.js'
import { addFluidDecorations } from './fluid-decorations.js'
import { createFluidRenderState, fluidPalette, setUpFluidSurface, type FluidDebugView } from './fluid-material.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { PackResolver } from './pack-context.js'

interface FluidRegion { area: TerrainAreaV2; ring: PlanRing }
interface VisibleFluidRegion { area: TerrainAreaV2; polygons: PlanRing[][] }

function* surfaceMesh(
  geometry: { points: PlanRing; indices: number[] }, samples: readonly FluidSample[], profile: FluidProfile, level: number,
  bedY: ArrayLike<number>, palette: ReturnType<typeof fluidPalette>, origin: { x: number; y: number }, cache?: FluidSurfaceCache,
) {
  const { liquid } = profile.settings
  const { x: originX, y: originZ } = origin
  const key = cache && JSON.stringify([level, liquid, originX, originZ, profile.hasReliableFlow,
    palette.shallow.toArray(), palette.deep.toArray()])
  const previous = cache?.previous
  if (previous && previous.key === key && previous.heights.every((h, i) => Object.is(h, bedY[i]))) {
    return restoreFluidGeometry(previous.geometry, true)
  }

  const positions = new Float32Array(3 * samples.length), uvs = new Float32Array(2 * samples.length)
  const colors = new Float32Array(3 * samples.length)
  const control = new Float32Array(4 * samples.length), flow = new Float32Array(4 * samples.length)
  const tint = new THREE.Color()
  for (let i = 0; i < geometry.points.length; i++) {
    if (i && i % 1024 === 0) yield
    const [x, z] = geometry.points[i]
    const sample = samples[i], depth = Math.max(0, level - bedY[i])
    positions[i * 3] = x
    positions[i * 3 + 1] = level
    positions[i * 3 + 2] = z
    uvs[i * 2] = profile.hasReliableFlow ? sample.alongMm / 1000 : x - originX / 1000
    uvs[i * 2 + 1] = profile.hasReliableFlow ? sample.acrossMm / 1000 : z - originZ / 1000
    const distance = Math.min(100, sample.distanceToBankMm / 1000)
    const shoreFoam = sample.bank === 'open' ? 0 : sample.bank === 'sand' ? 0.23 : sample.bank === 'soil' ? 0.58 : 0.92
    const slot = i * 4
    control[slot] = depth
    control[slot + 1] = sample.speedMmPerSec / 1000
    control[slot + 2] = distance
    control[slot + 3] = shoreFoam
    flow[slot] = sample.flow.x
    flow[slot + 1] = sample.flow.y
    flow[slot + 2] = sample.obstacle01
    flow[slot + 3] = sample.wake01
    const colorDepth = THREE.MathUtils.smoothstep(depth, 0.02, liquid === 'lava' ? 0.22 : 0.47)
    tint.copy(palette.shallow).lerp(palette.deep, colorDepth)
    tint.toArray(colors, i * 3)
  }
  yield
  const surface = meshGeometry(positions, uvs, geometry.indices, true)
  if (!surface.index!.count) return surface
  surface.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  setGeometryBounds(surface, positions)
  surface.setAttribute('fluidControl', new THREE.BufferAttribute(control, 4))
  surface.setAttribute('fluidFlow', new THREE.BufferAttribute(flow, 4))
  if (cache && key) {
    const geometry = captureFluidGeometry(surface)
    if (geometry) cache.previous = { key, heights: new Float64Array(bedY), geometry }
  }
  return surface
}

function* sampleBed(points: PlanRing, height: (x: number, z: number) => number) {
  const bed = new Float64Array(points.length)
  for (let i = 0; i < points.length; i++) {
    if (i && i % 128 === 0) yield
    bed[i] = height(points[i][0], points[i][1])
  }
  return bed
}

/** Static geometry has no optical shader. Keep submerged authored ponds
 * inside the union of sealed hulls, even when their centre is outside.
 * Only the duplicate surface is removed. Beds must remain underwater. */
function shelteredWater(view: WorldViewV2) {
  const hulls = view.enclosures?.filter(item => item.sealMedium).map(item => makeHull(item, true)) ?? []
  const byLevel = new Map<number, PlanRing[][]>()
  return (level: number, polygons: PlanRing[][]): PlanRing[][] => {
    if (!hulls.length) return []
    let union = byLevel.get(level)
    if (!union) {
      const sections: PlanRing[][] = []
      for (const hull of hulls) {
        const outline = hullSection(hull, level)
        if (outline) sections.push([outline.map(([x, y]) => [x / 1000, y / 1000])])
      }
      union = sections.length ? clipping.union(sections[0], ...sections.slice(1)) : []
      byLevel.set(level, union)
    }
    return union.length ? clipping.intersection(polygons, union).map(piece => piece.map(openRing)) : []
  }
}

function fluidRegions(field: FluidField, regions: FluidRegion[]): VisibleFluidRegion[] {
  const rings = new Map(regions.map(region => [region.area, region.ring]))
  const visited: { bounds: number[]; ring: PlanRing }[] = []
  const byArea = new Map<TerrainAreaV2, VisibleFluidRegion>()
  for (const area of field.areas) {
    const ring = rings.get(area)
    if (!ring) continue
    const bounds = [Infinity, Infinity, -Infinity, -Infinity]
    for (const [x, z] of ring) {
      bounds[0] = Math.min(bounds[0], x)
      bounds[1] = Math.min(bounds[1], z)
      bounds[2] = Math.max(bounds[2], x)
      bounds[3] = Math.max(bounds[3], z)
    }
    const [x, z, maxX, maxZ] = bounds
    const higher = visited.filter(({ bounds: [a, b, right, top] }) =>
      x < right && a < maxX && z < top && b < maxZ).map(({ ring }) => [ring])
    const polygons = higher.length ? clipping.difference([ring], ...higher).map(polygon => polygon.map(openRing)) : [[ring]]
    if (polygons.length) byArea.set(area, { area, polygons })
    visited.push({ bounds, ring })
  }
  return regions.flatMap(({ area }) => {
    const region = byArea.get(area)
    return region ? [region] : []
  })
}

export function createFluidRendering(
  view: WorldViewV2, regions: FluidRegion[], pack: ThreeThemePack, tracker: ResourceTracker, quality: ThreeQuality,
  rawGroundHeight: (x: number, z: number, path: PathV2) => number | undefined, cache?: FluidMeshCache, resolvePack?: PackResolver,
  staticExport = false, features?: RenderFeatures,
) {
  const field = regions.length ? createFluidField(view, { bridgeGroundHeightMm: ({ x, y }, path) => {
    const ground = rawGroundHeight(x / 1000, y / 1000, path)
    return ground === undefined ? undefined : ground * 1000
  } }) : undefined
  const effective = view.derivedRelations?.waterRegions
  const fragments = new Map<string, PlanRing[][]>()
  for (const region of effective ?? []) for (const fragment of region.fragments) {
    const polygons = fragment.polygons.map(polygon => [footprintRing(polygon.outerMm), ...polygon.holesMm.map(footprintRing)])
    const existing = fragments.get(fragment.sourceId)
    if (existing) existing.push(...polygons)
    else fragments.set(fragment.sourceId, polygons)
  }
  let bodies = field ? effective === undefined ? fluidRegions(field, regions) : field.areas.flatMap(area => {
    const polygons = fragments.get(area.id)
    return polygons ? [{ area, polygons }] : []
  }) : []
  const geologicalBed = hasSpatialGround(view) && view.floor.terrainDomain !== 'none'
  if (bodies.length && view.floor.terrainDomain === 'patches') {
    const supports = geologyForView(view).patchOutlines(view.floor.id)
      .map(rings => rings.map(ring => footprintRing(ring)))
    bodies = supports.length ? bodies.flatMap(({ area, polygons }) => {
      const visible = clipping.intersection(polygons, supports).map(piece => piece.map(openRing))
      return visible.length ? [{ area, polygons: visible }] : []
    }) : []
  }
  const meshes = cache ?? new FluidMeshCache()
  const generation = cache?.begin(view, new Set(bodies.map(({ area }) => area.id)))
  const state = bodies.length ? createFluidRenderState() : undefined
  const surfaces: THREE.Mesh[] = []
  type DecorationMode = RenderFeatures['detail']['waterDecorations']
  type Decoration = ReturnType<typeof addFluidDecorations> extends Generator<void, infer Result> ? Result : never
  type SurfaceOptics = ReturnType<typeof setUpFluidSurface>
  const optics: SurfaceOptics[] = []
  const decorations: {
    build: (mode: Exclude<DecorationMode, 'off'>) => ReturnType<typeof addFluidDecorations>
    buildMode?: DecorationMode
    current?: Decoration
    attach: (decoration: Decoration) => void
    parent: THREE.Group
  }[] = []
  let decorationMode: DecorationMode = staticExport ? 'full' : features?.detail.waterDecorations ?? (quality === 'high' ? 'full' : 'reduced')
  let decorationJob: AbortController | undefined
  let showDecorations = true
  let fraction = 1
  let samplingAllowed = !view.privacyMasks.length && !view.privacyVolumes?.length
  let waterOptics = features?.waterOptics ?? (quality === 'high' ? 'full' : 'flat')
  tracker.onDispose(() => {
    decorationJob?.abort()
    decorationJob = undefined
  })
  if (features?.worldMedium === 'simple') state?.setOcean(view.enclosures, view.environment.globalWaterLevelMm)

  function applyDecorationVisibility() {
    const visible = decorationMode !== 'off' && showDecorations
    state?.setDecorations(visible)
    for (const { current } of decorations) if (current) current.group.visible = visible
  }

  function refreshDecorations() {
    decorationJob?.abort()
    decorationJob = undefined
    applyDecorationVisibility()
    if (decorationMode === 'off') {
      for (const entry of decorations) {
        const current = entry.current?.group
        if (!current) continue
        current.removeFromParent()
        tracker.disposeDetached([current], entry.parent)
        entry.current = undefined
        entry.buildMode = undefined
      }
      return
    }
    if (!decorations.length || tracker.isDisposed()) return
    const controller = new AbortController()
    decorationJob = controller
    const mode = decorationMode
    function* work() {
      for (const entry of decorations) {
        if (controller.signal.aborted) return
        if (entry.buildMode === mode) continue
        const next = yield* entry.build(mode)
        if (controller.signal.aborted) return
        const old = entry.current?.group
        entry.attach(next)
        entry.buildMode = mode
        if (old) {
          old.removeFromParent()
          tracker.disposeDetached([old], entry.parent)
        }
        yield
      }
    }
    const task = prepareBuild(work(), controller.signal).catch(error => {
      if (!controller.signal.aborted) console.error(error)
    }).finally(() => {
      if (decorationJob === controller) decorationJob = undefined
    })
    tracker.trackModel(task)
  }
  const openings: ReturnType<typeof sampleFluidOpening>[] = []
  const bedHeights = new Map<string, FluidHeightSampler>()
  const supportedSources = new Set(view.derivedRelations?.waterfronts?.flatMap(pier => pier.supports.map(part => part.waterSourceId)))
  let shelter: ReturnType<typeof shelteredWater> | undefined

  function* mount(parent: THREE.Group, groundHeight: (x: number, z: number) => number, grid?: FluidGroundGrid, shoreHeight = groundHeight,
    sampledLand?: TerrainAreaV2[]) {
    if (!state || !field) return
    const budgetFactor = Math.max(0.09, Math.min(1, 6 / bodies.length))
    for (const { area, polygons } of bodies) {
      const profile = field.profile(area)
      if (!profile) continue
      const group = new THREE.Group()
      group.name = 'recessed-water'
      group.userData.terrainId = profile.area.id
      const ocean = view.environment.globalWaterLevelMm
      const submerged = profile.settings.liquid === 'water' && ocean !== undefined && profile.surfaceElevationMm <= ocean
      let { geometry, samples, sampleDecoration, sampleShore, bed, decorations: decorationCache, surface: surfaceCache } =
        yield* meshes.mesh(profile, polygons, quality, budgetFactor, generation)
      if (!geometry.indices.length) continue
      yield
      const height = fluidHeightSampler(profile, shoreHeight, sampleShore)
      if (supportedSources.has(area.id)) bedHeights.set(area.id, height)
      const sourcePack = resolvePack?.(area.packId) ?? pack
      const palette = fluidPalette(profile.settings.liquid, sourcePack)
      // Carved and suspended land already contains a solid bed, including
      // its cut openings. A second bed could protrude into a tunnel or sky.
      const integral = geologicalBed && !view.excavations?.some(cut => cut.id === area.spaceId)
      const shore = sampledLand && !geologicalBed && bed && bodies.length <= 6 ? shoreInputs(view, sampledLand, profile) : undefined
      let bedY = integral ? yield* sampleBed(geometry.points, groundHeight)
        : addFluidBed(group, profile, geometry, samples, height, sourcePack, tracker, bed, shore)
      yield
      if (!integral) addFluidCliffs(group, profile, geometry, height, groundHeight, sourcePack, tracker, grid, shoreHeight,
        field.areas.length === 1 ? bed : undefined, shore)
      if (profile.boundaries.some(boundary => boundary.kind === 'open')) openings.push(sampleFluidOpening(profile, height))
      yield
      if (staticExport && submerged) {
        const visible = (shelter ??= shelteredWater(view))(profile.surfaceElevationMm, polygons)
        if (visible.length) {
          const clipped = yield* meshes.mesh(profile, visible, quality, budgetFactor, generation)
          geometry = clipped.geometry
          samples = clipped.samples
          bedY = yield* sampleBed(geometry.points, integral ? groundHeight : (x, z) => height.heightAt(x, z))
        }
        if (!visible.length || !geometry.indices.length) {
          if (group.children.length) parent.add(group)
          continue
        }
      }
      const { liquid, opacity } = profile.settings
      // A still surface uses one phase origin across every visible source in the view.
      const surface = yield* surfaceMesh(geometry, samples, profile, height.level, bedY, palette,
        effective ? view.boundsMm : profile.boundsMm, staticExport ? undefined : surfaceCache)
      if (!surface.index!.count) {
        surface.dispose()
        tracker.trackObject(group)
        continue
      }
      // Exposed stones can change with dry contacts alone, independently of the water field.
      surface.setAttribute('fluidDecorationFlow', new THREE.Float32BufferAttribute(new Float32Array(3 * samples.length), 3))
      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff, vertexColors: true, roughness: liquid === 'lava' ? 0.62 : liquid === 'coolant' ? 0.26 : 0.37,
        transparent: liquid !== 'lava', opacity: liquid === 'lava' ? 1 : opacity, depthWrite: liquid === 'lava',
        emissive: liquid === 'lava' ? '#a83111' : 0, emissiveIntensity: liquid === 'lava' ? 0.73 : 0,
      })
      const mesh = addMesh(group, 'water-surface', surface, material) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      mesh.userData.fluidAreaId = profile.area.id
      // Reuse the resolved shoreline, including islands and higher-priority
      // cuts. A winding river's bounding rectangle is mostly dry land.
      if (!staticExport) mesh.userData.fluidOutline = polygons
      if (liquid === 'water' && !staticExport) material.userData.globalWaterClip = true
      mesh.castShadow = false
      mesh.renderOrder = 1
      yield
      const setup = setUpFluidSurface(mesh, profile, palette, quality, tracker, state)
      setup.setOptics(samplingAllowed ? waterOptics : 'flat')
      optics.push(setup)
      if (view.floor.terrainDomain !== 'patches' && !(staticExport && submerged)) {
        const entry: (typeof decorations)[number] = {
          parent: group,
          build: mode => addFluidDecorations(group, profile, height, groundHeight, sourcePack,
            mode === 'full' ? 'high' : 'balanced', budgetFactor, sampleDecoration, decorationCache, shore),
          attach: decoration => {
            entry.current = decoration
            tracker.trackObject(decoration.group)
            decoration.setDetail(fraction)
            decoration.group.visible = showDecorations && decorationMode !== 'off'
            const flow = surface.getAttribute('fluidDecorationFlow') as THREE.BufferAttribute
            flow.copyArray(decoration.flow(geometry.points, samples))
            flow.needsUpdate = true
          },
        }
        if (decorationMode !== 'off') {
          const mode = decorationMode
          entry.attach(yield* entry.build(mode))
          entry.buildMode = mode
        }
        decorations.push(entry)
      }
      surfaces.push(mesh)
      parent.add(group)
    }
  }
  return {
    lowestBed: bodies.reduce((lowest, { area }) =>
      Math.min(lowest, (getFluidSurfaceElevationMm(view, area) - resolveFluidSettings(area).depthMm) / 1000), Infinity),
    surfaces,
    get hasRefraction() { return optics.some(surface => surface.refractive) },
    get hasReflection() { return optics.some(surface => surface.reflect) },
    get allowReflection() { return samplingAllowed && waterOptics === 'full' },
    get pendingDetails() { return decorationJob !== undefined },
    setFeatures(next: RenderFeatures, allowSampling = true, globalWaterLevelMm = view.environment.globalWaterLevelMm,
      enclosures: readonly EnclosureV2[] = view.enclosures ?? []) {
      if (staticExport) return
      samplingAllowed = allowSampling && !view.privacyMasks.length && !view.privacyVolumes?.length
      waterOptics = next.waterOptics
      for (const surface of optics) surface.setOptics(samplingAllowed ? waterOptics : 'flat')
      if (!samplingAllowed || waterOptics === 'flat') state?.setRefraction()
      if (next.worldMedium === 'simple') state?.setOcean(enclosures, globalWaterLevelMm)
      else state?.setOcean()
      if (decorationMode !== next.detail.waterDecorations) {
        decorationMode = next.detail.waterDecorations
        refreshDecorations()
      }
    },
    mount,
    bedHeightAt(sourceId: string, x: number, z: number) {
      return bedHeights.get(sourceId)?.heightAt(x, z)
    },
    elevationAtOpening(x: number, z: number) {
      for (const opening of openings) {
        const bed = opening(x, z)
        if (bed !== undefined) return bed
      }
      return undefined
    },
    animate(seconds: number, rain?: boolean) { state?.animate(seconds, rain) },
    setRefraction(target?: THREE.WebGLRenderTarget, weight?: number) { state?.setRefraction(target, weight) },
    setSky(top: THREE.Color, horizon: THREE.Color, wind?: THREE.Vector2, atlas?: import('./environment-atlas.js').EnvironmentAtlas) {
      state?.setSky(top, horizon, wind, atlas)
    },
    setDebug(debug: FluidDebugView) { state?.setDebug(debug) },
    setDetail(value: number) {
      fraction = value
      for (const { current } of decorations) current?.setDetail(fraction)
    },
    setDecorations(visible: boolean) {
      showDecorations = visible
      applyDecorationVisibility()
    },
  }
}
