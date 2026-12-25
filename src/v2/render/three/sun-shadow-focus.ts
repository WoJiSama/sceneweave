import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { passBudget } from './adaptive-quality.js'
import { movingMergeMembers, type MergeMember } from './merged-prop-mesh.js'

const cubeEdges = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
] as const

type ShadowFrame = {
  scene: THREE.Scene
  camera: THREE.Camera
  revision: number | string
  dynamic: boolean
  ecologyWind?: { maxSwayMm: number; windDirX: number; windDirZ: number; windStrength: number }
}

interface Caster {
  id: number
  geometry: number
  count: number
  instances: number
  positions: number
  matrix: THREE.Matrix4
}

function opaqueDepth(material: THREE.Material) {
  return material instanceof THREE.MeshStandardMaterial && material.visible && !material.transparent &&
    material.opacity === 1 && !material.wireframe && !material.displacementMap && !material.alphaMap &&
    !material.alphaTest && !material.alphaHash && !material.alphaToCoverage && !material.clippingPlanes?.length
}

/** Only a complete, contiguous partition of the same depth finish may
 * collapse to a single draw. Different colour maps don't affect opaque PCF
 * depth. Never merge across alpha, clipping, displacement or side changes. */
function uniformDepth(geometry: THREE.BufferGeometry, materials: THREE.Material[]) {
  const { groups, drawRange } = geometry
  if (groups.length < 2 || drawRange.start || drawRange.count !== Infinity) return
  const first = materials[groups[0].materialIndex ?? 0]
  let offset = 0
  for (const group of groups) {
    const material = materials[group.materialIndex ?? 0]
    if (!opaqueDepth(material) || group.start !== offset || group.count % 3 ||
      material.side !== first.side || material.shadowSide !== first.shadowSide) return
    offset += group.count
  }
  if (offset === (geometry.index?.count ?? geometry.attributes.position?.count)) return first
}

// Bound the movement of a point on the mesh since the most recent depth
// pass. Sub-texel motion accumulates until a new shadow is actually drawn.
function moved(mesh: THREE.Mesh, previous: THREE.Matrix4, tolerance: number, matrix = mesh.matrixWorld) {
  if (matrix.equals(previous)) return false
  const sphere = mesh.geometry.boundingSphere
  if (!sphere || !tolerance) return true
  const current = matrix.elements, before = previous.elements
  const { radius, center } = sphere
  for (let i = 0; i < 3; i++) {
    const dx = current[i] - before[i], dy = current[4 + i] - before[4 + i], dz = current[8 + i] - before[8 + i]
    const travel = Math.abs(current[12 + i] - before[12 + i] + dx * center.x + dy * center.y + dz * center.z)
      + radius * Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (travel > tolerance) return true
  }
  return false
}

/** Inspect the active proxy set inside the batch and wind scopes. Only the
 * directional depth can persist. Sky drift, rain, emission and waves remain
 * live and do not invalidate stationary opaque casters. */
export class SunShadowCadence {
  private last = -Infinity
  private revision = -1
  private depth = -1
  private detailRevision?: number | string
  private readonly projection = new THREE.Matrix4()
  private readonly position = new THREE.Vector3()
  private readonly target = new THREE.Vector3()
  private readonly ecologyWind = new THREE.Vector2()
  private readonly casters: Caster[] = []
  private readonly merged = new WeakMap<MergeMember, THREE.Matrix4>()
  private readonly shadowBounds = new THREE.Box3()
  reuses = 0

