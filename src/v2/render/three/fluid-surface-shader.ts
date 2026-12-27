import { environmentSampler } from './environment-atlas.js'

export const fluidVertexInputs = /* glsl */ `
attribute vec4 fluidControl;
attribute vec4 fluidFlow;
attribute vec3 fluidDecorationFlow;
attribute float fluidOutdoor;
varying float vFluidOutdoor;
varying vec2 vFluidPath;
varying vec3 vFluidWorld;
varying vec4 vFluidClip;
varying vec4 vFluidControl;
varying vec4 vFluidFlow;
varying vec3 vFluidDecoration;
`

export const fluidVertexSetup = /* glsl */ `
vFluidPath = uv;
vFluidWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
vFluidClip = gl_Position;
vFluidControl = fluidControl;
vFluidFlow = fluidFlow;
vFluidDecoration = fluidDecorationFlow;
vFluidOutdoor = fluidOutdoor;
`

export const fluidFragmentInputs = /* glsl */ `
${environmentSampler}
varying vec2 vFluidPath;
varying vec3 vFluidWorld;
varying vec4 vFluidClip;
varying vec4 vFluidControl;
varying vec4 vFluidFlow;
varying vec3 vFluidDecoration;
uniform vec4 fluidPhases[6];
uniform sampler2D fluidNoise;
uniform sampler2D fluidSceneColor;
uniform sampler2D fluidSceneDepth;
uniform mat4 fluidToWorld, fluidProject;
uniform sampler2D fluidMirrorMap;
uniform mat4 fluidMirrorProject;
uniform vec4 fluidMirrorViewport;
uniform vec2 fluidMirrorStyle;
uniform float fluidMirrorWeight;
uniform float fluidBreezeTime;
uniform vec3 fluidShallow, fluidDeep, fluidFoamColor, fluidSkyTop, fluidSkyHorizon;
uniform vec3 fluidResponse;
uniform vec3 fluidWind;
uniform vec4 fluidRegion;
uniform sampler2D fluidShelter;
uniform float fluidRainPhase, fluidRipplePhase;
varying float vFluidOutdoor;
uniform float fluidRefraction, fluidLiquid, fluidDebug, fluidShowDecoration, fluidBandScale;

vec3 fluidWaves(vec2 path, vec2 dx, vec2 dy, int band) {
  vec4 phase = fluidPhases[band];
  vec2 scale = fluidLiquid > 0.5 && fluidLiquid < 1.5 ? vec2(0.25, 0.29) : vec2(0.355, 0.81);
  vec3 first = textureGrad(fluidNoise, path * scale + phase.xy, dx * scale, dy * scale).rgb * 2.0 - 1.0;
  #ifndef SW_FLUID_REFRACTION
    if (fluidMirrorStyle.y <= 0.0) return first * 0.86;
  #endif
    mat2 slant = mat2(0.89, 0.13, -0.18, 1.21);
    vec3 fine = textureGrad(fluidNoise, slant * path + phase.zw + 0.051 * first.rb, slant * dx, slant * dy).rgb * 2.0 - 1.0;
    return 0.68 * first + (0.46 + fluidMirrorStyle.y * 0.16) * fine.grb;
}

#ifdef SW_FLUID_REFLECTION
vec4 fluidMirrorColor(vec2 tilt, float viewHeight) {
  vec4 base = fluidMirrorProject * vec4(vFluidWorld, 1.0);
  vec2 offset = tilt * (0.012 + 0.027 * fluidMirrorStyle.y) * (0.6 + 0.4 * max(base.w, 0.0));
  vec4 clip = base + fluidMirrorProject * vec4(offset.x, 0.0, offset.y, 0.0);
  if (base.w <= 0.0 || clip.w <= 0.0) return vec4(0.0);
  vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
  // Use the original screen edge, even for a cropped reflection camera.
  vec2 screen = fluidMirrorViewport.xy + uv * fluidMirrorViewport.zw;
  float border = min(min(screen.x, screen.y), 1.0 - max(screen.x, screen.y));
  float edge = smoothstep(0.002, 0.042, border);
  edge *= smoothstep(0.0, 0.002, min(min(uv.x, uv.y), 1.0 - max(uv.x, uv.y)));
  float horizon = smoothstep(0.002, 0.036, viewHeight);
  return vec4(texture2D(fluidMirrorMap, clamp(uv, vec2(0.0), vec2(1.0))).rgb, edge * horizon);
}

#endif

#ifdef SW_FLUID_REFRACTION
vec3 fluidScenePoint(vec2 uv) {
  float depth = textureLod(fluidSceneDepth, uv, 0.0).r;
  vec4 position = fluidToWorld * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return position.xyz / position.w;
}

 #ifdef SW_FLUID_REFLECTION
// Trace reflections in the same audience-filtered capture as refraction.
// Screen edges, hidden surfaces, steep views and depth discontinuities fade to sky.
vec4 shoreImage(vec3 direction) {
  vec4 ray = fluidProject * vec4(direction, 0.0);
  float previous = 0.04;
  for (int i = 0; i < 14; ++i) {
    float t = 0.125 + float(i) * (0.135 + float(i) * 0.027);
    vec4 hit = vFluidClip + t * ray;
    if (hit.w <= 0.001) break;
    vec2 uv = hit.xy / hit.w * 0.5 + 0.5;
    float border = min(min(uv.x, uv.y), 1.0 - max(uv.x,uv.y));
    if (border < 0.001) break;
    vec3 p = fluidScenePoint(uv);
    if (p.y > vFluidWorld.y + 0.012 && p.y >= vFluidWorld.y + direction.y * t) {
      // The camera looks down on the surface. The ray crossed a nearer object.
      float low = previous, high = t;
      for (int j = 0; j < 3; ++j) {
        float mid = (low + high) * 0.5;
        vec4 clip = vFluidClip + mid * ray;
        vec2 at = clip.xy / clip.w * 0.5 + 0.5;
        vec3 scenePoint = fluidScenePoint(at);
        if (scenePoint.y >= vFluidWorld.y + direction.y * mid) {
          high = mid;
          p = scenePoint;
          uv = at;
        } else low = mid;
      }
      float gap = distance(p, vFluidWorld + direction * high);
      float trust = (1.0 - smoothstep(0.08, 0.33 + high * 0.12, gap))
        * smoothstep(0.002, 0.045, border) * (1.0 - smoothstep(3.0, 6.5, high));
      return vec4(textureLod(fluidSceneColor, uv, 0.0).rgb, trust);
    }
    previous = t;
  }
  return vec4(0.0);
}
#endif
#endif
`

