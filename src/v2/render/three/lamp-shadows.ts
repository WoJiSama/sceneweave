import * as THREE from 'three'
import type { WorldViewV2 } from '@sceneweave/core'
import { lightReach } from '@sceneweave/terrain'
import { localLightSlots, type LocalLights } from './local-lights.js'
import { applyPackLayers, packBinding, packLayerKey } from './pack-layers.js'
import type { ResourceTracker } from './resource-tracker.js'

const width = 256, rows = localLightSlots
type ShaderHooks = readonly [THREE.Material['onBeforeCompile'], THREE.Material['customProgramCacheKey']]
const ordinary = new WeakMap<THREE.Material, ShaderHooks>()
const optical = new WeakMap<THREE.Material['onBeforeCompile'], { material: THREE.Material; key: ShaderHooks[1] }>()
const lampHooks = new WeakMap<THREE.Material, { upstream: ShaderHooks; installed: ShaderHooks; atlasId: number }>()

/** Equal GLSL is insufficient for merging meshes that read different light atlases. */
export function lampAtlasId(material: THREE.Material): number {
  return lampHooks.get(material)?.atlasId ?? 0
}

export function wrapsWithLampShader(material: THREE.Material, compare: ShaderHooks): boolean {
  const hooks = lampHooks.get(material)
  return hooks !== undefined && hooks.installed[0] === material.onBeforeCompile && hooks.installed[1] === material.customProgramCacheKey
    && hooks.upstream[0] === compare[0] && hooks.upstream[1] === compare[1]
}
export function plainLampShader(material: THREE.Material) {
  const overlay = optical.get(material.onBeforeCompile)
  if (overlay?.material === material && overlay.key === material.customProgramCacheKey) return true
  const hooks = ordinary.get(material) ?? [THREE.Material.prototype.onBeforeCompile, THREE.Material.prototype.customProgramCacheKey]
  return hooks[0] === material.onBeforeCompile && hooks[1] === material.customProgramCacheKey
}

/** The transparent pass may install its material hook before prop warmup.
 * Recognise that exact wrapper only, never an arbitrary shader with the same key. */
export function registerPlainOptics(material: THREE.Material) {
  optical.set(material.onBeforeCompile, { material, key: material.customProgramCacheKey })
}

// Point lights in the viewport share a radial depth atlas. Distances are in
// metres, one row per live light, independent of the perspective camera.
const shader = THREE.ShaderChunk.lights_fragment_begin.replace(
  'getPointLightInfo( pointLight, geometryPosition, directLight );', /* glsl */ `
    getPointLightInfo( pointLight, geometryPosition, directLight );
    if (directLight.visible && UNROLLED_LOOP_INDEX < ${rows}) {
      vec2 lampDelta = ((geometryPosition - pointLight.position) * mat3(viewMatrix)).xz;
      float lampAngle = atan(lampDelta.y, lampDelta.x + 0.00001) * 0.15915494;
      float lampLimit = textureLod(lampDepth, vec2(lampAngle + 0.5 / ${width}.0,
        (float(UNROLLED_LOOP_INDEX) + 0.5) / ${rows}.0), 0.0).r;
      directLight.color *= 1.0 - smoothstep(lampLimit - 0.04, lampLimit + 0.04, length(lampDelta));
    }
  `)

// Editing the lamp count must not produce another shader for every material.
// The viewport reserves point-light slots and loops only over live entries.
// Keep Three's unrolled sampler accesses for native shadow-casting plugins.
const pointLoop = /#pragma unroll_loop_start\s+for \( int i = 0; i < NUM_POINT_LIGHTS; i \+\+ \) \{[\s\S]*?#pragma unroll_loop_end/
const pooledShader = shader.replace(pointLoop, loop =>
  loop.replace('#pragma unroll_loop_start', '').replace('#pragma unroll_loop_end', '')
    .replace('i < NUM_POINT_LIGHTS', 'i < liveLamps')
    .replace('UNROLLED_LOOP_INDEX < NUM_POINT_LIGHT_SHADOWS', '0 < NUM_POINT_LIGHT_SHADOWS')
    .replaceAll('UNROLLED_LOOP_INDEX', 'i'))

const localUniforms = /* glsl */ `
uniform int swLocalLightCount;
uniform vec4 swLocalPositionRange[${rows}];
uniform vec4 swLocalColorDecay[${rows}];
`

