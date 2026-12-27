import type { Camera, Material, Object3D, Scene, WebGLRenderer } from 'three'
import type { BuildSteps } from './build-steps.js'

export type Program = NonNullable<WebGLRenderer['info']['programs']>[number] & { isReady?(): boolean }

// Three r187's compileAsync polls only materialProperties.currentProgram. A
// shared material can have both instanced and ordinary variants, and two
// sides for transparent draws. Retain the actual linked programs, never a
// hand-built approximation to the renderer's cache key. A disposed program
// cannot make a later program with the same key appear ready.
const initialized = new WeakMap<WebGLRenderer, WeakSet<Program>>()

/** An optional prefetch must never force a uniform lookup on timeout. */
function* waitForFence(renderer: WebGLRenderer, independent?: BuildSteps<void>): BuildSteps<boolean> {
  const gl = renderer.getContext() as WebGL2RenderingContext
  const fence = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (!fence) {
    if (independent) yield* independent
    return false
  }
  try {
    gl.flush()
    // Mark the end of this submission before doing independent CPU work.
    // Waiting until after it would always cost at least one more vsync on
    // WebGL, which cannot signal a fence until control returns to the UA.
    if (independent) yield* independent
    const deadline = performance.now() + 250
    while (performance.now() < deadline) {
      const status = gl.clientWaitSync(fence, 0, 0)
      if (status !== gl.TIMEOUT_EXPIRED) return status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED
      if (yield 'frame') break
    }
    return false
  } finally {
    gl.deleteSync(fence)
  }
}

/** Poll without draining the render queue from the main thread. */
export function* waitForUploads(renderer: WebGLRenderer, independent?: BuildSteps<void>): BuildSteps<void> {
  yield* waitForFence(renderer, independent)
}

export function collectPrograms(renderer: WebGLRenderer, materials: Set<Material>, programs: Set<Program>) {
  const ready = initialized.get(renderer)
  for (const m of materials) {
    const state = renderer.properties.get(m) as { programs?: Map<string, Program> }
    for (const p of state.programs?.values() ?? []) if (!ready?.has(p)) programs.add(p)
  }
}

// Three r187 reads three driver logs before checking LINK_STATUS on the
// first use of each variant. In production first verify the link itself.
// Leave the full diagnostic path intact for failures and development.
function readUniforms(renderer: WebGLRenderer, p: Program) {
  const debug = renderer.debug
  if (import.meta.env?.DEV || !debug?.checkShaderErrors) return p.getUniforms()
  const gl = renderer.getContext()
  if (gl.getProgramParameter(p.program as WebGLProgram, gl.LINK_STATUS) !== true) return p.getUniforms()
  debug.checkShaderErrors = false
  try { return p.getUniforms() }
  finally { debug.checkShaderErrors = true }
}

export function* initializePrograms(renderer: WebGLRenderer, programs: Set<Program>): BuildSteps<void> {
  let ready = initialized.get(renderer)
  if (!ready) initialized.set(renderer, ready = new WeakSet())
  while (programs.size) {
    for (const p of programs) {
      if (p.usedTimes > 0 && p.program && !ready.has(p)) {
        if (p.isReady && !p.isReady()) continue
        readUniforms(renderer, p)
        ready.add(p)
        yield
      }
      programs.delete(p)
    }
    if (programs.size && (yield 'frame')) return
  }
}

/** A fence covers only submissions before it. When another pass links a
 * shader during a yield, a synchronous uniform query can drain that later
 * link too. Follow the end of the renderer's queue until it stops growing. */
export function* initializeQueuedPrograms(renderer: WebGLRenderer, programs: Set<Program>, optional = false): BuildSteps<void> {
  const list = renderer.info?.programs
  const steps = initializePrograms(renderer, programs)
  try {
    const deadline = performance.now() + 500
    while (programs.size) {
      const last = list?.at(-1)
      const ready = yield* waitForFence(renderer)
      if (optional && (!ready || performance.now() >= deadline)) return
      if (!ready || performance.now() >= deadline) return yield* steps
      while (list?.at(-1) === last) {
        const step = steps.next()
        if (step.done) return
        if (yield step.value) return
      }
    }
  } finally { steps.return() }
}

/** Consume early editor/terrain links during floor assembly. Poll one fence
 * per batch, not one per compile call. The final viewport pass still checks
 * every variant not completed here, including late pack and optics hooks. */
