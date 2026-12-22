export const gradeShader = /* glsl */`
  vec3 gradeColor(vec3 c) {
    c *= vec3(1.0 + grade.x * 0.40, 1.0 + grade.x * 0.035, 1.0 - grade.x * 0.47);
    float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(y), c, grade.y);
    c = max(vec3(0.0), (c - 0.18) * grade.z + 0.18);
    return c * (1.0 + 0.04 * (1.0 - smoothstep(0.0, 0.8, y)));
  }
`

// These functions share one linear scene capture. All distances are view metres,
// except for shadow lookup, which uses the same world transform as ground shadows.
export const visualShader = /* glsl */`
  uniform vec3 lens; // focus distance, in-focus half-width, maximum radius / image height
  uniform vec3 grade; // temperature, saturation, contrast
  uniform float glow;
  uniform int occlusionTaps;
  uniform float occlusionWeight;
  uniform vec3 coolAmbient;
  uniform vec3 warmSun;
  uniform vec2 pixelStep;
  uniform vec2 viewSlope;
  uniform sampler2D warmHighlights;
  uniform float warmBloom;
  uniform bool prefiltered;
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
    return clipRange.x * clipRange.y / mix(clipRange.y, clipRange.x, d);
  }

  vec3 viewPosition(vec2 uv, float depthM) {
    return vec3((uv * 2.0 - 1.0) * viewSlope, -1.0) * depthM;
  }

  // Take the nearer one-sided derivative on each axis. A distant background
  // must not become the tangent plane of an eave or a foreground silhouette.
  vec3 surfaceDelta(vec3 p, vec2 stepUV) {
    vec2 plusUV = fogUV + stepUV;
    vec2 minusUV = fogUV - stepUV;
    float plus = viewDepth(plusUV);
    float minus = viewDepth(minusUV);
    return abs(plus + p.z) < abs(minus + p.z)
      ? viewPosition(plusUV, plus) - p
      : p - viewPosition(minusUV, minus);
  }

  vec3 ambientContact(vec3 base, float depthM) {
    if (occlusionTaps <= 0 || depthM >= clipRange.y * 0.997) return base;
    vec3 center = viewPosition(fogUV, depthM);
    vec3 dX = surfaceDelta(center, vec2(pixelStep.x, 0.0));
    vec3 dY = surfaceDelta(center, vec2(0.0, pixelStep.y));
    vec3 axis = cross(dX, dY);
    float lengthSq = dot(axis, axis);
    if (lengthSq < 1e-16) return base;
    vec3 normal = axis * inversesqrt(lengthSq);
    float radiusM = clamp(0.043 * depthM, 0.24, 1.45);
    float falloff = radiusM / max(depthM, 0.05) * 0.5;
    float metresPerPixel = 2.0 * depthM * viewSlope.y * pixelStep.y;
    float bias = clamp(metresPerPixel * 0.8, 0.009, 0.12);
    vec2 direction = vec2(0.9238795, 0.3826834);
    float shadow = 0.0;
    float weight = 0.0;
    for (int i = 0; i < 18; ++i) {
      if (i >= occlusionTaps) break;
      direction = mat2(-0.73736888, 0.67549029, -0.67549029, -0.73736888) * direction;
      float radius = (float(i) + 0.6) / float(occlusionTaps);
      vec2 uv = fogUV + direction * falloff * radius / viewSlope;
      if (any(lessThanEqual(uv, pixelStep)) || any(greaterThanEqual(uv, 1.0 - pixelStep))) continue;
      float other = viewDepth(uv);
      vec3 offset = viewPosition(uv, other) - center;
      float distSq = max(1e-7, dot(offset, offset));
      float nearby = 1.0 - smoothstep(0.12, 1.0, distSq / (radiusM * radiusM));
      float above = max(0.0, (dot(normal, offset) - bias) * inversesqrt(distSq) - 0.08);
      shadow += nearby * above;
      weight += 1.0;
    }
    float lightness = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float diffuse = 1.0 - smoothstep(0.10, 0.95, lightness);
    float contact = min(0.62, 4.3 * shadow / max(weight, 1.0)) * occlusionWeight * diffuse;
    vec3 shade = mix(vec3(0.56, 0.58, 0.64), coolAmbient, 0.58);
    vec3 sunTone = mix(vec3(1.0), warmSun, (1.0 - diffuse) * 0.045 * occlusionWeight);
    return base * mix(sunTone, shade, contact);
  }

  vec3 warmScatter() {
    vec3 spread = textureLod(warmHighlights, fogUV, 0.75).rgb * 0.50;
    spread += textureLod(warmHighlights, fogUV, 2.0).rgb * 0.32;
    spread += textureLod(warmHighlights, fogUV, 3.5).rgb * 0.18;
    return spread * warmBloom;
  }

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
    // Intersect a layer above the active floor, stopping at the first visible surface.
    float slope = abs(fogRay.y) < 0.00001 ? 0.00001 : fogRay.y;
    vec2 hits = (vec2(-1.0, 8.5) - eye.y) / slope;
    float entry = max(min(hits.x, hits.y), 0.0);
    float travel = min(min(max(hits.x, hits.y), z) - entry, 26.0);
    if (travel <= 0.0) return vec3(0.0);
    float lit = 0.0;
    // Look for nearby shadow edges in metres. Fully open air should receive
    // much less scattering than a gap between branches.
    vec3 across = worldToSun[0].xyz * 0.86;
    vec3 along = worldToSun[2].xyz * 0.86;
    int count = maxSteps * 2;
    float stepSize = travel / float(count);
    // Stable sub-step jitter breaks up banding without animated screen-space noise.
    float seed = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));
    for (int i = 0; i < count; ++i) {
      float d = entry + (float(i) + 0.25 + seed * 0.5) * stepSize;
      vec3 p = eye + fogRay * d;
      vec3 uvw = (worldToSun * vec4(p.x, p.y + datum, p.z, 1.0)).xyz;
      float border = min(min(uvw.x, 1.0 - uvw.x), min(uvw.y, 1.0 - uvw.y));
      // ANGLE's D3D11 backend emits an implicit SampleCmp for textureLod
      // on a comparison sampler. Specify the level-zero derivatives directly.
      float visible = textureGrad(sunDepth, uvw, vec2(0.0), vec2(0.0)) * smoothstep(0.0, 0.06, border);
      vec3 offset = (i % 2 == 0) ? across : along;
      float edge = 1.0 - 0.5 * (textureGrad(sunDepth, uvw - offset, vec2(0.0), vec2(0.0))
        + textureGrad(sunDepth, uvw + offset, vec2(0.0), vec2(0.0)));
      #ifdef SW_SPATIAL
      if (!swExteriorAir(p + vec3(0.0, datum, 0.0))) visible = 0.0;
      #endif
      float layer = smoothstep(-1.0, 0.35, p.y) * (1.0 - smoothstep(2.0, 8.5, p.y));
      if (cloudUV.w > 0.0) visible *= 1.0 - cloudShade(p);
      lit += visible * layer * smoothstep(2.0, 8.0, d) * (0.035 + edge * 1.7);
    }
    return sunScatter * (1.0 - exp(-0.135 * lit * stepSize));
  }

  ${gradeShader}
`
