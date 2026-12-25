import * as THREE from 'three'
import { botanicalCutoff } from './edge-botanical-atlas.js'
import type { EdgeEcologyUniformsV3 } from './edge-ecology-frame.js'
import type { ResourceTracker } from './resource-tracker.js'

const wind = /* glsl */ `
uniform vec4 swEcologyWind;
attribute vec4 aEcoWind;
vec2 swEcologyDisplacement(vec2 worldXZ) {
  float phase = aEcoWind.x;
  float u = aEcoWind.y;
  float safeSwayM = aEcoWind.z;
  float t = swEcologyWind.x;
  vec2 windDir = swEcologyWind.yz / max(1.0, length(swEcologyWind.yz));
  float windStrength = clamp(swEcologyWind.w, 0.0, 1.0);
  float phi = dot(worldXZ, vec2(0.41, 0.29)) - 1.85 * t + phase;
  return windDir * windStrength * safeSwayM * pow(u, 1.7)
    * (0.72 * sin(phi) + 0.28 * sin(1.83 * phi + phase * 1.7));
}
`

// Ecology is merged in world axes. Include floor translation in the phase.
const displacement = /* glsl */ `
#include <begin_vertex>
transformed.xz += swEcologyDisplacement((modelMatrix * vec4(transformed, 1.0)).xz);
`

// Wrap the stock direct-light function so transmission uses the same shadow
// attenuation, radiance and view-space directions as the physical material.
const transmission = /* glsl */ `
#include <lights_physical_pars_fragment>
varying float vEcoTip;
void swEcoDirect(const in IncidentLight light, const in vec3 p, const in vec3 n,
  const in vec3 viewDir, const in vec3 coat, const in PhysicalMaterial surface,
  inout ReflectedLight reflected) {
  RE_Direct_Physical(light, p, n, viewDir, coat, surface, reflected);
  float back = saturate(0.12 - dot(n, light.direction));
  float tip = smoothstep(0.35, 0.92, vEcoTip);
  float wrap = 0.22 + 0.78 * saturate(-dot(viewDir, light.direction));
  reflected.directDiffuse += light.color * surface.diffuseColor * vec3(0.085, 0.065, 0.027)
    * (back * wrap * tip);
}
#undef RE_Direct
#define RE_Direct swEcoDirect
`

const nearCameraFade = /* glsl */ `
#include <alphatest_fragment>
if (vEcoCamDist < 1.4) {
  float ecoNearMask = smoothstep(0.45, 1.4, vEcoCamDist);
  float ecoDither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (ecoDither > ecoNearMask) discard;
}
`

function animate(material: THREE.Material, uniforms: EdgeEcologyUniformsV3, translucent: boolean) {
  material.customProgramCacheKey = () => 'sw-ecology-v3.2/' + material.type + (translucent ? '/leaf' : '/solid')
  material.onBeforeCompile = shader => {
    shader.uniforms.swEcologyWind = uniforms.swEcologyWind
    shader.vertexShader = wind + shader.vertexShader.replace('#include <begin_vertex>', displacement)
    if (translucent) {
      shader.vertexShader = 'varying float vEcoTip;\nvarying float vEcoCamDist;\n' +
        shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvEcoTip = aEcoWind.w;')
          .replace('#include <project_vertex>', '#include <project_vertex>\nvEcoCamDist = projectionMatrix[3][3] > 0.5 ? 999.0 : length(mvPosition.xyz);')
      shader.fragmentShader = 'varying float vEcoCamDist;\n' +
        shader.fragmentShader.replace('#include <alphatest_fragment>', nearCameraFade)
          .replace('#include <lights_physical_pars_fragment>', transmission)
    }
  }
}

export function vegetationMaterial(tracker: ResourceTracker, map: THREE.DataTexture | null,
  uniforms: EdgeEcologyUniformsV3 | undefined, turfOnly: boolean) {
  const surface = {
    map, alphaTest: map ? botanicalCutoff : 0, side: map ? THREE.DoubleSide : THREE.FrontSide,
    transparent: false, depthWrite: true,
  }
  const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({
    ...surface, vertexColors: true, roughness: map ? .78 : turfOnly ? .90 : .88,
  }))
  if (!uniforms) return { material }
  const depth = tracker.trackMaterial(new THREE.MeshDepthMaterial({ ...surface, depthPacking: THREE.RGBADepthPacking }))
  depth.userData.ecologyShadowDepth = true
  animate(material, uniforms, !!map)
  animate(depth, uniforms, false)
  return { material, depth }
}
