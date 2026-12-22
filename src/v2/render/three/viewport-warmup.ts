import * as THREE from 'three'
import type { BuildSteps } from './build-steps.js'
import type { StaticPropBatches } from './static-prop-batches.js'
import { compileMaterials, releaseMaterial } from './material-link.js'
import { TreeShadowDepth } from './tree-shadow.js'
import { stagePackLayers } from './pack-layers.js'

interface WarmupOptions {
  pending?: THREE.Group
  upload?: boolean
  refraction?: boolean
  background?: boolean
  /** The medium compositor owns fog, including for transparent surfaces. */
  spatial?: boolean
  nearby?: readonly THREE.Mesh[]
  tools?: THREE.Group
  detail?: StaticPropBatches
}

/**
 * compileAsync alone misses depth passes, vertex uploads and driver work
 * deferred to the first draw. Warm the hidden viewport in small draws. The
 * renderer caches light state per scene, including for shadow programs.
 * Temporarily restrict its draw list for one synchronous draw at a time.
 */
export function warmViewport(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, linear: boolean,
  { pending, upload = !pending, refraction, background = !!pending, spatial = false, nearby, tools, detail }: WarmupOptions = {}): BuildSteps<void> {
  const lights: THREE.Light[] = []
  const objects: THREE.Object3D[] = []
  const variants = new Set<string>()
  const uploads: THREE.Object3D[] = []
  const buffers = new Set<THREE.BufferGeometry>()
  const depths = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshDepthMaterial>>()
  const textures = new Set<THREE.Texture>()
  const visited = new Set<THREE.Material>()
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
  // Snapshot while the actual viewport's batching and LOD choices are active.
  // Otherwise the original meshes are uploaded alongside their proxies.
  function collect(node: THREE.Object3D, tool = false, sample = false) {
    if (!sample && !node.layers.test(camera.layers)) return
    if (node instanceof THREE.Light) lights.push(node)
    else if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) {
      if (!tool && !spatial && !node.castShadow && node.frustumCulled && !frustum.intersectsObject(node)) return
      // This only chooses representative draws. Three still owns the complete
      // shader cache key and uploads unmatched variants on the real frame.
      const materials: THREE.Material[] = Array.isArray(node.material) ? node.material : [node.material]
      const keys = materials.map(material => {
        const m = material as THREE.MeshStandardMaterial
        // Geometry and shader variants can match while their maps differ.
        // Stage those uploads separately, even for shared GLB geometry.
        if (upload && !visited.has(m)) {
          visited.add(m)
          for (const map of [m.map, m.normalMap, m.bumpMap, m.roughnessMap, m.metalnessMap, m.emissiveMap, m.alphaMap, m.aoMap]) {
            if (map?.image && map.version && !map.isRenderTargetTexture) textures.add(map)
          }
        }
        return [material.type, material.customProgramCacheKey(), m.vertexColors, m.side, m.transparent,
          m.alphaTest, !!m.map, !!m.normalMap, !!m.bumpMap, !!m.roughnessMap, !!m.metalnessMap, !!m.emissiveMap,
          m.flatShading, m.fog, m.toneMapped, m.forceSinglePass].join(':')
      })
      const key = [node instanceof THREE.InstancedMesh, node instanceof THREE.InstancedMesh && !!node.instanceColor,
        node instanceof THREE.BatchedMesh, node instanceof THREE.SkinnedMesh, node.castShadow, node.customDepthMaterial?.customProgramCacheKey(),
        node.geometry.attributes.color?.itemSize, ...Object.keys(node.geometry.attributes), ...keys].join('|')
      if (variants.has(key)) {
        if (upload && !sample && !buffers.has(node.geometry)) uploads.push(node)
      } else {
        variants.add(key)
        objects.push(node)
        // Decals and imported fittings may leave a batch when the first
        // roof is clipped, or when an asynchronous model finishes loading.
        const m = node.material
        if (spatial && node instanceof THREE.InstancedMesh && (
          m instanceof THREE.MeshBasicMaterial && m.transparent && m.vertexColors && node.geometry.hasAttribute('color')
          || m instanceof THREE.MeshStandardMaterial && m.map && m.normalMap && m.roughnessMap && m.metalnessMap)) {
          const source = new THREE.Mesh(node.geometry, node.material)
          source.castShadow = node.castShadow
          source.receiveShadow = node.receiveShadow
          collect(source, true, true)
        }
        // compileAsync ignores customDepthMaterial. Submit a proxy with
        // the PCF pass's real alpha and culling settings before the first
        // hidden draw, including crowns on a secondary terrain layer.
        if (spatial && !background && !pending && renderer.shadowMap.enabled && node instanceof THREE.Mesh
          && node.castShadow && node.customDepthMaterial instanceof TreeShadowDepth && m instanceof THREE.MeshStandardMaterial) {
          const instanced = node instanceof THREE.InstancedMesh
          const side = m.shadowSide ?? (m.side === THREE.DoubleSide ? m.side : m.side === THREE.FrontSide ? THREE.BackSide : THREE.FrontSide)
          const alphaTest = m.alphaToCoverage ? .5 : m.alphaTest
          const slot = [instanced, side, !!m.map, !!m.alphaMap, alphaTest].join(':')
          if (!depths.has(slot)) {
            const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side, alphaTest, map: m.map, alphaMap: m.alphaMap })
            depth.onBeforeCompile = node.customDepthMaterial.onBeforeCompile
            depths.set(slot, instanced ? new THREE.InstancedMesh(node.geometry, depth, 1) : new THREE.Mesh(node.geometry, depth))
          }
        }
      }
      buffers.add(node.geometry)
    }
  }
  if (pending) {
    pending.updateMatrixWorld()
    pending.traverseVisible(collect)
  }
  // Linear colour is also used by ordinary post-processing. Only a newly
  // introduced refraction pass needs variants of the existing drawing list.
  scene.traverseVisible(node => {
    if (!pending || refraction || node instanceof THREE.Light) collect(node)
  })
  // A distant overview hides the detailed batches. Include their material
  // variants so zooming in never waits for the first tree/shadow shader.
  if (detail && !detail.group.visible) detail.visitDetail(node => collect(node, true))
  tools?.traverse(node => collect(node, true))
  // Compile one non-instanced representative per variant. The other
  // instances already own the geometry and must not be rendered again.
  if (nearby) for (const source of nearby) collect(source, true, true)
  if (!pending && upload) stagePackLayers(renderer, visited, textures)
  // Existing streets already have their material programs. Batch their
  // replacement geometry without waiting on a second shader compile pass.
  const warmCount = pending && upload ? 0 : objects.length
  objects.push(...uploads)
  return spatial ? withoutFog() : drawBatches()

  // WebGL's program cache key includes USE_FOG. The optical path disables
  // scene fog during both draws. Restore it before EVERY cooperative yield.
  function* withoutFog(): BuildSteps<void> {
    const steps = drawBatches()
    let flush: boolean | void = false
    try {
      for (;;) {
        const fog = scene.fog
        let step
        try {
          scene.fog = null
          step = steps.next(flush)
        } finally { scene.fog = fog }
        if (step.done) return
        flush = yield step.value
      }
    } finally { steps.return() }
  }

  function* drawBatches(): BuildSteps<void> {
    const target = linear ? new THREE.WebGLRenderTarget(1, 1) : null
    const previous = renderer.getRenderTarget()
    const viewport = renderer.getViewport(new THREE.Vector4())
    const shadows = lights.flatMap(light => light instanceof THREE.DirectionalLight && light.castShadow
      ? [{ size: light.shadow.mapSize, restore: light.shadow.mapSize.clone() }] : [])
    try {
      const parallel = renderer.extensions.has('KHR_parallel_shader_compile')
      let compiling = 0
      let failure: unknown
      if (warmCount && (parallel || background)) {
        const { children } = scene
        const groupSize = background ? 3 : spatial ? 12 : 6
        const compile = objects.slice(0, warmCount)
        if (shadows.length) compile.unshift(...depths.values())
        // Match the actual light budget, target colour space and instancing.
        // Poll without issuing the first draw (which asks for LINK_STATUS).
        for (let start = 0; start < compile.length; start += groupSize) {
          try {
            scene.children = [...lights, ...compile.slice(start, start + groupSize)]
            if (target) renderer.setRenderTarget(target)
            if (parallel) {
              compiling++
              compileMaterials(renderer, scene, camera).then(() => { compiling-- }, error => { failure = error; compiling-- })
            } else {
              // ANGLE can queue links even when the parallel extension is
              // absent. Give the driver time before the first uniform query.
              renderer.compile(scene, camera)
              renderer.getContext().flush()
            }
          } finally {
            if (target) renderer.setRenderTarget(previous)
            scene.children = children
          }
          // Keep the compile queue bounded on drivers which otherwise block
          // subsequent unrelated commands on the same WebGL context.
          if (start + groupSize < compile.length || !parallel) {
            // Start another small batch within the current build slice if
            // there is room in the driver's asynchronous link queue.
            const bounded = background || !spatial || !parallel || compiling >= 3
            if (yield bounded ? 'frame' : undefined) break
          }
          if (background && compiling) {
            while (compiling) if (yield 'frame') break
            if (failure) throw failure
          }
        }
      }
      // These uploads do not require a linked shader. Overlap their costly
      // image decode and mip generation with the parallel compile queue.
      for (const map of textures) {
        if (failure) throw failure
        renderer.initTexture(map)
        yield
      }
      while (compiling) if (yield 'frame') break
      if (failure) throw failure
      let start = 0
      while (start < objects.length) {
        const end = start < warmCount
          ? Math.min(warmCount, start + (spatial && !background && parallel ? 4 : 1))
          : Math.min(objects.length, start + 64)
        const { children, matrixWorldAutoUpdate } = scene
        const autoClear = renderer.autoClear
        const updateShadows = renderer.shadowMap.autoUpdate
        // The batching scope hides its wall proxies as soon as the draw
        // callback returns. Restore only the selected proxy for this draw.
        const batch = objects.slice(start, end)
        const hidden = batch.filter(node => !node.visible)
        // The representative can be outside the overview camera or its
        // shadow frustum. Force only that sample through the hidden draw.
        const culled = start < warmCount ? batch.filter(node => node.frustumCulled) : []
        for (const node of culled) node.frustumCulled = false
        for (const node of hidden) node.visible = true
        scene.matrixWorldAutoUpdate = false
        scene.children = [...lights, ...batch]
        try {
          if (background) renderer.autoClear = false
          // A pending surface shares the live lights. A replacement viewport
          // has its own sun and can safely prepare its shadow programs too.
          if (pending) renderer.shadowMap.autoUpdate = false
          else for (const { size } of shadows) size.set(16, 16)
          if (target) renderer.setRenderTarget(target)
          else renderer.setViewport(0, 0, 0, 0)
          renderer.render(scene, camera)
        } finally {
          if (target) renderer.setRenderTarget(previous)
          else renderer.setViewport(viewport)
          for (const { size, restore } of shadows) size.copy(restore)
          renderer.autoClear = autoClear
          renderer.shadowMap.autoUpdate = updateShadows
          for (const node of hidden) node.visible = false
          for (const node of culled) node.frustumCulled = true
          scene.children = children
          scene.matrixWorldAutoUpdate = matrixWorldAutoUpdate
        }
        start = end
        // Bound the upload backlog. A single long command queue can prevent
        // the browser compositor from presenting even an unrelated 2D frame.
        if (upload && start > warmCount && ((start - warmCount) % 384 === 0 || start === objects.length)) {
          yield* waitForUploads(renderer)
        } else yield
      }
    } finally {
      for (const sample of depths.values()) releaseMaterial(sample.material)
      target?.dispose()
    }
  }
}

function* waitForUploads(renderer: THREE.WebGLRenderer): BuildSteps<void> {
  const gl = renderer.getContext() as WebGL2RenderingContext
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (fence) {
    try {
      gl.flush()
      const deadline = performance.now() + 250
      while (performance.now() < deadline && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
        if (yield 'frame') break
      }
    } finally {
      gl.deleteSync(fence)
    }
  }
}
