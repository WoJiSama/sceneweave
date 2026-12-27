import * as THREE from 'three'
import { assembleArchitecture, boxShape, type ArchitecturalPart } from './architectural-parts.js'
import type { BuildingV2, FacadeStyle3D, ThemePack3D, WallStyleKind, WallV2 } from '@sceneweave/core'
import { terrainRandom } from './natural-samples.js'
import type { ResourceTracker } from './resource-tracker.js'

type CornerFinish = NonNullable<FacadeStyle3D['corner']> & { material: THREE.MeshStandardMaterial }
type WeatheringFinish = { patchesPerMeter: number; stain: THREE.MeshStandardMaterial; moss: THREE.MeshStandardMaterial }
type FacadeFinishes = { corner?: CornerFinish; baseWeathering?: WeatheringFinish }
export type WallFacade = NonNullable<BuildingV2['facade']> & FacadeFinishes
export type WallEnd = 'start' | 'end'
export type FacadeCorner = { end: WallEnd; along: number; alternate: boolean }
type OpeningSpan = { left: number; right: number; sill?: number; head?: number }
type FacadeWall = {
  wall: WallV2
  length: number
  height: number
  thickness: number
  outward: number
  openings: readonly OpeningSpan[]
  corners: readonly FacadeCorner[]
  plinth?: { height: number; protrusion: number }
  seed?: number
  weatheringMultiplier?: number
}

const openingGap = 0.075
const minimumCornerWidth = 0.065
export const facadeCornerClearance = openingGap + minimumCornerWidth

export function prepareWallFacades(
  buildings: readonly BuildingV2[], pack: Pick<ThemePack3D, 'getFacadeStyle'>, tracker: ResourceTracker,
  walls: readonly WallV2[] = [],
): Map<string, WallFacade> {
  const finishes = new Map<WallStyleKind, FacadeFinishes | undefined>()
  const facades = new Map<string, WallFacade>()
  if (!pack.getFacadeStyle) return facades
  const material = (color: string, roughness: number) => tracker.trackMaterial(new THREE.MeshStandardMaterial({ color, roughness }))
  const finishFor = (wallStyle: WallStyleKind) => {
    if (!finishes.has(wallStyle)) {
      const style = pack.getFacadeStyle?.(wallStyle)
      finishes.set(wallStyle, style && {
        corner: style.corner && { ...style.corner, material: material(style.corner.color, 0.88) },
        baseWeathering: style.baseWeathering && {
          patchesPerMeter: style.baseWeathering.patchesPerMeter,
          stain: material(style.baseWeathering.stainColor, 0.95),
          moss: material(style.baseWeathering.mossColor, 0.98),
        },
      })
    }
    return finishes.get(wallStyle)
  }
  const buildingsById = new Map(buildings.map(building => [building.id, building]))
  for (const { id, facade, wallStyle } of buildings) {
    if (!facade) continue
    const finish = finishFor(wallStyle)
    if (finish) facades.set(id, { ...facade, ...finish })
  }
  for (const wall of walls) {
    const facade = wall.buildingId && buildingsById.get(wall.buildingId)?.facade
    if (!facade) continue
    const finish = finishFor(wall.style)
    if (finish) facades.set(wall.id, { ...facade, ...finish })
  }
  return facades
}

function addFacadeMesh(group: THREE.Group, name: string, geometry: THREE.BufferGeometry, material: THREE.Material, shadow: boolean): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.castShadow = shadow
  mesh.receiveShadow = true
  mesh.userData.ignorePlacement = true
  group.add(mesh)
  return mesh
}

function cornerGeometry(
  { thickness, outward, length }: FacadeWall, { end, along }: FacadeCorner,
  width: number, bottom: number, height: number, relief: number,
): ArchitecturalPart {
  const inset = Math.min(0.008, thickness / 4)
  const shape = boxShape([width, height, inset + relief])
  const direction = end === 'start' ? 1 : -1
  const endpoint = end === 'start' ? 0 : length
  const face = outward * thickness / 2
  const centerZ = face + outward * (relief - inset) / 2
  const positions = shape.vertices
  for (let i = 0; i < positions.length; i += 3) {
    const z = centerZ + positions[i + 2]
    positions[i] = direction * positions[i] < 0 ? endpoint + z * along : endpoint + face * along + direction * width
    positions[i + 1] += bottom + height / 2
    positions[i + 2] = z
  }
  return { shape, at: [0, 0, 0] }
}

