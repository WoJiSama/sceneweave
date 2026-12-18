import clipping from 'polygon-clipping'
import * as THREE from 'three'
import { resolveFluidSettings, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { createFluidField, getFluidSurfaceElevationMm, type FluidField } from '@sceneweave/terrain'
import { addMesh, meshGeometry, openRing } from './architecture.js'
import type { PlanRing, ThreeThemePack } from './architecture.js'
import { addFluidBed, addFluidCliffs, fluidHeightSampler, sampleFluidOpening, type FluidGroundGrid } from './fluid-bed.js'
import { FluidMeshCache } from './fluid-mesh-cache.js'
import { addFluidDecorations } from './fluid-decorations.js'
import { createFluidRenderState, fluidPalette, setUpFluidSurface, type FluidDebugView } from './fluid-material.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'

interface FluidRegion { area: TerrainAreaV2; ring: PlanRing }
interface VisibleFluidRegion { area: TerrainAreaV2; polygons: PlanRing[][] }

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
  rawGroundHeight: (x: number, z: number) => number | undefined, cache?: FluidMeshCache,
) {
  const field = regions.length ? createFluidField(view, { bridgeGroundHeightMm: ({ x, y }) => {
    const ground = rawGroundHeight(x / 1000, y / 1000)
    return ground === undefined ? undefined : ground * 1000
  } }) : undefined
  const bodies = field ? fluidRegions(field, regions) : []
  const meshes = cache ?? new FluidMeshCache()
  cache?.begin(view, new Set(bodies.map(({ area }) => area.id)))
  const state = bodies.length ? createFluidRenderState() : undefined
  const surfaces: THREE.Mesh[] = []
  const decorations: THREE.Group[] = []
  const fineDetails: ((fraction: number) => void)[] = []
  const openings: ReturnType<typeof sampleFluidOpening>[] = []
  let hasRefraction = false

  function* mount(parent: THREE.Group, groundHeight: (x: number, z: number) => number, grid?: FluidGroundGrid, shoreHeight = groundHeight) {
    if (!state || !field) return
    const budgetFactor = Math.max(0.09, Math.min(1, 6 / bodies.length))
    for (const { area, polygons } of bodies) {
      const profile = field.profile(area)
      if (!profile) continue
      const group = new THREE.Group()
      group.name = 'recessed-water'
      group.userData.terrainId = profile.area.id
      const { geometry, samples, sampleDecoration, sampleShore, bed, flow: flowCache } = yield* meshes.mesh(profile, polygons, quality, budgetFactor)
      if (!geometry.indices.length) continue
      yield
      const height = fluidHeightSampler(profile, shoreHeight, sampleShore)
      const palette = fluidPalette(profile.settings.liquid, pack)
      const bedY = addFluidBed(group, profile, geometry, samples, height, pack, tracker, bed)
      yield
      addFluidCliffs(group, profile, geometry, height, groundHeight, pack, tracker, grid, shoreHeight)
      if (profile.boundaries.some(boundary => boundary.kind === 'open')) openings.push(sampleFluidOpening(profile, height))
      yield
      const attachment = yield* addFluidDecorations(group, profile, height, groundHeight, pack, quality, budgetFactor, sampleDecoration)
      yield
      if (attachment.group.children.length) decorations.push(attachment.group)
      const positions: number[] = [], uvs: number[] = []
      const colors = new Float32Array(3 * samples.length)
      const control = new Float32Array(4 * samples.length), flow = new Float32Array(4 * samples.length)
      const decorationFlow = attachment.flow(geometry.points, samples, flowCache)
      const tint = new THREE.Color()
      const { liquid, opacity } = profile.settings
      const { x: originX, y: originZ } = profile.boundsMm
      for (let i = 0; i < geometry.points.length; i++) {
        const [x, z] = geometry.points[i]
        const sample = samples[i], depth = Math.max(0, height.level - bedY[i])
        positions.push(x, height.level, z)
        if (profile.hasReliableFlow) uvs.push(sample.alongMm / 1000, sample.acrossMm / 1000)
        else uvs.push(x - originX / 1000, z - originZ / 1000)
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
      const surface = meshGeometry(positions, uvs, geometry.indices, true)
      if (!surface.index!.count) {
        surface.dispose()
        tracker.trackObject(group)
        continue
      }
      surface.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      surface.setAttribute('fluidControl', new THREE.BufferAttribute(control, 4))
      surface.setAttribute('fluidFlow', new THREE.BufferAttribute(flow, 4))
      surface.setAttribute('fluidDecorationFlow', new THREE.Float32BufferAttribute(decorationFlow, 3))
      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff, vertexColors: true, roughness: liquid === 'lava' ? 0.62 : liquid === 'coolant' ? 0.26 : 0.37,
        transparent: liquid !== 'lava', opacity: liquid === 'lava' ? 1 : opacity, depthWrite: liquid === 'lava',
        emissive: liquid === 'lava' ? '#a83111' : 0, emissiveIntensity: liquid === 'lava' ? 0.73 : 0,
      })
      const mesh = addMesh(group, 'water-surface', surface, material) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      mesh.userData.fluidAreaId = profile.area.id
      mesh.castShadow = false
      mesh.renderOrder = 1
      yield
      const refractive = setUpFluidSurface(mesh, profile, palette, quality, tracker, state)
      mesh.userData.refractive = refractive
      if (refractive && attachment.group.children.length) fineDetails.push(attachment.setDetail)
      hasRefraction ||= refractive
      surfaces.push(mesh)
      parent.add(group)
    }
  }
  return {
    lowestBed: bodies.reduce((lowest, { area }) =>
      Math.min(lowest, (getFluidSurfaceElevationMm(view, area) - resolveFluidSettings(area).depthMm) / 1000), Infinity),
    surfaces,
    get hasRefraction() { return hasRefraction },
    mount,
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
    setDetail(fraction: number) {
      for (const setDetail of fineDetails) setDetail(fraction)
    },
    setDecorations(visible: boolean) {
      state?.setDecorations(visible)
      for (const node of decorations) node.visible = visible
    },
  }
}
