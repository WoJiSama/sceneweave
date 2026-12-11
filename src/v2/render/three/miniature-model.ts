import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { TokenDesign, TokenForm } from '@sceneweave/core'
import { tokenColor } from '@sceneweave/core'
import { activeTokenPose, MiniatureRig } from './miniature-rig.js'
import { buildMiniatureSkin, formMatrix } from './miniature-skin.js'
import { ResourceTracker } from './resource-tracker.js'
import { loftGeometry, reliefGeometry, shellGeometry, sweepGeometry } from './miniature-forms.js'
import { miniaturePaint } from './miniature-paint.js'

function ribbonGeometry(form: TokenForm) {
  const curve = new THREE.CatmullRomCurve3(form.path!.map(p => new THREE.Vector3(...p)))
  const [width, height, thick] = form.radii
  const points: number[] = [], indices: number[] = []
  const profile = [[-0.92, 1], [0.92, 1], [1, 0.55], [1, -0.55], [0.92, -1], [-0.92, -1], [-1, -0.55], [-1, 0.55]]
  const sections = form.path!.length * 4
  for (let i = 0; i <= sections; i++) {
    const t = i / sections, center = curve.getPoint(t), tangent = curve.getTangent(t)
    const normal = new THREE.Vector3(center.x, 0, center.z).normalize()
    const across = tangent.clone().cross(normal).normalize()
    if (across.lengthSq() < 0.1) across.set(1, 0, 0)
    normal.crossVectors(across, tangent).normalize()
    for (const [j, [u, v]] of profile.entries()) {
      const p = center.clone().addScaledVector(across, u * width).addScaledVector(normal, v * thick)
      points.push(p.x / width, p.y / height, p.z / thick)
      if (i < sections) {
        const a = i * profile.length + j, b = i * profile.length + (j + 1) % profile.length
        indices.push(a, b, a + profile.length, b, b + profile.length, a + profile.length)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  geometry.setIndex(indices); geometry.computeVertexNormals()
  return geometry
}

function formGeometry(form: TokenForm, bend: number) {
  let geometry: THREE.BufferGeometry
  switch (form.shape) {
    case 'shell': geometry = shellGeometry(form); break
    case 'relief': geometry = reliefGeometry(form); break
    case 'sweep': geometry = sweepGeometry(form); break
    case 'loft': geometry = loftGeometry(form); break
    case 'ribbon': geometry = ribbonGeometry(form); break
    case 'box': geometry = new RoundedBoxGeometry(2, 2, 2, 2, 0.12); break
    case 'band': geometry = new THREE.TorusGeometry(0.79, 0.2, 9, 28); break
    case 'drum': geometry = new THREE.CylinderGeometry(0.96, 1, 2, 24, 5); break
    case 'drape': {
      geometry = new THREE.CylinderGeometry(form.topRatio ?? 0.84, 1, 2, 56, 10)
      const p = geometry.getAttribute('position')
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i), a = Math.atan2(p.getX(i), p.getZ(i)), hem = (1 - y) / 2
        const pleat = 1 + hem * 0.075 * Math.cos(a * 11 + 0.3 * y)
        p.setXYZ(i, p.getX(i) * pleat, y + hem * 0.13 * Math.cos(a * 5), p.getZ(i) * pleat)
      }
      geometry.computeVertexNormals()
      break
    }
    case 'tip': geometry = new THREE.LatheGeometry([[-1, 0.02], [-0.89, 0.89], [-0.63, 1], [-0.1, 0.78],
      [0.4, 0.49], [0.8, 0.18], [1, 0.012]].map(([y, r]) => new THREE.Vector2(r, y)), 18); break
    default: geometry = new THREE.SphereGeometry(1, 24, 16)
  }
  const positions = geometry.getAttribute('position')
  if (bend) {
    for (let i = 0; i < positions.count; i++) {
      const t = (positions.getY(i) + 1) / 2
      positions.setX(i, positions.getX(i) + 2 * bend * t * t)
    }
    geometry.computeVertexNormals()
  }
  const normals = geometry.getAttribute('normal'), colors = new Float32Array(positions.count * 3)
  for (let i = 0; i < positions.count; i++) {
    const grain = Math.sin(positions.getX(i) * 17 + positions.getY(i) * 27) * Math.cos(positions.getZ(i) * 19)
    const light = 0.91 + 0.18 * normals.getY(i) + 0.035 * grain
    colors[i * 3] = light * 1.03; colors[i * 3 + 1] = light; colors[i * 3 + 2] = light * 0.96
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geometry
}

function bindFabric(geometry: THREE.BufferGeometry, transform: THREE.Matrix4, rig: MiniatureRig, part: number) {
  const parent = rig.indices.get(rig.parts[part].parent ?? '')
  if (parent === undefined) return
  const joint = rig.parts[parent]
  const torso = joint.role === 'spine' || joint.role === 'body'
  const hinges = rig.parts.flatMap((p, bone) => {
    if (p.parent !== joint.id || !(torso ? p.role === 'upperArm' : ['forearm', 'shin'].includes(p.role))) return []
    const axis = rig.bones[bone].position.clone(), height = axis.y
    if (torso) axis.y = 0
    const span = axis.length()
    if (span < 1) return []
    return [{ bone, height, span, axis: axis.divideScalar(span * span), weight: 0 }]
  })
  if (!hinges.length) return
  const fabric = geometry.clone().applyMatrix4(rig.bind[part].clone().multiply(transform))
  const pos = fabric.getAttribute('position'), local = new THREE.Vector3()
  const ids = new Uint16Array(pos.count * 4), weights = new Float32Array(pos.count * 4)
  for (let i = 0; i < pos.count; i++) {
    local.fromBufferAttribute(pos, i).applyMatrix4(rig.inverseBind[parent])
    for (const h of hinges) {
      const t = local.dot(h.axis)
      // The collar stays on the chest. Cloth over the shoulder and below it rises with the arm.
      h.weight = torso ? THREE.MathUtils.smoothstep(t, 0.45, 1.32) *
        (1 - THREE.MathUtils.smoothstep((local.y - h.height) / h.span, 0.18, 0.82))
        : THREE.MathUtils.smoothstep(t, 0.64, 1.18)
    }
    hinges.sort((a, b) => b.weight - a.weight)
    const count = Math.min(3, hinges.length), strongest = hinges[0].weight
    let total = 0
    for (let j = 0; j < count; j++) total += hinges[j].weight
    ids[i * 4] = part; weights[i * 4] = 1 - strongest
    for (let j = 0; j < count && total > 0; j++) {
      ids[i * 4 + j + 1] = hinges[j].bone
      weights[i * 4 + j + 1] = hinges[j].weight * strongest / total
    }
  }
  fabric.setAttribute('skinIndex', new THREE.BufferAttribute(ids, 4))
  fabric.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4))
  return fabric
}

