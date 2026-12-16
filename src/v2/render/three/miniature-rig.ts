import { Bone, Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three'
import type { TokenDesign, TokenPart, TokenPose, TokenVector } from '@sceneweave/core'

export function tokenQuaternion(degrees: TokenVector) {
  return new Quaternion().setFromEuler(new Euler(...degrees.map(MathUtils.degToRad) as TokenVector))
}
export function tokenMm(point: Vector3): TokenVector {
  return [Math.round(point.x), Math.round(point.y), Math.round(point.z)]
}
export function bendPoint(point: Vector3, bend: number) {
  point.x += bend * point.y * Math.min(1.5, Math.abs(point.y) / 180)
  return point
}
export function usesAimPoseDrag(part: TokenPart, design: TokenDesign): boolean {
  return Boolean(design.playerSkin && ['head', 'upperArm', 'thigh'].includes(part.role))
}
export function poseHandleLocalOffset(part: TokenPart, design: TokenDesign): Vector3 | null {
  if (!design.playerSkin) return null
  const [sx, sy, sz] = part.scale
  if (part.role === 'upperArm') return new Vector3(0, -542 * sy, 0)
  if (part.role === 'thigh') return new Vector3(0, -600 * sy, 0)
  if (part.role === 'head') return new Vector3(0, 224 * sy, 240 * sz)
  return null
}
export class MiniatureRig {
  readonly root = new Bone()
  readonly bones: Bone[] = []
  readonly indices = new Map<string, number>()
  readonly bind: Matrix4[]
  readonly inverseBind: Matrix4[]
  private readonly restRotations: Quaternion[]
  constructor(readonly parts: TokenPart[]) {
    for (const [i, part] of parts.entries()) {
      const bone = new Bone()
      bone.name = part.name
      bone.userData.partId = part.id
      bone.position.fromArray(part.at)
      const parent = this.indices.get(part.parent ?? '')
      const onBase = part.role === 'scenery' && parent !== undefined && parts[parent].role !== 'scenery'
      if (parent !== undefined && !onBase) {
        bendPoint(bone.position, parts[parent].bend).multiply(new Vector3(...parts[parent].scale))
        this.bones[parent].add(bone)
      } else this.root.add(bone)
      bone.quaternion.copy(tokenQuaternion(part.rotation))
      this.bones.push(bone)
      this.indices.set(part.id, i)
    }
    this.root.updateMatrixWorld(true)
    this.bind = this.bones.map(b => b.matrixWorld.clone())
    this.inverseBind = this.bind.map(m => m.clone().invert())
    this.restRotations = this.bones.map(b => b.quaternion.clone())
  }
  apply(pose: TokenPose) {
    for (const [index, bone] of this.bones.entries()) {
      bone.quaternion.copy(this.restRotations[index])
      const turn = pose.turns[this.parts[index].id]
      if (turn) bone.quaternion.multiply(tokenQuaternion(turn))
    }
    this.root.updateMatrixWorld(true)
    for (const [id, xyz] of Object.entries(pose.targets)) {
      const index = this.indices.get(id)
      if (index === undefined) continue
      const target = new Vector3(...xyz)
      if (this.parts[index].role === 'head') this.reachSegments(index, target)
      else this.reach(index, target, pose.turns[id])
    }
    this.root.updateMatrixWorld(true)
  }
  private reachSegments(index: number, target: Vector3) {
    const chain = [this.bones[index]]
    let parent = this.indices.get(this.parts[index].parent ?? '')
    while (parent !== undefined && this.parts[parent].role === 'segment') {
      chain.unshift(this.bones[parent])
      parent = this.indices.get(this.parts[parent].parent ?? '')
    }
    if (chain.length < 2) return
    const points = chain.map(b => b.getWorldPosition(new Vector3()))
    const origin = points[0].clone(), last = points.length - 1
    const lengths = points.slice(1).map((p, i) => p.distanceTo(points[i]))
    const reach = lengths.reduce((a,b) => a + b, 0)
    if (reach < 1) return
    const direction = target.clone().sub(origin), distance = direction.length()
    if (distance >= reach) {
      direction.normalize()
      for (let i = 1; i <= last; i++) points[i].copy(points[i-1]).addScaledVector(direction,lengths[i-1])
    } else {
      // Seed an arch so pulling straight back on a straight chain also has a bending direction.
      const up = new Vector3(0,1,0).applyQuaternion(chain[0].parent!.getWorldQuaternion(new Quaternion()))
      direction.normalize()
      up.addScaledVector(direction,-up.dot(direction))
      for (let i = 1; i < last; i++) points[i].addScaledVector(up,Math.sin(Math.PI*i/last)*Math.min((reach-distance)*.5,reach*.16))
      const delta = new Vector3()
      const place = (i: number, anchor: number, length: number) => {
        delta.subVectors(points[i],points[anchor])
        if (delta.lengthSq() < 1e-8) delta.set(0,0,i > anchor ? 1 : -1)
        points[i].copy(points[anchor]).addScaledVector(delta.normalize(),length)
      }
      for (let pass = 0; pass < 24; pass++) {
        points[last].copy(target)
        for (let i = last - 1; i >= 0; i--) place(i,i+1,lengths[i])
        points[0].copy(origin)
        for (let i = 1; i <= last; i++) place(i,i-1,lengths[i-1])
        if (points[last].distanceToSquared(target) < 1) break
      }
    }
    for (let i = 0; i < last; i++) if (lengths[i] > .01) this.aim(chain[i],chain[i+1],points[i+1])
  }
  private reach(index: number, target: Vector3, turn?: TokenVector) {
    const end = this.bones[index], lower = end.parent, upper = lower?.parent
    if (!(lower instanceof Bone) || !(upper instanceof Bone) || upper === this.root) return
    const base = upper.getWorldPosition(new Vector3()), joint = lower.getWorldPosition(new Vector3())
    const tip = end.getWorldPosition(new Vector3())
    const a = base.distanceTo(joint), b = joint.distanceTo(tip)
    if (Math.min(a, b) < 0.01) return
    const ray = target.clone().sub(base)
    const distance = MathUtils.clamp(ray.length(), Math.abs(a - b) + 0.001, a + b - 0.001)
    if (ray.lengthSq() < 1e-8) ray.set(0, -1, 0)
    ray.normalize()
    const foot = this.parts[index].role === 'foot'
    const pole = new Vector3(foot ? 0 : Math.sign(upper.position.x) * 0.65, 0, foot ? 1 : -1)
    pole.applyQuaternion(upper.parent!.getWorldQuaternion(new Quaternion()))
    pole.addScaledVector(ray, -pole.dot(ray))
    if (pole.lengthSq() < 0.0001) {
      pole.set(Math.abs(ray.x) < 0.8 ? 1 : 0, Math.abs(ray.x) < 0.8 ? 0 : 1, 0)
      pole.addScaledVector(ray, -pole.dot(ray))
    }
    const along = (distance * distance + a * a - b * b) / (2 * distance)
    const elbow = base.clone().addScaledVector(ray, along).addScaledVector(pole.normalize(), Math.sqrt(Math.max(0, a * a - along * along)))
    this.aim(upper, lower, elbow)
    this.aim(lower, end, base.clone().addScaledVector(ray, distance))
    if (foot) {
      const rest = new Quaternion().setFromRotationMatrix(this.bind[index])
      if (turn) rest.multiply(tokenQuaternion(turn))
      end.quaternion.copy(lower.getWorldQuaternion(new Quaternion()).invert().multiply(rest))
      end.updateMatrixWorld(true)
    }
  }
  private aim(from: Bone, child: Bone, at: Vector3) {
    const origin = from.getWorldPosition(new Vector3())
    const before = child.getWorldPosition(new Vector3()).sub(origin).normalize(), after = at.clone().sub(origin).normalize()
    const desired = new Quaternion().setFromUnitVectors(before, after).multiply(from.getWorldQuaternion(new Quaternion()))
    from.quaternion.copy(from.parent!.getWorldQuaternion(new Quaternion()).invert().multiply(desired))
    from.updateMatrixWorld(true)
  }
  point(id: string) {
    return this.bones[this.indices.get(id)!].getWorldPosition(new Vector3())
  }
  poseHandlePoint(id: string, design: TokenDesign): Vector3 {
    const index = this.indices.get(id)
    if (index === undefined) return new Vector3()
    const bone = this.bones[index]
    const offset = poseHandleLocalOffset(this.parts[index], design)
    return offset ? bone.localToWorld(offset.clone()) : bone.getWorldPosition(new Vector3())
  }
  aimTurn(id: string, targetWorld: Vector3, design: TokenDesign, currentTurn?: TokenVector): TokenVector | null {
    const index = this.indices.get(id)
    if (index === undefined) return null
    const part = this.parts[index]
    const bone = this.bones[index]
    const parentWorldQuat = bone.parent ? bone.parent.getWorldQuaternion(new Quaternion()) : new Quaternion()
    const restWorldQuat = parentWorldQuat.multiply(this.restRotations[index])
    const pivot = part.role === 'head' && design.playerSkin
      ? bone.localToWorld(new Vector3(0, 224 * part.scale[1], 0))
      : bone.getWorldPosition(new Vector3())
    const worldDir = targetWorld.clone().sub(pivot)
    if (worldDir.lengthSq() < 1e-4) return null
    const localDir = worldDir.normalize().applyQuaternion(restWorldQuat.clone().invert())
    if (part.role === 'head') {
      const yaw = MathUtils.clamp(MathUtils.radToDeg(Math.atan2(localDir.x, localDir.z)), -75, 75)
      const pitch = MathUtils.clamp(MathUtils.radToDeg(-Math.asin(MathUtils.clamp(localDir.y, -1, 1))), -50, 50)
      const roll = currentTurn?.[2] ?? 0
      return [Math.round(pitch) || 0, Math.round(yaw) || 0, Math.round(roll) || 0]
    }
    const restDir = new Vector3(0, -1, 0)
    const dot = restDir.dot(localDir)
    const q = dot < -0.999
      ? new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI)
      : new Quaternion().setFromUnitVectors(restDir, localDir)
    const euler = new Euler().setFromQuaternion(q, 'XYZ')
    return [Math.round(MathUtils.radToDeg(euler.x)) || 0, Math.round(MathUtils.radToDeg(euler.y)) || 0, Math.round(MathUtils.radToDeg(euler.z)) || 0]
  }
  localSocket(id: string, world: Vector3): TokenVector {
    const i = this.indices.get(id)!
    const p = this.bones[i].worldToLocal(world.clone()).divide(new Vector3(...this.parts[i].scale))
    return tokenMm(bendPoint(p, -this.parts[i].bend))
  }
}

