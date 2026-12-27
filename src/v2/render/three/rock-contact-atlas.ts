import * as THREE from 'three'
import { isLayerHidden, sameJsonValue, type AudienceSceneV2, type WorldViewV2 } from '@sceneweave/core'
import { compileRockContacts, hasRockMassHosts, type GeologyV2, type RockContactFieldV3, type RockMassPlanV3 } from '@sceneweave/terrain'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import { A4_INSTANCE_SKY_VIS_ATTR, A4_SKY_VIS_ATTR, skyVisibilityUniforms } from './a4-contract.js'
import { installIndirectCapture } from './indirect-capture.js'
import {
  encodeEcologyContactPixels, getRockEcologyRunoffs, matchesRockProjection, registerRockEcologyRunoffs,
} from './rock-ecology.js'
import { registerRockCustomTexture, unregisterRockCustomTexture } from './rock-pbr.js'
import { rockFrameUniform } from './surface-detail.js'

export function participatesInRockContacts(v: WorldViewV2) {
  if (v.floor.terrainDomain === 'none' || v.audience === 'player' && v.floor.visibility === 'gm') return false
  const visible = (source: { layerId?: string; visibility: string }) =>
    (v.audience === 'gm' || source.visibility === 'public') && !isLayerHidden(v.layers, source.layerId)
  return v.floor.terrainDomain === 'patches' || v.escarpments?.some(visible) ||
    v.excavations?.some(c => c.terrainFloorId === v.floor.id && visible(c)) || hasRockMassHosts(v)
}

/** The planner, staging worker and texture owner divide exactly the same
 * storage. Include a runoff-only sibling even when it has no mineral field. */
export function rockContactBudget(view: WorldViewV2, scene?: AudienceSceneV2, tracker?: ResourceTracker) {
  const count = 1 + (scene?.floors.filter(f => f.floor.id !== view.floor.id &&
    (participatesInRockContacts(f) || tracker && getRockEcologyRunoffs(tracker, f).length)).length ?? 0)
  // Keep a complete scene strictly below the shared cap, even for a
  // perfectly square 512² domain. Standalone legacy fields may fill it.
  return Math.floor((4 * 1024 * 1024 - (scene ? 16 : 0)) / count)
}

type AtlasLayout = Pick<RockContactFieldV3, 'sourceId' | 'floorId' | 'audience' | 'boundsMm' | 'width' | 'height' |
  'layerCount' | 'toeRangeMm' | 'moistureRangeMm' | 'shelterRangeMm' | 'hasToe' | 'hasPigment' | 'hasMoisture' | 'hasShelter'>

// A suspended island can have vegetation and no mineral contacts at all.
// Reserve the same four RGBA8 layers and per-floor budget without a CPU field.
function runoffLayout(view: WorldViewV2, quality: ThreeQuality, maxBytes: number): AtlasLayout | undefined {
  const { width: w, height: h } = view.boundsMm
  const budget = Math.floor(maxBytes / 16)
  if (w <= 0 || h <= 0 || budget < 1) return
  const spacing = Math.max(quality === 'balanced' ? 400 : 250, w / 512, h / 512)
  const cols = Math.ceil(w / spacing), rows = Math.ceil(h / spacing)
  const scale = Math.min(1, Math.sqrt(budget / (cols * rows)))
  const width = Math.max(1, Math.min(budget, Math.floor(cols * scale)))
  const height = Math.max(1, Math.min(Math.floor(budget / width), Math.floor(rows * scale)))
  const range = { minMm: 0, spanMm: 1 }
  return { sourceId: view.sourceId, floorId: view.floor.id, audience: view.audience, boundsMm: view.boundsMm,
    width, height, layerCount: 4, toeRangeMm: range, moistureRangeMm: range, shelterRangeMm: range,
    hasToe: false, hasPigment: false, hasMoisture: false, hasShelter: false }
}

function checkProjection(field: AtlasLayout, view: WorldViewV2) {
  if (!matchesRockProjection(field, view)) {
    throw new Error('岩面接触数据与工程、楼层或受众不符。')
  }
}

