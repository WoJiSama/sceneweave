import type * as THREE from 'three'
import type { WorldViewV2 } from '@sceneweave/core'
import { compileColliders, createTerrainProvider } from '@sceneweave/terrain'
import {
  computeFogOfWarGrid, defaultPhysics, eyeHeight, insetCoordinate, overlapsFootprint, resolveCharacterMove,
  walkthroughSchema, type CharacterMotionState, type WalkthroughState,
} from './model.js'

export interface Walkthrough3DContext {
  readonly three: typeof THREE
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly controls: { enabled: boolean; target: THREE.Vector3 }
  readonly renderer: Pick<THREE.WebGLRenderer, 'domElement'>
  readonly view: WorldViewV2 | null
  readonly state: WalkthroughState | undefined
}

// The host passes the same filtered snapshot to its capsule and layer. A late mount can read the
// current local override, and unrelated workspaces or audiences never receive its events.
class PreviewChannel {
  local?: Partial<WalkthroughState>
  private readonly listeners = new Set<(reset: boolean) => void>()
  subscribe(listener: (reset: boolean) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  setLocal(local?: Partial<WalkthroughState>) {
    if (this.local === local) return
    this.local = local
    for (const listener of this.listeners) listener(false)
  }
  resetExplored() { for (const listener of this.listeners) listener(true) }
}
const previews = new WeakMap<WorldViewV2, PreviewChannel>()
export function previewFor(view: WorldViewV2) {
  let channel = previews.get(view)
  if (!channel) { channel = new PreviewChannel(); previews.set(view, channel) }
  return channel
}
export function resetExplored(view: WorldViewV2) { previewFor(view).resetExplored() }

function collisionWorld(view: WorldViewV2) {
  const terrain = createTerrainProvider(view)
  return { terrain, bounds: terrain.getBounds(), colliders: compileColliders(view, { terrain }) }
}
type CollisionWorld = ReturnType<typeof collisionWorld>

function sameEntries(a: readonly unknown[], b: readonly unknown[]) {
  return a === b || (a.length === b.length && a.every((entry, i) => entry === b[i]))
}

function sameGeometry(a: WorldViewV2, b: WorldViewV2) {
  const h = a.floor.heightfield, k = b.floor.heightfield
  return a.floor.elevationMm === b.floor.elevationMm && sameEntries(a.walls, b.walls) && sameEntries(a.rooms, b.rooms) &&
    sameEntries(a.paths, b.paths) && sameEntries(a.props, b.props) && sameEntries(a.terrainAreas, b.terrainAreas) &&
    (h === k || (h && k && h.cols === k.cols && h.rows === k.rows && h.cellSizeMm === k.cellSizeMm &&
      h.originMm.x === k.originMm.x && h.originMm.y === k.originMm.y && sameEntries(h.rleMm, k.rleMm)))
}

function spawnCharacter({ terrain, bounds, colliders }: CollisionWorld, target: { x: number; z: number }): CharacterMotionState {
  const { radius, height } = defaultPhysics
  const at = (x: number, z: number) => {
    x = insetCoordinate(x, bounds.minX, bounds.maxX, radius)
    z = insetCoordinate(z, bounds.minZ, bounds.maxZ, radius)
    return { x, z, y: terrain.getHeightAt(x, z), vy: 0, grounded: true }
  }
  const clear = ({ x, y, z }: CharacterMotionState) => terrain.isInsidePlayable(x, z) && !colliders.some(b =>
    b.maxY > y + 1e-6 && b.minY < y + height && overlapsFootprint(x, z, b, radius))
  const origin = at(target.x, target.z)
  if (clear(origin)) return origin
  for (let ring = 1; ring <= 16; ring++) {
    for (let j = 0; j < 8 * ring; j++) {
      const a = j * Math.PI / (4 * ring)
      const candidate = at(origin.x + Math.cos(a) * ring * 0.75, origin.z + Math.sin(a) * ring * 0.75)
      if (clear(candidate)) return candidate
    }
  }
  // A map entirely covered by a solid prop can still be entered on its roof.
  for (const b of colliders) if (overlapsFootprint(origin.x, origin.z, b, radius)) origin.y = Math.max(origin.y, b.maxY)
  return origin
}

function listenToInput(canvas: HTMLCanvasElement, look: (dx: number, dy: number) => void) {
  const win = canvas.ownerDocument?.defaultView ?? (typeof window === 'undefined' ? null : window)
  const keys = new Set<string>()
  const allowed = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'])
  let jump = false, pointer: { id: number; x: number; y: number } | undefined
  const matches = (target: EventTarget | null, selector: string) => Boolean((target as Element | null)?.closest?.(selector))
  const editable = 'input,textarea,select,[contenteditable]:not([contenteditable="false"])'
  const code = (e: KeyboardEvent) => e.code || (/^[wasd]$/i.test(e.key) ? `Key${e.key.toUpperCase()}` : e.key === ' ' ? 'Space' : e.key)
  const keyDown = (e: KeyboardEvent) => {
    const key = code(e)
    if (!allowed.has(key) || e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey ||
        matches(e.target, editable) || matches(canvas.ownerDocument?.activeElement, editable) ||
        (key === 'Space' && matches(e.target, 'button,a[href],[role="button"]'))) return
    e.preventDefault()
    if (key === 'Space' && !e.repeat && !keys.has(key)) jump = true
    keys.add(key)
  }
  const keyUp = (e: KeyboardEvent) => { keys.delete(code(e)) }
  const endDrag = () => {
    const id = pointer?.id
    pointer = undefined
    if (id !== undefined && canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id)
  }
  const clear = () => { keys.clear(); jump = false; endDrag() }
  const focus = (e: FocusEvent) => { if (matches(e.target, editable)) clear() }
  const down = (e: PointerEvent) => {
    if (e.defaultPrevented || !e.isPrimary || e.button !== 0 || pointer) return
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY }
    canvas.focus?.({ preventScroll: true })
    canvas.setPointerCapture?.(e.pointerId)
  }
  const move = (e: PointerEvent) => {
    if (pointer?.id !== e.pointerId) return
    look(e.clientX - pointer.x, e.clientY - pointer.y)
    pointer.x = e.clientX; pointer.y = e.clientY
  }
  const end = (e: PointerEvent) => { if (e.pointerId === pointer?.id) endDrag() }
  win?.addEventListener('keydown', keyDown); win?.addEventListener('keyup', keyUp)
  win?.addEventListener('blur', clear); win?.addEventListener('focusin', focus)
  canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move)
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end); canvas.addEventListener('lostpointercapture', end)
  const held = (key: string, arrow: string) => Number(keys.has(key) || keys.has(arrow))
  return {
    read(yaw: number) {
      const forward = held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown'), side = held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft')
      const intent = { moveX: side * Math.cos(yaw) - forward * Math.sin(yaw), moveZ: -side * Math.sin(yaw) - forward * Math.cos(yaw), jump }
      jump = false
      return intent
    },
    dispose() {
      clear()
      win?.removeEventListener('keydown', keyDown); win?.removeEventListener('keyup', keyUp)
      win?.removeEventListener('blur', clear); win?.removeEventListener('focusin', focus)
      canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', end); canvas.removeEventListener('pointercancel', end); canvas.removeEventListener('lostpointercapture', end)
    },
  }
}

