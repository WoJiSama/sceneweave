import {
  filterSceneForAudience, hasNonZeroHeightfield, isLayerHidden, type GroundSupportV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { compileGeology } from './geology.js'
import { groundPaints } from './floating.js'

type Island = Extract<GroundSupportV2, { mode: 'floating' | 'auto' }>

function implicit(support: GroundSupportV2 | undefined): support is Island {
  return (support?.mode === 'auto' || support?.mode === 'floating') && support.shell === undefined
}

/** Freeze the shape for a loaded legacy world before the first live edit.
 * Both audiences must be able to keep their clearances for an upgrade.
 * Valid geometry and IDs are obtained from each filtered terrain projection. */
export function migrateFloatingShells(doc: WorldDocumentV2): WorldDocumentV2 {
  const layers = new Set(doc.floors.filter(floor => floor.terrainDomain === 'patches').map(floor => floor.id))
  const sculpted = doc.floors.filter(floor => layers.has(floor.id) && !floor.floatingShell && hasNonZeroHeightfield(floor.heightfield))
  const painted = new Set(doc.terrainAreas.filter(area => layers.has(area.floorId) && implicit(area.groundSupport)).map(area => area.floorId))
  if (!sculpted.length && !painted.size) return doc
  const sculptedIds = new Set(sculpted.map(floor => floor.id))
  // An unmasked public paint with no enclosing space suppresses sculpted
  // fallback for both audiences. No legacy shape exists to migrate there.
  if (!painted.size && !doc.extensions && !doc.privacyMasks.length && !doc.rooms.some(r => r.visibility !== 'public')) {
    const exposed = new Set(doc.terrainAreas.filter(a => a.kind === 'ground' && a.visibility === 'public' &&
      a.spaceId === undefined && !isLayerHidden(doc.layers, a.layerId)).map(a => a.floorId))
    if (sculpted.every(floor => exposed.has(floor.id))) return doc
  }
  const gmScene = filterSceneForAudience(doc, 'gm')
  const playerScene = filterSceneForAudience(doc, 'player')
  // An implicit painted support still needs the full two-audience clearance
  // decision, including paints that disappear from one projection.
  const needsShell = (scene: typeof gmScene) => scene.floors.some(view =>
    sculptedIds.has(view.floor.id) && !groundPaints(view).length)
  if (!painted.size && !needsShell(gmScene) && !needsShell(playerScene)) return doc
  const gm = compileGeology(gmScene)
  const player = compileGeology(playerScene)
  let changed = false
  const floors = doc.floors.map(floor => {
    if (!sculptedIds.has(floor.id)) return floor
    const gmChoice = gm.sculptedShell(floor.id), playerChoice = player.sculptedShell(floor.id)
    if (!gmChoice && !playerChoice) return floor
    changed = true
    return { ...floor, floatingShell: gmChoice === 'legacy' || playerChoice === 'legacy' ? 'legacy' as const : 'contour' as const }
  })
  const gmShells = new Map([...painted].map(id => [id, gm.patchShells(id)]))
  const playerShells = new Map([...painted].map(id => [id, player.patchShells(id)]))
  const terrainAreas = doc.terrainAreas.map(area => {
    const { floorId, groundSupport, id } = area
    if (!layers.has(floorId) || !implicit(groundSupport)) return area
    const gm = gmShells.get(floorId)?.get(id)
    const visibility = playerShells.get(floorId)?.get(id)
    const shell = gm === 'contour' && visibility !== 'legacy' ? 'contour' : 'legacy'
    changed = true
    return { ...area, groundSupport: { ...groundSupport, shell } as Island }
  })
  return changed ? { ...doc, floors, terrainAreas, relations: { ...doc.relations, enabled: doc.relations?.enabled ?? false, spatialVersion: 2 } } : doc
}
