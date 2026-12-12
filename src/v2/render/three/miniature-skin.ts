import * as THREE from 'three'
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js'
import type { TokenDesign, TokenForm, TokenPart } from '@sceneweave/core'
import { bendPoint, MiniatureRig, tokenQuaternion } from './miniature-rig.js'
import { miniaturePaint } from './miniature-paint.js'

export function formMatrix(part: TokenPart, form: TokenForm): THREE.Matrix4 {
  const at = bendPoint(new THREE.Vector3(...form.at), part.bend).multiply(new THREE.Vector3(...part.scale))
  return new THREE.Matrix4().compose(at, tokenQuaternion(form.rotation ?? [0, 0, 0]),
    new THREE.Vector3(...form.radii).multiply(new THREE.Vector3(...part.scale)))
}

interface Lobe {
  bone: number
  parent: number
  inverse: number[]
  radius: number
  bounds: THREE.Box3
  boxiness: number
  carve: boolean
}

function makeLobe(matrix: THREE.Matrix4, bone: number, parent = bone, boxiness = 0, carve = false): Lobe {
  const radii = new THREE.Vector3().setFromMatrixScale(matrix)
  const bounds = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)).applyMatrix4(matrix)
  return { bone, parent, inverse: matrix.clone().invert().elements, radius: Math.min(radii.x, radii.y, radii.z), bounds, boxiness, carve }
}

function collectLobes(rig: MiniatureRig) {
  const lobes: Lobe[] = []
  for (const [i, part] of rig.parts.entries()) {
    for (const f of part.forms) if (f.shape === 'flesh') lobes.push(makeLobe(rig.bind[i].clone().multiply(formMatrix(part, f)), i, i, f.boxiness, f.carve))
    const parent = rig.indices.get(part.parent ?? '')
    if (!part.joinMm || parent === undefined) continue
    const start = new THREE.Vector3().setFromMatrixPosition(rig.bind[parent]), end = new THREE.Vector3().setFromMatrixPosition(rig.bind[i])
    const axis = end.clone().sub(start), length = axis.length()
    if (length < 1) continue
    const width = part.joinMm * Math.sqrt(part.scale[0] * part.scale[2])
    const frame = new THREE.Matrix4().compose(start.clone().lerp(end, 0.5),
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize()),
      new THREE.Vector3(width, length / 2 + width * 0.65, width))
    lobes.push(makeLobe(frame, i, parent))
  }
  return lobes
}

function distance(lobe: Lobe, x: number, y: number, z: number) {
  const m = lobe.inverse
  const a = m[0] * x + m[4] * y + m[8] * z + m[12]
  const b = m[1] * x + m[5] * y + m[9] * z + m[13]
  const c = m[2] * x + m[6] * y + m[10] * z + m[14]
  let length = Math.sqrt(a * a + b * b + c * c)
  if (lobe.boxiness) length += lobe.boxiness * (Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) - length)
  return (1 - length) * lobe.radius
}

function bindSkin(geometry: THREE.BufferGeometry, material: THREE.Material, rig: MiniatureRig) {
  const mesh = new THREE.SkinnedMesh(geometry, material)
  mesh.bind(new THREE.Skeleton(rig.bones, rig.inverseBind), new THREE.Matrix4())
  mesh.frustumCulled = false
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}