function createAvatar(t: typeof THREE) {
  const group = new t.Group()
  group.name = 'walkthrough-avatar'
  const ball = new t.SphereGeometry(1, 12, 8), box = new t.BoxGeometry(1, 1, 1), cloak = new t.ConeGeometry(1, 1, 9)
  const cloth = new t.MeshStandardMaterial({ color: 0x347e79, roughness: 0.85, flatShading: true })
  const leather = new t.MeshStandardMaterial({ color: 0x543827, roughness: 0.92 })
  const brass = new t.MeshStandardMaterial({ color: 0xd6ac5a, metalness: 0.38, roughness: 0.48 })
  const skin = new t.MeshStandardMaterial({ color: 0xd6a67e, roughness: 0.88 })
  function part(shape: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number) {
    const mesh = new t.Mesh(shape, material)
    mesh.position.set(x, y, z); mesh.scale.set(w, h, d); mesh.castShadow = true
    group.add(mesh)
  }
  for (const sign of [-1, 1]) {
    part(box, leather, sign * 0.115, 0.24, -0.035, 0.16, 0.48, 0.23)
    part(ball, cloth, sign * 0.22, 0.88, 0, 0.08, 0.25, 0.09)
  }
  part(cloak, cloth, 0, 0.81, 0, 0.32, 0.89, 0.27)
  part(box, leather, 0, 0.81, 0, 0.43, 0.075, 0.35)
  part(box, brass, 0, 0.81, -0.185, 0.075, 0.065, 0.025)
  part(ball, cloth, 0, 1.44, 0.025, 0.225, 0.26, 0.215)
  part(ball, skin, 0, 1.42, -0.103, 0.159, 0.167, 0.134)
  part(box, leather, 0, 0.99, 0.175, 0.30, 0.38, 0.17)
  part(box, brass, 0, 1.02, 0.266, 0.055, 0.085, 0.018)
  return { group, dispose() {
    group.removeFromParent(); group.clear()
    for (const resource of [ball, box, cloak, cloth, leather, brass, skin]) resource.dispose()
  } }
}

