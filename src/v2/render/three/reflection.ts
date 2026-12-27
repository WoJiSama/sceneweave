import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { passBudget } from './adaptive-quality.js'
import type { PlanRing } from './architecture.js'
import { fluidMirror } from './fluid-material.js'
import { captureScene } from './refraction.js'
import type { TerrainScene } from './terrain.js'

const maxDistance = 64
const minPixels = 144
const maxTargets = 2
const clipPlanes = [
  (p: THREE.Vector4) => p.w + p.x, (p: THREE.Vector4) => p.w - p.x,
  (p: THREE.Vector4) => p.w + p.y, (p: THREE.Vector4) => p.w - p.y,
  (p: THREE.Vector4) => p.w + p.z, (p: THREE.Vector4) => p.w - p.z,
]

/** Clip before the perspective divide. The signed area also works for
 * concave outlines whose visible spans separate at the edge of the view. */
function projectedArea(ring: PlanRing, elevation: number, projection: THREE.Matrix4, bounds?: THREE.Box2) {
  let polygon = ring.map(([x, z]) => new THREE.Vector4(x, elevation, z, 1).applyMatrix4(projection))
  for (const distance of clipPlanes) {
    if (!polygon.length) return 0
    const clipped: THREE.Vector4[] = []
    let a = polygon[polygon.length - 1], da = distance(a)
    for (const b of polygon) {
      const db = distance(b)
      if ((da < 0) !== (db < 0)) clipped.push(a.clone().lerp(b, da / (da - db)))
      if (db >= 0) clipped.push(b)
      a = b
      da = db
    }
    polygon = clipped
  }
  let twiceArea = 0
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length]
    twiceArea += (a.x * b.y - a.y * b.x) / Math.max(0.000001, a.w * b.w)
    if (bounds && a.w > 0) {
      const x = a.x / a.w, y = a.y / a.w
      bounds.min.x = Math.min(bounds.min.x, x)
      bounds.max.x = Math.max(bounds.max.x, x)
      bounds.min.y = Math.min(bounds.min.y, y)
      bounds.max.y = Math.max(bounds.max.y, y)
    }
  }
  return Math.abs(twiceArea) / 8
}

/** On a level surface the reflected view reverses screen X only. Guard
 * the shore against ripple displacement, then align to whole pixel blocks
 * so the centre and sample density match the original half-size mirror. */
function mirrorWindow(bounds: THREE.Box2, width: number, height: number) {
  const lo = (x: number, size: number) => Math.max(0, Math.floor((.435 + .5 * x) * size / 32) * 32)
  const hi = (x: number, size: number) => Math.min(size, Math.ceil((.565 + .5 * x) * size / 32) * 32)
  const x = lo(-bounds.max.x, width), y = lo(bounds.min.y, height)
  const w = hi(-bounds.min.x, width) - x, h = hi(bounds.max.y, height) - y
  return new THREE.Vector4(x / width, y / height, w / width, h / height)
}

/** Reflect a perspective camera across the actual water plane. The modified
 * near row clips submerged meshes before rasterization, including shadowed geometry. */
export function mirrorWaterCamera(source: RenderCamera, mirror: RenderCamera, y: number) {
  source.updateWorldMatrix(true, false)
  if (mirror instanceof THREE.OrthographicCamera && source instanceof THREE.OrthographicCamera) mirror.copy(source, false)
  else if (mirror instanceof THREE.PerspectiveCamera && source instanceof THREE.PerspectiveCamera) mirror.copy(source, false)
  else return false
  mirror.matrixAutoUpdate = mirror.matrixWorldAutoUpdate = true
  mirror.scale.setScalar(1)
  mirror.position.setFromMatrixPosition(source.matrixWorld)
  mirror.position.y = 2 * y - mirror.position.y
  mirror.up.setFromMatrixColumn(source.matrixWorld, 1)
  mirror.up.y *= -1
  const target = source.getWorldDirection(new THREE.Vector3())
  target.y *= -1
  mirror.lookAt(target.add(mirror.position))
  mirror.updateMatrixWorld(true)

  // Keep coplanar bed and bank faces out of the capture at grazing angles.
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(y + 0.001)).applyMatrix4(mirror.matrixWorldInverse)
  const clip = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
  const farCorner = new THREE.Vector4(Math.sign(clip.x), Math.sign(clip.y), 1, 1).applyMatrix4(source.projectionMatrixInverse)
  const denominator = clip.dot(farCorner)
  if (denominator <= 0.00001 || !Number.isFinite(denominator)) return false
  clip.multiplyScalar(2 / denominator)
  const projection = mirror.projectionMatrix.elements
  projection[2] = clip.x - projection[3]
  projection[6] = clip.y - projection[7]
  projection[10] = clip.z - projection[11]
  projection[14] = clip.w - projection[15]
  mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert()
  return true
}

