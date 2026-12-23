import * as THREE from 'three'
import { isLayerHidden, type AudienceSceneV2, type WorldViewV2 } from '@sceneweave/core'
import { compileRockContacts, hasRockMassHosts, type GeologyV2, type RockContactFieldV3, type RockMassPlanV3 } from '@sceneweave/terrain'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import {
  encodeEcologyContactPixels, getRockEcologyRunoffs, matchesRockProjection, registerRockEcologyRunoffs,
} from './rock-ecology.js'
import { registerRockCustomTexture } from './rock-pbr.js'
import { frameUniform } from './surface-detail.js'

function participates(v: WorldViewV2) {
  if (v.floor.terrainDomain === 'none' || v.audience === 'player' && v.floor.visibility === 'gm') return false
  const visible = (source: { layerId?: string; visibility: string }) =>
    (v.audience === 'gm' || source.visibility === 'public') && !isLayerHidden(v.layers, source.layerId)
  return v.floor.terrainDomain === 'patches' || v.escarpments?.some(visible) ||
    v.excavations?.some(c => c.terrainFloorId === v.floor.id && visible(c)) || hasRockMassHosts(v)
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
type Atlas = Pick<AtlasLayout, 'sourceId' | 'floorId' | 'audience'> & { uniforms: Uniforms }
const atlases = new WeakMap<ResourceTracker, WeakMap<WorldViewV2, Atlas>>()
export function rockContactAtlas(view: WorldViewV2, tracker: ResourceTracker) {
  const atlas = atlases.get(tracker)?.get(view)
  if (atlas && matchesRockProjection(atlas, view)) return atlas.uniforms
}

/** Immutable projection per mounted floor. The sibling trackers collectively
 * share one budget, even when their lifetimes or upload schedules differ.
 * A planner may supply its field (null if it already found no contacts). */
export function bindRockContactAtlas(view: WorldViewV2, tracker: ResourceTracker, quality: ThreeQuality,
  scene?: AudienceSceneV2, geology?: GeologyV2, plan?: RockMassPlanV3, contacts?: RockContactFieldV3 | null) {
  if (tracker.isDisposed() || tracker.staticScene || rockContactAtlas(view, tracker)) return
  const runoffs = getRockEcologyRunoffs(tracker, view)
  if (!participates(view) && !runoffs.length) return
  if (contacts) checkProjection(contacts, view)
  const count = 1 + (scene?.floors.filter(f => f.floor.id !== view.floor.id &&
    (participates(f) || getRockEcologyRunoffs(tracker, f).length)).length ?? 0)
  const maxBytes = Math.floor(4 * 1024 * 1024 / count)
  const compiled = contacts === undefined || (contacts && contacts.byteLength > maxBytes)
    ? compileRockContacts(view, scene, geology, plan, { quality, maxBytes }) : contacts
  if (scene && runoffs.length && view.audience === 'player') registerRockEcologyRunoffs(tracker, view, runoffs, scene)
  const field = compiled ?? (getRockEcologyRunoffs(tracker, view).length ? runoffLayout(view, quality, maxBytes) : undefined)
  if (!field) return
  let floors = atlases.get(tracker)
  if (!floors) {
    atlases.set(tracker, floors = new WeakMap())
    tracker.onDispose(() => atlases.delete(tracker))
  }
  floors.set(view, { sourceId: field.sourceId, floorId: field.floorId, audience: field.audience,
    uniforms: realizeRockContactAtlas(field, tracker, view) })
}

// A single nearest sample per active layer. Interpolating byte pairs or
// unrelated elevations would create a fictitious ledge between floors.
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

/** Apply after the ground PBR layers. Roads and authored paving never get
 * this hook. Natural ground reuses the existing rock slopes in array layer 4. */
export function attachGroundContact(material: THREE.MeshStandardMaterial, view: WorldViewV2,
  tracker: ResourceTracker, natural = false) {
  const contact = rockContactAtlas(view, tracker)
  // An ecology-only toe layer has no ground pigment or valid foot.
  if (!contact?.swRockContactFlags.value.y) return
  const old = material.onBeforeCompile, key = material.customProgramCacheKey
  const base = key === THREE.Material.prototype.customProgramCacheKey ? old.toString() : key.call(material)
  material.customProgramCacheKey = () => base + '/rock-ground'
  material.onBeforeCompile = (shader, renderer) => {
    old.call(material, shader, renderer)
    Object.assign(shader.uniforms, contact, { swRockFrame: frameUniform(tracker) })
    shader.vertexShader = 'varying vec3 swGroundWorld;\n' + shader.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\nswGroundWorld = (modelMatrix * vec4(transformed,1.)).xyz;')
    const hook = '#include <clearcoat_normal_fragment_begin>'
    shader.fragmentShader = 'varying vec3 swGroundWorld;\nuniform vec4 swRockFrame;\n' + contactGLSL +
      shader.fragmentShader.replace(hook, /* glsl */ `
float swGroundAO = 1.;
vec2 swGroundUV = swContactUV(swGroundWorld);
vec3 swGroundToe = vec3(0.);
if (swRockFrame.x > .0) swGroundToe = swToe(swGroundUV,swGroundWorld.y);
vec4 swGroundPigment = vec4(0.);
if (swGroundToe.y > 0.) swGroundPigment = swPigment(swGroundUV);
if (swGroundToe.y > 0. && abs(swGroundToe.x) < .34) {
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
` + hook).replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= swGroundAO;')
  }
}
