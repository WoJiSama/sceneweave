import type * as THREE from 'three'
import type { WorldViewV2 } from '@sceneweave/core'
import { directorPathPolyline, directorPointPosition, evaluateDirectorFrame, type DirectorExtensionState, type DirectorFrame, type WorldKitDirectorScriptV1 } from './model.js'

export interface DirectorLayerContext {
  readonly three: typeof THREE
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly controls: { enabled: boolean; target: THREE.Vector3 }
  readonly renderer?: { readonly domElement: HTMLCanvasElement }
  readonly view: WorldViewV2 | null
  readonly state: DirectorExtensionState | undefined
}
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
type Driver = Pick<DirectorPlaybackController, 'play' | 'pause' | 'seek' | 'stop' | 'getViewport'>
class PlaybackChannel implements DirectorPlaybackController {
  private listeners = new Set<() => void>()
  private snapshot = idle
  driver?: Driver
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
  release(driver: Driver) {
    if (driver !== this.driver) return
    this.driver = undefined
    this.publish(idle)
  }
}
// The host passes the same immutable audience projection to the HUD, inspector and layer.
// Two studios with the same document ID still have separate cameras and transports.
const channels = new WeakMap<WorldViewV2, PlaybackChannel>()
function channelFor(view: WorldViewV2) {
  let channel = channels.get(view)
  if (!channel) { channel = new PlaybackChannel(); channels.set(view, channel) }
  return channel
}
export const getDirectorPlayback = (view: WorldViewV2): DirectorPlaybackController => channelFor(view)

function visualizePaths(ctx: DirectorLayerContext, paths: NonNullable<WorldKitDirectorScriptV1['paths']>, view: WorldViewV2) {
  const T = ctx.three, group = new T.Group()
  group.name = 'director-flight-paths'
  const lineMaterial = new T.LineBasicMaterial({ color: 0xffac42, toneMapped: false })
  const radius = Math.min(0.38, Math.max(0.06, Math.max(view.boundsMm.width, view.boundsMm.height) / 160000))
  const sphere = new T.SphereGeometry(radius, 12, 8)
  const light = new T.MeshBasicMaterial({ color: 0xffe5a2, toneMapped: false })
  const halo = new T.MeshBasicMaterial({ color: 0xffa530, transparent: true, opacity: 0.19, depthWrite: false, blending: T.AdditiveBlending })
  const resources: { dispose(): void }[] = [lineMaterial, sphere, light, halo]
  const points = Object.values(paths).flatMap(path => path.points.map(directorPointPosition))
  const markers = new T.InstancedMesh(sphere, light, points.length), glows = new T.InstancedMesh(sphere, halo, points.length)
  resources.push(markers, glows)
  function dispose() {
    group.removeFromParent()
    group.clear()
    for (const resource of resources) resource.dispose()
  }
  try {
    const matrix = new T.Matrix4()
    points.forEach(([x, y, z], i) => {
      markers.setMatrixAt(i, matrix.makeTranslation(x, y, z))
      glows.setMatrixAt(i, matrix.makeScale(1.8, 1.8, 1.8).setPosition(x, y, z))
    })
    group.add(markers, glows)
    for (const [id, path] of Object.entries(paths)) {
      const vertices = directorPathPolyline(path)
      const geometry = new T.BufferGeometry()
      resources.push(geometry)
      geometry.setFromPoints(vertices.map(p => new T.Vector3(...p)))
      const line = new T.Line(geometry, lineMaterial)
      line.name = id
      group.add(line)
    }
    ctx.scene.add(group)
  } catch (error) { dispose(); throw error }
  return dispose
}

