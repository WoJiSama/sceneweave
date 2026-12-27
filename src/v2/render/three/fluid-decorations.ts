import * as THREE from 'three'
import type { FluidBoundarySegment, FluidProfile, FluidSample } from '@sceneweave/terrain'
import type { PlanRing, ThreeThemePack } from './architecture.js'
import type { FluidHeightSampler } from '@sceneweave/terrain'
import { captureFluidGeometry, restoreFluidGeometry, type FluidGeometryData, type ShoreInputs } from './fluid-bed.js'
import type { ThreeQuality } from './prop-adapter.js'

interface ExposedStone { x: number; z: number; radius: number }
interface DecorationTransform { matrix: THREE.Matrix4; color: THREE.Color }
interface InstanceData {
  matrices: Float32Array
  colors: Float32Array
  sphere: [number, number, number, number]
}
interface PlacementData {
  key: string
  tint: string
  shoreKey?: string
  shore: Float64Array
  ground: Float64Array
  pebbles?: InstanceData
  stones?: InstanceData
  grasses?: InstanceData
  blocks: readonly ExposedStone[]
}
type DecorationFlow = readonly [blocked: number, wake: number, acrossShift: number]
/** Scoped to an exact mesh, quality, budget and sampled water field. */
export interface FluidDecorationCache {
  previous?: { stones: readonly ExposedStone[]; values: Float32Array }
  placement?: PlacementData
}

const { lerp, smoothstep } = THREE.MathUtils
const stoneColors = ['#ae9672', '#9e967f', '#888477', '#827669', '#6e7065', '#c7ae84', '#908273', '#736658']
const foliageColors = ['#83994a', '#a9a056', '#678535', '#537632', '#97ab51']

function randomFrom(seed: number) {
  return () => {
    seed = Math.imul(seed, 1664525) + 1013904223
    return (seed >>> 0) / 4294967296
  }
}

function stoneGeometry(detail: number) {
  const geometry = new THREE.IcosahedronGeometry(1, detail)
  const positions = geometry.getAttribute('position'), colors: number[] = []
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i)
    const grain = 1 + 0.12 * Math.sin(x * 7 + y * 9) * Math.cos(z * 8) + 0.05 * Math.sin(z * 6 + y * 3)
    positions.setXYZ(i, x * grain, y * grain, z * grain)
    const shade = 0.43 + 0.57 * smoothstep(y, -0.68, 0.62)
    colors.push(shade, shade * 0.97, shade * 0.91)
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  return geometry
}

