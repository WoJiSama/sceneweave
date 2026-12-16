import * as THREE from 'three'

const cubeEdges = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
] as const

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

  private visibleReceivers(camera: THREE.PerspectiveCamera, light: THREE.OrthographicCamera, sceneBounds?: THREE.Box3, fogFar?: number) {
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

  private extent(camera: THREE.PerspectiveCamera, light: THREE.OrthographicCamera, sceneBounds?: THREE.Box3, fogFar?: number) {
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

  update(camera: THREE.PerspectiveCamera, light: THREE.OrthographicCamera, enabled: boolean, sceneBounds?: THREE.Box3, fogFar?: number): boolean {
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
