import { portalShader } from './portal-scattering.js'
import { bilateralAO } from './dual-scale-ao.js'
import { indirectResolve } from './indirect-capture.js'

export const gradeShader = /* glsl */`
  uniform vec3 swLookGrade;
  uniform vec3 swShadowLift; // base lift, warm toe, night strength
  vec3 gradeColor(vec3 c) {
    float warmth = grade.x + swLookGrade.x;
    c *= vec3(1.0 + warmth * .40, 1.0 + warmth * .035, 1.0 - warmth * .47);
    float Y = max(0.0, dot(c, vec3(.2126, .7152, .0722)));
    c = mix(vec3(Y), c, grade.y * swLookGrade.y);
    float contrast = grade.z * swLookGrade.z;
    float k = 1.0 + (contrast - 1.0) * smoothstep(.012, .15, Y);
    c = max(vec3(0.0), (c - .18) * k + .18);
    float L = swShadowLift.x + swShadowLift.y * (1.0 - smoothstep(.003, .015, Y));
    float lift = L * (1.0 - exp(-Y / .003)) * exp(-Y / .035);
    float nightShape = 1.0 - swShadowLift.z * smoothstep(.0015, .009, Y) * (1.0 - smoothstep(.010, .045, Y));
    return c * (1.0 + .04 * (1.0 - smoothstep(0.0, .8, Y)) + lift / max(Y, .000001)) * nightShape;
  }
`

export const bloomShader = /* glsl */`
  uniform sampler2D warmHighlights;
  uniform float warmBloom;
  vec3 warmScatter() {
    vec3 spread = textureLod(warmHighlights, fogUV, .75).rgb * .50;
    spread += textureLod(warmHighlights, fogUV, 2.0).rgb * .32;
    spread += textureLod(warmHighlights, fogUV, 3.5).rgb * .18;
    return spread * warmBloom;
  }
`

