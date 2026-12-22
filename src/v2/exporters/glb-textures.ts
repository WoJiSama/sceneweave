import {
  DataTexture, Material, MeshStandardMaterial, NoColorSpace, RGBAFormat, Texture, TextureSource, UnsignedByteType,
} from 'three'

function context2d(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('无法创建导出材质所需的画布。')
  return context
}

/** These caches are owned by one filtered export. No textures are registered
 * for hidden helpers, and no packed map can outlive the audience snapshot. */
export function exportTextures(compact: boolean) {
  const materials = new Map<Material, Material>()
  const converted = new Map<Texture, Texture>()
  const colors = new Map<Texture, Texture>()
  const pairs = new Map<Texture | null, Map<Texture | null, Texture>>()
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
    const context = context2d(width, height)
    const pixels = context.createImageData(width, height)
    pixels.data.set(data)
    context.putImageData(pixels, 0, 0)
    const texture = new Texture().copy(map)
    texture.source = new TextureSource(context.canvas)
    converted.set(map, texture)
    return texture
  }
  function colorMap(map: Texture | null) {
    if (!map || !compact) return map
    if (!webp) return drawable(map)
    let copy = colors.get(map)
    if (!copy) {
      copy = new Texture().copy(drawable(map)!)
      copy.userData = { mimeType: 'image/webp' }
      colors.set(map, copy)
    }
    return copy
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
    const texture = new Texture().copy(reference)
    texture.source = new TextureSource(ctx.canvas)
    texture.userData = {}
    cache.set(rough, texture)
    return texture
  }
  function prepare(material: Material): Material {
    const cached = materials.get(material)
    if (cached) return cached
    if (!(material instanceof MeshStandardMaterial)) return material
    const separate = material.metalnessMap !== material.roughnessMap
    if (!separate && !(material.normalMap instanceof DataTexture) && (!compact ||
      !(material.map || material.normalMap || material.roughnessMap || material.aoMap || material.bumpMap || material.emissiveMap))) return material
    const copy = material.clone()
    materials.set(material, copy)
    copy.map = colorMap(material.map)
    copy.emissiveMap = colorMap(material.emissiveMap)
    copy.normalMap = drawable(material.normalMap)
    if (compact) {
      copy.bumpMap = drawable(material.bumpMap)
      copy.aoMap = drawable(material.aoMap)
    }
    if (separate || compact) {
      const metal = drawable(material.metalnessMap), rough = drawable(material.roughnessMap)
      const pair = separate ? packed(metal, rough) : undefined
      copy.metalnessMap = pair ?? metal
      copy.roughnessMap = pair ?? rough
    }
    return copy
  }
  return {
    prepare,
    dispose() {
      for (const material of materials.values()) material.dispose()
      for (const cache of [converted, colors, ...pairs.values()]) for (const texture of cache.values()) texture.dispose()
    },
  }
}
