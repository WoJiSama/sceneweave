import * as THREE from 'three'
import type { WorldViewV2 } from '@sceneweave/core'
import { rainField } from '@sceneweave/terrain'
import type { ResourceTracker } from './resource-tracker.js'
import { enclosureShader, enclosureUniforms, setEnclosureUniforms } from './enclosure-uniforms.js'

const fragment = /* glsl */ `
  if (filmAmount > 0.0 && swExteriorAir(filmPoint + vec3(0.0, 0.002, 0.0))) {
    vec2 film = texture2D(rainAtlas, filmUV).rg * filmAmount;
    diffuseColor.rgb *= 1.0 - film.r * vec3(0.68, 0.60, 0.51);
    roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.13), min(1.0, film.g * 1.65));
  }
`

/** Attach only to outdoor ground, walkways and decks. Do not modify shared
 * pack sources or import a wet response into interior floors. */
export function outdoorFilm(view: WorldViewV2, terrain: THREE.Group, tracker: ResourceTracker, field?: ReturnType<typeof rainField>) {
  const b = view.boundsMm
  const region = new THREE.Vector4(b.x / 1000, b.y / 1000, 1000 / b.width, 1000 / b.height)
  const amount = { value: 0 }
  const volumes = setEnclosureUniforms(enclosureUniforms(), view.enclosures, view.environment.globalWaterLevelMm)
  // Install the branch before the first compile. A dry surface does not need
  // the exposure field or a texture, and the first raindrop changes uniforms only.
  const rainAtlas = { value: null as THREE.DataTexture | null }
  const seen = new Set<THREE.MeshStandardMaterial>()
  terrain.traverse(node => {
    if (!(node instanceof THREE.Mesh) || (!node.userData.naturalSurface &&
      !/^(?:terrain-ground|road-ribbon|road-soft-edges|bridge-deck-plank|bridge-end-ramp|ramp-wedge|stair-tread)$/.test(node.name))) return
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
      if (!(m instanceof THREE.MeshStandardMaterial) || seen.has(m)) continue
      seen.add(m)
      // The contact atlas can arrive after the rain hook. A frozen key lets
      // floors with and without the sampler2DArray share an incompatible
      // program. Only Three's default key reads the current compile hook.
      const original = m.onBeforeCompile, previousKey = m.customProgramCacheKey
      const base = previousKey === THREE.Material.prototype.customProgramCacheKey ? original.toString() : undefined
      m.customProgramCacheKey = () => (base ?? previousKey.call(m)) + '-rain'
      m.onBeforeCompile = (shader, renderer) => {
        original.call(m, shader, renderer)
        Object.assign(shader.uniforms, volumes, { rainAtlas, filmRegion: { value: region }, filmAmount: amount })
        shader.vertexShader = 'varying vec3 filmPoint; varying vec2 filmUV; uniform vec4 filmRegion;\n' + shader.vertexShader.replace(
          '#include <project_vertex>', `#include <project_vertex>
          filmPoint = (modelMatrix * vec4(transformed,1.)).xyz;
          filmUV = (filmPoint.xz - filmRegion.xy) * filmRegion.zw;`)
        shader.fragmentShader = enclosureShader + 'varying vec3 filmPoint; varying vec2 filmUV; uniform sampler2D rainAtlas; uniform float filmAmount;\n'
          + shader.fragmentShader.replace('#include <normal_fragment_begin>', fragment + '\n#include <normal_fragment_begin>')
      }
      m.needsUpdate = true
    }
  })
  let key = ''
  return (drying: number, sun: { x: number; y: number; z: number }, current = view) => {
    setEnclosureUniforms(volumes, current.enclosures, current.environment.globalWaterLevelMm)
    // A dry in-place sculpt keeps these materials. Recompute exposure from
    // the latest slopes when rain or drying is next enabled.
    if (view.floor.heightfield !== current.floor.heightfield) {
      view = current
      field = undefined
      key = ''
    }
    amount.value = drying >= 100 ? 0 : 1
    const next = drying === 0 ? 'wet' : [drying, sun.x, sun.y, sun.z].join('/')
    if (!amount.value || key === next) return
    key = next
    field ??= rainField(view)
    const pixels = field.update(drying, sun)
    if (!rainAtlas.value) {
      // Replacement surfaces can share the exposure field while each keeps
      // its own pixels until its first draw.
      const map = rainAtlas.value = tracker.trackTexture(new THREE.DataTexture(pixels.slice(), field.width, field.height))
      map.magFilter = map.minFilter = THREE.LinearFilter
      map.name = 'Rain exposure and sheen'
    } else (rainAtlas.value.image.data as Uint8Array).set(pixels)
    rainAtlas.value.needsUpdate = true
  }
}
