import * as THREE from 'three'
import { releaseMaterial } from './material-link.js'
import { pointInResolvedMask, type PackRenderRecipe, type PropV2, type WorldViewV2 } from '@sceneweave/core'
import { isWindTree } from '@sceneweave/terrain'
import type { EffectFrame } from './effect-frame.js'
import type { PackResolver } from './pack-context.js'
import type { PropNode3D } from './prop-adapter.js'
import type { StaticPropBatches } from './static-prop-batches.js'
import { isWindCrown } from './wind-field.js'

type CanopyRecipe = NonNullable<PackRenderRecipe['canopy']>
type Crown = THREE.Mesh<THREE.BufferGeometry>

export interface CanopyFloor {
  view: WorldViewV2
  props: ReadonlyMap<string, PropNode3D>
  batches?: Pick<StaticPropBatches, 'exclude'>
}

export interface CanopyFrameInput extends CanopyFloor {
  camera: THREE.Camera
  resolvePack: PackResolver
  siblings?: readonly CanopyFloor[]
}

interface Tree {
  prop: PropV2
  node: PropNode3D
  props: ReadonlyMap<string, PropNode3D>
  batches?: Pick<StaticPropBatches, 'exclude'>
  recipe: CanopyRecipe
  pixels: number
  distance2: number
  cut: number
  seen: number
  crowns?: Crown[]
  model?: THREE.Object3D
}

interface Detail {
  mesh: THREE.InstancedMesh
  budget: number
  closeCount: number
  midCount: number
  crowns: Crown[]
}

interface CutPose {
  crown: Crown
  position: THREE.Vector3
  scale: THREE.Vector3
  visible: boolean
}

const cellSize = 16
const sizeByLevel = [
  { trees: 7, pixels: 128, fullest: 240, leaves: 125 },
  { trees: 16, pixels: 92, fullest: 196, leaves: 220 },
]
const seedFor = (id: string) => [...id].reduce((acc, c) => Math.imul(acc, 31) + c.charCodeAt(0) | 0, 21931)

function sampleUnit(seed: number) {
  return (Math.imul(seed ^ seed >>> 16, 0x45d9f3b) >>> 0) / 0x1_0000_0000
}

