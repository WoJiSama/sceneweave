import * as THREE from 'three'

import type { ThreeThemePack } from './architecture.js'
import { compileMaterials } from './material-link.js'

type Prepare = (model: THREE.Group) => void | Promise<void>
const preparations = new WeakMap<THREE.Object3D, Prepare>()
const links = new WeakMap<THREE.Object3D, number>()
const details = new WeakSet<THREE.Object3D>()
const detailTargets = new WeakMap<THREE.WebGLRenderer, THREE.WebGLRenderTarget>()

/** Reuse pack-owned finishes while mounting the floors of one projection.
 * Each floor still owns its mutable materials and surface uniforms. */
export function shareArchitectureMaterials(pack: ThreeThemePack, packs?: ReadonlyMap<string, ThreeThemePack>) {
  const prepared = new Map<ThreeThemePack, ThreeThemePack>()
  function reuse(source: ThreeThemePack): ThreeThemePack {
    const existing = prepared.get(source)
    if (existing) return existing
    const getSurfaceMaterial = memoize(source.getSurfaceMaterial.bind(source))
    const getWallMaterials = memoize(source.getWallMaterials.bind(source))
    const getRoofMaterial = memoize(source.getRoofMaterial.bind(source))
    const getTownMaterials = source.getTownMaterials && memoize(source.getTownMaterials.bind(source))
    const result = { ...source, getSurfaceMaterial, getWallMaterials, getRoofMaterial, getTownMaterials }
    prepared.set(source, result)
    return result
  }
  return { pack: reuse(pack), packs: packs && new Map([...packs].map(([id, value]) => [id, reuse(value)])) }
}

function memoize<Args extends unknown[], Result>(read: (three: typeof THREE, ...args: Args) => Result) {
  const values = new Map<string, Result>()
  return (three: typeof THREE, ...args: Args) => {
    const key = JSON.stringify(args)
    if (!values.has(key)) values.set(key, read(three, ...args))
    return values.get(key)!
  }
}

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

/** A program may finish after the steady-frame delay. Do not bake an
 * intermediate placeholder or let an old floor delay the new one. */
export function linkingArchitectureDetails(root: THREE.Object3D) {
  return links.has(root)
}

export function prepareArchitectureDetail(parent: THREE.Object3D, model: THREE.Group) {
  details.add(model)
  for (let node: THREE.Object3D | null = parent; node; node = node.parent) {
    const prepare = preparations.get(node)
    if (!prepare) continue
    const job = prepare(model)
    if (!job) return
    const root = node
    links.set(root, (links.get(root) ?? 0) + 1)
    return job.finally(() => {
      const count = links.get(root)!
      if (count === 1) links.delete(root)
      else links.set(root, count - 1)
    })
  }
}

/** Share the link job among repeated windows. Keep the procedural opening
 * in place until its replacement can draw without a synchronous link. */
export function prepareDetailPrograms(renderer: THREE.WebGLRenderer, camera: THREE.Camera, stage: THREE.Scene, linear: boolean,
  sharedTarget?: THREE.WebGLRenderTarget) {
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
      // Several fittings can finish in a frame. Reuse their framebuffer in
      // that slice, then let the full-size viewport own the resident targets.
      let target = linear ? previous ?? sharedTarget ?? detailTargets.get(renderer) : undefined
      if (linear && !target) {
        const temporary = target = new THREE.WebGLRenderTarget(1, 1)
        detailTargets.set(renderer, temporary)
        queueMicrotask(() => {
          detailTargets.delete(renderer)
          temporary.dispose()
        })
      }
      try {
        if (target) renderer.setRenderTarget(target)
        const job = compileMaterials(renderer, model, camera, stage).then(() => {})
        for (const material of fresh) jobs.set(material, job)
        pending.add(job)
      } finally {
        if (target) renderer.setRenderTarget(previous)
      }
    }
    return Promise.all(pending).then(() => {})
  }
}
