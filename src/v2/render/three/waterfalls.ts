import * as THREE from 'three'
import type { DerivedFallV2, WorldViewV2 } from '@sceneweave/core'
import { addMesh, footprintRing, meshGeometry, surfaceGeometry } from './architecture.js'
import { fluidPalette } from './fluid-material.js'
import type { PackResolver } from './pack-context.js'
import type { ResourceTracker } from './resource-tracker.js'

const noiseShader = /* glsl */ `
float swFallHash(vec2 p) {
  p = fract(p * vec2(.1031, .11369));
  p += dot(p, p.yx + 19.19);
  return fract(p.x * p.y);
}
float swFallNoise(vec2 p) {
  vec2 f = fract(p), i = floor(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(swFallHash(i), swFallHash(i + vec2(1, 0)), f.x),
    mix(swFallHash(i + vec2(0, 1)), swFallHash(i + vec2(1, 1)), f.x), f.y);
}
`

const sheetShader = /* glsl */ `
  float down = vFallUV.y * 2.6 - swFallClock * 2.8;
  float drift = swFallNoise(vec2(vFallUV.x * 3.8, down * .8));
  float ribbon = swFallNoise(vec2(vFallUV.x * 36.0 + drift * 2.3, down * .65));
  float threads = swFallNoise(vec2(vFallUV.x * 73.0 + drift * 3.0, down * 1.6));
  float crest = (1.0 - smoothstep(.025, .19, vFallUV.y)) * (.17 + drift * .23);
  float spill = smoothstep(.58, 1.0, vFallUV.y) * (.13 + threads * .34);
  float glint = smoothstep(.44, .89, ribbon * .75 + threads * .25) * (.23 + drift * .48);
  diffuseColor.rgb = mix(diffuseColor.rgb * (.86 + .20 * drift), swFallFoam, max(glint, crest + spill));
`

const foamShader = /* glsl */ `
  vec2 flow = vFallWorld - swFallDownstream * (swFallClock * .47);
  float turbulence = swFallNoise(flow * 13.0);
  float bubbles = swFallNoise(flow * 34.0 + vec2(turbulence * 1.2, -turbulence * .7));
  float flecks = swFallNoise(flow * 61.0 + swFallClock * .37);
  float droplets = smoothstep(.38, .81, bubbles * .62 + flecks * .38);
  diffuseColor.a *= (.23 + droplets * (.55 + turbulence * .54));
`

function fallingMaterial(color: THREE.Color, foam: THREE.Color, clock: THREE.IUniform<number>,
  tracker: ResourceTracker, layer?: { map: THREE.DataTexture; downstream: THREE.Vector2 }) {
  const material = tracker.trackMaterial(new THREE.MeshStandardMaterial({
    color, roughness: layer ? .59 : .29, metalness: 0, transparent: true, opacity: layer ? .92 : .88,
    side: layer ? THREE.FrontSide : THREE.DoubleSide, depthWrite: !layer, map: layer?.map ?? null, vertexColors: !layer,
  }))
  material.customProgramCacheKey = () => layer ? 'waterfall-foam' : 'waterfall-sheet'
  material.onBeforeCompile = shader => {
    shader.uniforms.swFallClock = clock
    shader.uniforms.swFallFoam = { value: foam }
    if (layer) shader.uniforms.swFallDownstream = { value: layer.downstream }
    const varyings = 'varying vec2 vFallUV; varying vec2 vFallWorld;\n'
    shader.vertexShader = varyings + shader.vertexShader.replace(
      '#include <uv_vertex>', '#include <uv_vertex>\nvFallUV = uv; vFallWorld = position.xz;')
    shader.fragmentShader = varyings + 'uniform float swFallClock; uniform vec3 swFallFoam; uniform vec2 swFallDownstream;\n'
      + noiseShader + shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n' + (layer ? foamShader : sheetShader))
  }
  return material
}

type Point3 = [number, number, number]
type Point2 = [number, number]

function noise(x: number, y: number) {
  const ix = Math.floor(x), iy = Math.floor(y)
  const hash = (a: number, b: number) => {
    const bits = Math.imul(a, 0x1f123bb5) ^ Math.imul(b, 0x5f356495)
    return ((Math.imul(bits ^ (bits >>> 15), 0x2c1b3c6d) >>> 0) / 0x100000000)
  }
  const u = THREE.MathUtils.smoothstep(x - ix, 0, 1), v = THREE.MathUtils.smoothstep(y - iy, 0, 1)
  const lerp = THREE.MathUtils.lerp
  return lerp(lerp(hash(ix, iy), hash(ix + 1, iy), u), lerp(hash(ix, iy + 1), hash(ix + 1, iy + 1), u), v)
}

