import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { ROCK_SHAPE_CONTRACTS, rockActualCrownMm, rockActualToeMm, type RockMassArchetype } from '@sceneweave/terrain'
import { buildRockArchetypeGeometry, ROCK_ARCHETYPES, type RockArchetypeLod } from './rock-archetypes.js'

const lods = ['high', 'low'] as const
const attributes = { position: 3, normal: 3, color: 3, uv: 2 }
function validateAttributes(g: THREE.BufferGeometry, lod: RockArchetypeLod) {
  const count = g.getAttribute('position').count
  const index = g.getIndex()!
  expect(index).toBeTruthy()
  expect(index.count % 3).toBe(0)
  expect(index.count / 3).toBeGreaterThanOrEqual(lod === 'high' ? 650 : 200)
  expect(index.count / 3).toBeLessThanOrEqual(lod === 'high' ? 1250 : 380)
  expect(index.array.every(i => i >= 0 && i < count)).toBe(true)
  expect(new Set(index.array).size).toBe(count)
  expect(count).toBeLessThan(index.count)
  expect(g.groups).toHaveLength(0)
  for (const [key, size] of Object.entries(attributes)) {
    const attr = g.getAttribute(key)
    expect(attr.itemSize).toBe(size)
    expect(attr.count).toBe(count)
    expect(attr.array.every(Number.isFinite)).toBe(true)
  }
  const { color, uv } = g.attributes
  expect(color.array.every(c => c >= .58 && c <= 1 && Math.abs(c * 255 - Math.round(c * 255)) < 1e-5)).toBe(true)
  expect(color.array.every((c, i) => c === color.array[i - i % 3])).toBe(true)
  expect(Math.max(...color.array) - Math.min(...color.array)).toBeGreaterThan(.16)
  expect(uv.array.every(t => t >= 0 && t <= 1)).toBe(true)
  const box = new THREE.Box3().setFromBufferAttribute(g.getAttribute('position') as THREE.BufferAttribute)
  expect(g.boundingBox!.equals(box)).toBe(true)
  expect(box.getCenter(new THREE.Vector3()).length()).toBeLessThan(1e-6)
  const span = box.getSize(new THREE.Vector3()).toArray()
  expect(Math.max(...span)).toBeCloseTo(1, 5)
  expect(Math.min(...span)).toBeGreaterThanOrEqual(.7 - 1e-6)
}

interface Face {
  triangle: THREE.Triangle
  box: THREE.Box3
  normal: THREE.Vector3
  adjacent: Face[]
}

