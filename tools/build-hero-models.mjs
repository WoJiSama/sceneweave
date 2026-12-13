import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'

// GLTFExporter uses FileReader to assemble the two binary chunks from Blobs.
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) {
    void blob.arrayBuffer().then(result => {
      this.result = result
      this.onloadend?.()
    })
  }
}

const { PI, sin, cos } = Math
const tau = 2 * PI
const up = new THREE.Vector3(0, 1, 0)
const output = new URL('../public/assets/models/', import.meta.url)
const license = 'MIT'
const attribution = 'Sceneweave Original Procedural Low-Poly Hero Pack (replaceable with any CC0 .glb)'
const fantasy = ['fantasy-medieval']
const shared = ['fantasy-medieval', 'cyberpunk-industrial']

function finish(name, color, roughness, properties = {}) {
  return new THREE.MeshStandardMaterial({ name, color, roughness, ...properties })
}

const oak = finish('Honey oak', '#ac7245', 0.78)
const sapwood = finish('Pale oak', '#c18b56', 0.83)
const heartwood = finish('Smoked oak', '#915936', 0.84)
const endgrain = finish('Dark end grain', '#69432f', 0.91)
const walnut = finish('Oiled walnut', '#644034', 0.73)
const iron = finish('Blackened iron', '#373b40', 0.57, { metalness: 0.68 })
const brass = finish('Aged brass', '#b88d50', 0.49, { metalness: 0.71 })
const slate = finish('Warm slate', '#766e65', 0.95)
const limestone = finish('Sand-colored limestone', '#b5a18b', 0.94)
const sandstone = finish('Weathered sandstone', '#95816e', 0.97)
const linen = finish('Unbleached linen', '#ddccb0', 0.96)
const char = finish('Charcoal', '#332925', 0.97)
const ember = finish('Smoldering coal', '#9c3122', 0.88, { emissive: '#ff551a', emissiveIntensity: 1 })
const flame = finish('Tangerine flame', '#ed742a', 0.67, { emissive: '#ff691a', emissiveIntensity: 1.35 })
const flameCore = finish('Golden flame core', '#ffcb68', 0.65, { emissive: '#ffb22d', emissiveIntensity: 1.85 })
const bark = finish('Tree bark', '#674636', 0.99)
const barkLight = finish('Split bark', '#896145', 0.98)

function part(group, geometry, material, at = [0, 0, 0]) {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.set(...at)
  group.add(mesh)
  return mesh
}

function triangles(positions) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  return geometry
}

function chamferedBox(size, bevel) {
  const half = size.map(length => length / 2)
  const cut = Math.min(bevel, ...half.map(length => length * 0.65))
  const signs = [-1, 1]
  const point = (axis, sides) => half.map((length, index) => sides[index] * (index === axis ? length : length - cut))
  const positions = []
  const face = corners => {
    const [a, b, c] = corners.map(corner => new THREE.Vector3(...corner))
    if (b.sub(a).cross(c.sub(a)).dot(a) < 0) corners.reverse()
    for (let index = 1; index < corners.length - 1; index++) positions.push(...corners[0], ...corners[index], ...corners[index + 1])
  }
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  for (const axis of [0, 1, 2]) {
    const across = (axis + 1) % 3
    const along = (axis + 2) % 3
    const sides = (a, b, c) => {
      const result = [0, 0, 0]
      result[axis] = a
      result[across] = b
      result[along] = c
      return result
    }
    for (const side of signs) face(corners.map(([b, c]) => point(axis, sides(side, b, c))))
    for (const b of signs) {
      for (const c of signs) {
        const start = sides(-1, b, c)
        const end = sides(1, b, c)
        face([point(across, start), point(across, end), point(along, end), point(along, start)])
      }
    }
  }
  for (const x of signs) {
    for (const y of signs) {
      for (const z of signs) face([0, 1, 2].map(axis => point(axis, [x, y, z])))
    }
  }
  return triangles(positions)
}

function slab(group, size, at, material, bevel = 0.014) {
  return part(group, bevel ? chamferedBox(size, bevel) : new THREE.BoxGeometry(...size), material, at)
}

function orient(group, geometry, material, from, to) {
  const start = new THREE.Vector3(...from)
  const direction = new THREE.Vector3(...to).sub(start)
  const mesh = part(group, geometry, material, start.addScaledVector(direction, 0.5).toArray())
  mesh.quaternion.setFromUnitVectors(up, direction.normalize())
  return mesh
}

function timber(group, from, to, [width, depth], material, foot = 1) {
  const length = Math.hypot(...to.map((value, index) => value - from[index]))
  const geometry = chamferedBox([width, length, depth], Math.min(width, depth) * 0.13)
  if (foot !== 1) {
    const positions = geometry.getAttribute('position')
    for (let index = 0; index < positions.count; index++) {
      const y = positions.getY(index)
      const taper = THREE.MathUtils.lerp(foot, 1, y / length + 0.5)
      positions.setXYZ(index, positions.getX(index) * taper, y, positions.getZ(index) * taper)
    }
    geometry.computeVertexNormals()
  }
  return orient(group, geometry, material, from, to)
}

function pole(group, from, to, bottom, top, material, sides = 8) {
  const length = Math.hypot(...to.map((value, index) => value - from[index]))
  return orient(group, new THREE.CylinderGeometry(top, bottom, length, sides), material, from, to)
}

function turned(group, profile, at, material, sides = 16, start = 0, sweep = tau) {
  const geometry = new THREE.LatheGeometry(profile.map(pair => new THREE.Vector2(...pair)), sides, start, sweep)
  return part(group, geometry, material, at)
}

function ring(group, radius, thickness, at, material, sides = 16) {
  return part(group, new THREE.TorusGeometry(radius, thickness, 5, sides), material, at)
}

function extrude(points, depth, bevel = 0) {
  const shape = new THREE.Shape(points.map(pair => new THREE.Vector2(...pair)))
  return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1 })
}

function planSlab(group, outline, base, height, material, bevel) {
  const shape = extrude(outline.map(([x, z]) => [x, -z]), height - 2 * bevel, bevel).rotateX(-PI / 2)
  return part(group, shape, material, [0, base + bevel, 0])
}

function curvedPole(group, points, radius, material) {
  const curve = new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)))
  return part(group, new THREE.TubeGeometry(curve, points.length * 2, radius, 5, false), material)
}

function irregularSolid(geometry, scale, seed = 1) {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry
  const positions = flat.getAttribute('position')
  for (let index = 0; index < positions.count; index++) {
    const x = positions.getX(index)
    const y = positions.getY(index)
    const z = positions.getZ(index)
    const ripple = 1 + sin(x * 5 + y * 7 - z * 4 + seed) * 0.12
    positions.setXYZ(index, x * scale[0] * ripple, y * scale[1] * ripple, z * scale[2] * ripple)
  }
  flat.computeVertexNormals()
  return flat
}

