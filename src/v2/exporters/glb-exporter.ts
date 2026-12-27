import type { BufferAttribute, BufferGeometry, InterleavedBufferAttribute, Material, Object3D } from 'three'
import { indexStaticGeometry, normalizeExportNormals } from './glb-index.js'
import { exportTextures } from './glb-textures.js'
import { packStaticGlb } from './glb-packing.js'
import type { StaticGlbOptions } from './glb-plugin.js'

const helperNames = new Set(['sky-dome', 'selection-ring', 'water-selection', 'weather-rain', 'weather-snow', 'gm-privacy-overlay'])

function boundRockColors(color: BufferAttribute | InterleavedBufferAttribute, copy: () => BufferAttribute | InterleavedBufferAttribute) {
  let bounded: ReturnType<typeof copy> | undefined
  for (let i = 0; i < color.count; i++) for (let k = 0; k < color.itemSize; k++) {
    const value = color.getComponent(i, k)
    if (value >= 0 && value <= 1) continue
    bounded ??= copy()
    bounded.setComponent(i, k, value > 1 ? 1 : 0)
  }
}

function isRenderHelper(node: Object3D): boolean {
  return ('isLight' in node && node.isLight === true) || ('isSky' in node && node.isSky === true)
    || node.type === 'Sky' || helperNames.has(node.name) || node.userData.lightProxy === true
    || node.userData.exportExclude === true || node.userData.viewportOnly === true || node.userData.hideInStaticExport === true
}

export async function exportThreeGroupToGlb(root: Object3D, options: StaticGlbOptions = {}): Promise<Uint8Array> {
  const [{ GLTFExporter }, { clone }, three] = await Promise.all([
    import('three/addons/exporters/GLTFExporter.js'),
    import('three/addons/utils/SkeletonUtils.js'),
    import('three'),
  ])
  const { InstancedMesh, Mesh, Scene } = three
  // Clone the hierarchy with remapped skeletons while sharing its mesh resources.
  let exportRoot = root.visible && !isRenderHelper(root) ? clone(root) : new Scene()
  let coverMaterial: Material | undefined
  const helpers: Object3D[] = []
  const staticGeometry = new Set<BufferGeometry>()
  const textures = exportTextures(!!options.compact)
  const indexed = new Map<BufferGeometry, BufferGeometry>()
  const rockGeometry = new Map<BufferGeometry, BufferGeometry>()
  const groupedGeometry = new Map<BufferGeometry, BufferGeometry>()
  const ecologyGeometry = new Map<BufferGeometry, BufferGeometry>()
  function prepareEcologyGeometry(node: Object3D) {
    if (!(node instanceof Mesh) || !node.geometry.hasAttribute('aEcoWind')) return
    const source: BufferGeometry = node.geometry
    let geometry = ecologyGeometry.get(source)
    if (!geometry) {
      geometry = source.clone()
      for (const name of Object.keys(geometry.attributes)) if (name.startsWith('aEco')) geometry.deleteAttribute(name)
      // The positions are already in their rest pose. Include the full static
      // silhouette before clipping, even if this source used a reduced draw range.
      geometry.setDrawRange(0, Infinity)
      staticGeometry.add(geometry)
      ecologyGeometry.set(source, geometry)
    }
    node.geometry = geometry
  }
  function prepareNode(node: Object3D) {
    if (node instanceof Mesh) {
      const rockMass = node instanceof InstancedMesh && node.parent?.name === 'rock-masses'
      const rock = node.userData.rockSurface === true || rockMass
      const defaultRock = rock && !node.userData.naturalSurface && node.geometry.hasAttribute('uv')
      const prepare = (material: Material) => textures.prepare(material, defaultRock)
      node.material = Array.isArray(node.material) ? node.material.map(prepare) : prepare(node.material)
      if (rock) {
        const source = node.geometry
        let geometry = rockGeometry.get(source)
        if (!geometry) {
          const colors = source.getAttribute('color')
          if (colors) boundRockColors(colors, () => {
            const bounded = source.clone()
            staticGeometry.add(bounded)
            geometry = bounded
            return bounded.getAttribute('color')
          })
          rockGeometry.set(source, geometry ??= source)
        }
        node.geometry = geometry
        if (node instanceof InstancedMesh && node.instanceColor) {
          const colors = node.instanceColor
          boundRockColors(colors, () => node.instanceColor = colors.clone() as typeof colors)
        }
      }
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
      if (!indexed.has(node.geometry)) {
        const result = indexStaticGeometry(node.geometry)
        if (result) staticGeometry.add(result)
        const normalized = normalizeExportNormals(result ?? node.geometry)
        if (normalized) staticGeometry.add(normalized)
        indexed.set(node.geometry, normalized ?? result ?? node.geometry)
      }
      node.geometry = indexed.get(node.geometry)!
      // Three installs an index across an asynchronous material write for
      // grouped, non-indexed geometry. Keep that change on the export clone.
      if (Array.isArray(node.material) && !node.geometry.index && !staticGeometry.has(node.geometry)) {
        const source: BufferGeometry = node.geometry
        let geometry = groupedGeometry.get(source)
        if (!geometry) {
          geometry = source.clone()
          staticGeometry.add(geometry)
          groupedGeometry.set(source, geometry)
        }
        node.geometry = geometry
      }
    }
    // Adjacent rock/soil chunks use independent accessors. Keep their
    // welded positions bit-identical through compact mesh encoding.
    node.userData = options.compact && node instanceof Mesh && node.userData.weldedTerrain === true
      ? { weldedTerrain: true } : {}
  }

  try {
    exportRoot.traverse(node => {
      if (isRenderHelper(node)) helpers.push(node)
      else if (node.userData.fluidDecoration) node.visible = true
    })
    for (const node of helpers) node.removeFromParent()
    exportRoot.traverseVisible(prepareEcologyGeometry)
    if (options.playerMasks?.length) {
      const { redactMaskedGeometry } = await import('./glb-privacy.js')
      const cover = redactMaskedGeometry(exportRoot, options.playerMasks, staticGeometry)
      if (cover) {
        coverMaterial = cover.material
        exportRoot = new Scene().add(exportRoot, cover)
      }
    }
    exportRoot.traverseVisible(prepareNode)
    const result = await new GLTFExporter().parseAsync(exportRoot, {
      binary: true, onlyVisible: true, maxTextureSize: options.compact ? 512 : Infinity,
    })
    if (!(result instanceof ArrayBuffer)) throw new Error('GLTFExporter did not return a binary GLB')
    return packStaticGlb(result, options)
  } finally {
    coverMaterial?.dispose()
    textures.dispose()
    for (const geometry of staticGeometry) geometry.dispose()
  }
}

export { createGlbExporter } from './glb-plugin.js'
export { prepareStaticGlbExport } from './glb-scene.js'