// Weld only equal positions. Normal splits and the cylindrical UV seam must
// not hide a boundary, a non-manifold edge, or an inside-out fragment.
function inspect(g: THREE.BufferGeometry) {
  const { position, normal, uv } = g.attributes
  const index = g.getIndex()!.array
  const points = Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i))
  const normals = points.map((_, i) => new THREE.Vector3().fromBufferAttribute(normal, i))
  const coords = points.map((_, i) => new THREE.Vector2(uv.getX(i), uv.getY(i)))
  expect(normals.every(n => Math.abs(n.length() - 1) < 1e-6)).toBe(true)
  const welded = new Map<string, number>()
  const ids = points.map(p => {
    const key = p.toArray().join(',')
    if (!welded.has(key)) welded.set(key, welded.size)
    return welded.get(key)!
  })
  const faces: Face[] = []
  const edges = new Map<number, { face: Face, from: number, to: number }>()
  const sharp = new Set<number>(), planes: THREE.Vector3[] = []
  let area = 0, planar = 0, front = 0, planarFront = 0, recess = 0, smooth = 0
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2]
    const triangle = new THREE.Triangle(points[a], points[b], points[c])
    const n = triangle.getNormal(new THREE.Vector3())
    const size = triangle.getArea()
    const textureArea = coords[b].clone().sub(coords[a]).cross(coords[c].clone().sub(coords[a]))
    if (size < 1e-8 || Math.abs(textureArea) < 1e-7) throw new Error(`Collapsed triangle ${i / 3}`)
    const alignment = Math.min(n.dot(normals[a]), n.dot(normals[b]), n.dot(normals[c]))
    if (alignment <= 0) throw new Error(`Inverted shading at triangle ${i / 3}`)
    // Count broad facets only when ALL three vertex normals are within 12°
    // of their plane. Separate dominant directions by at least 32°.
    area += size
    if (n.z > .65) front += size
    if (alignment > Math.cos(12 * Math.PI / 180)) {
      planar += size
      if (n.z > .65) planarFront += size
      if (size > .00075 && planes.every(p => p.dot(n) < Math.cos(32 * Math.PI / 180))) planes.push(n)
    }
    const face: Face = { triangle, normal: n, box: new THREE.Box3().setFromPoints([points[a], points[b], points[c]]), adjacent: [] }
    faces.push(face)
    for (const [from, to, opposite] of [[a,b,c], [b,c,a], [c,a,b]]) {
      const key = ids[from] * welded.size + ids[to]
      if (edges.has(key)) throw new Error(`Repeated directed edge at triangle ${i / 3}`)
      edges.set(key, { face, from, to })
      const other = edges.get(ids[to] * welded.size + ids[from])
      if (!other) continue
      face.adjacent.push(other.face)
      other.face.adjacent.push(face)
      const dot = n.dot(other.face.normal)
      if (dot < -.99) throw new Error(`Pinched fold at triangle ${i / 3}`)
      if (dot < Math.cos(28 * Math.PI / 180)) {
        if (normals[from].dot(normals[other.to]) < .88) sharp.add(ids[from])
        if (normals[to].dot(normals[other.from]) < .88) sharp.add(ids[to])
        // Positive distance to the outward plane measures a re-entrant fold.
        recess = Math.max(recess, points[opposite].clone().sub(points[from]).dot(other.face.normal))
      } else if (from === other.to && to === other.from) smooth++
    }
  }
  expect(faces.every(f => f.adjacent.length === 3)).toBe(true)
  expect(planar / area).toBeGreaterThanOrEqual(.70)
  // Flat caps and embedded backs must not mask a rippled exposed face.
  expect(planarFront / front).toBeGreaterThan(.60)
  expect(planes.length).toBeGreaterThanOrEqual(10)
  expect(sharp.size).toBeGreaterThan(welded.size * .25)
  expect(smooth).toBeGreaterThan(faces.length * .5)
  expect(recess).toBeGreaterThan(.025)
  return { faces, vertices: welded.size }
}

function splitShells(faces: Face[]) {
  const visited = new Set<Face>(), shells: Face[][] = []
  for (const start of faces) {
    if (visited.has(start)) continue
    const shell: Face[] = []
    const pending = [start]
    while (pending.length) {
      const face = pending.pop()!
      if (visited.has(face)) continue
      visited.add(face)
      shell.push(face)
      pending.push(...face.adjacent)
    }
    shells.push(shell)
  }
  return shells
}

function signedVolume(shell: Face[]) {
  const cross = new THREE.Vector3()
  return shell.reduce((sum, { triangle: { a, b, c } }) => sum + a.dot(cross.crossVectors(b, c)) / 6, 0)
}

// Check each loose piece independently so a single large slab cannot hide
// five rounded or floating pebbles in the same draw.
function checkSlab(shell: Face[], ground: number) {
  const size = shell.reduce((box, f) => box.union(f.box), new THREE.Box3()).getSize(new THREE.Vector3())
  const area = (faces: Face[]) => faces.reduce((sum, f) => sum + f.triangle.getArea(), 0)
  const footprint = size.x * size.z
  expect(area(shell.filter(f => f.box.max.y === ground))).toBeGreaterThan(.35 * footprint)
  const top = shell.filter(f => f.normal.y > .55 && f.normal.y < .99)
  const largest = top.sort((a, b) => b.triangle.getArea() - a.triangle.getArea())[0]
  expect(largest).toBeDefined()
  const plane = largest.triangle.getPlane(new THREE.Plane())
  const facets = top.filter(({ triangle: { a, b, c } }) =>
    [a, b, c].every(point => Math.abs(plane.distanceToPoint(point)) < 1e-5))
  expect(area(facets)).toBeGreaterThan(.25 * footprint)
}