export function mount3d(ctx: DirectorLayerContext) {
  const { camera, controls } = ctx
  const capture = () => ({ position: camera.position.clone(), quaternion: camera.quaternion.clone(), target: controls.target.clone(),
    fov: camera.fov, far: camera.far, enabled: controls.enabled })
  let baseline: ReturnType<typeof capture> | undefined
  let view: WorldViewV2 | undefined, script: WorldKitDirectorScriptV1 | undefined, channel: PlaybackChannel | undefined
  let status: DirectorPlaybackState['status'] = 'stopped', timeSec = 0, frame: DirectorFrame | undefined
  let drawnSignature = '', removePaths: (() => void) | undefined
  let disposed = false

  function restorePose() {
    if (!baseline) return
    camera.position.copy(baseline.position)
    camera.quaternion.copy(baseline.quaternion)
    controls.target.copy(baseline.target)
    if (camera.fov !== baseline.fov || camera.far !== baseline.far) {
      camera.fov = baseline.fov
      camera.far = baseline.far
      camera.updateProjectionMatrix()
    }
    camera.updateMatrixWorld()
  }
  function restore() {
    if (baseline) { restorePose(); controls.enabled = baseline.enabled; baseline = undefined }
    frame = undefined
  }
  function applyFrame() {
    if (!baseline || !script) return
    controls.enabled = false
    if (!frame?.camera) { restorePose(); return }
    const pose = frame.camera
    camera.position.set(...pose.pos)
    controls.target.set(...pose.lookAt)
    if (camera.position.distanceToSquared(controls.target) > 1e-16) camera.lookAt(controls.target)
    const far = Math.max(baseline.far, script.cameraFar ?? 0)
    if (camera.fov !== pose.fov || camera.far !== far) {
      camera.fov = pose.fov
      camera.far = far
      camera.updateProjectionMatrix()
    }
    camera.updateMatrixWorld()
  }
  function present(next: DirectorPlaybackState['status'], time: number) {
    if (channel?.driver !== driver) return
    status = next
    timeSec = Math.max(0, Math.min(script?.duration ?? 0, time))
    if (script && status !== 'stopped') {
      baseline ??= capture()
      frame = evaluateDirectorFrame(script, timeSec, baseline.fov)
      // Between shots WorldKit holds the outgoing shot. Seeking directly into a gap must
      // give the same pose as arriving there through playback.
      if (!frame.camera) {
        let previous = -1
        for (const shot of script.shots ?? []) if (shot.end <= timeSec) previous = Math.max(previous, shot.end)
        if (previous >= 0) frame.camera = evaluateDirectorFrame(script, previous, baseline.fov).camera
      }
      applyFrame()
    } else restore()
    channel?.publish({ ready: !!script, timeSec, status, frame })
  }
  const driver: Driver = {
    play() { if (script && status !== 'playing') present('playing', timeSec >= script.duration ? 0 : timeSec) },
    pause() { if (status === 'playing') present('paused', timeSec) },
    stop() { if (script) present('stopped', 0) },
    seek(time) { if (script && Number.isFinite(time)) present(status === 'playing' ? 'playing' : 'paused', time) },
    getViewport: () => ctx.renderer?.domElement.parentElement ?? null,
  }
  function sync(next: WorldViewV2, state: DirectorExtensionState | undefined) {
    if (disposed) return
    const allowed = next.audience === 'gm' || state?.publishToPlayer === true
    const nextScript = allowed ? state?.script : undefined
    const sameScope = view?.sourceId === next.sourceId && view.floor.id === next.floor.id && view.audience === next.audience
    if (!sameScope || script?.id !== nextScript?.id || !nextScript) {
      restore()
      status = 'stopped'
      timeSec = 0
    }
    if (view !== next) {
      channel?.release(driver)
      channel = channelFor(next)
      if (channel.driver !== driver) channel.driver?.stop()
      channel.driver = driver
    }
    const nextPaths = next.audience === 'gm' && state?.showPaths ? nextScript?.paths : undefined
    // A title edit or unrelated world command also produces a fresh parsed path object.
    // Rebuild GPU resources only when the visible geometry or its marker scale changes.
    const signature = nextPaths && Object.keys(nextPaths).length
      ? JSON.stringify([nextPaths, Math.max(next.boundsMm.width, next.boundsMm.height)]) : ''
    if (signature !== drawnSignature) {
      removePaths?.()
      removePaths = undefined
      drawnSignature = signature
      if (nextPaths && signature) removePaths = visualizePaths(ctx, nextPaths, next)
    }
    view = next
    script = nextScript
    present(status, timeSec)
  }
  if (ctx.view) sync(ctx.view, ctx.state)
  return {
    sync,
    update(dt: number, _elapsed?: number) {
      if (disposed || channel?.driver !== driver || !script || status === 'stopped') return
      if (status === 'paused' || !Number.isFinite(dt) || dt <= 0) { applyFrame(); return }
      const next = timeSec + dt
      if (next >= script.duration) present('stopped', script.duration)
      else present('playing', next)
    },
    dispose() {
      if (disposed) return
      disposed = true
      restore()
      removePaths?.()
      removePaths = undefined
      drawnSignature = ''
      channel?.release(driver)
      channel = undefined
      script = undefined
      view = undefined
    },
  }
}