function trestleTable(group) {
  const boards = [heartwood, oak, sapwood, oak, heartwood]
  for (const [index, material] of boards.entries()) {
    const z = (index - 2) * 0.168
    slab(group, [1.8 - index % 2 * 0.009, 0.076, 0.164], [0, 0.64, z], material, 0.009)
    slab(group, [0.31 + index * 0.042, 0.002, 0.005], [-0.3 + index * 0.115, 0.678, z + 0.033], index % 2 ? heartwood : oak, 0)
  }
  for (const z of [-0.32, 0.32]) slab(group, [1.58, 0.096, 0.062], [0, 0.566, z], walnut)
  for (const x of [-0.63, 0.63]) {
    slab(group, [0.218, 0.086, 0.68], [x, 0.565, 0], heartwood)
    for (const z of [-1, 1]) {
      timber(group, [x, 0.048, z * 0.323], [x, 0.545, z * 0.132], [0.118, 0.116], oak, 1.18)
      slab(group, [0.196, 0.054, 0.16], [x, 0.027, z * 0.337], walnut)
    }
    slab(group, [0.137, 0.097, 0.49], [x, 0.218, 0], heartwood)
    slab(group, [0.058, 0.12, 0.069], [x * 1.16, 0.231, 0], sapwood, 0.008)
  }
  slab(group, [1.55, 0.084, 0.096], [0, 0.216, 0], walnut)
  const ceramic = finish('Cream slipware', '#d3bd92', 0.52)
  const glaze = finish('Teal ceramic glaze', '#426d68', 0.47)
  const drink = finish('Dark amber ale', '#572f1a', 0.27)
  turned(group, [[0, 0], [0.064, 0], [0.087, 0.009], [0.094, 0.016], [0.09, 0.021], [0.055, 0.01], [0, 0.01]], [0.36, 0.678, -0.07], ceramic)
  turned(group, [[0, 0], [0.035, 0], [0.04, 0.012], [0.043, 0.074], [0.04, 0.08], [0.034, 0.075], [0.031, 0.012], [0, 0.012]], [0.6, 0.678, -0.13], glaze, 12)
  pole(group, [0.6, 0.739, -0.13], [0.6, 0.742, -0.13], 0.034, 0.034, drink, 12)
  ring(group, 0.024, 0.006, [0.653, 0.719, -0.13], glaze, 10)
}

function woodenBench(group) {
  slab(group, [1.5, 0.089, 0.38], [0, 0.4045, 0], oak, 0.019)
  for (const z of [-0.13, 0.126]) slab(group, [1.37, 0.003, 0.008], [0, 0.448, z], heartwood, 0)
  for (const x of [-0.517, 0.517]) {
    slab(group, [0.19, 0.08, 0.304], [x, 0.33, 0], walnut)
    for (const z of [-0.14, 0.14]) {
      timber(group, [x * 1.15, 0.009, z * 1.08], [x, 0.361, z * 0.65], [0.093, 0.081], heartwood, 0.66)
      pole(group, [x, 0.445, z * 0.58], [x, 0.451, z * 0.58], 0.015, 0.014, walnut)
    }
    slab(group, [0.104, 0.063, 0.295], [x * 1.09, 0.131, 0], walnut)
  }
  slab(group, [1.25, 0.066, 0.068], [0, 0.127, 0], oak)
}

function stool(group) {
  turned(group, [[0, 0.371], [0.132, 0.371], [0.156, 0.388], [0.174, 0.386], [0.191, 0.401],
    [0.201, 0.427], [0.192, 0.448], [0.166, 0.457], [0, 0.457]], [0, 0, 0], oak, 20)
  turned(group, [[0.181, 0.393], [0.187, 0.397], [0.192, 0.406]], [0, 0, 0], endgrain, 20)
  for (let index = 0; index < 4; index++) {
    const angle = PI / 4 + index * PI / 2
    const at = (radius, height) => [cos(angle) * radius, height, sin(angle) * radius]
    pole(group, at(0.225, 0), at(0.128, 0.383), 0.025, 0.039, heartwood, 8)
    pole(group, at(0.203, 0.081), at(0.194, 0.112), 0.036, 0.036, walnut, 8)
    pole(group, at(0.14, 0.455), at(0.14, 0.459), 0.014, 0.012, walnut, 8)
  }
  ring(group, 0.201, 0.014, [0, 0.101, 0], walnut).rotation.x = PI / 2
}

function bed(group) {
  const blanket = finish('Woven madder blanket', '#9f4b39', 0.97)
  const binding = finish('Warm woven binding', '#dc9d61', 0.98)
  const tick = finish('Mattress ticking', '#bda17f', 0.96)
  for (const x of [-0.411, 0.411]) {
    slab(group, [0.09, 0.17, 1.9], [x, 0.185, 0], walnut)
    for (const [z, height] of [[-0.946, 0.73], [0.946, 0.46]]) {
      slab(group, [0.086, height, 0.088], [x, height / 2, z], heartwood, 0.011)
      slab(group, [0.113, 0.088, 0.111], [x, 0.044, z], walnut)
      turned(group, [[0.048, 0], [0.048, 0.014], [0.026, 0.019], [0.038, 0.04], [0.022, 0.062], [0, 0.068]], [x, height - 0.006, z], oak, 10)
    }
  }
  const head = [[-0.384, 0.21], [-0.384, 0.617], [-0.273, 0.617], [-0.148, 0.705], [0, 0.731],
    [0.148, 0.705], [0.273, 0.617], [0.384, 0.617], [0.384, 0.21]]
  part(group, extrude(head, 0.043, 0.018), oak, [0, 0, -0.974])
  for (const x of [-0.245, 0, 0.245]) {
    const carved = slab(group, [0.076, 0.076, 0.012], [x, x ? 0.572 : 0.649, -0.918], walnut, 0.005)
    carved.rotation.z = PI / 4
  }
  slab(group, [0.815, 0.222, 0.074], [0, 0.229, 0.938], heartwood)
  slab(group, [0.839, 0.046, 0.092], [0, 0.361, 0.941], oak)
  slab(group, [0.8, 0.175, 1.822], [0, 0.314, 0], tick, 0.042)
  slab(group, [0.81, 0.076, 1.833], [0, 0.397, 0], linen, 0.028)
  slab(group, [0.818, 0.063, 1.04], [0, 0.429, 0.35], blanket, 0.023)
  for (const x of [-0.396, 0.396]) slab(group, [0.044, 0.124, 0.983], [x, 0.395, 0.354], blanket, 0.017)
  slab(group, [0.825, 0.049, 0.132], [0, 0.453, -0.138], blanket, 0.019)
  for (const z of [-0.171, -0.11, 0.769]) slab(group, [0.781, 0.008, 0.025], [0, z < 0 ? 0.479 : 0.462, z], binding, 0.003)
  for (const x of [-0.204, 0.204]) {
    slab(group, [0.366, 0.104, 0.303], [x, 0.466, -0.695], linen, 0.041).rotation.y = x * 0.28
    slab(group, [0.331, 0.011, 0.256], [x, 0.463, -0.695], tick, 0.004).rotation.y = x * 0.28
  }
}

