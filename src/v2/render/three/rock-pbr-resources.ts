import type { WebGLRenderer, Texture } from 'three'
import type { ResourceTracker } from './resource-tracker.js'

export function waitWithAbort<T>(job: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    void job.then(value => {
      signal.removeEventListener('abort', abort)
      resolve(value)
    }, error => {
      signal.removeEventListener('abort', abort)
      reject(error)
    })
  })
}

interface RockPreparations {
  pending: Set<Promise<void>>
  lifetime: AbortController
}

const preparations = new WeakMap<ResourceTracker, RockPreparations>()

/** A decoded authored colour can select a lithology and start a second job. */
export function registerRockPreparation(tracker: ResourceTracker, job: Promise<unknown>): void {
  if (tracker.isDisposed()) return
  let state = preparations.get(tracker)
  if (!state) {
    const owner: RockPreparations = { pending: new Set(), lifetime: new AbortController() }
    preparations.set(tracker, state = owner)
    tracker.onDispose(() => {
      owner.lifetime.abort()
      owner.pending.clear()
    })
  }
  const { pending } = state
  const finish = () => { pending.delete(settled) }
  const settled = job.then(finish, finish)
  pending.add(settled)
}

export function hasPendingRockResources(tracker: ResourceTracker): boolean {
  return (preparations.get(tracker)?.pending.size ?? 0) > 0
}

export async function awaitRockPreparations(tracker: ResourceTracker): Promise<void> {
  const state = preparations.get(tracker)
  while (state?.pending.size) {
    await waitWithAbort(Promise.all(state.pending), state.lifetime.signal).catch(() => {})
  }
}

const uploads = new WeakMap<WebGLRenderer, WeakMap<Texture, number>>()

export function uploadRockCustomTexture(renderer: WebGLRenderer, texture: Texture): void {
  let versions = uploads.get(renderer)
  if (!versions) uploads.set(renderer, versions = new WeakMap())
  if (versions.get(texture) === texture.version) return
  renderer.initTexture(texture)
  versions.set(texture, texture.version)
}

export function resetRockTextureUploads(renderer: WebGLRenderer): void {
  uploads.delete(renderer)
}
