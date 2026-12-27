import * as THREE from 'three'
import { surfaceNoiseTexture } from './surface-detail-textures.js'
import { rockFrameUniform } from './surface-detail.js'
import { acquireRockPbrLease, rockPbrSource } from './rock-pbr.js'
import { hasPendingRockResources, registerRockPreparation } from './rock-pbr-resources.js'
import type { RockPbrUniformBundle } from './rock-pbr-types.js'
import { registerRockFinish, rockFinish, type RockFinish } from './rock-finish.js'
import { bindSkyVisibility, contactGLSL, groundIndirect, rockContactAtlas, setSkyAttributeDefaults } from './rock-contact-atlas.js'
import { installIndirectCapture } from './indirect-capture.js'
import { MAX_ROCK_ECOLOGY_RUNOFFS, rockEcologyUniforms } from './rock-ecology.js'
import { mineralGLSL, projectionGLSL, sampleMineralGLSL } from './rock-projection.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { WorldViewV2 } from '@sceneweave/core'
import type { ThreeQuality } from './prop-adapter.js'

const installed = new WeakSet<THREE.MeshStandardMaterial>()

// A decoded swatch can arrive after compilation. Keep the binding stable
// through the choice of lease and the replacement of its neutral maps.
function mineralUniforms(finish: RockFinish, tracker: ResourceTracker, view: WorldViewV2) {
  let lease: RockPbrUniformBundle | undefined
  const profile = new THREE.Vector4()
  const source = rockPbrSource(view, tracker, () => {
    select()
    // Three retains uniforms per material across cached program variants.
    // Release those bindings before reusing a previously compiled variant.
    if (finish.library) finish.material.dispose()
  })
  function select() {
    if (tracker.isDisposed()) return
    profile.set(finish.lithology === 'sandstone' ? 0 : finish.lithology === 'basalt' ? 1 : 2, 1, finish.strength,
      finish.library ? 1 : finish.paint === 'landscape' ? .7 : .35)
    const owner = source()
    if (finish.library && !finish.pending && owner) {
      const next = acquireRockPbrLease(finish.lithology, owner)
      if (owner !== tracker && lease !== next.uniforms && hasPendingRockResources(owner)) registerRockPreparation(tracker, next.readyPromise)
      lease = next.uniforms
    } else lease = undefined
  }
  finish.onResolved = select
  select()
  const swRockProfile = { get value() {
    profile.y = lease?.swRockProfile.value.y ?? 1
    return profile
  } }
  const grain = () => {
    const owner = source()
    return owner ? surfaceNoiseTexture(owner) : null
  }
  const mean = new THREE.Vector3(1, 1, 1), scale = new THREE.Vector4(12, 11, 3, 2.8)
  const libraryUniforms = {
    swRockProfile,
    swRockReady: { get value() { return lease?.swRockReady.value ?? 0 } },
    swRockAlbedo: { get value() {
      // Reuse this sampler for procedural fallback. Ready materials never
      // allocate or bind an additional grain tile.
      return lease && lease.swRockReady.value > .5 ? lease.swRockAlbedo.value : grain()
    } },
    swRockControls: { get value() { return lease?.swRockControls.value ?? null } },
    swRockNormalXY: { get value() { return lease?.swRockNormalXY.value ?? null } },
    swRockMean: { get value() { return lease?.swRockMean.value ?? mean } },
    swRockScale: { get value() { return lease?.swRockScale.value ?? scale } },
  }
  const proceduralUniforms = { swRockProfile, swRockGrain: { get value() { return grain() } } }
  return { libraryUniforms, proceduralUniforms, library: () => !!source() && finish.library }
}