// Bake a single surface in the bind pose. Shared vertex weights carry both sides of a socket
// through subsequent poses, including when one neck turns independently of the other.
export function buildMiniatureSkin(design: TokenDesign, rig: MiniatureRig, highlighted?: ReadonlySet<string>): THREE.SkinnedMesh {
  const all = collectLobes(rig), lobes = all.filter(lobe => !lobe.carve), hollows = all.filter(lobe => lobe.carve)
  if (!lobes.length) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([], 3))
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([], 4))
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([], 4))
    const mesh = bindSkin(geometry, new THREE.MeshBasicMaterial(), rig)
    mesh.visible = false
    return mesh
  }
  const box = new THREE.Box3()
  for (const lobe of lobes) box.union(lobe.bounds)
  const detailed = hollows.length > 0 || lobes.some(l => l.boxiness)
  const resolution = detailed ? 76 : 54, blend = detailed ? 40 : 55
  const rawSize = box.getSize(new THREE.Vector3())
  box.expandByScalar(Math.max(blend * 2, Math.max(rawSize.x, rawSize.y, rawSize.z) * 0.07))
  const size = box.getSize(new THREE.Vector3()), step = size.clone().divideScalar(resolution)
  const material = miniaturePaint('skin', '#ffffff')
  const cubes = new MarchingCubes(resolution, material, false, false, detailed ? 54000 : 32000)
  cubes.isolation = 0
  cubes.field.fill(-blend * 4)
  for (const lobe of [...lobes, ...hollows]) {
    const range = lobe.bounds.clone().expandByScalar(blend * 2)
    const lo = range.min.sub(box.min).divide(step).floor().clampScalar(1, resolution - 2)
    const hi = range.max.sub(box.min).divide(step).ceil().clampScalar(1, resolution - 2)
    for (let z = lo.z; z <= hi.z; z++) for (let y = lo.y; y <= hi.y; y++) for (let x = lo.x; x <= hi.x; x++) {
      const index = x + resolution * (y + z * resolution)
      const d = distance(lobe, box.min.x + x * step.x, box.min.y + y * step.y, box.min.z + z * step.z)
      const old = cubes.field[index]
      if (lobe.carve) {
        const h = Math.max(14 - Math.abs(old + d), 0) / 14
        cubes.field[index] = Math.min(old, -d) - h * h * 3.5
      } else {
        const h = Math.max(blend - Math.abs(old - d), 0) / blend
        cubes.field[index] = Math.max(old, d) + h * h * blend * 0.25
      }
    }
  }
  cubes.update()
  const count = Math.min(cubes.count, cubes.geometry.getAttribute('position').count)
  const geometry = new THREE.BufferGeometry()
  for (const key of ['position', 'normal']) {
    const values = cubes.geometry.getAttribute(key).array.slice(0, count * 3)
    geometry.setAttribute(key, new THREE.Float32BufferAttribute(values, 3))
  }
  cubes.geometry.dispose()
  const center = box.getCenter(new THREE.Vector3()), half = size.multiplyScalar(0.5)
  const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal')
  const colors = new Float32Array(count * 3), indices = new Uint16Array(count * 4), weights = new Float32Array(count * 4)
  const scores = new Float64Array(rig.parts.length), best = [0, 0, 0, 0]
  const skin = new THREE.Color(design.palette.skin), paint = new THREE.Color(design.palette.warpaint)
  const preview = new THREE.Color('#6af2e4'), tinted = rig.parts.map(p => highlighted?.has(p.id))
  const marks = rig.parts.flatMap((p, i) => p.role === 'mark' ? [{
    inverse: new THREE.Matrix4().makeScale(...p.scale).premultiply(rig.bind[i]).invert(), highlighted: highlighted?.has(p.id),
  }] : [])
  const v = new THREE.Vector3(), n = new THREE.Vector3(), local = new THREE.Vector3(), tint = new THREE.Color()
  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(positions, i).multiply(half).add(center)
    positions.setXYZ(i, v.x, v.y, v.z)
    n.fromBufferAttribute(normals, i).divide(half).normalize()
    normals.setXYZ(i, n.x, n.y, n.z)
    scores.fill(0)
    for (const lobe of lobes) {
      const d = distance(lobe, v.x, v.y, v.z)
      if (d < -170) continue
      const w = Math.exp(Math.min(8, d / 19)), m = lobe.inverse
      const t = lobe.bone === lobe.parent ? 1 : THREE.MathUtils.clamp(0.5 + 0.68 * (m[1] * v.x + m[5] * v.y + m[9] * v.z + m[13]), 0, 1)
      scores[lobe.bone] += t * w
      scores[lobe.parent] += (1 - t) * w
    }
    best.fill(-1)
    for (let j = 0; j < scores.length; j++) {
      if (scores[j] <= 0) continue
      for (let k = 0; k < 4; k++) if (best[k] < 0 || scores[j] > scores[best[k]]) {
        for (let l = 3; l > k; l--) best[l] = best[l - 1]
        best[k] = j
        break
      }
    }
    const total = best.reduce((sum, j) => sum + (scores[j] ?? 0), 0)
    for (let k = 0; k < 4; k++) {
      indices[i * 4 + k] = Math.max(0, best[k])
      weights[i * 4 + k] = total ? (scores[best[k]] ?? 0) / total : Number(k === 0)
    }
    tint.copy(skin)
    for (const mark of marks) {
      local.copy(v).applyMatrix4(mark.inverse)
      const across = Math.abs(local.x + local.y * 0.22)
      if (Math.abs(local.y) < 137 && Math.abs(local.z) < 73 && across < 39 && across > 7) tint.copy(mark.highlighted ? preview : paint)
    }
    const pigment = 0.86 + 0.23 * n.y + 0.065 * Math.sin(v.x * 0.026 + v.y * 0.038) * Math.cos(v.z * 0.034)
    if (detailed) {
      // Sample the same field along the outward normal. A nearby fold receives more wash.
      let wash = 0
      for (const distance of [38, 86]) {
        const gx = THREE.MathUtils.clamp(Math.round((v.x + n.x * distance - box.min.x) / step.x), 0, resolution - 1)
        const gy = THREE.MathUtils.clamp(Math.round((v.y + n.y * distance - box.min.y) / step.y), 0, resolution - 1)
        const gz = THREE.MathUtils.clamp(Math.round((v.z + n.z * distance - box.min.z) / step.z), 0, resolution - 1)
        wash += THREE.MathUtils.clamp(1 + cubes.field[gx + resolution * (gy + gz * resolution)] / distance, 0, 1)
      }
      tint.r *= 1 - 0.12 * wash; tint.g *= 1 - 0.19 * wash; tint.b *= 1 - 0.14 * wash
    }
    if (highlighted) {
      let coverage = 0
      for (let k = 0; k < 4; k++) if (tinted[indices[i * 4 + k]]) coverage += weights[i * 4 + k]
      tint.lerp(preview, Math.min(0.77, coverage))
    }
    tint.multiplyScalar(pigment).toArray(colors, i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(indices, 4))
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4))
  return bindSkin(geometry, material, rig)
}