function kitchenCounter(group) {
  slab(group, [1.58, 0.095, 0.53], [-0.067, 0.0475, 0], walnut)
  slab(group, [1.55, 0.74, 0.469], [-0.067, 0.441, -0.013], heartwood, 0.019)
  for (const x of [-0.774, -0.29, 0.196, 0.685]) slab(group, [0.087, 0.737, 0.079], [x, 0.456, 0.249], oak)
  for (const y of [0.158, 0.729]) slab(group, [1.566, 0.096, 0.086], [-0.043, y, 0.246], oak)
  for (const x of [-0.534, -0.046, 0.439]) {
    slab(group, [0.373, 0.449, 0.035], [x, 0.447, 0.232], walnut)
    slab(group, [0.296, 0.346, 0.024], [x, 0.447, 0.255], heartwood, 0.013)
    for (const offset of [-0.16, 0.16]) pole(group, [x, 0.447 + offset, 0.264], [x, 0.447 + offset, 0.273], 0.014, 0.012, brass)
  }
  for (const [index, z] of [-0.22, 0, 0.22].entries()) {
    slab(group, [1.72, 0.09, 0.215], [-0.068, 0.855, z], [heartwood, sapwood, oak][index], 0.009)
  }
  slab(group, [0.386, 0.059, 0.392], [0.833, 0.559, -0.064], oak, 0.013)
  for (const z of [-0.19, 0.064]) timber(group, [0.69, 0.334, z], [0.951, 0.538, z], [0.044, 0.056], walnut)
  for (const x of [-0.707, 0.576]) pole(group, [x, 0.149, 0.26], [x, 0.117, 0.348], 0.022, 0.019, iron)
  pole(group, [-0.742, 0.117, 0.348], [0.611, 0.117, 0.348], 0.022, 0.022, brass, 12)
}

function masonryStove(group) {
  const brick = finish('Firebrick', '#9b6850', 0.93)
  const soot = finish('Soot-darkened masonry', '#55453c', 0.96)
  slab(group, [1.17, 0.108, 0.838], [0, 0.054, 0], sandstone, 0.027)
  slab(group, [1.024, 0.062, 0.722], [0, 0.13, 0], soot, 0)
  slab(group, [0.958, 0.612, 0.123], [0, 0.461, -0.296], sandstone, 0)
  for (const x of [-0.434, 0.434]) slab(group, [0.218, 0.615, 0.651], [x, 0.454, -0.01], slate, 0)
  slab(group, [0.636, 0.209, 0.608], [0, 0.686, -0.047], soot, 0)

  const spring = 0.396
  const opening = 0.258
  const frame = [[-0.529, 0.16], [-opening, 0.16]]
  const archPoint = (angle, radius) => [cos(angle) * radius, spring + sin(angle) * radius]
  for (let index = 0; index <= 12; index++) frame.push(archPoint(PI - index * PI / 12, opening))
  frame.push([opening, 0.16], [0.529, 0.16], [0.529, 0.765], [-0.529, 0.765])
  part(group, extrude(frame, 0.117), soot, [0, 0, 0.238])
  for (let index = 0; index < 9; index++) {
    const left = index * PI / 9 + 0.013
    const right = (index + 1) * PI / 9 - 0.013
    const outer = index === 4 ? 0.37 : 0.348
    const stone = [archPoint(left, opening), archPoint(left, outer), archPoint(right, outer), archPoint(right, opening)]
    part(group, extrude(stone, 0.101, 0.005), [sandstone, limestone, brick][index % 3], [0, 0, 0.281])
  }
  for (const side of [-1, 1]) {
    for (let course = 0; course < 3; course++) {
      slab(group, [0.094, 0.073, 0.113], [side * 0.306, 0.202 + course * 0.079, 0.325], course === 1 ? brick : sandstone, 0.007)
    }
    for (const [index, y] of [0.218, 0.331, 0.444, 0.557, 0.67].entries()) {
      slab(group, [0.136 + index % 2 * 0.038, 0.104, 0.084], [side * (0.447 - index % 2 * 0.012), y, 0.359], index % 2 ? brick : sandstone, 0.008)
      slab(group, [0.036, 0.105, 0.286], [side * 0.543, y, index % 2 ? 0.016 : -0.107], index % 2 ? sandstone : slate, 0.008)
    }
    slab(group, [0.178, 0.076, 0.08], [side * 0.194, 0.721, 0.347], brick, 0.009)
  }
  slab(group, [1.105, 0.074, 0.761], [0, 0.786, 0], limestone, 0.019)
  turned(group, [[0.157, 0.808], [0.142, 0.841], [0.107, 0.881], [0.107, 1.088], [0.119, 1.102]], [0, 0, -0.14], iron, 12)
  slab(group, [0.349, 0.057, 0.315], [0, 1.088, -0.14], slate, 0.021)
  turned(group, [[0.119, 1.109], [0.118, 1.133], [0.085, 1.133], [0.081, 1.111]], [0, 0, -0.14], iron, 12)
  slab(group, [0.16, 0.02, 0.16], [0, 1.087, -0.14], soot, 0.008)
  hearthFire(group, [0, 0.162, 0.112], 0.53)
}