export function realizeRockContactAtlas(field: AtlasLayout & { pixels?: Uint8Array }, tracker: ResourceTracker, view?: WorldViewV2) {
  if (view) checkProjection(field, view)
  const ecology = view && getRockEcologyRunoffs(tracker, view).length > 0
  // Never write through the planner's contact bytes, including during a rebuild.
  const pixels = field.pixels ? (ecology ? new Uint8Array(field.pixels) : field.pixels) :
    new Uint8Array(field.width * field.height * 4 * field.layerCount)
  if (ecology) encodeEcologyContactPixels(pixels, field, tracker, view)
  const texture = tracker.trackTexture(new THREE.DataArrayTexture(pixels, field.width, field.height, field.layerCount))
  texture.name = 'Rock contacts'
  texture.generateMipmaps = false
  texture.magFilter = texture.minFilter = THREE.NearestFilter
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  registerRockCustomTexture(tracker, texture, pixels.byteLength)
  const { x, y, width, height } = field.boundsMm
  return {
    swRockContact: { value: texture },
    swRockContactRect: { value: new THREE.Vector4(x / 1000, y / 1000, 1000 / width, 1000 / height) },
    swRockContactHeights: { value: [field.toeRangeMm, field.moistureRangeMm, field.shelterRangeMm]
      .map(({ minMm, spanMm }) => new THREE.Vector2(minMm / 1000, spanMm / 1000)) },
    swRockContactFlags: { value: new THREE.Vector4(+(field.hasToe || !!ecology), +field.hasPigment, +field.hasMoisture, +field.hasShelter) },
  }
}

type Uniforms = ReturnType<typeof realizeRockContactAtlas>
type Atlas = AtlasLayout & { uniforms: Uniforms; runoffs: ReturnType<typeof getRockEcologyRunoffs> }
const atlases = new WeakMap<ResourceTracker, WeakMap<WorldViewV2, Atlas>>()
const mounted = new WeakMap<ResourceTracker, WorldViewV2 | null>()
function mountedView(view: WorldViewV2, tracker: ResourceTracker) {
  if (atlases.get(tracker)?.has(view)) return view
  const floor = mounted.get(tracker)
  if (floor?.audience === 'gm' && view.audience === 'gm' && view.floor.id === floor.floor.id &&
    view.sourceId === floor.sourceId) return floor
  return view
}

/** Contacts can survive a plain GM pose edit only while the authorized
 * disclosure scope remains identical. Props and lights are intentionally
 * omitted here. Privacy, audience, floor and visible layers are the fence. */
function sameAuthorizedScope(a: WorldViewV2, b: WorldViewV2) {
  return a.audience === 'gm' && b.audience === 'gm' && a.sourceId === b.sourceId &&
    a.floor.id === b.floor.id && a.floor.visibility === b.floor.visibility &&
    sameJsonValue(a.layers, b.layers) && sameJsonValue(a.privacyVolumes ?? [], b.privacyVolumes ?? []) &&
    sameJsonValue(a.privacyMasks, b.privacyMasks)
}
export function rockContactAtlas(view: WorldViewV2, tracker: ResourceTracker) {
  const atlas = atlases.get(tracker)?.get(view)
  if (atlas && matchesRockProjection(atlas, view)) return atlas.uniforms
}

/** An independent GM prop can change the shelter layer without changing a
 * single shader or ecology probe. Require the exact same decoding contract
 * and return false if even one projection or elevation range has changed. */
