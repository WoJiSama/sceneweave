import * as THREE from 'three'
import { A4_INDIRECT_CAPTURE_UNIFORM, A4_MAX_REMOVABLE_BUDGET, A4_REMOVABLE_TINT, indirectCaptureUniform, skyVisibilityUniforms } from './a4-contract.js'
import { isInstancedSurfaceDetailMaterial } from './surface-detail.js'
import { plainLampShader, registerPlainOptics } from './lamp-shadows.js'

const marker = 'uniform float ' + A4_INDIRECT_CAPTURE_UNIFORM + ';'
const tint = 'vec3(' + A4_REMOVABLE_TINT.map(n => n.toFixed(2)).join(', ') + ')'
type Compile = THREE.Material['onBeforeCompile']
interface CaptureHook { scope: object; compile: Compile; upstream: Compile; detail: boolean }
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

// Surface-detail batching checks the identities of BOTH hooks. Only mount
// that wrapper while submitting programs or drawing the compact batches.
function stage(material: THREE.Material, hook: CaptureHook) {
  material.onBeforeCompile = hook.compile
  if (!hook.detail) return
  let list = staged.get(hook.scope)
  if (!list) staged.set(hook.scope, list = new Set())
  list.add(material)
}

export function restoreDetailHooks(scope: object) {
  const list = staged.get(scope)
  if (!list) return
  for (const material of list) {
    const hook = hooks.get(material)
    if (hook?.scope === scope && material.onBeforeCompile === hook.compile) material.onBeforeCompile = hook.upstream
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
  if (installed?.compile === material.onBeforeCompile && installed.scope === scope) return
  if (installed?.scope === scope && material.onBeforeCompile === installed.upstream) return stage(material, installed)
  const previous = installed?.compile === material.onBeforeCompile ? installed.upstream : material.onBeforeCompile
  const plain = plainLampShader(material)
  const detail = isInstancedSurfaceDetailMaterial(material) || !!(installed?.detail && previous === installed.upstream)
  // The built-in key serializes onBeforeCompile. Pin it before wrapping and
  // leave custom keys (including dynamic layer and batching keys) intact.
  if (material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey) {
    const key = material.customProgramCacheKey()
    material.customProgramCacheKey = () => key
  }
  const compile: THREE.Material['onBeforeCompile'] = function (this: THREE.Material, shader, renderer) {
    previous.call(this, shader, renderer)
    const source = shader.fragmentShader
    const sky = shader.uniforms.swSkyVisStrength
    let result = fragments.get(scope)
    if (!result || result.source !== source || result.sky !== !!sky) {
      if (!source.includes('ReflectedLight reflectedLight') || !source.includes('#include <fog_fragment>')) return
      const decorated = source.includes(marker)
      const ground = !!sky && !decorated && source.includes('#include <lights_fragment_end>')
      result = { source, sky: !!sky, ground, shader: decorated ? source : captureFragment(source, ground) }
      fragments.set(scope, result)
    }
    // A batch can copy an already decorated source. The outer binding wins.
    shader.uniforms[A4_INDIRECT_CAPTURE_UNIFORM] = indirectCaptureUniform(scope)[A4_INDIRECT_CAPTURE_UNIFORM]
    if (result.ground) shader.uniforms.swGroundReturn = returnUniform(sky)
    shader.fragmentShader = result.shader
  }
  const hook = { scope, compile, upstream: previous, detail }
  hooks.set(material, hook)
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

export function captureIndirect(scope: object, enabled: boolean, draw: () => void) {
  const binding = indirectCaptureUniform(scope)[A4_INDIRECT_CAPTURE_UNIFORM]
  const previous = binding.value
  binding.value = enabled ? 1 : 0
  try { draw() } finally { binding.value = previous }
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
