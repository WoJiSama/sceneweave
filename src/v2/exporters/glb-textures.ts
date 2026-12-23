import {
  DataArrayTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, Material, MeshStandardMaterial, NoColorSpace, RepeatWrapping,
  RGBAFormat, SRGBColorSpace, Texture, TextureSource, UnsignedByteType, type ColorSpace,
} from 'three'

function context2d(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('无法创建导出材质所需的画布。')
  return context
}

/** A neutral, seamless detail tile. The rock palette and large strata remain in the geometry. */
function staticRockMaps() {
  const size = 64
  const color = new Uint8Array(size * size * 4), normal = new Uint8Array(color.length), roughness = new Uint8Array(color.length)
  const height = new Float32Array(size * size)
  const mix = (a: number, b: number, t: number) => a + (b - a) * t
  const smooth = (t: number) => t * t * (3 - 2 * t)
  function noise(x: number, y: number, frequency: number) {
    const u = x * frequency / size, v = y * frequency / size
    const i = Math.floor(u), j = Math.floor(v), s = smooth(u - i), t = smooth(v - j)
    const cell = (a: number, b: number) => {
      const key = Math.imul(a % frequency + 17, 374761393) ^ Math.imul(b % frequency + 31, 668265263) ^ frequency
      return (Math.imul(key ^ (key >>> 13), 1274126177) >>> 0) / 4294967296
    }
    return mix(mix(cell(i, j), cell(i + 1, j), s), mix(cell(i, j + 1), cell(i + 1, j + 1), s), t)
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, offset = i * 4
    const grain = noise(x, y, 32), mineral = noise(x, y, 11), fracture = noise(x, y, 5)
    height[i] = .48 * fracture + .38 * mineral + .14 * grain
    const tint = Math.round(235 + 19 * (mineral - .5) + 11 * (grain - .5))
    color.set([tint, tint, tint, 255], offset)
    roughness.set([255, Math.round(226 + 28 * height[i]), 0, 255], offset)
  }
  const at = (x: number, y: number) => height[((y + size) % size) * size + (x + size) % size]
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = at(x - 1, y) - at(x + 1, y), ny = at(x, y - 1) - at(x, y + 1)
    const scale = 127.5 / Math.hypot(nx, ny, 1)
    normal.set([Math.round(127.5 + nx * scale), Math.round(127.5 + ny * scale), Math.round(127.5 + scale), 255], (y * size + x) * 4)
  }
  const tile = (pixels: Uint8Array, colorSpace: ColorSpace = NoColorSpace) =>
    new DataTexture(pixels, size, size, RGBAFormat, UnsignedByteType, undefined, RepeatWrapping, RepeatWrapping,
      LinearFilter, LinearMipmapLinearFilter, undefined, colorSpace)
  return { color: tile(color, SRGBColorSpace), normal: tile(normal), roughness: tile(roughness) }
}

function copyTexture(map: Texture, source: TextureSource<unknown>, drawable = false) {
  // Texture.copy calls needsUpdate on the source it receives. Supply the
  // export-owned source before that call, including when copying for WebP.
  const input = Object.create(map, { source: { value: source } }) as Texture
  return drawable ? new Texture().copy(input) : input.clone()
}

function runtimeRockMap(map: unknown): boolean {
  return map instanceof Texture && (map.userData.rockPbrRuntime === true || map instanceof DataArrayTexture)
}

/** These caches are owned by one filtered export. No textures are registered
 * for hidden helpers, and no packed map can outlive the audience snapshot. */
