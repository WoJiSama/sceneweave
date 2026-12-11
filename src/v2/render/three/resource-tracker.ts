import { BufferGeometry, InstancedMesh, Material, ShaderMaterial, SkinnedMesh, Texture } from 'three'
import type { Object3D } from 'three'

type Drawable = Object3D & { geometry?: BufferGeometry; material?: Material | Material[] }

export class ResourceTracker {
  private readonly geometries = new Set<BufferGeometry>()
  private readonly materials = new Set<Material>()
  private readonly textures = new Set<Texture>()
  private readonly sharedTextures = new Set<Texture>()
  private readonly instances = new Set<InstancedMesh>()
  private readonly skeletons = new Set<SkinnedMesh['skeleton']>()
  private disposed = false

  trackObject<T extends Object3D>(object: T, packTextures = false): T {
    object.traverse(node => {
      const drawable = node as Drawable
      if (drawable.geometry) this.trackGeometry(drawable.geometry)
      if (drawable.material) {
        const materials = Array.isArray(drawable.material) ? drawable.material : [drawable.material]
        for (const material of materials) this.trackMaterial(material, packTextures)
      }
      if (node.customDepthMaterial) this.trackMaterial(node.customDepthMaterial, packTextures)
      if (node.customDistanceMaterial) this.trackMaterial(node.customDistanceMaterial, packTextures)
      if (node instanceof InstancedMesh) this.instances.add(node)
      if (node instanceof SkinnedMesh && node.skeleton) this.skeletons.add(node.skeleton)
    })
    return object
  }

  trackGeometry<T extends BufferGeometry>(geometry: T): T {
    this.geometries.add(geometry)
    return geometry
  }

  trackMaterial<T extends Material>(material: T, packTextures = false): T {
    this.materials.add(material)
    const trackValue = (value: unknown) => {
      if (!(value instanceof Texture)) return
      if (packTextures) this.trackSharedTexture(value)
      else if (!this.sharedTextures.has(value)) this.textures.add(value)
    }
    for (const value of Object.values(material)) trackValue(value)
    if (material instanceof ShaderMaterial) {
      for (const { value } of Object.values(material.uniforms)) {
        if (Array.isArray(value)) value.forEach(trackValue)
        else trackValue(value)
      }
    }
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

  isDisposed(): boolean {
    return this.disposed
  }

  disposeGeometry(geometry: BufferGeometry): void {
    if (this.geometries.delete(geometry)) geometry.dispose()
  }

  disposeMaterial(material: Material): void {
    if (this.materials.delete(material)) material.dispose()
  }

  disposeTexture(texture: Texture): void {
    if (this.textures.delete(texture)) texture.dispose()
  }

  /** Retire replaced draw resources after checking the live view for shared references. */
  disposeDetached(detached: readonly Object3D[], root: Object3D): void {
    if (!detached.length || this.disposed) return
    const geometries = new Set<BufferGeometry>()
    const materials = new Set<Material>()
    const collect = (node: Drawable, detached: boolean) => {
      const update = <T>(set: Set<T>, value: T) => { if (detached) set.add(value); else set.delete(value) }
      if (node.geometry) update(geometries, node.geometry)
      if (node.material) {
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) update(materials, material)
      }
      if (node.customDepthMaterial) update(materials, node.customDepthMaterial)
      if (node.customDistanceMaterial) update(materials, node.customDistanceMaterial)
    }
    for (const object of detached) object.traverse(node => collect(node, true))
    root.traverse(node => collect(node, false))
    for (const geometry of geometries) this.disposeGeometry(geometry)
    for (const material of materials) this.disposeMaterial(material)
  }

  disposeAll(): void {
    if (this.disposed) return
    this.disposed = true
    for (const instance of this.instances) instance.dispose()
    for (const skeleton of this.skeletons) skeleton.dispose()
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    const sharedImages = new Set([...this.sharedTextures].map(texture => texture.image))
    const bitmaps = new Set<ImageBitmap>()
    for (const texture of this.textures) {
      const image: unknown = texture.image
      if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap && !sharedImages.has(image)) bitmaps.add(image)
      texture.dispose()
    }
    for (const bitmap of bitmaps) bitmap.close()
    this.instances.clear()
    this.skeletons.clear()
    this.geometries.clear()
    this.materials.clear()
    this.textures.clear()
    this.sharedTextures.clear()
  }

  getStats(): { geometries: number; materials: number; textures: number } {
    return { geometries: this.geometries.size, materials: this.materials.size, textures: this.textures.size }
  }
}