const fogResolution = 96
const vertexShader = `
  varying vec2 worldXZ;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    worldXZ = world.xz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`
const fragmentShader = `
  uniform sampler2D sight;
  uniform vec4 mapBounds;
  uniform float texel, clock, memory, band, weight;
  uniform vec3 shroudColor, memoryColor;
  varying vec2 worldXZ;
  vec2 sampleSight(vec2 uv) {
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    return texture2D(sight, uv).rg * inside.x * inside.y;
  }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1)), f.x), f.y);
  }
  void main() {
    vec2 uv = (worldXZ - mapBounds.xy) / mapBounds.zw;
    vec2 coverage = sampleSight(uv) * 0.5 + 0.125 * (sampleSight(uv + vec2(texel, 0.0)) +
      sampleSight(uv - vec2(texel, 0.0)) + sampleSight(uv + vec2(0.0, texel)) + sampleSight(uv - vec2(0.0, texel)));
    coverage = smoothstep(vec2(0.0), vec2(1.0), coverage);
    if (coverage.r > 0.9999) discard;
    float remembered = memory * coverage.g;
    float opacity = mix(0.86, 0.48, remembered) * (1.0 - coverage.r);
    vec2 drift = worldXZ * 0.32 + vec2(clock * 0.075, -clock * 0.042) + band * 7.3;
    float cloud = 0.65 * noise(drift) + 0.35 * noise(drift * 2.8 - clock * 0.035);
    vec3 mist = mix(shroudColor, memoryColor, remembered) * mix(0.70, 1.55, cloud);
    gl_FragColor = vec4(mist, 1.0 - pow(1.0 - opacity, weight));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`

