import * as THREE from 'three'
import type { EnvironmentV2, LowCloudBandV2 } from '@sceneweave/core'

export function skyUniforms() {
  return {
    swSkyBody: { value: new THREE.Vector4() }, // sun, stars, aurora, upper cloud shape
    swCloudDrift: { value: new THREE.Vector2() },
    swMoon: { value: new THREE.Vector4() }, // unit direction, radius in chord lengths
    swMoonColor: { value: new THREE.Color() },
    swCloudLayers: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    swCloudStrength: { value: new THREE.Vector4() },
  }
}

export function configureSky(u: ReturnType<typeof skyUniforms>, environment: EnvironmentV2, exposure = 1,
  lowClouds: readonly LowCloudBandV2[] | undefined = environment.sky?.lowClouds) {
  const { sky } = environment
  const moon = sky?.moon, night = environment.timeOfDay === 'night'
  u.swSkyBody.value.set((sky?.sunVisible ?? (!!sky && !night)) ? 1 : 0, sky?.stars ?? 0, sky?.aurora ?? 0,
    !sky?.cloudShape ? 0 : sky.cloudShape === 'soft' ? 1 : sky.cloudShape === 'layered' ? 2 : 3)
  const a = THREE.MathUtils.degToRad(moon?.azimuthDeg ?? 135)
  const alt = THREE.MathUtils.degToRad(moon?.elevationDeg ?? 38)
  u.swMoon.value.set(Math.sin(a) * Math.cos(alt), Math.sin(alt), -Math.cos(a) * Math.cos(alt),
    moon?.visible ? 2 * Math.sin(THREE.MathUtils.degToRad(moon.angularDiameterDeg ?? 5) / 4) : 0)
  const silver = u.swMoonColor.value.set(moon?.color ?? '#DDE9FA').lerp(new THREE.Color('#DDE9FA'), .84)
  const luminance = .2126 * silver.r + .7152 * silver.g + .0722 * silver.b
  silver.multiplyScalar(1 / (luminance * Math.max(1, exposure)))
  for (let i = 0; i < 2; i++) {
    const band = lowClouds?.[i]
    const cloud = u.swCloudLayers.value[i]
    if (band) cloud.set(band.baseElevationMm / 1000, band.thicknessMm / 1000,
      1000 / (band.scaleMm ?? 33000), band.coverage ?? .55)
    else cloud.setScalar(0)
    u.swCloudStrength.value.setComponent(i, band ? band.opacity ?? .72 : 0)
    u.swCloudStrength.value.setComponent(i + 2, ((band?.seed ?? i) % 4093) / 4093)
  }
}