// Sweep overlapping bounds, then test open segments against the opposite
// triangle in both directions. A closed topology alone permits penetrations.
function checkCrossings(faces: Face[]) {
  const ray = new THREE.Ray(), hit = new THREE.Vector3()
  function pierces({ a, b, c }: THREE.Triangle, target: THREE.Triangle) {
    for (const [p, q] of [[a,b], [b,c], [c,a]]) {
      ray.origin.copy(p)
      ray.direction.subVectors(q, p).normalize()
      if (ray.intersectTriangle(target.a, target.b, target.c, false, hit) &&
          hit.distanceTo(p) > 1e-7 && hit.distanceTo(p) < p.distanceTo(q) - 1e-7) return true
    }
    return false
  }
  faces.sort((a, b) => a.box.min.x - b.box.min.x)
  for (let i = 0; i < faces.length; i++) {
    const a = faces[i]
    for (let j = i + 1; j < faces.length && faces[j].box.min.x <= a.box.max.x; j++) {
      const b = faces[j]
      if (!a.box.intersectsBox(b.box) || a.adjacent.includes(b)) continue
      if (pierces(a.triangle, b.triangle) || pierces(b.triangle, a.triangle)) {
        throw new Error(`Crossing at ${hit.toArray().join(', ')}`)
      }
    }
  }
}

// Signed solid angle stays well defined across UV and normal splits and
// doesn't double-count a ray hitting a shared edge. Check clearance too.
function containsRoot(shell: Face[], root: THREE.Vector3) {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const scratch = new THREE.Vector3()
  let angle = 0, clearance = Infinity
  for (const { triangle } of shell) {
    clearance = Math.min(clearance, triangle.closestPointToPoint(root, scratch).distanceTo(root))
    a.subVectors(triangle.a, root).normalize()
    b.subVectors(triangle.b, root).normalize()
    c.subVectors(triangle.c, root).normalize()
    angle += 2 * Math.atan2(a.dot(scratch.crossVectors(b, c)), 1 + a.dot(b) + b.dot(c) + c.dot(a))
  }
  return Math.abs(angle - 4 * Math.PI) < 1e-6 && clearance > .01
}

function checkContract(name: RockMassArchetype, g: THREE.BufferGeometry, shells: Face[][]) {
  const contract = ROCK_SHAPE_CONTRACTS[name]
  const { min, max } = g.boundingBox!
  const span = g.boundingBox!.getSize(new THREE.Vector3())
  expect(span.toArray()).toEqual(contract.span.map(Math.fround))
  expect(min.y).toBeCloseTo(contract.toeY, 6)
  expect(min.z).toBeCloseTo(contract.rearZ, 6)
  expect(max.z).toBeCloseTo(contract.frontZ, 6)
  // The upper support must actually reach the exposed half of the crown.
  const p = g.getAttribute('position')
  let frontCrown = -Infinity
  for (let i = 0; i < p.count; i++) {
    if (p.getZ(i) > 0) frontCrown = Math.max(frontCrown, p.getY(i))
  }
  expect(frontCrown).toBeCloseTo(contract.crownY, 6)
  expect(max.y).toBeCloseTo(contract.crownY, 6)
  const occupied = new Set<Face[]>()
  for (const xyz of contract.rootContacts) {
    const root = new THREE.Vector3(...xyz)
    const inside = shells.filter(shell => containsRoot(shell, root))
    expect(inside.length, `root at ${xyz}`).toBe(1)
    occupied.add(inside[0])
  }
  expect(occupied.size).toBe(shells.length)
}

// Include the exact section along each triangle edge. Looking only at
// vertices below the cut misses the sides of long, oblique fracture planes.
function clippedExtent(g: THREE.BufferGeometry, y: number, below: boolean) {
  const p = g.getAttribute('position'), indices = g.index!.array
  const bounds = new THREE.Box3()
  const a = new THREE.Vector3(), b = new THREE.Vector3()
  for (let i = 0; i < indices.length; i++) {
    a.fromBufferAttribute(p, indices[i])
    b.fromBufferAttribute(p, indices[i % 3 === 2 ? i - 2 : i + 1])
    if (below ? a.y <= y : a.y >= y) bounds.expandByPoint(a)
    if ((a.y < y) !== (b.y < y)) bounds.expandByPoint(a.lerp(b, (y - a.y) / (b.y - a.y)))
  }
  return bounds.getSize(new THREE.Vector3())
}

// Project the actual buffers with the same scale and Euler order as the
// instanced renderer, independently of the terrain-side support arithmetic.
function verticalRange(g: THREE.BufferGeometry, size: readonly [number, number, number], pitch: number, roll: number) {
  const [w, d, h] = size
  const transform = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch, .72, roll, 'YXZ'))
    .scale(new THREE.Vector3(w, h, d))
  const point = new THREE.Vector3(), pos = g.getAttribute('position')
  let low = Infinity, high = -Infinity
  for (let i = 0; i < pos.count; i++) {
    const { y } = point.fromBufferAttribute(pos, i).applyMatrix4(transform)
    low = Math.min(low, y)
    high = Math.max(high, y)
  }
  return { high, low }
}