// Authored UV scale/rotation/translation and layer indices remain owned by
// Three and the pack layer adapter. Only the source coordinates change.
function projection(name: string) {
  const body = ['x', 'y', 'z'].map(axis => `
  if (w.${axis} > 0.) {
    mat3 frame = swPlane${axis.toUpperCase()}(s.${axis});
    vec2 st = (m * vec3((p * frame).xy,1.)).xy;
    vec2 u = mat2(m) * (dx * frame).xy, v = mat2(m) * (dy * frame).xy;
    #ifdef SW_ARRAY_${name}
      vec4 texel = textureGrad(swAtlas_${name},vec3(st,swIndex_${name}),u,v);
    #else
      vec4 texel = textureGrad(${name},st,u,v);
    #endif
    ${name === 'normalMap' ? `vec2 q = (texel.xy * 2. - 1.) * normalScale;
    mat2 axes = mat2(normalize(vec2(m[0].x,m[1].x)),normalize(vec2(m[0].y,m[1].y)));
    result.xyz += frame * swRNM(n * frame,normalize(vec3(axes * q,max(.001,texel.z*2.-1.)))) * w.${axis};`
    : `result += texel * w.${axis};`}
  }`).join('')
  return /* glsl */ `
#ifdef USE_${name.toUpperCase()}
uniform mat3 ${name}Transform;
vec4 swRock_${name}(vec3 w, vec3 n, vec3 s) {
  vec3 p = swRockPosition, dx = dFdx(p), dy = dFdy(p);
  mat3 m = ${name}Transform * mat3(1./swRockRepeat.x,0.,0.,0.,1./swRockRepeat.y,0.,0.,0.,1.);
  vec4 result = vec4(0.);
  ${body}
  return result;
}
#endif
`
}

const maps = ['map', 'roughnessMap', 'normalMap', 'bumpMap'].map(projection).join('')
const declarations = /* glsl */ `
varying vec3 swRockPosition;
varying float swSculptCavity;
uniform vec2 swRockRepeat;
uniform float swAutoStone;
uniform float swAuthoredFinish;
uniform vec3 swStoneColor;
uniform vec4 swRockProfile;
`

// Three's defaultnormal_vertex compensates for non-uniform instance scale.
// Use the original geometric normal for placement, including the underside.
const base = /* glsl */ `
vec3 swN = normalize(vNormal * mat3(viewMatrix));
vec3 swSign = mix(vec3(-1.),vec3(1.),step(vec3(0.),swN));
vec3 swW = swRockWeights(swN);
if (swRockFrame.x < .5 && swAuthoredFinish < .5) {
  swW = swW.y >= max(swW.x,swW.z) ? vec3(0,1,0) : swW.x > swW.z ? vec3(1,0,0) : vec3(0,0,1);
}
`

const authoredNormal = /* glsl */ `
float swHeight = 0.;
if (swRockFrame.x > .45 || swAuthoredFinish > .5) {
  #ifdef USE_NORMALMAP
    normal = normalize(mat3(viewMatrix)*swRock_normalMap(swW,swN,swSign).xyz) * faceDirection;
  #elif defined(USE_BUMPMAP)
    swHeight = (swRock_bumpMap(swW,swN,swSign).r - .5) * bumpScale;
  #endif
}
`

