import * as THREE from 'three'
import { pointInPolygonMm, pointInResolvedMask, pointInWaterPolygon, type PackRenderRecipe, type PointMm, type WaterEdgeV2, type WorldViewV2 } from '@sceneweave/core'
import type { EffectFrame } from './effect-frame.js'
import type { PackResolver } from './pack-context.js'
import { enclosureShader, enclosureUniforms, setEnclosureUniforms } from './enclosure-uniforms.js'
import { releaseMaterial } from './material-link.js'

type AirRecipe = NonNullable<PackRenderRecipe['air']>
type AirKind = 'smoke' | 'steam' | 'firefly' | 'dust' | 'spark'

interface AirEmitter {
  at: THREE.Vector3
  color: THREE.Color
  density: number
  seed: number
  type: AirKind
  node?: THREE.Object3D
}

export interface SceneAirInput {
  view: WorldViewV2
  architecture: THREE.Object3D
  camera: THREE.Camera
  wind: THREE.Vector2
  resolvePack: PackResolver
  /** Terrain callback in scene metres. */
  groundY?: (x: number, z: number) => number
  /** A normalized multiplier for visibility of crepuscular motes. */
  darkness?: number
}

function noise(seed: number) {
  return (Math.imul(seed ^ seed >>> 16, 0x45d9f3b) >>> 0) / 0x1_0000_0000
}

function seedOf(id: string) {
  let seed = 0
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed, 31) + id.charCodeAt(i) | 0
  return seed
}

function fitWithinView(view: WorldViewV2, p: PointMm) {
  const { x, y, width, height } = view.boundsMm
  return p.x >= x && p.x <= x + width && p.y >= y && p.y <= y + height
    && !view.privacyMasks.some(mask => pointInResolvedMask(mask, p))
}

function visibleAnchor(node: THREE.Object3D) {
  // The chimney anchor itself is an invisible marker.
  for (let parent = node.parent; parent; parent = parent.parent) if (!parent.visible) return false
  return true
}

function ownerIds(node: THREE.Object3D) {
  let roomId: unknown, buildingId: unknown
  for (let part: THREE.Object3D | null = node; part; part = part.parent) {
    roomId ??= part.userData.roomId ?? part.userData.pickTarget?.roomId
    buildingId ??= part.userData.buildingId ?? part.userData.pickTarget?.buildingId
    if (roomId && buildingId) break
  }
  return {
    roomId: typeof roomId === 'string' ? roomId : undefined,
    buildingId: typeof buildingId === 'string' ? buildingId : undefined,
  }
}