type MirrorMaterial = NonNullable<ReturnType<typeof fluidMirror>>
type ShadowLight = THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight

/** In r187 the null sampler for PCF is a 1x1 depth texture with
 * AlwaysCompare. A mirror without valid depth can therefore use the main
 * shader and the same light count without binding any outgoing depth. */
export function sharesMirrorShadowPrograms(renderer: THREE.WebGLRenderer) {
  return renderer.shadowMap.type === THREE.PCFShadowMap
}

type Body = { mirror: MirrorMaterial; weight: number }
type Plane = { y: number; area: number; bodies: Body[]; bounds: THREE.Box2; window: THREE.Vector4 }
type MirrorFrame = {
  stable: boolean
  revision: number | string
  elapsed: number
  dynamic: boolean
  detail: number
  shadowDrawn?: boolean
}
type Reflection = {
  target: THREE.WebGLRenderTarget
  reflected: THREE.Matrix4
  view: THREE.Matrix4
  projection: THREE.Matrix4
  generation?: number
  revision?: number | string
  capturedAt?: number
  layers?: number
  window?: THREE.Vector4
  deferred?: boolean
  y: number
  used: number
}

function visibleTo(node: THREE.Object3D, camera: THREE.Camera) {
  if (!node.layers.test(camera.layers)) return false
  for (let next: THREE.Object3D | null = node; next; next = next.parent) {
    if (!next.visible) return false
  }
  return true
}

