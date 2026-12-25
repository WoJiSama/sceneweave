import { HalfFloatType, RGBAFormat, UnsignedByteType, WebGLRenderTarget, type WebGLRenderer } from 'three'
import type { A4WarmupJob } from './a4-contract.js'
import { collectPrograms, compileMaterials, initializePrograms, waitForUploads, type Program } from './material-link.js'
import { yieldToBrowser } from './build-steps.js'

/** Submit each pass against its real framebuffer format. Snapshot all linked
 * variants before reusing a material for another target. The fallback for
 * renderers with only compileAsync must poll each current program in order. */
export function warmA4Programs(renderer: WebGLRenderer, jobs: readonly A4WarmupJob[], signal?: AbortSignal): Promise<void> | undefined {
  if (!jobs.length || signal?.aborted) return
  const parallel = renderer.extensions.has('KHR_parallel_shader_compile')
  const programs = renderer.properties && renderer.info?.programs ? new Set<Program>() : undefined
  if (programs) {
    for (const job of jobs) submit(job)
    const gl = renderer.getContext()
    gl.flush()
    return finish(programs)
  }
  if (parallel) return waitForPrograms()
  for (const job of jobs) {
    if (signal?.aborted) break
    submit(job)
  }
  renderer.getContext().flush()

  async function finish(pending: Set<Program>) {
    // The driver links these small passes concurrently with scene assembly.
    // Avoid polling a discarded context or querying a retired material.
    const steps = initializePrograms(renderer, pending)
    const gl = renderer.getContext()
    try {
      // KHR completion only covers the linked program. A first uniform
      // lookup can still block on other queued pass and target setup.
      for (const _step of waitForUploads(renderer)) {
        if (signal?.aborted || gl.isContextLost()) return
        await yieldToBrowser()
      }
      let start = performance.now()
      while (!signal?.aborted && !gl.isContextLost()) {
        const step = steps.next()
        if (step.done) return
        // Several links may complete together. Querying all uniforms in
        // one frame can monopolize it even with parallel shader compilation.
        if (step.value === 'frame' || performance.now() - start >= 4) {
          await yieldToBrowser()
          start = performance.now()
        }
      }
    } finally { steps.return() }
  }

  async function waitForPrograms() {
    for (const job of jobs) {
      if (signal?.aborted) return
      await submit(job)
    }
  }

  function submit({ scene, camera, target }: A4WarmupJob) {
    const previous = renderer.getRenderTarget()
    const face = renderer.getActiveCubeFace()
    const mip = renderer.getActiveMipmapLevel()
    const scratch = target === 'screen' ? null : new WebGLRenderTarget(1, 1, {
      format: RGBAFormat, internalFormat: target,
      type: target === 'RGBA16F' ? HalfFloatType : UnsignedByteType,
      depthBuffer: false,
    })
    try {
      renderer.setRenderTarget(scratch)
      if (programs) return collectPrograms(renderer, renderer.compile(scene, camera), programs)
      if (parallel) return compileMaterials(renderer, scene, camera)
      renderer.compile(scene, camera)
    } finally {
      // Linking reads the target during submission. Polling only needs the programs.
      try { renderer.setRenderTarget(previous, face, mip) } finally { scratch?.dispose() }
    }
  }
}