export const rockEcologyGLSL = /* glsl */ `
uniform vec4 swRockEcoPos[${MAX_ROCK_ECOLOGY_RUNOFFS}];
uniform vec4 swRockEcoMeta[${MAX_ROCK_ECOLOGY_RUNOFFS}];
uniform vec4 swRockEcoFlags;
uniform vec3 swRockEcoTint;

// q is the nearest toe texel's one-based slot. Only a verified waterfall
// column can carry growth onto the downward side of the geometric surface.
float swRockMoss(vec3 p, float geoY, float q, float wetFactor, float shelterFactor,
    float cavity, float rockHeight, float bioNoise, float flow, float stone, inout vec3 albedo, inout float finish) {
  if (q < 1. || q > ${MAX_ROCK_ECOLOGY_RUNOFFS}. || swRockEcoFlags.x < .5 || stone <= 0.) return 0.;
  int index = int(q) - 1;
  vec4 pos = swRockEcoPos[index], meta = swRockEcoMeta[index];
  bool activeSpray = meta.z == 2. && meta.w > .5;
  if (meta.w < .5 || (geoY < -.35 && !activeSpray)) return 0.;
  float orientation = smoothstep(-.35,-.20,geoY);
  if (activeSpray) orientation = mix(.16,1.,orientation);
  float drop = pos.z - p.y;
  vec2 delta = (p.xz - pos.xy) / pos.w;
  float radius2 = dot(delta,delta);
  float crevice = .42*cavity + .23*(1.-rockHeight) + .35*bioNoise;
  if (meta.z == 1. || meta.w > 1.) {
    // Hardy stone keeps its restrictive driver and crevice threshold, even in spray.
    float footprint = 1. - smoothstep(0.,1.,radius2);
    float reach = meta.x;
    float runoff = meta.y * footprint * smoothstep(-.18,.08,drop)
      * (1. - smoothstep(min(.4,.99*reach),reach,drop));
    float driver = clamp(.70*runoff + .65*wetFactor + .20*shelterFactor,0.,1.);
    float biome = stone * smoothstep(0.,.24,runoff);
    float moss = driver * smoothstep(.42,.72,crevice) * orientation * biome;
    bool dry = activeSpray ? meta.w == 2. : q <= ${MAX_ROCK_ECOLOGY_RUNOFFS / 3}. + swRockEcoFlags.z;
    if (dry) {
      // Dry fissures retain a warm stain, even during rain.
      float patina = moss * smoothstep(.46,.82,cavity) * (.25+.75*shelterFactor);
      albedo *= 1. - patina * vec3(.14,.16,.18);
      return 0.;
    }
    // Sea-cliff lichen keeps the underlying luminance in moonlit recesses.
    moss *= .20 + .16*wetFactor;
    float value = max(.045,dot(albedo,vec3(.2126,.7152,.0722)));
    albedo = mix(albedo,value*vec3(.90,1.045,.91),moss);
    finish = mix(finish,.77,moss);
    return moss;
  }

  // Keep the directional flow visible even where weather and fracture
  // saturate bioNoise. Erode streaks inside the verified column only.
  float streak = smoothstep(.22,.84,.30*bioNoise + .50*flow + .20*(1.-rockHeight));
  float reach = min(2.4,meta.x);
  float full = min(.5,.8*reach);
  float xy = 1. - smoothstep(.14,mix(.58,1.,streak),radius2);
  float crown = smoothstep(-.18,0.,drop);
  float falloff = 1. - smoothstep(full,mix(full,reach,.5+.5*streak),drop);
  float envelope = xy * crown * falloff;
  float biology = clamp(.95*meta.y + .45*wetFactor + .15*shelterFactor,0.,1.);
  float moss = envelope * biology * smoothstep(.18,.44,crevice) * orientation * stone;

  vec3 foliage = mix(vec3(.113,.184,.033),vec3(.020,.195,.064),streak);
  vec3 tint = mix(foliage,swRockEcoTint,.32) * (.76+.20*bioNoise+.28*(1.-rockHeight));
  // Keep the mineral grain visible even where matte nap closes over the wet film.
  albedo = mix(albedo,tint,.91*moss);
  finish = mix(finish,.86+.09*bioNoise,smoothstep(0.,.20,moss));
  return moss;
}
`

// Dark coastal basalt can already be in deep blue shadow before the
// mineral AO pass. Ease only that extra occlusion, preserving authored AO.
const coastalShadeGLSL = /* glsl */ `
if (swRockEcoFlags.w > .5 && swRockProfile.x == 1.) {
  vec3 swLit = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse * swRockAO;
  float swLuma = dot(swLit,vec3(.2126,.7152,.0722));
  swRockAO = mix(1.,swRockAO,smoothstep(.024,.055,swLuma));
}
`