export function canReplaceRockContacts(view: WorldViewV2, tracker: ResourceTracker, field: RockContactFieldV3 | null) {
  if (view.audience !== 'gm' || tracker.isDisposed() || tracker.staticScene) return false
  const candidate = view
  view = mountedView(view, tracker)
  if (!sameAuthorizedScope(view, candidate)) return false
  const atlas = atlases.get(tracker)?.get(view)
  if (!atlas || !field) return !atlas && !field
  const a = atlas.boundsMm, b = field.boundsMm
  const same = (u: AtlasLayout['toeRangeMm'], v: AtlasLayout['toeRangeMm']) => u.minMm === v.minMm && u.spanMm === v.spanMm
  return atlas.runoffs === getRockEcologyRunoffs(tracker, view) &&
    matchesRockProjection(atlas, view) && matchesRockProjection(field, view) &&
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height &&
    atlas.width === field.width && atlas.height === field.height && atlas.layerCount === field.layerCount &&
    field.pixels.byteLength === atlas.width * atlas.height * 4 * atlas.layerCount &&
    atlas.hasToe === field.hasToe && atlas.hasPigment === field.hasPigment &&
    atlas.hasMoisture === field.hasMoisture && atlas.hasShelter === field.hasShelter &&
    same(atlas.toeRangeMm, field.toeRangeMm) && same(atlas.moistureRangeMm, field.moistureRangeMm) &&
    same(atlas.shelterRangeMm, field.shelterRangeMm)
}

/** A stable runoff table only changes the low seven bits of toe alpha.
 * Check each differing texel against the original validity bit. In the
 * common shelter-only edit, preserve the exact encoded disk winners. */
function sameToe(upload: Uint8Array, field: Uint8Array, end: number) {
  for (let i = 0; i < end; i += 4) {
    if (upload[i] !== field[i] || upload[i + 1] !== field[i + 1] || upload[i + 2] !== field[i + 2] ||
      (upload[i + 3] >= 128 ? 255 : 0) !== field[i + 3]) return false
  }
  return true
}

/** Keep both the image and uniforms resident. Never write into a planner's
 * immutable byte array, even if the old atlas originally shared that array. */
export function replaceRockContacts(view: WorldViewV2, tracker: ResourceTracker, field: RockContactFieldV3 | null) {
  if (!canReplaceRockContacts(view, tracker, field)) return false
  if (!field) return true
  view = mountedView(view, tracker)
  const texture = rockContactAtlas(view, tracker)!.swRockContact.value
  const ecology = getRockEcologyRunoffs(tracker, view).length > 0
  const current = texture.image.data, next = field.pixels
  const size = field.width * field.height
  if (current instanceof Uint8Array && current.length === next.length && !(current.byteOffset % 4 || next.byteOffset % 4) &&
    (!ecology || sameToe(current, next, size * 4))) {
    const a = new Uint32Array(current.buffer, current.byteOffset, current.length / 4)
    const b = new Uint32Array(next.buffer, next.byteOffset, next.length / 4)
    let start = ecology ? size : 0, end = a.length
    while (start < end && a[start] === b[start]) start++
    if (start === end) return true
    if (ecology) {
      // This texture owns an upload copy. Limit the CPU write to the dirty
      // range. Keep a complete image for context recovery and first upload.
      while (a[end - 1] === b[end - 1]) end--
      a.set(b.subarray(start, end), start)
    } else texture.image.data = next
  } else {
    const pixels = ecology ? next.slice() : next
    if (ecology) encodeEcologyContactPixels(pixels, field, tracker, view)
    texture.image.data = pixels
  }
  texture.needsUpdate = true
  return true
}

/** Immutable projection per mounted floor. The sibling trackers collectively
 * share one budget, even when their lifetimes or upload schedules differ.
 * A planner may supply its field (null if it already found no contacts). */