function gatherEmitters({ view, architecture, resolvePack, groundY }: SceneAirInput) {
  const emitters: AirEmitter[] = []
  const rooms = new Map(view.rooms.map(room => [room.id, room]))
  const buildings = new Map(view.buildings.map(building => [building.id, building]))
  const getAir = (packId?: string) => resolvePack(packId)?.renderRecipe?.air
  const water = view.terrainAreas.filter(area => area.kind === 'water' && area.floorId === view.floor.id)
  const world = (p: PointMm, y: number) => new THREE.Vector3(p.x / 1000, y, p.y / 1000)
  const glow = (p: PointMm, air: AirRecipe | undefined, id: string, y: number, node?: THREE.Object3D) => {
    if (!air || air.moteDensity <= 0 || !fitWithinView(view, p)) return
    emitters.push({ at: world(p, y), color: new THREE.Color(air.moteTint), density: air.moteDensity,
      seed: seedOf(id), type: air.motes ?? 'firefly', node })
  }
  architecture.traverse(node => {
    const plume = node.userData.airSource === 'chimney'
    const garden = node.userData.pickTarget?.attachmentKind === 'flowerbox'
    if (!plume && !garden) return
    const { roomId, buildingId } = ownerIds(node)
    const room = roomId && rooms.get(roomId)
    if (!room || room.floorId !== view.floor.id) return
    const building = buildings.get(buildingId ?? room.buildingId ?? '')
    const air = getAir(room.packId ?? (building ? building.packId : undefined))
    if (!air) return
    const at = node.getWorldPosition(new THREE.Vector3())
    const point = { x: Math.round(at.x * 1000), y: Math.round(at.z * 1000) }
    const key = [room.id, node.userData.pickTarget?.id, point.x, point.y].join('/')
    if (plume && fitWithinView(view, point)) emitters.push({ at, color: new THREE.Color(air.plumeTint),
      density: 1, seed: seedOf(key), type: air.plume ?? 'smoke', node })
    else if (garden) glow(point, air, key, at.y + .23, node)
  })
  for (const prop of view.props) {
    if (prop.floorId !== view.floor.id || prop.category !== 'flower-patch' || prop.growth) continue
    const air = getAir(prop.packId)
    const { x, y } = prop.positionMm
    const floor = rooms.get(prop.roomId ?? '')?.elevationMm ?? view.floor.elevationMm
    const elevation = prop.roomId ? prop.elevationMm / 1000 : (groundY?.(x / 1000, y / 1000) ?? floor / 1000)
      + (prop.elevationMm - floor) / 1000
    glow(prop.positionMm, air, prop.id, elevation + Math.min(.8, prop.sizeMm.height / 1000))
  }
  const regions = view.derivedRelations?.waterRegions
  const shores = new Map<string, WaterEdgeV2[]>()
  for (const region of regions ?? []) for (const edge of region.shores) {
    const list = shores.get(edge.sourceId)
    if (list) list.push(edge)
    else shores.set(edge.sourceId, [edge])
  }
  const containsWater = (point: PointMm) => regions
    ? regions.some(region => region.polygons.some(shape => pointInWaterPolygon(point, shape)))
    : water.some(item => pointInPolygonMm(point, item.polygonMm))
  for (const area of water) {
    const air = getAir(area.packId)
    if (!air || air.moteDensity <= 0 || area.fluid?.liquid === 'lava') continue
    const ring = area.polygonMm, seed = seedOf(area.id)
    const edges = regions ? shores.get(area.id) ?? [] : ring.map((startMm, i) => ({ startMm, endMm: ring[(i + 1) % ring.length] }))
    let count = 0
    for (const [i, { startMm: a, endMm: b }] of edges.entries()) {
      if (count >= 96) break
      const dx = b.x - a.x, dz = b.y - a.y
      const length = Math.hypot(dx, dz)
      if (length < 500) continue
      const size = Math.min(12, Math.max(1, Math.round(length / 3500)))
      for (let j = 0; j < size && count < 96; j++) {
        const t = (j + .28 + noise(seed + i * 77 + j) * .44) / size
        const x = a.x + dx * t, y = a.y + dz * t
        const d = 440 + 460 * noise(seed + i * 41 + j * 13)
        const candidate = (side: number) => ({
          x: Math.round(x + side * dz / length * d), y: Math.round(y - side * dx / length * d),
        })
        const left = candidate(1), right = candidate(-1)
        const dry = [left, right].find(point => fitWithinView(view, point) && !containsWater(point))
        if (!dry) continue
        const floor = groundY?.(dry.x / 1000, dry.y / 1000) ?? view.floor.elevationMm / 1000
        glow(dry, air, area.id + ':' + i + ':' + j, floor + .26)
        count++
      }
    }
  }
  return emitters
}

