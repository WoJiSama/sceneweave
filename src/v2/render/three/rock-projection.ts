import * as THREE from 'three'

/** Numerical counterparts of the fragment operations, including the neutral
 * residual at a three-way tie (an unevaluated axis must have zero weight). */
export function projectionFrames(n: THREE.Vector3) {
  const [x, y, z] = n.toArray().map(v => v < 0 ? -1 : 1)
  return [
    new THREE.Matrix3().set(0, 0, x, 0, 1, 0, -x, 0, 0),
    new THREE.Matrix3().set(1, 0, 0, 0, 0, y, 0, -y, 0),
    new THREE.Matrix3().set(z, 0, 0, 0, 1, 0, 0, 0, z),
  ]
}

export function reorientNormal(base: THREE.Vector3, detail: THREE.Vector3) {
  const t = base.clone().add(new THREE.Vector3(0, 0, 1))
  const u = detail.clone().multiply(new THREE.Vector3(-1, -1, 1))
  return t.multiplyScalar(t.dot(u) / Math.max(t.z, 1e-6)).sub(u).normalize()
}

export function projectionWeights(n: THREE.Vector3, quality: number) {
  const q = n.toArray().map(v => v ** 4)
  const sum = q[0] + q[1] + q[2]
  const weights = q.map(v => v / sum)
  if (quality >= .8) return weights
  if (!quality) return [0, 0, 0]
  const reduced = weights.map((v, i) => {
    const threshold = quality >= .5 ? Math.min(...weights) : Math.max(weights[(i + 1) % 3], weights[(i + 2) % 3])
    return v * THREE.MathUtils.smoothstep(v - threshold, 0, .08)
  })
  const divisor = Math.max(.26, reduced[0] + reduced[1] + reduced[2])
  return reduced.map(v => v / divisor)
}

export const projectionGLSL = /* glsl */ `
mat3 swPlaneX(float s) { return mat3(0.,0.,-s, 0.,1.,0., s,0.,0.); }
mat3 swPlaneY(float s) { return mat3(1.,0.,0., 0.,0.,-s, 0.,s,0.); }
mat3 swPlaneZ(float s) { return mat3(s,0.,0., 0.,1.,0., 0.,0.,s); }
vec3 swRNM(vec3 b, vec3 d) {
  vec3 t = b + vec3(0.,0.,1.);
  vec3 u = d * vec3(-1.,-1.,1.);
  return normalize(t * dot(t,u) / max(t.z,1.e-6) - u);
}
vec3 swRockWeights(vec3 n) {
  vec3 q = n*n;
  q *= q;
  return q / max(1.e-6,q.x+q.y+q.z);
}
vec3 swReducedAxes(vec3 w) {
  if (swRockFrame.x >= .8) return w;
  if (swRockFrame.x <= 0.) return vec3(0.);
  // Both candidates for the discarded axis go smoothly to zero as they
  // exchange places. At a triple tie fade to the common world field.
  vec3 limit = swRockFrame.x >= .5 ? vec3(min(w.x,min(w.y,w.z))) : max(w.yzx,w.zxy);
  w *= smoothstep(vec3(0.),vec3(.08),w-limit);
  return w / max(.26,w.x+w.y+w.z);
}
vec3 swTangentNormal(vec2 encoded, float strength) {
  vec2 xy = encoded * 2. - 1.;
  return normalize(vec3(xy * strength,sqrt(max(.0001,1.-dot(xy,xy)))));
}
`

export const mineralGLSL = /* glsl */ `
uniform sampler2D swRockAlbedo;
uniform sampler2D swRockNormalXY;
uniform sampler2D swRockControls;
uniform vec3 swRockMean;
uniform vec4 swRockScale;
uniform float swRockReady;
const vec4 swOpenRock = vec4(1.,.84,.5,0.);
void swRockAxis(mat3 frame, float w, vec3 n, vec3 p, vec3 dx, vec3 dy, float fine,
    inout vec3 modulation, inout vec4 controls, inout vec3 detail) {
  if (w <= 0.) return;
  vec2 plane = (p * frame).xy;
  vec2 du = (dx * frame).xy, dv = (dy * frame).xy;
  vec2 uv = plane / swRockScale.xy;
  vec2 u = du / swRockScale.xy, v = dv / swRockScale.xy;
  vec3 albedo = textureGrad(swRockAlbedo,uv,u,v).rgb;
  modulation += w * (albedo / max(swRockMean,vec3(.001)) - 1.);
  if (swRockFrame.x < .5) return;
  controls += w * (textureGrad(swRockControls,uv,u,v) - swOpenRock);
  vec2 encoded = textureGrad(swRockNormalXY,uv,u,v).rg;
  vec3 d = swTangentNormal(encoded,swRockProfile.y);
  if (fine > 0.) {
    mat2 turn = mat2(.8,.6,-.6,.8);
    vec2 st = (turn * plane) / swRockScale.zw + vec2(.313,.717);
    vec2 micro = textureGrad(swRockNormalXY,st,(turn*du)/swRockScale.zw,(turn*dv)/swRockScale.zw).rg;
    vec3 m = swTangentNormal(micro,.54 * fine * swRockProfile.y);
    m.xy = transpose(turn) * m.xy;
    d = swRNM(d,m);
  }
  detail += w * (frame * swRNM(n * frame,d) - n);
}
`

export const sampleMineralGLSL = /* glsl */ `
vec3 swWarp = vec3(.29*sin(dot(p.yz,vec2(.122,.178))),fold,.23*sin(dot(p.xy,vec2(-.193,.224))));
vec3 swField = p + swWarp;
swField.y += dot(p.xz,vec2(.073,.041)) * mix(.27,1.,sedimentary);
// Explicit gradients of the shared deformed field, before any axis or footprint branch.
vec3 swDx = dFdx(swField), swDy = dFdy(swField);
vec3 swAxes = swReducedAxes(swRockWeights(swN));
float micro = swRockFrame.x >= .8 ? 1.-smoothstep(.008,.045,pixel) : 0.;
if (swRockReady > .5) {
  swRockAxis(swPlaneX(swSign.x),swAxes.x,swN,swField,swDx,swDy,micro,modulation,controls,detailN);
  swRockAxis(swPlaneY(swSign.y),swAxes.y,swN,swField,swDx,swDy,micro,modulation,controls,detailN);
  swRockAxis(swPlaneZ(swSign.z),swAxes.z,swN,swField,swDx,swDy,micro,modulation,controls,detailN);
}
`
