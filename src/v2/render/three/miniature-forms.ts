import * as THREE from 'three'
import type { TokenForm } from '@sceneweave/core'
import { shellSurfacePoint } from '@sceneweave/core'

function surface(points: number[], indices: number[]) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export function shellGeometry(form: TokenForm) {
  const sections = form.sections!, across = 24, stride = across + 1, layer = sections.length * stride
  const points: number[] = [], uv: number[] = [], indices: number[] = []
  const first = sections[0][0], length = sections[sections.length - 1][0] - first
  for (const inner of [false, true]) for (const [j, section] of sections.entries()) {
    for (let i = 0; i <= across; i++) {
      const [x,y,z] = shellSurfacePoint(section,i / across * 2 - 1)
      points.push(x, y - (inner ? 0.16 : 0), z)
      uv.push(i / across, (section[0] - first) / length)
      if (i === across || j === sections.length - 1) continue
      const a = (inner ? layer : 0) + j * stride + i, b = a + 1, c = a + stride, d = c + 1
      if (inner) indices.push(a,b,c, b,d,c)
      else indices.push(a,c,b, b,c,d)
    }
  }
  const closeEdge = (a: number, b: number) => indices.push(b, a, a + layer, b, a + layer, b + layer)
  for (let i = 0; i < across; i++) {
    closeEdge(i + 1, i)
    closeEdge(layer - stride + i, layer - stride + i + 1)
  }
  for (let j = 0; j < sections.length - 1; j++) {
    closeEdge(j * stride, (j + 1) * stride)
    closeEdge((j + 1) * stride + across, j * stride + across)
  }
  const geometry = surface(points, indices)
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  return geometry
}

// Bevel a drawn silhouette and crown its face. Changing the outline also changes its edge highlights.
export function reliefGeometry(form: TokenForm) {
  const outline = form.outline!.map(([x, y]) => new THREE.Vector2(x / 100, y / 100))
  if (THREE.ShapeUtils.isClockWise(outline)) outline.reverse()
  const count = outline.length, points: number[] = [], indices: number[] = []
  for (const [size, z] of [[0.84, -0.95], [1, -0.22], [0.99, 0.27], [0.81, 0.7], [0.4, 0.97]]) {
    for (const p of outline) points.push(p.x * size, p.y * size, z)
  }
  for (let row = 0; row < 4; row++) for (let i = 0; i < count; i++) {
    const a = row * count + i, b = row * count + (i + 1) % count
    indices.push(a, b, a + count, b, b + count, a + count)
  }
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outline, [])) {
    indices.push(c, b, a, 4 * count + a, 4 * count + b, 4 * count + c)
  }
  return surface(points, indices)
}

// Transport the cross-section along the path to avoid twisting around near-vertical tangents.
export function sweepGeometry(form: TokenForm) {
  const path = form.path!, widths = form.widths!, [width, height, depth] = form.radii
  const curve = new THREE.CatmullRomCurve3(path.map(p => new THREE.Vector3(...p)))
  const steps = (path.length - 1) * 5, sides = 12, points: number[] = [], indices: number[] = []
  let normal = new THREE.Vector3(1, 0, 0)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, center = curve.getPoint(t), tangent = curve.getTangent(t)
    if (Math.abs(normal.dot(tangent)) > 0.98) normal = new THREE.Vector3(0, 1, 0)
    normal.addScaledVector(tangent, -normal.dot(tangent)).normalize()
    const binormal = new THREE.Vector3().crossVectors(tangent, normal).normalize()
    const j = Math.min(path.length - 2, Math.floor(i / 5))
    const radius = THREE.MathUtils.lerp(widths[j], widths[j + 1], i / 5 - j) / 100
    for (let s = 0; s < sides; s++) {
      const angle = Math.PI * 2 * s / sides
      const v = center.clone().addScaledVector(normal, width * radius * Math.cos(angle)).addScaledVector(binormal, depth * radius * Math.sin(angle))
      points.push(v.x / width, v.y / height, v.z / depth)
      if (i < steps) {
        const a = i * sides + s, b = i * sides + (s + 1) % sides
        indices.push(a, b, a + sides, b, b + sides, a + sides)
      }
    }
  }
  for (let s = 1; s < sides - 1; s++) indices.push(0, s + 1, s, steps * sides, steps * sides + s, steps * sides + s + 1)
  return surface(points, indices)
}

// Each ring can open at the front. An inner wall and stitched edges give even a thin cloak thickness.
export function loftGeometry(form: TokenForm) {
  const rings = form.rings!, segments = 48, stride = segments + 1, points: number[] = [], indices: number[] = []
  const uv: number[] = []
  const height = rings.at(-1)![0] - rings[0][0], layer = stride * rings.length
  const pleat = form.pleat ?? 0
  for (let inside = 0; inside <= 1; inside++) for (const [j, [y, rx, rz, offset, gap]] of rings.entries()) {
    const fall = (rings.at(-1)![0] - y) / height, start = THREE.MathUtils.degToRad(gap / 2)
    for (let i = 0; i <= segments; i++) {
      const a = start + (Math.PI * 2 - 2 * start) * i / segments
      const folds = (0.25 + fall * 0.75) * pleat * (Math.cos(9 * a + 1.25 * fall) + 0.36 * Math.sin(5 * a - fall))
      const r = (inside ? 0.94 : 1) * (1 + folds)
      points.push(rx / 100 * r * Math.sin(a), y / 100 + pleat * fall ** 3 * (Math.sin(5 * a) + 0.6 * Math.cos(9 * a)),
        offset / 100 + rz / 100 * r * Math.cos(a))
      uv.push(i / segments, 1 - fall)
      if (i === segments || j === rings.length - 1) continue
      const a0 = inside * layer + j * stride + i, b = a0 + 1, c = a0 + stride, d = c + 1
      if (inside) indices.push(a0, c, b, b, c, d)
      else indices.push(a0, b, c, b, d, c)
    }
  }
  for (let i = 0; i < segments; i++) {
    const top = layer - stride + i
    indices.push(i, layer + i, i + 1, i + 1, layer + i, layer + i + 1)
    indices.push(top, top + 1, layer + top, top + 1, layer + top + 1, layer + top)
  }
  for (let j = 0; j < rings.length - 1; j++) for (const edge of [0, segments]) {
    if (rings[j][4] === 0 && rings[j + 1][4] === 0) continue
    const a = j * stride + edge, b = a + stride
    if (edge === 0) indices.push(a, b, layer + a, b, layer + b, layer + a)
    else indices.push(a, layer + a, b, b, layer + a, layer + b)
  }
  const geometry = surface(points, indices)
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  const normals = geometry.getAttribute('normal')
  const left = new THREE.Vector3(), right = new THREE.Vector3()
  for (const [j, ring] of rings.entries()) {
    if (ring[4] > 0) continue
    for (const offset of [0, layer]) {
      const first = offset + j * stride, last = first + segments
      left.fromBufferAttribute(normals, first).add(right.fromBufferAttribute(normals, last)).normalize()
      normals.setXYZ(first, left.x, left.y, left.z)
      normals.setXYZ(last, left.x, left.y, left.z)
    }
  }
  return geometry
}
