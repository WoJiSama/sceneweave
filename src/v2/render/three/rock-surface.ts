import * as THREE from 'three'
import { surfaceNoiseTexture } from './surface-detail-textures.js'
import { frameUniform, setSurfaceDetailWater } from './surface-detail.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { WorldViewV2 } from '@sceneweave/core'
import type { ThreeQuality } from './prop-adapter.js'

const installed = new WeakSet<THREE.MeshStandardMaterial>()

// The same transform as a glTF UV set, evaluated in three world planes.
// Explicit gradients are taken before discarding minor axes.
function projection(name: string) {
  const normal = name === 'normalMap'
  const grain = name === 'swRockGrain'
  const body = ['zy', 'xz', 'xy'].map((axes, i) => {
    const axis = 'xyz'[i]
    const unpack = ['vec3(0.,q.y,q.x)', 'vec3(q.x,0.,q.y)', 'vec3(q.x,q.y,0.)'][i]
    return `
  if (w.${axis} > 0.0) {
    vec2 st = ${grain ? `m * p.${axes}` : `(m * vec3(p.${axes},1.0)).xy`};
    vec2 u = mat2(m) * dx.${axes}, v = mat2(m) * dy.${axes};
    #ifdef SW_ARRAY_${name}
      vec4 texel = textureGrad(swAtlas_${name},vec3(st,swIndex_${name}),u,v);
    #else
      vec4 texel = textureGrad(${name},st,u,v);
    #endif
    ${grain ? 'result += swRockChannels(texel) * w.' + axis + ';' : normal ? `vec2 q = (texel.xy * 2.0 - 1.0) * normalScale;
    result.xyz += ${unpack} * w.${axis};` : `result += texel * w.${axis};`}
  }`
  }).join('')
  return `
${grain ? 'uniform sampler2D swRockGrain;' : '#ifdef USE_' + name.toUpperCase() + '\nuniform mat3 ' + name + 'Transform;'}
vec4 swRock_${name}(vec3 w, ${grain ? 'vec3 p, mat2 m' : 'float scale'}) {
  ${grain ? '' : 'vec3 p = swRockPosition * scale;'}
  vec3 dx = dFdx(p), dy = dFdy(p);
  ${grain ? '' : 'mat3 m = ' + name + 'Transform * mat3(1./swRockRepeat.x,0.,0.,0.,1./swRockRepeat.y,0.,0.,0.,1.);'}
  vec4 result = vec4(0.0);
  ${body}
  return result;
}
${grain ? '' : '#endif'}
`
}

const declarations = /* glsl */ `
varying vec3 swRockPosition;
uniform vec2 swRockRepeat;
uniform vec4 swRockFrame;
uniform float swAutoStone;
uniform sampler2D swShoreAtlas;
uniform vec4 swShoreRect;
uniform vec2 swShoreElevations;
vec3 swRockWeights(vec3 n) {
  vec3 q = n * n;
  q *= q;
  if (swRockFrame.x < 0.62) {
    if (q.y >= max(q.x,q.z)) return vec3(0,1,0);
    return q.x > q.z ? vec3(1,0,0) : vec3(0,0,1);
  }
  if (swRockFrame.x < 0.8) {
    if (q.x <= min(q.y,q.z)) q.x = 0.;
    else if (q.y <= q.z) q.y = 0.;
    else q.z = 0.;
  }
  q = max(q - vec3(0.001),vec3(0.0));
  return q / max(1.e-6,q.x + q.y + q.z);
}
// Shape the cellular gap before blending axes. Averaging distances first
// would erase the joints wherever a bevel sees two different cells.
vec4 swRockChannels(vec4 t) {
  float gap = 1.0 - smoothstep(.035,.145,t.g);
  float lip = 1.0 - smoothstep(.065,.39,t.g);
  return vec4(t.r, .72 * gap + .28 * lip, t.b, t.a);
}
${projection('swRockGrain')}
`

