import type { Texture } from 'three'

/** Three r187 reuses one WebGLTexture per Source and sampler key.
 * UV transforms are uniforms and do not allocate another image. */
export function samplerKey(t: Texture) {
  return [t.wrapS, t.wrapT, 'wrapR' in t ? t.wrapR : 0, t.magFilter, t.minFilter, t.anisotropy,
    t.internalFormat, t.format, t.type, t.generateMipmaps, t.mipmapsAutoUpdate,
    t.premultiplyAlpha, t.flipY, t.unpackAlignment, t.colorSpace].join()
}
