import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { mediumOptics, type OpticalUniforms } from './medium-optics.js'
import { releaseMaterial } from './material-link.js'
import type { A4WarmupJob } from './a4-contract.js'
import { installOpaqueCapture, requiresResolvedAlpha } from './indirect-capture.js'
import { plainLampShader, registerPlainOptics } from './lamp-shadows.js'

// A batch may copy the source material's shader hooks. A later lamp or
// surface decorator can also wrap them. Only the outermost active transport
// owns this compilation, including the camera and audience uniforms.
const compiling = new WeakSet<Parameters<THREE.Material['onBeforeCompile']>[0]>()
const marker = '#define SW_FRAGMENT_TRANSPORT'

/** Every transparent fragment needs transport only up to its own depth.
 * No background read: ordinary alpha blending then contributes exactly one
 * copy of the common foreground scattering. Additive lights use T only. */
function transparentFragment(source: string, exterior: boolean, submergedClip: boolean, additive: boolean, premultiplied: boolean) {
  const entry = /void\s+main\s*\(\s*(?:void\s*)?\)/
  if (!entry.test(source) || source.includes(marker)) return source
  // r187's built-in materials write gl_FragColor from this chunk, which
  // Three expands only *after* invoking onBeforeCompile.
  const output = source.includes('gl_FragColor') || source.includes('#include <opaque_fragment>')
    ? 'gl_FragColor' : /out\s+vec4\s+(\w+)\s*;/.exec(source)?.[1]
  if (!output) return source
  return `${marker}
    ${mediumOptics}
    uniform bool swProject;
    uniform mat4 swReconstruct;
    uniform vec2 swViewport;
    ${source.replace(entry, 'void swSurface()')}
    void main() {
      swSurface();
      if (swProject) {
        vec4 q = swReconstruct * vec4(gl_FragCoord.xy * swViewport - 1.0, gl_FragCoord.z * 2.0 - 1.0, 1.0);
        vec3 p = q.xyz / max(q.w, 1e-7);
        ${exterior ? 'if (!swExteriorAir(p)) discard;' : ''}
        ${submergedClip ? 'if (swOcean.x > .5 && p.y < swOcean.y + .001 && !swSheltered(p)) discard;' : ''}
        swSetSurfaceOrigin(p);
        vec3 direction = p - swRayEye;
        float distanceM = max(.00001, length(direction));
        SwPath path = swTransport(direction / distanceM, distanceM, false);
        ${output}.rgb = ${additive ? `path.through * ${output}.rgb`
          : `path.light ${premultiplied ? `* ${output}.a` : ''} + path.through * swIlluminated(${output}.rgb, p)`};
      }
    }`
}

const empty = () => {}

/** Install once per material, retaining pack and fluid shader hooks. The
 * projection flag disables transport during other draws, e.g. reflections. */
export class MediumTransparency {
  private readonly opaque = new Set<THREE.Material>()
  private readonly transparent = new Set<THREE.Material>()
  private readonly drawList: THREE.Object3D[] = []
  private compactScene?: THREE.Scene
  private readonly writes: THREE.Material[] = []
  private readonly hooks = new Map<THREE.Material, () => void>()
  private readonly bubbles: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
  private noSeals = false
  private noOcean = false
  count = 0

  constructor(private readonly uniforms: OpticalUniforms, private readonly captureScope?: object) {
    this.bubbles = bubbleField(uniforms)
  }

  get hasBindings() { return (this.transport && this.hooks.size > 0) || this.opaque.size > 0 || this.transparent.size > 0 }

  // A change of topology, not camera position or animated water level,
  // determines which transport functions must be present in the program.
  configure(noSeals: boolean, noOcean: boolean) {
    if (this.noSeals === noSeals && this.noOcean === noOcean) return
    this.reset(false)
    for (const material of this.hooks.keys()) material.needsUpdate = true
    this.noSeals = noSeals
    this.noOcean = noOcean
    this.bubbles.material.defines = noSeals ? { SW_NO_SEALS: 1 } : {}
    this.bubbles.material.needsUpdate = true
  }

