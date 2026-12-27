import * as THREE from 'three'
import type { ResourceTracker } from './resource-tracker.js'

// Shadow draws sample the ordinary albedo. Only the linear surface
// channels can share an array without retaining duplicate GPU images.
const slots = ['normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap'] as const
type Slot = typeof slots[number]
type Texture = THREE.Texture
type LayerImage = ImageBitmap | HTMLImageElement | HTMLCanvasElement | { width: number; height: number; data: Uint8Array }
type Shader = Parameters<THREE.Material['onBeforeCompile']>[0]
type Layer = { array: THREE.DataArrayTexture; index: number }
type Binding = { scope: Scope; readonly slots: Slot[] }
type Scope = { owner: Texture; layers: Map<Texture['source'], Layer>; ready: boolean }
const bindings = new WeakMap<THREE.Material, Binding>()
const scopes = new WeakMap<Texture, Scope>()
export const immutablePackImages = new WeakSet<Texture['source']>()

function eligible(t: Texture | null): t is Texture {
  if (!t || t.colorSpace !== THREE.NoColorSpace || !t.image) return false
  const image = t.image as LayerImage
  if (t.userData.staticSurface === true) {
    if (!(t instanceof THREE.DataTexture && 'data' in image && image.data instanceof Uint8Array && !t.flipY)
      && !(typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement && image.complete)
      && !(typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap && !t.flipY)
      && !(typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement)) return false
  } else if (!(immutablePackImages.has(t.source) && typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap && !t.flipY)) return false
  return image.width > 0 && image.height > 0 && image.width <= 512 && image.height <= 512 &&
    !t.premultiplyAlpha && t.generateMipmaps && t.mipmapsAutoUpdate &&
    !t.internalFormat && t.format === THREE.RGBAFormat && t.type === THREE.UnsignedByteType &&
    t.mapping === THREE.UVMapping && t.magFilter === THREE.LinearFilter && t.minFilter === THREE.LinearMipmapLinearFilter &&
    t.wrapS === THREE.RepeatWrapping && t.wrapT === THREE.RepeatWrapping && !t.mipmaps.length
}

function layerShape(t: Texture) {
  const { width, height } = t.image as LayerImage
  return [width, height, t.anisotropy, +t.flipY].join('/')
}

export function packBinding(m: THREE.MeshStandardMaterial, owner: Texture) {
  if (Object.getPrototypeOf(m) !== THREE.MeshStandardMaterial.prototype ||
    !slots.some(k => m[k] && (immutablePackImages.has(m[k].source) || m[k].userData.staticSurface))) return
  let scope = scopes.get(owner)
  if (!scope) {
    scope = { owner, layers: new Map(), ready: false }
    scopes.set(owner, scope)
  }
  // Culled detail and merged proxies can retain the hook of a material
  // that was absent from the initial upload list. Resolve those lazily.
  let resolved: Slot[] | undefined
  const binding: Binding = { scope, get slots() {
    if (!this.scope.ready) return []
    return resolved ??= slots.filter(name => {
      const map = m[name]
      if (!eligible(map)) return false
      const layer = this.scope.layers.get(map.source)
      return layer?.array.flipY === map.flipY && layer.array.anisotropy === map.anisotropy
    })
  } }
  bindings.set(m, binding)
  return binding
}

const chunks = {
  normalMap: 'normal_fragment_maps', roughnessMap: 'roughnessmap_fragment',
  metalnessMap: 'metalnessmap_fragment', aoMap: 'aomap_fragment', bumpMap: 'bumpmap_pars_fragment',
} as const

export function packLayerKey(channels?: readonly Slot[]) {
  return channels?.length ? '/array/' + channels.join('/') : ''
}

// Restrict speculative channels to the detached shader passed to compile.
// Never publish a partial array or let Three cache dummy sampler uniforms
// on the floor's actual material.
const programChannels = new WeakMap<Shader, Slot[]>()

export function packProgramSample(renderer: THREE.WebGLRenderer, node: THREE.Mesh, owner: ResourceTracker) {
  const m = node.material
  if (!(m instanceof THREE.MeshStandardMaterial) || Object.getPrototypeOf(m) !== THREE.MeshStandardMaterial.prototype ||
    !waitingForPackLayers(m) || m.transparent || node instanceof THREE.SkinnedMesh || node instanceof THREE.BatchedMesh) return
  const channels = slots.filter(k => eligible(m[k]) && !renderer.properties?.has?.(m[k]))
  if (channels.length < 2) return
  const maps = channels.map(k => m[k]!)
  const shape = layerShape(maps[0])
  if (maps.every(t => t.source === maps[0].source) || maps.some(t => layerShape(t) !== shape)) return
  const sample = owner.trackMaterial(m.clone(), true)
  sample.defines = { ...m.defines }
  const key = m.customProgramCacheKey() + packLayerKey(channels)
  const previous = m.onBeforeCompile
  sample.customProgramCacheKey = () => key
  sample.onBeforeCompile = (shader, context) => {
    programChannels.set(shader, channels)
    try { previous.call(m, shader, context) }
    finally { programChannels.delete(shader) }
  }
  if (!(node instanceof THREE.InstancedMesh)) return new THREE.Mesh(node.geometry, sample)
  const instances = new THREE.InstancedMesh(node.geometry, sample, 1)
  if (node.instanceColor) instances.setColorAt(0, new THREE.Color())
  owner.trackInstance(instances)
  return instances
}