export class MiniatureModel {
  readonly object = new THREE.Group()
  readonly rig: MiniatureRig
  readonly skin: THREE.SkinnedMesh
  readonly resources = new ResourceTracker()
  private readonly envelopes: { mesh: THREE.SkinnedMesh; bounds: [number, THREE.Box3][] }[] = []
  constructor(design: TokenDesign, highlighted?: ReadonlySet<string>) {
    this.rig = new MiniatureRig(design.parts)
    this.skin = buildMiniatureSkin(design, this.rig, highlighted)
    this.object.add(this.rig.root, this.skin)
    const materials = new Map<string, THREE.MeshStandardMaterial>()
    const geometries = new Map<string, THREE.BufferGeometry>()
    for (const [i, part] of design.parts.entries()) for (const f of part.forms) {
      if (f.shape === 'flesh') continue
      const trim = f.shape === 'loft' ? f.trim : undefined
      const plate = f.shape === 'shell'
      const preview = highlighted?.has(part.id)
      const paintKey = [f.paint, trim, plate, preview].join('/')
      let material = materials.get(paintKey)
      if (!material) {
        material = miniaturePaint(f.paint, tokenColor(design, f.paint), true, trim && tokenColor(design, trim), plate)
        if (preview) {
          material.color.lerp(new THREE.Color('#6af2e4'), .62)
          material.emissive.set('#34bbad'); material.emissiveIntensity = .37
        }
        materials.set(paintKey, material)
      }
      const bend = (f.bend ?? 0) + part.bend
      const key = JSON.stringify([f.shape, bend, f.topRatio, f.outline, f.rings, f.sections, f.pleat, f.path, f.widths, f.path && f.radii])
      let geometry = geometries.get(key)
      if (!geometry) { geometry = formGeometry(f, bend); geometries.set(key, geometry) }
      const transform = formMatrix(part, f)
      const fabric = f.flexible ? bindFabric(geometry, transform, this.rig, i) : undefined
      let mesh: THREE.Mesh
      if (fabric) {
        const skinned = new THREE.SkinnedMesh(fabric, material)
        skinned.bind(this.skin.skeleton, new THREE.Matrix4())
        this.object.add(skinned)
        mesh = skinned
      } else {
        mesh = new THREE.Mesh(geometry, material)
        mesh.applyMatrix4(transform)
        this.rig.bones[i].add(mesh)
      }
      mesh.userData.partId = part.id
      mesh.castShadow = mesh.receiveShadow = true
    }
    if (design.base !== 'none') {
      const radius = design.footprintMm / 2
      const layers = [[-68, 50, 1.02, '#302c2b'], [-40, 10, 1.01, design.palette.gold],
        [-21, 30, 0.994, design.palette.leather], [-5, 10, 0.974, design.palette.stone]] as const
      for (const [y, height, scale, color] of layers) {
        const width = radius * scale
        const base = new THREE.Mesh(design.base === 'round' ? new THREE.CylinderGeometry(width, width, height, 80)
          : new RoundedBoxGeometry(2 * width, height, 2 * width, 2, Math.min(height / 3, 12)),
        miniaturePaint('stone', color, false))
        base.position.y = y
        base.receiveShadow = base.castShadow = true
        this.object.add(base)
      }
    }
    for (const geometry of geometries.values()) this.resources.trackGeometry(geometry)
    this.resources.trackObject(this.object)
    this.object.traverse(mesh => {
      if (!(mesh instanceof THREE.SkinnedMesh)) return
      const pos = mesh.geometry.getAttribute('position'), ids = mesh.geometry.getAttribute('skinIndex'), weights = mesh.geometry.getAttribute('skinWeight')
      const bounds = new Map<number, THREE.Box3>(), v = new THREE.Vector3()
      for (let j = 0; j < pos.count; j++) {
        v.fromBufferAttribute(pos, j)
        for (let k = 0; k < 4; k++) if (weights.getComponent(j, k) > 0) {
          const id = ids.getComponent(j, k)
          if (!bounds.has(id)) bounds.set(id, new THREE.Box3())
          bounds.get(id)!.expandByPoint(v)
        }
      }
      mesh.boundingBox = new THREE.Box3(); mesh.boundingSphere = new THREE.Sphere()
      this.envelopes.push({ mesh, bounds: [...bounds] })
    })
    this.pose(activeTokenPose(design))
  }
  pose(pose: TokenDesign['poses'][number]) {
    this.rig.apply(pose)
    this.skin.skeleton.update()
    const box = new THREE.Box3(), delta = new THREE.Matrix4()
    for (const { mesh, bounds } of this.envelopes) {
      mesh.boundingBox.makeEmpty()
      for (const [i, rest] of bounds) {
        delta.multiplyMatrices(this.rig.bones[i].matrixWorld, this.rig.inverseBind[i])
        mesh.boundingBox.union(box.copy(rest).applyMatrix4(delta))
      }
      mesh.boundingBox.getBoundingSphere(mesh.boundingSphere)
    }
  }
  pick(hit: THREE.Intersection): string | undefined {
    if (hit.object !== this.skin) return hit.object.userData.partId
    if (!hit.face) return
    const attr = this.skin.geometry.getAttribute('skinIndex')
    const bone = attr.getX(hit.face.a)
    return this.rig.parts[bone]?.id
  }
  dispose() { this.resources.disposeAll() }
}
