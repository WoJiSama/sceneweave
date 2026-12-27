import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { MAX_SEALED_ENCLOSURES, type EnclosureV2, type EnvironmentV2 } from '@sceneweave/core'
import { enclosureShader, enclosureUniforms, setEnclosureUniforms } from './enclosure-uniforms.js'

export function opticalUniforms() {
  return {
    ...enclosureUniforms(),
    swEye: { value: new THREE.Vector3() },
    swOrtho: { value: false },
    swOrthoDirection: { value: new THREE.Vector3() },
    swSun: { value: new THREE.Vector3() },
    swBeam: { value: new THREE.Vector4() }, // refracted slope.xz, projected eye.xz
    swLight: { value: new THREE.Color() },
    swHorizon: { value: new THREE.Vector3() },
    swAerial: { value: new THREE.Vector4(0, 6, .18, .15) }, // absolute base, height, middle weight, vertical variation
    swSkyFill: { value: new THREE.Color() },
    swForward: { value: new THREE.Vector3(0, 1, 0) },
    swBeamColor: { value: new THREE.Color() },
    swAir: { value: new THREE.Color() },
    swShallow: { value: new THREE.Color() },
    swDeep: { value: new THREE.Color() },
    swSea: { value: new THREE.Vector4() }, // extinction, depth falloff, caustics, shafts
    swWaves: { value: new THREE.Vector2() }, // seconds, strength
    swNight: { value: 0 },
    swQuality: { value: 1 },
    swDepthUnit: { value: 0 },
    swPixelAngle: { value: 0 },
    swViewport: { value: new THREE.Vector2() },
    swReconstruct: { value: new THREE.Matrix4() },
    swProject: { value: false },
    swWaterlineVisible: { value: true },
  }
}
export type OpticalUniforms = ReturnType<typeof opticalUniforms>

export function configureOptics(u: OpticalUniforms, env: EnvironmentV2, items: readonly EnclosureV2[],
  camera: RenderCamera, width: number, height: number, sun: THREE.DirectionalLight,
  elapsed: number, color: THREE.Color, fog: THREE.Scene['fog'], showWaterline = true) {
  const sea = env.underwater, horizon = env.sky?.horizonMist
  setEnclosureUniforms(u, items, env.globalWaterLevelMm)
  u.swWaterlineVisible.value = showWaterline
  u.swEye.value.setFromMatrixPosition(camera.matrixWorld)
  u.swReconstruct.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse)
  u.swViewport.value.set(2 / width, 2 / height)
  u.swOrtho.value = camera instanceof THREE.OrthographicCamera
  camera.getWorldDirection(u.swOrthoDirection.value)
  u.swDepthUnit.value = 2 ** -22 * (u.swOrtho.value ? camera.far - camera.near : 1 / camera.near)
  u.swPixelAngle.value = 2 / (height * camera.projectionMatrix.elements[5])
  u.swSun.value.subVectors(sun.position, sun.target.position)
  if (u.swSun.value.lengthSq() < 1e-12) u.swSun.value.set(0, 1, 0)
  u.swSun.value.normalize()
  // Snell's law at the water plane. Project points along this direction
  // onto the sunlit surface. All points on one shaft share an anchor.
  const { x, z } = u.swSun.value
  const inv = 1 / Math.sqrt(1.333 ** 2 - x * x - z * z)
  const depth = u.swOcean.value.y - u.swEye.value.y
  u.swBeam.value.set(x * inv, z * inv, u.swEye.value.x + depth * x * inv, u.swEye.value.z + depth * z * inv)
  u.swLight.value.copy(sun.color).multiplyScalar(Math.min(2, sun.intensity * .72))
  u.swAir.value.set(horizon?.color ?? color)
  if (horizon) u.swHorizon.value.set(horizon.nearMm / 1000, horizon.farMm / 1000, horizon.opacity ?? .9)
  else if (env.landscape || env.sky || env.globalWaterLevelMm !== undefined) {
    // Preserve the middle distance under a cloudy preset. An authored range
    // takes priority over both the legacy linear fog and this broad default.
    const gain = fog instanceof THREE.Fog ? Math.max(1, fog.far / 120) : 1
    u.swHorizon.value.set(32 * gain, 210 * gain, .90)
  } else if (fog instanceof THREE.Fog) u.swHorizon.value.set(fog.near, fog.far, 1)
  else u.swHorizon.value.set(0, 1, 0)
  // Keep nearby fields of mist and water transport, while suppressing the
  // long horizontal aerial perspective authored for eye-level framing.
  if (u.swOrtho.value) u.swHorizon.value.z *= .16
  u.swShallow.value.set(sea?.shallowColor ?? '#63c6cf')
  u.swDeep.value.set(sea?.deepColor ?? '#12477b')
  u.swSea.value.set(1000 / (sea?.visibilityMm ?? 52000), 1000 / (sea?.depthFadeMm ?? 50000),
    sea?.caustics ?? .72, sea?.sunShafts ?? .58)
  u.swWaves.value.set(elapsed, sea?.waveStrength ?? .6)
  u.swNight.value = env.timeOfDay === 'night' || env.mood === 'night' ? 1 : env.mood === 'grim' ? .8 : 0
}