export function applyPackLayers(binding: Binding, m: THREE.MeshStandardMaterial, shader: Shader) {
  const preview = programChannels.get(shader)
  for (const name of preview ?? binding.slots) {
    const map = m[name]
    const layer = map && binding.scope.layers.get(map.source)
    if (!layer && !preview) continue
    const sampler = 'swAtlas_' + name, index = 'swIndex_' + name
    if (layer) {
      shader.uniforms[sampler] = { value: layer.array }
      shader.uniforms[index] = { value: layer.index }
    }
    const chunk = chunks[name]
    const code = THREE.ShaderChunk[chunk].replace(new RegExp('texture2D\\( ' + name + ', ([^)]+) \\)', 'g'),
      'texture(' + sampler + ', vec3($1, ' + index + '))')
    shader.fragmentShader = '#define SW_ARRAY_' + name + '\nuniform highp sampler2DArray ' + sampler + ';\nuniform float ' + index + ';\n' +
      shader.fragmentShader.replace('#include <' + chunk + '>', code)
  }
}

/** An early link would use the ordinary samplers until the whole viewport's
 * material set has supplied the array candidates. */
export function waitingForPackLayers(material: THREE.Material) {
  return bindings.get(material)?.scope.ready === false
}

/** No readback or RGBA copy. Three has bound and allocated the array before
 * invoking onUpdate, including on WebGL context restoration. Upload the
 * immutable bitmaps to that binding and generate the mip chain only once. */
function makeArray(renderer: THREE.WebGLRenderer, scope: Scope, sources: Texture[]) {
  const images = sources.map(t => t.image as LayerImage)
  const { width, height } = images[0]
  const array = new THREE.DataArrayTexture(null, width, height, images.length)
  array.name = 'Pack material layers'
  array.wrapS = array.wrapT = THREE.RepeatWrapping
  array.anisotropy = sources[0].anisotropy
  array.flipY = sources[0].flipY
  array.minFilter = THREE.LinearMipmapLinearFilter
  array.magFilter = THREE.LinearFilter
  array.generateMipmaps = true
  array.mipmapsAutoUpdate = false
  array.source.dataReady = false
  array.onUpdate = () => {
    const gl = renderer.getContext() as WebGL2RenderingContext
    for (const [i, image] of images.entries()) {
      const args = [gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE] as const
      if ('data' in image) gl.texSubImage3D(...args, image.data)
      else gl.texSubImage3D(...args, image)
    }
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
  }
  array.needsUpdate = true
  const release = () => {
    scope.owner.removeEventListener('dispose', release)
    array.dispose()
  }
  scope.owner.addEventListener('dispose', release)
  sources.forEach((t, index) => scope.layers.set(t.source, { array, index }))
}

/** A room preview can reuse the live floor's arrays. It does not own the
 * complete floor material set, so it must never finalize a new array. */
export function stagePackLayers(renderer: THREE.WebGLRenderer, materials: ReadonlySet<THREE.Material>,
  textures: Set<Texture>, existingOnly = false) {
  if (!(renderer instanceof THREE.WebGLRenderer)) return
  const requests = new Map<Scope, THREE.MeshStandardMaterial[]>()
  let hasLayers = false
  for (const material of materials) {
    const binding = bindings.get(material)
    if (!binding || !(material instanceof THREE.MeshStandardMaterial)) continue
    if (binding.scope.ready) {
      if (binding.scope.layers.size) hasLayers = true
      continue
    }
    if (existingOnly) continue
    const list = requests.get(binding.scope)
    if (list) list.push(material)
    else requests.set(binding.scope, [material])
  }
  for (const [scope, materials] of requests) {
    if (!scope.ready) {
      const groups = new Map<string, Map<Texture['source'], Texture>>()
      for (const material of materials) for (const name of slots) {
        const t = material[name]
        if (!eligible(t) || renderer.properties.has(t)) continue
        const key = layerShape(t)
        const group = groups.get(key) ?? new Map()
        group.set(t.source, t)
        groups.set(key, group)
      }
      for (const group of groups.values()) {
        const sources = [...group.values()]
        // Cap each upload, even when many materials use the same texel scale.
        for (let i = 0; i + 1 < sources.length; i += 16) makeArray(renderer, scope, sources.slice(i, i + 16))
      }
      scope.ready = true
      if (scope.layers.size) hasLayers = true
      for (const m of materials) {
        const binding = bindings.get(m)!
        if (binding.slots.length) m.needsUpdate = true
      }
    }
  }
  if (!hasLayers) return
  const packed = new Set<Texture>(), ordinary = new Set<Texture>()
  for (const material of materials) {
    // A linear channel can also be used by a non-array sampler, for
    // example alphaMap on a cutout. Keep the original upload in that case.
    const surface = material as THREE.MeshStandardMaterial
    for (const t of [surface.map, surface.alphaMap, surface.emissiveMap, surface.displacementMap]) {
      if (t) ordinary.add(t)
    }
    const binding = bindings.get(material)
    for (const name of slots) {
      const t = surface[name]
      if (!t) continue
      const layer = binding?.slots.includes(name) && binding.scope.layers.get(t.source)
      if (layer) {
        textures.add(layer.array)
        packed.add(t)
      } else ordinary.add(t)
    }
  }
  for (const t of packed) if (!ordinary.has(t)) textures.delete(t)
}