export const fluidFragmentNormal = /* glsl */ `
float fDepth = max(0.0, vFluidControl.x);
float fSpeed = max(0.0, vFluidControl.y);
float fBandSpeed = fSpeed / fluidBandScale;
float fShoreDistance = max(0.0, vFluidControl.z);
float fShoreFactor = vFluidControl.w;
vec2 fAxis = length(vFluidFlow.xy) > 0.001 ? normalize(vFluidFlow.xy) : vec2(1.0, 0.0);
float fBlocked = max(vFluidFlow.z, vFluidDecoration.x * fluidShowDecoration);
float fWake = max(vFluidFlow.w, vFluidDecoration.y * fluidShowDecoration);
vec2 fPath = vFluidPath + vec2(0.0, vFluidDecoration.z * fluidShowDecoration);
vec2 fDx = dFdx(fPath), fDy = dFdy(fPath);
float fBand = clamp(log(max(0.20, fBandSpeed) / 0.20) / log(1.55), 0.0, 3.99999);
int fLower = int(floor(fBand));
float fBlend = smoothstep(0.0, 1.0, fract(fBand));
vec3 fWave;
if (fBandSpeed < 0.20) {
  fWave = mix(fluidWaves(fPath, fDx, fDy, 5), fluidWaves(fPath, fDx, fDy, 0), smoothstep(0.025, 0.20, fBandSpeed));
} else {
  fWave = mix(fluidWaves(fPath, fDx, fDy, fLower), fluidWaves(fPath, fDx, fDy, fLower + 1), fBlend);
  fWave *= inversesqrt(1.0 - 2.0 * fBlend * (1.0 - fBlend));
}
float fActive = (1.0 - clamp(fBlocked, 0.0, 1.0)) * smoothstep(0.006, 0.115, fDepth);
fActive *= mix(0.44, 1.0, smoothstep(0.025, 0.43, fShoreDistance));
fActive *= mix(0.44, 1.0, smoothstep(0.03, 0.48, fBandSpeed));
if (fluidLiquid > 0.5 && fluidLiquid < 1.5) fActive *= 0.73;
vec2 fSlope = fWave.xy * fActive * fluidResponse.x;
vec2 fTilt = fAxis * fSlope.x + vec2(fAxis.y, -fAxis.x) * fSlope.y;
float fRainRing = 0.0;
// Small cross-ripples follow the breeze. They do not turn or stop the current.
if (fluidLiquid < 0.5) {
  float exposure = 1.0;
  exposure -= paintedEnvironment(fluidShelter, fluidRegion, vFluidWorld.xz).g;
  fTilt *= 1.0 + 0.22 * (exposure * (fluidWind.z + 1.0) - 1.0);
  float pressure = length(fluidWind.xy);
  vec2 windAxis = fluidWind.xy / max(pressure, 0.001);
  float travel = dot(vFluidWorld.xz, windAxis);
  float gust = 0.55 + 0.45 * sin(travel * 1.48 - fluidBreezeTime * 2.10);
  float ripple = sin(travel * 12.0 - fluidBreezeTime * 6.8 + 2.1 * fWave.z);
  fTilt += fluidWind.xy * exposure * (ripple * gust * fActive * fluidResponse.x * 0.14);
  float eddy = sin(fPath.x * 18.0 - fluidBreezeTime * 5.0 + fWave.z);
  fTilt += vec2(fAxis.y, -fAxis.x) * eddy * fWake * fluidResponse.x * 0.53;
  bool raining = fluidRainPhase >= 0.0;
  if (raining || fluidMirrorStyle.y > 0.0) {
    // The seeded center stays in place across frames while the crests expand and fade.
    vec2 cells = vFluidWorld.xz * 1.35;
    vec3 hash = fract(floor(cells).xyx * vec3(0.1031, 0.1030, 0.0973));
    hash += dot(hash, hash.yzx + 33.33);
    vec3 seed = fract((hash.xxy + hash.yzz) * hash.zyx);
    vec2 radial = fract(cells) - (0.30 + seed.xy * 0.40);
    float age = fract((raining ? fluidRainPhase : fluidRipplePhase) + seed.z) / (raining ? 0.55 : 0.28);
    float radius = length(radial);
    float band = max(0.018, length(fwidth(cells)) * 0.72);
    float crest = 1.0 - smoothstep(0.0, band, abs(radius - age * 0.23));
    float inner = 0.0;
    if (fluidMirrorStyle.y > 0.0) {
      inner = (1.0 - smoothstep(0.0, band, abs(radius - max(0.0, age * 0.23 - 0.048))))
        * smoothstep(0.22, 0.39, age) * fluidMirrorStyle.y;
    }
    float activity = smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.26, 1.0, age))
      * smoothstep(0.50, 0.95, vFluidOutdoor) * (1.0 - smoothstep(0.04, 0.14, band)) * fActive;
    if (!raining) activity *= 0.29 * fluidMirrorStyle.y * step(0.70, seed.z) * (1.0 - smoothstep(0.10, 0.46, fBandSpeed));
    fRainRing = (crest + 0.38 * inner) * activity;
    fTilt += radial * ((crest - 0.62 * inner) * activity * 0.53 / max(radius, 0.001));
  }
}
vec3 fWorldNormal = normalize(vec3(fTilt.x * 0.32, 1.0, fTilt.y * 0.32));
normal = normalize(mat3(viewMatrix) * fWorldNormal);
`

