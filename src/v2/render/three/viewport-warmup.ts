import * as THREE from 'three'
import type { A4WarmupJob } from './a4-contract.js'
import { warmA4Programs } from './a4-warmup.js'
import type { BuildSteps } from './build-steps.js'
import type { StaticPropBatches } from './static-prop-batches.js'
import { collectPrograms, compileMaterials, initializePrograms, initializeQueuedPrograms, releaseMaterial, waitForUploads, type Program } from './material-link.js'
import { TreeShadowDepth } from './tree-shadow.js'
import { stagePackLayers } from './pack-layers.js'
import { sharesMirrorShadowPrograms } from './reflection.js'
import type { ResourceTracker } from './resource-tracker.js'
import { collectRockCustomTextures } from './rock-pbr.js'
import { uploadRockCustomTexture } from './rock-pbr-resources.js'
import { samplerKey } from './texture-sampler.js'

interface WarmupOptions {
  pending?: THREE.Group
  /** A new building can require programs absent from the live street. */
  linkPending?: boolean
  upload?: boolean
  rockTrackers?: readonly ResourceTracker[]
  refraction?: boolean
  /** A mirror can be drawn before the first live shadow map exists. */
  reflection?: boolean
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

function attributeBytes(geometry: THREE.BufferGeometry) {
  let bytes = 0
  for (const key in geometry.attributes) bytes += geometry.attributes[key].array?.byteLength ?? 0
  return bytes
}

function instanceBytes(node: Drawable) {
  return node instanceof THREE.InstancedMesh ? node.instanceMatrix.array.byteLength + (node.instanceColor?.array.byteLength ?? 0) : 0
}

// A few heightfield chunks may hold more data than hundreds of props. Give
// the scheduler a chance between large transfers without forcing a vsync.
function* bufferBatches(nodes: Iterable<Drawable>) {
  let batch: Drawable[] = [], bytes = 0
  const seen = new Set<THREE.BufferGeometry>()
  for (const node of nodes) {
    const { geometry } = node
    // The index buffer is not uploaded until Three actually binds a VAO.
    const size = instanceBytes(node) + (seen.has(geometry) ? 0 : attributeBytes(geometry))
    if (batch.length && (batch.length >= 48 || bytes + size > 2 * 1024 * 1024)) {
      yield batch
      batch = []
      bytes = 0
    }
    seen.add(geometry)
    batch.push(node)
    bytes += size
  }
  if (batch.length) yield batch
}

// WebGLRenderer projects geometry before checking material visibility.
// Borrow only leaves. No colour draws, target allocations or shadow refreshes.
function submitBuffers(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, batch: Drawable[]) {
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
}

/** Submit the completed floor's large static attributes while building other
 * floors. The final viewport always rechecks them through Three: unchanged
 * buffers are resident, replacements and new versions upload normally. */
export function earlyTerrainBuffers(renderer: THREE.WebGLRenderer, camera: THREE.Camera, enqueue: (task: () => void) => void) {
  const queued = new WeakSet<THREE.BufferGeometry>()
  const stage = new THREE.Scene()
  return (tracker: ResourceTracker, root: THREE.Group) => {
    if (tracker.isDisposed() || !(renderer instanceof THREE.WebGLRenderer)) return
    const nodes: THREE.Mesh[] = []
    root.traverseVisible(node => {
      if (!(node instanceof THREE.Mesh) || Object.getPrototypeOf(node) !== THREE.Mesh.prototype ||
        node.children.length || !node.layers.test(camera.layers)) return
      const { geometry } = node
      if (queued.has(geometry) || !geometry.attributes.position || attributeBytes(geometry) < 64 * 1024) return
      for (const a of Object.values(geometry.attributes)) {
        if (!(a instanceof THREE.BufferAttribute) || a.usage !== THREE.StaticDrawUsage) return
      }
      queued.add(geometry)
      nodes.push(node)
    })
    for (const batch of bufferBatches(nodes)) {
      const geometries = batch.map(node => node.geometry)
      enqueue(() => {
        if (tracker.isDisposed() || batch.some((node, i) => node.children.length || !node.visible || node.geometry !== geometries[i])) return
        submitBuffers(renderer, stage, camera, batch)
      })
    }
  }
}

// A single upload batch of simple leaves can follow the last link fence
// directly. Nested draws and large instanced, indexed or attribute buffers
// can still occupy the command queue through the next presentation.
function smallDrawBatch(draws: readonly Drawable[]) {
  if (draws.length > 64) return false
  let bytes = 0, vertices = 0, calls = 0
  for (const node of draws) {
    if (!(node instanceof THREE.Mesh) || node.children.length || node instanceof THREE.SkinnedMesh ||
      node instanceof THREE.BatchedMesh || node.geometry.morphAttributes.position) return false
    const { geometry } = node
    calls += Array.isArray(node.material) ? geometry.groups.length : 1
    vertices += (geometry.index?.count ?? geometry.attributes.position?.count ?? Infinity) *
      (node instanceof THREE.InstancedMesh ? node.count : 1)
    bytes += (geometry.index?.array.byteLength ?? 0) + attributeBytes(geometry) + instanceBytes(node)
    if (calls > 128 || vertices > 3 * 32_768 || bytes > 1024 * 1024) return false
  }
  return true
}

// Acquire the replacement's own reference before retiring the old material. Never copy a
// driver handle or a property record between textures, renderers or contexts.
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
  { pending, linkPending, upload = !pending, rockTrackers, refraction, reflection, background = !!pending, spatial = false, nearby, tools, detail, residentSources,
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
  // The first water surface needs the existing drawing list in linear
  // colour, including its shadowless variants for a new mirror.
  scene.traverseVisible(node => {
    if (!pending || refraction || reflection || node instanceof THREE.Light) collect(node, false, false, false, !pending)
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
  if (upload) stagePackLayers(renderer, materials, textures, !!pending)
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
    let depthTarget: THREE.WebGLRenderTarget | undefined
    const viewport = new THREE.Vector4(), scissor = new THREE.Vector4()
    const shadows = lights.flatMap(light => light instanceof THREE.DirectionalLight && light.castShadow ? [light.shadow] : [])
    const objects: Drawable[] = []
    const compileOnly = new Set<Drawable>()
    const materialSamples: Drawable[] = []
    const variants = new Set<string>(), materialKeys = new Map<THREE.Material, string>(), shaderKeys = new Map<string, number>()
    const uploads: Drawable[] = [], buffers = new Set<THREE.BufferGeometry>()
    const depths = new Map<string, { node: THREE.Mesh; sample: THREE.Mesh<THREE.BufferGeometry, THREE.MeshDepthMaterial> }>()
    // A floor without air, canopy or roof samples can still cast shadows.
    // Restrict its hidden shadow renders to the distinct depth variants too.
    const prepareDepth = (spatial || priorityCount > 0 || !!owner && !background) && !pending && renderer.shadowMap.enabled
    const a4Warmup = a4Jobs?.length ? new AbortController() : undefined
    const programs = new Set<Program>()
    let uploadedImages = false
    try {
      let firstDraws = 0
      for (let i = 0; i < ordered.length; i++) {
        const { node, sample, compileOnly: programOnly } = ordered[i]
        const count = objects.length
        represent(node, sample, programOnly)
        if (i < priorityCount) firstDraws += objects.length - count
        if (i % 256 === 255) yield
      }
      // Shape-only replacements reuse the live material programs.
      let warmCount = pending && upload && !linkPending ? 0 : objects.length
      objects.push(...uploads)
      const parallel = renderer.extensions.has('KHR_parallel_shader_compile')
      // On a full foreground mount we can track each program directly.
      // Give plain scenes the same bounded link batches as spatial ones.
      const batchLinks = spatial || !!((linkPending || owner && !background) && renderer.properties && renderer.info?.programs)
      const fenceRoom = linkPending && !parallel && renderer.properties && renderer.info?.programs &&
        typeof (renderer.getContext() as WebGL2RenderingContext).fenceSync === 'function'
      let compiling = 0
      let failure: unknown
      function track(job: Promise<unknown>) {
        compiling++
        job.then(() => { compiling-- }, error => { failure = error; compiling-- })
      }
      // A texture upload can drain ANGLE's queued commands. Finish staging
      // maps before the broad link batch when the driver cannot poll links.
      if (!programsOnly && !parallel && batchLinks) yield* uploadMaps()
      // A PCF mirror and the linear colour pass now have identical light
      // counts, even before the first shadow map exists. A screen target
      // still needs a linear variant, and other shadow types can change keys.
      if (reflection && !spatial && renderer.properties && renderer.info?.programs && renderer.shadowMap.enabled) {
        const casting = sharesMirrorShadowPrograms(renderer) ? [] : lights.filter(light => light.castShadow && (light instanceof THREE.DirectionalLight ||
          light instanceof THREE.SpotLight || light instanceof THREE.PointLight))
        if (casting.length || !target) {
          const samples = objects.slice(0, warmCount).filter(node => node instanceof THREE.Mesh &&
            !compileOnly.has(node) && !node.userData.reflectionExclude)
          const mirror = target ?? new THREE.WebGLRenderTarget(1, 1)
          try {
            for (let i = 0; i < samples.length; i += 6) {
              const { children } = scene
              const previous = renderer.getRenderTarget()
              const face = renderer.getActiveCubeFace?.(), mip = renderer.getActiveMipmapLevel?.()
              try {
                scene.children = [...lights, ...samples.slice(i, i + 6)]
                for (const light of casting) light.castShadow = false
                renderer.setRenderTarget(mirror)
                collectPrograms(renderer, renderer.compile(scene, camera), programs)
              } finally {
                for (const light of casting) light.castShadow = true
                scene.children = children
                renderer.setRenderTarget(previous, face, mip)
              }
              yield
            }
          } finally { if (!target) mirror.dispose() }
        }
      }
      const depthSamples = shadows.length ? Array.from(depths.values(), entry => entry.sample) : []
      if (depthSamples.length || warmCount && (parallel || background || batchLinks || programsOnly || firstDraws > 0)) {
        const { children } = scene
        const groupSize = background && !replacement ? 3 : spatial ? 12 : 6
        // Three renders depth into a linear target, passing a null scene to
        // renderBufferDirect. Scene fog participates in the key even when
        // MeshDepthMaterial itself does not evaluate it.
        const separateDepth = depthSamples.length && (scene.fog || !target) ? depthSamples.length : 0
        const compile = separateDepth ? [...depthSamples, ...objects.slice(0, warmCount), ...materialSamples]
          : [...objects.slice(0, firstDraws), ...depthSamples, ...objects.slice(firstDraws, warmCount), ...materialSamples]
        // Match the actual light budget, target colour space and instancing.
        // Poll without issuing the first draw (which asks for LINK_STATUS).
        for (let start = 0; start < compile.length;) {
          const depth = start < separateDepth
          const end = Math.min(depth ? separateDepth : compile.length, start + groupSize)
          const surface = depth && !target ? depthTarget ??= new THREE.WebGLRenderTarget(1, 1) : target
          const fog = scene.fog
          const previous = renderer.getRenderTarget()
          const face = renderer.getActiveCubeFace?.(), mip = renderer.getActiveMipmapLevel?.()
          try {
            if (depth) scene.fog = null
            scene.children = [...lights, ...compile.slice(start, end)]
            if (surface) renderer.setRenderTarget(surface)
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
            scene.fog = fog
            scene.children = children
            if (surface) renderer.setRenderTarget(previous, face, mip)
          }
          start = end
          // Keep the compile queue bounded on drivers which otherwise block
          // subsequent unrelated commands on the same WebGL context.
          if (start < compile.length || !parallel) {
            // Start another small batch within the current build slice if
            // there is room in the driver's asynchronous link queue.
            // An added room often shares every program with the current
            // street. Yield to the CPU budget, but don't wait a whole frame
            // for a batch of already initialized shaders. Keep the existing
            // backpressure for untracked links. Without KHR, one WebGL2
            // fence covers up to nine new links, even across batches.
            const trackedRoom = linkPending && renderer.properties && renderer.info?.programs &&
              (programs.size === 0 || fenceRoom || parallel && programs.size < 9)
            const bounded = !replacement && (background && !trackedRoom || !batchLinks || compiling >= 3)
            yield bounded ? 'frame' : undefined
          }
          if (!replacement && background && programs.size >= 9) {
            if (parallel) yield* initializePrograms(renderer, programs)
            else if (fenceRoom) yield* initializeQueuedPrograms(renderer, programs)
          }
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
      const stageBuffers = pendingBuffers.size > 0 && renderer instanceof THREE.WebGLRenderer
      const foreground = stageBuffers && spatial && !replacement && !programsOnly
      // A parallel driver can still drain pending links on a map upload.
      // Keep that CPU head start if maps have yet to be submitted.
      const overlap = foreground && !(parallel && (textures.size || customTextures.size))
      if (duringLink && !overlap) {
        if (parallel && programs.size) renderer.getContext().flush()
        yield* duringLink
      }
      // These uploads do not require a linked shader. Overlap their costly
      // image decode and mip generation with the parallel compile queue.
      if (!programsOnly && (parallel || !batchLinks)) yield* uploadMaps()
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
      if (stageBuffers) {
        // A large bufferData can synchronously drain all earlier shader and
        // texture commands. Poll the queue before allocating the first buffer.
        if (spatial && !replacement) yield* waitForUploads(renderer, overlap ? duringLink : undefined)
        // Uniform lookups are synchronous. With the queue already drained,
        // finish the linked programs here. The final hidden draw fence then
        // covers vertex uploads too, without waiting a frame between them.
        if (foreground && programs.size) yield* initializePrograms(renderer, programs)
        yield* uploadBuffers()
      }
      // A single fence covers replacement links, retained maps and buffers.
      // Reading uniforms queues no further draws.
      const replacementDrained = !!replacement && renderer instanceof THREE.WebGLRenderer
      if (replacementDrained) yield* waitForUploads(renderer)
      while (compiling) if (yield 'frame') break
      if (failure) throw failure
      const linkFence = linkPending && programs.size > 0
      if (linkFence) yield* initializeQueuedPrograms(renderer, programs)
      else if (!foreground && programs.size) {
        if (!replacementDrained && !parallel && (replacement || batchLinks && !spatial) ||
          spatial && !replacement && stageBuffers) {
          yield* waitForUploads(renderer)
        }
        yield* initializePrograms(renderer, programs)
      }
      if (programsOnly) return
      const draws = compileOnly.size ? objects.filter(node => !compileOnly.has(node)) : objects
      warmCount = Math.max(0, warmCount - compileOnly.size)
      // Shader linking covers every distinct material above. A hidden warm
      // draw only needs a bounded representative set for geometry uploads. The
      // rest can upload on its first visible draw, avoiding a long startup
      // queue on large multi-floor worlds.
      const renderLimit = spatial ? Math.min(draws.length, background ? 128 : 64) : draws.length
      const shortUpload = pending && linkPending && upload && !spatial && !replacement && !customTextures.size &&
        (!uploadedImages || linkFence && fenceRoom) && renderer.info?.programs && draws.length > warmCount && smallDrawBatch(draws)
      const lastProgram = shortUpload && renderer.info.programs?.at(-1)
      const warmShadows = new Set(shadows.length ? Array.from(depths.values(), entry => entry.node) : [])
      const drainHiddenDraws = spatial && owner && !pending && !replacement && renderer instanceof THREE.WebGLRenderer
      // The first depth warm draw can allocate the final live shadow target.
      // Later colour draws keep sampling it without clearing or resizing it.
      let start = 0
      while (start < renderLimit) {
        const end = start < firstDraws ? start + 1 : start < warmCount
          ? Math.min(renderLimit, warmCount, start + (shortUpload || spatial && !background ? 6 : 1))
          : Math.min(renderLimit, start + 64)
        const { children, matrixWorldAutoUpdate, background: backdrop } = scene
        const previous = renderer.getRenderTarget()
        const face = renderer.getActiveCubeFace?.(), mip = renderer.getActiveMipmapLevel?.()
        const clip = !target && renderer.getScissor?.(scissor)
        const scissorTest = clip && renderer.getScissorTest()
        if (!target) renderer.getViewport(viewport)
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
          if (!target || background) {
            // A zero viewport does not constrain gl.clear, and a Color
            // background forces Three to clear even with autoClear off.
            renderer.autoClear = false
            scene.background = null
          }
          // A pending surface shares the live lights. A replacement viewport
          // has its own sun and can safely prepare its shadow programs too.
          if (!drawShadow) renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false
          if (sizes) for (const shadow of shadows) shadow.mapSize.set(16, 16)
          if (target !== previous) renderer.setRenderTarget(target)
          if (!target) {
            // Keep the real screen colour and tone-mapping variants. Also
            // clip wide lines and point sprites at the viewport origin.
            renderer.setViewport(0, 0, 0, 0)
            if (clip) {
              renderer.setScissor(0, 0, 0, 0)
              renderer.setScissorTest(true)
            }
          }
          renderer.render(scene, camera)
        } finally {
          if (!target) {
            renderer.setViewport(viewport)
            if (clip) {
              renderer.setScissor(scissor)
              renderer.setScissorTest(scissorTest)
            }
          }
          if (target !== previous) renderer.setRenderTarget(previous, face, mip)
          scene.background = backdrop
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
        if (shortUpload && start === draws.length && renderer.info.programs?.at(-1) === lastProgram) {
          // The complete hidden draw, including its VAOs, has been submitted.
          // Flush it without forcing another vsync for a few small buffers.
          renderer.getContext().flush()
          yield
        } else if (upload && start > warmCount && (!drainHiddenDraws || start < renderLimit) &&
          ((start - warmCount) % 384 === 0 || start === draws.length)) {
          yield* waitForUploads(renderer)
        } else yield
      }
      // Let the driver drain the hidden draws before the full-resolution
      // frame starts uploading uniforms and allocating shadow targets.
      if (drainHiddenDraws) yield* waitForUploads(renderer)
    } finally {
      a4Warmup?.abort()
      for (const { sample } of depths.values()) {
        // No actual depth draw on the detached path. Hold the depth program
        // through the swap so the first shadow draw can acquire it.
        if (owner) owner.onDispose(() => releaseMaterial(sample.material))
        else releaseMaterial(sample.material)
        if (sample instanceof THREE.InstancedMesh) sample.dispose()
      }
      depthTarget?.dispose()
      if (target !== sharedTarget) target?.dispose()
    }

    function* uploadBuffers(): BuildSteps<void> {
      for (const batch of bufferBatches(pendingBuffers)) {
        submitBuffers(renderer, scene, camera, batch)
        yield
      }
    }

    function* uploadMaps(): BuildSteps<void> {
      for (const map of customTextures) {
        uploadRockCustomTexture(renderer, map)
        yield
      }
      for (const map of textures) {
        // A shared GPU source alone is insufficient. Each texture must own
        // its sampler reference in this renderer, at this exact version.
        if (!(map instanceof THREE.VideoTexture) && renderer.properties?.has?.(map)) {
          const state = renderer.properties.get(map) as { __webglTexture?: WebGLTexture; __version?: number }
          if (state.__webglTexture && state.__version === map.version) continue
        }
        uploadedImages = true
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
        (node.castShadow || node.userData.buildingPartLod === true) && collectCasterDepths(node)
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

    function collectCasterDepths(node: THREE.Mesh) {
      const materials = node.material
      if (!Array.isArray(materials)) return materials instanceof THREE.MeshStandardMaterial && collectDepth(node, materials)
      // WebGLShadowMap draws each visible geometry group of a multi-material
      // mesh. An instanced wall can need several depth keys but only one draw
      // of the representative object. Ignore unreferenced material slots.
      const before = depths.size
      const seen = new Set<THREE.Material>()
      for (const group of node.geometry.groups) {
        if (group.materialIndex === undefined) continue
        const m = materials[group.materialIndex]
        if (!(m instanceof THREE.MeshStandardMaterial) || !m.visible || seen.has(m)) continue
        seen.add(m)
        collectDepth(node, m)
      }
      return depths.size > before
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