export function bindRockContactAtlas(view: WorldViewV2, tracker: ResourceTracker, quality: ThreeQuality,
  scene?: AudienceSceneV2, geology?: GeologyV2, plan?: RockMassPlanV3, contacts?: RockContactFieldV3 | null) {
  if (tracker.isDisposed() || tracker.staticScene || rockContactAtlas(view, tracker)) return
  const runoffs = getRockEcologyRunoffs(tracker, view)
  if (!participatesInRockContacts(view) && !runoffs.length) return
  if (contacts) checkProjection(contacts, view)
  const maxBytes = rockContactBudget(view, scene, tracker)
  const compiled = contacts === undefined || (contacts && contacts.byteLength > maxBytes)
    ? compileRockContacts(view, scene, geology, plan, { quality, maxBytes }) : contacts
  if (scene && runoffs.length && view.audience === 'player') registerRockEcologyRunoffs(tracker, view, runoffs, scene)
  const field = compiled ?? (getRockEcologyRunoffs(tracker, view).length ? runoffLayout(view, quality, maxBytes) : undefined)
  if (!field) return
  let floors = atlases.get(tracker)
  if (!floors) {
    atlases.set(tracker, floors = new WeakMap())
    mounted.set(tracker, view)
    tracker.onDispose(() => {
      atlases.delete(tracker)
      mounted.delete(tracker)
    })
  } else if (mounted.get(tracker) !== view) {
    // Shared trackers may have more than one floor. Require exact identity.
    mounted.set(tracker, null)
  }
  const { sourceId, floorId, audience, boundsMm, width, height, layerCount, toeRangeMm, moistureRangeMm, shelterRangeMm,
    hasToe, hasPigment, hasMoisture, hasShelter } = field
  floors.set(view, { sourceId, floorId, audience, boundsMm, width, height, layerCount, toeRangeMm, moistureRangeMm, shelterRangeMm,
    hasToe, hasPigment, hasMoisture, hasShelter,
    runoffs: getRockEcologyRunoffs(tracker, view), uniforms: realizeRockContactAtlas(field, tracker, view) })
}

// A single nearest sample per active layer. Interpolating byte pairs or
// unrelated elevations would create a fictitious ledge between floors.
export function releaseRockContactAtlas(view: WorldViewV2, tracker: ResourceTracker) {
  const floors = atlases.get(tracker)
  const atlas = floors?.get(view)
  if (!atlas) return false
  const texture = atlas.uniforms.swRockContact.value
  floors?.delete(view)
  unregisterRockCustomTexture(tracker, texture)
  tracker.disposeTexture(texture)
  return true
}

export const contactGLSL = /* glsl */ `
uniform highp sampler2DArray swRockContact;
uniform vec4 swRockContactRect;
uniform vec2 swRockContactHeights[3];
uniform vec4 swRockContactFlags;
vec2 swContactUV(vec3 pos) { return (pos.xz - swRockContactRect.xy) * swRockContactRect.zw; }
bool swInside(vec2 uv) { return min(uv.x,uv.y) >= 0. && max(uv.x,uv.y) <= 1.; }
float swInterval(float y, vec2 limits, float edge) {
  return smoothstep(0.,edge,min(y-limits.x,limits.y-y));
}
vec3 swToe(vec2 uv, float y) {
  if (swRockContactFlags.x < .5 || !swInside(uv)) return vec3(0.);
  vec4 toe = textureLod(swRockContact,vec3(uv,0.),0.);
  float h = swRockContactHeights[0].x + dot(toe.rg,vec2(256.,1.) / 257.) * swRockContactHeights[0].y;
  float toeValid = step(.5,toe.a);
  float a = round(toe.a*255.);
  return vec3(y-h,toe.b*toeValid,min(a,255.-a));
}
vec4 swPigment(vec2 uv) {
  if (swRockContactFlags.y < .5) return vec4(0.);
  return textureLod(swRockContact,vec3(uv,1.),0.);
}
float swMoisture(vec2 uv, float y) {
  if (swRockContactFlags.z < .5 || !swInside(uv)) return 0.;
  vec4 record = textureLod(swRockContact,vec3(uv,2.),0.);
  vec3 span = swRockContactHeights[1].x + record.rgb * swRockContactHeights[1].y;
  float reach = y < span.z ? span.z-span.x : span.y-span.z;
  // A tall connected waterfall remains wet at both ends of the sheet.
  float peak = 1. - smoothstep(.06,max(.08,reach),abs(y-span.z));
  float sheet = smoothstep(2.5,4.,span.y-span.x);
  return record.a * mix(peak,1.,.64*sheet) * swInterval(y,span.xy,.085);
}
vec2 swShelter(vec2 uv, float y) {
  if (swRockContactFlags.w < .5 || !swInside(uv)) return vec2(0.);
  vec4 record = textureLod(swRockContact,vec3(uv,3.),0.);
  return record.ba * swInterval(y,swRockContactHeights[2].x + record.rg * swRockContactHeights[2].y,.14);
}
vec2 swSediment(vec2 p) {
  float wind = .56*sin(dot(p,vec2(1.13,.81))) + .44*sin(dot(p,vec2(-.73,1.39)));
  return vec2(.5 + .28*sin(dot(p,vec2(7.7,-5.2))+wind) + .19*sin(dot(p,vec2(3.7,9.4))),wind);
}
// World slope of the two deposit ridges. No derivatives inside a toe branch.
vec2 swSedimentSlope(vec2 p, float wind) {
  vec2 a = vec2(7.7,-5.2), b = vec2(3.7,9.4);
  return .018 * (.28*a*cos(dot(p,a)+wind) + .19*b*cos(dot(p,b)));
}
float swHeightBlend(float t, float substrate, vec2 deposit) {
  float q = clamp(.32 * (substrate - deposit.x) + .12 * deposit.y,-.23,.23);
  return 1. - smoothstep(0.,1.,t + 4.*t*(1.-t)*q);
}
float swTightShadow(float d, float pressure) {
  return 1.-smoothstep(.0,mix(.08,.25,pressure),abs(d));
}
`