function addWallCorners(group: THREE.Group, wall: FacadeWall, corner: CornerFinish): void {
  const { outward, height, length, openings } = wall
  const parts: ArchitecturalPart[] = []
  for (const join of wall.corners) {
    const { end, along, alternate } = join
    // The outer face extends away from a convex corner and stops short of a concave one.
    if (outward * along * (end === 'start' ? 1 : -1) >= 0) continue
    const clearance = openings.reduce((limit, opening) => Math.min(limit, end === 'start' ? opening.left : length - opening.right), length / 2)
    const width = Math.min(clearance - openingGap, corner.widthMm / 1000)
    const relief = corner.reliefMm / 1000
    if (width < minimumCornerWidth || relief <= 0) continue
    if (corner.kind === 'post') {
      const collar = Math.min(0.14, height * 0.17)
      parts.push(cornerGeometry(wall, join, width, 0, collar, relief))
      parts.push(cornerGeometry(wall, join, width * 0.81, collar, height - 2 * collar, relief * 0.77))
      parts.push(cornerGeometry(wall, join, width, height - collar, collar, relief))
    } else {
      const courses = THREE.MathUtils.clamp(Math.round(height / 0.38), 3, 9)
      const courseHeight = height / courses
      const joint = Math.min(0.01, courseHeight * 0.08)
      for (let i = 0; i < courses; i++) {
        const courseWidth = (i + Number(alternate)) % 2 ? width * 0.66 : width
        const courseRelief = relief * (i % 2 ? 0.83 : 1)
        parts.push(cornerGeometry(wall, join, courseWidth, i * courseHeight + joint / 2, courseHeight - joint, courseRelief))
      }
    }
  }
  if (!parts.length) return
  // Each course has its own vertices. One normal pass after combining is
  // equivalent to recomputing the mitres on every temporary box.
  const geometry = assembleArchitecture(parts)!
  geometry.computeVertexNormals()
  addFacadeMesh(group, 'wall-facade-corner', geometry, corner.material, true)
}

function exposedBase(wall: FacadeWall, inset: number): OpeningSpan[] {
  const spans: OpeningSpan[] = []
  let left = inset
  const end = wall.length - inset
  for (const opening of wall.openings.filter(opening => opening.sill === undefined || opening.sill < 0.28).toSorted((a, b) => a.left - b.left)) {
    const right = Math.min(end, opening.left - openingGap)
    if (right - left >= 0.26) spans.push({ left, right })
    left = Math.max(left, opening.right + openingGap)
  }
  if (end - left >= 0.26) spans.push({ left, right: end })
  return spans
}

type PatchSurface = { positions: number[]; uvs: number[]; indices: number[] }

function addPatch(
  surface: PatchSurface, center: number, width: number, height: number, wall: FacadeWall, offset: number, random: () => number,
  bottom = 0.012,
): void {
  const profile = [0.06, 0.31 + 0.43 * random(), 0.52 + 0.48 * random(), 0.28 + 0.49 * random(), 0.07]
  const top = bottom + height
  const steps = [bottom, ...(wall.plinth && wall.plinth.height > bottom && wall.plinth.height < top ? [wall.plinth.height] : []), top]
  for (let band = 1; band < steps.length; band++) {
    const low = steps[band - 1], high = steps[band]
    const relief = wall.plinth && low < wall.plinth.height ? wall.plinth.protrusion : 0
    const z = wall.outward * (wall.thickness / 2 + relief + offset)
    const first = surface.positions.length / 3
    for (let i = 0; i < profile.length; i++) {
      const u = i / (profile.length - 1)
      const x = center + (u - 0.5) * width
      const peak = Math.max(low, Math.min(high, bottom + height * profile[i]))
      surface.positions.push(x, low, z, x, peak, z)
      surface.uvs.push(u, (low - bottom) / height, u, (peak - bottom) / height)
      if (i === 0) continue
      const a = first + (i - 1) * 2
      if (wall.outward > 0) surface.indices.push(a, a + 2, a + 3, a, a + 3, a + 1)
      else surface.indices.push(a, a + 3, a + 2, a, a + 1, a + 3)
    }
  }
}

function addWeatheringMesh(group: THREE.Group, name: string, surface: PatchSurface, material: THREE.Material, outward: number): void {
  if (!surface.indices.length) return
  const geometry = new THREE.BufferGeometry()
  const normals = new Float32Array(surface.positions.length)
  for (let i = 2; i < normals.length; i += 3) normals[i] = outward
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(surface.positions, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(surface.uvs, 2))
  geometry.setIndex(surface.indices)
  const mesh = addFacadeMesh(group, name, geometry, material, false)
  mesh.userData.wallDetailLod = true
}

