import * as THREE from 'three'

type Prepare = (model: THREE.Group) => void | Promise<void>
const preparations = new WeakMap<THREE.Object3D, Prepare>()
const details = new WeakSet<THREE.Object3D>()

/** A detail already attached during an asynchronous build can also share
 * materials with another context floor in the same resource tracker. */
export function isArchitectureDetail(node: THREE.Object3D) {
  return details.has(node)
}

/** Details that arrive before the floor is mounted go through the normal
 * traversal. Later arrivals need the same lighting and floor treatment. */
export function onArchitectureDetail(root: THREE.Object3D, prepare: Prepare) {
  preparations.set(root, prepare)
}

export function prepareArchitectureDetail(parent: THREE.Object3D, model: THREE.Group) {
  details.add(model)
  for (let node: THREE.Object3D | null = parent; node; node = node.parent) {
    const prepare = preparations.get(node)
    if (prepare) return prepare(model)
  }
}

/** Share the link job among repeated windows. Keep the procedural opening
 * in place until its replacement can draw without a synchronous link. */
export function prepareDetailPrograms(renderer: THREE.WebGLRenderer, camera: THREE.Camera, stage: THREE.Scene, linear: boolean) {
  const jobs = new WeakMap<THREE.Material, Promise<void>>()
  return (model: THREE.Group) => {
    const pending = new Set<Promise<void>>()
    const fresh = new Set<THREE.Material>()
    model.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        const job = jobs.get(material)
        if (job) pending.add(job)
        else fresh.add(material)
      }
    })
    if (fresh.size) {
      const previous = renderer.getRenderTarget()
      const target = linear ? new THREE.WebGLRenderTarget(1, 1) : null
      try {
        if (target) renderer.setRenderTarget(target)
        const job = renderer.compileAsync(model, camera, stage).then(() => {})
        for (const material of fresh) jobs.set(material, job)
        pending.add(job)
      } finally {
        if (target) renderer.setRenderTarget(previous)
        target?.dispose()
      }
    }
    return Promise.all(pending).then(() => {})
  }
}