  private bind(material: THREE.Material, name: string) {
    if (this.hooks.has(material) || material instanceof THREE.RawShaderMaterial || !material.depthTest) return
    const exterior = name === 'weather-rain' || name === 'weather-snow' || name === 'weather-particles' || name === 'sun-motes'
    const clip = !!material.userData.globalWaterClip
    const ordinary = !exterior && !clip && plainLampShader(material)
    const additive = material.blending === THREE.AdditiveBlending
    const prepared = material.onBeforeCompile, previousKey = material.customProgramCacheKey
    const priorDefaultKey = previousKey === THREE.Material.prototype.customProgramCacheKey
      ? previousKey.call(material) : undefined
    const owner = this
    const uniforms = this.uniforms
    let active = true
    const compile: THREE.Material['onBeforeCompile'] = function (this: THREE.Material, shader, renderer) {
      if (!active || compiling.has(shader)) return prepared.call(this, shader, renderer)
      compiling.add(shader)
      try { prepared.call(this, shader, renderer) }
      finally { compiling.delete(shader) }
      // Do not mutate the application's ShaderMaterial.uniforms. A cloned
      // material or exported scene must not retain a renderer or camera.
      shader.uniforms = { ...shader.uniforms, ...uniforms }
      const prefix = (owner.noSeals ? '#define SW_NO_SEALS 1\n' : '') + (owner.noOcean ? '#define SW_NO_OCEAN 1\n' : '')
      shader.fragmentShader = prefix + transparentFragment(shader.fragmentShader, exterior, clip, additive, this.premultipliedAlpha)
    }
    const key = () => {
      const prior = priorDefaultKey ?? previousKey.call(material)
      const variant = '/optical/' + [exterior, clip, additive, material.premultipliedAlpha, this.noSeals, this.noOcean].map(Number).join('')
      return prior.endsWith(variant) ? prior : prior + variant
    }
    material.customProgramCacheKey = key
    material.onBeforeCompile = compile
    if (ordinary) registerPlainOptics(material)
    material.needsUpdate = true
    const release = () => {
      active = false
      this.hooks.delete(material)
      material.removeEventListener('dispose', release)
      const ownedCompile = material.onBeforeCompile === compile
      const ownedKey = material.customProgramCacheKey === key ||
        ownedCompile && material.customProgramCacheKey() === key()
      if (ownedCompile) material.onBeforeCompile = prepared
      if (ownedKey) material.customProgramCacheKey = previousKey
      material.needsUpdate = true
    }
    this.hooks.set(material, release)
    material.addEventListener('dispose', release)
  }

  private transport = true

  private readonly collect = (node: THREE.Object3D) => {
    // A batched leaf with no layers cannot enter either camera or shadow
    // draws. Staging still visits it, as do draws with a mutable scene.
    if (this.compactScene && !node.layers.mask && !node.children.length && !(node as THREE.LOD).isLOD) return
    const draw = node as THREE.Object3D & { material?: THREE.Material | THREE.Material[] }
    let resolved = false
    if (Array.isArray(draw.material)) {
      for (const m of draw.material) if (this.include(m, node.name)) resolved = true
    } else if (draw.material) resolved = this.include(draw.material, node.name)
    if (!this.compactScene) return
    // Group ordering and automatic LOD depend on traversal of the original
    // tree. A non-leaf draw would visit its children a second time.
    if ((node as THREE.LOD).isLOD || (node.renderOrder && (node as THREE.Group).isGroup)) this.compactScene = undefined
    else if (node.layers.mask && (resolved || (node as THREE.Light).isLight)) {
      if (node.children.length) this.compactScene = undefined
      else this.drawList.push(node)
    }
  }

  private include(m: THREE.Material, name: string) {
    if (!m.visible || this.opaque.has(m)) return false
    if (this.transparent.has(m)) return true
    if (!requiresResolvedAlpha(m)) {
      if (this.captureScope) installOpaqueCapture(m, this.captureScope)
      this.opaque.add(m)
      return false
    }
    if (this.transport) this.bind(m, name)
    this.transparent.add(m)
    return true
  }

  bubbleJob(camera: THREE.Camera, world: THREE.Scene, target: A4WarmupJob['target']): A4WarmupJob {
    const probe = new THREE.Scene()
    probe.children.push(this.bubbles)
    // Three includes the visible shadow and light counts in the key even
    // for unlit ShaderMaterial. Borrow the lights without reparenting them
    // and keep the fog-free scene used by the transparent pass.
    world.traverseVisible(node => { if (node instanceof THREE.Light) probe.children.push(node) })
    return { scene: probe, camera, target }
  }

  stage(scene: THREE.Object3D, transport = true) {
    this.prepare(scene, transport)
  }

  private clearDrawList() {
    this.compactScene = undefined
    this.drawList.length = 0
  }

  private prepare(scene: THREE.Object3D, transport: boolean, compact?: THREE.Scene) {
    this.transport = transport
    this.opaque.clear()
    this.transparent.clear()
    this.compactScene = compact
    this.drawList.length = 0
    scene.traverseVisible(this.collect)
  }

  get hasTransparent() { return this.transparent.size > 0 }

  drawOpaque(scene: THREE.Scene, draw: () => void, transport = true) {
    // In the engine's batch scope all world matrices and layer masks are
    // already set for both passes. Borrow the exact same leaves and lights.
    const stable = !scene.matrixWorldAutoUpdate && !scene.overrideMaterial &&
      scene.onBeforeRender === THREE.Scene.prototype.onBeforeRender && scene.onAfterRender === THREE.Scene.prototype.onAfterRender
    this.prepare(scene, transport, stable ? scene : undefined)
    try {
      for (const m of this.transparent) m.visible = false
      draw()
    } catch (error) {
      this.clearDrawList()
      throw error
    } finally {
      for (const m of this.transparent) m.visible = true
    }
  }