const localShader = THREE.ShaderChunk.lights_fragment_begin + /* glsl */ `
#if defined(RE_Direct)
  #if defined(STANDARD) && !(NUM_SUN_LIGHTS > 0 || NUM_DIR_LIGHTS > 0 || NUM_POINT_LIGHTS > 0 || NUM_SPOT_LIGHTS > 0)
    float swSingleScatter = material.dfg.x + material.dfg.y;
    material.multiScatteringCompensation = 1.0 + material.specularColorBlended * (1.0 / swSingleScatter - 1.0);
  #endif
  // Keep positions in world space so the active perspective or reflection camera can shade them.
  vec3 swWorldPosition = (geometryPosition - viewMatrix[3].xyz) * mat3(viewMatrix);
  for (int swSlot = 0; swSlot < ${rows}; swSlot++) {
    if (swSlot >= swLocalLightCount) break;
    vec4 swPositionRange = swLocalPositionRange[swSlot];
    vec3 swToLight = swPositionRange.xyz - swWorldPosition;
    float swDistance = length(swToLight);
    if (swDistance < 0.00001 || (swPositionRange.w > 0.0 && swDistance >= swPositionRange.w)) continue;
    vec2 swLampDelta = -swToLight.xz;
    float swLampAngle = atan(swLampDelta.y, swLampDelta.x + 0.00001) * 0.15915494;
    // Single-level atlas. Fragment derivatives are undefined after a divergent continue.
    float swLampLimit = textureLod(lampDepth, vec2(swLampAngle + 0.5 / ${width}.0,
      (float(swSlot) + 0.5) / ${rows}.0), 0.0).r;
    float swVisibility = 1.0 - smoothstep(swLampLimit - 0.04, swLampLimit + 0.04, length(swLampDelta));
    if (swVisibility <= 0.0) continue;
    vec4 swColorDecay = swLocalColorDecay[swSlot];
    directLight.direction = mat3(viewMatrix) * (swToLight / swDistance);
    directLight.color = swColorDecay.rgb * swVisibility * getDistanceAttenuation(swDistance, swPositionRange.w, swColorDecay.w);
    directLight.visible = true;
    RE_Direct(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  }
#endif
`

export class LampShadows {
  private reach: ReturnType<typeof lightReach>
  private planView?: WorldViewV2
  private planReach?: ReturnType<typeof lightReach>
  private readonly keys: string[] = []
  private readonly bytes = new Float32Array(width * rows).fill(10000)
  private readonly atlas = new THREE.DataTexture(this.bytes, width, rows, THREE.RedFormat, THREE.FloatType)
  private readonly installed = new WeakSet<THREE.Material>()

  readonly count = { value: 0 }

  constructor(view: WorldViewV2, tracker: ResourceTracker, private poolSize = 0,
    private readonly localLights?: LocalLights) {
    this.reach = lightReach(view)
    this.atlas.wrapS = THREE.RepeatWrapping
    this.atlas.needsUpdate = true
    tracker.trackTexture(this.atlas)
  }

  setWalls(view: WorldViewV2) {
    this.reach = lightReach(view)
    this.keys.length = 0
  }

  setPlanWalls(view?: WorldViewV2) {
    if (view === this.planView) return
    this.planView = view
    this.planReach = view && lightReach(view)
    this.keys.length = 0
  }

  /** Existing pooled material hooks use Three's light-count program key.
   * Preserve the shader family and its atlas when the viewport budget changes. */
  resizePool(size: number) {
    if (this.localLights) return
    this.poolSize = size
    if (!size) this.count.value = 0
  }

  attach(root: THREE.Object3D) {
    root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return
      for (const m of Array.isArray(node.material) ? node.material : [node.material]) this.attachMaterial(m)
    })
  }

  attachMaterial(m: THREE.Material) {
    if (!(m instanceof THREE.MeshStandardMaterial) || this.installed.has(m)) return
    const original = m.onBeforeCompile, originalKey = m.customProgramCacheKey
    const plain = plainLampShader(m)
    const key = originalKey === THREE.Material.prototype.customProgramCacheKey ? originalKey.call(m) : undefined
    const branch = this.localLights ? '-local-lamps' : this.poolSize ? '-lamp-pool' : '-lamps'
    const layers = packBinding(m, this.atlas)
    m.customProgramCacheKey = () => (key ?? originalKey.call(m)) + branch + packLayerKey(layers?.slots)
    m.onBeforeCompile = (program, renderer) => {
      original.call(m, program, renderer)
      if (layers) applyPackLayers(layers, m, program)
      program.uniforms.lampDepth = { value: this.atlas }
      if (this.localLights) {
        Object.assign(program.uniforms, this.localLights.uniforms)
        program.fragmentShader = localUniforms + 'uniform highp sampler2D lampDepth;\n' + program.fragmentShader
          .replace('#include <lights_fragment_begin>', localShader)
        return
      }
      const pooled = this.poolSize > 0 && !program.numPointLightShadows && program.numPointLights === this.poolSize
      if (pooled) program.uniforms.liveLamps = this.count
      const count = pooled ? 'uniform int liveLamps;\n' : ''
      program.fragmentShader = count + 'uniform highp sampler2D lampDepth;\n' + program.fragmentShader
        .replace('#include <lights_fragment_begin>', pooled ? pooledShader : shader)
    }
    const hooks: ShaderHooks = [m.onBeforeCompile, m.customProgramCacheKey]
    lampHooks.set(m, { upstream: [original, originalKey], installed: hooks, atlasId: this.atlas.id })
    if (plain) ordinary.set(m, hooks)
    this.installed.add(m)
    m.needsUpdate = true
  }

  update(i: number, light: THREE.PointLight) {
    this.updatePosition(i, light.position, light.distance)
  }

  updatePosition(i: number, position: THREE.Vector3, distance: number) {
    if (i < 0 || i >= rows) return
    const x = Math.round(position.x * 1000), y = Math.round(position.z * 1000)
    const radius = (distance || 200) * 1000
    const key = [x, y, radius].join('/')
    if (this.keys[i] === key) return
    this.keys[i] = key
    const values = (this.planReach ?? this.reach)({ x, y }, radius, width)
    for (let j = 0; j < width; j++) this.bytes[i * width + j] = values[j] / 1000
    this.atlas.needsUpdate = true
  }
}
