import type { Camera, Material, Object3D, Scene, WebGLRenderer } from 'three'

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
