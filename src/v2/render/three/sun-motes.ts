import * as THREE from 'three'

/** Dust moves in world space. Depth testing and the sun's current shadow map
 * keep it out of sight behind nearby objects and beneath solid roofs. */
export class SunMotes {
  private readonly uniforms = {
    box: { value: new THREE.Vector4() },
    floorY: { value: 0 }, time: { value: 0 }, wind: { value: new THREE.Vector2() },
    sunlight: { value: new THREE.Color() },
    sunDepth: { value: null as THREE.DepthTexture | null },
    worldToSun: { value: new THREE.Matrix4() },
  }
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>

  constructor(sun: THREE.DirectionalLight) {
    let seed = 1213
    const data = Float32Array.from({ length: 3 * 1500 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 4294967296
    })
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(data, 3))
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform vec4 box;
        uniform vec2 wind;
        uniform float floorY, time;
        uniform mat4 worldToSun;
        varying vec3 sunUV;
        varying float weight;
        void main() {
          float phase = time * 0.62 + position.x * 157.0;
          vec2 drift = wind * (time * (0.08 + 0.11 * position.y));
          vec2 p = box.xy + mod(position.xz * box.zw + drift + 0.16 * vec2(sin(phase), cos(phase)), box.zw);
          vec4 world = vec4(p.x, floorY + 0.14 + position.y * 4.7 + 0.19 * sin(phase * 1.3), p.y, 1.0);
          vec4 view = viewMatrix * world;
          sunUV = (worldToSun * world).xyz;
          weight = (0.53 + 0.46 * sin(phase)) * smoothstep(0.8, 3.0, -view.z) * (1.0 - smoothstep(14.0, 36.0, -view.z));
          gl_PointSize = clamp(44.0 / max(1.0, -view.z), 1.5, 7.0);
          gl_Position = projectionMatrix * view;
        }`,
      fragmentShader: /* glsl */ `
        uniform highp sampler2DShadow sunDepth;
        uniform vec3 sunlight;
        varying vec3 sunUV;
        varying float weight;
        void main() {
          float disc = 1.0 - smoothstep(0.06, 0.5, length(gl_PointCoord - 0.5));
          float lit = texture(sunDepth, sunUV);
          gl_FragColor = vec4(sunlight, disc * weight * lit);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    })
    this.points = new THREE.Points(geometry, material)
    this.points.name = 'sun-motes'
    Object.assign(this.points.userData, { sceneweaveDynamic: true, viewportOnly: true, exportExclude: true, ignorePlacement: true })
    this.points.raycast = () => {}
    this.points.frustumCulled = false
    this.points.onBeforeRender = renderer => {
      const depth = renderer.shadowMap.enabled && sun.castShadow ? sun.shadow.map?.depthTexture : null
      this.uniforms.sunDepth.value = depth?.compareFunction != null ? depth : null
      this.uniforms.worldToSun.value.copy(sun.shadow.matrix)
      this.uniforms.sunlight.value.copy(sun.color).multiplyScalar(this.uniforms.sunDepth.value ? sun.intensity * 0.63 : 0)
    }
  }

  update(bounds: THREE.Box3, datum: number, wind: THREE.Vector2, time: number, amount: number): void {
    const w = Math.max(1, bounds.max.x - bounds.min.x), h = Math.max(1, bounds.max.z - bounds.min.z)
    this.uniforms.box.value.set(bounds.min.x, bounds.min.z, w, h)
    this.uniforms.floorY.value = datum
    this.uniforms.wind.value.copy(wind)
    this.uniforms.time.value = time
    this.points.geometry.setDrawRange(0, Math.ceil(Math.min(1500, w * h * 1.6) * amount / 100))
  }

  dispose(): void {
    this.points.removeFromParent()
    this.points.geometry.dispose()
    this.points.material.dispose()
  }
}