  /** Inside the renderer's PCF shadow callback, with the live batch masks
   * and world matrices. Keep Three's own light-space sphere test. An extra
   * box may exclude a long mesh only outside the entire light depth volume,
   * even if the caster itself is invisible to both eye and mirror. */
  drawShadowMap(lights: THREE.Light[], scene: THREE.Scene, camera: THREE.Camera, render: THREE.WebGLShadowMap['render']) {
    const light = lights[0]
    if (lights.length !== 1 || !(light instanceof THREE.DirectionalLight) || scene.overrideMaterial) {
      return render(lights, scene, camera)
    }
    const { shadow } = light
    if (!shadow.autoUpdate && !shadow.needsUpdate || shadow.getViewportCount() !== 1 ||
      shadow.updateMatrices !== THREE.LightShadow.prototype.updateMatrices) return render(lights, scene, camera)
    const layers = shadow.camera.layers.mask & ~1 ? shadow.camera.layers : camera.layers
    const grouped = new Map<THREE.Mesh, THREE.Material[]>()
    const hidden: THREE.Mesh[] = []
    const previous = new Map<THREE.BufferGeometry, THREE.Mesh>()
    // Three initializes the projection and depth convention on first use.
    const frustum = shadow.map && shadow.getFrustum()
    if (frustum) shadow.updateMatrices(light)
    try {
      scene.traverseVisible(mesh => {
        if (!mesh.castShadow || !layers.test(mesh.layers) || !(mesh instanceof THREE.Mesh) || !mesh.frustumCulled ||
          mesh.customDepthMaterial || mesh.customDistanceMaterial || mesh.morphTargetInfluences ||
          mesh.onBeforeShadow !== THREE.Object3D.prototype.onBeforeShadow ||
          mesh.onAfterShadow !== THREE.Object3D.prototype.onAfterShadow || mesh.userData.sceneweaveDynamic) return
        const prototype = Object.getPrototypeOf(mesh)
        if (prototype !== THREE.Mesh.prototype && prototype !== THREE.InstancedMesh.prototype) return
        const { geometry, material } = mesh
        if (geometry instanceof THREE.InstancedBufferGeometry) return
        if (Array.isArray(material)) {
          const depth = uniformDepth(geometry, material)
          if (!depth) return
          grouped.set(mesh, material)
          mesh.material = depth
        } else if (!opaqueDepth(material)) return
        if (prototype !== THREE.Mesh.prototype || mesh.intersectsFrustum !== THREE.Mesh.prototype.intersectsFrustum) return
        const box = geometry.boundingBox
        const outside = frustum && box && geometry.attributes.position?.version === 0 &&
          !frustum.intersectsBox(this.shadowBounds.copy(box).applyMatrix4(mesh.matrixWorld).expandByScalar(.01))
        const prior = previous.get(geometry)
        if (outside || prior && prior.material === mesh.material && prior.matrixWorld.equals(mesh.matrixWorld)) {
          hidden.push(mesh)
          mesh.castShadow = false
        } else previous.set(geometry, mesh)
      })
      render(lights, scene, camera)
    } finally {
      for (const mesh of hidden) mesh.castShadow = true
      for (const [mesh, materials] of grouped) mesh.material = materials
    }
  }

  private ecologyMoved(wind: ShadowFrame['ecologyWind'], shadow: THREE.DirectionalLightShadow, age: number, detail: number) {
    if (!wind || wind.windStrength <= 0 || age * 1000 < Math.max(160, 2 * passBudget(detail).sunMs)) return false
    const { camera, mapSize } = shadow
    const light = camera.matrixWorldInverse.elements
    const x = wind.windDirX * wind.windStrength, z = wind.windDirZ * wind.windStrength
    // The two sine terms advance by at most 2.3 amplitude units per second.
    // Project that bound into each shadow-map axis, accumulating from the last draw.
    const phaseTravel = Math.min(2, 2.3 * age)
    const sway = wind.maxSwayMm / 1000
    const exceedsHalfTexel = (axis: number, texelM: number) => {
      const a = light[axis] * this.ecologyWind.x + light[axis + 8] * this.ecologyWind.y
      const b = light[axis] * x + light[axis + 8] * z
      return sway * (Math.abs(a - b) + Math.min(Math.abs(a), Math.abs(b)) * phaseTravel) > .5 * texelM
    }
    return exceedsHalfTexel(0, (camera.right - camera.left) / (mapSize.x * camera.zoom)) ||
      exceedsHalfTexel(1, (camera.top - camera.bottom) / (mapSize.y * camera.zoom))
  }

