import type * as THREE from 'three'
import type { AudienceSceneV2, CameraViewpointV2, FloorCompositionV2, ThemePack3D } from '@sceneweave/core'

type ThemePack3DInstance = ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture>

export interface ThemePackLoadOptions {
  packs?: ReadonlyMap<string, ThemePack3DInstance>
  visualRevision?: number
  /** Player- and layer-filtered portal inputs for the same project in either audience. */
  publicScene?: AudienceSceneV2 & { readonly audience: 'player' }
  spatial?: {
    scene: AudienceSceneV2
    composition: FloorCompositionV2
    openingPose?: CameraViewpointV2
    /** Only an offscreen export may replace dynamic optics with physical geometry. */
    staticExport?: boolean
  }
}

export type PackResolver = (packId?: string) => ThemePack3DInstance

export function makePackResolver(pack: ThemePack3DInstance, packs?: ReadonlyMap<string, ThemePack3DInstance>): PackResolver {
  return packId => (packId ? packs?.get(packId) : undefined) ?? pack
}

const packInstanceIds = new WeakMap<object, number>()
let nextPackInstanceId = 1

function instanceId(pack: ThemePack3DInstance): number {
  let id = packInstanceIds.get(pack)
  if (id === undefined) {
    id = nextPackInstanceId++
    packInstanceIds.set(pack, id)
  }
  return id
}

/** Stable signature over (packId, packInstance) identity so freshly cloned Maps with identical entries do not rebuild. */
export function collectLoadedPacksKey(pack: ThemePack3DInstance, packs?: ReadonlyMap<string, ThemePack3DInstance>): string {
  const entries = new Map<string, number>([[pack.id, instanceId(pack)]])
  if (packs) {
    for (const [id, entry] of packs) entries.set(id, instanceId(entry))
  }
  return [...entries.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, ref]) => `${id}#${ref}`).join('|')
}