const maps = ['map', 'roughnessMap', 'normalMap', 'bumpMap'].map(projection).join('')
// Three's defaultnormal_vertex already compensates for non-uniform instance scale.
const base = /* glsl */ `
vec3 swN = normalize(vNormal * mat3(viewMatrix));
vec3 swW = swRockWeights(swN);
`

const finish = /* glsl */ `
if (swRockFrame.x > .45) {
  vec3 p = swRockPosition;
  vec3 vx = dFdx(-vViewPosition), vy = dFdy(-vViewPosition);
  float pixel = max(length(vx),length(vy));
  // A single 4.8 degree dip for all projections. Two oblique, incommensurate
  // folds (about 21 and 39 m) displace the beds, never the visible mesh.
  float fold = .46 * sin(dot(p.xz,vec2(.139,-.082))) + .21 * sin(dot(p.xz,vec2(.118,.277)));
  float level = p.y + dot(p.xz,vec2(.073,.041)) + fold;
  float upright = smoothstep(-.88,-.12,swN.y);
  // 16 cells per tile. About 4.2 by 1.32 m on a wall, chunkier on the
  // underside. Keep the vertical coordinate independent of the projection.
  vec3 jointPos = vec3(p.x + .19 * level, level, p.z - .23 * level);
  float grit = 0.;
  if (swRockFrame.x > .62) {
    // A rotated 6.4 m tile gives 5-10 cm grain and 40 cm inclusions.
    // Its weather channel weathers the joint edges without another read.
    vec4 dust = swRock_swRockGrain(swW,p / 6.4,mat2(.8,.6,-.6,.8));
    float fine = (1. - smoothstep(.018,.115,pixel)) * smoothstep(.58,1.,swRockFrame.x);
    grit = (dust.r - .5 + .22 * (.2 - dust.g)) * fine;
    jointPos += vec3(.26,.19,-.31) * (dust.b - .5) + .038 * grit;
  }
  jointPos /= vec3(67.2,21.12,61.6);
  vec4 rock = swRock_swRockGrain(swW,jointPos,mat2(1.0));
  float bed = level + .26 * (rock.b - .5);
  float phase = bed * .69 + .82 * sin(bed * .39 + 1.7);
  float layers = .67 * sin(phase) + .33 * sin(bed * 1.57 + fold);
  float shelf = smoothstep(-.32,.29,layers);
  float block = rock.a - .5;
  float contrast = mix(block * 1.6, layers, upright);
  float detail = smoothstep(.4,.62,swRockFrame.x) * swStone;
  // A ~35-130 mm fissure with a softer lip. Mips filter the cellular gap,
  // and projected coverage retires narrow cracks before the broad shoulders.
  float coverage = 1.0 - smoothstep(.035,.155,pixel);
  float shoulder = 1.0 - smoothstep(.14,.66,pixel);
  float fracture = rock.g * mix(.15,1.,smoothstep(.28,.69,rock.b + .14 * block));
  float depth = .008 + .020 * rock.a;
  float crevice = fracture * (.06 + .10 * rock.a) * coverage;
  float height = .014 * (shelf - .5) * upright * shoulder
    + .012 * block * shoulder - depth * fracture * coverage + grit * .0032;
  float value = .076 * contrast + .052 * block * shoulder - crevice + grit * .16;
  float damp = 0.;
  if (swShoreRect.z > 0.) {
    vec2 st = (p.xz-swShoreRect.xy)*swShoreRect.zw;
    vec4 water = texture2D(swShoreAtlas,st);
    float edge = p.y - (swShoreElevations.x + water.r * swShoreElevations.y);
    float inside = step(0.,min(st.x,st.y)) * step(max(st.x,st.y),1.);
    damp = (1.-smoothstep(.08,.68,abs(edge))) * water.g * water.a * inside;
  }
  diffuseColor.rgb *= 1. + detail * (value - damp * .21);
  float dry = roughnessFactor + .13 * grit + .046 * block + .05 * fracture;
  #if !defined(USE_ROUGHNESSMAP) && !defined(USE_MAP)
    dry = clamp(dry, .72 * (1. - swRockFrame.z * .6), .96);
  #endif
  roughnessFactor = mix(roughnessFactor,dry * (1. - damp * .16),detail);
  swHeight += height * detail * swRockFrame.y;
  vec3 ax = cross(vy, normal), ay = cross(normal, vx);
  float area = dot(vx, ax);
  vec3 gradient = sign(area) * (ax * dFdx(swHeight) + ay * dFdy(swHeight));
  normal = normalize(max(1.e-10,abs(area)) * normal - gradient);
}
`