function addBaseWeathering(group: THREE.Group, wall: FacadeWall, facade: WallFacade, finish: WeatheringFinish): void {
  const x = wall.seed === undefined ? wall.wall.startMm.x : Math.round(wall.length * 1000)
  const y = wall.seed === undefined ? wall.wall.startMm.y : Math.round(wall.height * 1000)
  // Frontage seeds use local dimensions, while older callers retain their stable layout.
  let seed = wall.seed === undefined
    ? facade.seed ^ Math.imul(wall.wall.endMm.x - x, 31) ^ Math.imul(wall.wall.endMm.y - y, 73)
    : wall.seed ^ Math.imul(x, 31) ^ Math.imul(y, 73)
  const random = () => {
    seed = (seed + 0x9e3779b9) | 0
    return terrainRandom(x, y, seed)
  }
  const spans = exposedBase(wall, Math.max(0.22, (facade.corner?.widthMm ?? 0) / 1000 + 0.08))
  const distance = spans.reduce((total, { left, right }) => total + right - left, 0)
  const strength = THREE.MathUtils.clamp(facade.weathering * (wall.weatheringMultiplier ?? 1), 0, 2)
  if (strength <= 0) return
  const count = Math.floor(Math.min(3, distance * finish.patchesPerMeter) * strength + random())
  const stains: PatchSurface = { positions: [], uvs: [], indices: [] }
  const moss: PatchSurface = { positions: [], uvs: [], indices: [] }
  const { outward } = wall
  for (let i = 0; i < count; i++) {
    let offset = distance * (i + 0.2 + random() * 0.6) / count
    for (const { left, right } of spans) {
      if (offset > right - left) {
        offset -= right - left
        continue
      }
      const width = Math.min(right - left, 0.8 * distance / count, 0.24 + 0.72 * strength * (0.4 + random() * 0.6))
      const center = THREE.MathUtils.clamp(left + offset, left + width / 2, right - width / 2)
      const height = Math.max(0, Math.min(wall.height - 0.012, 0.268, 0.07 + 0.26 * strength * (0.5 + random() * 0.5)))
      if (height <= 0) break
      addPatch(stains, center, width, height, wall, 0.0022, random)
      if (random() < strength * 0.83) {
        addPatch(moss, center + width * (random() - 0.5) * 0.22, width * 0.64, height * 0.52,
          wall, 0.0038, random)
      }
      break
    }
  }
  addWeatheringMesh(group, 'wall-facade-stain', stains, finish.stain, outward)
  addWeatheringMesh(group, 'wall-facade-moss', moss, finish.moss, outward)
  const runoff: PatchSurface = { positions: [], uvs: [], indices: [] }
  for (const opening of wall.openings) {
    if (opening.sill === undefined || opening.sill < 0.45 || random() > Math.min(1, strength * 0.8)) continue
    const top = opening.sill - 0.085
    const bottom = Math.max(0.3, (wall.plinth?.height ?? 0) + 0.025, top - Math.min(0.23, 0.12 * strength))
    if (top - bottom < 0.04) continue
    const count = random() < Math.min(0.6, strength * 0.4) ? 2 : 1
    for (let i = 0; i < count; i++) {
      const width = Math.min((opening.right - opening.left) * 0.08, 0.025 + random() * 0.02)
      const center = opening.left + (opening.right - opening.left) * (i ? 0.78 : 0.22)
      if (wall.openings.some(other => other !== opening && center + width / 2 > other.left && center - width / 2 < other.right
        && (other.sill ?? 0) < top && (other.head ?? wall.height) > bottom)) continue
      addPatch(runoff, center, width, top - bottom, wall, 0.0022, random, bottom)
    }
  }
  addWeatheringMesh(group, 'wall-facade-runoff', runoff, finish.stain, outward)
}

/** Add exterior finishes in the same local coordinates as the wall and its openings. */
export function addWallFacadeDetails(group: THREE.Group, wall: FacadeWall, facade: WallFacade): void {
  if (facade.corner) addWallCorners(group, wall, facade.corner)
  if (facade.baseWeathering && facade.weathering > 0) addBaseWeathering(group, wall, facade, facade.baseWeathering)
}