// A single rock occupies 10% of a 320 px clay frame. Raycast its 40 px
// crop at pixel centres under the clay sun, ignoring colours and textures.
// Adjacent visible samples should show both calm faces and decisive breaks.
function checkClay(g: THREE.BufferGeometry) {
  const mesh = new THREE.Mesh(g)
  const sun = new THREE.Vector3(-.72, .48, .85).normalize()
  const view = new THREE.Vector3(.33, .23, 1).normalize()
  const right = new THREE.Vector3(0, 1, 0).cross(view).normalize(), up = view.clone().cross(right)
  const caster = new THREE.Raycaster()
  caster.ray.direction.copy(view).negate()
  const above: (number | undefined)[] = []
  let pairs = 0, calm = 0, sharp = 0
  for (let y = 0; y < 40; y++) {
    let previous: number | undefined
    for (let x = 0; x < 40; x++) {
      caster.ray.origin.copy(view).multiplyScalar(2)
        .addScaledVector(up, (y - 19.5) / 32).addScaledVector(right, (x - 19.5) / 32)
      const normal = caster.intersectObject(mesh, false)[0]?.normal
      const shade = normal && Math.max(0, normal.normalize().dot(sun))
      for (const neighbor of [previous, above[x]]) {
        if (shade === undefined || neighbor === undefined) continue
        const delta = Math.abs(shade - neighbor)
        pairs++
        if (delta < .06) calm++
        if (delta > .30) sharp++
      }
      above[x] = previous = shade
    }
  }
  expect(calm / pairs).toBeGreaterThan(.70)
  expect(sharp / pairs).toBeGreaterThan(.04)
}

describe.each(ROCK_ARCHETYPES)('%s', name => {
  it.each(lods)('matches the terrain contract with closed outward shells, usable charts and sculpted folds at %s detail', lod => {
    const g = buildRockArchetypeGeometry(name, lod)
    validateAttributes(g, lod)
    const { faces, vertices } = inspect(g)
    const shells = splitShells(faces)
    checkContract(name, g, shells)
    const volumes = shells.map(signedVolume)
    expect(volumes).toHaveLength(name === 'talus-scree' ? 6 : name === 'fissured-block' ? 2 : 1)
    // Each closed, genus-zero component has V - E + F = 2 and 2E = 3F.
    expect(vertices - faces.length / 2).toBe(2 * volumes.length)
    expect(volumes.every(volume => volume > .0001)).toBe(true)
    expect(volumes.reduce((a, b) => a + b, 0)).toBeGreaterThan(.08)
    if (name === 'talus-boulder' || name === 'talus-scree') {
      for (const shell of shells) checkSlab(shell, g.boundingBox!.min.y)
    }
    checkCrossings(faces)
  })

  it('bounds both LODs at every support direction and after non-uniform YXZ transforms', () => {
    const meshes = lods.map(lod => buildRockArchetypeGeometry(name, lod))
    const talus = name === 'talus-scree' || name === 'talus-boulder'
    const unit = [1, 1, 1] as const
    // Invert the YXZ transform to measure each signed slope on a unit rock.
    // Agreement at the knots checks the full piecewise-linear upper bound.
    for (const sign of [-1, 1]) {
      const keel = sign < 0 && name === 'island-spine'
      const sx = keel ? .45 : talus ? .2 : .08
      const sz = keel ? .40 : talus ? .15 : .05
      for (const dx of [-sx, 0, sx]) for (const dz of [-sz, 0, sz]) {
        const roll = Math.atan(dx), pitch = Math.atan(-dz * Math.cos(roll))
        const ranges = meshes.map(g => verticalRange(g, unit, pitch, roll))
        const margin = sign > 0
          ? rockActualCrownMm(name, unit, pitch, roll) - Math.max(...ranges.map(r => r.high))
          : Math.min(...ranges.map(r => r.low)) - rockActualToeMm(name, unit, pitch, roll)
        expect(margin).toBeGreaterThanOrEqual(-1e-7)
        expect(margin).toBeLessThan(1e-4)
      }
    }
    const size = [7500, 3800, 4000] as const
    for (const pitch of [-52, -10, -4, 0, 4, 15]) for (const roll of [-7, -2.5, 2, 7]) {
      const p = THREE.MathUtils.degToRad(pitch), r = THREE.MathUtils.degToRad(roll)
      for (const g of meshes) {
        const { high, low } = verticalRange(g, size, p, r)
        const above = rockActualCrownMm(name, size, p, r) - high
        const below = low - rockActualToeMm(name, size, p, r)
        expect(Math.min(above, below)).toBeGreaterThanOrEqual(-.001)
        if (Math.abs(pitch) <= 4 && Math.abs(roll) <= 2.5) {
          if (name === 'weathered-shoulder') expect(above).toBeLessThan(40)
          if (name === 'island-spine') expect(below).toBeLessThan(10)
        }
      }
    }
  })

  it.each(lods)('separates calm planes from sharp breaks at 320 px in %s clay', lod => {
    checkClay(buildRockArchetypeGeometry(name, lod))
  })

  it('keeps its registration while removing most triangles in the far mesh', () => {
    const high = buildRockArchetypeGeometry(name)
    const low = buildRockArchetypeGeometry(name, 'low')
    expect(low.boundingBox!.equals(high.boundingBox!)).toBe(true)
    expect(low.index!.count).toBeLessThan(high.index!.count * .5)
  })
})

