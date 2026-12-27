import * as THREE from 'three'
import type { EnclosureV2, FluidLiquidV2, PackRenderRecipe, RenderFeatures } from '@sceneweave/core'
import type { FluidProfile } from '@sceneweave/terrain'
import type { ThreeThemePack } from './architecture.js'
import {
  fluidFragmentColor, fluidFragmentInputs, fluidFragmentNormal, fluidVertexInputs, fluidVertexSetup,
} from './fluid-surface-shader.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import { enclosureShader, enclosureUniforms, setEnclosureUniforms } from './enclosure-uniforms.js'
import { detailSamples } from './natural-samples.js'

export type FluidDebugView = 'surface' | 'depth' | 'flow' | 'speed' | 'obstacles' | 'normal'
const debugViews: readonly FluidDebugView[] = ['surface', 'depth', 'flow', 'speed', 'obstacles', 'normal']
const noiseTextures = new WeakMap<ResourceTracker, THREE.DataTexture>()
const mirrorMaterials = new WeakMap<THREE.Material, FluidMirror>()
let noiseData: Uint8Array | undefined

const fluidOceanShader = enclosureShader.replace(/\bsw/g, 'swFluid').replace(/\bSW_/g, 'SW_FLUID_')

interface FluidMirror {
  enabled: boolean
  readonly water: boolean
  readonly style: THREE.Vector2
  readonly texture: THREE.IUniform<THREE.Texture | null>
  readonly projection: THREE.IUniform<THREE.Matrix4>
  readonly viewport: THREE.IUniform<THREE.Vector4>
  readonly weight: THREE.IUniform<number>
}

export function fluidMirror(material: THREE.Material | THREE.Material[]) {
  return Array.isArray(material) ? undefined : mirrorMaterials.get(material)
}

export function shareFluidMirror(source: THREE.Material, variant: THREE.Material) {
  const mirror = mirrorMaterials.get(source)
  if (mirror) mirrorMaterials.set(variant, mirror)
}

export function configureFluidReflection(mesh: THREE.Mesh, recipe?: PackRenderRecipe['water']) {
  const mirror = fluidMirror(mesh.material)
  if (mirror?.water && recipe) mirror.style.set(THREE.MathUtils.clamp(recipe.reflection, 0, 1), Math.max(0, recipe.ripple))
}

interface FluidPalette {
  shallow: THREE.Color
  deep: THREE.Color
  foam: THREE.Color
}

export function fluidPalette(liquid: FluidLiquidV2, pack: ThreeThemePack): FluidPalette {
  const colors = liquid === 'coolant' ? ['#4aadd0', '#175194', '#8ae9f3']
    : liquid === 'lava' ? ['#fa5221', '#563131', '#ffb13f']
      : [pack.fluidStyle?.shallow ?? '#519e90', pack.fluidStyle?.deep ?? '#176585', pack.fluidStyle?.foam ?? '#e6f7fa']
  return { shallow: new THREE.Color(colors[0]), deep: new THREE.Color(colors[1]), foam: new THREE.Color(colors[2]) }
}

const tileSize = 256

export function sampleWaveNoise() {
  let seed = 5053
  const random = () => {
    seed = Math.imul(seed, 1664525) + 1013904223
    return (seed >>> 0) / 4294967296
  }
  const field = new Float32Array(tileSize * tileSize)
  const ease = (value: number) => value * value * (3 - 2 * value)
  for (const [period, amplitude] of [[8, 0.50], [16, 0.30], [32, 0.16], [64, 0.08], [128, 0.035]]) {
    const lattice = Float32Array.from({ length: period ** 2 }, () => random() * 2 - 1)
    const at = (x: number, y: number) => lattice[(y % period) * period + (x % period)]
    for (let y = 0; y < tileSize; y++) {
      const v = y / tileSize * period, j = Math.floor(v), w = ease(v - j)
      for (let x = 0; x < tileSize; x++) {
        const u = x / tileSize * period, i = Math.floor(u), t = ease(u - i)
        const a = THREE.MathUtils.lerp(at(i, j), at(i + 1, j), t)
        const b = THREE.MathUtils.lerp(at(i, j + 1), at(i + 1, j + 1), t)
        field[y * tileSize + x] += amplitude * THREE.MathUtils.lerp(a, b, w)
      }
    }
  }
  const bytes = new Uint8Array(tileSize * tileSize * 4)
  const height = (x: number, y: number) => field[((y + tileSize) % tileSize) * tileSize + (x + tileSize) % tileSize]
  const byte = (value: number) => Math.round(THREE.MathUtils.clamp(127.5 + 127.5 * value, 0, 255))
  for (let y = 0; y < tileSize; y++) {
    for (let x = 0; x < tileSize; x++) {
      const k = (y * tileSize + x) * 4
      bytes[k] = byte((height(x + 1, y) - height(x - 1, y)) * 5.1)
      bytes[k + 1] = byte((height(x, y + 1) - height(x, y - 1)) * 5.1)
      bytes[k + 2] = byte(height(x, y))
      bytes[k + 3] = 255
    }
  }
  return bytes
}

