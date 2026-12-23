import * as THREE from 'three'
import type { BuildSteps } from './build-steps.js'
import type { StaticPropBatches } from './static-prop-batches.js'
import { compileMaterials, releaseMaterial } from './material-link.js'
import { TreeShadowDepth } from './tree-shadow.js'
import { stagePackLayers } from './pack-layers.js'
import type { ResourceTracker } from './resource-tracker.js'
import { collectRockCustomTextures } from './rock-pbr.js'
import { uploadRockCustomTexture } from './rock-pbr-resources.js'

interface WarmupOptions {
  pending?: THREE.Group
  upload?: boolean
  rockTrackers?: readonly ResourceTracker[]
  refraction?: boolean
  background?: boolean
  /** The medium compositor owns fog, including for transparent surfaces. */
  spatial?: boolean
  nearby?: readonly THREE.Mesh[]
  tools?: THREE.Group
  detail?: StaticPropBatches
  /** Source geometry which can replace a proxy at a closer camera. */
  residentSources?: readonly THREE.Group[]
  /** Detached samples which must reach the bounded first-draw list. */
  priority?: readonly THREE.Object3D[]
  stageOptics?: (samples: THREE.Group) => void
  target?: THREE.WebGLRenderTarget
  /** A replacement can link its programs while the outgoing textures are live. */
  programsOnly?: boolean
}

type Drawable = THREE.Mesh | THREE.Line | THREE.Points
type Candidate = { node: Drawable; sample: boolean; compileOnly: boolean }

/**
 * compileAsync alone misses depth passes, vertex uploads and driver work
 * deferred to the first draw. Warm the hidden viewport in small draws. The
 * renderer caches light state per scene, including for shadow programs.
 * Temporarily restrict its draw list for one synchronous draw at a time.
 */