// Shoot the finished meshes so these checks are independent of the number
// of authored beds, vertex colours and normal splits.
function probe(name: RockMassArchetype, lod: RockArchetypeLod) {
  const mesh = new THREE.Mesh(buildRockArchetypeGeometry(name, lod))
  const caster = new THREE.Raycaster()
  function hit(axis: 'x' | 'y' | 'z', x: number, y: number, z: number) {
    const { origin, direction } = caster.ray
    origin.set(x, y, z)
    direction.set(0, 0, 0)
    direction[axis] = -Math.sign(origin[axis])
    const first = caster.intersectObject(mesh, false)[0]
    if (!first) throw new Error(`Missed ${name} from ${origin.toArray()}`)
    return first.point[axis]
  }
  return {
    front: (x: number, y: number) => hit('z', x, y, 2),
    left: (y: number, z = 0) => hit('x', -2, y, z),
    right: (y: number, z = 0) => hit('x', 2, y, z),
    top: (x: number, z: number) => hit('y', x, 2, z),
    bottom: (x: number, z: number) => hit('y', x, -2, z),
  }
}

describe.each(lods)('local silhouette at %s detail', lod => {
  // Sample through the neck of the overhang and the foot of the shelf.
  // At 1.5 widths per spacing the shared seam is 1/3 from either centre.
  it.each([
    ['sedimentary-pillar', .12], ['fault-ledge', 0], ['overhang-brow', -.31],
    ['fissured-block', .12], ['weathered-shoulder', .12],
  ] as const)('keeps both flanks of %s across the seam from foot to crown', (name, z) => {
    const { left, right } = probe(name, lod)
    for (const t of [-.32, -.18, 0, .18, .32]) {
      const y = t * ROCK_SHAPE_CONTRACTS[name].span[1]
      const a = left(y, z), b = right(y, z)
      expect(a).toBeLessThan(-.37)
      expect(b).toBeGreaterThan(.37)
      expect(b - a).toBeGreaterThan(.8)
    }
  })

  it('steps the pillar forward on alternating sides of its joint', () => {
    const { front } = probe('sedimentary-pillar', lod)
    const projection = (y: number) => front(-.23, y) - front(.23, y)
    expect(projection(-.30)).toBeLessThan(-.10)
    expect(projection(0)).toBeGreaterThan(.06)
    expect(projection(.14)).toBeLessThan(-.05)
    expect(projection(.32)).toBeGreaterThan(.04)
  })

  it.each(['sedimentary-pillar', 'fissured-block'] as const)('cuts a deep inclined fault into %s', name => {
    const { front } = probe(name, lod)
    const joint = (y: number) => {
      const depths = Array.from({ length: 41 }, (_, i) => front((i - 20) / 100, y))
      const floor = Math.min(...depths)
      return { x: (depths.indexOf(floor) - 20) / 100, depth: Math.min(depths[0], depths[40]) - floor }
    }
    expect(joint(0).depth).toBeGreaterThan(name === 'fissured-block' ? .2 : .08)
    expect(joint(.12).x - joint(-.22).x).toBeGreaterThan(.07)
  })

  it('cuts two risers above an undercut shelf and two shears above the brow neck', () => {
    const ledge = probe('fault-ledge', lod).front
    expect(ledge(-.23, -.2) - ledge(-.23, -.3)).toBeGreaterThan(.08)
    expect(ledge(-.23, -.08) - ledge(-.23, -.2)).toBeGreaterThan(.14)
    expect(ledge(.13, .08) - ledge(.13, -.08)).toBeGreaterThan(.12)
    const brow = probe('overhang-brow', lod).front
    expect(brow(.13, -.08) - brow(.13, -.28)).toBeGreaterThan(.2)
    expect(brow(.13, .08) - brow(.13, -.08)).toBeGreaterThan(.3)
  })

  it.each(['fault-ledge', 'weathered-shoulder'] as const)('keeps a broad planar crown with 4–12° dip on %s', name => {
    const { top } = probe(name, lod)
    const dx = (top(.3, 0) - top(-.3, 0)) / .6
    const dz = (top(0, .16) - top(0, -.16)) / .32
    const dip = THREE.MathUtils.radToDeg(Math.atan(Math.hypot(dx, dz)))
    expect(dip).toBeGreaterThanOrEqual(4)
    expect(dip).toBeLessThanOrEqual(12)
    const centre = top(0, 0)
    for (const x of [-.3, .3]) {
      for (const z of [-.16, .16]) expect(top(x, z)).toBeCloseTo(centre + dx * x + dz * z, 5)
    }
  })

  it('carries the shoulder face up to a chiseled top edge', () => {
    const { front } = probe('weathered-shoulder', lod)
    expect(front(.13, .16)).toBeGreaterThan(.36)
    expect(front(.13, .16) - front(.13, .28)).toBeGreaterThan(.12)
  })

  it('tapers the solid upper torso into a sharp off-centre hanging tip', () => {
    const { left, right } = probe('island-spine', lod)
    for (const y of [0, .12, .24, .36]) {
      for (const z of [-.15, 0, .12]) expect(right(y, z) - left(y, z)).toBeGreaterThan(.85 * ROCK_SHAPE_CONTRACTS['island-spine'].span[0])
    }
    for (const [lo, hi] of [[-.44, -.35], [-.29, -.18], [-.08, .01]]) {
      expect(right(hi) - right(lo)).toBeGreaterThan(.1)
    }
    const g = buildRockArchetypeGeometry('island-spine', lod)
    const { toeY, span } = ROCK_SHAPE_CONTRACTS['island-spine']
    const lower = clippedExtent(g, toeY + .15 * span[1], true)
    const upper = clippedExtent(g, 0, false)
    expect(lower.x / upper.x).toBeLessThan(.35)
    expect(lower.z / upper.z).toBeLessThan(.35)
    expect(right(-.44) - left(-.44)).toBeLessThan(.12)
    expect((right(-.44) + left(-.44)) / 2).toBeLessThan(-.15)
  })

  it('rests the fallen slab on a flat burial plane', () => {
    const { bottom } = probe('talus-boulder', lod)
    for (const x of [-.24, 0, .24]) {
      for (const z of [-.1, 0, .1]) expect(bottom(x, z)).toBeCloseTo(-.42, 5)
    }
  })
})