function barrel(group) {
  const staves = [[0.249, 0.029], [0.269, 0.109], [0.307, 0.284], [0.323, 0.454],
    [0.314, 0.623], [0.285, 0.789], [0.259, 0.873]]
  const body = [[0, 0.024], ...staves.map(([radius, y]) => [radius - 0.007, y]), [0.227, 0.873], [0.227, 0.827], [0, 0.827]]
  turned(group, body, [0, 0, 0], endgrain, 32)
  const planks = [oak, sapwood, heartwood, oak, heartwood]
  for (let index = 0; index < 16; index++) {
    const sweep = tau / 16
    turned(group, staves, [0, 0, 0], planks[index % planks.length], 2, index * sweep + 0.009, sweep - 0.018)
  }
  const patina = finish('Riveted barrel bands', '#494e4d', 0.6, { metalness: 0.72 })
  for (const [y, radius, height] of [[0.113, 0.278, 0.066], [0.451, 0.329, 0.061], [0.783, 0.292, 0.06]]) {
    turned(group, [[radius - 0.009, y - height / 2], [radius, y - height / 2 + 0.009],
      [radius, y + height / 2 - 0.009], [radius - 0.009, y + height / 2]], [0, 0, 0], iron, 32)
    for (let index = 0; index < 8; index++) {
      const angle = index * tau / 8 + 0.1
      const edge = [cos(angle) * radius, y, sin(angle) * radius]
      pole(group, edge, [cos(angle) * (radius + 0.006), y, sin(angle) * (radius + 0.006)], 0.011, 0.009, patina, 6)
    }
  }
  turned(group, [[0, 0.838], [0.236, 0.838], [0.237, 0.847], [0, 0.847]], [0, 0, 0], oak, 24)
  for (const z of [-0.141, -0.052, 0.041, 0.144]) {
    const length = 2 * Math.sqrt(0.233 ** 2 - z ** 2)
    slab(group, [length, 0.002, 0.004], [0, 0.848, z], endgrain, 0)
  }
  slab(group, [0.137, 0.026, 0.061], [0, 0.854, 0.019], walnut, 0.008)
  pole(group, [0.155, 0.846, -0.082], [0.155, 0.86, -0.082], 0.024, 0.019, heartwood, 9)
}

function crate(group) {
  slab(group, [0.75, 0.055, 0.562], [0, 0.029, 0], walnut)
  slab(group, [0.741, 0.063, 0.551], [0, 0.534, 0], endgrain)
  for (const z of [-0.276, 0.276]) {
    for (let index = 0; index < 5; index++) {
      slab(group, [0.147, 0.503, 0.041], [(index - 2) * 0.149, 0.288, z], [oak, heartwood, sapwood][index % 3], 0.005)
    }
    for (const y of [0.074, 0.512]) slab(group, [0.842, 0.083, 0.056], [0, y, z * 1.05], heartwood)
    const face = z * 1.148
    timber(group, [-0.342, 0.112, face], [0.342, 0.478, face], [0.066, 0.052], oak)
    timber(group, [0.342, 0.112, face], [-0.342, 0.478, face], [0.066, 0.052], z > 0 ? sapwood : oak)
    for (const x of [-0.377, 0.377]) {
      slab(group, [0.081, 0.557, 0.061], [x, 0.292, z * 1.07], sapwood, 0.009)
      for (const y of [0.086, 0.505]) {
        pole(group, [x, y, z * 1.175], [x, y, z * 1.202], 0.013, 0.011, iron, 6)
      }
    }
  }
  for (const x of [-0.378, 0.378]) {
    for (const [index, y] of [0.101, 0.217, 0.335].entries()) {
      slab(group, [0.045, 0.111, 0.585], [x, y, 0], [heartwood, oak, sapwood][index], 0.005)
    }
    for (const z of [-0.202, 0.202]) slab(group, [0.045, 0.133, 0.186], [x, 0.442, z], oak, 0.007)
    slab(group, [0.045, 0.054, 0.232], [x, 0.483, 0], oak, 0.007)
    for (const y of [0.063, 0.553]) slab(group, [0.074, 0.063, 0.634], [x, y, 0], heartwood)
  }
  for (let index = 0; index < 5; index++) {
    slab(group, [0.734, 0.047, 0.121], [0, 0.568, (index - 2) * 0.124], [heartwood, oak, sapwood][index % 3], 0.007)
  }
  const stamp = slab(group, [0.081, 0.003, 0.081], [0.188, 0.594, 0.095], endgrain, 0)
  stamp.rotation.y = PI / 4
  slab(group, [0.078, 0.002, 0.013], [0.188, 0.596, 0.095], sapwood, 0)
}

function lantern(group) {
  const amberGlass = finish('Amber lantern glass', '#dc843c', 0.36, {
    emissive: '#e77b2f', emissiveIntensity: 0.65, transparent: true, opacity: 0.66, depthWrite: false,
  })
  const copper = finish('Dark lantern bronze', '#715039', 0.54, { metalness: 0.64 })
  const x = 0.054
  turned(group, [[0, 0], [0.133, 0], [0.139, 0.012], [0.112, 0.029], [0.075, 0.034], [0.063, 0.058], [0, 0.062]], [-0.047, 0, 0], iron, 12)
  turned(group, [[0.047, 0.035], [0.047, 0.049], [0.026, 0.078], [0.016, 0.092], [0.016, 0.391],
    [0.025, 0.407], [0.022, 0.425], [0, 0.425]], [-0.085, 0, 0], iron, 10)
  for (const y of [0.1, 0.366]) turned(group, [[0.015, y], [0.021, y + 0.004], [0.021, y + 0.018], [0.015, y + 0.024]], [-0.085, 0, 0], brass, 10)
  curvedPole(group, [[-0.085, 0.387, 0], [-0.075, 0.475, 0], [-0.01, 0.503, 0], [0.06, 0.476, 0], [0.061, 0.447, 0]], 0.013, iron)
  curvedPole(group, [[-0.085, 0.301, 0], [-0.034, 0.346, 0], [-0.041, 0.391, 0], [-0.068, 0.402, 0]], 0.007, iron)
  ring(group, 0.024, 0.0048, [x, 0.43, 0], brass, 12)
  turned(group, [[0, 0.132], [0.048, 0.137], [0.072, 0.162], [0.072, 0.18], [0.061, 0.192], [0, 0.192]], [x, 0, 0], copper, 6)
  turned(group, [[0, 0.325], [0.083, 0.325], [0.087, 0.342], [0.064, 0.355], [0.041, 0.382], [0.018, 0.39], [0, 0.405]], [x, 0, 0], brass, 6)
  pole(group, [x, 0.171, 0], [x, 0.338, 0], 0.055, 0.061, amberGlass, 6)
  pole(group, [x, 0.182, 0], [x, 0.272, 0], 0.018, 0.012, flameCore, 8)
  for (let poleIndex = 0; poleIndex < 6; poleIndex++) {
    const angle = poleIndex * tau / 6
    const jamb = (radius, y) => [x + radius * sin(angle), y, radius * cos(angle)]
    pole(group, jamb(0.062, 0.175), jamb(0.071, 0.333), 0.007, 0.008, brass, 6)
  }
  for (const [y, radius] of [[0.187, 0.06], [0.31, 0.068]]) {
    turned(group, [[radius - 0.001, y], [radius + 0.005, y + 0.004], [radius + 0.004, y + 0.013],
      [radius, y + 0.016]], [x, 0, 0], copper, 6)
  }
}