function tuftGeometry(high: boolean) {
  const vertices: number[] = [], colors: number[] = [], uvs: number[] = []
  const random = randomFrom(10534)
  for (let i = 0; i < (high ? 38 : 21); i++) {
    const z = (random() - 0.5) * 1.2, x = (random() - 0.5) * 1.25
    const height = 0.31 + random() * 0.85
    const angle = random() * Math.PI * 2
    const dx = Math.cos(angle) * height * (0.28 + random() * 0.73), dz = Math.sin(angle) * height * 0.72
    const rx = (0.018 + random() * 0.021) * Math.sin(angle), rz = -(0.02 + random() * 0.025) * Math.cos(angle)
    const a = [x - rx, 0, z - rz], b = [x + rx, 0, z + rz]
    const c = [x + dx * 0.38 - rx * 0.62, height * 0.62, z + dz * 0.38 - rz * 0.62]
    const d = [x + dx * 0.38 + rx * 0.62, height * 0.62, z + dz * 0.38 + rz * 0.62]
    vertices.push(...a, ...b, ...c, ...b, ...d, ...c, ...c, ...d, x + dx, height, z + dz)
    for (const shade of [0.24, 0.24, 0.72, 0.24, 0.72, 0.72, 0.72, 0.72, 1.25]) {
      colors.push(shade * 1.04, shade, shade * 0.76)
      uvs.push(0, 0)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.computeVertexNormals()
  return geometry
}

type Instances = DecorationTransform[] | InstanceData | undefined

// Four deterministic, non-indexed shapes. Each batch owns its own mutable
// buffers and draw range, even when neighbouring banks use the same shape.
type Shape = 'stone' | 'pebble' | 'reeds' | 'fine-reeds'
const shapes = new Map<Shape, FluidGeometryData>()
function instanceGeometry(shape: Shape) {
  const previous = shapes.get(shape)
  if (previous) return restoreFluidGeometry(previous)
  const geometry = shape === 'stone' || shape === 'pebble' ? stoneGeometry(shape === 'stone' ? 1 : 0) : tuftGeometry(shape === 'fine-reeds')
  const snapshot = captureFluidGeometry(geometry)
  if (snapshot) shapes.set(shape, snapshot)
  return geometry
}

function addInstances(group: THREE.Group, name: string, instances: Instances, shape: Shape, castShadow: boolean) {
  if (!instances) return
  const count = Array.isArray(instances) ? instances.length : instances.matrices.length / 16
  if (!count) return
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, side: name === 'bank-reeds' ? THREE.DoubleSide : THREE.FrontSide })
  const mesh = new THREE.InstancedMesh(instanceGeometry(shape), material, count)
  mesh.name = name
  mesh.userData.ignorePlacement = true
  mesh.castShadow = castShadow
  mesh.receiveShadow = true
  if (Array.isArray(instances)) {
    for (const [i, { matrix, color }] of instances.entries()) {
      mesh.setMatrixAt(i, matrix)
      mesh.setColorAt(i, color)
    }
    mesh.computeBoundingSphere()
  } else {
    mesh.instanceMatrix.array.set(instances.matrices)
    mesh.instanceColor = new THREE.InstancedBufferAttribute(instances.colors.slice(), 3)
    const [x, y, z, radius] = instances.sphere
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), radius)
  }
  group.add(mesh)
  return mesh
}

function snapshot(mesh?: THREE.InstancedMesh): InstanceData | undefined {
  if (!mesh?.boundingSphere || !mesh.instanceColor) return
  const { center, radius } = mesh.boundingSphere
  return { matrices: new Float32Array(mesh.instanceMatrix.array), colors: new Float32Array(mesh.instanceColor.array),
    sphere: [center.x, center.y, center.z, radius] }
}

type Elevation = (x: number, z: number) => number
const probeLimit = 8192 * 3

function recordElevation(source: Elevation, values: number[]): Elevation {
  return (x, z) => {
    const value = source(x, z)
    if (values.length <= probeLimit) values.push(x, z, value)
    return value
  }
}

function* unchanged(values: Float64Array, source: Elevation) {
  for (let i = 0; i < values.length; i += 3) {
    if (i && i % (512 * 3) === 0) yield
    if (!Object.is(values[i + 2], source(values[i], values[i + 1]))) return false
  }
  return true
}