function waveTexture(tracker: ResourceTracker): THREE.DataTexture {
  const existing = noiseTextures.get(tracker)
  if (existing) return existing
  const waves = detailSamples?.waves
  noiseData ??= waves?.length === tileSize * tileSize * 4 ? waves : sampleWaveNoise()
  const texture = tracker.trackTexture(new THREE.DataTexture(noiseData, tileSize, tileSize))
  texture.name = 'fluid-wave-field'
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  noiseTextures.set(tracker, texture)
  return texture
}

export function createFluidRenderState() {
  const ocean = enclosureUniforms()
  let oceanEnclosures: readonly EnclosureV2[] | undefined
  let oceanLevel: number | undefined
  const oceanUniforms = Object.fromEntries(Object.entries(ocean).map(([name, uniform]) =>
    [name.replace(/^sw/, 'swFluid'), uniform]))
  const phaseSets = new Map<number, Map<boolean, { value: THREE.Vector4[] }>>()
  const uniforms = {
    fluidToWorld: { value: new THREE.Matrix4() },
    fluidProject: { value: new THREE.Matrix4() },
    fluidBreezeTime: { value: 0 },
    fluidSceneColor: { value: null as THREE.Texture | null },
    fluidSceneDepth: { value: null as THREE.DepthTexture | null },
    fluidRefraction: { value: 0 },
    fluidDebug: { value: 0 },
    fluidShowDecoration: { value: 1 },
    fluidSkyTop: { value: new THREE.Color('#7393b7') },
    fluidSkyHorizon: { value: new THREE.Color('#d0d6d9') },
    fluidWind: { value: new THREE.Vector3() },
    fluidShelter: { value: null as THREE.DataTexture | null },
    fluidRegion: { value: new THREE.Vector4() },
    fluidRainPhase: { value: -1 },
    fluidRipplePhase: { value: 0 },
  }
  return {
    uniforms, oceanUniforms,
    setOcean(items?: readonly EnclosureV2[], levelMm?: number) {
      const enclosures = levelMm === undefined || !items?.length ? undefined : items
      if (oceanEnclosures === enclosures && oceanLevel === levelMm) return
      oceanEnclosures = enclosures
      oceanLevel = levelMm
      setEnclosureUniforms(ocean, enclosures, levelMm)
    },
    phasesFor(scale: number, coolant: boolean) {
      if (!phaseSets.has(scale)) phaseSets.set(scale, new Map())
      const variants = phaseSets.get(scale)!
      if (!variants.has(coolant)) variants.set(coolant, { value: Array.from({ length: 6 }, () => new THREE.Vector4()) })
      return variants.get(coolant)!
    },
    animate(seconds: number, rain = false) {
      const time = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
      uniforms.fluidBreezeTime.value = time % (Math.PI * 200)
      uniforms.fluidRainPhase.value = rain ? (time * 0.93) % 1 : -1
      uniforms.fluidRipplePhase.value = (time * 0.22) % 1
      for (const [scale, variants] of phaseSets) {
        for (const [coolant, { value: phases }] of variants) {
          const sx = coolant ? 0.25 : 0.355, sy = coolant ? 0.29 : 0.81
          for (let i = 0; i < phases.length; i++) {
            const still = i === 5
            const speed = still ? 0 : 0.20 * 1.55 ** i * scale
            const across = still ? 0.017 : 0
            const u = -speed * 0.68, v = (coolant ? 0.035 : 0.023) + across
            // Wrap each frequency in its own repeatable texture space to retain precision after long sessions.
            phases[i].set(still ? 0 : (-speed * sx * time) % 1, (across * sy * time) % 1,
              ((u * 0.89 - v * 0.18) * time) % 1, ((u * 0.13 + v * 1.21) * time) % 1)
          }
        }
      }
    },
    setRefraction(target?: THREE.WebGLRenderTarget, weight = 1) {
      uniforms.fluidSceneColor.value = target?.depthTexture ? target.texture : null
      uniforms.fluidSceneDepth.value = target?.depthTexture ?? null
      uniforms.fluidRefraction.value = target?.depthTexture ? weight : 0
    },
    setSky(top: THREE.Color, horizon: THREE.Color, wind?: THREE.Vector2, atlas?: import('./environment-atlas.js').EnvironmentAtlas) {
      uniforms.fluidShelter.value = atlas?.texture ?? null
      if (atlas) uniforms.fluidRegion.value.copy(atlas.region)
      uniforms.fluidSkyTop.value.copy(top)
      uniforms.fluidSkyHorizon.value.copy(horizon)
      uniforms.fluidWind.value.set(wind?.x ?? 0, wind?.y ?? 0, wind ? wind.length() - 1 : 0)
    },
    setDebug(view: FluidDebugView) { uniforms.fluidDebug.value = Math.max(0, debugViews.indexOf(view)) },
    setDecorations(visible: boolean) { uniforms.fluidShowDecoration.value = visible ? 1 : 0 },
  }
}