function finishGLSL(library: boolean, contact: boolean, ground: boolean) {
  return /* glsl */ `
float swRockAO = swSkyAO(vec2(0.));
if (swRockFrame.x > 0.) {
  vec3 p = swRockPosition;
  vec3 vx = dFdx(-vViewPosition), vy = dFdy(-vViewPosition);
  float pixel = max(length(vx),length(vy));
  float sedimentary = 1.-step(.5,swRockProfile.x);
  float basalt = 1.-step(.5,abs(swRockProfile.x-1.));
  float fold = .46*sin(dot(p.xz,vec2(.139,-.082))) + .21*sin(dot(p.xz,vec2(.118,.277)));
  float level = p.y + dot(p.xz,vec2(.073,.041)) + fold;
  vec3 modulation = vec3(1.);
  vec4 controls = vec4(1.,.84,.5,0.);
  vec3 detailN = swN;
  ${library ? sampleMineralGLSL : ''}
  ${library ? 'if (swRockReady <= .5)' : ''} {
    // Cellular fallback on the same world dip, with no additional PBR sampler.
    vec2 st = vec2(p.x*.81-p.z*.59,level+.39*p.z) / vec2(58.,22.);
    vec4 grain = textureGrad(${library ? 'swRockAlbedo' : 'swRockGrain'},st,dFdx(st),dFdy(st));
    controls.ba = vec2(grain.a,.76*(1.-smoothstep(.03,.18,grain.g)));
    modulation += vec3((grain.r-.5)*.19);
  }
  float narrow = 1.-smoothstep(.035,.15,pixel);
  float shoulder = 1.-smoothstep(.14,.66,pixel);
  float block = controls.b - .5;
  float cavity = controls.a;
  float bed = level + .26*block;
  float layers = .67*sin(bed*.69+.82*sin(bed*.39+1.7)) + .33*sin(bed*1.57+fold);
  float bedding = mix(.09,1.,sedimentary)*smoothstep(-.88,-.12,swN.y);
  float fracture = sin(dot(p,vec3(.71,.13,-.42))+fold)*sin(dot(p,vec3(.36,-.23,.54)));
  float stone = swStone * smoothstep(.15,.57,swRockFrame.x);
  float strength = swRockProfile.z * stone;
  float variation = .081*layers*bedding + (.033+.024*basalt)*fracture*(1.-sedimentary);
  // Pale crystalline edges retain midtones in low-key light. Recesses
  // keep their original mineral palette and indirect occlusion.
  variation += .11*basalt*(1.-cavity)*smoothstep(.16,.66,controls.b)*shoulder;
  float stain = .061*cavity*narrow;
  diffuseColor.rgb *= mix(vec3(1.),clamp(modulation,vec3(.68),vec3(1.32)),strength);
  diffuseColor.rgb *= 1. + strength*(variation + .085*block*shoulder - stain);

  float wetness = 0., deposit = 0., contactShadow = 0.;
  vec2 shelter = vec2(0.);
  vec3 sedimentTint = diffuseColor.rgb;
  vec3 sedimentNormal = vec3(0.);
  ${contact ? `
  vec2 uv = swContactUV(p);
  wetness = swMoisture(uv,p.y);
  shelter = ${ground ? 'swGroundShelter' : 'swShelter(uv,p.y)'};
  vec3 toe = ${ground ? 'swGroundToe' : 'swToe(uv,p.y)'};
  if (toe.y > 0. && toe.x >= -.18 && toe.x < 1.6) {
    vec4 pigment = ${ground ? 'swGroundPigment' : 'swPigment(uv)'};
    vec2 sediment = swSediment(p.xz);
    float hr = mix(.35,1.6,pigment.a);
    float tr = clamp(toe.x/hr,0.,1.);
    float foot = smoothstep(.0,.64,toe.y) * smoothstep(-.18,-.02,toe.x);
    deposit = swHeightBlend(tr,controls.b,sediment) * foot;
    sedimentTint = pigment.rgb * (.78 + .44*sediment.x);
    vec2 slope = swSedimentSlope(p.xz,sediment.y);
    vec3 gradient = vec3(slope.x,0.,slope.y);
    sedimentNormal = mat3(viewMatrix)*(swN*dot(swN,gradient)-gradient);
    contactShadow = swTightShadow(toe.x,pigment.a)*foot;
  }` : ''}
  float runoff = .5 + .5*sin(dot(p.xz,vec2(5.4,-3.7))+.17*level+block);
  float exposure = 1.-shelter.y;
  float retained = swRockFrame.w * (.19 + .35*cavity);
  float damp = max(wetness * (.87+.13*runoff),swRockFrame.z * exposure * (.38+retained));
  // Sparse pockets on upward facets only. Undersides receive no dust or lichen.
  float upward = smoothstep(.52,.86,swN.y);
  float weather = .5 + .25*sin(dot(p.xz,vec2(.94,-.47))+fold) + .25*sin(dot(p.xz,vec2(.39,1.13))-.31*level);
  float pocket = .63*weather + .23*cavity + .14*(1.-controls.b) + .078*shelter.y;
  float ledge = upward * smoothstep(.58,.72,pocket) * stone * swRockProfile.w;
  float lichen = damp * smoothstep(.62,.88,weather) * ledge;
  float dust = ledge * (1.-damp);
  diffuseColor.rgb = mix(diffuseColor.rgb,sedimentTint,.74*deposit*stone*swRockProfile.w);
  diffuseColor.rgb *= mix(vec3(1.),vec3(1.19,1.14,1.08),dust);
  diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.115,.143,.067),.29*lichen);
  // Global wetness has already adjusted the material. Do not compound films.
  float localWet = stone * swRockProfile.w * max(0.,damp - swRockFrame.z*.55);
  diffuseColor.rgb *= 1.-localWet*vec3(.22,.19,.16);
  float dry = roughnessFactor * (1. + strength*(controls.g-.84 + .036*sedimentary - .052*basalt + .034*(1.-narrow)));
  dry = mix(dry,.90,clamp(.62*deposit*strength+.27*dust,0.,1.));
  roughnessFactor = clamp(mix(dry,mix(.52,.31,wetness),localWet),.05,1.);
  ${contact ? `
  // Separate the vine-like streaks from broad folds while the mineral mips
  // converge. Fade their fine relief sooner than the colour variation.
  float flow = mix(.5,runoff,shoulder);
  float bioNoise = smoothstep(.10,.65,.44*weather + .32*(.5+.5*fracture) + .24*flow);
  float moss = swRockMoss(p,swN.y,toe.z,damp,shelter.y,cavity,controls.b,bioNoise,flow,stone*swRockProfile.w,
    diffuseColor.rgb,roughnessFactor);` : ''}

  // Reoriented mineral slope is additive to authored relief. Apply relief
  // once, after both tangent layers, leaving other channels live at zero.
  vec3 geological = normalize(detailN)-swN;
  float bump = (.014*(smoothstep(-.32,.29,layers)-.5)*bedding + .009*block)*shoulder - .011*cavity*narrow;
  vec3 ax = cross(vy,normal), ay = cross(normal,vx);
  float area = dot(vx,ax);
  vec3 grad = sign(area)*(ax*dFdx(bump) + ay*dFdy(bump)) / max(1.e-10,abs(area));
  ${contact ? `// Differentiate continuous streaks before masking to keep the adjacent bare stone flat.
  grad += .0035*moss*narrow*sign(area)*(ax*dFdx(runoff) + ay*dFdy(runoff)) / max(1.e-10,abs(area));` : ''}
  vec3 authored = sign(area)*(ax*dFdx(swHeight) + ay*dFdy(swHeight)) / max(1.e-10,abs(area));
  vec3 reliefDelta = mat3(viewMatrix)*geological*faceDirection - grad;
  normal = normalize(normal - authored + mix(reliefDelta,sedimentNormal,deposit*.72) * strength * swRockFrame.y);
  ${contact ? `if (moss > 0. && swRockFrame.y > 0.) {
    normal = normalize(mix(normal,normalize(vNormal)*faceDirection,.45*moss*min(1.,swRockFrame.y)));
  }` : ''}

  float occlusion = (1.-.36*(1.-controls.r))*(1.-.22*contactShadow)*(1.-.65*swSculptCavity);
  swRockAO = max(swSkyVisFloor,swSkyAO(shelter)*mix(1.,max(.62,occlusion),stone));
}
#ifndef USE_NORMALMAP
#ifdef USE_BUMPMAP
if (swRockFrame.x <= 0. && swAuthoredFinish > .5) {
  vec3 ax = cross(dFdy(-vViewPosition), normal), ay = cross(normal, dFdx(-vViewPosition));
  float area = dot(dFdx(-vViewPosition), ax);
  vec3 bump = sign(area) * (ax * dFdx(swHeight) + ay * dFdy(swHeight)) / max(1.e-10, abs(area));
  normal = normalize(normal - bump);
}
#endif
#endif
`
}