// These functions share one linear scene capture. All distances are view metres,
// except for shadow lookup, which uses the same world transform as ground shadows.
export const visualShader = /* glsl */`
  uniform vec3 lens; // focus distance, in-focus half-width, maximum radius / image height
  uniform vec3 grade; // temperature, saturation, contrast
  uniform float glow;
  uniform int occlusionTaps;
  uniform vec2 pixelStep;
  uniform vec2 viewSlope;
  uniform bool prefiltered;
  uniform vec3 shaftBounds;
  uniform int shaftSteps;
  uniform float shaftBias;
  uniform vec2 aspectScale;
  uniform highp sampler2DShadow sunDepth;
  uniform mat4 worldToSun;
  uniform vec3 sunScatter;
  uniform float datum;
  uniform sampler2D cloudMap;
  uniform vec4 cloudUV;
  uniform vec2 skySlope;

  float cloudShade(vec3 p) {
    vec2 edge = max(max(mapBounds.xy - p.xz, p.xz - mapBounds.zw), vec2(0.0));
    float fade = 1.0 - smoothstep(1.0, 18.0, length(edge));
    return fade * cloudUV.w * textureLod(cloudMap, (p.xz - skySlope * p.y - cloudUV.xy) * cloudUV.z, 0.0).r;
  }

  vec3 underCloud(vec3 c, float z) {
    if (cloudUV.w <= 0.0 || z >= clipRange.y * 0.999) return c;
    vec3 p = eye + fogRay * z;
    // The source already includes PCF shadows. A second hard depth test
    // stripes grazing surfaces. Leave a diffuse floor in the linear image.
    float lightness = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float direct = lightness / (lightness + 0.11);
    return c * (1.0 - cloudShade(p) * (0.06 + 0.87 * direct) * vec3(0.94,0.85,0.65));
  }

  float viewDepth(vec2 uv) {
    float d = textureLod(sceneDepth, uv, 0.0).r;
    if (orthographic) return mix(clipRange.x, clipRange.y, d);
    return clipRange.x * clipRange.y / mix(clipRange.y, clipRange.x, d);
  }

  ${portalShader}
  ${bilateralAO}
  ${indirectResolve}
  #ifndef SW_SPATIAL
  ${bloomShader}
  #endif

  vec3 focusColor(vec3 center, float z) {
    float defocus = max(0.0, abs(lens.x - z) - lens.y) / max(z, 0.001);
    float radius = lens.z * smoothstep(0.0, 0.56, defocus);
    if (radius < 0.00015) return center;
    vec3 total = center;
    float weight = 1.0;
    // A small golden-angle disc. Reject closer silhouettes behind the focal plane
    // to keep bridges, eaves and trunks sharp against a soft background.
    vec2 direction = vec2(1.0, 0.0);
    int count = maxSteps > 8 ? 24 : 14;
    for (int i = 0; i < count; ++i) {
      direction = mat2(-0.73737, 0.67549, -0.67549, -0.73737) * direction;
      vec2 uv = fogUV + direction * aspectScale * radius * sqrt((float(i) + 0.5) / float(count));
      float other = viewDepth(uv);
      float w = smoothstep(0.84 * z, 0.99 * z, other);
      total += textureLod(sceneColor, uv, 0.0).rgb * w;
      weight += w;
    }
    return total / weight;
  }

  vec3 softGlow() {
    vec3 halo = vec3(0.0);
    vec2 direction = vec2(1.0, 0.0);
    for (int i = 0; i < 12; ++i) {
      direction = mat2(-0.73737, 0.67549, -0.67549, -0.73737) * direction;
      float r = (float(i) + 1.0) / 12.0;
      vec3 c = textureLod(sceneColor, fogUV + direction * aspectScale * r * 0.019, 0.0).rgb;
      float peak = max(max(c.r, c.g), c.b);
      halo += min(c, vec3(2.0)) * smoothstep(0.54, 1.55, peak) * (1.0 - r * 0.68);
    }
    return halo * (glow / 12.0);
  }

  vec3 sunlight(float z) {
    vec3 ray = normalize(fogRay);
    vec3 inv = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), ray)) / max(abs(ray), vec3(.000001));
    vec3 a = (vec3(mapBounds.x, shaftBounds.x, mapBounds.y) - eye) * inv;
    vec3 b = (vec3(mapBounds.z, shaftBounds.y, mapBounds.w) - eye) * inv;
    vec3 lo = min(a, b), hi = max(a, b);
    float entry = max(0.0, max(lo.x, max(lo.y, lo.z)));
    float stop = min(z * length(fogRay), min(hi.x, min(hi.y, hi.z)));
    float travel = min(stop - entry, shaftBounds.z);
    if (travel <= 0.0) return vec3(0.0);
    float lit = 0.0;
    float stepSize = travel / float(shaftSteps);
    float seed = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(.06711, .00584))));
    for (int i = 0; i < shaftSteps; ++i) {
      float d = entry + (float(i) + .25 + seed * .5) * stepSize;
      vec3 p = eye + ray * d;
      vec3 world = p + vec3(0.0, datum, 0.0);
      #ifdef SW_SPATIAL
        if (!swExteriorAir(world)) continue;
      #endif
      vec4 q = worldToSun * vec4(world, 1.0);
      if (q.w <= 0.0) continue;
      vec3 uvw = q.xyz / q.w;
      uvw.z += shaftBias;
      if (any(greaterThanEqual(abs(uvw - .5), vec3(.5)))) continue;
      vec2 border = min(uvw.xy, 1.0 - uvw.xy);
      // Explicit gradients force level-zero SampleCmp on ANGLE/D3D11.
      float visible = textureGrad(sunDepth, uvw, vec2(0.0), vec2(0.0)) * smoothstep(0.0, .06, min(border.x, border.y));
      vec2 transverse = i % 2 == 0 ? vec2(1, 0) : vec2(0, 1);
      vec2 scale = vec2(length(vec3(worldToSun[0].x, worldToSun[1].x, worldToSun[2].x)),
                        length(vec3(worldToSun[0].y, worldToSun[1].y, worldToSun[2].y)));
      vec3 other = uvw + vec3(transverse * scale * (i % 4 < 2 ? .86 : -.86), 0.0);
      float edge = any(greaterThanEqual(abs(other.xy - .5), vec2(.5))) ? 0.0
        : 1.0 - textureGrad(sunDepth, other, vec2(0.0), vec2(0.0));
      float h = (p.y - shaftBounds.x) / (shaftBounds.y - shaftBounds.x);
      float layer = smoothstep(0.0, .09, h) * (1.0 - smoothstep(.4, 1.0, h));
      if (cloudUV.w > 0.0) visible *= 1.0 - cloudShade(p);
      lit += visible * layer * smoothstep(2.0, 8.0, d) * (.035 + edge * 1.7);
    }
    return sunScatter * (1.0 - exp(-3.5 * lit * stepSize / max(12.0, travel)));
  }

  ${gradeShader}
`
