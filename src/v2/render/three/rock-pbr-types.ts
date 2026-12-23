import type * as THREE from 'three'
import type { RockLithology } from '@sceneweave/terrain'

export interface RockPbrManifestEntry {
  readonly lithology: RockLithology
  readonly albedoFile: string
  readonly normalFile: string
  readonly controlsFile: string
  readonly albedoSize: number
  readonly normalSize: number
  readonly controlsSize: number
  readonly albedoMeanLinear: readonly [number, number, number]
  readonly macroMeters: readonly [number, number]
  readonly microMeters: readonly [number, number]
  readonly normalStrength: number
  readonly bakerVersion: number
  readonly seed: number
}

export interface RockPbrManifest {
  readonly version: number
  readonly materials: Readonly<Record<RockLithology, RockPbrManifestEntry>>
}

export interface RockPbrUniformBundle {
  readonly swRockAlbedo: { value: THREE.Texture }
  readonly swRockNormalXY: { value: THREE.Texture }
  readonly swRockControls: { value: THREE.Texture }
  readonly swRockMean: { value: THREE.Vector3 }
  readonly swRockScale: { value: THREE.Vector4 }
  readonly swRockProfile: { value: THREE.Vector4 }
  readonly swRockReady: { value: number }
}

export interface RockPbrLease {
  readonly lithology: RockLithology
  readonly uniforms: RockPbrUniformBundle
  readonly readyPromise: Promise<boolean>
  isReady(): boolean
  readonly macroMeters: readonly [number, number]
  readonly microMeters: readonly [number, number]
  readonly normalStrength: number
  readonly albedoMeanLinear: readonly [number, number, number]
}
