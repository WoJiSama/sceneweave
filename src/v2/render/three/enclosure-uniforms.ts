import * as THREE from 'three'
import { MAX_SEALED_ENCLOSURES, type EnclosureV2 } from '@sceneweave/core'

const count = MAX_SEALED_ENCLOSURES
const vecs = () => Array.from({ length: count }, () => new THREE.Vector4())

/** One representation for the optical kernel and all environmental shaders.
 * World y is absolute altitude. No floor datum or camera offset enters here. */
export function enclosureUniforms() {
  return {
    swCount: { value: 0 },
    swCenter: { value: vecs() }, // centre.xyz, 0=box / 1=vault / 2=dome
    swScale: { value: vecs() }, // reciprocal half-width, height and half-depth, bounding radius
    swBasis: { value: vecs() }, // xz world to local rotation
    swTint: { value: vecs() }, // linear tint and normal-incidence opacity
    swOcean: { value: new THREE.Vector2() }, // enabled, altitude
  }
}
export type EnclosureUniforms = ReturnType<typeof enclosureUniforms>
const color = new THREE.Color()

export function setEnclosureUniforms(u: EnclosureUniforms, items?: readonly EnclosureV2[], levelMm?: number) {
  let n = 0
  for (const item of items ?? []) {
    if (!item.sealMedium) continue
    if (n === count) throw new RangeError('密封围护体超出渲染上限。')
    const { shape } = item
    const a = THREE.MathUtils.degToRad(item.rotationDeg), c = Math.cos(a), s = Math.sin(a)
    const x = (shape.kind === 'dome' ? shape.radiusMm : shape.widthMm / 2) / 1000
    const y = shape.heightMm / 1000
    const z = (shape.kind === 'dome' ? shape.radiusMm : (shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) / 2) / 1000
    u.swCenter.value[n].set(item.centerMm.x / 1000, item.baseElevationMm / 1000, item.centerMm.y / 1000,
      shape.kind === 'glass-pavilion' ? 0 : shape.kind === 'vault' ? 1 : 2)
    u.swScale.value[n].set(1 / x, 1 / y, 1 / z, Math.hypot(x, y, z))
    u.swBasis.value[n].set(c, s, -s, c)
    color.set(item.glassColor ?? '#c7edf4')
    u.swTint.value[n].set(color.r, color.g, color.b, item.glassOpacity ?? .12)
    n++
  }
  // Three uploads the entire fixed-size array. A renderer can be reused
  // across projections, so a shorter player list must erase old GM slots.
  for (let i = n; i < u.swCount.value; i++) {
    u.swCenter.value[i].setScalar(0)
    u.swScale.value[i].setScalar(0)
    u.swBasis.value[i].setScalar(0)
    u.swTint.value[i].setScalar(0)
  }
  u.swOcean.value.set(levelMm === undefined ? 0 : 1, (levelMm ?? 0) / 1000)
  u.swCount.value = n
  return u
}

export const enclosureShader = /* glsl */`
  #ifndef SW_ENCLOSURE_FIELD
  #define SW_ENCLOSURE_FIELD
  #define SW_SEALS ${count}
  uniform int swCount;
  uniform vec4 swCenter[SW_SEALS];
  uniform vec4 swScale[SW_SEALS];
  uniform vec4 swBasis[SW_SEALS];
  uniform vec2 swOcean;

  vec3 swLocal(vec3 p, int i) {
    vec4 basis = swBasis[i];
    return vec3(dot(basis.xy, p.xz), p.y, dot(basis.zw, p.xz)) * swScale[i].xyz;
  }
  bool swInShell(vec3 p, float padding) {
    #ifndef SW_NO_SEALS
    // swCount is capped before upload. A runtime bound keeps ANGLE from
    // expanding this test at every sample of every cloud and fog loop.
    for (int i = 0; i < swCount; ++i) {
      vec3 v = swLocal(p - swCenter[i].xyz, i);
      vec3 tolerance = vec3(0.00001) + padding * swScale[i].xyz;
      if (v.y < -tolerance.y || any(greaterThan(abs(v), vec3(1.0) + tolerance))) continue;
      if (swCenter[i].w < 0.5) return true;
      if (swCenter[i].w < 1.5) v.z = 0.0;
      if (dot(v,v) <= 1.00001 + 2.0 * padding * length(v * swScale[i].xyz)) return true;
    }
    #endif
    return false;
  }
  bool swSheltered(vec3 p) { return swInShell(p, 0.0); }
  bool swUnderwater(vec3 p) {
    return swOcean.x > 0.5 && p.y < swOcean.y && !swSheltered(p);
  }
  bool swExteriorAir(vec3 p) {
    return (swOcean.x < 0.5 || p.y >= swOcean.y) && !swSheltered(p);
  }
  #endif
`