function facetedTaper(group, profile, base, tip, material, sides, phase) {
  const levels = profile.map(([y, radiusX, radiusZ, x, z, scallop]) => Array.from({ length: sides }, (_, index) => {
    const angle = phase + index * tau / sides
    const irregularity = 1 + (index % 2 ? -0.09 : 0.09) + 0.055 * sin(angle * 3 + phase)
    const rim = scallop * (sin(angle * 2) + (index % 2 ? 0.31 : -0.45))
    return [x + cos(angle) * radiusX * irregularity, y + rim, z + sin(angle) * radiusZ * irregularity]
  }))
  const positions = []
  for (let index = 0; index < sides; index++) {
    const next = (index + 1) % sides
    positions.push(...base, ...levels[0][index], ...levels[0][next])
    for (let level = 1; level < levels.length; level++) {
      const lower = levels[level - 1]
      const upper = levels[level]
      positions.push(...lower[index], ...upper[index], ...upper[next], ...lower[index], ...upper[next], ...lower[next])
    }
    positions.push(...levels.at(-1)[index], ...tip, ...levels.at(-1)[next])
  }
  return part(group, triangles(positions), material)
}

function pineTree(group) {
  const greens = [
    finish('Pine shadow', '#395748', 0.96), finish('Blue spruce green', '#496954', 0.95),
    finish('Sage pine needles', '#597760', 0.96), finish('Young pine needles', '#6c8766', 0.94),
  ]
  pole(group, [0, 0, 0], [0.036, 2.82, 0.018], 0.194, 0.119, bark, 9)
  for (let index = 0; index < 5; index++) {
    const angle = index * tau / 5 + 0.1
    pole(group, [cos(angle) * 0.357, 0.035, sin(angle) * 0.357], [0, 0.396, 0], 0.041, 0.068, index % 2 ? bark : barkLight, 5)
  }
  const tiers = [
    { y: 0.79, height: 2.04, radius: 1.19, x: -0.04, z: 0.03 },
    { y: 1.63, height: 1.98, radius: 0.97, x: 0.07, z: 0.01 },
    { y: 2.51, height: 1.93, radius: 0.758, x: 0.015, z: -0.07 },
    { y: 3.38, height: 1.86, radius: 0.553, x: -0.06, z: 0.004 },
  ]
  for (const [index, { y, height, radius, x, z }] of tiers.entries()) {
    facetedTaper(group, [
      [y, radius * 0.79, radius * 0.77, x, z, 0.077],
      [y + height * 0.1, radius, radius * 0.98, x, z, 0.114],
      [y + height * 0.42, radius * 0.57, radius * 0.59, x + 0.024, z - 0.044, 0.078],
      [y + height * 0.75, radius * 0.265, radius * 0.252, x + 0.011, z + 0.017, 0.044],
    ], [x, y - 0.022, z], [x + 0.111, y + height, z - 0.031], greens[index], 12, index * 0.29)
  }
}

function broadleafTree(group) {
  const greens = ['#527047', '#648151', '#758d59', '#587756', '#7c905f']
    .map((color, index) => finish(`Broadleaf canopy ${index + 1}`, color, 0.96))
  const base = [0, 0, 0]
  const knot = [-0.108, 1.5, 0.04]
  const fork = [0.15, 2.72, -0.1]
  pole(group, base, knot, 0.31, 0.218, bark, 9)
  pole(group, knot, fork, 0.226, 0.165, bark, 9)
  pole(group, fork, [0.43, 4.2, 0.03], 0.169, 0.072, bark, 8)
  for (let index = 0; index < 6; index++) {
    const angle = index * tau / 6 + 0.16
    const length = 0.58 + 0.11 * sin(index * 2.71)
    pole(group, [cos(angle) * length, 0.037, sin(angle) * length], [-0.04, 0.72, 0.01], 0.024, 0.125, index % 3 ? bark : barkLight, 6)
  }
  const branches = [
    [knot, [-0.75, 2.77, 0.28], [-1.04, 3.69, 0.452]],
    [fork, [0.69, 3.23, 0.42], [1.21, 4.0, 0.6]],
    [fork, [-0.38, 3.25, -0.59], [-0.78, 3.91, -0.895]],
    [fork, [0.43, 3.37, -0.55], [0.43, 4.23, -0.86]],
  ]
  for (const [start, joint, end] of branches) {
    pole(group, start, joint, 0.142, 0.088, bark, 7)
    pole(group, joint, end, 0.095, 0.043, bark, 6)
  }
  const crowns = [
    [[-0.92, 3.87, 0.48], [1.09, 1.1, 1.02]], [[0.94, 4.12, 0.51], [1.09, 1.03, 0.95]],
    [[0.16, 4.61, 0.31], [1.25, 1.18, 0.99]], [[-0.73, 4.05, -0.73], [1.04, 0.99, 1.09]],
    [[0.64, 4.45, -0.712], [1.02, 1.04, 1.09]],
  ]
  for (const [index, [at, size]] of crowns.entries()) {
    const shape = irregularSolid(new THREE.IcosahedronGeometry(1, 1), size, index * 2.41)
    part(group, shape, greens[index], at).rotation.set(index * 0.11, index * 0.4, 0.13 + index * 0.115)
  }
}

function sheet(group, rows, material) {
  const positions = []
  for (let row = 1; row < rows.length; row++) {
    const previous = rows[row - 1]
    const current = rows[row]
    for (let index = 1; index < current.length; index++) {
      positions.push(...previous[index - 1], ...current[index - 1], ...current[index], ...previous[index - 1], ...current[index], ...previous[index])
    }
  }
  return part(group, triangles(positions), material)
}