export function exportTextures(compact: boolean) {
  const materials = new Map<Material, Material>()
  const rockMaterials = new Map<Material, Material>()
  const converted = new Map<Texture, Texture>()
  const canvasSources = new Map<TextureSource<unknown>, TextureSource<unknown>>()
  const detached = new Map<Texture, Texture>()
  const colors = new Map<Texture, Texture>()
  const pairs = new Map<Texture | null, Map<Texture | null, Texture>>()
  const glazing = new Map<TextureSource<unknown>, { map: Texture; emissiveMap: Texture }>()
  let rockMaps: ReturnType<typeof staticRockMaps> | undefined
  const webp = compact && typeof document !== 'undefined' && context2d(1, 1).canvas.toDataURL('image/webp').startsWith('data:image/webp')
  function drawable(map: Texture | null) {
    if (!(map instanceof DataTexture)) return map
    const cached = converted.get(map)
    if (cached) return cached
    const { data, width, height } = map.image
    if (map.format !== RGBAFormat || map.type !== UnsignedByteType ||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
      throw new Error('无法导出非 RGBA8 的程序化材质贴图。')
    }
    let source = canvasSources.get(map.source)
    if (!source) {
      const context = context2d(width, height)
      const pixels = context.createImageData(width, height)
      pixels.data.set(data)
      context.putImageData(pixels, 0, 0)
      source = new TextureSource(context.canvas)
      canvasSources.set(map.source, source)
    }
    const texture = copyTexture(map, source, true)
    texture.userData = {}
    converted.set(map, texture)
    return texture
  }
  function detachable(map: Texture | null) {
    if (!map || map instanceof DataTexture) return drawable(map)
    let copy = detached.get(map)
    if (!copy) {
      copy = copyTexture(map, new TextureSource(map.image))
      detached.set(map, copy)
    }
    return copy
  }
  function colorMap(map: Texture | null, cutout = false) {
    // The base-colour alpha is the cutout mask. Keep procedural atlases in
    // lossless PNG in both modes, using the same source for all leaf batches.
    if (!map || !webp || (cutout && map instanceof DataTexture)) return drawable(map)
    let copy = colors.get(map)
    if (!copy) {
      const reference = drawable(map)!
      copy = copyTexture(reference, new TextureSource(reference.image))
      copy.userData = { mimeType: 'image/webp' }
      colors.set(map, copy)
    }
    return copy
  }

  function unpackGlazing(map: DataTexture, emission: Uint8Array) {
    const cached = glazing.get(map.source)
    if (cached) return cached
    const { data, width, height } = map.image
    if (!(data instanceof Uint8Array) || data.length !== emission.length * 4 || emission.length !== width * height) {
      throw new Error('无法拆分导出窗玻璃贴图。')
    }
    const base = new Uint8Array(data), light = new Uint8Array(base.length)
    for (let i = 0; i < emission.length; i++) {
      const offset = i * 4
      base[offset + 3] = light[offset + 3] = 255
      light[offset] = light[offset + 1] = light[offset + 2] = emission[i]
    }
    function asImage(data: Uint8Array) {
      const context = context2d(width, height)
      const pixels = context.createImageData(width, height)
      pixels.data.set(data)
      context.putImageData(pixels, 0, 0)
      const texture = copyTexture(map, new TextureSource(context.canvas), true)
      texture.userData = {}
      return texture
    }
    const result = { map: asImage(base), emissiveMap: asImage(light) }
    result.emissiveMap.name = map.name.replace(/glazing$/, 'interior light')
    glazing.set(map.source, result)
    return result
  }

  // Standard glTF packs linear roughness in green and metalness in blue.
  // A missing map contributes 1, subsequently multiplied by the material factor.
  function packed(metal: Texture | null, rough: Texture | null) {
    const reference = metal ?? rough
    if (!reference || reference.colorSpace !== NoColorSpace ||
      (metal && rough && (rough.colorSpace !== NoColorSpace || metal.channel !== rough.channel))) return
    let cache = pairs.get(metal)
    if (!cache) pairs.set(metal, cache = new Map())
    const cached = cache.get(rough)
    if (cached) return cached
    type Image = HTMLCanvasElement | HTMLImageElement | ImageBitmap | OffscreenCanvas
    const m = metal?.image as Image | undefined, r = rough?.image as Image | undefined
    const width = Math.max(m?.width ?? 0, r?.width ?? 0)
    const height = Math.max(m?.height ?? 0, r?.height ?? 0)
    const ctx = context2d(width, height)
    ctx.fillStyle = '#00ffff'
    ctx.fillRect(0, 0, width, height)
    const output = ctx.getImageData(0, 0, width, height)
    function channel(image: Image, channel: number) {
      ctx.drawImage(image, 0, 0, width, height)
      const data = ctx.getImageData(0, 0, width, height).data
      for (let i = channel; i < data.length; i += 4) output.data[i] = data[i]
    }
    if (m) channel(m, 2)
    if (r) channel(r, 1)
    ctx.putImageData(output, 0, 0)
    const texture = copyTexture(reference, new TextureSource(ctx.canvas))
    texture.userData = {}
    cache.set(rough, texture)
    return texture
  }
  function prepare(material: Material, defaultRock = false): Material {
    const standard = material instanceof MeshStandardMaterial
    const finishMaps = standard ? [material.map, material.normalMap, material.bumpMap, material.roughnessMap, material.metalnessMap] : []
    const rock = defaultRock && standard && !material.userData.surfaceAssetRef && finishMaps.every(map => !map || runtimeRockMap(map))
    const cache = rock ? rockMaterials : materials
    const cached = cache.get(material)
    if (cached) return cached
    const runtimeSlots = Object.entries(material).filter(([, value]) => runtimeRockMap(value)).map(([slot]) => slot)
    const maps = standard ? [...finishMaps, material.aoMap, material.emissiveMap] : []
    const convert = standard && (material.metalnessMap !== material.roughnessMap || material.normalMap ||
      maps.some(map => map instanceof DataTexture || (compact && map)))
    if (!rock && !convert && !runtimeSlots.length) return material
    const copy = material.clone()
    cache.set(material, copy)
    // The controls' blue channel is height. Runtime maps have no static
    // glTF equivalent, even if one was temporarily assigned to a map slot.
    for (const slot of runtimeSlots) Reflect.set(copy, slot, null)
    if (!(copy instanceof MeshStandardMaterial)) return copy
    if (runtimeSlots.includes('metalnessMap')) copy.metalness = 0
    if (rock) {
      const maps = rockMaps ??= staticRockMaps()
      copy.map = maps.color
      copy.normalMap = maps.normal
      copy.normalScale.set(.65, .65)
      copy.metalness = 0
      copy.metalnessMap = copy.roughnessMap = maps.roughness
    }
    const packedGlazing = copy.map === copy.emissiveMap && copy.map instanceof DataTexture && copy.map.userData.glazingEmissiveSrgb
    if (packedGlazing instanceof Uint8Array && copy.map instanceof DataTexture) {
      Object.assign(copy, unpackGlazing(copy.map, packedGlazing))
    } else {
      copy.map = colorMap(copy.map, !copy.transparent && copy.alphaTest > 0)
      copy.emissiveMap = colorMap(copy.emissiveMap)
    }
    copy.normalMap = detachable(copy.normalMap)
    copy.bumpMap = drawable(copy.bumpMap)
    copy.aoMap = drawable(copy.aoMap)
    const separate = copy.metalnessMap !== copy.roughnessMap
    const metal = drawable(copy.metalnessMap), rough = drawable(copy.roughnessMap)
    const pair = separate ? packed(metal, rough) : undefined
    const merge = separate && !pair
    copy.metalnessMap = pair ?? (merge ? detachable(copy.metalnessMap) : metal)
    copy.roughnessMap = pair ?? (merge ? detachable(copy.roughnessMap) : rough)
    return copy
  }
  return {
    prepare,
    dispose() {
      for (const cache of [materials, rockMaterials]) for (const material of cache.values()) material.dispose()
      for (const cache of [converted, detached, colors, ...pairs.values()]) for (const texture of cache.values()) texture.dispose()
      for (const { map, emissiveMap } of glazing.values()) { map.dispose(); emissiveMap.dispose() }
      if (rockMaps) for (const texture of Object.values(rockMaps)) texture.dispose()
    },
  }
}