export const fluidFragmentColor = /* glsl */ `
vec3 fView = isOrthographic ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : normalize(cameraPosition - vFluidWorld);
// Keep the captured scene in its original light. Only the liquid, foam, and sky pick up this surface's lighting.
vec3 fBase = max(diffuseColor.rgb, vec3(0.006));
vec3 fDirect = reflectedLight.directDiffuse / fBase;
vec3 fLight = max(vec3(0.016), (reflectedLight.indirectDiffuse / fBase + fDirect) * 1.25);
float fLit = clamp(dot(fLight, vec3(0.2126, 0.7152, 0.0722)), 0.02, 1.35);
float fSun = clamp(dot(fDirect, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.15);
vec3 fReflect = reflect(-fView, fWorldNormal);
bool fWater = fluidLiquid < 0.5;
float fSkyLight = fWater ? 0.46 + 0.54 * fLit : 0.23 + 0.72 * fLit;
vec3 fSky = mix(fluidSkyHorizon, fluidSkyTop, smoothstep(0.0, 0.82, fReflect.y)) * fSkyLight;
float fFresnel = 0.032 + 0.82 * pow(1.0 - clamp(dot(fWorldNormal, fView), 0.0, 1.0), fWater ? 3.4 : 4.0);
vec4 fMirror = vec4(0.0);
#ifdef SW_FLUID_REFLECTION
if (fWater && fluidMirrorWeight > 0.0 && fluidDebug < 0.5 && fView.y > 0.0) {
  fMirror = fluidMirrorColor(fTilt, fView.y);
  fMirror.a *= fluidMirrorWeight;
}
#endif
float fTravel = fDepth / max(0.38, fView.y);
float fOptical = pow(max(0.015, opacity), 1.25);
vec3 fAbsorb = (fWater ? vec3(4.5, 2.38, 1.98) : vec3(5.4, 3.07, 2.68)) * fOptical;
vec3 fBedColor = vec3(0.0);
float fCaptured = 0.0;
#ifdef SW_FLUID_REFRACTION
  if (fluidRefraction > 0.0 && fDepth > 0.001) {
    #ifdef SW_FLUID_REFLECTION
    if (fWater && fluidMirrorStyle.x < 0.0 && fView.y < 0.91 && fReflect.y > 0.0) {
      vec3 direction = normalize(mix(reflect(-fView, vec3(0,1,0)), fReflect, 0.38));
      vec4 reflected = shoreImage(direction);
      float coverage = reflected.a * fluidRefraction * (1.0 - smoothstep(0.62,0.91,fView.y));
      fSky = mix(fSky, reflected.rgb, coverage);
      fFresnel = mix(fFresnel, max(fFresnel, 0.38 - fView.y * 0.23), coverage);
    }
    #endif
    vec2 pixel = vFluidClip.xy / vFluidClip.w * 0.5 + 0.5;
    vec3 terrain = fluidScenePoint(pixel);
    float bedDepth = vFluidWorld.y - terrain.y;
    if (bedDepth > 0.0005) {
      vec2 delta = (mat3(viewMatrix) * vec3(fTilt.x, 0.0, fTilt.y)).xy;
      vec2 bent = pixel + delta * (fluidRefraction * 0.028 * smoothstep(0.01, 0.23, bedDepth));
      vec3 candidate = fluidScenePoint(clamp(bent, vec2(0.001), vec2(0.999)));
      float bentDepth = vFluidWorld.y - candidate.y;
      float jump = length(candidate.xz - terrain.xz);
      float border = min(min(bent.x, bent.y), 1.0 - max(bent.x, bent.y));
      float valid = smoothstep(0.002, 0.035, bentDepth) * smoothstep(0.001, 0.015, border);
      valid *= 1.0 - smoothstep(0.035, 0.22, abs(bentDepth - bedDepth));
      valid *= smoothstep(jump + 0.012, jump + 0.080, fShoreDistance);
      fBedColor = texture2D(fluidSceneColor, mix(pixel, bent, valid)).rgb;
      fTravel = min(fDepth + 0.14, mix(bedDepth, bentDepth, valid)) / max(0.43, fView.y);
      fCaptured = 1.0 - smoothstep(fDepth + 0.17, fDepth + 0.65, bedDepth);
    }
  }
#endif
if (fluidLiquid > 0.5) fAbsorb *= vec3(1.9, 1.35, 1.13);
vec3 fClear = exp(-fTravel * fAbsorb);
float fVisibility = dot(fClear, vec3(0.20, 0.57, 0.23));
vec3 fVolume = mix(fluidShallow, fluidDeep, smoothstep(0.065, 0.48, fTravel)) * min(fLight * 1.09, vec3(1.55));
float fCrest = dot(fWave, vec3(0.72, 0.52, 0.50));
float fSparkle = smoothstep(0.48, 0.77, fCrest) * fActive * fluidResponse.y;
float fLace = (1.0 - smoothstep(0.008, 0.049, abs(fWave.z - fWave.x * 0.065 - 0.11)))
  * smoothstep(0.12, 0.39, fWave.y) * fActive * fluidResponse.y;
float fBankFoam = fShoreFactor * smoothstep(0.023, 0.16, fDepth) * (1.0 - smoothstep(0.08, 0.32, fDepth))
  * (1.0 - smoothstep(0.10, 0.46, fShoreDistance)) * smoothstep(0.05, 0.53, fBandSpeed);
float fFoam = max(fWake * 1.7, fBankFoam * 0.32) * smoothstep(-0.22, 0.54, fWave.y + fWave.z + 0.10)
  * smoothstep(0.004, 0.045, fDepth) * fluidResponse.z;
if (fWater) fLace *= mix(0.30, 0.74, smoothstep(0.06, 0.59, fBandSpeed));
vec3 fGlints = fluidFoamColor * (fLit * (0.047 * max(0.0, fCrest) * fActive * fluidResponse.y
  + 0.135 * fLace + 0.43 * fFoam + 0.46 * fRainRing) + (fWater ? 0.0 : fSun * 0.96 * fSparkle));
#if NUM_DIR_LIGHTS > 0
  if (fWater && fluidDebug < 0.5) {
    vec3 sunColor = directionalLights[0].color;
    float daylight = smoothstep(-0.20, 0.15, sunColor.r - sunColor.b) * smoothstep(0.03, 0.30, fSun);
    float alignment = max(0.0, dot(mat3(viewMatrix) * fReflect, directionalLights[0].direction));
    float tips = smoothstep(0.24, 0.59, fCrest) * fActive * fluidResponse.y;
    float sparkle = tips * (0.12 + 0.36 * pow(alignment, 40.0) + 0.72 * pow(alignment, 104.0));
    fGlints += vec3(1.0, 0.94, 0.78) * (daylight * sparkle);
  }
#endif
// Preserve the silhouette of a bridge even over a very bright riverbed.
float fDeckShade = 1.0 - 0.28 * (1.0 - smoothstep(0.015, 0.18, fSun)) * smoothstep(0.25,0.74,fLit);
fBedColor *= fDeckShade;
fVolume *= (1.0 + fWave.z * fActive * 0.19) * fDeckShade;
vec3 fReflection = fSky * (fFresnel * fDeckShade);
if (fMirror.a > 0.0) {
  float grazing = 1.0 - clamp(fView.y, 0.0, 1.0);
  float depthFade = mix(0.76, 1.0, smoothstep(0.025, 0.42, fDepth));
  float fresnel = max(fFresnel, (0.18 + 0.77 * pow(grazing, 1.45)) * depthFade);
  // The mirror already contains scene lighting, including emissive windows and lamps.
  fReflection = mix(fReflection, fMirror.rgb * fresnel, fMirror.a);
  fFresnel = mix(fFresnel, fresnel, fMirror.a);
}
float fAlpha = 1.0 - fVisibility * (1.0 - fFresnel);
vec3 fSurfaceLight = fReflection + fGlints + totalSpecular * 0.35;
vec3 fTop = fVolume * (1.0 - fFresnel) + fSurfaceLight;
if (fCaptured > 0.0) {
  vec3 refracted = (fBedColor * fClear + fVolume * (1.0 - fClear)) * (1.0 - fFresnel) + fSurfaceLight;
  fTop = mix(fTop, refracted, fluidRefraction * fCaptured);
  fAlpha = mix(clamp(fAlpha + 0.24 * fFoam, 0.0, 1.0), 1.0, fluidRefraction * fCaptured);
} else {
  fAlpha = clamp(fAlpha + 0.24 * fFoam, 0.0, 1.0);
}
if (fluidLiquid > 0.5 && fluidLiquid < 1.5) {
  float contact = max(fBlocked * 0.68 + fWave.z * 0.12, fShoreFactor * (1.0 - smoothstep(0.022, 0.11, fShoreDistance)));
  float rim = smoothstep(0.28, 0.86, contact) * (0.61 + 0.39 * smoothstep(-0.5, 0.5, fWave.z));
  float stream = pow(smoothstep(-0.04, 0.55, fWave.z), 2.2) * fActive;
  fTop = mix(fTop, fTop * vec3(0.89, 1.14, 1.06) + fluidFoamColor * 0.045 * fLit, stream);
  fTop += fluidFoamColor * (rim * (0.041 + fLit * 0.105) + fWake * 0.023);
  fAlpha = max(fAlpha, rim * 0.34);
}
if (fluidLiquid > 1.5) {
  vec3 cells = fluidWaves(fPath * 0.56, fDx * 0.56, fDy * 0.56, 5);
  float seam = (1.0 - smoothstep(0.014, 0.147, abs(cells.z + fWave.z * 0.25 - 0.08)));
  float cool = max(pow(clamp(fBlocked, 0.0, 1.0), 0.55) * 0.93, (1.0 - smoothstep(0.016, 0.3, fShoreDistance)) * 0.90);
  cool *= clamp(0.91 + cells.y * 0.21, 0.65, 1.0);
  float heat = smoothstep(0.012, 0.22, fDepth) * (1.0 - cool);
  float glow = heat * clamp(seam * (0.43 + 0.57 * fWave.y) + smoothstep(0.32, 0.64, fWave.z), 0.0, 1.0);
  vec3 crust = mix(fluidDeep * 0.25, fluidDeep * 0.66, smoothstep(-0.48, 0.48, cells.z)) * (1.0 + cool * 0.27);
  vec3 hot = mix(fluidShallow * 0.55, fluidFoamColor * 1.55, pow(glow, 1.8));
  fTop = crust * min(fLight, vec3(1.0)) + hot * glow + totalSpecular * 0.09;
  fAlpha = 1.0;
}
if (fluidDebug > 0.5) {
  fAlpha = 1.0;
  if (fluidDebug < 1.5) {
    fTop = mix(vec3(0.34, 0.79, 0.61), vec3(0.005, 0.035, 0.15), smoothstep(0.0, 0.46, fDepth));
  } else if (fluidDebug < 2.5) {
    vec2 grid = vec2(fPath.x * 1.45 + fluidPhases[2].x * 5.0, fPath.y * 2.2);
    vec2 edge = abs(fract(grid + 0.5) - 0.5) / max(fwidth(grid), vec2(0.00001));
    vec2 stroke = 1.0 - smoothstep(vec2(0.42), vec2(1.55), edge);
    fTop = mix(vec3(0.015, 0.076, 0.16), vec3(0.04, 0.60, 0.85), stroke.y);
    fTop = mix(fTop, vec3(0.96, 0.56, 0.032), stroke.x * smoothstep(0.03, 0.20, fBandSpeed));
  } else if (fluidDebug < 3.5) {
    fTop = mix(vec3(0.01, 0.06, 0.44), vec3(0.02, 0.72, 0.31), smoothstep(0.0, 0.65, fBandSpeed));
    fTop = mix(fTop, vec3(0.96, 0.38, 0.035), smoothstep(0.61, 1.15, fBandSpeed));
  } else if (fluidDebug < 4.5) {
    fTop = mix(vec3(0.018, 0.05, 0.08), vec3(0.93, 0.15, 0.06), fBlocked);
    fTop = mix(fTop, vec3(0.95, 0.60, 0.09), fWake);
  } else {
    fTop = vec3(0.35 + fTilt.x * 0.45, 0.35 + fTilt.y * 0.45, 0.76);
  }
}
outgoingLight = fTop;
diffuseColor.a = fAlpha;
`