function tent(group) {
  const awning = finish('Heavy flax canvas', '#c3a06a', 1, { side: THREE.DoubleSide })
  const shaded = finish('Ochre tent canvas', '#aa8254', 0.98, { side: THREE.DoubleSide })
  const trim = finish('Double-stitched canvas seams', '#e0be82', 0.98)
  const rope = finish('Hemp guy line', '#ad956d', 1)
  const groundsheet = finish('Olive groundsheet', '#786c4f', 0.98)
  const zPositions = [-0.755, -0.382, 0, 0.381, 0.755]
  slab(group, [1.843, 0.026, 1.388], [0, 0.013, -0.039], groundsheet, 0.01)
  for (const side of [-1, 1]) {
    const roof = [
      zPositions.map((z, index) => [0, 1.398 - sin(index * PI / 4) * 0.043, z]),
      zPositions.map((z, index) => [side * (0.475 + sin(index) * 0.013), 0.748 + cos(index * 1.2) * 0.024, z]),
      zPositions.map((z, index) => [side * (0.958 + sin(index * 2) * 0.031), 0.055 + (index % 2) * 0.036, z]),
    ]
    sheet(group, roof, side < 0 ? shaded : awning)
    for (let index = 0; index < zPositions.length; index++) {
      const seam = roof.map(row => row[index].map((value, axis) => value + (axis === 1 ? 0.006 : 0)))
      pole(group, seam[0], seam[1], 0.009, 0.009, trim, 5)
      pole(group, seam[1], seam[2], 0.009, 0.009, trim, 5)
    }
    for (const z of [-0.7, 0.677]) {
      const stake = [side * 1.156, 0.043, z * 1.19]
      pole(group, [stake[0] * 1.044, 0.007, stake[2] * 1.018], stake, 0.014, 0.02, heartwood, 6)
      pole(group, [side * 0.6, 0.596, z], stake, 0.008, 0.008, rope, 5)
      pole(group, [side * 0.89, 0.025, z], [0, 1.387, z], 0.025, 0.019, heartwood, 6)
    }
    const flap = [[0, 1.38, 0.757], [side * 0.959, 0.055, 0.757], [side * (side < 0 ? 0.514 : 0.393), 0.046, 0.773]]
    part(group, triangles(flap.flat()), side < 0 ? awning : shaded)
    const roll = flap[2].map((value, axis) => value + (axis === 2 ? 0.01 : 0))
    pole(group, roll, [side * 0.038, 1.352, 0.777], 0.034, 0.026, side < 0 ? trim : awning, 9)
    for (const t of [0.18, 0.73]) {
      const buckle = roll.map((value, axis) => THREE.MathUtils.lerp(value, [side * 0.038, 1.352, 0.777][axis], t))
      const end = [buckle[0] - side * 0.009, buckle[1] + 0.028, buckle[2]]
      pole(group, buckle, end, 0.037, 0.035, rope, 8)
    }
  }
  part(group, triangles([-0.954, 0.054, -0.753, 0, 1.394, -0.753, 0.954, 0.054, -0.753]), shaded)
  pole(group, [0, 1.375, -0.823], [0, 1.375, 0.84], 0.026, 0.026, oak, 7)
}

function hearthFire(group, at, scale) {
  const fire = new THREE.Group()
  fire.position.set(...at)
  fire.scale.setScalar(scale)
  group.add(fire)
  for (const [start, end] of [
    [[-0.322, 0.064, 0.197], [0.321, 0.116, -0.197]],
    [[0.317, 0.143, 0.219], [-0.314, 0.148, -0.206]],
  ]) {
    pole(fire, start, end, 0.074, 0.062, char, 8)
    const cut = start.map((value, index) => value - (end[index] - value) * 0.019)
    pole(fire, cut, start, 0.06, 0.059, heartwood, 8)
    const heart = cut.map((value, index) => value - (end[index] - value) * 0.006)
    pole(fire, heart, cut, 0.027, 0.029, char, 7)
  }
  for (let index = 0; index < 10; index++) {
    const angle = index * 2.399963
    const r = 0.09 + (index % 4) * 0.063
    const radius = 0.045 + index % 3 * 0.014
    part(fire, new THREE.OctahedronGeometry(radius, 0), index % 3 ? ember : flame,
      [cos(angle) * r, 0.044 + sin(angle) * 0.014, sin(angle) * r * 0.84]).scale.y = 0.55
  }
  facetedTaper(fire, [[0.151, 0.078, 0.056, -0.014, 0, 0.006], [0.238, 0.158, 0.119, -0.022, 0, 0.03],
    [0.351, 0.108, 0.083, 0.028, -0.006, 0.032], [0.463, 0.048, 0.044, 0.076, -0.032, 0.025]],
  [0, 0.135, 0], [0.024, 0.625, -0.054], flame, 8, 0.22)
  facetedTaper(fire, [[0.146, 0.062, 0.054, 0.025, 0.059, 0.006], [0.229, 0.11, 0.075, 0.003, 0.092, 0.018],
    [0.304, 0.052, 0.042, -0.041, 0.101, 0.014], [0.372, 0.023, 0.025, -0.047, 0.09, 0.009]],
  [0.026, 0.14, 0.07], [-0.014, 0.446, 0.083], flameCore, 7, 0.95)
  facetedTaper(fire, [[0.138, 0.048, 0.058, -0.143, -0.024, 0.009], [0.202, 0.078, 0.048, -0.163, -0.018, 0.019],
    [0.286, 0.038, 0.024, -0.208, -0.038, 0.011]], [-0.13, 0.121, -0.023], [-0.176, 0.398, -0.06], flame, 7, 0.1)
}

function campfire(group) {
  const ash = finish('Ash bed', '#5c4b3d', 0.99)
  turned(group, [[0, 0], [0.411, 0], [0.437, 0.017], [0.286, 0.04], [0, 0.042]], [0, 0, 0], ash, 15)
  for (let index = 0; index < 11; index++) {
    const angle = index * tau / 11
    const size = 0.103 + 0.028 * cos(index * 2.44)
    const rock = irregularSolid(new THREE.DodecahedronGeometry(1, 0), [size * 1.18, size * 0.83, size * 1.2], 0.87 * index)
    part(group, rock, [slate, sandstone, limestone][index % 3], [cos(angle) * 0.418, size * 0.75, sin(angle) * 0.419])
      .rotation.set(sin(angle) * 0.3, angle, cos(angle) * 0.25)
  }
  hearthFire(group, [0, 0.038, 0], 1)
}

function sarcophagus(group) {
  const recess = finish('Recessed sandstone', '#7b6557', 0.96)
  const relief = finish('Worn sandstone relief', '#c8ae8f', 0.95)
  const outline = [[-0.345, -0.987], [0.345, -0.987], [0.438, -0.796], [0.433, -0.381],
    [0.326, 0.76], [0.246, 0.983], [-0.246, 0.983], [-0.326, 0.76], [-0.433, -0.381], [-0.438, -0.796]]
  const scaled = (width, depth) => outline.map(([x, z]) => [x * width, z * depth])
  planSlab(group, scaled(1.07, 1.061), 0, 0.112, sandstone, 0.031)
  planSlab(group, scaled(1.002, 1.022), 0.112, 0.099, limestone, 0.024)
  planSlab(group, scaled(0.944, 1), 0.21, 0.415, sandstone, 0.037)
  planSlab(group, scaled(1.01, 1.014), 0.608, 0.054, recess, 0.013)
  planSlab(group, scaled(1.018, 1.023), 0.652, 0.101, limestone, 0.028)
  planSlab(group, scaled(0.87, 0.928), 0.742, 0.056, sandstone, 0.018)
  planSlab(group, scaled(0.755, 0.874), 0.783, 0.027, recess, 0.008)
  for (const side of [-1, 1]) {
    for (const [z, x] of [[-0.703, 0.449], [-0.334, 0.435], [0.042, 0.403], [0.423, 0.372]]) {
      const carving = slab(group, [0.035, 0.214, 0.136], [side * x, 0.426, z], limestone, 0.011)
      carving.rotation.y = side * 0.08
      slab(group, [0.046, 0.034, 0.094], [side * x, 0.535, z], relief, 0.008)
    }
  }
  const rim = scaled(0.85, 0.922)
  for (let index = 0; index < rim.length; index++) {
    const [x, z] = rim[index]
    const [nextX, nextZ] = rim[(index + 1) % rim.length]
    pole(group, [x, 0.81, z], [nextX, 0.81, nextZ], 0.016, 0.016, limestone, 5)
  }
  slab(group, [0.15, 0.036, 1.021], [0, 0.826, -0.088], relief, 0.013)
  slab(group, [0.518, 0.035, 0.14], [0, 0.83, -0.318], relief, 0.013)
  for (const [x, z] of [[0, 0.422], [0, -0.602], [-0.234, -0.318], [0.234, -0.318]]) {
    slab(group, [0.14, 0.039, 0.14], [x, 0.828, z], relief, 0.01).rotation.y = PI / 4
  }
  slab(group, [0.104, 0.017, 0.104], [0, 0.853, -0.318], sandstone, 0.007).rotation.y = PI / 4
}

