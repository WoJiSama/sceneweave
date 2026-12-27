import { BufferGeometry, InstancedMesh, Material, ShaderMaterial, SkinnedMesh, Texture } from 'three'
import type { Object3D } from 'three'
import { releaseMaterial } from './material-link.js'
import { samplerKey } from './texture-sampler.js'

type Drawable = Object3D & { geometry?: BufferGeometry; material?: Material | Material[] }
let staticBuildDepth = 0

function eachTexture(material: Material, visit: (texture: Texture) => void) {
  for (const value of Object.values(material)) if (value instanceof Texture) visit(value)
  if (material instanceof ShaderMaterial) {
    for (const { value } of Object.values(material.uniforms)) {
      if (value instanceof Texture) visit(value)
      else if (Array.isArray(value)) for (const entry of value) if (entry instanceof Texture) visit(entry)
    }
  }
}

export class ResourceTracker {
  /** A static scene still resolves authored maps and owns its geometry. */
  static buildStatic<T>(build: () => T): T {
    staticBuildDepth++
    try { return build() } finally { staticBuildDepth-- }
  }

  readonly staticScene = staticBuildDepth > 0
  private readonly geometries = new Set<BufferGeometry>()
  private readonly materials = new Set<Material>()
  private readonly textures = new Set<Texture>()
  private readonly sharedTextures = new Set<Texture>()
  private readonly instances = new Set<InstancedMesh>()
  private readonly skeletons = new Set<SkinnedMesh['skeleton']>()
  private readonly disposeCallbacks = new Set<() => void>()
  private pendingModels = 0
  private disposed = false
  private cleanup?: Generator<void>

  trackObject<T extends Object3D>(object: T, packTextures = false): T {
    // Thousands of wall parts can reference the same few finishes. Read a
    // material's texture slots only once per traversal, including on re-track.
    const seen = new Set<Material>()
    const track = (material: Material) => {
      if (seen.has(material)) return
      seen.add(material)
      this.trackMaterial(material, packTextures)
    }
    object.traverse(node => {
      const drawable = node as Drawable
      if (drawable.geometry) this.trackGeometry(drawable.geometry)
      if (drawable.material) {
        if (Array.isArray(drawable.material)) drawable.material.forEach(track)
        else track(drawable.material)
      }
      if (node.customDepthMaterial) track(node.customDepthMaterial)
      if (node.customDistanceMaterial) track(node.customDistanceMaterial)
      if (node instanceof InstancedMesh) this.trackInstance(node)
      if (node instanceof SkinnedMesh && node.skeleton) this.skeletons.add(node.skeleton)
    })
    return object
  }

  /** A render proxy borrows its material and geometry from its source. */
  trackInstance(mesh: InstancedMesh): void {
    this.instances.add(mesh)
  }

  collectInstances(target: Set<InstancedMesh>): void {
    for (const mesh of this.instances) target.add(mesh)
  }

  trackGeometry<T extends BufferGeometry>(geometry: T): T {
    this.geometries.add(geometry)
    return geometry
  }

  transferGeometry(geometry: BufferGeometry, next: ResourceTracker): void {
    if (this.geometries.delete(geometry)) next.trackGeometry(geometry)
  }

  trackMaterial<T extends Material>(material: T, packTextures = false): T {
    this.materials.add(material)
    eachTexture(material, value => {
      if (packTextures) this.trackSharedTexture(value)
      else if (!this.sharedTextures.has(value)) this.textures.add(value)
    })
    return material
  }

  trackTexture<T extends Texture>(texture: T): T {
    this.sharedTextures.delete(texture)
    this.textures.add(texture)
    return texture
  }

  trackSharedTexture<T extends Texture>(texture: T): T {
    if (!this.textures.has(texture)) this.sharedTextures.add(texture)
    return texture
  }

  /** Ask the browser to decode loaded pack images off the upload path.
   * The original elements remain the authority for texels and orientation. */
  decodeImages(seen: Set<HTMLImageElement>): void {
    if (typeof HTMLImageElement === 'undefined') return
    for (const texture of this.sharedTextures) {
      const image = texture.image
      if (!(image instanceof HTMLImageElement) || !image.complete || seen.has(image) || !image.decode) continue
      seen.add(image)
      void image.decode().catch(() => {}) // A later upload still uses Three's normal load/error handling.
    }
  }

  isDisposed(): boolean {
    return this.disposed
  }

  /** Cancel asynchronous owners as soon as retirement starts. */
  onDispose(callback: () => void) {
    if (this.disposed) callback()
    else this.disposeCallbacks.add(callback)
    return () => this.disposeCallbacks.delete(callback)
  }

  /** A detached floor cannot accept a model that still needs the live
   * scene's lighting or would grow the buffers after the budget check. */
  trackModel(job: Promise<void>) {
    this.pendingModels++
    const settled = () => { this.pendingModels-- }
    void job.then(settled, settled)
  }

  get installingModels() { return this.pendingModels > 0 }

  /** Shared pack maps already belong to the theme. A viewport may retain
   * decoded RGBA images as well as packed data. Allow for mipmaps and
   * decline unmeasurable images or compressed/cube texture chains. */
  fitsBufferBudget(bytes: number, includeImages = false): boolean {
    return this.remainingBufferBudget(bytes, includeImages) >= 0
  }