export type FluidRenderState = ReturnType<typeof createFluidRenderState>

export function setUpFluidSurface(
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>, profile: FluidProfile, palette: FluidPalette,
  quality: ThreeQuality, tracker: ResourceTracker, renderState: FluidRenderState,
) {
  const { liquid, opacity, ripple, glint, foam, speedMmPerSec } = profile.settings
  const material = mesh.material
  const canRefract = liquid !== 'lava' && opacity < 0.995
  let refractive = false
  let reflect = false
  const velocity = profile.hasReliableFlow ? Math.max(0.001, speedMmPerSec / 950) : 1
  const mirror: FluidMirror = {
    enabled: false, water: liquid === 'water', style: new THREE.Vector2(-1, 0),
    texture: { value: null }, projection: { value: new THREE.Matrix4() }, weight: { value: 0 },
    viewport: { value: new THREE.Vector4(0, 0, 1, 1) },
  }
  mirrorMaterials.set(material, mirror)
  const uniforms = {
    ...renderState.uniforms,
    ...renderState.oceanUniforms,
    fluidPhases: renderState.phasesFor(velocity, liquid === 'coolant'),
    fluidBandScale: { value: velocity },
    fluidNoise: { value: waveTexture(tracker) },
    fluidLiquid: { value: liquid === 'lava' ? 2 : liquid === 'coolant' ? 1 : 0 },
    fluidResponse: { value: new THREE.Vector3(ripple * 1.63, glint * (liquid === 'coolant' ? 0.87 : 1.55), liquid === 'water' ? foam * 1.48 : 0) },
    fluidShallow: { value: palette.shallow },
    fluidDeep: { value: palette.deep },
    fluidFoamColor: { value: palette.foam },
    fluidMirrorStyle: { value: mirror.style },
    fluidMirrorMap: mirror.texture,
    fluidMirrorProject: mirror.projection,
    fluidMirrorViewport: mirror.viewport,
    fluidMirrorWeight: mirror.weight,
  }
  const vertexCode = '#include <common>' + '\n' + fluidVertexInputs
  material.customProgramCacheKey = () => `sceneweave-fluid-${+refractive}-${+reflect}-${+water}`
  const water = liquid === 'water'
  let optics: RenderFeatures['waterOptics'] | undefined
  function setOptics(mode: RenderFeatures['waterOptics']) {
    if (optics === mode) return
    optics = mode
    refractive = mode !== 'flat' && canRefract
    mirror.enabled = reflect = mode === 'full' && water
    if (!reflect) {
      mirror.texture.value = null
      mirror.weight.value = 0
    }
    mesh.userData.refractive = refractive
    material.needsUpdate = true
  }
  setOptics(quality === 'high' ? 'full' : 'flat')
  material.onBeforeCompile = shader => {
    const fragmentCode = (refractive ? '#define SW_FLUID_REFRACTION\n' : '') +
      (reflect ? '#define SW_FLUID_REFLECTION\n' : '') + '#include <common>\n' + fluidFragmentInputs +
      (water ? fluidOceanShader : '')
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader.replace('#include <common>', vertexCode)
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + fluidVertexSetup)
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', fragmentCode)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' +
        (water ? 'if (swFluidOcean.x > .5 && vFluidWorld.y < swFluidOcean.y + .001 && !swFluidSheltered(vFluidWorld)) discard;' : '') +
        fluidFragmentNormal)
      .replace('#include <opaque_fragment>', fluidFragmentColor + '\n#include <opaque_fragment>')
  }
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    if (refractive && uniforms.fluidRefraction.value) {
      uniforms.fluidToWorld.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse)
      uniforms.fluidProject.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    }
  }
  return { setOptics, get refractive() { return refractive }, get reflect() { return reflect } }
}