function decorationFlow(stones: readonly ExposedStone[], points: PlanRing, samples: readonly FluidSample[], cache?: FluidDecorationCache) {
  // Ground edits can lift a stone out of the water even with identical flow
  // samples. Compare the actual exposed stones after all contact checks.
  const previous = cache?.previous
  if (previous && previous.stones.length === stones.length && stones.every(({ x, z, radius }, i) => {
    const old = previous.stones[i]
    return x === old.x && z === old.z && radius === old.radius
  })) return previous.values
  const cellSize = 1.3
  const cells = new Map<number, Map<number, ExposedStone[]>>()
  const cellIndex = (value: number) => Math.floor(value / cellSize)
  for (const stone of stones) {
    const x = cellIndex(stone.x), z = cellIndex(stone.z)
    let row = cells.get(z)
    if (!row) cells.set(z, row = new Map())
    let cell = row.get(x)
    if (!cell) row.set(x, cell = [])
    cell.push(stone)
  }
  function flowAt(x: number, z: number, sample: FluidSample): DecorationFlow {
    const tx = sample.flow.x, tz = sample.flow.y
    if (sample.speedMmPerSec < 25 || !stones.length) return [0, 0, 0]
    const ix = cellIndex(x), iz = cellIndex(z)
    let block = 0, wake = 0, shift = 0
    for (let j = iz - 1; j <= iz + 1; j++) {
      const row = cells.get(j)
      if (!row) continue
      for (let i = ix - 1; i <= ix + 1; i++) {
        const cell = row.get(i)
        if (!cell) continue
        for (const rock of cell) {
          const dx = x - rock.x, dz = z - rock.z
          const f = dx * tx + dz * tz, q = dx * -tz + dz * tx
          if (f < -0.68 || f > 1.28 || Math.abs(q) > 0.65) continue
          const edge = Math.hypot(f, q) - rock.radius
          const spread = f < 0 ? 0.20 : 0.12
          const rim = (1 - smoothstep(edge, 0.01, 0.14)) * (0.35 + 0.65 * smoothstep(-f, -rock.radius, rock.radius))
          const tail = Math.exp(-Math.max(0, f) * 3.2) * smoothstep(f, -0.04, 0.18)
          const fork = Math.exp(-((Math.abs(q) - rock.radius * 0.93 - Math.max(0, f) * 0.26) ** 2) / 0.008)
          block = Math.max(block, 1 - smoothstep(edge, -0.028, spread))
          wake = Math.max(wake, rim, tail * fork * 0.93)
          shift += q * Math.min(0.83, rock.radius ** 2 / (q * q + f * f * 0.6 + 0.006))
            * smoothstep(edge, -0.11, 0.015) * (1 - smoothstep(Math.abs(f), 0.36, 0.71))
        }
      }
    }
    return [block, wake, THREE.MathUtils.clamp(shift, -0.45, 0.45)]
  }
  const values = new Float32Array(points.length * 3)
  if (stones.length) for (let i = 0; i < points.length; i++) {
    values.set(flowAt(points[i][0], points[i][1], samples[i]), 3 * i)
  }
  if (cache && stones.length <= points.length) cache.previous = { stones, values }
  return values
}

