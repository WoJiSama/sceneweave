import type { BufferGeometry, Material, Object3D, Texture } from 'three'

const helperNames = new Set(['sky-dome', 'selection-ring', 'water-selection', 'weather-rain', 'weather-snow', 'gm-privacy-overlay'])

function isRenderHelper(node: Object3D): boolean {
  return ('isLight' in node && node.isLight === true) || ('isSky' in node && node.isSky === true)
    || node.type === 'Sky' || helperNames.has(node.name) || node.userData.lightProxy === true
    || node.userData.exportExclude === true || node.userData.viewportOnly === true
}

export async function exportThreeGroupToGlb(root: Object3D): Promise<Uint8Array> {
  const [{ GLTFExporter }, { clone }, three] = await Promise.all([
    import('three/addons/exporters/GLTFExporter.js'),
    import('three/addons/utils/SkeletonUtils.js'),
    import('three'),
  ])
  const { DataTexture, Mesh, MeshStandardMaterial, RGBAFormat, Scene, Source, UnsignedByteType } = three
  // Clone the hierarchy with remapped skeletons while sharing its mesh resources.
  const exportRoot = root.visible && !isRenderHelper(root) ? clone(root) : new Scene()
  const helpers: Object3D[] = []
  const staticGeometry = new Set<BufferGeometry>()
  const materials = new Map<Material, Material>()
  const textures = new Map<Texture, Texture>()
  // GLTFExporter uses drawImage when packing separate PBR channels or
  // flipping tangent-space normals. A DataTexture has raw pixels instead.
  function drawableMap(map: Texture | null) {
    if (!(map instanceof DataTexture)) return map
    const cached = textures.get(map)
    if (cached) return cached
    const { data, width, height } = map.image
    if (map.format !== RGBAFormat || map.type !== UnsignedByteType ||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
      throw new Error('无法导出非 RGBA8 的程序化材质贴图。')
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建导出材质所需的画布。')
    const pixels = context.createImageData(width, height)
    pixels.data.set(data)
    context.putImageData(pixels, 0, 0)
    const texture = new three.Texture().copy(map)
    // Assign a new source because copy() initially shares it with the viewport.
    texture.source = new Source(canvas)
    textures.set(map, texture)
    return texture
  }
  function exportMaterial(material: Material): Material {
    if (!(material instanceof MeshStandardMaterial)) return material
    const cached = materials.get(material)
    if (cached) return cached
    const separate = material.metalnessMap !== material.roughnessMap
    const metalnessMap = separate ? drawableMap(material.metalnessMap) : material.metalnessMap
    const roughnessMap = separate ? drawableMap(material.roughnessMap) : material.roughnessMap
    const normalMap = drawableMap(material.normalMap)
    if (normalMap === material.normalMap && roughnessMap === material.roughnessMap && metalnessMap === material.metalnessMap) return material
    const copy = material.clone()
    Object.assign(copy, { metalnessMap, roughnessMap, normalMap })
    materials.set(material, copy)
    return copy
  }
  function prepareNode(node: Object3D) {
    if (isRenderHelper(node)) helpers.push(node)
    if (node.userData.fluidDecoration) node.visible = true
    if (node instanceof Mesh) {
      node.material = Array.isArray(node.material) ? node.material.map(exportMaterial) : exportMaterial(node.material)
      // Playable water and distant extensions use the same flow attributes.
      // Keep baked colours, terrain UVs and PBR materials on the static mesh.
      const water = node.geometry.hasAttribute('fluidControl')
      if (water || node.geometry.hasAttribute('naturalShoulder') || node.geometry.hasAttribute('naturalRoadEdge')) {
        const geometry = node.geometry.clone()
        node.geometry = geometry
        staticGeometry.add(geometry)
        geometry.deleteAttribute('naturalShoulder')
        geometry.deleteAttribute('naturalRoadEdge')
        if (water) {
          // Untextured water uses UVs only for the flow direction and distance.
          const materials = Array.isArray(node.material) ? node.material : [node.material]
          if (!materials.some(material => material.map)) geometry.deleteAttribute('uv')
          for (const key of Object.keys(geometry.attributes)) if (key.startsWith('fluid')) geometry.deleteAttribute(key)
        }
      }
    }
    node.userData = {}
  }

  try {
    exportRoot.traverse(prepareNode)
    for (const node of helpers) node.removeFromParent()
    const result = await new GLTFExporter().parseAsync(exportRoot, { binary: true, onlyVisible: true })
    if (!(result instanceof ArrayBuffer)) throw new Error('GLTFExporter did not return a binary GLB')
    return new Uint8Array(result)
  } finally {
    for (const material of materials.values()) material.dispose()
    for (const texture of textures.values()) texture.dispose()
    for (const geometry of staticGeometry) geometry.dispose()
  }
}

export { createGlbExporter } from './glb-plugin.js'
