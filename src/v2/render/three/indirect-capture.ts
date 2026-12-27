import * as THREE from 'three'
import { A4_INDIRECT_CAPTURE_UNIFORM, A4_MAX_REMOVABLE_BUDGET, A4_REMOVABLE_TINT, indirectCaptureUniform, skyVisibilityUniforms } from './a4-contract.js'
import { isInstancedSurfaceDetailMaterial } from './surface-detail.js'
import { plainLampShader, registerPlainOptics } from './lamp-shadows.js'

const marker = 'uniform float ' + A4_INDIRECT_CAPTURE_UNIFORM + ';'
const tint = 'vec3(' + A4_REMOVABLE_TINT.map(n => n.toFixed(2)).join(', ') + ')'
type Compile = THREE.Material['onBeforeCompile']
type ProgramKey = THREE.Material['customProgramCacheKey']
interface CaptureHook {
  binding: { scope: object }
  compile: Compile
  upstream: Compile
  key: ProgramKey
  upstreamKey: ProgramKey
  detail: boolean
  detach: () => void
}
const hooks = new WeakMap<THREE.Material, CaptureHook>()
const staged = new WeakMap<object, Set<THREE.Material>>()
const returns = new WeakMap<object, THREE.IUniform<THREE.Color>>()
// Neighbouring materials commonly submit the same GLSL with different
// uniforms. Keep one exact source per pass, never the material or uniforms.
const fragments = new WeakMap<object, { source: string; sky: boolean; ground: boolean; shader: string }>()

// A batch can inherit another material's hook. Follow the sky visibility
// binding, which always belongs to the terrain tracker, across those copies.
function returnUniform(key: object) {
  let value = returns.get(key)
  if (!value) returns.set(key, value = { value: new THREE.Color(0) })
  return value
}

export function groundReturnColor(tracker: object) {
  return returnUniform(skyVisibilityUniforms(tracker).swSkyVisStrength).value
}

// Plain prop and surface-detail batching compare the identities of BOTH
// hooks. Restore them after the actual draw so a source that was temporarily
// excluded (e.g. by a moving actor) can rejoin the same compact batch.
function stage(material: THREE.Material, hook: CaptureHook) {
  material.onBeforeCompile = hook.compile
  material.customProgramCacheKey = hook.key
  if (!hook.detail) return
  let list = staged.get(hook.binding.scope)
  if (!list) staged.set(hook.binding.scope, list = new Set())
  list.add(material)
}

export function restoreDetailHooks(scope: object) {
  const list = staged.get(scope)
  if (!list) return
  for (const material of list) {
    const hook = hooks.get(material)
    if (hook?.binding.scope !== scope) continue
    if (material.onBeforeCompile === hook.compile) material.onBeforeCompile = hook.upstream
    if (material.customProgramCacheKey === hook.key) material.customProgramCacheKey = hook.upstreamKey
  }
  list.clear()
}

// Three also enables blending for additive and custom modes when transparent
// is false. Never let those draws see a signed destination alpha.
export function requiresResolvedAlpha(material: THREE.Material) {
  return material.transparent || material.blending !== THREE.NormalBlending && material.blending !== THREE.NoBlending
    || material instanceof THREE.MeshPhysicalMaterial && material.transmission > 0
}

/** Decorate the final lit shader, after the pack's indirect and AO operations.
 * Never encode in transmission, alpha-to-coverage, unlit or custom outputs. */
export function installIndirectCapture(material: THREE.Material, scope: object) {
  if (material && !requiresResolvedAlpha(material)) installOpaqueCapture(material, scope)
}