export function earlyProgramQueue(renderer: WebGLRenderer, signal: AbortSignal) {
  const contextPrograms = renderer.info?.programs
  const scheduler = (globalThis as { scheduler?: { postTask(task: () => void, options: { signal: AbortSignal }): Promise<void> } }).scheduler
  const pending = new Set<Program>()
  const uploads: (() => void)[] = []
  let disposed = signal.aborted
  let steps: BuildSteps<void> | undefined
  let frame: number | undefined

  function* drain(): BuildSteps<void> {
    while (pending.size || uploads.length) {
      if (pending.size) {
        // Reuse this set across yields. A second material may already be
        // waiting on the very same link. New programs move the renderer's
        // queue tail and initializeQueuedPrograms then takes a fresh fence.
        yield* initializeQueuedPrograms(renderer, pending, true)
        // A failed or timed-out optional fence leaves the authoritative
        // viewport pass responsible for any unfinished programs.
        pending.clear()
      } else {
        // An image upload can drain outstanding shader links. Give those
        // links priority and return to the time budget after each image.
        uploads.shift()!()
        yield
      }
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    signal.removeEventListener('abort', dispose)
    if (frame !== undefined) cancelAnimationFrame(frame)
    steps?.return()
    steps = undefined
    pending.clear()
    uploads.length = 0
  }

  function resume(nextFrame: boolean) {
    if (disposed) return
    // Only an unfinished fence needs another frame. Consecutive image
    // uploads can occupy distinct short tasks between presentations.
    if (nextFrame || !scheduler?.postTask) frame = requestAnimationFrame(advance)
    else {
      try { void scheduler.postTask(advance, { signal }).catch(dispose) }
      catch { dispose() }
    }
  }

  function advance() {
    frame = undefined
    if (disposed || !steps) return
    try {
      if (renderer.info.programs !== contextPrograms || renderer.getContext().isContextLost()) return dispose()
      const until = performance.now() + 2
      do {
        const step = steps.next()
        if (step.done) { steps = undefined; return }
        if (step.value === 'frame') return resume(true)
      } while (performance.now() < until)
      resume(false)
    } catch {
      // Only the normal, awaited warm-up owns failure reporting.
      dispose()
    }
  }

  function schedule() {
    if (steps) return
    steps = drain()
    resume(false)
  }

  function enqueueUpload(upload: () => void) {
    if (disposed || !contextPrograms || typeof requestAnimationFrame !== 'function') return
    uploads.push(upload)
    schedule()
  }

  function prime(materials?: Set<Material>) {
    if (disposed || !contextPrograms || !renderer.properties?.get || !materials?.[Symbol.iterator] ||
      typeof requestAnimationFrame !== 'function') return
    collectPrograms(renderer, materials, pending)
    if (pending.size) schedule()
  }

  if (!disposed) signal.addEventListener('abort', dispose, { once: true })
  return { prime, enqueueUpload, dispose }
}

// Cancelling a preview must remove it from all render/pick lists immediately.
// ANGLE can still be polling COMPLETION_STATUS_KHR for the cancelled batch.
// Defer only its material releases, without retaining the old scene graph.
interface Link { count: number; release: boolean }
const links = new WeakMap<Material, Link>()

export function compileMaterials(renderer: WebGLRenderer, root: Object3D, camera: Camera, stage?: Scene) {
  // Three's compileAsync requests the extension even when unavailable. The
  // synchronous path has no pending status checks to keep materials alive for.
  if (!renderer.extensions.has('KHR_parallel_shader_compile')) {
    renderer.compile(root, camera, stage)
    return Promise.resolve(root)
  }
  const pending = stage ? renderer.compileAsync(root, camera, stage) : renderer.compileAsync(root, camera)
  const linked = new Set<Material>()
  // Snapshot before the warm-up restores the scene's usual children.
  root.traverse(node => {
    const m = (node as Object3D & { material?: Material | Material[] }).material
    if (Array.isArray(m)) for (const entry of m) linked.add(entry)
    else if (m) linked.add(m)
  })
  for (const material of linked) {
    const job = links.get(material)
    if (job) job.count++
    else links.set(material, { count: 1, release: false })
  }
  return pending.finally(() => {
    for (const material of linked) {
      const job = links.get(material)!
      if (--job.count) continue
      links.delete(material)
      if (job.release) material.dispose()
    }
  })
}

export function releaseMaterial(material: Material) {
  const job = links.get(material)
  if (job) job.release = true
  else material.dispose()
}
