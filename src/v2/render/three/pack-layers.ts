import * as THREE from 'three'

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
      && !(typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement)) return false
  } else if (!(immutablePackImages.has(t.source) && typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap && !t.flipY)) return false
  return image.width > 0 && image.height > 0 && image.width <= 512 && image.height <= 512 &&
    !t.premultiplyAlpha && t.generateMipmaps && t.mipmapsAutoUpdate &&
    !t.internalFormat && t.format === THREE.RGBAFormat && t.type === THREE.UnsignedByteType &&
    t.mapping === THREE.UVMapping && t.magFilter === THREE.LinearFilter && t.minFilter === THREE.LinearMipmapLinearFilter &&
    t.wrapS === THREE.RepeatWrapping && t.wrapT === THREE.RepeatWrapping && !t.mipmaps.length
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
export function applyPackLayers(binding: Binding, m: THREE.MeshStandardMaterial, shader: Shader) {
  for (const name of binding.slots) {
    const map = m[name]
    const layer = map && binding.scope.layers.get(map.source)
    if (!layer) continue
    const sampler = 'swAtlas_' + name, index = 'swIndex_' + name
    shader.uniforms[sampler] = { value: layer.array }
    shader.uniforms[index] = { value: layer.index }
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

export function stagePackLayers(renderer: THREE.WebGLRenderer, materials: ReadonlySet<THREE.Material>, textures: Set<Texture>) {
  if (!(renderer instanceof THREE.WebGLRenderer)) return
  const requests = new Map<Scope, THREE.MeshStandardMaterial[]>()
  for (const material of materials) {
    const binding = bindings.get(material)
    if (!binding || !(material instanceof THREE.MeshStandardMaterial)) continue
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
        const image = t.image as LayerImage
        const key = [image.width, image.height, t.anisotropy, +t.flipY].join('/')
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
      for (const m of materials) {
        const binding = bindings.get(m)!
        if (binding.slots.length) m.needsUpdate = true
      }
    }
  }
  const layers = new Set<Texture>(), ordinary = new Set<Texture>()
  for (const material of materials) {
    if (!(material instanceof THREE.MeshStandardMaterial)) continue
    const binding = bindings.get(material)
    for (const name of slots) {
      const t = material[name]
      if (!t) continue
      const layer = binding?.slots.includes(name) && binding.scope.layers.get(t.source)
      if (layer) {
        layers.add(layer.array)
        textures.delete(t)
      } else if (textures.has(t) || t.image && t.version && !t.isRenderTargetTexture) ordinary.add(t)
    }
  }
  for (const t of ordinary) textures.add(t)
  for (const t of layers) textures.add(t)
}