/** Patch in place: an embedded surface can finish decoding after the
 * geology has been mounted. No copy of its material or map is retained. */
export function attachRockSurface(material: THREE.MeshStandardMaterial, view: WorldViewV2, tracker: ResourceTracker,
  quality: ThreeQuality | undefined, repeat: number[], natural = false, automatic = natural) {
  if (installed.has(material)) return
  installed.add(material)
  const old = material.onBeforeCompile, key = material.customProgramCacheKey
  const fallback = key === THREE.Material.prototype.customProgramCacheKey ? old.toString() : undefined
  const { swShoreAtlas, swShoreRect, swShoreElevations } = setSurfaceDetailWater(tracker, view)
  const uniforms = { swShoreAtlas, swShoreRect, swShoreElevations,
    swAutoStone: { value: automatic ? 1 : 0 },
    swRockRepeat: { value: new THREE.Vector2(repeat[0], repeat[1]) },
    swRockFrame: frameUniform(tracker, quality), swRockGrain: { value: surfaceNoiseTexture(tracker) } }
  material.customProgramCacheKey = () => (fallback ?? key.call(material)) + (natural ? '/rock/turf' : '/rock')
  material.onBeforeCompile = (shader, renderer) => {
    old.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = 'varying vec3 swRockPosition;\n' + shader.vertexShader.replace('#include <project_vertex>',
      /* glsl */ `#include <project_vertex>
vec4 swWorldPos = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  swWorldPos = instanceMatrix * swWorldPos;
#endif
swRockPosition = (modelMatrix * swWorldPos).xyz;`)
    const header = '#include <clipping_planes_pars_fragment>'
    let source = shader.fragmentShader.replace(header, header + '\n' + declarations + (natural ? '' : maps))
      .replace('#include <map_fragment>', base + (natural ? '#include <map_fragment>' : `
#ifdef USE_MAP
  diffuseColor *= swRock_map(swW,1.);
#endif
`))
    if (!natural) source = source.replace('#include <roughnessmap_fragment>', `
float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  if (swRockFrame.x > 0.45) roughnessFactor *= swRock_roughnessMap(swW,1.).g;
#endif
`).replace('#include <normal_fragment_maps>', `
float swHeight = 0.;
if (swRockFrame.x > 0.45) {
  #ifdef USE_NORMALMAP
    vec3 delta = swRock_normalMap(swW,1.).xyz;
    normal = normalize(normal + mat3(viewMatrix) * (delta - swN * dot(swN,delta)));
  #elif defined(USE_BUMPMAP)
    swHeight = (swRock_bumpMap(swW,1.).r - .5) * bumpScale;
  #endif
}
`)
    const last = '#include <clearcoat_normal_fragment_begin>'
    shader.fragmentShader = source.replace(last, (natural ? 'float swHeight = 0.;\n' : '') + `
float swStone = 1.;
if (swAutoStone > 0.5) {
  float swTurf = swN.y > 0. ? smoothstep(0.37,0.78,swN.y) : 0.;
  swStone = 1. - swTurf;
  diffuseColor.rgb = mix(vec3(0.225,0.19,0.154),diffuseColor.rgb,swTurf);
  normal = normalize(mix(normalize(vNormal),normal,swTurf));
  swHeight *= swTurf;
}
` + finish + last)
  }
  material.needsUpdate = true
}
