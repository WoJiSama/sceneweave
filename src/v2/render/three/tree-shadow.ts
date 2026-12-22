import * as THREE from 'three'
import { environmentSampler } from './environment-atlas.js'
import { isWindCrown } from './wind-field.js'
import { enclosureShader, enclosureUniforms, setEnclosureUniforms } from './enclosure-uniforms.js'

/** Carve small gaps in the sun depth pass only. Project onto a common
 * plane so overlapping leaf clusters don't close each other's gaps. */
export class TreeShadowDepth extends THREE.MeshDepthMaterial {
  private readonly shelterVolumes = enclosureUniforms()
  private readonly mapRegion = { value: new THREE.Vector4() }
  private readonly shelter = { value: null as THREE.DataTexture | null }
  private readonly coverage = { value: 1 }
  private readonly slope = { value: new THREE.Vector2() }
  private readonly flutter = { value: new THREE.Vector2() }
  private readonly variants = new Map<string, TreeShadowDepth>()

  constructor(source?: TreeShadowDepth) {
    super({ depthPacking: THREE.RGBADepthPacking })
    const state = source ?? this
    this.overview = state
    this.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, state.shelterVolumes, { canopyRegion: state.mapRegion, canopyShelter: state.shelter,
        leafCoverage: state.coverage, leafSlope: state.slope, leafDrift: state.flutter })
      shader.vertexShader = 'varying vec3 canopyWorld;\n' + shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        vec4 canopyPoint = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          canopyPoint = instanceMatrix * canopyPoint;
        #endif
        canopyWorld = (modelMatrix * canopyPoint).xyz;
      `)
      shader.fragmentShader = `
        ${environmentSampler}
        ${enclosureShader}
        varying vec3 canopyWorld;
        uniform vec2 leafSlope, leafDrift;
        uniform float leafCoverage;
        uniform vec4 canopyRegion;
        uniform sampler2D canopyShelter;
        float leafHash(vec2 p) {
          vec3 q = fract(p.xyx * vec3(0.1031,0.11369,0.13787));
          q += dot(q, q.yzx + 19.19);
          return fract((q.x + q.y) * q.z);
        }
        float leafNoise(vec2 p) {
          vec2 cell = floor(p), r = fract(p);
          r = r*r*(3.0 - 2.0*r);
          return mix(mix(leafHash(cell), leafHash(cell+vec2(1,0)),r.x),
                     mix(leafHash(cell+vec2(0,1)),leafHash(cell+vec2(1)),r.x), r.y);
        }
      ` + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
        #include <clipping_planes_fragment>
        if (leafCoverage <= 0.0) discard;
        if (leafCoverage < 1.0) {
          vec2 p = canopyWorld.xz - canopyWorld.y * leafSlope;
          float breeze = 1.0 - paintedEnvironment(canopyShelter, canopyRegion, canopyWorld.xz).g;
          if (!swExteriorAir(canopyWorld)) breeze = 0.0;
          p -= leafDrift * breeze * (0.4 + leafNoise(p * 1.9));
          float n = mix(leafNoise(p * 4.6), leafNoise(p * 11.3), 0.36);
          if (n > 0.13 + 0.74 * leafCoverage) discard;
        }
      `)
    }
  }

  // Three copies alphaTest from the colour pass to the depth material for
  // every draw. Alternating opaque trunks and cutout leaves on the same
  // material would invalidate its program hundreds of times per frame.
  private depthFor(material: THREE.MeshStandardMaterial | THREE.Material[]) {
    if (Array.isArray(material) || (!material.map && !material.alphaMap && !material.alphaTest && !material.alphaToCoverage)) return this
    const key = [material.map?.id, material.alphaMap?.id, material.alphaTest, material.alphaToCoverage,
      material.shadowSide ?? material.side].join('/')
    let depth = this.variants.get(key)
    if (!depth) {
      if (this.variants.size >= 64) return this
      depth = new TreeShadowDepth(this)
      this.variants.set(key, depth)
    }
    return depth
  }

  /** An untextured overview proxy must not change a cutout program. */
  readonly overview: TreeShadowDepth

  /** Queue both sparse and instanced tree programs before the first shadow
   * draw. WebGLRenderer.compile only looks at the colour material, so supply
   * the depth material with the same PCF settings as the shadow pass. */
  compileSamples(tree: THREE.Object3D) {
    const color = new THREE.Group(), shadow = new THREE.Group()
    const seen = new Set<TreeShadowDepth>()
    tree.traverse(node => {
      const depth = node.customDepthMaterial
      if (!(node instanceof THREE.Mesh) || !(depth instanceof TreeShadowDepth) || seen.has(depth) || seen.size >= 2 ||
          !(node.material instanceof THREE.MeshStandardMaterial) || !node.material.map) return
      seen.add(depth)
      const m = node.material
      depth.map = m.map
      depth.alphaMap = m.alphaMap
      depth.alphaTest = m.alphaToCoverage ? 0.5 : m.alphaTest
      depth.side = m.shadowSide ?? (m.side === THREE.DoubleSide ? m.side : m.side === THREE.FrontSide ? THREE.BackSide : THREE.FrontSide)
      color.add(new THREE.Mesh(node.geometry, m), new THREE.InstancedMesh(node.geometry, m, 1))
      shadow.add(new THREE.Mesh(node.geometry, depth), new THREE.InstancedMesh(node.geometry, depth, 1))
    })
    return [color, shadow]
  }

  override dispose() {
    for (const depth of this.variants.values()) depth.dispose()
    this.variants.clear()
    super.dispose()
  }

  update(density: number, sun: THREE.Vector3, wind: THREE.Vector2, sway: number, seconds: number,
    atlas?: import('./environment-atlas.js').EnvironmentAtlas, items?: readonly import('@sceneweave/core').EnclosureV2[], levelMm?: number) {
    setEnclosureUniforms(this.shelterVolumes, items, levelMm)
    this.shelter.value = atlas?.texture ?? null
    if (atlas) this.mapRegion.value.copy(atlas.region)
    this.coverage.value = density / 100
    this.slope.value.set(sun.x, sun.z).multiplyScalar(1 / Math.max(0.04, sun.y))
    this.flutter.value.copy(wind).multiplyScalar(0.00062 * sway * (Math.sin(seconds * 2.1) + 0.4 * Math.sin(seconds * 3.7)))
  }

  attach(node: THREE.Object3D) {
    let separate = false
    node.traverse(part => { if (isWindCrown(part)) separate = true })
    node.traverse(part => {
      if (part instanceof THREE.Mesh && part.castShadow && !part.customDepthMaterial && !part.userData.groundDecal
        && (!separate || isWindCrown(part))) part.customDepthMaterial = this.depthFor(part.material)
    })
  }
}