/** The transparent pass has already checked the current blend and transmission state. */
export function installOpaqueCapture(material: THREE.Material, scope: object) {
  if (!(material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshLambertMaterial ||
    material instanceof THREE.MeshPhongMaterial) || material.alphaToCoverage || !material.depthWrite) return
  const installed = hooks.get(material)
  if (installed && (installed.compile === material.onBeforeCompile && installed.key === material.customProgramCacheKey
    || installed.upstream === material.onBeforeCompile && installed.upstreamKey === material.customProgramCacheKey)) {
    if (installed.detail && installed.binding.scope !== scope) staged.get(installed.binding.scope)?.delete(material)
    installed.binding.scope = scope
    if (installed.compile !== material.onBeforeCompile) stage(material, installed)
    return
  }
  installed?.detach()
  const previous = material.onBeforeCompile
  const plain = plainLampShader(material)
  const detail = plain || isInstancedSurfaceDetailMaterial(material) || !!(installed?.detail && previous === installed.upstream)
  // Three skips compilation for an existing material/program pair. Give the
  // decorated source its own variant while preserving upstream dynamic keys.
  const upstreamKey = material.customProgramCacheKey
  const defaultKey = upstreamKey === THREE.Material.prototype.customProgramCacheKey ? upstreamKey.call(material) : undefined
  const key = () => {
    const upstream = defaultKey ?? upstreamKey.call(material)
    return upstream.endsWith('/sw-indirect') ? upstream : upstream + '/sw-indirect'
  }
  const binding = { scope }
  // Three keeps the uniform object when revisiting a compiled program. Follow
  // the active owner through the same reference as a material changes passes.
  const signedCapture = {
    get value() { return indirectCaptureUniform(binding.scope)[A4_INDIRECT_CAPTURE_UNIFORM].value },
  }
  const compile: THREE.Material['onBeforeCompile'] = function (this: THREE.Material, shader, renderer) {
    previous.call(this, shader, renderer)
    const source = shader.fragmentShader
    const sky = shader.uniforms.swSkyVisStrength
    let result = fragments.get(binding.scope)
    if (!result || result.source !== source || result.sky !== !!sky) {
      if (!source.includes('ReflectedLight reflectedLight') || !source.includes('#include <fog_fragment>')) return
      const decorated = source.includes(marker)
      const ground = !!sky && !decorated && source.includes('#include <lights_fragment_end>')
      result = { source, sky: !!sky, ground, shader: decorated ? source : captureFragment(source, ground) }
      fragments.set(binding.scope, result)
    }
    // A batch can copy an already decorated source. The outer binding wins.
    shader.uniforms[A4_INDIRECT_CAPTURE_UNIFORM] = signedCapture
    if (sky && (result.ground || result.shader.includes('uniform vec3 swGroundReturn;'))) shader.uniforms.swGroundReturn = returnUniform(sky)
    shader.fragmentShader = result.shader
  }
  const detach = () => {
    staged.get(binding.scope)?.delete(material)
    material.removeEventListener('dispose', retire)
  }
  const retire = () => {
    detach()
    if (hooks.get(material) !== hook) return
    hooks.delete(material)
    if (material.onBeforeCompile === compile) material.onBeforeCompile = previous
    if (material.customProgramCacheKey === key) material.customProgramCacheKey = upstreamKey
  }
  const hook = { binding, compile, upstream: previous, key, upstreamKey, detail, detach }
  hooks.set(material, hook)
  material.addEventListener('dispose', retire)
  stage(material, hook)
  if (plain) registerPlainOptics(material)
  material.needsUpdate = true
}

function captureFragment(source: string, ground: boolean) {
  if (ground) {
    source = 'uniform vec3 swGroundReturn;\n' + source.replace('#include <lights_fragment_end>', /* glsl */ `
        #ifdef RE_IndirectDiffuse
          float facingGround = -dot(geometryNormal, viewMatrix[1].xyz);
          irradiance += swGroundReturn * smoothstep(-.18, .58, facingGround);
        #endif
        #include <lights_fragment_end>`)
  }
  const end = source.lastIndexOf('}')
  return marker + '\n' + source.slice(0, end) + /* glsl */ `
      #if defined(OPAQUE) && !defined(USE_TRANSMISSION)
      if (${A4_INDIRECT_CAPTURE_UNIFORM} > .5) {
        vec3 indirect = max(reflectedLight.indirectDiffuse, vec3(0.0));
        #ifdef USE_CLEARCOAT
          indirect *= 1.0 - material.clearcoat * Fcc;
        #endif
        #ifdef USE_FOG
          indirect *= 1.0 - fogFactor;
        #endif
        vec3 removable = indirect / ${tint};
        float available = min(removable.r, min(removable.g, removable.b));
        gl_FragColor.a = -min(available, ${A4_MAX_REMOVABLE_BUDGET});
      }
      #endif
    ` + source.slice(end)
}

export function stageIndirectCapture(root: THREE.Object3D, scope: object) {
  root.traverseVisible(node => {
    if (!(node instanceof THREE.Mesh)) return
    if (Array.isArray(node.material)) {
      for (const material of node.material) installIndirectCapture(material, scope)
    } else installIndirectCapture(node.material, scope)
  })
}

/** Direct forward uses the same authored ground irradiance as composed HDR.
 * The signed alpha budget stays neutral and detail batch hooks are restored. */
export function withGroundReturn<T>(root: THREE.Object3D, scope: object, draw: () => T): T {
  try {
    stageIndirectCapture(root, scope)
    return captureIndirect(scope, false, draw)
  } finally { restoreDetailHooks(scope) }
}

export function captureIndirect<T>(scope: object, enabled: boolean, draw: () => T): T {
  const binding = indirectCaptureUniform(scope)[A4_INDIRECT_CAPTURE_UNIFORM]
  const previous = binding.value
  binding.value = enabled ? 1 : 0
  try { return draw() } finally { binding.value = previous }
}

export const indirectResolve = /* glsl */ `
  vec4 resolveIndirect(vec4 captured, float depthM, bool sky) {
    float budget = max(0.0, -captured.a);
    if (!sky && budget > 0.0 && occlusionTaps > 0) {
      float combinedAO = combinedOcclusion(depthM);
      captured.rgb -= ${tint} * budget * combinedAO;
    }
    return vec4(captured.rgb, sky ? 0.0 : 1.0);
  }
`