/** A shared host finish can be drawn with or without instancing. Three
 * already specializes USE_INSTANCING for those two draw paths. */
export function bindSkyVisibility(shader: Parameters<THREE.Material['onBeforeCompile']>[0], tracker: ResourceTracker) {
  if (shader.uniforms.swSkyVisStrength) return
  Object.assign(shader.uniforms, skyVisibilityUniforms(tracker))
  shader.vertexShader = /* glsl */ `
varying float swSkyVisibility;
#ifdef USE_INSTANCING
  attribute float ${A4_INSTANCE_SKY_VIS_ATTR};
#else
  attribute float ${A4_SKY_VIS_ATTR};
#endif
` + shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
#ifdef USE_INSTANCING
  swSkyVisibility = ${A4_INSTANCE_SKY_VIS_ATTR};
#else
  swSkyVisibility = ${A4_SKY_VIS_ATTR};
#endif`)
  shader.fragmentShader = /* glsl */ `
varying float swSkyVisibility;
uniform float swSkyVisStrength;
uniform float swSkyVisFloor;
float swSkyAO(vec2 shelter) {
  float cavity = max(1.0 - swSkyVisibility, 0.70 * shelter.x);
  return 1.0 - swSkyVisStrength * cavity;
}
` + shader.fragmentShader
}

const skyGround = new WeakSet<THREE.MeshStandardMaterial>()
const contactGround = new WeakSet<THREE.MeshStandardMaterial>()
export const groundIndirect = 'reflectedLight.indirectDiffuse *= max(swSkyVisFloor,swGroundAO*swSkyAO(swGroundShelter));'

export function setSkyAttributeDefaults(material: THREE.MeshStandardMaterial) {
  const data = material as THREE.MeshStandardMaterial & { defaultAttributeValues?: Record<string, number[]> }
  data.defaultAttributeValues = { ...data.defaultAttributeValues, [A4_SKY_VIS_ATTR]: [1], [A4_INSTANCE_SKY_VIS_ATTR]: [1] }
}

export function attachGroundSky(material: THREE.MeshStandardMaterial, tracker: ResourceTracker) {
  if (tracker.staticScene || skyGround.has(material)) return
  skyGround.add(material)
  setSkyAttributeDefaults(material)
  const old = material.onBeforeCompile, key = material.customProgramCacheKey
  const base = key === THREE.Material.prototype.customProgramCacheKey ? old.toString() : undefined
  material.customProgramCacheKey = () => (base ?? key.call(material)) + '/ground-sky'
  material.onBeforeCompile = (shader, renderer) => {
    old.call(material, shader, renderer)
    bindSkyVisibility(shader, tracker)
    const hook = '#include <clearcoat_normal_fragment_begin>'
    shader.fragmentShader = shader.fragmentShader
      .replace(hook, 'float swGroundAO = 1.;\nvec2 swGroundShelter = vec2(0.);\n' + hook)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n' + groundIndirect)
  }
  installIndirectCapture(material, tracker)
}