// One optical path for solid pixels, transparent fragments and bubbles.
// The transport pair (light, through) is accumulated front to back. It is
// independent of the target colour, so no material ever samples its own FBO.
export const mediumOptics = /* glsl */ `
  ${enclosureShader}
  uniform vec4 swTint[SW_SEALS];
  uniform vec3 swEye, swOrthoDirection, swSun, swLight, swAir, swShallow, swDeep, swHorizon;
  uniform vec4 swSea, swBeam, swAerial;
  uniform bool swOrtho;
  uniform bool swWaterlineVisible;
  vec3 swRayOffset = vec3(0.0);
  #define swRayEye (swEye + swRayOffset)
  void swSetRayOrigin(vec3 offset) { swRayOffset = offset; }
  void swSetSurfaceOrigin(vec3 surface) {
    vec3 relative = surface - swEye;
    swSetRayOrigin(swOrtho ? relative - swOrthoDirection * dot(relative, swOrthoDirection) : vec3(0.0));
  }
  uniform vec3 swSkyFill, swForward, swBeamColor;
  uniform vec2 swWaves;
  uniform float swQuality, swDepthUnit, swPixelAngle, swNight;
  #ifdef SW_SPATIAL
    vec4 swPortals(vec3 eyeM, vec3 ray, float start, float stop, bool surface);
    float swOpaqueStop;
  #endif
  #if defined(SW_SPATIAL) && !defined(SW_NO_OCEAN)
  vec3 swOceanReflection(vec3 p, vec3 reflected, vec3 fallback);
  #endif

  // A perspective depth buffer's distance error grows quadratically.
  // Only pad the endpoint reconstructed from depth. Interior crossings,
  // including close but disjoint glass walls, keep their exact distances.
  float swDepthPadding(float distanceSq) {
    return clamp(swDepthUnit * (swOrtho ? 1.0 : distanceSq), .0005, .02);
  }

  struct SwPath {
    vec3 light;
    vec3 through;
    float air;
    float coverage;
  };

  #ifndef SW_NO_SEALS
  // Parametric distance is measured in world metres along a unit ray.
  vec2 swCrossing(int i, vec3 ray) {
    vec3 q = swRayEye - swCenter[i].xyz;
    vec3 nearPoint = q + ray * max(0.0, -dot(q, ray));
    float radius = swScale[i].w;
    if (dot(nearPoint, nearPoint) > radius * radius) return vec2(1.0, -1.0);
    vec3 o = swLocal(q, i), d = swLocal(ray, i);
    vec3 inv = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), d)) / max(abs(d), vec3(1e-9));
    vec3 a = (vec3(-1.0, 0.0, -1.0) - o) * inv, b = (vec3(1.0) - o) * inv;
    vec3 lo = min(a, b), hi = max(a, b);
    vec2 span = vec2(max(lo.y, max(lo.x, lo.z)), min(hi.y, min(hi.x, hi.z)));
    float kind = swCenter[i].w;
    if (kind < 0.5 || span.y <= span.x) return span;
    if (kind < 1.5) { o.z = 0.0; d.z = 0.0; }
    float aa = dot(d,d);
    if (aa < 1e-18) return dot(o, o) <= 1.0 ? span : vec2(1.0, -1.0);
    // Project to the closest point first. The usual b*b-a*c discriminant
    // loses small domes hundreds of metres from the camera in float32.
    float center = -dot(o, d) / aa;
    vec3 nearest = o + d * center;
    float r = sqrt(max(0.0, (1.0 - dot(nearest,nearest)) / aa));
    return vec2(max(span.x, center - r), min(span.y, center + r));
  }

  vec3 swNormal(int i, vec3 p) {
    vec3 v = swLocal(p - swCenter[i].xyz, i);
    float kind = swCenter[i].w;
    if (v.y < 0.0002) return vec3(0.0, -1.0, 0.0);
    if (kind < 1.5 && abs(v.z) > 0.9997) v = vec3(0.0, 0.0, sign(v.z));
    else if (kind < 0.5) v = abs(v.x) > v.y ? vec3(sign(v.x), 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    else if (kind < 1.5) v.z = 0.0;
    v *= swScale[i].xyz;
    vec4 basis = swBasis[i];
    vec3 n = vec3(dot(basis.xz,v.xz), v.y, dot(basis.yw,v.xz));
    return n * inversesqrt(max(1e-18, dot(n,n)));
  }

  void swGlass(inout SwPath path, vec3 ray, float t, int i) {
    vec3 n = swNormal(i, swRayEye + t * ray);
    vec3 mirrored = reflect(ray, n);
    vec4 tint = swTint[i];
    float edge = pow(clamp(1.0 - abs(dot(n, ray)), 0.0, 1.0), 4.0);
    float shine = pow(clamp(dot(mirrored, swSun), 0.0, 1.0), 116.0);
    vec3 glint = tint.rgb * (.23 + .54 * max(0.0, mirrored.y)) + swLight * shine * 3.5;
    float opacity = tint.a + (1.0 - tint.a) * edge * .62;
    path.light += path.through * glint * opacity;
    path.through *= (1.0 - opacity) * mix(vec3(1.0), tint.rgb, tint.a * .62);
  }
  #endif

  #ifndef SW_NO_OCEAN
  // A continuous periodic wave field modulates normals only. Optical lengths,
  // the waterline, and the CPU/GLB intersections use the exact authored plane.
  vec2 swRipple(vec2 p) {
    float t = swWaves.x;
    vec3 s = vec3(dot(p,vec2(1.81,.92)), dot(p,vec2(.57,-2.43)), dot(p,vec2(3.1,1.2)));
    s = sin(s + vec3(.86,-.73,1.18) * t + .87 * sin(s.yzx * .72 + t * .69));
    return vec2(s.x + s.z * .45, s.y + s.z * .36) * swWaves.y;
  }
  vec2 swCellHash(vec2 cell) {
    vec3 h = fract(cell.xyx * vec3(.1031,.1030,.0973));
    h += dot(h,h.yzx + 33.33);
    return fract((h.xx + h.yz) * h.zy);
  }
  float swCaustic(vec3 p) {
    float depth = max(0.0, swOcean.y - p.y);
    vec2 q = p.xz + swBeam.xy * depth;
    float range = length(p - swRayEye);
    if (range > 49.0) return 0.0;
    vec2 wave = swRipple(q * .91);
    float t = swWaves.x * .38;
    vec2 uv = q * .87 + vec2(.13,-.08) * t + wave * .17;
    vec3 pattern = vec3(uv, uv.x + uv.y);
    pattern = sin(pattern * vec3(5.9, 6.51, 4.36) + wave.xyx * .47 + t * vec3(.36,-.51,-.28));
    float lines = abs(pattern.x + pattern.y * .67 + pattern.z * .63);
    if (swQuality > .64) {
      // Two nearest wave foci define a moving cellular ridge. Distort both
      // coordinates before evaluating the ridge to avoid a regular plaid.
      vec2 cell = floor(uv);
      vec2 local = fract(uv);
      float first = 5.0, second = 5.0;
      for (int x = -1; x <= 1; x++) {
        for (int z = -1; z <= 1; z++) {
          vec2 offset = vec2(float(x),float(z));
          vec2 delta = offset - local + .18 + .64 * swCellHash(cell + offset);
          float d = dot(delta,delta);
          second = min(second, max(first,d));
          first = min(first,d);
        }
      }
      lines = min(lines * 1.7, (second - first) * 2.55);
    }
    float ridge = 1.0 - smoothstep(.0,.15,lines);
    float haze = 1.0 - smoothstep(.0,.48,lines);
    return (.46 * ridge + .14 * haze) * (.74 + .26 * pattern.z) * swSea.z
      * exp(-.74 * depth * swSea.y) * (1.0 - smoothstep(10.0, 49.0, range));
  }
  // Project only this open water segment. Walk the crossed surface cells
  // and integrate a soft chord through each pencil of light analytically.
  // The work is bounded by projected range, independent of water depth.
  float swShafts(vec3 ray, float a, float b) {
    vec2 slope = ray.xz - ray.y * swBeam.xy;
    float speed = max(.0001, length(slope));
    vec2 dir = slope / speed;
    float range = min(54.0, speed * (min(b, 72.0) - a));
    vec2 origin = swBeam.zw + swRayOffset.xz + a * slope;
    vec2 cell = floor(origin / 20.0);
    vec2 stepDir = mix(vec2(-1.0), vec2(1.0), step(vec2(0.0), dir));
    vec2 increment = 20.0 / max(abs(dir), vec2(.00001));
    vec2 next = abs(cell + max(stepDir, vec2(0.0)) - origin / 20.0) * increment;
    // The projected 54 m segment crosses at most five grid lines of a
    // 20 m square lattice. A 5 m margin keeps every chord in its own cell.
    float energy = 0.0;
    // At most ceil(|dx|/20) + ceil(|dz|/20) grid crossings. The
    // Manhattan length is <= sqrt(2) * range, including diagonal rays.
    // Keep a dynamic bound to avoid unrolling the shaft integrator.
    int cells = min(6, 3 + int(.071 * range));
    for (int i = 0; i < cells; ++i) {
      vec2 seed = swCellHash(cell);
      vec2 delta = cell * 20.0 + 5.0 + seed * 10.0 - origin;
      float along = dot(delta, dir);
      float side = dot(delta, vec2(-dir.y, dir.x));
      float radius = 1.5 + seed.x * 1.65;
      if (abs(side) < radius && along > -radius && along < range + radius) {
        float t = clamp(along, 0.0, range) / speed;
        float depth = max(0.0, swOcean.y - swRayEye.y - (a + t) * ray.y);
        float fade = exp(-1.67 * depth * swSea.y - 1.38 * t * swSea.x)
          * (1.0 - smoothstep(32.0, 54.0, along)) * (1.0 - smoothstep(43.0, 72.0, a + t));
        float phase = seed.y * 23.0 + swWaves.x * .24 * swWaves.y;
        float line = side / radius;
        float soft = 1.0 - smoothstep(.0, 1.0, abs(line));
        float core = 1.0 - smoothstep(.0, .09 + .15 * seed.y, abs(line + .32 * sin(phase)));
        float threads = 1.0 + .21 * sin(line * (16.0 + seed.x * 12.0 + 6.0 * line) + phase);
        if (swQuality > .64) threads += .11 * sin(line * (49.0 - 15.0 * line) - 1.37 * phase);
        float chord = smoothstep(-radius, radius, along) - smoothstep(-radius, radius, along - range);
        energy += fade * chord * radius * soft * (.42 + .24 * seed.y + .46 * core) * threads;
      }
      if (min(next.x, next.y) >= range) break;
      vec2 axis = next.x < next.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
      next += axis * increment;
      cell += axis * stepDir;
    }
    float toward = max(0.0, dot(ray, swSun));
    return energy / max(.48, speed) * smoothstep(-.27, .41, ray.y) * (.54 + .76 * toward);
  }

  void swWater(inout SwPath path, vec3 ray, float a, float b) {
    if (b <= a) return;
    float span = b - a;
    vec3 mid = swRayEye + ray * (a + min(span, 1.4 / swSea.x) * .5);
    float depth = max(0.0, swOcean.y - mid.y);
    float deep = 1.0 - exp(-depth * swSea.y);
    vec3 h = mix(swShallow, swDeep, deep) * .74 * mix(vec3(1.0), vec3(.155,.13,.215), swNight);
    vec3 trans = exp(-vec3(2.65, 1.26, .98) * span * swSea.x);
    if (swSea.w > 0.0 && a < 72.0 && ray.y > -.27 && swSun.y > 0.0) {
      float shafts = swShafts(ray, a, b) * smoothstep(.0, .15, swSun.y);
      path.light += path.through * swLight * vec3(1.0, 1.07, .72) * swSea.w * shafts * min(.18, 11.0 * swSea.x)
        * (1.0 - .85 * swNight);
    }
    path.light += path.through * (1.0 - trans) * h;
    path.through *= trans;
    path.coverage = 1.0 - dot(trans, vec3(.2126, .7152, .0722));
  }
  #endif
  // Primitive of clamp(h, 0, 1). Use a trapezoid for spans within one
  // linear region to avoid subtracting two large, nearly equal heights.
  float swRampIntegral(float h) {
    float c = clamp(h, 0.0, 1.0);
    return .5 * c * c + max(0.0, h - 1.0);
  }
  float swAirDistance(float a, float b, vec3 ray) {
    vec2 h = (swRayEye.y + ray.y * vec2(a, b) - swAerial.x) / swAerial.y;
    float low = min(h.x, h.y), high = max(h.x, h.y);
    float mean = .5 * (clamp(low, 0.0, 1.0) + clamp(high, 0.0, 1.0));
    if (high - low > .0001 && ((low < 0.0 && high > 0.0) || (low < 1.0 && high > 1.0)))
      mean = (swRampIntegral(high) - swRampIntegral(low)) / (high - low);
    return (b - a) * (1.0 + swAerial.w * (.5 - mean));
  }
  vec2 swTiers(float distanceM) {
    float m = mix(swHorizon.x, swHorizon.y, .42);
    return vec2(swAerial.z * smoothstep(swHorizon.x, m, distanceM),
      (1.0 - swAerial.z) * smoothstep(m, swHorizon.y, distanceM));
  }
  void swAirSpan(inout SwPath path, float a, float b, vec3 ray, bool sky) {
    if (b <= a) return;
    float amount = swHorizon.z * (sky ? 1.0 - smoothstep(.012, .21, max(0.0, ray.y)) : 1.0);
    vec2 from = swTiers(path.air) * amount;
    path.air += swAirDistance(a, b, ray);
    vec2 to = swTiers(path.air) * amount;
    vec2 alpha = (to - from) / max(1.0 - from.x - from.y, .00001);
    #ifdef SW_SPATIAL
      bool surface = !sky && b == swOpaqueStop;
      #ifndef SW_NO_OCEAN
        surface = surface || (swOcean.x > .5 && abs(swRayEye.y + ray.y * b - swOcean.y) < .001);
      #endif
      vec4 portal = swPortals(swRayEye, ray, a, b, surface);
      path.light += path.through * portal.rgb * (1.0 - .5 * (alpha.x + alpha.y));
      path.coverage = max(path.coverage, portal.a);
    #endif
    float forward = pow(max(dot(ray, swForward), 0.0), 8.0);
    vec3 middle = mix(swAir, swSkyFill, .32) + swBeamColor * (.045 * forward);
    vec3 farTint = swAir + swBeamColor * (.085 * forward);
    path.light += path.through * (middle * alpha.x + farTint * alpha.y);
    path.through *= 1.0 - clamp(alpha.x + alpha.y, 0.0, 1.0);
  }
  #ifndef SW_NO_OCEAN
  void swWaterline(inout SwPath path, vec3 ray, float t) {
    path.coverage = 1.0;
    vec3 p = swRayEye + t * ray;
    // A single grazing pixel may cover metres of ocean. Filter each wave
    // band by that footprint before applying the nonlinear specular term.
    float span = (swOrtho ? 1.0 : t) * swPixelAngle / max(.015, abs(ray.y));
    float detail = 1.0 - smoothstep(.035, .21, span);
    float fade = (1.0 - smoothstep(.10, .78, span)) * (1.0 - smoothstep(28.0, 146.0, t));
    vec2 drift = swRipple(p.xz * .11) * (1.0 - smoothstep(.62, 4.6, span));
    vec2 broad = swRipple(p.xz * .34 + drift * .62) * (1.0 - smoothstep(.38, 3.25, span));
    vec2 ripple = broad * .42 + drift * .32;
    if (fade > .0) ripple += swRipple(p.xz + broad * .57 + drift * .34) * fade;
    if (swQuality > .6 && detail > .0) ripple += swRipple(p.xz * 3.2 + ripple) * (.39 * detail);
    float slope = mix(.074, .040, swNight);
    vec3 n = normalize(vec3(ripple.x * slope, 1.0, ripple.y * slope));
    vec3 r = reflect(ray,n);
    float cosine = clamp(abs(dot(ray,n)),0.0,1.0);
    float fresnel = .02 + .98 * pow(1.0 - cosine,5.0);
    // Water-to-air critical angle asin(1 / 1.333) ~= 48.6 degrees.
    float reflection = ray.y > 0.0 ? max(fresnel, 1.0 - smoothstep(.638, .684, cosine)) : fresnel;
    vec3 tint = ray.y > 0.0 ? mix(swDeep, swShallow, .33) : mix(swAir, vec3(.22,.49,.63), max(0.0,r.y));
    if (ray.y < 0.0) {
      tint = mix(tint, swAir * vec3(.21,.25,.39) + swDeep * .22, swNight);
      #ifdef SW_SPATIAL
      tint = swOceanReflection(p, r, tint);
      #endif
    }
    float specular = pow(clamp(dot(r, swSun),0.0,1.0), mix(76.0, 196.0, detail)) * mix(.32, 1.0, detail);
    float shimmer = abs(ripple.x * ripple.y);
    shimmer = .017 * shimmer + .14 * smoothstep(1.05, 2.35, shimmer) * detail * detail;
    path.light += path.through * (reflection * tint + swLight * (specular * 1.6 + shimmer) * (1.0 - .82 * swNight));
    path.through *= 1.0 - reflection;
  }
  #endif
  void swExterior(inout SwPath path, vec3 ray, float a, float b, bool sky) {
    if (b <= a) return;
    #ifdef SW_NO_OCEAN
    swAirSpan(path, a, b, ray, sky);
    #else
    if (swOcean.x < .5) { swAirSpan(path, a, b, ray, sky); return; }
    // There is at most one crossing of a plane in a disjoint open
    // interval. Compose air, surface and water in ray order, keeping a
    // single instance of each expensive function in the driver IR.
    bool wetA = swRayEye.y + a * ray.y < swOcean.y;
    bool wetB = swRayEye.y + b * ray.y < swOcean.y;
    bool crossing = wetA != wetB;
    float t = b;
    if (crossing) t = clamp((swOcean.y - swRayEye.y) / ray.y, a, b);
    SwPath water = SwPath(vec3(0.0), vec3(1.0), 0.0, 0.0);
    if (wetA || wetB) swWater(water, ray, wetA ? a : t, wetB ? b : t);
    if (wetA) {
      path.light += path.through * water.light;
      path.through *= water.through;
      path.coverage += (1.0 - path.coverage) * water.coverage;
    } else swAirSpan(path, a, t, ray, sky);
    if (crossing) {
      if (swWaterlineVisible) swWaterline(path, ray, t);
      if (wetB) {
        path.light += path.through * water.light;
        path.through *= water.through;
        path.coverage += (1.0 - path.coverage) * water.coverage;
      } else swAirSpan(path, t, b, ray, sky);
    }
    #endif
  }

  SwPath swTransport(vec3 ray, float stop, bool sky) {
    #ifdef SW_SPATIAL
      swOpaqueStop = stop;
    #endif
    SwPath path = SwPath(vec3(0.0), vec3(1.0), 0.0, 0.0);
    #ifdef SW_NO_SEALS
    swExterior(path, ray, 0.0, stop, sky);
    #else
    float beforeSurface = stop - swDepthPadding(stop * stop);
    // Insertion sort bounded to 8 convex intervals. Use a single return and
    // definite slot initialization for ANGLE's D3D11 and Vulkan translations.
    vec4 spans[SW_SEALS];
    ${Array.from({ length: MAX_SEALED_ENCLOSURES }, (_, i) => `spans[${i}] = vec4(1e12, 1e12, 0.0, 0.0);`).join('\n')}
    int count = 0;
    for (int i = 0; i < swCount; ++i) {
      vec2 interval = swCrossing(i, ray);
      if (interval.y <= max(0.0,interval.x) || interval.x >= beforeSurface) continue;
      vec4 span = vec4(interval, float(i), float(i));
      for (int j = 0; j <= count; ++j) {
        vec4 old = spans[j];
        if (span.x < old.x) { spans[j] = span; span = old; }
      }
      count++;
    }
    float distanceM = 0.0;
    vec4 merged = spans[0];
    // Include a final open span after the last glass surface. A runtime
    // bound prevents expanding the complete optical model eight times.
    for (int i = 0; i <= count; ++i) {
      bool tail = i == count;
      vec4 next = spans[min(SW_SEALS - 1, i + 1)];
      if (i + 1 < count && next.x <= merged.y + .0001) {
        if (next.y > merged.y) merged.yw = next.yw;
        continue;
      }
      swExterior(path, ray, distanceM, tail ? stop : merged.x, sky);
      if (!tail) {
        if (merged.x > 0.0) swGlass(path, ray, merged.x, int(merged.z));
        if (merged.y < beforeSurface) swGlass(path, ray, merged.y, int(merged.w));
        distanceM = merged.y < beforeSurface ? merged.y : stop;
        merged = next;
      }
    }
    #endif
    return path;
  }

  vec3 swIlluminated(vec3 base, vec3 p) {
    #ifdef SW_NO_OCEAN
    return base;
    #else
    if (swSea.z <= 0.0 || swOcean.x < .5) return base;
    float padding = swDepthPadding(dot(p - swRayEye, p - swRayEye));
    if (p.y >= swOcean.y - padding || swInShell(p, padding)) return base;
    return base + (base + .16) * swLight * vec3(.88,1.0,.51) * swCaustic(p);
    #endif
  }
`