export function* addFluidDecorations(
  parent: THREE.Group, profile: FluidProfile, height: FluidHeightSampler, groundHeight: Elevation,
  pack: ThreeThemePack, quality: ThreeQuality, budgetFactor: number, sampleAt = profile.sample, cache?: FluidDecorationCache,
  land?: ShoreInputs,
) {
  const group = new THREE.Group()
  group.name = 'fluid-bank-decorations'
  group.userData.fluidDecoration = true
  group.userData.ignorePlacement = true
  const high = quality === 'high', { liquid, seed } = profile.settings
  const blocks: ExposedStone[] = [], pebbles: (DecorationTransform & { radius: number })[] = []
  const stones: DecorationTransform[] = [], grasses: DecorationTransform[] = []
  const rocks = pack.fluidStyle?.stone?.length ? pack.fluidStyle.stone : stoneColors
  const plants = pack.fluidStyle?.foliage?.length ? pack.fluidStyle.foliage : foliageColors
  const palette = rocks.map(color => new THREE.Color(color))
  const foliage = plants.map(color => new THREE.Color(color))
  // Accepted exterior candidates lie at most 220 mm from a bank. The
  // largest clearance radius is 342 mm. Include both beyond the field.
  const key = cache && JSON.stringify([quality, budgetFactor, profile.decorationKey(600)])
  const tint = JSON.stringify([palette.map(c => c.toArray()), foliage.map(c => c.toArray())])
  const previous = cache?.placement
  // Record all support inputs, including rejected candidates. Their heights
  // can change how many random draws are consumed by every later stone.
  if (previous && previous.key === key && previous.tint === tint &&
      (land && previous.shoreKey === land.key || (yield* unchanged(previous.shore, height.groundHeight))) &&
      (yield* unchanged(previous.ground, groundHeight))) {
    return install(previous.pebbles, previous.stones, previous.grasses, previous.blocks)
  }
  const shore: number[] = [], ground: number[] = []
  const record = !!key && key.length <= 64_000
  const support = record ? recordElevation(height.groundHeight, shore) : height.groundHeight
  const exterior = record ? recordElevation(groundHeight, ground) : groundHeight
  const object = new THREE.Object3D()
  const occupied = new Set<string>()
  const spots = profile.boundaries.filter(segment => segment.visible && segment.kind === 'shore' && segment.decorationDensity > 0)
  const weightedLength = spots.reduce((total, segment) => total + segment.lengthMm / 1000 * segment.decorationDensity, 0)
  const stoneLimit = Math.floor((high ? 4340 : 1500) * budgetFactor)
  const decorationScale = Math.min(1, stoneLimit / Math.max(1, weightedLength * (high ? 108 : 39)))

  function positionAt(segment: FluidBoundarySegment, t: number, inset: number): [number, number] {
    return [(lerp(segment.startMm.x, segment.endMm.x, t) - segment.outward.x * inset * 1000) / 1000,
      (lerp(segment.startMm.y, segment.endMm.y, t) - segment.outward.y * inset * 1000) / 1000]
  }

  function spotAt(x: number, z: number, radius: number, exteriorLimit: number, sample = sampleAt(x * 1000, z * 1000)) {
    if ((!sample.inside && sample.distanceToBankMm > exteriorLimit * 1000) || (sample.inside && !sample.visible)
      || !profile.canDecorate(x * 1000, z * 1000, radius * 1000)) return
    const y = sample.inside ? height.bedHeight(x, z, sample, height.transitionAt(x, z, sample), support) : exterior(x, z)
    if (y > height.level + 1.6) return
    return { sample, y }
  }

  function stoneAt(x: number, z: number, radius: number, random: () => number, nearShore: boolean, sample?: FluidSample) {
    const spot = spotAt(x, z, radius, 0.22, sample)
    if (!spot || spot.sample.bankHard && !spot.sample.inside) return
    const large = radius > 0.082
    const cell = Math.round(x * (large ? 5 : 33)) + ',' + Math.round(z * (large ? 5 : 33)) + ',' + Number(large)
    if (occupied.has(cell)) return
    occupied.add(cell)
    const vertical = radius * (0.42 + random() * 0.48)
    const y = spot.y + vertical * (nearShore ? 0.05 : -0.17)
    object.position.set(x, y, z)
    object.rotation.set((random() - 0.5) * 0.5, random() * Math.PI * 2, (random() - 0.5) * 0.42)
    object.scale.set(radius, vertical, radius * (0.69 + random() * 0.66))
    object.updateMatrix()
    const wet = 1 - smoothstep(y, height.level - 0.12, height.level + 0.09)
    const color = palette[Math.floor(random() * palette.length)].clone().multiplyScalar((0.77 + random() * 0.55) * (1 - wet * 0.13))
    if (liquid === 'lava') color.multiply(new THREE.Color('#665052'))
    const instance = { matrix: object.matrix.clone(), color, radius }
    if (large) stones.push(instance)
    else pebbles.push(instance)
    if (large && spot.sample.inside && y - vertical < height.level && y + vertical > height.level + 0.015) {
      blocks.push({ x, z, radius: radius * 0.85 })
    }
  }

  for (const [index, segment] of spots.entries()) {
    if (index % 24 === 0) yield
    const random = randomFrom(seed ^ Math.imul(Math.round(segment.startMm.x), 277803737) ^ Math.imul(Math.round(segment.startMm.y), 1597334677))
    const intensity = segment.lengthMm / 1000 * segment.decorationDensity * decorationScale
    const width = Math.max(0.12, Math.min(1.24, segment.bankWidthMm / 1000))
    const count = Math.floor(intensity * (high ? 81 : 29) + random())
    for (let i = 0; i < count && pebbles.length + stones.length < stoneLimit; i++) {
      const [x, z] = positionAt(segment, (i + random()) / count, lerp(-0.095, width * 1.73, random() ** 0.94))
      stoneAt(x, z, 0.016 + random() ** 2.1 * 0.083, random, true)
    }
    const clusters = Math.floor(intensity * (high ? 4.42 : 2.75) + random())
    for (let i = 0; i < clusters && stones.length + pebbles.length < stoneLimit; i++) {
      const [x, z] = positionAt(segment, (i + random()) / clusters, lerp(-0.06, width * 1.42, random() ** 1.04))
      const radius = 0.072 + random() ** 1.54 * 0.27
      stoneAt(x, z, radius, random, true)
      for (let j = 0; j < (high ? 5 : 3) && stones.length + pebbles.length < stoneLimit; j++) {
        stoneAt(x + (random() - 0.5) * radius * 3.8, z + (random() - 0.5) * radius * 3.8, 0.027 + random() * radius * 0.43, random, true)
      }
    }
    if (liquid !== 'water' || segment.bank !== 'soil') continue
    const clumps = Math.floor(intensity * (high ? 4.75 : 2.15) + random())
    for (let i = 0; i < clumps && grasses.length < Math.max(1, stoneLimit / 13); i++) {
      const [x, z] = positionAt(segment, (i + random()) / clumps, lerp(-0.17, width * 0.71, random() ** 1.55))
      const size = 0.11 + random() ** 1.52 * 0.34
      const spot = spotAt(x, z, size * 0.54, 0.19)
      if (!spot || spot.y < height.level - 0.13) continue
      object.position.set(x, spot.y - size * 0.045, z)
      object.rotation.set(0, random() * Math.PI * 2, (random() - 0.5) * 0.21)
      object.scale.set(size * 0.98, size * (0.85 + random() * 0.5), size * 1.14)
      object.updateMatrix()
      grasses.push({ matrix: object.matrix.clone(), color: foliage[Math.floor(random() * foliage.length)].clone().multiplyScalar(0.73 + random() * 0.46) })
    }
  }
  if (weightedLength && pebbles.length + stones.length < stoneLimit) {
    const random = randomFrom(seed ^ 7403177)
    const { x, y, width, height: span } = profile.boundsMm
    const count = Math.min(stoneLimit - pebbles.length - stones.length, Math.ceil(weightedLength * (high ? 19 : 5)))
    for (let i = 0; i < count; i++) {
      if (i % 512 === 0) yield
      const px = (x + random() * width) / 1000, pz = (y + random() * span) / 1000
      const sample = sampleAt(px * 1000, pz * 1000)
      if (!sample.inside || sample.distanceToBankMm <= 180) continue
      stoneAt(px, pz, 0.019 + random() ** 3 * 0.105, random, false, sample)
    }
  }
  // Keep the largest pebbles first so changing the visible count never moves any stones.
  if (high) pebbles.sort((a, b) => b.radius - a.radius)
  return install(pebbles, stones, grasses, blocks, record)

  function install(small: Instances, large: Instances, plants: Instances, exposed: readonly ExposedStone[], save = false) {
    const gravel = addInstances(group, 'riverbed-pebbles', small, 'pebble', false)
    const rocks = addInstances(group, 'bank-stones', large, high ? 'stone' : 'pebble', true)
    const reeds = addInstances(group, 'bank-reeds', plants, high ? 'fine-reeds' : 'reeds', false)
    if (group.children.length) parent.add(group)
    if (save && cache && key && shore.length + ground.length <= probeLimit) {
      const shoreKey = land && shore.every((x, i) => i % 3 !== 0 || land.covers(x, shore[i + 1])) ? land.key : undefined
      cache.placement = { key, tint, shoreKey, shore: new Float64Array(shore), ground: new Float64Array(ground),
        pebbles: snapshot(gravel), stones: snapshot(rocks), grasses: snapshot(reeds), blocks: exposed }
    }
    const count = gravel?.count ?? 0
    const blades = (reeds?.geometry.getAttribute('position').count ?? 0) / 9
    function setDetail(fraction: number) {
      if (gravel) gravel.count = Math.round(count * lerp(0.1, 1, fraction))
      if (reeds) reeds.geometry.setDrawRange(0, fraction === 1 ? Infinity : 9 * Math.min(blades, Math.round(lerp(12, blades, fraction))))
    }
    return { group, flow: (points: PlanRing, samples: readonly FluidSample[]) =>
      decorationFlow(exposed, points, samples, cache), setDetail }
  }
}