function flutedColumn(group, x, z) {
  const shape = []
  for (let index = 0; index < 24; index++) {
    const angle = index * tau / 24
    const radius = index % 3 === 1 ? 0.062 : 0.078
    shape.push([x + cos(angle) * radius, z + sin(angle) * radius])
  }
  planSlab(group, shape, 0.301, 0.498, limestone, 0.004)
  for (const base of [0.262, 0.788]) {
    turned(group, [[0.078, base], [0.102, base + 0.009], [0.103, base + 0.033], [0.079, base + 0.048]], [x, 0, z], limestone, 12)
  }
  slab(group, [0.215, 0.046, 0.224], [x, 0.253, z], sandstone)
  slab(group, [0.204, 0.042, 0.212], [x, 0.835, z], sandstone)
}

function stoneAltar(group) {
  const velvet = finish('Madder-red ceremonial cloth', '#984244', 0.98, { side: THREE.DoubleSide })
  const gold = finish('Flax-gold embroidery', '#dab16d', 0.92)
  slab(group, [1.45, 0.104, 0.88], [0, 0.052, 0], slate, 0.023)
  slab(group, [1.36, 0.088, 0.788], [0, 0.145, 0], sandstone, 0.022)
  slab(group, [1.28, 0.071, 0.706], [0, 0.224, -0.014], limestone, 0.016)
  slab(group, [1.17, 0.578, 0.569], [0, 0.544, -0.064], sandstone, 0.022)
  slab(group, [0.755, 0.397, 0.044], [0, 0.548, 0.233], slate, 0.013)
  slab(group, [0.56, 0.269, 0.023], [0, 0.548, 0.257], sandstone, 0.015)
  for (const x of [-0.485, 0.485]) flutedColumn(group, x, 0.252)
  slab(group, [1.3, 0.069, 0.712], [0, 0.877, 0], sandstone, 0.021)
  slab(group, [1.42, 0.143, 0.838], [0, 0.978, 0], limestone, 0.034)
  const fold = [[-0.44, 0.868, 0.19], [-0.439, 1.023, 0.194], [-0.387, 1.059, 0.192],
    [0, 1.059, 0.187], [0.378, 1.062, 0.194], [0.433, 1.028, 0.198], [0.437, 0.86, 0.19],
    [0.451, 0.674, 0.178], [0.455, 0.524, 0.173]]
  const rows = fold.map(([z, y, edge], index) => [-1, -0.52, 0, 0.57, 1].map((offset, pleat) => [
    edge * offset, y + (index < 5 ? 0.004 : 0.014) * sin(pleat * 2), z + 0.007 * cos(pleat * 2),
  ]))
  sheet(group, rows, velvet)
  for (const edge of [0, 4]) {
    for (let index = 1; index < rows.length; index++) pole(group, rows[index - 1][edge], rows[index][edge], 0.007, 0.007, gold, 5)
  }
  for (let index = 1; index < rows.at(-1).length; index++) {
    pole(group, rows.at(-1)[index - 1], rows.at(-1)[index], 0.009, 0.009, gold, 5)
  }
  const medallion = [[0, 0.786, 0.453], [0.077, 0.711, 0.459], [0, 0.623, 0.464], [-0.077, 0.711, 0.46]]
  for (let index = 0; index < medallion.length; index++) {
    pole(group, medallion[index], medallion[(index + 1) % medallion.length], 0.007, 0.007, gold, 5)
  }
  pole(group, [0, 0.679, 0.462], [0, 0.737, 0.458], 0.012, 0.006, gold, 6)
}