const types: Record<AirKind, number> = { smoke: 0, steam: 1, firefly: 2, dust: 3, spark: 4 }
const particleLimit = 1024
const airVertex = /* glsl */ `
  ${enclosureShader}
  attribute vec4 traits;
  attribute vec3 tint;
  uniform vec2 breeze;
  uniform float time, heightPx, fireflyLight;
  varying vec4 vTone;
  varying vec3 vGrain;
  void main() {
    float seed = traits.x;
    float type = traits.y;
    float start = traits.z;
    float variant = traits.w;
    bool plume = type < 1.5;
    float phase = time * (0.44 + variant * 0.67) + start * 7.0;
    vec3 p = position;
    vec2 localBreeze = swExteriorAir(p) ? breeze : vec2(0.0);
    float fade, worldSize;
    if (plume) {
      float steam = step(0.5, type);
      float age = fract(time * mix(0.115, 0.17, steam) + start);
      float rise = mix(2.85, 2.25, steam) * age * (0.90 + 0.18 * variant);
      float curl = age * 6.8 - time * 0.42 + seed * 2.2;
      float spread = age * mix(0.44, 0.32, steam);
      p.xz += localBreeze * (1.48 * age * age) + spread * vec2(sin(curl), cos(curl * 0.83));
      p.y += rise;
      fade = smoothstep(0.0, 0.13, age) * (1.0 - smoothstep(0.37, 0.94, age)) * mix(0.23, 0.28, steam);
      worldSize = 0.27 + age * mix(1.12, 0.95, steam);
      vGrain = vec3(seed, age, time);
    } else if (type < 2.5) {
      float flight = time * (0.62 + 0.28 * variant) + seed * 31.0;
      float pulse = pow(0.5 + 0.5 * sin(time * (0.91 + 0.48 * variant) + start * 6.3 + seed * 37.0), 2.4);
      float wander = mix(0.18, 0.43, variant);
      p.xz += wander * vec2(sin(flight) + 0.20 * sin(flight * 0.43), cos(flight * 0.81)) + localBreeze * 0.05;
      p.y += 0.16 + 0.30 * variant + 0.16 * sin(1.27 * flight);
      fade = (0.02 + 0.55 * pulse) * fireflyLight;
      worldSize = 0.052 + 0.030 * pulse;
      vGrain = vec3(seed, -type, phase);
    } else {
      float heartbeat = pow(max(0.0, sin(phase * 1.46 + seed * 79.0)), mix(2.5, 7.5, step(3.5, type)));
      float wander = mix(0.40, 1.02, variant);
      p.xz += wander * vec2(sin(phase + seed * 13.0), cos(phase * 1.17)) + localBreeze * (0.12 + 0.20 * variant);
      p.y += 0.32 + 0.34 * sin(phase * 1.36 + 6.3 * start) + 0.41 * variant;
      fade = (0.06 + heartbeat * 0.88) * 0.68;
      worldSize = 0.055 + 0.026 * heartbeat;
      vGrain = vec3(seed, -type, phase);
    }
    if (swUnderwater(p) || swSheltered(position) != swSheltered(p)) fade = 0.0;
    vec4 cameraSpace = viewMatrix * vec4(p, 1.0);
    float distance = max(0.1, -cameraSpace.z);
    float orthographic = float(projectionMatrix[3][3] > 0.5);
    fade *= smoothstep(0.35, 1.2, distance) * (1.0 - smoothstep(plume ? 29.0 : 13.0, plume ? 57.0 : 28.0, distance));
    gl_PointSize = clamp(heightPx * abs(projectionMatrix[1][1]) * 0.5 * worldSize / mix(distance, 1.0, orthographic),
      plume ? 1.0 : 2.0, plume ? 102.0 : 11.0);
    vTone = vec4(tint, fade);
    gl_Position = projectionMatrix * cameraSpace;
  }
`
const airFragment = /* glsl */ `
  varying vec4 vTone;
  varying vec3 vGrain;
  float grain(vec2 p) {
    vec2 c = floor(p), f = smoothstep(0.0, 1.0, fract(p));
    vec4 h = fract(sin(dot(c, vec2(127.1, 311.7)) + vec4(0.0, 127.1, 311.7, 438.8)) * 43758.5453);
    return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
  }
  void main() {
    vec2 p = 2.0 * gl_PointCoord - 1.0;
    float r = length(p);
    float alpha;
    vec3 color = vTone.rgb;
    if (vGrain.y >= 0.0) {
      float billow = grain(p * 2.7 + vec2(vGrain.x * 31.0, -vGrain.z * 0.17));
      float detail = grain(p * 6.1 + vec2(vGrain.x * 19.0, -vGrain.z * 0.24));
      float body = max(0.0, 1.0 - r + 0.27 * (billow - 0.5));
      alpha = body * body * (0.69 + 0.40 * detail) * (1.0 - smoothstep(0.74, 1.0, r));
      color = mix(color, vec3(1.0, 0.87, 0.69), 0.38) * (0.87 + 0.20 * billow);
    } else if (vGrain.y > -2.5) {
      float center = exp(-25.0 * r * r);
      float halo = exp(-5.5 * r * r);
      alpha = (center + 0.27 * halo) * (1.0 - smoothstep(0.72, 1.0, r));
      color = mix(color, vec3(1.0, 0.69, 0.20), 0.48) * (1.0 + 0.65 * center);
    } else {
      float center = exp(-r * r * 12.0);
      alpha = (0.58 * center + 0.52 * (1.0 - smoothstep(0.06, 0.91, r))) * (1.0 - smoothstep(0.72, 1.0, r));
      color *= mix(1.0, 2.1, center);
    }
    if (alpha * vTone.a < 0.003) discard;
    gl_FragColor = vec4(color, alpha * vTone.a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

/** Viewport-owned, depth-tested air. Two fixed buffers separate transparent smoke and additive motes. */
export class SceneAirEffects {
  readonly group = new THREE.Group()
  private readonly uniforms = {
    ...enclosureUniforms(),
    time: { value: 0 }, breeze: { value: new THREE.Vector2() },
    fireflyLight: { value: 0 }, heightPx: { value: 1 },
  }
  private readonly plume = this.create(false)
  private readonly sparks = this.create(true)
  private input?: SceneAirInput
  private sources: AirEmitter[] = []
  private readonly lastEye = new THREE.Vector3(Infinity, Infinity, Infinity)
  private readonly changed = new Set<AirEmitter>()
  private lastDensity = -1
  count = 0

  constructor() {
    this.group.name = 'scene-air-effects'
    Object.assign(this.group.userData, { sceneweaveDynamic: true, viewportOnly: true, exportExclude: true, ignorePlacement: true })
    this.group.add(this.plume, this.sparks)
    this.group.visible = false
  }

  private create(additive: boolean) {
    const geometry = new THREE.BufferGeometry()
    for (const [name, size] of [['position', 3], ['tint', 3], ['traits', 4]] as const) {
      geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(size * particleLimit), size).setUsage(THREE.DynamicDrawUsage))
    }
    geometry.setDrawRange(0, 0)
    const material = new THREE.ShaderMaterial({
      depthTest: true, depthWrite: false, transparent: true, uniforms: this.uniforms,
      vertexShader: airVertex, fragmentShader: airFragment,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    })
    const points = new THREE.Points(geometry, material)
    points.name = additive ? 'bank-and-garden-motes' : 'chimney-plumes'
    points.renderOrder = additive ? 6 : 5
    points.frustumCulled = false
    points.raycast = () => {}
    return points
  }

  /** Give each live material a first draw even on a floor with no emitters. */
  prepareWarmup(camera: THREE.PerspectiveCamera) {
    const group = new THREE.Group()
    camera.updateWorldMatrix(true, false)
    const position = new THREE.Vector3(0, 0, -Math.min(Math.max(4, camera.near * 1.1), (camera.near + camera.far) / 2))
      .applyMatrix4(camera.matrixWorld)
    const samples = [this.plume, this.sparks].map((source, i) => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(position.toArray(), 3))
      geometry.setAttribute('tint', new THREE.Float32BufferAttribute([1, 1, 1], 3))
      geometry.setAttribute('traits', new THREE.Float32BufferAttribute([.24, i ? types.dust : types.smoke, .28, .5], 4))
      geometry.setDrawRange(0, 1)
      const points = new THREE.Points(geometry, source.material)
      points.name = source.name
      points.renderOrder = source.renderOrder
      points.frustumCulled = false
      points.layers.mask = camera.layers.mask
      group.add(points)
      return points
    })
    return { group, dispose: () => {
      group.clear()
      for (const points of samples) points.geometry.dispose()
    } }
  }

  update(frame: EffectFrame, input: SceneAirInput) {
    const { camera, wind, view } = input
    if (frame.purpose === 'export' || frame.fast || (view.audience === 'player' && view.privacyMasks.length > 0)) {
      this.group.visible = false
      this.count = 0
      if (this.input?.view !== view) this.reset()
      return
    }
    if (this.input?.view !== view || this.input.architecture !== input.architecture) {
      setEnclosureUniforms(this.uniforms, view.enclosures, view.environment.globalWaterLevelMm)
      this.sources = gatherEmitters(input)
      this.changed.clear()
      this.input = input
      this.lastDensity = -1
    }
    this.uniforms.time.value = frame.elapsed
    this.uniforms.breeze.value.copy(wind).clampLength(0, 2.5)
    this.uniforms.heightPx.value = frame.heightPx
    const time = view.environment.timeOfDay
    const darkness = input.darkness ?? (time === 'night' ? 1 : time === 'dusk' ? .76 : time === 'dawn' ? .48 : .09)
    this.uniforms.fireflyLight.value = THREE.MathUtils.smoothstep(darkness, .36, .90)
    const full = !frame.features || frame.features.motion === 'off' ? frame.quality === 'high' : frame.features.motion === 'full'
    const density = frame.purpose === 'capture' ? 1 : (full ? 1 : .58) * (frame.detailScale ?? 1)
    let visibilityChanged = false
    for (const source of this.sources) {
      const shown = !source.node || visibleAnchor(source.node)
      if (this.changed.has(source) === shown) continue
      if (shown) this.changed.add(source)
      else this.changed.delete(source)
      visibilityChanged = true
    }
    const eye = camera.getWorldPosition(eyeScratch)
    if (this.lastDensity !== density || visibilityChanged || this.lastEye.distanceToSquared(eye) >= 0.64 || !Number.isFinite(this.lastEye.x)) {
      this.lastEye.copy(eye)
      this.lastDensity = density
      const nearby = [...this.changed].filter(({ at, type }) => eye.distanceToSquared(at) < (types[type] < 2 ? 60 : 33) ** 2)
      nearby.sort((a, b) => eye.distanceToSquared(a.at) - eye.distanceToSquared(b.at) || a.seed - b.seed)
      this.count = this.populate(this.plume, nearby, density, true) + this.populate(this.sparks, nearby, density, false)
    } else this.count = this.plume.geometry.drawRange.count + this.sparks.geometry.drawRange.count
    this.group.visible = this.count > 0
  }

  private populate(points: THREE.Points, sources: AirEmitter[], density: number, plume: boolean) {
    const position = points.geometry.getAttribute('position') as THREE.BufferAttribute
    const tint = points.geometry.getAttribute('tint') as THREE.BufferAttribute
    const traits = points.geometry.getAttribute('traits') as THREE.BufferAttribute
    let offset = 0
    for (const { type, at, color, density: amount, seed } of sources) {
      if ((types[type] < 2) !== plume) continue
      const count = Math.max(1, Math.round(density * amount * (plume ? 19 : 8)))
      for (let j = 0; j < count && offset < particleLimit; j++, offset++) {
        position.setXYZ(offset, at.x, at.y, at.z)
        tint.setXYZ(offset, color.r, color.g, color.b)
        traits.setXYZW(offset, noise(seed + 17 * j), types[type], (j + noise(seed - j * 51) * .68) / count, noise(seed + 811 + j * 73))
      }
      if (offset === particleLimit) break
    }
    for (const attribute of [position, tint, traits]) {
      attribute.clearUpdateRanges()
      if (!offset) continue
      attribute.addUpdateRange(0, attribute.itemSize * offset)
      attribute.needsUpdate = true
    }
    points.geometry.setDrawRange(0, offset)
    return offset
  }

  reset() {
    this.input = undefined
    this.sources = []
    this.changed.clear()
    this.lastDensity = -1
    this.count = 0
    this.plume.geometry.setDrawRange(0, 0)
    this.sparks.geometry.setDrawRange(0, 0)
    this.group.visible = false
  }

  dispose() {
    this.reset()
    this.group.removeFromParent()
    for (const points of [this.plume, this.sparks]) {
      points.geometry.dispose()
      releaseMaterial(points.material)
    }
  }
}

const eyeScratch = new THREE.Vector3()
