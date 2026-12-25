import type { Camera, Material, Object3D, Scene, WebGLRenderer } from 'three'
import type { BuildSteps } from './build-steps.js'

export type Program = NonNullable<WebGLRenderer['info']['programs']>[number] & { isReady?(): boolean }

// Three r187's compileAsync polls only materialProperties.currentProgram. A
// shared material can have both instanced and ordinary variants, and two
// sides for transparent draws. Retain the actual linked programs, never a
// hand-built approximation to the renderer's cache key. A disposed program
// cannot make a later program with the same key appear ready.
const initialized = new WeakMap<WebGLRenderer, WeakSet<Program>>()

/** Poll without draining the render queue from the main thread. */
export function* waitForUploads(renderer: WebGLRenderer): BuildSteps<void> {
  const gl = renderer.getContext() as WebGL2RenderingContext
  if (!gl.fenceSync) return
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

export function collectPrograms(renderer: WebGLRenderer, materials: Set<Material>, programs: Set<Program>) {
  for (const m of materials) {
    const state = renderer.properties.get(m) as { programs?: Map<string, Program> }
    for (const p of state.programs?.values() ?? []) programs.add(p)
  }
}

export function* initializePrograms(renderer: WebGLRenderer, programs: Set<Program>): BuildSteps<void> {
  let ready = initialized.get(renderer)
  if (!ready) initialized.set(renderer, ready = new WeakSet())
  while (programs.size) {
    for (const p of programs) {
      if (p.usedTimes > 0 && p.program && !ready.has(p)) {
        if (p.isReady && !p.isReady()) continue
        // Leave WebGL diagnostics enabled. First-use logs, uniforms and
        // attributes are initialized together, outside the visible draw.
        p.getUniforms()
        ready.add(p)
        yield
      }
      programs.delete(p)
    }
    if (programs.size && (yield 'frame')) return
  }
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