  drawTransparent(scene: THREE.Scene, renderer: THREE.WebGLRenderer, camera: RenderCamera,
    amount: number, elapsed: number, viewportHeight: number) {
    const { background, children } = scene
    const { autoClear } = renderer
    this.count = this.transport && this.uniforms.swOcean.value.x > 0 ? Math.round(amount * 1450) : 0
    if (!this.transparent.size && !this.count) {
      this.opaque.clear()
      this.clearDrawList()
      return false
    }
    try {
      renderer.autoClear = false
      scene.background = null
      // Three tests the frustum and updates buffers before inspecting
      // material.visible. Omit opaque-only branches from this second pass.
      if (this.compactScene === scene && !scene.matrixWorldAutoUpdate && !renderer.shadowMap.autoUpdate &&
        !renderer.shadowMap.needsUpdate) scene.children = this.drawList
      for (const m of this.opaque) m.visible = false
      for (const m of this.transparent) {
        if (m.depthWrite) this.writes.push(m)
        m.depthWrite = false
      }
      if (this.count) {
        this.bubbles.geometry.setDrawRange(0, this.count)
        this.bubbles.material.uniforms.swBubbleTime.value = elapsed
        this.bubbles.material.uniforms.swBubbleScale.value = viewportHeight * camera.projectionMatrix.elements[5] * .5
        scene.add(this.bubbles)
      }
      this.uniforms.swProject.value = this.transport
      if (this.transport) for (const material of this.transparent) {
        if (!this.hooks.has(material)) continue
        // Three keeps one uniform state across cached material programs.
        // A direct draw can have most recently supplied plain uniforms.
        const state = renderer.properties?.get(material) as { uniforms?: OpticalUniforms } | undefined
        if (state?.uniforms && state.uniforms.swProject !== this.uniforms.swProject) Object.assign(state.uniforms, this.uniforms)
      }
      renderer.render(scene, camera)
      return true
    } finally {
      this.uniforms.swProject.value = false
      this.bubbles.removeFromParent()
      if (scene.children === this.drawList) scene.children = children
      this.clearDrawList()
      for (const m of this.writes) m.depthWrite = true
      this.writes.length = 0
      for (const m of this.opaque) m.visible = true
      this.opaque.clear()
      this.transparent.clear()
      renderer.autoClear = autoClear
      scene.background = background
    }
  }

  reset(releaseHooks = true) {
    this.uniforms.swProject.value = false
    this.transport = false
    this.clearDrawList()
    this.opaque.clear()
    this.transparent.clear()
    this.count = 0
    if (releaseHooks) for (const release of this.hooks.values()) release()
  }

  dispose() {
    this.reset(true)
    this.bubbles.geometry.dispose()
    releaseMaterial(this.bubbles.material)
  }
}

/** World-anchored, wrapped camera neighbourhood. Particles move in the
 * vertex shader and have their own depth even when seen through dry glass. */
function bubbleField(uniforms: OpticalUniforms) {
  const positions = new Float32Array(1450 * 3)
  let seed = 8361597
  for (let i = 0; i < positions.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    positions[i] = seed / 4294967296
  }
  const material = new THREE.ShaderMaterial({
    name: 'ocean-bubbles', depthWrite: false, transparent: true,
    uniforms: { ...uniforms, swBubbleTime: { value: 0 }, swBubbleScale: { value: 0 } },
    vertexShader: /* glsl */ `
      uniform float swBubbleTime, swBubbleScale;
      varying vec3 bubble;
      varying float alpha;
      void main() {
        float t = swBubbleTime;
        vec3 rise = vec3(.16 * sin(t * .63 + 12.0 * position.z),
          (.13 + .24 * position.y) * t, .11 * sin(t * .48 + 44.0 * position.x));
        vec3 relative = mod(position * 40.0 + rise - cameraPosition + 20.0, 40.0) - 20.0;
        bubble = relative + cameraPosition;
        vec4 view = viewMatrix * vec4(bubble, 1.0);
        float size = (.012 + .065 * position.x) * swBubbleScale / (isOrthographic ? 1.0 : max(.1, -view.z));
        alpha = (1.0 - smoothstep(13.0, 20.0, length(relative))) * smoothstep(.14,.62, -view.z);
        gl_Position = projectionMatrix * view;
        gl_PointSize = clamp(size, 1.35, 21.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${mediumOptics}
      varying vec3 bubble;
      varying float alpha;
      void main() {
        if (alpha <= .005 || !swUnderwater(bubble)) discard;
        vec2 v = gl_PointCoord * 2.0 - 1.0;
        float r = length(v);
        if (r > 1.0) discard;
        float glint = 1.0 - smoothstep(.08, .45, length(v + vec2(.24,.43)));
        float edge = smoothstep(.24,.81,r) * (1.0 - smoothstep(.73,1.0,r));
        swSetSurfaceOrigin(bubble);
        vec3 ray = bubble - swRayEye;
        float len = max(.001, length(ray));
        SwPath path = swTransport(ray / len, len, false);
        gl_FragColor = vec4(path.light + path.through * vec3(.83,1.25,1.32),
          alpha * (.065 + glint * .61 + edge * .24));
      }
    `,
  })
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const points = new THREE.Points(geometry, material)
  points.frustumCulled = false
  points.renderOrder = 4
  points.name = 'ocean-bubbles'
  points.raycast = empty
  return points
}
