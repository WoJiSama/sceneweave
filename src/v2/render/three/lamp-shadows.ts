import * as THREE from 'three'
import type { WorldViewV2 } from '@sceneweave/core'
import { lightReach } from '@sceneweave/terrain'
import type { ResourceTracker } from './resource-tracker.js'

const width = 256, rows = 24
const ordinary = new WeakMap<THREE.Material, [THREE.Material['onBeforeCompile'], THREE.Material['customProgramCacheKey']]>()
export function plainLampShader(material: THREE.Material) {
  const hooks = ordinary.get(material) ?? [THREE.Material.prototype.onBeforeCompile, THREE.Material.prototype.customProgramCacheKey]
  return hooks[0] === material.onBeforeCompile && hooks[1] === material.customProgramCacheKey
}

// Point lights in the viewport share a radial depth atlas. Distances are in
// metres, one row per live light, independent of the perspective camera.
const shader = THREE.ShaderChunk.lights_fragment_begin.replace(
  'getPointLightInfo( pointLight, geometryPosition, directLight );', /* glsl */ `
    getPointLightInfo( pointLight, geometryPosition, directLight );
    if (directLight.visible && UNROLLED_LOOP_INDEX < ${rows}) {
      vec2 lampDelta = ((geometryPosition - pointLight.position) * mat3(viewMatrix)).xz;
      float lampAngle = atan(lampDelta.y, lampDelta.x + 0.00001) * 0.15915494;
      float lampLimit = texture2D(lampDepth, vec2(lampAngle + 0.5 / ${width}.0,
        (float(UNROLLED_LOOP_INDEX) + 0.5) / ${rows}.0)).r;
      directLight.color *= 1.0 - smoothstep(lampLimit - 0.04, lampLimit + 0.04, length(lampDelta));
    }
  `)

export class LampShadows {
  private readonly reach: ReturnType<typeof lightReach>
  private readonly keys: string[] = []
  private readonly bytes = new Float32Array(width * rows).fill(10000)
  private readonly atlas = new THREE.DataTexture(this.bytes, width, rows, THREE.RedFormat, THREE.FloatType)
  private readonly installed = new WeakSet<THREE.Material>()

  constructor(view: WorldViewV2, tracker: ResourceTracker) {
    this.reach = lightReach(view)
    this.atlas.wrapS = THREE.RepeatWrapping
    this.atlas.needsUpdate = true
    tracker.trackTexture(this.atlas)
  }

  attach(root: THREE.Object3D) {
    root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return
      for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
        if (!(m instanceof THREE.MeshStandardMaterial) || this.installed.has(m)) continue
        const original = m.onBeforeCompile, key = m.customProgramCacheKey()
        const plain = plainLampShader(m)
        m.customProgramCacheKey = () => key + '-lamps'
        m.onBeforeCompile = (program, renderer) => {
          original.call(m, program, renderer)
          program.uniforms.lampDepth = { value: this.atlas }
          program.fragmentShader = 'uniform highp sampler2D lampDepth;\n' + program.fragmentShader
            .replace('#include <lights_fragment_begin>', shader)
        }
        if (plain) ordinary.set(m, [m.onBeforeCompile, m.customProgramCacheKey])
        this.installed.add(m)
        m.needsUpdate = true
      }
    })
  }

  update(i: number, light: THREE.PointLight) {
    const x = Math.round(light.position.x * 1000), y = Math.round(light.position.z * 1000)
    const radius = (light.distance || 200) * 1000
    const key = [x, y, radius].join('/')
    if (this.keys[i] === key) return
    this.keys[i] = key
    const values = this.reach({ x, y }, radius, width)
    for (let j = 0; j < width; j++) this.bytes[i * width + j] = values[j] / 1000
    this.atlas.needsUpdate = true
  }
}