  private movedVertices(geometry: THREE.BufferGeometry, tolerance: number, store: boolean) {
    const members = movingMergeMembers(geometry)
    if (!members) return true
    for (const member of members) {
      const prior = this.merged.get(member)
      if (store) {
        if (!member.geometry.boundingSphere) member.geometry.computeBoundingSphere()
        if (prior) prior.copy(member.matrix)
        else this.merged.set(member, member.matrix.clone())
      } else if (!prior || moved(member.source, prior, tolerance, member.matrix)) return true
    }
    return false
  }

  private changed(frame: ShadowFrame, shadow: THREE.DirectionalLightShadow, refreshMotion: boolean, store: boolean) {
    const light = shadow.camera
    const layers = (light.layers.mask & ~1) ? light.layers : frame.camera.layers
    const tolerance = frame.dynamic
      ? .5 * Math.min((light.right - light.left) / shadow.mapSize.x, (light.top - light.bottom) / shadow.mapSize.y)
      : 0
    let count = 0, dirty = false
    frame.scene.traverseVisible(node => {
      if (dirty || !node.castShadow || !layers.test(node.layers) || !(node instanceof THREE.Mesh)) return
      const geometry = node.geometry
      const position = geometry.attributes.position
      const positions = position instanceof THREE.InterleavedBufferAttribute ? position.data.version : position?.version ?? 0
      const instances = node instanceof THREE.InstancedMesh ? node.instanceMatrix.version : 0
      const size = node instanceof THREE.InstancedMesh ? node.count : geometry.drawRange.count
      const i = count++, old = this.casters[i]
      if (store && positions) this.movedVertices(geometry, tolerance, true)
      if (store && old) {
        old.id = node.id
        old.geometry = geometry.id
        old.count = size
        old.instances = instances
        old.positions = positions
        old.matrix.copy(node.matrixWorld)
      } else if (store) {
        this.casters[i] = { id: node.id, geometry: geometry.id, count: size, instances, positions, matrix: node.matrixWorld.clone() }
      } else {
        dirty = !old || old.id !== node.id || old.geometry !== geometry.id || old.count !== size
          || refreshMotion && (old.positions !== positions && this.movedVertices(geometry, tolerance, false) || old.instances !== instances
            || node instanceof THREE.SkinnedMesh || node instanceof THREE.BatchedMesh
            || !!node.morphTargetInfluences?.some(Number) || moved(node, old.matrix, tolerance))
      }
    })
    if (store) this.casters.length = count
    return dirty || count !== this.casters.length
  }

  render(sun: THREE.DirectionalLight, elapsed: number, detail: number, revision: number, draw: () => void, frame?: ShadowFrame | false) {
    const shadow = sun.shadow
    const available = frame !== false && (!!frame || detail < 1) && sun.castShadow && shadow.autoUpdate
    const age = elapsed - this.last
    const refreshMotion = 1000 * age >= passBudget(detail).sunMs
    if (available && shadow.map && !shadow.needsUpdate && revision === this.revision
      && this.depth === shadow.map.texture.id && this.detailRevision === (frame ? frame.revision : undefined)
      && this.projection.equals(shadow.camera.projectionMatrix)
      && this.position.equals(sun.position) && this.target.equals(sun.target.position)
      && age >= 0 && Number.isFinite(age) && (frame ? !this.ecologyMoved(frame.ecologyWind, shadow, age, detail) &&
        !this.changed(frame, shadow, refreshMotion || !frame.dynamic, false)
        : age < .025 + .1 * (1 - detail))) {
      shadow.autoUpdate = false
      try {
        draw()
        this.reuses++
      } finally {
        shadow.autoUpdate = true
      }
      return
    }
    this.last = -Infinity
    draw()
    if (available && shadow.map && !shadow.needsUpdate) {
      this.last = elapsed
      this.revision = revision
      this.depth = shadow.map.texture.id
      this.detailRevision = frame ? frame.revision : undefined
      const wind = frame ? frame.ecologyWind : undefined
      this.ecologyWind.set(wind ? wind.windDirX * wind.windStrength : 0, wind ? wind.windDirZ * wind.windStrength : 0)
      if (frame) this.changed(frame, shadow, true, true)
      this.projection.copy(shadow.camera.projectionMatrix)
      this.position.copy(sun.position)
      this.target.copy(sun.target.position)
    }
  }
}