/** Patch in place. Embedded surfaces can finish decoding after the geometry
 * is mounted. A host and its instanced attachments share this exact material. */
export function attachRockSurface(material: THREE.MeshStandardMaterial, view: WorldViewV2, tracker: ResourceTracker,
  quality: ThreeQuality | undefined, repeat: number[], natural = false, automatic = natural) {
  if (tracker.staticScene || installed.has(material)) return
  installed.add(material)
  // The distant apron has no playable sky receivers.
  setSkyAttributeDefaults(material)
  const old = material.onBeforeCompile, key = material.customProgramCacheKey
  const fallback = key === THREE.Material.prototype.customProgramCacheKey ? old.toString() : undefined
  const finish = rockFinish(material) ?? registerRockFinish({ material, repeat: [repeat[0], repeat[1]] },
    { paint: !automatic && (material.normalMap || material.roughnessMap) ? 'pbr' : 'automatic' })
  // The selected rock meshes may be built before their pocket atlas is finalized.
  const contacts = () => finish.paint === 'landscape' ? undefined : rockContactAtlas(view, tracker)
  const frame = rockFrameUniform(tracker, quality)
  const mineral = mineralUniforms(finish, tracker, view)
  const uniforms = {
    swAutoStone: { value: automatic ? 1 : 0 },
    swAuthoredFinish: { value: +(finish.paint === 'pbr' || finish.paint === 'colour' || finish.paint === 'authored') },
    swStoneColor: { value: finish.stoneColor ?? new THREE.Color(.225, .19, .154) },
    swRockRepeat: { value: new THREE.Vector2(repeat[0], repeat[1]) },
    swRockFrame: frame,
  }
  material.customProgramCacheKey = () => (fallback ?? key.call(material)) + (natural ? '/rock/turf' : '/rock')
    + (mineral.library() ? '' : '/legacy') + (contacts() ? '/contact' : '')
  material.onBeforeCompile = (shader, renderer) => {
    old.call(material, shader, renderer)
    const contact = contacts()
    const ground = !!shader.uniforms.swRockContact
    const library = mineral.library()
    bindSkyVisibility(shader, tracker)
    Object.assign(shader.uniforms, uniforms, library ? mineral.libraryUniforms : mineral.proceduralUniforms)
    if (contact) Object.assign(shader.uniforms, contact, rockEcologyUniforms(tracker, view))
    shader.vertexShader = 'varying vec3 swRockPosition;\nvarying float swSculptCavity;\n' +
      shader.vertexShader.replace('#include <color_vertex>', /* glsl */ `#include <color_vertex>
swSculptCavity = 0.;
#if defined(USE_INSTANCING_COLOR) && defined(USE_COLOR)
  // The sculptor's grayscale cavity is indirect. Keep the mineral shade,
  // and leave the original COLOR_0 untouched for static export.
  swSculptCavity = 1. - color.r;
  vColor.rgb = instanceColor.rgb;
#endif`).replace('#include <project_vertex>',
      /* glsl */ `#include <project_vertex>
vec4 swWorldPos = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  swWorldPos = instanceMatrix * swWorldPos;
#endif
swRockPosition = (modelMatrix * swWorldPos).xyz;`)
    const header = '#include <clipping_planes_pars_fragment>'
    const common = ground ? '' : 'uniform vec4 swRockFrame;\n' + (contact ? contactGLSL : '')
    const functions = common + (contact ? rockEcologyGLSL : '') + declarations + projectionGLSL +
      (library ? mineralGLSL : 'uniform sampler2D swRockGrain;\n') + (natural ? '' : maps)
    let source = shader.fragmentShader.replace(header, header + '\n' + functions)
      .replace('#include <map_fragment>', base + (natural ? '#include <map_fragment>' : `
#ifdef USE_MAP
  diffuseColor *= swRock_map(swW,swN,swSign);
#endif
`))
    if (!natural) source = source.replace('#include <roughnessmap_fragment>', `
float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  if (swRockFrame.x > .45 || swAuthoredFinish > .5) roughnessFactor *= swRock_roughnessMap(swW,swN,swSign).g;
#endif
`).replace('#include <normal_fragment_maps>', authoredNormal)
    const last = '#include <clearcoat_normal_fragment_begin>'
    // A sampled slope and its bench can share a single shader. Apply one
    // combined AO multiplier so their overlap still obeys the indirect floor.
    source = source.replace(groundIndirect, '')
    const indirect = ground ? 'max(.62,swRockAO*swGroundAO)' : 'swRockAO'
    shader.fragmentShader = source.replace(last, (natural ? 'float swHeight = 0.;\n' : '') + `
float swStone = 1.;
if (swAutoStone > 0.5) {
  float swTurf = swN.y > 0. ? smoothstep(0.37,0.78,swN.y) : 0.;
  swStone = 1. - swTurf;
  diffuseColor.rgb = mix(swStoneColor*(1.-.46*swRockFrame.z),diffuseColor.rgb,swTurf);
  normal = normalize(mix(normalize(vNormal),normal,swTurf));
  swHeight *= swTurf;
}
` + finishGLSL(library, !!contact, ground) + last)
      .replace('#include <aomap_fragment>', (contact && library ? coastalShadeGLSL : '') +
        '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= ' + indirect + ';')
  }
  installIndirectCapture(material, tracker)
  material.needsUpdate = true
}
