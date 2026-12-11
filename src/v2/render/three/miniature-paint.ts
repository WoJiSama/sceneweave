import { Color, MeshStandardMaterial } from 'three'
import type { TokenPaint } from '@sceneweave/core'

// Pigment lives in the undeformed surface coordinates. It follows joints and keeps the same
// physical grain size on a small tooth, a stretched sleeve and the ground beneath the figure.
const paintNoise = `
varying vec3 vPigmentMm;
float pigmentHash(vec3 p) {
  p = fract(p * vec3(.1031, .1030, .0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float pigmentNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(pigmentHash(i), pigmentHash(i + vec3(1,0,0)), f.x),
                 mix(pigmentHash(i + vec3(0,1,0)), pigmentHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(pigmentHash(i + vec3(0,0,1)), pigmentHash(i + vec3(1,0,1)), f.x),
                 mix(pigmentHash(i + vec3(0,1,1)), pigmentHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}`

export function miniaturePaint(region: TokenPaint, color: string, vertexColors = true, trim?: string, plate = false) {
  const metallic = region === 'metal' || region === 'gold'
  const material = new MeshStandardMaterial({ color, vertexColors, metalness: metallic ? 0.52 : 0,
    roughness: metallic ? 0.56 : region === 'eye' ? 0.46 : 0.89 })
  const grain = region === 'wood' ? 'vec3(2.9,.23,2.9)' : region === 'cloth' ? 'vec3(1.45,.73,1.3)' : 'vec3(1.0)'
  const amount = metallic || region === 'stone' ? '0.28' : region === 'eye' || region === 'ink' ? '0.06' : '0.17'
  const relief = region === 'stone' ? '1.8' : region === 'eye' ? '0.08' : '0.66'
  material.customProgramCacheKey = () => 'miniature-brush-' + region + (trim ? '-trim' : '') + (plate ? '-plate' : '')
  material.onBeforeCompile = shader => {
    if (plate) {
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vPlate;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvPlate = uv;')
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vPlate;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          float rim = min(min(vPlate.x, 1.0 - vPlate.x) * 2.0, vPlate.y);
          float band = vPlate.y + .19 * pow(abs(2.0 * vPlate.x - 1.0), 1.5) + .11 * wash;
          float layers = smoothstep(.66, .94, cos(53.0 * band)) * (1.0 - smoothstep(.05,.49,rim));
          float worn = (1.0 - smoothstep(.012, .061, rim + .064 * (grain - .5)));
          float mineral = smoothstep(.50,.80,wash * .52 + grain * .48);
          diffuseColor.rgb *= .73 + .50 * wash;
          float seam = abs(2.0 * pigmentNoise(pigmentP * .72 + vec3(4.2,1.8,3.6)) - 1.0);
          diffuseColor.rgb *= 1.0 - .23 * (1.0 - smoothstep(.013,.067,seam)) * smoothstep(.30,.68,grain);
          diffuseColor.rgb += vec3(.10,.074,.040) * (.22 * mineral + .33 * layers * smoothstep(.26,.68,grain) + .94 * worn);`)
    }
    if (trim) {
      shader.uniforms.trimColor = { value: new Color(trim) }
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vFabric;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n vFabric = uv;')
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vFabric; uniform vec3 trimColor;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          float chevron = abs(fract(vFabric.x * 22.0) - .5) * .09 + .058;
          float line = min(abs(vFabric.y - .033) - .009, abs(vFabric.y - .13) - .006);
          line = min(line, abs(vFabric.y - chevron) - .011);
          float aa = max(.002, fwidth(vFabric.y) + .09 * fwidth(vFabric.x * 22.0));
          float thread = 1.0 - smoothstep(-aa, aa, line);
          diffuseColor.rgb = mix(diffuseColor.rgb, trimColor, thread * .77);`)
    }
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPigmentMm;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_SKINNING
          vPigmentMm = position;
        #else
          vPigmentMm = position * vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
        #endif`)
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\n' + paintNoise)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 pigmentP = vPigmentMm * .021 * ${grain};
        float wash = pigmentNoise(pigmentP * .47 + vec3(3.1,1.7,5.6));
        float grain = pigmentNoise(pigmentP * 2.8);
        float grainFilter = 1.0 - smoothstep(.22, 1.1, length(fwidth(pigmentP)));
        float speck = (grain - .5) * grainFilter;
        float pigment = (wash - .5) * 1.65 + speck * .9;
        diffuseColor.rgb *= 1.0 + ${amount} * pigment;
        diffuseColor.rgb += vec3(.062,.053,.041) * max(0.0, pigment - .27) * ${amount};`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        vec3 dpX = dFdx(-vViewPosition), dpY = dFdy(-vViewPosition);
        vec3 rX = cross(dpY,normal), rY = cross(normal,dpX);
        float det = dot(dpX,rX);
        float height = ${relief} * (wash + speck);
        if (abs(det) > .00001) normal = normalize(abs(det)*normal - sign(det)*(dFdx(height)*rX + dFdy(height)*rY));`)
  }
  return material
}