function createFog(t: typeof THREE, { bounds, terrain, colliders }: CollisionWorld) {
  const { minX, minZ, maxX, maxZ } = bounds, width = maxX - minX, depth = maxZ - minZ
  const group = new t.Group()
  group.name = 'walkthrough-fog'
  const rgba = new Uint8Array(fogResolution * fogResolution * 4)
  const texture = new t.DataTexture(rgba, fogResolution, fogResolution, t.RGBAFormat)
  texture.minFilter = texture.magFilter = t.LinearFilter
  texture.generateMipmaps = false
  const segments = 32, stride = segments + 1
  const geometry = new t.PlaneGeometry(width + 16, depth + 16, segments, segments)
  geometry.rotateX(-Math.PI / 2); geometry.translate((minX + maxX) / 2, 0, (minZ + maxZ) / 2)
  const positions = geometry.getAttribute('position')
  for (let i = 0; i < positions.count; i++) {
    const x = insetCoordinate(positions.getX(i), minX, maxX, 0), z = insetCoordinate(positions.getZ(i), minZ, maxZ, 0)
    positions.setY(i, terrain.getHeightAt(x, z))
  }
  // Raise the surrounding grid corners over solid silhouettes so travel cameras see mist on their approaching faces.
  const cellX = (width + 16) / segments, cellZ = (depth + 16) / segments
  for (const b of colliders) {
    if (b.kind !== 'solid') continue
    const firstX = Math.max(0, Math.floor((b.minX - minX + 8) / cellX)), lastX = Math.min(segments, Math.ceil((b.maxX - minX + 8) / cellX))
    const firstZ = Math.max(0, Math.floor((b.minZ - minZ + 8) / cellZ)), lastZ = Math.min(segments, Math.ceil((b.maxZ - minZ + 8) / cellZ))
    for (let z = firstZ; z <= lastZ; z++) for (let x = firstX; x <= lastX; x++) {
      const i = z * stride + x
      positions.setY(i, Math.max(positions.getY(i), b.maxY))
    }
  }
  geometry.computeBoundingSphere()
  const clock = { value: 0 }, memory = { value: 1 }
  const shared = { sight: { value: texture }, mapBounds: { value: new t.Vector4(minX, minZ, width, depth) },
    texel: { value: 0.8 / fogResolution }, shroudColor: { value: new t.Color(0x090d16) }, memoryColor: { value: new t.Color(0x263344) }, clock, memory }
  // The three optical thicknesses add up to one, preserving the requested overhead opacity.
  const materials = [0.60, 0.26, 0.14].map((weight, band) => {
    const material = new t.ShaderMaterial({ vertexShader, fragmentShader, transparent: true, depthWrite: false,
      side: t.DoubleSide, uniforms: { ...shared, weight: { value: weight }, band: { value: band } } })
    material.forceSinglePass = true
    const plane = new t.Mesh(geometry, material)
    plane.position.y = [0.18, 0.90, 2.15][band]; plane.renderOrder = 40 + band
    group.add(plane)
    return material
  })
  return { group, clock, configure(state: WalkthroughState) {
    memory.value = Number(state.fowMode === 'warcraft')
    // The orbit preview projects sight over the whole map, including roofs above the cloud bands.
    // At walking height the depth buffer keeps nearby opaque scenery in front of distant mist.
    for (const material of materials) material.depthTest = state.cameraMode !== 'free'
  }, upload(visible: Uint8Array, explored: Uint8Array) {
    for (let i = 0; i < visible.length; i++) {
      rgba[i * 4] = visible[i]; rgba[i * 4 + 1] = explored[i]; rgba[i * 4 + 3] = 255
    }
    texture.needsUpdate = true
  }, dispose() {
    group.removeFromParent(); group.clear(); geometry.dispose(); texture.dispose()
    for (const m of materials) m.dispose()
  } }
}

