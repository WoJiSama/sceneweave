import type { WorldViewV2 } from '@sceneweave/core'
import type { WalkthroughState } from './model.js'

// The host passes the same filtered snapshot to its capsule and layer. A late mount can read the
// current local override, and unrelated workspaces or audiences never receive its events.
class PreviewChannel {
  local?: Partial<WalkthroughState>
  private readonly listeners = new Set<(reset: boolean) => void>()
  subscribe(listener: (reset: boolean) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  setLocal(local?: Partial<WalkthroughState>) {
    if (this.local === local) return
    this.local = local
    for (const listener of this.listeners) listener(false)
  }
  resetExplored() { for (const listener of this.listeners) listener(true) }
}
const previews = new WeakMap<WorldViewV2, PreviewChannel>()
export function previewFor(view: WorldViewV2) {
  let channel = previews.get(view)
  if (!channel) { channel = new PreviewChannel(); previews.set(view, channel) }
  return channel
}
export function resetExplored(view: WorldViewV2) { previewFor(view).resetExplored() }