/** Apply after the ground PBR layers. Roads and authored paving never get
 * this hook. Natural ground reuses the existing rock slopes in array layer 4. */
export function attachGroundContact(material: THREE.MeshStandardMaterial, view: WorldViewV2,
  tracker: ResourceTracker, natural = false, dynamic = false) {
  const contactForDraw = () => {
    const contact = rockContactAtlas(view, tracker)
    // A suspended shell can have rain shelter but no toe pigment.
    return contact && (contact.swRockContactFlags.value.y || contact.swRockContactFlags.value.w) ? contact : undefined
  }
  if ((!dynamic && !contactForDraw()) || tracker.staticScene || contactGround.has(material)) return
  contactGround.add(material)
  attachGroundSky(material, tracker)
  const old = material.onBeforeCompile, key = material.customProgramCacheKey
  const base = key === THREE.Material.prototype.customProgramCacheKey ? old.toString() : undefined
  material.customProgramCacheKey = () => (base ?? key.call(material)) + (contactForDraw() ? '/rock-ground' : '')
  material.onBeforeCompile = (shader, renderer) => {
    old.call(material, shader, renderer)
    const contact = contactForDraw()
    if (!contact) return
    Object.assign(shader.uniforms, contact, { swRockFrame: rockFrameUniform(tracker) })
    shader.vertexShader = 'varying vec3 swGroundWorld;\n' + shader.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\nswGroundWorld = (modelMatrix * vec4(transformed,1.)).xyz;')
    const hook = '#include <clearcoat_normal_fragment_begin>'
    shader.fragmentShader = 'varying vec3 swGroundWorld;\nuniform vec4 swRockFrame;\n' + contactGLSL +
      shader.fragmentShader.replace(hook, /* glsl */ `
vec2 swGroundUV = swContactUV(swGroundWorld);
vec3 swGroundToe = vec3(0.);
if (swRockFrame.x > .0) {
  swGroundToe = swToe(swGroundUV,swGroundWorld.y);
  swGroundShelter = swShelter(swGroundUV,swGroundWorld.y);
}
vec4 swGroundPigment = vec4(0.);
if (swRockContactFlags.y > .5 && swGroundToe.y > 0.) swGroundPigment = swPigment(swGroundUV);
if (swRockContactFlags.y > .5 && swGroundToe.y > 0. && abs(swGroundToe.x) < .34) {
  vec4 pigment = swGroundPigment;
  float reach = mix(.5,2.,pigment.a);
  float distanceM = (1.-swGroundToe.y)*reach;
  vec2 sediment = swSediment(swGroundWorld.xz);
  vec2 tilt = swSedimentSlope(swGroundWorld.xz,sediment.y);
  ${natural ? `vec4 scree = groundDetail(p,dx,dy,.33,4.);
  tilt += mat2(.92,-.39,.39,.92) * (scree.gb*2.-1.) * .58;
  float mask = (1.-smoothstep(.18,.72,response.r))*(1.-.65*response.g);
  float substrate = details.r;` : `vec4 scree = vec4(sediment.x,.5,.5,.89);
  float mask = 1.;
  float substrate = .5;`}
  mask *= (1.-smoothstep(.11,.34,abs(swGroundToe.x))) * smoothstep(.5,.84,(vNormal * mat3(viewMatrix)).y);
  float tg = clamp(distanceM / reach,0.,1.);
  float amount = mask * swHeightBlend(tg,substrate,sediment);
  float grain = mix(sediment.x,scree.r,.65*tg);
  diffuseColor.rgb = mix(diffuseColor.rgb,pigment.rgb * (.78 + .44*grain),.74*amount);
  roughnessFactor = mix(roughnessFactor,clamp(.87 + .16*(scree.a-.5),.84,.97),.66*amount);
  normal = normalize(normal - mat3(viewMatrix)*vec3(tilt.x,0.,tilt.y)*amount*swRockFrame.y);
  swGroundAO -= .22*mask*swTightShadow(distanceM,pigment.a);
}
` + hook)
  }
}