export function mount3d(ctx: Walkthrough3DContext) {
  const { three: t, camera, controls, scene } = ctx
  const direction = new t.Vector3(), aim = new t.Vector3(), hit = new t.Vector3(), box = new t.Box3(), ray = new t.Ray()
  const lookEuler = new t.Euler(0, 0, 0, 'YXZ')
  let view: WorldViewV2 | null = null, world: CollisionWorld | undefined, disposed = false
  let base = walkthroughSchema.parse({}), settings = base, unsubscribe: (() => void) | undefined
  let saved: { position: THREE.Vector3; rotation: THREE.Quaternion; target: THREE.Vector3; fov: number; enabled: boolean } | undefined
  let input: ReturnType<typeof listenToInput> | undefined, body: CharacterMotionState | undefined
  let yaw = 0, pitch = 0, heading = 0, facing = 0, stride = 0, bob = 0
  let avatar: ReturnType<typeof createAvatar> | undefined, fog: ReturnType<typeof createFog> | undefined
  let explored: Uint8Array | undefined, lastSight: { x: number; y: number; z: number; radius: number; blocked: boolean } | undefined

  function leaveWalk(hostReframed = false) {
    if (!saved) return
    input?.dispose(); input = undefined; body = undefined; lastSight = undefined
    if (avatar) avatar.group.visible = false
    if (!hostReframed) {
      camera.position.copy(saved.position); camera.quaternion.copy(saved.rotation); controls.target.copy(saved.target)
    }
    camera.fov = saved.fov; controls.enabled = saved.enabled
    camera.updateProjectionMatrix(); camera.updateMatrixWorld()
    saved = undefined
  }
  function enterWalk() {
    if (saved || !world) return
    saved = { position: camera.position.clone(), rotation: camera.quaternion.clone(), target: controls.target.clone(), fov: camera.fov, enabled: controls.enabled }
    controls.enabled = false
    camera.getWorldDirection(direction)
    yaw = Math.atan2(-direction.x, -direction.z); pitch = 0; heading = facing = yaw; stride = 0; bob = 0
    body = spawnCharacter(world, controls.target)
    input = listenToInput(ctx.renderer.domElement, (dx, dy) => {
      yaw -= dx * 0.005
      pitch = Math.max(-1.32, Math.min(1.32, pitch - dy * 0.004))
    })
  }
  function pose(dt: number) {
    if (!world || !body || !input) return
    const before = body
    if (dt > 0) body = resolveCharacterMove(body, input.read(yaw), dt, world.terrain, world.colliders)
    const { x, y, z } = body, dx = x - before.x, dz = z - before.z, distance = Math.hypot(dx, dz)
    stride += distance * 8
    const damping = 1 - Math.exp(-dt * 17)
    bob += ((settings.headBob && body.grounded && distance > 1e-6 ? 0.025 * Math.sin(stride) : 0) - bob) * damping
    if (distance > 1e-6) heading = Math.atan2(-dx, -dz)
    const turn = heading - facing
    facing += Math.atan2(Math.sin(turn), Math.cos(turn)) * damping
    if (settings.cameraMode === 'first') {
      camera.position.set(x, y + eyeHeight + (settings.headBob ? bob : 0), z)
      camera.quaternion.setFromEuler(lookEuler.set(pitch, yaw, 0, 'YXZ'))
      aim.copy(camera.position).add(direction.set(0, 0, -1).applyQuaternion(camera.quaternion))
    } else {
      if (avatar) { avatar.group.position.set(x, y, z); avatar.group.rotation.y = facing }
      aim.set(x, y + 1.20, z)
      const angle = Math.max(0.12, Math.min(1.36, 0.36 - pitch))
      direction.set(Math.sin(yaw) * Math.cos(angle), Math.sin(angle), Math.cos(yaw) * Math.cos(angle))
      ray.set(aim, direction)
      let distanceToCamera = 3.8
      for (const b of world.colliders) {
        const reach = distanceToCamera + 0.09
        if (b.minX > x + reach || b.maxX < x - reach || b.minZ > z + reach || b.maxZ < z - reach) continue
        box.min.set(b.minX - 0.09, b.minY - 0.09, b.minZ - 0.09); box.max.set(b.maxX + 0.09, b.maxY + 0.09, b.maxZ + 0.09)
        if (ray.intersectBox(box, hit)) distanceToCamera = Math.min(distanceToCamera, Math.max(0.06, hit.distanceTo(aim) - 0.04))
      }
      camera.position.copy(aim).addScaledVector(direction, distanceToCamera)
      camera.position.y = Math.max(camera.position.y, world.terrain.getGroundHeightAt(camera.position.x, camera.position.z) + 0.15)
      camera.lookAt(aim)
    }
    controls.target.copy(aim); camera.updateMatrixWorld()
  }
  function refreshSight() {
    if (!world || !fog) return
    const { bounds, terrain, colliders } = world
    const x = body?.x ?? insetCoordinate(controls.target.x, bounds.minX, bounds.maxX, 0)
    const z = body?.z ?? insetCoordinate(controls.target.z, bounds.minZ, bounds.maxZ, 0)
    const y = body?.y ?? (lastSight && x === lastSight.x && z === lastSight.z ? lastSight.y : terrain.getHeightAt(x, z))
    if (lastSight && x === lastSight.x && y === lastSight.y && z === lastSight.z && settings.visionRadiusM === lastSight.radius &&
        settings.blockSight === lastSight.blocked) return
    const grid = computeFogOfWarGrid({ bounds, resolution: fogResolution, viewerX: x, viewerY: y, viewerZ: z,
      radiusM: settings.visionRadiusM, blockSight: settings.blockSight, colliders, prevExplored: explored })
    explored = grid.explored; fog.upload(grid.visible, explored)
    lastSight = { x, y, z, radius: settings.visionRadiusM, blocked: settings.blockSight }
  }
  function configure(reset: boolean) {
    if (!view || disposed) return
    settings = { ...base, ...previewFor(view).local }
    if (reset) { explored = undefined; lastSight = undefined }
    if (!world && (settings.cameraMode !== 'free' || settings.fowEnabled)) {
      world = collisionWorld(view)
      if (body) {
        const { x, y, z } = body
        if (!world.terrain.isInsidePlayable(x, z) || world.colliders.some(b => b.kind === 'solid' && b.maxY > y &&
            b.minY < y + defaultPhysics.height && overlapsFootprint(x, z, b, defaultPhysics.radius))) body = spawnCharacter(world, body)
      }
    }
    if (settings.cameraMode === 'free') leaveWalk()
    else {
      enterWalk()
      const third = settings.cameraMode === 'third', fov = third ? 54 : 62
      if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix() }
      if (third && !avatar) { avatar = createAvatar(t); scene.add(avatar.group) }
      if (avatar) avatar.group.visible = third
      pose(0)
    }
    if (settings.fowEnabled && world) {
      if (!fog) { fog = createFog(t, world); scene.add(fog.group); lastSight = undefined }
      fog.configure(settings)
      refreshSight()
    } else if (fog) { fog.dispose(); fog = undefined; lastSight = undefined }
  }
  function sync(next: WorldViewV2, state: WalkthroughState | undefined) {
    if (disposed) return
    const parsed = walkthroughSchema.parse(state ?? {})
    if (next !== view) {
      const changedFloor = !view || next.sourceId !== view.sourceId || next.floor.id !== view.floor.id
      const changedScope = changedFloor || next.audience !== view?.audience
      const a = view?.boundsMm, b = next.boundsMm
      const changedBounds = !a || a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height
      if (changedScope || changedBounds) explored = undefined
      // The engine frames a newly loaded floor before syncing its layers.
      if (changedScope) leaveWalk(changedFloor && controls.target.distanceToSquared(aim) > 1e-8)
      if (changedScope || changedBounds || (world && view && !sameGeometry(view, next))) {
        world = undefined; fog?.dispose(); fog = undefined; lastSight = undefined
      }
      unsubscribe?.(); view = next; unsubscribe = previewFor(view).subscribe(configure)
    }
    base = parsed
    configure(false)
  }
  function dispose() {
    if (disposed) return
    disposed = true
    unsubscribe?.(); unsubscribe = undefined
    leaveWalk(); avatar?.dispose(); fog?.dispose()
    avatar = undefined; fog = undefined; world = undefined; view = null; explored = undefined
  }
  if (ctx.view) {
    try { sync(ctx.view, ctx.state) } catch (error) { dispose(); throw error }
  }
  return { sync, dispose, update(dt: number, elapsed: number) {
    if (disposed) return
    pose(dt)
    if (fog) { fog.clock.value = elapsed; refreshSight() }
  } }
}