function createCorners() {
  return Array.from({ length: 8 }, () => new THREE.Vector3())
}

function setCorners(corners: THREE.Vector3[], x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  corners.forEach((point, i) => point.set(i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0))
}

function includeClippedEdge(
  a: THREE.Vector3, b: THREE.Vector3, planes: readonly THREE.Plane[], output: THREE.Box2, point: THREE.Vector3, toLight?: THREE.Matrix4,
) {
  let enter = 0, exit = 1
  for (const plane of planes) {
    const from = plane.distanceToPoint(a) + 1e-6
    const to = plane.distanceToPoint(b) + 1e-6
    if (from < 0 && to < 0) return
    if (from < 0) enter = Math.max(enter, from / (from - to))
    else if (to < 0) exit = Math.min(exit, from / (from - to))
    if (enter > exit) return
  }
  for (let i = 0; i < 2; i++) {
    point.lerpVectors(a, b, i === 0 ? enter : exit)
    if (toLight) point.applyMatrix4(toLight)
    output.min.x = Math.min(output.min.x, point.x)
    output.min.y = Math.min(output.min.y, point.y)
    output.max.x = Math.max(output.max.x, point.x)
    output.max.y = Math.max(output.max.y, point.y)
  }
}

function area(box: THREE.Box2) {
  return (box.max.x - box.min.x) * (box.max.y - box.min.y)
}

function boxPlanes() {
  return [
    new THREE.Plane(new THREE.Vector3(1, 0, 0)), new THREE.Plane(new THREE.Vector3(-1, 0, 0)),
    new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Plane(new THREE.Vector3(0, -1, 0)),
    new THREE.Plane(new THREE.Vector3(0, 0, 1)), new THREE.Plane(new THREE.Vector3(0, 0, -1)),
  ]
}

function setClipBox(corners: THREE.Vector3[], planes: THREE.Plane[], min: THREE.Vector3, max: THREE.Vector3) {
  setCorners(corners, min.x, max.x, min.y, max.y, min.z, max.z)
  for (const [i, value] of [-min.x, max.x, -min.y, max.y, -min.z, max.z].entries()) planes[i].constant = value
}

export function hasShadowReceiver(object: THREE.Object3D): boolean {
  return object.visible && (object.receiveShadow || object.children.some(hasShadowReceiver))
}

/** Crop the directional shadow map around the visible part of its original receiver volume. */
export class SunShadowFocus {
  private readonly overview = new THREE.Box2()
  private readonly receivers = new THREE.Box2()
  private readonly focus = new THREE.Box2()
  private readonly candidate = new THREE.Box2()
  private readonly viewClip = new THREE.Matrix4()
  private readonly frustum = new THREE.Frustum()
  private readonly fogPlane = new THREE.Plane()
  private readonly clearPlanes = [...this.frustum.planes, this.fogPlane]
  private readonly viewCorners = createCorners()
  private readonly originalCorners = createCorners()
  private readonly originalPlanes = boxPlanes()
  private readonly sceneCorners = createCorners()
  private readonly scenePlanes = boxPlanes()
  private readonly point = new THREE.Vector3()

  configure(camera: THREE.OrthographicCamera) {
    const { left, right, bottom, top, near, far } = camera
    this.overview.min.set(left, bottom)
    this.overview.max.set(right, top)
    const depthPadding = Math.max(1, (far - near) * 0.01)
    setClipBox(this.originalCorners, this.originalPlanes,
      new THREE.Vector3(left, bottom, -far - depthPadding), new THREE.Vector3(right, top, -near + depthPadding))
  }