export function activeTokenPose(design: TokenDesign): TokenPose {
  return design.poses.find(p => p.id === design.activePose)!
}

// Re-express a joint in a different parent frame without moving its bind position or orientation.
function reparent(part: TokenPart, parentId: string, original: MiniatureRig, updated: MiniatureRig) {
  const frame = original.bind[original.indices.get(part.id)!]
  const parentWorld = updated.bind[updated.indices.get(parentId)!]
  part.at = updated.localSocket(parentId, new Vector3().setFromMatrixPosition(frame))
  const rotation = new Euler().setFromRotationMatrix(parentWorld.clone().invert().multiply(frame))
  part.rotation = [rotation.x, rotation.y, rotation.z].map(MathUtils.radToDeg) as TokenVector
  part.parent = parentId
}

export function changeMiniatureSpine(design: TokenDesign, id: string, insert: boolean): string {
  const selected = design.parts.find(p => p.id === id)
  const joint = selected?.role === 'body' && insert ? design.parts.find(p => p.parent === id && p.role === 'spine') : selected
  if (!joint?.parent || joint.role !== 'spine') throw new Error('请选择一节脊椎')
  const old = new MiniatureRig(design.parts), parent = joint.parent
  if (insert) {
    let n = 1
    while (design.parts.some(p => p.id === 'spine-' + n)) n++
    const at = old.localSocket(parent, old.point(parent).lerp(old.point(joint.id), 0.5))
    const added: TokenPart = { id: 'spine-' + n, name: '脊椎 ' + n, parent, role: 'spine', at, rotation: [0, 0, 0],
      scale: [1, 1, 1], bend: 0, joinMm: joint.joinMm ?? 100, forms: [] }
    design.parts.splice(design.parts.indexOf(joint), 0, added)
    reparent(joint, added.id, old, new MiniatureRig(design.parts))
    return added.id
  }
  if (design.parts.filter(p => p.role === 'spine').length <= 1) throw new Error('至少保留一节脊椎')
  const children = design.parts.filter(p => p.parent === id)
  for (const p of children) reparent(p, parent, old, old)
  design.parts = design.parts.filter(p => p.id !== id)
  for (const pose of design.poses) {
    old.apply(pose)
    const updated = new MiniatureRig(design.parts)
    for (const child of children) {
      const local = updated.bones[updated.indices.get(child.id)!].quaternion.clone().invert()
        .multiply(old.bones[old.indices.get(parent)!].getWorldQuaternion(new Quaternion()).invert())
        .multiply(old.bones[old.indices.get(child.id)!].getWorldQuaternion(new Quaternion()))
      const euler = new Euler().setFromQuaternion(local)
      pose.turns[child.id] = [euler.x, euler.y, euler.z].map(MathUtils.radToDeg) as TokenVector
    }
    delete pose.turns[id]
  }
  return parent
}