function foamLayer(fall: DerivedFallV2, polygon: DerivedFallV2['foamPolygons'][number], tracker: ResourceTracker) {
  const rings = [footprintRing(polygon.outerMm), ...polygon.holesMm.map(footprintRing)]
  const geometry = surfaceGeometry(rings, fall.bottomElevationMm / 1000 + .011)
  geometry.computeBoundingBox()
  const { min, max } = geometry.boundingBox!
  const spanX = max.x - min.x, spanZ = max.z - min.z
  if (!(spanX > 0 && spanZ > 0)) { geometry.dispose(); return }
  const width = Math.min(192, Math.max(8, Math.ceil(spanX * 40)))
  const height = Math.min(192, Math.max(8, Math.ceil(spanZ * 40)))
  const stepX = spanX / width, stepZ = spanZ / height
  const edge = new Float32Array(width * height).fill(.2)
  const impact = new Float32Array(width * height).fill(fall.foamWidthMm / 1000)
  const trace = (distance: Float32Array, a: Point2, b: Point2, reach: number) => {
    const dx = b[0] - a[0], dz = b[1] - a[1], lengthSq = dx * dx + dz * dz
    if (!lengthSq) return
    const left = Math.max(0, Math.floor((Math.min(a[0], b[0]) - reach - min.x) / stepX))
    const right = Math.min(width - 1, Math.ceil((Math.max(a[0], b[0]) + reach - min.x) / stepX))
    const top = Math.max(0, Math.floor((Math.min(a[1], b[1]) - reach - min.z) / stepZ))
    const bottom = Math.min(height - 1, Math.ceil((Math.max(a[1], b[1]) + reach - min.z) / stepZ))
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const fromX = min.x + (x + .5) * stepX - a[0], fromZ = min.z + (y + .5) * stepZ - a[1]
      const t = THREE.MathUtils.clamp((fromX * dx + fromZ * dz) / lengthSq, 0, 1)
      const i = y * width + x
      distance[i] = Math.min(distance[i], Math.hypot(fromX - t * dx, fromZ - t * dz))
    }
  }
  for (const ring of rings) for (const [i, point] of ring.entries()) trace(edge, point, ring[(i + 1) % ring.length], .2)
  const lip = fall.pointsMm.map(({ x, y }): Point2 => [x / 1000, y / 1000])
  const reach = fall.foamWidthMm / 1000
  for (let i = 1; i < lip.length; i++) trace(impact, lip[i - 1], lip[i], reach)

  // Bake the soft outline and a still foam pattern into the ordinary base map for GLB.
  const texels = new Uint8Array(width * height * 4)
  texels.fill(255)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, px = min.x + (x + .5) * stepX, pz = min.z + (y + .5) * stepZ
    const drift = noise(px * 8.1, pz * 8.1)
    const patch = noise(px * 4.7 + drift * .65, pz * 4.7)
    const flecks = noise(px * 34.9 + drift * 1.9, pz * 34.9)
    const border = THREE.MathUtils.smoothstep(edge[i], .013, Math.min(.14, reach * .38) * (.63 + drift * .75))
    const wash = 1 - THREE.MathUtils.smoothstep(impact[i], reach * .16, reach * (.56 + patch * .44))
    const patches = .24 + .76 * THREE.MathUtils.smoothstep(patch, .23, .77)
    const grains = .30 + .70 * THREE.MathUtils.smoothstep(flecks, .32, .78)
    const coverage = border * (.08 + .92 * wash) * Math.max(patches * grains, grains * .25)
    texels[i * 4 + 3] = Math.round(coverage * 255)
  }
  const map = tracker.trackTexture(new THREE.DataTexture(texels, width, height))
  map.name = 'waterfall-foam-coverage'
  map.minFilter = map.magFilter = THREE.LinearFilter
  map.needsUpdate = true
  const positions = geometry.getAttribute('position'), uv = geometry.getAttribute('uv')
  for (let i = 0; i < positions.count; i++) uv.setXY(i, (positions.getX(i) - min.x) / spanX, (positions.getZ(i) - min.z) / spanZ)
  return { geometry, map, downstream: new THREE.Vector2(fall.downstreamUnit.x, fall.downstreamUnit.y) }
}