  private visibleReceivers(camera: RenderCamera, light: THREE.OrthographicCamera, sceneBounds?: THREE.Box3, fogFar?: number) {
    camera.updateWorldMatrix(true, false)
    const clip = this.viewClip.copy(camera.matrixWorldInverse)
    if (sceneBounds) setClipBox(this.sceneCorners, this.scenePlanes, sceneBounds.min, sceneBounds.max)
    else clip.multiply(light.matrixWorld)
    // Stop the *receiving* frustum where linear fog becomes opaque. Keep the
    // full light depth, including off-camera trees casting into the foreground.
    const shorten = fogFar !== undefined && fogFar > camera.near && fogFar < camera.far
    if (shorten) {
      const m = clip.elements
      this.fogPlane.setComponents(m[2], m[6], m[10], m[14] + fogFar)
    }
    clip.premultiply(camera.projectionMatrix)
    this.frustum.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth)
    clip.invert()
    const zeroToOne = camera.coordinateSystem === THREE.WebGPUCoordinateSystem || camera.reversedDepth
    const low = zeroToOne ? 0 : -1
    const near = camera.reversedDepth ? 1 : low
    const far = shorten ? this.point.set(0, 0, -fogFar).applyMatrix4(camera.projectionMatrix).z : camera.reversedDepth ? low : 1
    setCorners(this.viewCorners, -1, 1, -1, 1, near, far)
    for (const point of this.viewCorners) point.applyMatrix4(clip)

    this.receivers.makeEmpty()
    const corners = sceneBounds ? this.sceneCorners : this.originalCorners
    const planes = sceneBounds ? this.scenePlanes : this.originalPlanes
    const toLight = sceneBounds ? light.matrixWorldInverse : undefined
    // Each intersection vertex lies on an edge of either the view frustum or the receiver box.
    for (const [a, b] of cubeEdges) {
      includeClippedEdge(corners[a], corners[b], shorten ? this.clearPlanes : this.frustum.planes, this.receivers, this.point, toLight)
      includeClippedEdge(this.viewCorners[a], this.viewCorners[b], planes, this.receivers, this.point, toLight)
    }
    return this.receivers
  }

  private extent(camera: RenderCamera, light: THREE.OrthographicCamera, sceneBounds?: THREE.Box3, fogFar?: number) {
    const visible = this.visibleReceivers(camera, light, sceneBounds, fogFar)
    if (visible.isEmpty() || !Number.isFinite(area(visible))) return this.overview
    // Leave room for shadow filtering and keep the same frame through small camera motions.
    const span = Math.max(visible.max.x - visible.min.x, visible.max.y - visible.min.y)
    const required = visible.expandByScalar(Math.max(2, span * 0.008)).intersect(this.overview)
    if (required.isEmpty()) return this.overview
    const padding = Math.max(4, Math.sqrt(area(required)) * 0.1)
    const snap = 8
    this.candidate.min.set(Math.floor((required.min.x - padding) / snap) * snap, Math.floor((required.min.y - padding) / snap) * snap)
    this.candidate.max.set(Math.ceil((required.max.x + padding) / snap) * snap, Math.ceil((required.max.y + padding) / snap) * snap)
    const candidate = this.candidate.intersect(this.overview)
    if (area(candidate) >= area(this.overview) * 0.8) return this.overview
    if (!this.focus.isEmpty() && this.overview.containsBox(this.focus) && this.focus.containsBox(required)
      && area(this.focus) <= area(candidate) * 1.5) return this.focus
    return this.focus.copy(candidate)
  }

  update(camera: RenderCamera, light: THREE.OrthographicCamera, enabled: boolean, sceneBounds?: THREE.Box3, fogFar?: number): boolean {
    if (this.overview.isEmpty()) return false
    const extent = enabled ? this.extent(camera, light, sceneBounds, fogFar) : this.overview
    if (light.left === extent.min.x && light.right === extent.max.x && light.bottom === extent.min.y && light.top === extent.max.y) return false
    light.left = extent.min.x
    light.right = extent.max.x
    light.bottom = extent.min.y
    light.top = extent.max.y
    // Keep the original depth range. Objects outside the eye's view can still cast into the visible receivers.
    light.updateProjectionMatrix()
    return true
  }
}