  /** A complete composition shares one allowance across all its storeys. */
  remainingBufferBudget(bytes: number, includeImages: boolean, sources?: Map<Texture['source'], Set<string>>): number {
    if (this.disposed) return -1
    for (const texture of this.textures) {
      const image = texture.image
      if (!image || typeof image !== 'object') return -1
      if (sources && !texture.mipmaps?.length && !texture.isRenderTargetTexture) {
        const key = samplerKey(texture)
        let keys = sources.get(texture.source)
        if (!keys) sources.set(texture.source, keys = new Set())
        if (keys.has(key)) continue
        keys.add(key)
      }
      if ('data' in image && ArrayBuffer.isView(image.data)) bytes -= image.data.byteLength
      else if (includeImages && 'width' in image && 'height' in image &&
        typeof image.width === 'number' && typeof image.height === 'number' && image.width > 0 && image.height > 0 &&
        !texture.mipmaps?.length) bytes -= image.width * image.height * 6
      else return -1
    }
    for (const geometry of this.geometries) {
      bytes -= geometry.index?.array.byteLength ?? 0
      for (const attribute of Object.values(geometry.attributes)) bytes -= attribute.array.byteLength
      if (bytes < 0) return -1
    }
    for (const instance of this.instances) {
      bytes -= instance.instanceMatrix.array.byteLength + (instance.instanceColor?.array.byteLength ?? 0)
    }
    return bytes
  }

  disposeGeometry(geometry: BufferGeometry): void {
    if (this.geometries.delete(geometry)) geometry.dispose()
  }

  disposeMaterial(material: Material): void {
    if (this.materials.delete(material)) releaseMaterial(material)
  }

  disposeTexture(texture: Texture): void {
    if (this.textures.delete(texture)) texture.dispose()
  }

  /** Retire replaced draw resources after checking the live view for shared references. */
  disposeDetached(detached: readonly Object3D[], root: Object3D): void {
    if (!detached.length || this.disposed) return
    const geometries = new Set<BufferGeometry>()
    const materials = new Set<Material>()
    const instances = new Set<InstancedMesh>()
    const skeletons = new Set<SkinnedMesh['skeleton']>()
    const collect = (node: Drawable, detached: boolean) => {
      const update = <T>(set: Set<T>, value: T) => { if (detached) set.add(value); else set.delete(value) }
      if (node.geometry) update(geometries, node.geometry)
      if (node.material) {
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) update(materials, material)
      }
      if (node.customDepthMaterial) update(materials, node.customDepthMaterial)
      if (node.customDistanceMaterial) update(materials, node.customDistanceMaterial)
      if (node instanceof InstancedMesh) update(instances, node)
      if (node instanceof SkinnedMesh && node.skeleton) update(skeletons, node.skeleton)
    }
    for (const object of detached) object.traverse(node => collect(node, true))
    root.traverse(node => collect(node, false))
    for (const instance of instances) if (this.instances.delete(instance)) instance.dispose()
    for (const skeleton of skeletons) if (this.skeletons.delete(skeleton)) skeleton.dispose()
    for (const geometry of geometries) this.disposeGeometry(geometry)
    const textures = new Set<Texture>()
    for (const material of materials) {
      if (this.materials.has(material)) eachTexture(material, t => { if (this.textures.has(t)) textures.add(t) })
      this.disposeMaterial(material)
    }
    // Two distinct materials may reference the same imported map. Release GPU
    // allocations only after the last user goes away. Cached models can still
    // reuse the decoded image on undo, so do not close its bitmap here.
    if (textures.size) for (const material of this.materials) {
      eachTexture(material, t => textures.delete(t))
      if (!textures.size) break
    }
    for (const texture of textures) this.disposeTexture(texture)
  }

  disposeAll(): void {
    const cleanup = this.beginDisposal()
    while (!cleanup.next().done) { /* synchronous export or engine shutdown */ }
  }

  /** Reject late model completions immediately, even when releasing the
   * GPU allocations over several frames. Reentrant callers share one job. */
  beginDisposal(releaseTexturesNow = false): Generator<void> {
    if (this.cleanup) return this.cleanup
    this.disposed = true
    const cleanup = this.cleanup = this.release()
    for (const callback of this.disposeCallbacks) callback()
    this.disposeCallbacks.clear()
    if (releaseTexturesNow) {
      const textures = this.releaseTextures()
      while (!textures.next().done) { /* release before uploading the replacement */ }
    }
    return cleanup
  }

  private *release(): Generator<void> {
    let count = 0
    // Three scans remaining geometry bindings when it releases an instance.
    // Remove owned geometry first and yield more often for that scan.
    for (const group of [this.geometries, this.instances, this.skeletons, this.materials]) {
      for (const value of group) {
        if (value instanceof Material) releaseMaterial(value)
        else value.dispose()
        if (++count % (group === this.instances ? 8 : 64) === 0) yield
      }
    }
    yield* this.releaseTextures()
    this.instances.clear()
    this.skeletons.clear()
    this.geometries.clear()
    this.materials.clear()
    this.sharedTextures.clear()
  }

  private *releaseTextures(): Generator<void> {
    const sharedImages = new Set([...this.sharedTextures].map(texture => texture.image))
    const bitmaps = new Set<ImageBitmap>()
    let count = 0
    for (const texture of this.textures) {
      const image: unknown = texture.image
      if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap && !sharedImages.has(image)) bitmaps.add(image)
      texture.dispose()
      if (++count % 64 === 0) yield
    }
    for (const bitmap of bitmaps) bitmap.close()
    this.textures.clear()
  }

  getStats(): { geometries: number; materials: number; textures: number } {
    return { geometries: this.geometries.size, materials: this.materials.size, textures: this.textures.size }
  }
}
