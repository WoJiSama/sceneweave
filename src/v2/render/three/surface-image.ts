import * as THREE from 'three'

// Only the simple, opaque VP8 WebP container is interchangeable here.
// Leave metadata, profiles, animation, alpha and other formats to Three.
async function plainSurface(blob: Blob) {
  if (blob.size < 30) return false
  const header = await blob.slice(0, 30).arrayBuffer()
  const h = new DataView(header)
  const tag = (offset: number) => String.fromCharCode(...new Uint8Array(header, offset, 4))
  const size = h.getUint32(16, true)
  return tag(0) === 'RIFF' && h.getUint32(4, true) + 8 === blob.size && tag(8) === 'WEBP' && tag(12) === 'VP8 ' &&
    20 + size + (size & 1) === blob.size && h.getUint16(26, true) <= 2048 && h.getUint16(28, true) <= 2048
}

// A manifest texture may have several live tiling variants after its cache
// is cleared. Only release the source when the last texture is retired.
const images = new WeakMap<THREE.Texture['source'], { image: ImageBitmap; refs: number }>()

function retainSurfaceImage(texture: THREE.Texture) {
  const source = texture.source
  const entry = images.get(source)
  if (!entry) return
  entry.refs++
  const release = () => {
    texture.removeEventListener('dispose', release)
    if (--entry.refs) return
    images.delete(source)
    entry.image.close()
  }
  texture.addEventListener('dispose', release)
}

/** Texture.copy marks its input source dirty. Let it mark the fresh
 * texture's temporary source instead, then attach the immutable file.
 * Three still sees a new sampler and uploads new or changed sources. */
export function cloneSurfaceTexture(base: THREE.Texture): THREE.Texture {
  if (Object.getPrototypeOf(base) !== THREE.Texture.prototype) return base.clone()
  const copy = new THREE.Texture()
  copy.copy(Object.create(base, { source: { value: copy.source } }))
  copy.source = base.source
  retainSurfaceImage(copy)
  return copy
}

/** Decode directly from the file while geometry is being built. Decoding
 * from an <img> instead still blocks its caller during the pixel conversion.
 * No renderer handles or view state are shared with other contexts. */
export function loadSurfaceTexture(three: typeof THREE, url: string,
  onLoad?: (map: THREE.Texture) => void, onError?: () => void): THREE.Texture {
  if (typeof createImageBitmap !== 'function' || typeof fetch !== 'function' || !AbortSignal.any || !/\.webp$/i.test(url)) {
    return new three.TextureLoader().load(url, onLoad, undefined, onError)
  }
  const manager = three.DefaultLoadingManager
  const file = manager.resolveURL(url)
  const texture = new three.Texture()
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, manager.abortController.signal])
  const cancel = () => controller.abort()
  texture.addEventListener('dispose', cancel)
  manager.itemStart(file)
  async function prepare() {
    const res = await fetch(file, { signal }).catch(() => undefined)
    if (res && !res.ok) throw new Error('Surface unavailable')
    if (res) try {
      const blob = await res.blob()
      if (await plainSurface(blob)) {
        signal.throwIfAborted()
        const image = await createImageBitmap(blob, {
          imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
        })
        if (signal.aborted) { image.close(); return }
        images.set(texture.source, { image, refs: 0 })
        retainSurfaceImage(texture)
        // The pixels are already in GPU row order. The exporter reads the
        // same flag, so it must not flip the canvas a second time.
        texture.flipY = false
        texture.image = image
        texture.needsUpdate = true
        return
      }
    } catch { /* Fall back to the browser image loader if fetch or bitmap decoding is blocked. */ }
    signal.throwIfAborted()
    const image = await new three.ImageLoader(new three.LoadingManager()).loadAsync(file)
    if (signal.aborted) return
    texture.image = image
    texture.needsUpdate = true
  }
  void prepare().then(() => {
    if (!signal.aborted) onLoad?.(texture)
    else onError?.()
  }, () => {
    if (!signal.aborted) manager.itemError(file)
    onError?.()
  }).finally(() => {
    texture.removeEventListener('dispose', cancel)
    manager.itemEnd(file)
  })
  return texture
}
