import * as THREE from 'three'
import type { A4WarmupJob } from './a4-contract.js'
import { warmA4Programs } from './a4-warmup.js'
import type { BuildSteps } from './build-steps.js'
import type { StaticPropBatches } from './static-prop-batches.js'
import { collectPrograms, compileMaterials, initializePrograms, releaseMaterial, waitForUploads, type Program } from './material-link.js'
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
  a4Jobs?: readonly A4WarmupJob[]
  /** CPU-only work which can run while the driver links viewport programs. */
  duringLink?: BuildSteps<void>
  target?: THREE.WebGLRenderTarget
  /** A replacement can link its programs while the outgoing textures are live. */
  programsOnly?: boolean
  /** Keep link-only depth samples alive until the mounted caster uses them. */
  owner?: ResourceTracker
  /** The authorized, outgoing scene stays interactive during preparation. */
  replacement?: THREE.Scene
}

type Drawable = THREE.Mesh | THREE.Line | THREE.Points
type Candidate = { node: Drawable; sample: boolean; compileOnly: boolean }

// r187 shares a WebGLTexture for identical Source/sampler pairs. Acquire the
// replacement's own reference before retiring the old material. Never copy a
// driver handle or a property record between textures, renderers or contexts.
function samplerKey(t: THREE.Texture) {
  return [t.wrapS, t.wrapT, 'wrapR' in t ? t.wrapR : 0, t.magFilter, t.minFilter, t.anisotropy,
    t.internalFormat, t.format, t.type, t.generateMipmaps, t.mipmapsAutoUpdate,
    t.premultiplyAlpha, t.flipY, t.unpackAlignment, t.colorSpace].join()
}

function* retainMaps(renderer: THREE.WebGLRenderer, live: THREE.Scene, maps: Set<THREE.Texture>): BuildSteps<void> {
  const sources = new Map<THREE.Texture['source'], Set<string>>()
  const seen = new Set<THREE.Material>()
  live.traverse(node => {
    if (!(node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points)) return
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
      if (seen.has(m)) continue
      seen.add(m)
      const surface = m as THREE.MeshStandardMaterial
      for (const t of [surface.map, surface.normalMap, surface.bumpMap, surface.roughnessMap, surface.metalnessMap,
        surface.emissiveMap, surface.alphaMap, surface.aoMap, surface.displacementMap]) {
        if (!t || !renderer.properties.has(t)) continue
        const state = renderer.properties.get(t) as { __webglTexture?: WebGLTexture; __cacheKey?: string }
        if (!state.__webglTexture || !state.__cacheKey) continue
        let keys = sources.get(t.source)
        if (!keys) sources.set(t.source, keys = new Set())
        keys.add(state.__cacheKey)
      }
    }
  })
  yield
  for (const t of maps) {
    if (!sources.get(t.source)?.has(samplerKey(t))) continue
    renderer.initTexture(t)
    yield
  }
  // New pack arrays are the most expensive remaining uploads. Allow only
  // spare slots, with headroom for the live shadow and mirror targets.
  for (const t of maps) {
    if (renderer.info.memory.textures >= 56) break
    if (t instanceof THREE.DataArrayTexture && !renderer.properties.has(t)) {
      renderer.initTexture(t)
      yield
    }
  }
}

/**
 * compileAsync alone misses depth passes, vertex uploads and driver work
 * deferred to the first draw. Warm the hidden viewport in small draws. The
 * renderer caches light state per scene, including for shadow programs.
 * Temporarily restrict its draw list for one synchronous draw at a time.
 */
