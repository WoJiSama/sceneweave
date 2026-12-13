import type { WorldViewV2 } from '@sceneweave/core'
import type { DirectorFrame } from './script.js'

export interface DirectorPlaybackState {
  readonly status: 'stopped' | 'playing' | 'paused'
  readonly timeSec: number
  readonly ready: boolean
  readonly frame?: DirectorFrame
}
export interface DirectorPlaybackController {
  play(): void
  pause(): void
  stop(): void
  seek(timeSec: number): void
  getState(): DirectorPlaybackState
  subscribe(listener: () => void): () => void
  getViewport(): HTMLElement | null
}
const idle: DirectorPlaybackState = { status: 'stopped', ready: false, timeSec: 0 }
export type DirectorPlaybackDriver = Pick<DirectorPlaybackController, 'play' | 'pause' | 'seek' | 'stop' | 'getViewport'>
class PlaybackChannel implements DirectorPlaybackController {
  private listeners = new Set<() => void>()
  private snapshot = idle
  driver?: DirectorPlaybackDriver
  play = () => this.driver?.play()
  pause = () => this.driver?.pause()
  stop = () => this.driver?.stop()
  seek = (time: number) => this.driver?.seek(time)
  getViewport = () => this.driver?.getViewport() ?? null
  getState = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  publish(state: DirectorPlaybackState) {
    this.snapshot = state
    for (const listener of this.listeners) listener()
  }
  release(driver: DirectorPlaybackDriver) {
    if (driver !== this.driver) return
    this.driver = undefined
    this.publish(idle)
  }
}
// The host passes the same immutable audience projection to the HUD, inspector and layer.
// Two studios with the same document ID still have separate cameras and transports.
const channels = new WeakMap<WorldViewV2, PlaybackChannel>()
export function channelFor(view: WorldViewV2) {
  let channel = channels.get(view)
  if (!channel) { channel = new PlaybackChannel(); channels.set(view, channel) }
  return channel
}
export const getDirectorPlayback = (view: WorldViewV2): DirectorPlaybackController => channelFor(view)
