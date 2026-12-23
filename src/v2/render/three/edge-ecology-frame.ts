import * as THREE from 'three'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'

export interface EdgeEcologyFrameV3 {
  readonly elapsedSeconds: number
  readonly windDirX: number
  readonly windDirZ: number
  readonly windStrength: number
  readonly detailScale: number
  readonly quality: ThreeQuality
  readonly purpose: 'viewport' | 'capture' | 'export'
  readonly fast?: boolean
}

export interface EdgeEcologyUniformsV3 {
  /** [elapsedSeconds, windDirX, windDirZ, windStrength] */
  readonly swEcologyWind: { value: THREE.Vector4 }
  /** [detailScale, isFast(0|1), isExport(0|1), qualityTier(0=balanced,1=high)] */
  readonly swEcologyFrame: { value: THREE.Vector4 }
}

const frames = new WeakMap<ResourceTracker, EdgeEcologyUniformsV3>()

/** Shared per-tracker animation & detail uniforms for lit and depth edge-ecology shaders. */
export function edgeEcologyUniforms(tracker: ResourceTracker, quality: ThreeQuality = 'high'): EdgeEcologyUniformsV3 {
  let state = frames.get(tracker)
  if (!state) {
    state = {
      swEcologyWind: { value: new THREE.Vector4(0, 0.85, 0.52, 0.35) },
      swEcologyFrame: { value: new THREE.Vector4(quality === 'balanced' ? 0.55 : 1, 0, 0, quality === 'balanced' ? 0 : 1) },
    }
    frames.set(tracker, state)
  }
  return state
}

export function setEdgeEcologyFrame(tracker: ResourceTracker, frame: EdgeEcologyFrameV3): void {
  const { swEcologyWind, swEcologyFrame } = edgeEcologyUniforms(tracker, frame.quality)
  const staticPose = frame.purpose === 'export'
  swEcologyWind.value.set(
    staticPose ? 0 : frame.elapsedSeconds,
    frame.windDirX,
    frame.windDirZ,
    staticPose ? 0 : Math.max(0, frame.windStrength),
  )
  swEcologyFrame.value.set(
    frame.purpose !== 'viewport' ? 1 : frame.fast ? 0.4 : frame.detailScale,
    frame.fast ? 1 : 0,
    staticPose ? 1 : 0,
    frame.quality === 'balanced' ? 0 : 1,
  )
}