function crownGeometry() {
  const geo = new THREE.BufferGeometry()
  // Each instanced leaf has a raised midrib, cupped outline, and closed underside.
  geo.setAttribute('position', new THREE.Float32BufferAttribute([
    0, -.47, 0, -.24, -.22, .035, -.31, .04, .045, -.18, .31, .018, 0, .53, -.027,
    .18, .31, .018, .31, .04, .045, .24, -.22, .035, 0, .04, .128, 0, .04, -.027,
  ], 3))
  const indices: number[] = []
  for (let i = 0; i < 8; i++) indices.push(i, (i + 1) % 8, 8, (i + 1) % 8, i, 9)
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

function crownMeshes(node: PropNode3D) {
  const result: Crown[] = []
  node.traverseVisible(part => {
    if (part instanceof THREE.Mesh && isWindCrown(part)
      && part.geometry?.getAttribute('position') && part.matrixAutoUpdate) result.push(part)
  })
  return result
}

function markViewport(node: THREE.Object3D) {
  Object.assign(node.userData, { sceneweaveDynamic: true, viewportOnly: true, exportExclude: true, ignorePlacement: true })
}

export class CanopyDetails {
  readonly group = new THREE.Group()
  private readonly cells = new Map<string, Tree[]>()
  private readonly active = new Map<Tree, Detail>()
  private readonly cutting = new Set<Tree>()
  private readonly candidates: Tree[] = []
  private input?: CanopyFrameInput
  private siblings: CanopyFloor[] = []
  private material?: THREE.MeshStandardMaterial
  private geometry?: THREE.BufferGeometry
  private warmup?: THREE.InstancedMesh
  private seen = 0
  private last = 0
  private readonly eye = new THREE.Vector3()
  private readonly at = new THREE.Vector3()
  private readonly clip = new THREE.Vector3()
  private readonly direction = new THREE.Vector3()
  private readonly crownRest = new WeakMap<Crown, CutPose>()
  private readonly restore: CutPose[] = []

  constructor() {
    this.group.name = 'nearby-canopy-leaves'
    markViewport(this.group)
  }

  get count() { return this.active.size }
  get obscuring() { return this.cutting.size > 0 }

  /** Keep the exact shared leaf material in the hidden warm-up set. The first
   * nearby tree can then reuse an already linked instanced and shadow variant. */
  prepareWarmup() {
    if (this.warmup) return this.warmup
    const geometry = this.geometry ??= crownGeometry()
    const material = this.material ??= new THREE.MeshStandardMaterial({ roughness: .84, side: THREE.DoubleSide })
    const mesh = this.warmup = new THREE.InstancedMesh(geometry, material, 1)
    mesh.name = 'foliage-detail-warmup'
    mesh.castShadow = mesh.receiveShadow = true
    mesh.setColorAt(0, new THREE.Color(1, 1, 1))
    return mesh
  }

  private sameSiblings(siblings?: readonly CanopyFloor[]) {
    const next = siblings ?? []
    if (next.length !== this.siblings.length) return false
    for (let i = 0; i < next.length; i++) {
      const a = this.siblings[i], b = next[i]
      if (a.view !== b.view || a.props !== b.props || a.batches !== b.batches) return false
    }
    return true
  }

  private register(input: CanopyFrameInput) {
    const previous = this.input
    if (previous && previous.props === input.props && previous.batches === input.batches &&
      this.sameSiblings(input.siblings) &&
      previous.view.audience === 'gm' && input.view.audience === 'gm' &&
      previous.view.sourceId === input.view.sourceId && previous.view.floor.id === input.view.floor.id &&
      input.view.props.length === input.props.size) {
      const current = input.view.props, before = previous.view.props
      const shorter = current.length < before.length ? current : before
      const longer = shorter === current ? before : current
      // A new floor projection can keep all the same trees. Retain their
      // instances and linked shader only if the mounted nodes also survived.
      if ((before === current || shorter.every((_, i) => before[i] === current[i]))
        && (before.length === current.length || !longer.slice(shorter.length).some(isWindTree))
        && this.sameTreeNodes()) {
        this.input = input
        return
      }
    }
    this.reset()
    this.input = input
    const addFloor = ({ view, props, batches }: CanopyFloor) => {
      for (const prop of view.props) {
        if (prop.floorId !== view.floor.id || !isWindTree(prop)) continue
        if (view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, prop.positionMm))) continue
        const node = props.get(prop.id)
        const recipe = input.resolvePack(prop.packId)?.renderRecipe?.canopy
        if (!node || !recipe || recipe.density <= 0) continue
        const tree: Tree = { prop, node, props, batches, recipe, pixels: 0, distance2: 0, cut: 1, seen: 0 }
        const key = Math.floor(node.position.x / cellSize) + '/' + Math.floor(node.position.z / cellSize)
        const cell = this.cells.get(key)
        if (cell) cell.push(tree)
        else this.cells.set(key, [tree])
      }
    }
    addFloor(input)
    this.siblings = (input.siblings ?? []).map(sibling => {
      addFloor(sibling)
      return { view: sibling.view, props: sibling.props, batches: sibling.batches }
    })
  }

  private sameTreeNodes() {
    for (const cell of this.cells.values()) for (const tree of cell) {
      if (tree.props.get(tree.prop.id) !== tree.node) return false
    }
    return true
  }

  update(frame: EffectFrame, input: CanopyFrameInput) {
    if (frame.purpose === 'export' || frame.features?.clay
      || (frame.purpose === 'viewport' && frame.features?.detail.treeOverview !== undefined
        && frame.features.detail.treeOverview !== 'standard')) return this.reset()
    if (this.input?.view !== input.view || this.input.props !== input.props || this.input.batches !== input.batches
      || !this.sameSiblings(input.siblings)) this.register(input)
    if (!this.cells.size) return
    const { camera } = input
    const capture = frame.purpose === 'capture'
    const tier = sizeByLevel[frame.quality === 'high' || capture ? 1 : 0]
    const limit = Math.ceil(tier.trees * (capture ? 1 : frame.detailScale ?? 1))
    camera.getWorldPosition(this.eye)
    camera.getWorldDirection(this.direction)
    const frameId = ++this.seen
    const elapsed = this.last ? Math.max(0.008, Math.min(.10, frame.elapsed - this.last)) : .08
    const blend = capture ? 1 : 1 - Math.exp(-elapsed * 13)
    this.last = frame.elapsed
    this.candidates.length = 0
    const reach = 47, cell = Math.floor(this.eye.x / cellSize), row = Math.floor(this.eye.z / cellSize)
    const radius = Math.ceil(reach / cellSize)
    const ortho = camera.projectionMatrix.elements[15] > .5
    for (let z = row - radius; z <= row + radius; z++) for (let x = cell - radius; x <= cell + radius; x++) {
      for (const tree of this.cells.get(x + '/' + z) ?? []) {
        const { node, prop } = tree
        if (!node.visible || !node.parent) continue
        const height = prop.sizeMm.height * Math.abs(node.scale.y) / 1000
        const crownRadius = Math.max(prop.sizeMm.width * Math.abs(node.scale.x), prop.sizeMm.depth * Math.abs(node.scale.z)) / 2000
        this.at.copy(node.position).y += height * .70
        const d2 = this.at.distanceToSquared(this.eye)
        if (d2 > reach * reach) continue
        tree.seen = frameId
        const forward = this.clip.copy(this.at).sub(this.eye).dot(this.direction)
        tree.distance2 = d2
        tree.pixels = frame.heightPx * Math.abs(camera.projectionMatrix.elements[5]) * height / (2 * (ortho ? 1 : Math.max(.15, forward)))
        this.clip.copy(this.at).project(camera)
        const outside = .13 + 1.7 * tree.pixels / Math.max(1, frame.heightPx)
        const visible = forward >= -crownRadius && Math.abs(this.clip.x) < 1 + outside && Math.abs(this.clip.y) < 1 + outside
        const lateral2 = Math.max(0, d2 - forward * forward)
        const nearSphere = d2 < (crownRadius * 1.45) ** 2
        const nearCone = forward >= -crownRadius && forward < Math.min(6.4, crownRadius * 2.05)
          && lateral2 < (crownRadius * 1.32) ** 2
        const nearLens = !ortho && (nearSphere || nearCone)
        const target = !capture && nearLens ? .015 : 1
        this.applyCut(tree, target, blend)
        if (!frame.fast && visible && tree.cut > .35 && tree.pixels >= (capture ? 40 : tier.pixels * (this.active.has(tree) ? .79 : 1))) {
          this.candidates.push(tree)
        }
      }
    }
    for (const tree of this.cutting) if (tree.seen !== frameId) this.applyCut(tree, 1, blend)
    this.candidates.sort((a, b) => b.pixels - a.pixels || a.distance2 - b.distance2)
    let count = 0
    for (const tree of this.candidates) {
      if (count >= limit) break
      const current = this.active.get(tree)
      const crowns = this.getCrowns(tree)
      if (!crowns.length) continue
      if (current && (current.crowns !== crowns || current.budget !== tier.leaves)) this.retire(tree, current)
      const detail = this.active.get(tree) ?? this.wake(tree, crowns, tier.leaves)
      if (!detail) continue
      detail.mesh.count = capture || tree.pixels > tier.fullest ? detail.closeCount : detail.midCount
      detail.mesh.visible = true
      tree.seen = -frameId
      count++
    }
    for (const [tree, detail] of this.active) if (tree.seen !== -frameId) this.retire(tree, detail)
    this.releaseShared()
  }

  private getCrowns(tree: Tree): Crown[] {
    const model = tree.node.children.find(part => !part.userData.groundDecal && !part.userData.ignorePlacement)
    if (!tree.crowns || tree.model !== model) {
      tree.model = model
      tree.crowns = crownMeshes(tree.node)
    }
    return tree.crowns
  }

  private applyCut(tree: Tree, target: number, blend: number) {
    if (target < 1 && !this.getCrowns(tree).length) return
    tree.cut = THREE.MathUtils.lerp(tree.cut, target, blend)
    if (tree.cut < .995) {
      if (!this.cutting.has(tree)) {
        this.cutting.add(tree)
        tree.batches?.exclude(tree.node, true)
      }
    } else if (this.cutting.delete(tree)) tree.batches?.exclude(tree.node, false)
  }

  private wake(tree: Tree, crowns: Crown[], budget: number): Detail | undefined {
    const useful = crowns.filter(({ geometry }) => (geometry.index?.count ?? geometry.getAttribute('position').count) >= 3)
    if (!useful.length) return
    const total = Math.max(12, Math.round(budget * Math.min(1, tree.recipe.density)))
    const geometry = this.geometry ??= crownGeometry()
    const material = this.material ??= new THREE.MeshStandardMaterial({ roughness: .84, side: THREE.DoubleSide })
    const mesh = new THREE.InstancedMesh(geometry, material, total)
    mesh.name = 'tree-crown-individual-leaves'
    mesh.receiveShadow = mesh.castShadow = true
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false
    mesh.frustumCulled = false
    mesh.raycast = () => {}
    const seed = tree.prop.modelSeed ?? seedFor(tree.prop.id)
    const stem = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const outward = new THREE.Vector3(), localScale = new THREE.Vector3(), size = new THREE.Vector3()
    const up = new THREE.Vector3(0, 0, 1), localRotation = new THREE.Quaternion(), spin = new THREE.Quaternion()
    const local = new THREE.Matrix4(), inverse = new THREE.Matrix4()
    const tone = new THREE.Color(tree.recipe.leafTint), color = tone.clone()
    const cool = new THREE.Color().setRGB(.79, .88, 1.02), warm = new THREE.Color().setRGB(1.18, 1.09, .93)
    const light = new THREE.Color(), sample = new THREE.Color()
    tree.node.updateWorldMatrix(true, true)
    inverse.copy(tree.node.matrixWorld).invert()
    size.setFromMatrixScale(tree.node.matrixWorld)
    const parts = useful.map(crown => {
      const frame = inverse.clone().multiply(crown.matrixWorld)
      return { crown, frame, normalMatrix: new THREE.Matrix3().getNormalMatrix(frame) }
    })
    const fit = Math.max(.045, Math.min(.22, tree.prop.sizeMm.height / 1000 * .036))
    for (let i = 0; i < total; i++) {
      const n = seed + i * 347
      const { crown, frame, normalMatrix } = parts[i % parts.length]
      const index = crown.geometry.index, positions = crown.geometry.getAttribute('position')
      const triangles = Math.floor((index?.count ?? positions.count) / 3)
      const j = Math.floor(sampleUnit(n + 89) * triangles) * 3
      const ia = index ? index.getX(j) : j, ib = index ? index.getX(j + 1) : j + 1, ic = index ? index.getX(j + 2) : j + 2
      a.fromBufferAttribute(positions, ia)
      b.fromBufferAttribute(positions, ib).sub(a)
      c.fromBufferAttribute(positions, ic).sub(a)
      const r = Math.sqrt(sampleUnit(n + 241)), t = sampleUnit(n + 817)
      const wb = r * (1 - t), wc = r * t, wa = 1 - r
      stem.copy(a).addScaledVector(b, wb).addScaledVector(c, wc).applyMatrix4(frame)
      outward.crossVectors(b, c).applyNormalMatrix(normalMatrix)
      if (!outward.lengthSq()) outward.set(0, 1, 0)
      const scale = fit * (.64 + sampleUnit(n + 479) * .75)
      localScale.set(scale / Math.max(.001, size.x), scale / Math.max(.001, size.y), scale / Math.max(.001, size.z))
      stem.addScaledVector(outward, scale * .47 / Math.max(.001, size.length() / Math.sqrt(3)))
      localRotation.setFromUnitVectors(up, outward)
      spin.setFromAxisAngle(up, sampleUnit(n + 747) * Math.PI * 2)
      localRotation.multiply(spin)
      local.compose(stem, localRotation, localScale)
      mesh.setMatrixAt(i, local)
      // Sample the surface under the leaf so seeded blossoms and other crown colors carry through to the shoots.
      const surface = (Array.isArray(crown.material)
        ? crown.material[crown.geometry.groups.find(group => j >= group.start && j < group.start + group.count)?.materialIndex ?? 0]
        : crown.material) as THREE.Material & { color?: THREE.Color }
      const base = surface?.color
      const vertexColors = surface?.vertexColors && crown.geometry.getAttribute('color')
      if (vertexColors) {
        color.fromBufferAttribute(vertexColors, ia).multiplyScalar(wa)
          .add(sample.fromBufferAttribute(vertexColors, ib).multiplyScalar(wb))
          .add(sample.fromBufferAttribute(vertexColors, ic).multiplyScalar(wc))
        if (base) color.multiply(base)
      } else color.copy(base && base.getHex() !== 0xffffff ? base : tone)
      const sun = THREE.MathUtils.clamp(.5 + .43 * outward.y - .14 * outward.x + .09 * outward.z, 0, 1)
      color.multiply(light.copy(cool).lerp(warm, sun)).multiplyScalar(.92 + sampleUnit(n + 307) * .23)
      mesh.setColorAt(i, color)
    }
    this.group.add(mesh)
    const detail = { mesh, budget, closeCount: total, midCount: Math.max(8, Math.round(total * .49)), crowns }
    this.active.set(tree, detail)
    return detail
  }

  /** Place leaves in the already posed tree frame, and restore the authored silhouette after the depth and color passes. */
  render(draw: () => void) {
    for (const [tree, { mesh }] of this.active) {
      tree.node.updateWorldMatrix(true, false)
      mesh.matrixWorld.copy(tree.node.matrixWorld)
    }
    for (const tree of this.cutting) for (const crown of this.getCrowns(tree)) {
      let save = this.crownRest.get(crown)
      if (!save) {
        save = { crown, position: new THREE.Vector3(), scale: new THREE.Vector3(), visible: true }
        this.crownRest.set(crown, save)
      }
      save.position.copy(crown.position)
      save.scale.copy(crown.scale)
      save.visible = crown.visible
      this.restore.push(save)
      const origin = crown.geometry.boundingSphere ?? (crown.geometry.computeBoundingSphere(), crown.geometry.boundingSphere!)
      this.at.copy(origin.center).multiply(crown.scale).applyQuaternion(crown.quaternion)
      crown.position.addScaledVector(this.at, 1 - tree.cut)
      crown.scale.multiplyScalar(tree.cut)
      crown.visible = tree.cut > .035 && save.visible
    }
    try { draw() } finally {
      for (const { crown, position, scale, visible } of this.restore) {
        crown.position.copy(position)
        crown.scale.copy(scale)
        crown.visible = visible
        crown.updateWorldMatrix(true, false)
      }
      this.restore.length = 0
    }
  }

  private retire(tree: Tree, detail: Detail) {
    detail.mesh.removeFromParent()
    detail.mesh.dispose()
    this.active.delete(tree)
  }

  private releaseShared() {
    if (this.active.size || this.warmup) return
    this.geometry?.dispose()
    if (this.material) releaseMaterial(this.material)
    this.geometry = undefined
    this.material = undefined
  }

  private sleepAll() {
    for (const [tree, detail] of this.active) this.retire(tree, detail)
    for (const tree of this.cutting) {
      tree.cut = 1
      tree.batches?.exclude(tree.node, false)
    }
    this.cutting.clear()
    this.releaseShared()
  }

  reset() {
    this.sleepAll()
    this.input = undefined
    this.siblings = []
    this.cells.clear()
    this.candidates.length = 0
  }

  dispose() {
    this.reset()
    this.warmup?.dispose()
    this.warmup = undefined
    this.geometry?.dispose()
    if (this.material) releaseMaterial(this.material)
    this.geometry = undefined
    this.material = undefined
    this.group.removeFromParent()
  }
}