function* curtainGeometries(fall: DerivedFallV2) {
  let distance = 0, packet = 0
  let positions: number[] = [], uv: number[] = [], indices: number[] = [], color: number[] = []
  const top = fall.topElevationMm / 1000, bottom = fall.bottomElevationMm / 1000
  const height = top - bottom
  const widths = [0, .22, .60, 1]
  const emit = () => meshGeometry(positions, uv, indices).setAttribute('color', new THREE.Float32BufferAttribute(color, 3))
  for (const [i, start] of fall.pointsMm.slice(0, -1).entries()) {
    const end = fall.pointsMm[i + 1]
    const dx = (end.x - start.x) / 1000, dz = (end.y - start.y) / 1000, length = Math.hypot(dx, dz)
    if (!length) continue
    const middle = Math.min(.10, height * .11)
    const steps = Math.ceil(length / .13)
    const offset = (t: number, side: number): Point3 => [
      (start.x + (end.x - start.x) * t) / 1000 + dz / length * side,
      0, (start.y + (end.y - start.y) * t) / 1000 - dx / length * side,
    ]
    for (let j = 0; j < steps; j++) {
      const left = j / steps, right = (j + 1) / steps
      const first = positions.length / 3
      for (const t of [left, right]) for (const level of widths) {
        const along = distance + t * length
        const ripple = .72 + .28 * noise(along * 7.2, 4.3)
        // Keep the lip on the upstream plane. The foot curls only into the lower pool.
        const side = .004 * (1 - level) + middle * ripple * level * level
        const [x, , z] = offset(t, side)
        positions.push(x, top - (height + .012) * level, z)
        uv.push(along, level)
        const brightness = .76 + .24 * noise(along * 12, level * 2.3) + .09 * level
        color.push(brightness, brightness, brightness)
      }
      for (let k = 0; k < widths.length - 1; k++) {
        const a = first + k, b = a + widths.length
        indices.push(a, a + 1, b, b, a + 1, b + 1)
      }
      packet += length / steps
      if (packet >= 16) {
        yield emit()
        positions = []; uv = []; indices = []; color = []; packet = 0
      }
    }
    distance += length
  }
  if (indices.length) yield emit()
}

export function* mountWaterfalls(group: THREE.Group, view: WorldViewV2, packFor: PackResolver, tracker: ResourceTracker) {
  const meshes: THREE.Mesh[] = []
  const clock = { value: 0 }
  const materials = new Map<string, { sheet: THREE.MeshStandardMaterial; foam: THREE.Color }>()
  const add = (fall: DerivedFallV2, geometry: THREE.BufferGeometry, material: THREE.Material, foam: boolean) => {
    const mesh = addMesh(group, foam ? 'waterfall-foam' : 'waterfall-curtain', tracker.trackGeometry(geometry), material)
    mesh.userData.sceneweaveDynamic = true
    mesh.userData.reflectionExclude = true
    mesh.userData.refractive = false
    mesh.userData.waterfallId = fall.id
    mesh.userData.pickTarget = { kind: 'terrainArea', id: foam ? fall.lowSourceId : fall.highSourceId }
    mesh.castShadow = false
    mesh.renderOrder = foam ? 2 : 1
    meshes.push(mesh)
  }
  for (const fall of view.derivedRelations?.falls ?? []) {
    const pack = packFor(fall.packId)
    const key = JSON.stringify([pack.id, fall.liquid])
    let palette = materials.get(key)
    if (!palette) {
      const colors = fluidPalette(fall.liquid, pack)
      const foam = new THREE.Color(pack.getRelationStyle?.()?.foam ?? colors.foam)
      const water = colors.shallow.clone().lerp(colors.deep, .48).lerp(foam, .21)
      palette = {
        sheet: fallingMaterial(water, foam, clock, tracker), foam,
      }
      materials.set(key, palette)
    }
    for (const geometry of curtainGeometries(fall)) {
      add(fall, geometry, palette.sheet, false)
      yield
    }
    for (const polygon of fall.foamPolygons) {
      const layer = foamLayer(fall, polygon, tracker)
      if (layer) add(fall, layer.geometry, fallingMaterial(palette.foam, palette.foam, clock, tracker, layer), true)
      yield
    }
  }
  return { meshes, animate(seconds: number) { clock.value = Math.max(0, seconds) % (Math.PI * 200) } }
}
