import type { AudienceSceneV2, WorldViewV2 } from '@sceneweave/core'
import type { GeologyV2 } from './geology.js'

// Deriving spill paths leaves the entire geological input untouched.
export const projectionGeology = new WeakMap<Pick<AudienceSceneV2, 'floors' | 'excavations'>, GeologyV2>()

// Only a complete WorldStore GM projection can be shared with edit commands.
export const editorSceneInputs = new WeakSet<AudienceSceneV2>()

// A token has no reference to either projection. Only a fully verified
// publication can read the detached, signature-checked numeric tiles.
export const tilePublication = new WeakMap<GeologyV2, object>()

// Private access to the numeric sample cache. No renderer or public
// projection can capture or replace a host's height buffer.
export const gridSamples = new WeakMap<GeologyV2, Map<string, {
  xs: readonly number[]; ys: readonly number[]; levels: Float64Array
}>>()

// An opening plan can use the paint union before anyone needs an underside.
type GroundWork = () => Generator<void, GeologyV2>
export const pendingGround = new WeakMap<Pick<AudienceSceneV2, 'floors' | 'excavations'>, GroundWork>()
export const pendingViews = new WeakMap<WorldViewV2, GroundWork>()

// Layout may rebox an ordered list, or materialize an absent list as [].
// Never accept a changed member, an omitted mask or a different order.
function sameMembers(a?: readonly unknown[], b?: readonly unknown[]) {
  return a === b || (a?.length ?? 0) === (b?.length ?? 0) && (!a || a.every((item, i) => item === b?.[i]))
}

function sameFloor(a: WorldViewV2, b: WorldViewV2) {
  return a === b || a.floor === b.floor && a.sourceId === b.sourceId && a.audience === b.audience &&
    a.boundsMm === b.boundsMm && a.environment === b.environment && a.layers === b.layers &&
    a.terrainAreas === b.terrainAreas && a.escarpments === b.escarpments && a.excavations === b.excavations &&
    a.buildings === b.buildings && a.rooms === b.rooms && a.walls === b.walls && a.paths === b.paths &&
    a.props === b.props && a.lights === b.lights && a.spills === b.spills && a.privacyMasks === b.privacyMasks &&
    a.relations === b.relations && a.derivedRelations === b.derivedRelations &&
    sameMembers(a.privacyVolumes, b.privacyVolumes) && sameMembers(a.enclosures, b.enclosures)
}

/** Only collapse presentation wrappers within this exact sibling projection.
 * An editor override (even a single replacement paint array) stays distinct. */
export function sourceFloor(view: WorldViewV2, scene: AudienceSceneV2) {
  return scene.floors.find(v => sameFloor(view, v)) ?? view
}

/** Check every field before sharing an entire prepared projection, including
 * non-terrain data returned to callers. Keep this independent of floor IDs. */
export function sameProjection(a: AudienceSceneV2, b: AudienceSceneV2) {
  return a.sourceId === b.sourceId && a.audience === b.audience && a.environment === b.environment &&
    a.cameraViewpoints === b.cameraViewpoints && a.opening3D === b.opening3D &&
    a.escarpments === b.escarpments && a.excavations === b.excavations &&
    sameMembers(a.privacyVolumes, b.privacyVolumes) && sameMembers(a.enclosures, b.enclosures) &&
    a.floors.length === b.floors.length && a.floors.every((v, i) => {
      const w = b.floors[i]
      return v === w || sameFloor(v, w) && v.name === w.name && v.packId === w.packId && v.grid === w.grid &&
        v.notes === w.notes && v.assets === w.assets && v.extensions === w.extensions && v.spatialReferences === w.spatialReferences
    })
}