export function warmViewport(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, linear: boolean,
  { pending, upload = !pending, rockTrackers, refraction, background = !!pending, spatial = false, nearby, tools, detail, residentSources,
    priority, stageOptics, target: sharedTarget, programsOnly = false }: WarmupOptions = {}): BuildSteps<void> {
  const lights: THREE.Light[] = []
  const candidates: Candidate[] = [], transparent: Candidate[] = [], visible: Candidate[] = []
  const textures = new Set<THREE.Texture>()
  const materials = new Set<THREE.Material>()
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
  // Snapshot while the actual viewport's batching and LOD choices are active.
  // Otherwise the original meshes are uploaded alongside their proxies.
  function collect(node: THREE.Object3D, tool = false, sample = false, compileOnly = false, inScene = false) {
    if (!sample && !node.layers.test(camera.layers)) return
    if (node instanceof THREE.Light) lights.push(node)
    else if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) {
      const ecology = node instanceof THREE.Mesh && node.geometry.hasAttribute('aEcoWind')
      if (!tool && !spatial && !ecology && !node.castShadow && node.frustumCulled && !frustum.intersectsObject(node)) return
      if (node instanceof THREE.Points && node.geometry.drawRange.count === 0) return
      const assigned = Array.isArray(node.material) ? node.material : [node.material]
      const queue = spatial && inScene && (!node.frustumCulled || frustum.intersectsObject(node))
        ? assigned.some(m => m.transparent) ? transparent : visible : candidates
      queue.push({ node, sample, compileOnly })
      if (upload && !compileOnly) for (const m of assigned) {
        if (materials.has(m)) continue
        materials.add(m)
        const surface = m as THREE.MeshStandardMaterial
        for (const map of [surface.map, surface.normalMap, surface.bumpMap, surface.roughnessMap, surface.metalnessMap,
          surface.emissiveMap, surface.alphaMap, surface.aoMap, surface.displacementMap]) {
          if (map?.image && map.version && !map.isRenderTargetTexture) textures.add(map)
        }
      }
    }
  }
  for (const root of priority ?? []) root.traverse(node => collect(node, true, true))
  const priorityCount = candidates.length
  if (pending) {
    pending.updateMatrixWorld()
    pending.traverseVisible(node => collect(node))
  }
  // Linear colour is also used by ordinary post-processing. Only a newly
  // introduced refraction pass needs variants of the existing drawing list.
  scene.traverseVisible(node => {
    if (!pending || refraction || node instanceof THREE.Light) collect(node, false, false, false, !pending)
  })
  // A distant overview hides the detailed batches. Include their material
  // variants so zooming in never waits for the first tree/shadow shader.
  if (detail && !detail.group.visible) detail.visitDetail(node => collect(node, true))
  // Compile one non-instanced representative per variant. The other
  // instances already own the geometry and must not be rendered again.
  if (nearby) for (const source of nearby) collect(source, true, true)
  if (residentSources) for (const root of residentSources) root.traverse(node => {
    if (node instanceof THREE.Mesh && (node instanceof THREE.InstancedMesh || node.geometry.hasAttribute('color'))) {
      collect(node, true, true)
    }
  })
  // Editor stand-ins submit their programs without filling viewport draw
  // slots or uploading maps that no resident floor uses.
  tools?.traverse(node => collect(node, true, spatial, spatial))
  const ordered = [...candidates.slice(0, priorityCount), ...transparent, ...visible, ...candidates.slice(priorityCount)]
  // An array may split two materials that looked identical with ordinary
  // samplers. Optics also captures the upstream key when it wraps a shader.
  if (!pending && upload) stagePackLayers(renderer, materials, textures)
  const customTextures = new Set<THREE.Texture>()
  for (const tracker of rockTrackers ?? []) {
    for (const map of collectRockCustomTextures(tracker)) {
      if (map.image && map.version && !map.isRenderTargetTexture) {
        customTextures.add(map)
        textures.delete(map)
      }
    }
  }
  if (stageOptics) {
    const stage = new THREE.Group()
    stage.children = ordered.map(({ node }) => node)
    stageOptics(stage)
  }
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
    const target = linear ? sharedTarget ?? new THREE.WebGLRenderTarget(1, 1) : null
    const previous = renderer.getRenderTarget()
    const viewport = renderer.getViewport(new THREE.Vector4())
    const shadows = lights.flatMap(light => light instanceof THREE.DirectionalLight && light.castShadow ? [light.shadow] : [])
    const objects: Drawable[] = []
    const compileOnly = new Set<Drawable>()
    const variants = new Set<string>(), materialKeys = new Map<THREE.Material, string>(), shaderKeys = new Map<string, number>()
    const uploads: Drawable[] = [], buffers = new Set<THREE.BufferGeometry>()
    const depths = new Map<string, { node: THREE.Mesh; sample: THREE.Mesh<THREE.BufferGeometry, THREE.MeshDepthMaterial> }>()
    const prepareDepth = (spatial || priorityCount > 0) && !pending && renderer.shadowMap.enabled
    try {
      let firstDraws = 0
      for (let i = 0; i < ordered.length; i++) {
        const { node, sample, compileOnly: programOnly } = ordered[i]
        const count = objects.length
        represent(node, sample, programOnly)
        if (i < priorityCount) firstDraws += objects.length - count
        if (i % 256 === 255) yield
      }
      // Pending replacement geometry reuses the live material programs.
      let warmCount = pending && upload ? 0 : objects.length
      objects.push(...uploads)
      const parallel = renderer.extensions.has('KHR_parallel_shader_compile')
      let compiling = 0
      let failure: unknown
      // A texture upload can drain ANGLE's queued commands. Finish staging
      // maps before the broad link batch when the driver cannot poll links.
      if (!programsOnly && !parallel && spatial) yield* uploadMaps()
      const depthSamples = shadows.length ? Array.from(depths.values(), entry => entry.sample) : []
      if (depthSamples.length || warmCount && (parallel || background || spatial || programsOnly || firstDraws > 0)) {
        const { children } = scene
        const groupSize = background ? 3 : spatial ? 12 : 6
        const compile = [...objects.slice(0, firstDraws), ...depthSamples, ...objects.slice(firstDraws, warmCount)]
        // Match the actual light budget, target colour space and instancing.
        // Poll without issuing the first draw (which asks for LINK_STATUS).
        for (let start = 0; start < compile.length; start += groupSize) {
          try {
            scene.children = [...lights, ...compile.slice(start, start + groupSize)]
            if (target) renderer.setRenderTarget(target)
            const job = compileMaterials(renderer, scene, camera)
            if (parallel) {
              compiling++
              job.then(() => { compiling-- }, error => { failure = error; compiling-- })
            } else {
              // ANGLE can queue links even when the parallel extension is
              // absent. Give the driver time before the first uniform query.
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
            const bounded = background || !spatial || compiling >= 3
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
      if (!programsOnly && (parallel || !spatial)) yield* uploadMaps()
      while (compiling) if (yield 'frame') break
      if (failure) throw failure
      if (programsOnly) return
      const draws = compileOnly.size ? objects.filter(node => !compileOnly.has(node)) : objects
      warmCount = Math.max(0, warmCount - compileOnly.size)
      // Shader linking covers every distinct material above. A hidden warm
      // draw only needs a bounded representative set for geometry uploads. The
      // rest can upload on its first visible draw, avoiding a long startup
      // queue on large multi-floor worlds.
      const renderLimit = spatial ? Math.min(draws.length, background ? 128 : 64) : draws.length
      const warmShadows = new Set(shadows.length ? Array.from(depths.values(), entry => entry.node) : [])
      // The first depth warm draw can allocate the final live shadow target.
      // Later colour draws keep sampling it without clearing or resizing it.
      let start = 0
      while (start < renderLimit) {
        const end = start < firstDraws ? start + 1 : start < warmCount
          ? Math.min(renderLimit, warmCount, start + (spatial && !background && parallel ? 4 : 1))
          : Math.min(renderLimit, start + 64)
        const { children, matrixWorldAutoUpdate } = scene
        const autoClear = renderer.autoClear
        const { autoUpdate: updateShadows, needsUpdate: updateNeeded } = renderer.shadowMap
        // The batching scope hides its wall proxies as soon as the draw
        // callback returns. Restore only the selected proxy for this draw.
        const batch = draws.slice(start, end)
        const drawShadow = !pending && (!prepareDepth || batch.some(node => node instanceof THREE.Mesh && warmShadows.delete(node)))
        const sizes = drawShadow && (background || !prepareDepth) ? shadows.map(shadow => shadow.mapSize.clone()) : undefined
        const shadowUpdates = drawShadow ? shadows.map(shadow => shadow.needsUpdate) : undefined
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
          if (!drawShadow) renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false
          if (sizes) for (const shadow of shadows) shadow.mapSize.set(16, 16)
          if (target) renderer.setRenderTarget(target)
          else renderer.setViewport(0, 0, 0, 0)
          renderer.render(scene, camera)
        } finally {
          if (target) renderer.setRenderTarget(previous)
          else renderer.setViewport(viewport)
          sizes?.forEach((size, i) => shadows[i].mapSize.copy(size))
          shadowUpdates?.forEach((update, i) => { shadows[i].needsUpdate = update })
          renderer.autoClear = autoClear
          renderer.shadowMap.autoUpdate = updateShadows
          renderer.shadowMap.needsUpdate = updateNeeded
          for (const node of hidden) node.visible = false
          for (const node of culled) node.frustumCulled = true
          scene.children = children
          scene.matrixWorldAutoUpdate = matrixWorldAutoUpdate
        }
        start = end
        // Bound the upload backlog. A single long command queue can prevent
        // the browser compositor from presenting even an unrelated 2D frame.
        if (upload && start > warmCount && ((start - warmCount) % 384 === 0 || start === draws.length)) {
          yield* waitForUploads(renderer)
        } else yield
      }
    } finally {
      for (const { sample } of depths.values()) {
        releaseMaterial(sample.material)
        if (sample instanceof THREE.InstancedMesh) sample.dispose()
      }
      if (target !== sharedTarget) target?.dispose()
    }

    function* uploadMaps(): BuildSteps<void> {
      for (const map of customTextures) {
        uploadRockCustomTexture(renderer, map)
        yield
      }
      for (const map of textures) {
        renderer.initTexture(map)
        yield
      }
    }

    function represent(node: Drawable, sample: boolean, programOnly: boolean) {
      const assigned = Array.isArray(node.material) ? node.material : [node.material]
      const keys = assigned.map(material => {
        let key = materialKeys.get(material)
        if (key !== undefined) return key
        const m = material as THREE.MeshStandardMaterial
        let shader: number | undefined
        if (material instanceof THREE.ShaderMaterial) {
          const source = material.vertexShader + '\u0000' + material.fragmentShader
          shader = shaderKeys.get(source)
          if (shader === undefined) shaderKeys.set(source, shader = shaderKeys.size)
        }
        key = [m.type, shader, JSON.stringify(m.defines), m.customProgramCacheKey(), m.vertexColors, m.side, m.transparent, m.blending,
          m.alphaTest, m.alphaToCoverage, m.alphaHash, m.map?.channel, m.normalMap?.channel, m.bumpMap?.channel,
          m.roughnessMap?.channel, m.metalnessMap?.channel, m.emissiveMap?.channel, m.alphaMap?.channel, m.aoMap?.channel,
          m.displacementMap?.channel, m.normalMapType, m.flatShading, m.fog, m.toneMapped, m.forceSinglePass, m.premultipliedAlpha,
          material instanceof THREE.ShaderMaterial && material.glslVersion].join(':')
        materialKeys.set(material, key)
        return key
      })
      // This only chooses representative draws. Three owns the final key.
      const instanced = node instanceof THREE.InstancedMesh
      const key = [node.type, instanced, instanced && !!node.instanceColor, node instanceof THREE.BatchedMesh,
        node instanceof THREE.SkinnedMesh, node.geometry.attributes.color?.itemSize,
        ...Object.keys(node.geometry.attributes), ...keys].join('|')
      const m = node.material
      const ecologyDepth = node instanceof THREE.Mesh && node.customDepthMaterial?.userData.ecologyShadowDepth === true
      const newDepth = (prepareDepth || ecologyDepth && renderer.shadowMap.enabled) && node instanceof THREE.Mesh &&
        node.castShadow && m instanceof THREE.MeshStandardMaterial && collectDepth(node, m)
      if (!variants.has(key)) {
        variants.add(key)
        objects.push(node)
        if (programOnly) compileOnly.add(node)
        // Decals and fittings can leave a batch when a roof is clipped.
        if (spatial && instanced && (
          m instanceof THREE.MeshBasicMaterial && m.transparent && m.vertexColors && node.geometry.hasAttribute('color')
          || m instanceof THREE.MeshStandardMaterial && m.map && m.normalMap && m.roughnessMap && m.metalnessMap)) {
          const source = new THREE.Mesh(node.geometry, m)
          source.castShadow = node.castShadow
          source.receiveShadow = node.receiveShadow
          represent(source, true, programOnly)
        }
      } else if (newDepth && !programOnly) objects.push(node)
      else if (upload && !sample && !buffers.has(node.geometry)) uploads.push(node)
      buffers.add(node.geometry)
    }

    function collectDepth(node: THREE.Mesh, m: THREE.MeshStandardMaterial) {
      const custom = node.customDepthMaterial
      if (custom && (!(custom instanceof THREE.MeshDepthMaterial) ||
        !(custom instanceof TreeShadowDepth) && custom.userData.ecologyShadowDepth !== true)) return
      const instanced = node instanceof THREE.InstancedMesh
      const vsm = renderer.shadowMap.type === THREE.VSMShadowMap
      const side = m.shadowSide ?? (vsm || m.side === THREE.DoubleSide ? m.side : m.side === THREE.FrontSide ? THREE.BackSide : THREE.FrontSide)
      const alphaTest = m.alphaToCoverage ? .5 : m.alphaTest
      const depthPacking = custom?.depthPacking ?? THREE.BasicDepthPacking
      const slot = [node.type, instanced, instanced && !!node.instanceColor, side, m.map?.channel, m.alphaMap?.channel, m.displacementMap?.channel,
        custom?.customProgramCacheKey(), depthPacking, alphaTest > 0].join(':')
      if (depths.has(slot)) return
      const depth = new THREE.MeshDepthMaterial({ depthPacking, side, alphaTest, map: m.map, alphaMap: m.alphaMap,
        displacementMap: m.displacementMap, displacementScale: m.displacementScale, displacementBias: m.displacementBias })
      if (custom) {
        depth.onBeforeCompile = custom.onBeforeCompile
        depth.customProgramCacheKey = () => custom.customProgramCacheKey()
      }
      const sample = instanced ? new THREE.InstancedMesh(node.geometry, depth, 1) : new THREE.Mesh(node.geometry, depth)
      if (sample instanceof THREE.InstancedMesh && instanced && node.instanceColor) sample.setColorAt(0, new THREE.Color(1, 1, 1))
      depths.set(slot, { node, sample })
      return true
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