export function warmViewport(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, linear: boolean,
  { pending, upload = !pending, rockTrackers, refraction, background = !!pending, spatial = false, nearby, tools, detail, residentSources,
    priority, stageOptics, a4Jobs, duringLink, target: sharedTarget, programsOnly = false, owner, replacement }: WarmupOptions = {}): BuildSteps<void> {
  const lights: THREE.Light[] = []
  const candidates: Candidate[] = [], transparent: Candidate[] = [], visible: Candidate[] = []
  const textures = new Set<THREE.Texture>()
  const materials = new Set<THREE.Material>()
  const pendingBuffers = new Set<Drawable>()
  const collected = new Set<Drawable>()
  const staticBuffers = new Set<THREE.BufferGeometry>()
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
  // Snapshot while the actual viewport's batching and LOD choices are active.
  // Otherwise the original meshes are uploaded alongside their proxies.
  function collect(node: THREE.Object3D, tool = false, sample = false, compileOnly = false, inScene = false) {
    if (!sample && !node.layers.test(camera.layers)) return
    if (node instanceof THREE.Light) lights.push(node)
    else if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) {
      // Resident sources also contain the visible proxies and nearby trees.
      // A detached sample must never displace a real upload or a depth draw.
      if (sample && collected.has(node)) return
      const ecology = node instanceof THREE.Mesh && node.geometry.hasAttribute('aEcoWind')
      if (!tool && !spatial && !ecology && !node.castShadow && node.frustumCulled && !frustum.intersectsObject(node)) return
      if (node instanceof THREE.Points && node.geometry.drawRange.count === 0) return
      const assigned = Array.isArray(node.material) ? node.material : [node.material]
      const queue = spatial && inScene && (!node.frustumCulled || frustum.intersectsObject(node))
        ? assigned.some(m => m.transparent) ? transparent : visible : candidates
      queue.push({ node, sample, compileOnly })
      collected.add(node)
      if (owner && (replacement || spatial) && inScene && !node.children.length && !sample && !(node instanceof THREE.SkinnedMesh)
        && !(node instanceof THREE.BatchedMesh) && node.geometry.hasAttribute('position')) {
        // Ordinary drawables upload only the shared geometry. An instanced
        // mesh always needs its own matrices and optional instance colours.
        if (node instanceof THREE.InstancedMesh || !staticBuffers.has(node.geometry)) pendingBuffers.add(node)
        staticBuffers.add(node.geometry)
      }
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
    const materialSamples: Drawable[] = []
    const variants = new Set<string>(), materialKeys = new Map<THREE.Material, string>(), shaderKeys = new Map<string, number>()
    const uploads: Drawable[] = [], buffers = new Set<THREE.BufferGeometry>()
    const depths = new Map<string, { node: THREE.Mesh; sample: THREE.Mesh<THREE.BufferGeometry, THREE.MeshDepthMaterial> }>()
    const prepareDepth = (spatial || priorityCount > 0) && !pending && renderer.shadowMap.enabled
    const a4Warmup = a4Jobs?.length ? new AbortController() : undefined
    const programs = new Set<Program>()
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
      function track(job: Promise<unknown>) {
        compiling++
        job.then(() => { compiling-- }, error => { failure = error; compiling-- })
      }
      // A texture upload can drain ANGLE's queued commands. Finish staging
      // maps before the broad link batch when the driver cannot poll links.
      if (!programsOnly && !parallel && spatial) yield* uploadMaps()
      const depthSamples = shadows.length ? Array.from(depths.values(), entry => entry.sample) : []
      if (depthSamples.length || warmCount && (parallel || background || spatial || programsOnly || firstDraws > 0)) {
        const { children } = scene
        const groupSize = background ? 3 : spatial ? 12 : 6
        const compile = [...objects.slice(0, firstDraws), ...depthSamples, ...objects.slice(firstDraws, warmCount), ...materialSamples]
        // Match the actual light budget, target colour space and instancing.
        // Poll without issuing the first draw (which asks for LINK_STATUS).
        for (let start = 0; start < compile.length; start += groupSize) {
          try {
            scene.children = [...lights, ...compile.slice(start, start + groupSize)]
            if (target) renderer.setRenderTarget(target)
            if (renderer.properties && renderer.info?.programs) {
              // compile() takes a synchronous snapshot. Cancellation just
              // drops this reference set, with no late poll of a dead context.
              collectPrograms(renderer, renderer.compile(scene, camera), programs)
            } else {
              const job = compileMaterials(renderer, scene, camera)
              if (parallel) track(job)
            }
            if (!parallel) {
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
            const bounded = replacement ? false : background || !spatial || compiling >= 3
            if (yield bounded ? 'frame' : undefined) break
          }
          if (programs.size && background && programs.size >= 9 && parallel) yield* initializePrograms(renderer, programs)
          if (background && compiling) {
            while (compiling) if (yield 'frame') break
            if (failure) throw failure
          }
        }
      }
      if (a4Jobs && a4Warmup) {
        const job = warmA4Programs(renderer, a4Jobs, a4Warmup.signal)
        if (job) track(job)
      }
      // Even drivers without KHR_parallel_shader_compile can link off-thread.
      // Image uploads and the first buffer allocation can otherwise drain the
      // command queue before the public scene's CPU work gets a turn.
      if (duringLink) {
        if (parallel && programs.size) renderer.getContext().flush()
        yield* duringLink
      }
      // These uploads do not require a linked shader. Overlap their costly
      // image decode and mip generation with the parallel compile queue.
      if (!programsOnly && (parallel || !spatial)) yield* uploadMaps()
      if (replacement && renderer instanceof THREE.WebGLRenderer) {
        yield* retainMaps(renderer, replacement, textures)
        // Contact fields are per-projection array textures. Use only spare
        // slots after retaining the shared packs and before the upload fence.
        for (const map of customTextures) {
          if (renderer.info.memory.textures >= 56) break
          if (map instanceof THREE.DataArrayTexture) {
            uploadRockCustomTexture(renderer, map)
            yield
          }
        }
      }
      if (pendingBuffers.size && renderer instanceof THREE.WebGLRenderer) {
        // A large bufferData can synchronously drain all earlier shader and
        // texture commands. Poll the queue before allocating the first buffer.
        if (spatial && !replacement) yield* waitForUploads(renderer)
        yield* uploadBuffers()
      }
      while (compiling) if (yield 'frame') break
      if (failure) throw failure
      if (programs.size) {
        if (!parallel && replacement || spatial && !replacement && pendingBuffers.size && renderer instanceof THREE.WebGLRenderer) {
          yield* waitForUploads(renderer)
        }
        yield* initializePrograms(renderer, programs)
      }
      if (replacement && renderer instanceof THREE.WebGLRenderer) yield* waitForUploads(renderer)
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
          ? Math.min(renderLimit, warmCount, start + (spatial && !background ? 6 : 1))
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
      // Let the driver drain the hidden draws before the full-resolution
      // frame starts uploading uniforms and allocating shadow targets.
      if (spatial && owner && !pending && !replacement && renderer instanceof THREE.WebGLRenderer) yield* waitForUploads(renderer)
    } finally {
      a4Warmup?.abort()
      for (const { sample } of depths.values()) {
        // No actual depth draw on the detached path. Hold the depth program
        // through the swap so the first shadow draw can acquire it.
        if (owner) owner.onDispose(() => releaseMaterial(sample.material))
        else releaseMaterial(sample.material)
        if (sample instanceof THREE.InstancedMesh) sample.dispose()
      }
      if (target !== sharedTarget) target?.dispose()
    }

    function* uploadBuffers(): BuildSteps<void> {
      // WebGLRenderer projects a visible mesh and updates its buffers before
      // considering material visibility. Submit only leaves, with every
      // material hidden. No draws, target allocations or shadow refreshes.
      const list = [...pendingBuffers]
      for (let i = 0; i < list.length; i += 48) {
        const batch = list.slice(i, i + 48)
        const { children, matrixWorldAutoUpdate, background } = scene
        const { autoClear, shadowMap } = renderer
        const { autoUpdate, needsUpdate } = shadowMap
        const hidden = new Set<THREE.Material>()
        const restored: Drawable[] = []
        const culled: Drawable[] = []
        try {
          for (const node of batch) {
            if (!node.visible) { restored.push(node); node.visible = true }
            if (node.frustumCulled) { culled.push(node); node.frustumCulled = false }
            for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
              if (m.visible) { hidden.add(m); m.visible = false }
            }
          }
          scene.children = batch
          scene.background = null
          scene.matrixWorldAutoUpdate = false
          renderer.autoClear = shadowMap.autoUpdate = shadowMap.needsUpdate = false
          renderer.render(scene, camera)
        } finally {
          for (const m of hidden) m.visible = true
          for (const node of restored) node.visible = false
          for (const node of culled) node.frustumCulled = true
          scene.children = children
          scene.background = background
          scene.matrixWorldAutoUpdate = matrixWorldAutoUpdate
          renderer.autoClear = autoClear
          shadowMap.autoUpdate = autoUpdate
          shadowMap.needsUpdate = needsUpdate
        }
        yield
      }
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
      const coldMaterial = spatial && owner && !background && !sample && assigned.some(m => !materialKeys.has(m))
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
      // Fine facade parts only cast shadows at the closest LOD. Include their
      // depth variant without changing the opening camera's visibility or LOD.
      const newDepth = (prepareDepth || ecologyDepth && renderer.shadowMap.enabled) && node instanceof THREE.Mesh &&
        (node.castShadow || node.userData.buildingPartLod === true) && m instanceof THREE.MeshStandardMaterial && collectDepth(node, m)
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
      else {
        // Three stores the material uniforms and onBeforeCompile result per
        // material even when the shader program is shared. Prepare those
        // in small compile batches without duplicating the hidden draws.
        if (coldMaterial) materialSamples.push(node)
        if (upload && !sample && !buffers.has(node.geometry)) uploads.push(node)
      }
      buffers.add(node.geometry)
    }

    function collectDepth(node: THREE.Mesh, m: THREE.MeshStandardMaterial) {
      const custom = node.customDepthMaterial
      if (custom && (!(custom instanceof THREE.MeshDepthMaterial) ||
        !(custom instanceof TreeShadowDepth) && custom.userData.ecologyShadowDepth !== true && !node.userData.windPennant)) return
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