it('rebuilds identical buffers from a cold cache and isolates scene-owned copies', async () => {
  expect(ROCK_ARCHETYPES).toEqual(Object.keys(ROCK_SHAPE_CONTRACTS))
  vi.resetModules()
  const cold = await import('./rock-archetypes.js')
  for (const name of ROCK_ARCHETYPES) {
    for (const lod of lods) {
      const original = lod === 'high' ? buildRockArchetypeGeometry(name) : buildRockArchetypeGeometry(name, lod)
      const rebuilt = cold.buildRockArchetypeGeometry(name, lod)
      const copy = buildRockArchetypeGeometry(name, lod)
      copy.translate(1, 2, 3)
      copy.dispose()
      expect(copy.boundingBox!.equals(original.boundingBox!)).toBe(false)
      const buffers = (g: THREE.BufferGeometry) => [g.index!, ...Object.keys(attributes).map(k => g.getAttribute(k))]
      const reference = buffers(rebuilt)
      for (const geometry of [original, buildRockArchetypeGeometry(name, lod)]) {
        buffers(geometry).forEach(({ array }, i) => {
          const other = reference[i].array
          expect(array).not.toBe(other)
          expect(array.length).toBe(other.length)
          expect(array.every((v, j) => Object.is(v, other[j]))).toBe(true)
        })
      }
    }
  }
})
