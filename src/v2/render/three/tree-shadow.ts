import * as THREE from 'three'
import { environmentSampler } from './environment-atlas.js'

/** Carve small gaps in the sun depth pass only. Project onto a common
 * plane so overlapping leaf clusters don't close each other's gaps. */
export class TreeShadowDepth extends THREE.MeshDepthMaterial {
  private readonly mapRegion = { value: new THREE.Vector4() }
  private readonly shelter = { value: null as THREE.DataTexture | null }
  private readonly coverage = { value: 1 }
  private readonly slope = { value: new THREE.Vector2() }
  private readonly flutter = { value: new THREE.Vector2() }
  constructor() {
    super({ depthPacking: THREE.RGBADepthPacking })
    this.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, { canopyRegion: this.mapRegion, canopyShelter: this.shelter, leafCoverage: this.coverage, leafSlope: this.slope, leafDrift: this.flutter })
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
          p -= leafDrift * breeze * (0.4 + leafNoise(p * 1.9));
          float n = mix(leafNoise(p * 4.6), leafNoise(p * 11.3), 0.36);
          if (n > 0.13 + 0.74 * leafCoverage) discard;
        }
      `)
    }
  }

  update(density: number, sun: THREE.Vector3, wind: THREE.Vector2, sway: number, seconds: number,
    atlas?: import('./environment-atlas.js').EnvironmentAtlas) {
    this.shelter.value = atlas?.texture ?? null
    if (atlas) this.mapRegion.value.copy(atlas.region)
    this.coverage.value = density / 100
    this.slope.value.set(sun.x, sun.z).multiplyScalar(1 / Math.max(0.04, sun.y))
    this.flutter.value.copy(wind).multiplyScalar(0.00062 * sway * (Math.sin(seconds * 2.1) + 0.4 * Math.sin(seconds * 3.7)))
  }

  attach(node: THREE.Object3D) {
    let separate = false
    node.traverse(part => { if (part.userData.windCrown === true) separate = true })
    node.traverse(part => {
      if (part instanceof THREE.Mesh && part.castShadow && !part.customDepthMaterial && !part.userData.groundDecal
        && (!separate || part.userData.windCrown)) part.customDepthMaterial = this
    })
  }
}