export const mediumSky = /* glsl */`
  uniform vec4 swSkyBody;
  uniform vec2 swCloudDrift;
  uniform vec4 swMoon;
  uniform vec3 swMoonColor;
  uniform vec4 swCloudLayers[2];
  uniform vec4 swCloudStrength;

  float swNoise(vec3 p) { return textureLod(densityField, p, 0.0).r; }
  float swStar(vec3 p) {
    vec3 q = fract(floor(p) * vec3(.1031, .117, .0973));
    q += dot(q, q.yxz + 19.19);
    float seed = fract((q.x + q.z) * q.y);
    vec3 r = fract(p) - .5;
    return smoothstep(.975, 1.0, seed) * (1.0 - smoothstep(.035,.24,length(r)));
  }

  vec3 swDome(vec3 base, vec3 ray) {
    if (ray.y < -.02) return base;
    float t = swWaves.x;
    float horizon = smoothstep(-.02, .21, ray.y);
    if (swSkyBody.y > .0) {
      float stars = swStar(ray * 171.0) + .56 * swStar(ray * 254.0);
      base += swSkyBody.y * horizon * stars * vec3(1.68,1.83,2.0);
    }
    if (swSkyBody.z > .0) {
      vec2 q = ray.xz / max(.1, .16 + ray.y);
      float shift = swNoise(vec3(q * .12, t * .002)) * .82;
      float curtain = sin(q.x * 3.1 + sin(q.y * 3.3 + shift) + t * .083 + shift);
      float streaks = swNoise(vec3(q.x * 1.12, q.y * .035 + .21, t * .005));
      float glow = smoothstep(.56,1.0,curtain) * (.32 + streaks);
      base += mix(vec3(.028,.71,.48), vec3(.37,.13,.58), smoothstep(.17,.69,ray.y))
        * swSkyBody.z * horizon * glow;
    }
    if (swMoon.w > .0) {
      float radius = length(ray - swMoon.xyz) / swMoon.w;
      float disc = 1.0 - smoothstep(.968,1.018,radius);
      base += swMoonColor * (.035 * exp(-.63 * radius * radius));
      if (disc > 0.0) {
        vec3 reference = abs(swMoon.y) < .98 ? vec3(0, 1, 0) : vec3(1, 0, 0);
        vec3 right = normalize(cross(reference, swMoon.xyz));
        vec3 up = cross(swMoon.xyz, right);
        float mu = sqrt(max(0.0, 1.0 - radius * radius));
        vec3 local = vec3(dot(ray, right) / swMoon.w, dot(ray, up) / swMoon.w, mu);
        float maria = smoothstep(.32, .69, swNoise(local * .39));
        float detail = swNoise(local * 1.85);
        float silver = clamp(.664 - .109 * maria + .052 * detail + .049 * mu, .55, .72);
        base = mix(base, swMoonColor * silver, disc);
      }
    }
    if (swSkyBody.x > .0) {
      float distanceSun = length(ray - swSun);
      base += swLight * (.43 * exp(-distanceSun * 9.0) + 2.8 * (1.0 - smoothstep(.010,.015,distanceSun)));
    }
    if (swSkyBody.w > .0 && ray.y > .0) {
      vec2 uv = ray.xz / (.09 + ray.y) * .16 - swCloudDrift * .15;
      if (swSkyBody.w > 1.5) uv.x *= swSkyBody.w > 2.5 ? .23 : .61;
      float cell = .7 * swNoise(vec3(uv, .53)) + .3 * swNoise(vec3(uv * 3.3, .36));
      float opacity = smoothstep(.49,.73,cell) * horizon * (swSkyBody.w > 2.5 ? .40 : .78);
      base = mix(base, swAir * .74 + swLight * (.24 + .19 * cell), opacity);
    }
    return base;
  }

  float swLowCloudWeight(float t, float stop, bool sky) {
    if (sky) return smoothstep(.75, 6.0, t);
    return smoothstep(1.25, 7.5, t) * smoothstep(2.0, 8.0, stop - t);
  }

  vec3 swLowClouds(vec3 base, vec3 ray, float stop, inout float alpha) {
    // The opaque capture leaves depth 1 at the sky. Its far-plane range
    // still bounds the march but does not represent a surface.
    bool sky = textureLod(sceneDepth, fogUV, 0.0).r >= 1.0;
    for (int k = 0; k < 2; ++k) {
      vec4 band = swCloudLayers[k];
      // ANGLE emulates dynamic vector indexing. Both layers use the
      // same (opacity, noise offset) layout, so select a fixed swizzle.
      vec2 cloudParams = k == 0 ? swCloudStrength.xz : swCloudStrength.yw;
      if (band.y <= 0.0 || band.w <= 0.0 || cloudParams.x <= 0.0) continue;
      float slope = abs(ray.y) < .00001 ? .00001 : ray.y;
      vec2 heights = (vec2(band.x, band.x + band.y) - swRayEye.y) / slope;
      float entry = max(0.0, min(heights.x, heights.y));
      float exitAt = min(stop, max(heights.x, heights.y));
      float travel = min(exitAt - entry, max(125.0, 7.5 / band.z));
      if (travel <= 0.0) continue;
      int count = min(maxSteps, max(3, int(ceil(travel * band.z * 4.0))));
      float stride = travel / float(count);
      float integrated = 0.0;
      for (int i = 0; i < count; i++) {
        float t = entry + (float(i) + .5) * stride;
        float weight = swLowCloudWeight(t, stop, sky);
        if (weight <= 0.0) continue;
        vec3 p = swRayEye + ray * t;
        if (!swExteriorAir(p)) continue;
        float h = clamp((p.y - band.x) / band.y, 0.0, 1.0);
        vec3 uv = vec3(p.xz * band.z * .14 - swCloudDrift * .20, h * .083) + cloudParams.y;
        float bank = swNoise(uv);
        float density = bank;
        if (swQuality > .6) density = mix(bank, swNoise(uv * 2.83 + .38), .24);
        float u = clamp(h + (bank - .5) * .45, .0, 1.0);
        float layer = 4.0 * u * (1.0 - u) * smoothstep(0.0, .16, min(h, 1.0 - h));
        float pocket = smoothstep(.72 - .45 * band.w, .98 - .45 * band.w, density);
        integrated += pocket * layer * weight;
      }
      float coverage = 1.0 - exp(-1.6 * integrated * stride / max(band.y, 2.0));
      float back = max(0.0, dot(ray, swSun));
      float opacity = coverage * cloudParams.x;
      alpha += (1.0 - alpha) * opacity;
      base = mix(base, swAir * .86 + swLight * (.10 + .18 * back), opacity);
    }
    return base;
  }
`
