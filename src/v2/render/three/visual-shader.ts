// These functions share one linear scene capture. All distances are view metres,
// except for shadow lookup, which uses the same world transform as ground shadows.
export const visualShader = /* glsl */`
  uniform vec3 lens; // focus distance, in-focus half-width, maximum radius / image height
  uniform vec3 grade; // temperature, saturation, contrast
  uniform float glow;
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
    return fade * cloudUV.w * texture(cloudMap, (p.xz - skySlope * p.y - cloudUV.xy) * cloudUV.z).r;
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
    float d = texture(sceneDepth, uv).r;
    return clipRange.x * clipRange.y / mix(clipRange.y, clipRange.x, d);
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
      total += texture(sceneColor, uv).rgb * w;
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
      vec3 c = texture(sceneColor, fogUV + direction * aspectScale * r * 0.019).rgb;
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
      float visible = texture(sunDepth, uvw) * smoothstep(0.0, 0.06, border);
      vec3 offset = (i % 2 == 0) ? across : along;
      float edge = 1.0 - 0.5 * (texture(sunDepth, uvw - offset) + texture(sunDepth, uvw + offset));
      float layer = smoothstep(-1.0, 0.35, p.y) * (1.0 - smoothstep(2.0, 8.5, p.y));
      if (cloudUV.w > 0.0) visible *= 1.0 - cloudShade(p);
      lit += visible * layer * smoothstep(2.0, 8.0, d) * (0.035 + edge * 1.7);
    }
    return sunScatter * (1.0 - exp(-0.135 * lit * stepSize));
  }

  vec3 gradeColor(vec3 c) {
    c *= vec3(1.0 + grade.x * 0.40, 1.0 + grade.x * 0.035, 1.0 - grade.x * 0.47);
    float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(y), c, grade.y);
    return max(vec3(0.0), (c - 0.18) * grade.z + 0.18);
  }
`
