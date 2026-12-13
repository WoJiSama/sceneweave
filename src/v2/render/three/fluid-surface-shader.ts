export const fluidVertexInputs = /* glsl */ `
attribute vec4 fluidControl;
attribute vec4 fluidFlow;
attribute vec3 fluidDecorationFlow;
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
`

export const fluidFragmentInputs = /* glsl */ `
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
uniform mat4 fluidToWorld;
uniform vec3 fluidShallow, fluidDeep, fluidFoamColor, fluidSkyTop, fluidSkyHorizon;
uniform vec3 fluidResponse;
uniform float fluidRefraction, fluidLiquid, fluidDebug, fluidShowDecoration, fluidBandScale;

vec3 fluidWaves(vec2 path, vec2 dx, vec2 dy, int band) {
  vec4 phase = fluidPhases[band];
  vec2 scale = fluidLiquid > 0.5 && fluidLiquid < 1.5 ? vec2(0.25, 0.29) : vec2(0.355, 0.81);
  vec3 first = textureGrad(fluidNoise, path * scale + phase.xy, dx * scale, dy * scale).rgb * 2.0 - 1.0;
  #ifdef SCENEWEAVE_FLUID_HIGH
    mat2 slant = mat2(0.89, 0.13, -0.18, 1.21);
    vec3 fine = textureGrad(fluidNoise, slant * path + phase.zw + 0.051 * first.rb, slant * dx, slant * dy).rgb * 2.0 - 1.0;
    return 0.68 * first + 0.46 * fine.grb;
  #else
    return first * 0.86;
  #endif
}

#ifdef SCENEWEAVE_FLUID_HIGH
vec3 fluidScenePoint(vec2 uv) {
  float depth = texture2D(fluidSceneDepth, uv).r;
  vec4 position = fluidToWorld * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return position.xyz / position.w;
}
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
vec3 fWorldNormal = normalize(vec3(fTilt.x * 0.32, 1.0, fTilt.y * 0.32));
normal = normalize(mat3(viewMatrix) * fWorldNormal);
`

export const fluidFragmentColor = /* glsl */ `
vec3 fView = normalize(cameraPosition - vFluidWorld);
// Keep the captured scene in its original light. Only the liquid, foam, and sky pick up this surface's lighting.
vec3 fBase = max(diffuseColor.rgb, vec3(0.006));
vec3 fDirect = reflectedLight.directDiffuse / fBase;
vec3 fLight = max(vec3(0.016), (reflectedLight.indirectDiffuse / fBase + fDirect) * 1.25);
float fLit = clamp(dot(fLight, vec3(0.2126, 0.7152, 0.0722)), 0.02, 1.35);
float fSun = clamp(dot(fDirect, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.15);
vec3 fReflect = reflect(-fView, fWorldNormal);
vec3 fSky = mix(fluidSkyHorizon, fluidSkyTop, smoothstep(0.0, 0.82, fReflect.y)) * (0.23 + 0.72 * fLit);
float fFresnel = 0.032 + 0.82 * pow(1.0 - clamp(dot(fWorldNormal, fView), 0.0, 1.0), 4.0);
float fTravel = fDepth / max(0.38, fView.y);
float fOptical = pow(max(0.015, opacity), 1.25);
vec3 fAbsorb = vec3(5.4, 3.07, 2.68) * fOptical;
vec3 fBedColor = vec3(0.0);
float fCaptured = 0.0;
#ifdef SCENEWEAVE_FLUID_HIGH
  if (fluidRefraction > 0.0 && fDepth > 0.001) {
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
float fBankFoam = fShoreFactor * smoothstep(0.023, 0.16, fDepth)
  * (1.0 - smoothstep(0.08, 0.32, fDepth)) * smoothstep(0.02, 0.44, fBandSpeed);
float fFoam = max(fWake, fBankFoam * 0.43) * smoothstep(-0.22, 0.54, fWave.y + fWave.z + 0.10)
  * smoothstep(0.004, 0.045, fDepth) * fluidResponse.z;
vec3 fGlints = fluidFoamColor * (fLit * (0.047 * max(0.0, fCrest) * fActive * fluidResponse.y
  + 0.135 * fLace + 0.43 * fFoam) + fSun * 0.96 * fSparkle);
fVolume *= 1.0 + fWave.z * fActive * 0.19;
float fAlpha = 1.0 - fVisibility * (1.0 - fFresnel);
vec3 fTop = mix(fVolume, fSky, fFresnel) + fGlints + totalSpecular * 0.35;
if (fCaptured > 0.0) {
  vec3 refracted = mix(fBedColor * fClear + fVolume * (1.0 - fClear), fSky, fFresnel) + fGlints + totalSpecular * 0.35;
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
