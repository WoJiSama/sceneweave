import type * as THREE from 'three'
import type { AudienceSceneV2, CameraViewpointV2, FloorCompositionV2, ThemePack3D } from '@sceneweave/core'
import { loadSurfaceTexture } from './surface-image.js'

type ThemePack3DInstance = ThemePack3D<typeof THREE, THREE.Object3D, THREE.Texture>

export interface ThemePackLoadOptions {
  packs?: ReadonlyMap<string, ThemePack3DInstance>
  visualRevision?: number
  /** Navigation is available before the full editing and capture scene.
   * Read moved at handoff to avoid resetting a user's camera. */
  onOverview?: (navigation: { readonly moved: boolean }) => void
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

const configured = new WeakSet<ThemePack3DInstance>()
function configure(pack: ThemePack3DInstance) {
  // The loader captures no view, renderer or export state. Each theme
  // continues to own its texture cache, even when shared across engines.
  if (pack.setSurfaceTextureLoader && !configured.has(pack)) {
    pack.setSurfaceTextureLoader(loadSurfaceTexture)
    configured.add(pack)
  }
  return pack
}

export function makePackResolver(pack: ThemePack3DInstance, packs?: ReadonlyMap<string, ThemePack3DInstance>): PackResolver {
  configure(pack)
  return packId => {
    const other = packId ? packs?.get(packId) : undefined
    return other && other !== pack ? configure(other) : pack
  }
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
