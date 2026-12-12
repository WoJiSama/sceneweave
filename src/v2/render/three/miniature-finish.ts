import { MathUtils, Vector4, type MeshStandardMaterial } from 'three'
import { tokenBaseFinishes, type TokenDesign } from '@sceneweave/core'
import { pigmentNoiseGLSL } from './miniature-paint.js'

type Surface = 'stone' | 'wood' | 'border' | 'metal' | 'decoration'
const finishPosition = 'varying vec3 vFinishMm;'
const finishFunctions = `
${finishPosition}
uniform vec4 miniatureFinish; // Strength, finish type, top radius in mm, wood grain angle.
uniform float miniatureBaseShape;
${pigmentNoiseGLSL.replaceAll('pigment', 'finish')}
float baseRimDistance(vec2 p, float r) {
  vec2 q = abs(p);
  if (miniatureBaseShape > 1.5) return .8660254 * r - max(q.x, .5 * q.x + .8660254 * q.y);
  if (miniatureBaseShape > .5) return min(r - max(q.x, q.y), (1.94 * r - q.x - q.y) * .7071068);
  return r - length(q);
}
`

function surfaceFinish(surface: Surface) {
  const metal = surface === 'metal'
  const wood = surface === 'wood'
  const rim = surface === 'decoration' ? '0.0' : surface === 'border' || metal
    ? 'smoothstep(-62.0, -4.0, vFinishMm.y)' : '1.0 - smoothstep(4.0, 58.0, baseRimDistance(vFinishMm.xz, miniatureFinish.z))'
  return `
    float finishHeight = 0.0;
    float finishRoughness = 1.0;
    float finishCoat = 0.0;
    if (miniatureFinish.x > 0.0) {
      float strength = miniatureFinish.x;
      vec3 point = vFinishMm / clamp(miniatureFinish.z / 740.0, .55, 1.65);
      vec3 grain = point;
      ${wood ? `
        float c = cos(miniatureFinish.w), s = sin(miniatureFinish.w);
        grain.xz = mat2(c, -s, s, c) * grain.xz;
        grain *= vec3(.24, 1.0, 1.45);
      ` : ''}
      float rim = ${rim};
      float wash = finishNoise(point * .0046 + vec3(2.6,4.1,8.9));
      float wear = finishNoise(grain * .015 + vec3(7.2,1.3,4.6));
      float fine = finishNoise(grain * .069 + vec3(3.7,9.0,1.2));
      float fineFilter = 1.0 - smoothstep(.36, 1.45, length(fwidth(grain * .069)));
      float mottle = .54 * wash + .36 * wear + .10 * fine;
      float recess = 1.0 - smoothstep(.29, .55, mottle);
      float chips = smoothstep(.55, .84, .36 * wear + .64 * fine + .20 * rim) * fineFilter;
      float striation = abs(finishNoise(grain * ${wood ? '.042' : '.032'} + vec3(5.0,2.0,6.0)) - .5);
      float fissures = (1.0 - smoothstep(.012, .047, striation)) * smoothstep(.32, .67, wear) * fineFilter;
      if (miniatureFinish.y < 1.5) {
        // Raised edges polish while dirt settles into recesses and scratches.
        float pale = .12 * smoothstep(.38, .73, mottle) + .31 * chips * (.30 + .70 * rim);
        diffuseColor.rgb *= 1.0 + strength * (.20 * (wear - .5) - .47 * recess - .27 * fissures);
        diffuseColor.rgb = mix(diffuseColor.rgb, ${wood ? 'vec3(.34,.223,.116)' : 'vec3(.32,.307,.265)'}, strength * pale);
        ${metal ? `
          float oxide = smoothstep(.41, .67, mottle + .07 * rim);
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(.10,.059,.035), vec3(.09,.19,.142), wear), strength * oxide * .81);
          finishCoat = strength * (.19 + .60 * oxide);
        ` : 'finishCoat = strength * (.11 + .36 * recess);'}
        finishRoughness = .96;
        finishHeight = strength * (1.6 * wear + .7 * fine * fineFilter - 1.2 * fissures - 1.4 * chips);
      } else if (miniatureFinish.y < 2.5) {
        float dust = smoothstep(.23, .66, mottle + .13 * rim);
        float grit = .82 + .24 * (fine - .5) * fineFilter;
        diffuseColor.rgb = mix(diffuseColor.rgb * (1.0 - .22 * strength * recess), vec3(.37,.286,.188) * grit, strength * dust * .78);
        finishRoughness = .99;
        finishCoat = strength * dust * .92;
        finishHeight = strength * (.9 * dust + .82 * fine * fineFilter);
      } else {
        float moss = smoothstep(.37, .68, mottle + .13 * rim);
        float damp = smoothstep(.23, .62, wash + .09 * rim);
        vec3 greens = mix(vec3(.052,.075,.027), vec3(.188,.218,.091), fine * fineFilter + .5 * (1.0 - fineFilter));
        diffuseColor.rgb = mix(diffuseColor.rgb * (1.0 - .52 * damp * strength), greens, strength * moss * .83);
        finishRoughness = mix(.40, .94, moss);
        finishCoat = strength * max(damp * .61, moss * .85);
        finishHeight = strength * moss * (2.6 + 1.8 * fine * fineFilter);
      }
    }`
}

/** Share a finish across the plate and its scenery. Changing strength only updates uniforms. */
export class MiniatureBaseFinish {
  private readonly uniforms = { miniatureFinish: { value: new Vector4() }, miniatureBaseShape: { value: 0 } }

  update(design: TokenDesign) {
    const finish = design.base === 'none' ? undefined : design.baseFinish
    this.uniforms.miniatureFinish.value.set((finish?.intensity ?? 0) / 100,
      finish ? tokenBaseFinishes.indexOf(finish.kind) + 1 : 0, design.footprintMm * .486,
      MathUtils.degToRad(design.baseStyle?.bearingDeg ?? 0))
    this.uniforms.miniatureBaseShape.value = design.base === 'hex' ? 2 : Number(design.base === 'square')
  }

  apply(material: MeshStandardMaterial, surface: Surface) {
    const compile = material.onBeforeCompile
    const key = material.customProgramCacheKey()
    material.customProgramCacheKey = () => key + '/base-finish/' + surface
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer)
      Object.assign(shader.uniforms, this.uniforms)
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + finishPosition)
        .replace('#include <displacementmap_vertex>', '#include <displacementmap_vertex>\nvFinishMm = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + finishFunctions)
        .replace('#include <alphahash_fragment>', '#include <alphahash_fragment>\n' + surfaceFinish(surface))
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, finishRoughness, finishCoat);')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - .72 * finishCoat;')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          if (miniatureFinish.x > 0.0) {
            vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
            vec3 rx = cross(dy, normal), ry = cross(normal, dx);
            float det = dot(dx, rx);
            if (abs(det) > .00001) normal = normalize(abs(det) * normal - sign(det) * (dFdx(finishHeight) * rx + dFdy(finishHeight) * ry));
          }`)
    }
    return material
  }
}