function watchTable(group) {
  const shell = finish('Graphite powder-coated steel', '#434f5a', 0.65, { metalness: 0.59 })
  const deck = finish('Blue steel decking', '#526a74', 0.52, { metalness: 0.47 })
  const casing = finish('Monitor graphite casing', '#1f2c34', 0.74)
  const edge = finish('Anodized metal edges', '#7b979e', 0.42, { metalness: 0.62 })
  const accent = finish('Safety-orange ferrules', '#db8949', 0.62, { metalness: 0.31 })
  const screen = finish('Polarized display glass', '#1c414c', 0.28, { emissive: '#122f48', emissiveIntensity: 0.72 })
  const cyan = finish('Cyan display luminescence', '#54cdd0', 0.5, { emissive: '#32ced8', emissiveIntensity: 1.12 })
  const blue = finish('Periwinkle display luminescence', '#7396ed', 0.51, { emissive: '#426fee', emissiveIntensity: 1.3 })
  for (const x of [-0.478, 0.478]) {
    slab(group, [0.142, 0.056, 0.597], [x, 0.029, 0], shell)
    for (const z of [-0.229, 0.229]) {
      timber(group, [x, 0.051, z], [x * 0.856, 0.602, z * 0.754], [0.073, 0.078], shell, 0.87)
      slab(group, [0.111, 0.04, 0.099], [x, 0.082, z], accent, 0.008)
    }
    timber(group, [x, 0.122, -0.216], [x * 0.89, 0.536, 0.175], [0.034, 0.041], deck)
  }
  slab(group, [0.944, 0.081, 0.095], [0, 0.185, -0.211], shell)
  slab(group, [0.722, 0.054, 0.217], [0, 0.271, -0.155], deck)
  slab(group, [0.674, 0.073, 0.178], [0, 0.583, -0.168], casing, 0.01)
  slab(group, [1.189, 0.098, 0.622], [0, 0.653, 0.008], shell, 0.023)
  slab(group, [1.144, 0.034, 0.586], [0, 0.716, 0.008], deck, 0.012)
  for (const x of [-0.415, 0.415]) {
    slab(group, [0.243, 0.013, 0.015], [x, 0.687, 0.314], edge, 0.003)
    slab(group, [0.049, 0.012, 0.02], [x * 1.17, 0.687, 0.316], cyan, 0.003)
  }
  for (const side of [-1, 1]) {
    const x = side * 0.263
    slab(group, [0.179, 0.027, 0.16], [x, 0.743, -0.19], casing, 0.01)
    timber(group, [x, 0.743, -0.194], [x, 0.886, -0.235], [0.048, 0.042], shell)
    const panel = new THREE.Group()
    panel.position.set(x, 0.98 + side * 0.017, -0.164)
    panel.rotation.set(-0.14, side * -0.24, side * 0.026)
    group.add(panel)
    slab(panel, [0.467, 0.272, 0.057], [0, 0, 0], casing, 0.016)
    slab(panel, [0.419, 0.225, 0.013], [0, 0.007, 0.034], screen, 0.005)
    const glow = side < 0 ? cyan : blue
    slab(panel, [0.385, 0.012, 0.002], [0, 0.093, 0.042], glow, 0)
    for (let row = 0; row < 3; row++) {
      slab(panel, [0.079 + row * 0.017, 0.008, 0.004], [-0.139 + row * 0.009, 0.054 - row * 0.029, 0.042], glow, 0)
    }
    const waveform = [[-0.035, -0.058], [0.031, -0.043], [0.054, 0.04], [0.082, -0.046], [0.129, 0.019], [0.184, 0.017]]
    for (let index = 1; index < waveform.length; index++) {
      pole(panel, [...waveform[index - 1], 0.043], [...waveform[index], 0.043], 0.003, 0.003, glow, 5)
    }
    slab(panel, [0.028, 0.008, 0.004], [0.17, -0.108, 0.038], accent, 0.002)
  }
  const keyboard = new THREE.Group()
  keyboard.position.set(0.075, 0.748, 0.139)
  keyboard.rotation.x = 0.05
  group.add(keyboard)
  slab(keyboard, [0.514, 0.028, 0.174], [0, 0, 0], casing, 0.008)
  for (let row = 0; row < 3; row++) {
    for (let key = 0; key < 9; key++) {
      slab(keyboard, [0.038, 0.008, 0.025], [(key - 4) * 0.049 + row * 0.008, 0.019, row * 0.035 - 0.047], key === 8 ? cyan : edge, 0)
    }
  }
  slab(keyboard, [0.173, 0.007, 0.022], [0, 0.017, 0.06], edge, 0)
  slab(group, [0.122, 0.022, 0.099], [-0.378, 0.751, 0.128], casing, 0.01)
  slab(group, [0.07, 0.007, 0.03], [-0.378, 0.766, 0.113], accent, 0.003)
}

const recipes = [
  ['trestle-table', trestleTable, fantasy, 1800, 850, 760],
  ['wooden-bench', woodenBench, fantasy, 1500, 380, 450],
  ['stool', stool, fantasy, 400, 400, 460],
  ['bed', bed, fantasy, 950, 2050, 800],
  ['counter-kitchen', kitchenCounter, fantasy, 1800, 650, 900],
  ['stove-masonry', masonryStove, fantasy, 1200, 850, 1100],
  ['barrel', barrel, shared, 650, 650, 900],
  ['crate', crate, shared, 850, 650, 620],
  ['lantern', lantern, shared, 270, 270, 470],
  ['pine-tree', pineTree, fantasy, 2300, 2200, 5200],
  ['broadleaf-tree', broadleafTree, fantasy, 3500, 3200, 5600],
  ['tent', tent, fantasy, 2200, 1700, 1450],
  ['campfire', campfire, fantasy, 1050, 1000, 660],
  ['sarcophagus', sarcophagus, fantasy, 970, 2180, 870],
  ['stone-altar', stoneAltar, fantasy, 1450, 880, 1050],
  // The dual-screen console would replace the medieval pack's wooden writing desk.
  ['watch-table', watchTable, ['cyberpunk-industrial'], 1340, 720, 1220],
]

function buildScene(source, category, sizeMm, licenseText) {
  source.updateMatrixWorld(true)
  const bounds = new THREE.Box3().setFromObject(source, true)
  const center = bounds.getCenter(new THREE.Vector3())
  const span = bounds.getSize(new THREE.Vector3())
  const fit = new THREE.Matrix4().makeScale(sizeMm.width / 1000 / span.x, sizeMm.height / 1000 / span.y, sizeMm.depth / 1000 / span.z)
  const ground = new THREE.Matrix4().makeTranslation(-center.x, -bounds.min.y, -center.z)
  fit.multiply(ground)
  // Bake the fit and merge by finish to keep repeated props inexpensive to draw.
  const byMaterial = new Map()
  source.traverse(mesh => {
    if (!(mesh instanceof THREE.Mesh)) return
    const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()
    geometry.deleteAttribute('uv')
    geometry.applyMatrix4(fit.clone().multiply(mesh.matrixWorld))
    if (!byMaterial.has(mesh.material)) byMaterial.set(mesh.material, [])
    byMaterial.get(mesh.material).push(geometry)
  })
  const scene = new THREE.Scene()
  scene.name = `hero-${category}`
  scene.userData = { license, attribution, licenseText }
  for (const [material, geometries] of byMaterial) {
    const mesh = part(scene, mergeVertices(mergeGeometries(geometries), 1e-6), material)
    mesh.name = material.name
  }
  return scene
}

await mkdir(output, { recursive: true })
const licenseText = (await readFile(new URL('../LICENSE', import.meta.url), 'utf8')).replaceAll('\r\n', '\n').trim()
const copyright = licenseText.split('\n').find(line => line.startsWith('Copyright (c)'))
const exporter = new GLTFExporter()
const models = []
let totalBytes = 0
for (const [category, recipe, packIds, width, depth, height] of recipes) {
  const file = category + '.glb'
  const defaultSizeMm = { width, depth, height }
  const mesh = new THREE.Group()
  recipe(mesh)
  const scene = buildScene(mesh, category, defaultSizeMm, licenseText)
  const binary = await exporter.parseAsync(scene, { binary: true, copyright })
  if (!(binary instanceof ArrayBuffer)) throw new Error(`Binary export failed for ${file}`)
  await writeFile(new URL(file, output), new Uint8Array(binary))
  models.push({ id: `hero-${category}`, category, file, packIds, license, defaultSizeMm })
  totalBytes += binary.byteLength
  console.log(`${file.padEnd(22)} ${binary.byteLength.toLocaleString('en-US').padStart(7)} bytes`)
}
await writeFile(new URL('manifest.json', output), JSON.stringify({ format: 'sceneweave-hero-models', schemaVersion: 1, license, attribution, models }, null, 2) + '\n')
console.log(`Wrote ${models.length} original MIT hero models (${totalBytes.toLocaleString('en-US')} bytes) and manifest.json`)