export class ReflectionPass {
  private readonly reflections = new Map<number, Reflection>()
  private readonly coverageBySurface = new WeakMap<THREE.Mesh, {
    outlines: PlanRing[][]; elevation: number; projection: THREE.Matrix4; extent: THREE.Box2; area: number
  }>()
  private readonly perspectiveMirror = new THREE.PerspectiveCamera()
  private readonly orthoMirror = new THREE.OrthographicCamera()
  private readonly sourceProjection = new THREE.Matrix4()
  private readonly localProjection = new THREE.Matrix4()
  private readonly crop = new THREE.Matrix4()
  private readonly extent = new THREE.Box2()
  private readonly viewport = new THREE.Vector4()
  private readonly eye = new THREE.Vector3()
  private readonly bounds = new THREE.Box3()
  private readonly waterProbe = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0), 0, .04)
  private readonly active = new Set<MirrorMaterial>()
  private terrain?: TerrainScene
  private serial = 0
  private rendering = false
  captures = 0
  calls = 0
  triangles = 0

  get targetBytes() {
    let bytes = 0
    for (const { target } of this.reflections.values()) {
      bytes += target.width * target.height * (target.texture.type === THREE.HalfFloatType ? 12 : 8)
    }
    return bytes
  }

  release(): void {
    this.clearMaterials()
    for (const frame of this.reflections.values()) frame.target.dispose()
    this.reflections.clear()
    this.terrain = undefined
    this.captures = this.calls = this.triangles = 0
  }

  private clearMaterials() {
    for (const material of this.active) {
      material.weight.value = 0
      material.texture.value = null
    }
    this.active.clear()
  }

  private coverage(surface: THREE.Mesh, bounds: THREE.Box3, y: number) {
    const outlines: PlanRing[][] | undefined = surface.userData.fluidOutline
    this.extent.makeEmpty()
    if (!outlines) {
      const { min, max } = this.bounds
      return projectedArea([[min.x, min.z], [max.x, min.z], [max.x, max.z], [min.x, max.z]], y, this.sourceProjection, this.extent)
    }
    this.localProjection.multiplyMatrices(this.sourceProjection, surface.matrixWorld)
    const elevation = (bounds.min.y + bounds.max.y) * .5
    // Shoreline edits install new resolved rings. Waves and moving objects
    // can require a fresh mirror image without changing the clipped outline.
    const cached = this.coverageBySurface.get(surface)
    if (cached && cached.outlines === outlines && cached.elevation === elevation && cached.projection.equals(this.localProjection)) {
      this.extent.copy(cached.extent)
      return cached.area
    }
    let area = 0
    for (const rings of outlines) {
      for (let i = 0; i < rings.length; i++) {
        area += (i ? -1 : 1) * projectedArea(rings[i], elevation, this.localProjection, i ? undefined : this.extent)
      }
    }
    area = Math.max(0, Math.min(1, area))
    if (cached) {
      cached.outlines = outlines
      cached.elevation = elevation
      cached.projection.copy(this.localProjection)
      cached.extent.copy(this.extent)
      cached.area = area
    } else this.coverageBySurface.set(surface, {
      outlines, elevation, area, projection: this.localProjection.clone(), extent: this.extent.clone(),
    })
    return area
  }

  private planes(surfaces: readonly THREE.Mesh[], camera: RenderCamera, pixels: number) {
    const levels = new Map<number, Plane>()
    const maxRange = Math.min(maxDistance, camera.far)
    this.eye.setFromMatrixPosition(camera.matrixWorld)
    this.sourceProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    for (const surface of surfaces) {
      const mirror = fluidMirror(surface.material)
      if (!mirror?.enabled || mirror.style.x <= 0 || !visibleTo(surface, camera)) continue
      if (!surface.geometry.boundingBox) surface.geometry.computeBoundingBox()
      const bounds = surface.geometry.boundingBox
      if (!bounds || bounds.isEmpty()) continue
      this.bounds.copy(bounds).applyMatrix4(surface.matrixWorld)
      const y = (this.bounds.min.y + this.bounds.max.y) * 0.5
      if (this.bounds.max.y - this.bounds.min.y > 0.005) continue
      if (this.eye.y <= y + .008) {
        if (this.eye.x >= this.bounds.min.x && this.eye.x <= this.bounds.max.x &&
            this.eye.z >= this.bounds.min.z && this.eye.z <= this.bounds.max.z) {
          this.waterProbe.layers.mask = camera.layers.mask
          this.waterProbe.ray.origin.set(this.eye.x, y + .02, this.eye.z)
          if (this.waterProbe.intersectObject(surface, false).length) return new Map<number, Plane>()
        }
        continue
      }
      const distance = this.bounds.distanceToPoint(this.eye)
      if (distance >= maxRange) continue
      const area = this.coverage(surface, bounds, y) * pixels
      if (area < minPixels) continue
      const level = Math.round(y * 1000)
      let plane = levels.get(level)
      if (!plane) {
        plane = { y, area: 0, bodies: [], bounds: new THREE.Box2(), window: new THREE.Vector4(0, 0, 1, 1) }
        levels.set(level, plane)
      }
      plane.bounds.union(this.extent)
      plane.area += area
      const weight = (1 - THREE.MathUtils.smoothstep(distance, maxRange * 0.66, maxRange))
        * THREE.MathUtils.smoothstep(area, minPixels, minPixels * 5)
      plane.bodies.push({ mirror, weight })
    }
    return levels
  }

  private target(level: number, width: number, height: number, renderer: THREE.WebGLRenderer, y: number) {
    let reflection = this.reflections.get(level)
    if (!reflection) {
      if (this.reflections.size === maxTargets) {
        const oldest = [...this.reflections].sort(([, a], [, b]) => a.used - b.used)[0]
        oldest[1].target.dispose()
        this.reflections.delete(oldest[0])
      }
      const target = new THREE.WebGLRenderTarget(width, height, {
        type: renderer.extensions?.has('EXT_color_buffer_float') ? THREE.HalfFloatType : THREE.UnsignedByteType,
      })
      target.texture.name = 'Sceneweave planar water reflection'
      reflection = { target, reflected: new THREE.Matrix4(), view: new THREE.Matrix4(), projection: new THREE.Matrix4(), y, used: 0 }
      this.reflections.set(level, reflection)
    }
    reflection.target.setSize(width, height)
    return reflection
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: RenderCamera, terrain: TerrainScene,
    enabled: boolean, helpers: readonly (THREE.Object3D | undefined)[], draw: () => void, reuse = false, generation = 0,
    siblings?: readonly TerrainScene[], policy?: MirrorFrame): void {
    if (this.rendering) return
    this.captures = this.calls = this.triangles = 0
    // All opaque storeys compete for one capture, regardless of the active editing floor.
    const budget = passBudget(policy?.detail)
    const allowed = enabled && budget.mirrorArea < 1 && terrain.allowFluidReflection && !scene.overrideMaterial && !camera.reversedDepth
      && !siblings?.some(t => !t.allowFluidReflection)
      && (terrain.fluidSurfaces.length > 0 || siblings?.some(t => t.fluidSurfaces.length))
    if (this.terrain !== terrain || !allowed) this.release()
    if (!allowed) {
      draw()
      return
    }
    this.terrain = terrain
    const output = renderer.getRenderTarget() ?? renderer.domElement
    const viewport = renderer.getCurrentViewport?.(this.viewport)
    const pixelWidth = viewport?.z || output.width, pixelHeight = viewport?.w || output.height
    const ratio = budget.detail < .85 ? .375 : .5
    const width = Math.max(1, Math.ceil(pixelWidth * ratio)), height = Math.max(1, Math.ceil(pixelHeight * ratio))
    camera.updateWorldMatrix(true, false)
    const surfaces = siblings?.length ? [...terrain.fluidSurfaces, ...siblings.flatMap(t => t.fluidSurfaces)] : terrain.fluidSurfaces
    if (scene.matrixWorldAutoUpdate) for (const surface of surfaces) surface.updateWorldMatrix(true, false)
    const pixels = pixelWidth * pixelHeight
    const levels = this.planes(surfaces, camera, pixels)
    const threshold = Math.max(minPixels, policy ? budget.mirrorArea * pixels : minPixels)
    for (const [level, plane] of levels) {
      if (plane.area < threshold) levels.delete(level)
      else if (policy && !camera.projectionMatrix.elements[8] && !plane.bounds.isEmpty()) {
        plane.window = mirrorWindow(plane.bounds, width, height)
      }
    }
    const next = [...levels].sort(([aKey, a], [bKey, b]) => b.area - a.area || aKey - bKey)[0]
    const valid = (frame: Reflection | undefined, plane: Plane): frame is Reflection =>
      frame?.generation === generation && frame.layers === camera.layers.mask &&
      frame.revision === policy?.revision && Math.abs(frame.y - plane.y) < 0.0005 &&
      frame.window?.equals(plane.window) === true &&
      frame.target.width === Math.round(width * plane.window.z) && frame.target.height === Math.round(height * plane.window.w) &&
      frame.view.equals(camera.matrixWorld) && frame.projection.equals(camera.projectionMatrix)
    // Global waves and fog keep animating without invalidating reflected
    // buildings. A narrow stream tolerates slower refresh of moving objects
    // than a lake. Never use a stale projection when the camera moves.
    const current = (frame: Reflection, plane: Plane, dominant = false) => {
      if (reuse && (!policy || frame.capturedAt !== undefined)) return true
      if (!policy?.stable || frame.capturedAt === undefined) return false
      const age = (policy.elapsed - frame.capturedAt) * 1000
      const interval = budget.mirrorMs * (plane.area < pixels * .04 ? 3 : 1)
      if (age < 0) return false
      if (!policy.dynamic || age < interval) return true
      // Stagger animation refreshes by at most one frame. Invalid snapshots
      // (including camera moves, edits and an audience switch) never wait.
      if (!dominant || !policy.shadowDrawn || frame.deferred || age > interval + 40) return false
      frame.deferred = true
      return true
    }
    const mirror = camera instanceof THREE.OrthographicCamera ? this.orthoMirror : this.perspectiveMirror
    this.rendering = true
    try {
      if (next) {
        const [level, plane] = next
        const prior = this.reflections.get(level)
        if (!(valid(prior, plane) && current(prior, plane, true)) && mirrorWaterCamera(camera, mirror, plane.y)) {
          const depthReady = !renderer.shadowMap.autoUpdate && !renderer.shadowMap.needsUpdate
          const sameSource = prior?.generation === generation && prior.revision === policy?.revision && policy?.stable
          const { x, y, z: w, w: h } = plane.window
          this.crop.makeScale(1 / w, 1 / h, 1).setPosition((1 - 2 * x - w) / w, (1 - 2 * y - h) / h, 0)
          mirror.projectionMatrix.premultiply(this.crop)
          mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert()
          const frame = this.target(level, Math.round(width * w), Math.round(height * h), renderer, plane.y)
          frame.generation = undefined
          const excluded = new Set([...helpers, ...surfaces])
          const pending: ShadowLight[] = []
          for (const other of siblings ?? []) {
            excluded.add(other.grass?.group)
            for (const effect of other.fluidEffects) excluded.add(effect)
          }
          scene.traverseVisible(node => {
            if (node instanceof THREE.Points || node instanceof THREE.Sprite || node.userData.reflectionExclude === true ||
                (node instanceof THREE.Mesh && fluidMirror(node.material))) excluded.add(node)
            // Legacy colour draws still need the mirror first. Never sample
            // a depth map left by the previous floor, audience or projection.
            if (!depthReady && node.castShadow && (node instanceof THREE.DirectionalLight ||
                node instanceof THREE.PointLight || node instanceof THREE.SpotLight) &&
                (!sameSource || !node.shadow.map || node.shadow.needsUpdate)) pending.push(node)
          })
          captureScene(renderer, frame.target, excluded, () => {
            const sky = scene.getObjectByName('sky-dome')
            const skyPosition = sky && visibleTo(sky, mirror) ? sky.position.clone() : undefined
            const masks = pending.length && sharesMirrorShadowPrograms(renderer)
              ? pending.map(({ shadow }) => ({ shadow, map: shadow.map, intensity: shadow.intensity })) : undefined
            try {
              if (masks) {
                for (const { shadow } of masks) {
                  shadow.map = null
                  shadow.intensity = 0
                }
              } else for (const light of pending) light.castShadow = false
              if (sky && skyPosition) {
                // The small dome must enclose the reflected eye so the horizon fills the target.
                sky.position.copy(mirror.position)
                sky.parent?.worldToLocal(sky.position)
                sky.updateWorldMatrix(false, false)
              }
              renderer.render(scene, mirror)
            } finally {
              if (masks) {
                for (const { shadow, map, intensity } of masks) {
                  shadow.map = map
                  shadow.intensity = intensity
                }
              } else for (const light of pending) light.castShadow = true
              if (sky && skyPosition) {
                sky.position.copy(skyPosition)
                sky.updateWorldMatrix(false, false)
              }
            }
            this.captures = 1
            this.calls = renderer.info.render.calls
            this.triangles = renderer.info.render.triangles
          }, false)
          frame.reflected.multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse)
          frame.view.copy(camera.matrixWorld)
          frame.projection.copy(camera.projectionMatrix)
          frame.layers = camera.layers.mask
          frame.window = plane.window
          frame.deferred = false
          frame.revision = policy?.revision
          frame.capturedAt = policy?.stable && !pending.length ? policy.elapsed : undefined
          frame.y = plane.y
          frame.generation = generation
        }
      }
      for (const [level, plane] of levels) {
        const frame = this.reflections.get(level)
        if (!valid(frame, plane) || (level !== next?.[0] && !current(frame, plane))) continue
        frame.used = ++this.serial
        for (const { mirror, weight } of plane.bodies) {
          mirror.texture.value = frame.target.texture
          mirror.projection.value.copy(frame.reflected)
          mirror.viewport.value.copy(plane.window)
          mirror.weight.value = mirror.style.x * weight * THREE.MathUtils.smoothstep(plane.area, threshold, threshold * 2)
          this.active.add(mirror)
        }
      }
      draw()
    } finally {
      this.clearMaterials()
      this.rendering = false
    }
  }
}
