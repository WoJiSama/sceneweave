import {
  escarpmentSeed, MAX_SEALED_ENCLOSURES, type EnclosureV2, type EscarpmentV2, type Id, type PointMm,
  type Visibility, type WorldStore, type WorldViewV2,
} from '@sceneweave/core'
import { enclosureShape, possibleHosts, type SpatialAction, type SpatialTool } from './spatial-tools-model.js'

export interface BuildContext {
  store: WorldStore
  apply: SpatialAction
  view: WorldViewV2
  layerId?: Id
  visibility: Visibility
  tool: SpatialTool
  onTool: (tool: SpatialTool) => void
}

/** Only new natural cliffs opt into displacement. Keep edits to unseeded
 * engineering profiles and imported worlds on their original geometry. */
export function naturalCliffDraft({ view, visibility, layerId }: BuildContext, guideMm: PointMm[], bottomElevationMm: number): EscarpmentV2 {
  return {
    id: '', floorId: view.floor.id, guideMm, highSide: 'left', visibility, layerId, seed: escarpmentSeed(guideMm),
    stations: [{ distanceMm: 0, bottomElevationMm, topElevationMm: Math.min(1e6, bottomElevationMm + 6000) }],
  }
}

export function finishCut(context: BuildContext, polygonMm = context.tool.points ?? [], level?: number) {
  const { store, view, tool, layerId, visibility, onTool, apply } = context
  const hosts = possibleHosts(store.getSnapshot(), view.floor)
  const terrainFloorId = hosts.find(f => f.id === tool.hostId)?.id
    ?? view.floor.surfaceHostFloorId ?? hosts.find(f => f.id === view.floor.id)?.id ?? hosts[0]?.id
  if (!terrainFloorId || polygonMm.length < 3) return
  const id = apply(() => store.addExcavation({
    polygonMm, floorId: view.floor.id, terrainFloorId, layerId, visibility,
    bottomElevationMm: level ?? view.floor.elevationMm, clearHeightMm: 3500,
    entranceFrame: 'rock', ceiling: { kind: 'natural' },
  }))
  if (id) onTool({ section: 'excavation', id, hostId: terrainFloorId })
}

export function glassPreview(context: BuildContext, centerMm: PointMm, elevationMm: number, reach?: number): Omit<EnclosureV2, 'id'> | undefined {
  const { store, view, tool: { drawing }, layerId, visibility } = context
  if (!drawing || drawing === 'cut' || drawing === 'tunnel' || drawing === 'cliff') return
  const kind = drawing === 'geodesic' ? 'dome' : drawing
  const width = Math.max(500, Math.min(60_000, Math.round(reach ?? (kind === 'vault' ? 1800 : 4000))))
  const shape = enclosureShape(kind, width, kind === 'vault' ? width * 2.5 : width, Math.min(60_000, Math.max(2500, width)))
  const sealMedium = (store.getSnapshot().enclosures?.filter(v => v.sealMedium).length ?? 0) < MAX_SEALED_ENCLOSURES
  return {
    centerMm, baseElevationMm: elevationMm, shape, rotationDeg: 0, floorId: view.floor.id, layerId,
    frame: drawing === 'geodesic' ? 'geodesic' : kind === 'dome' ? 'radial' : kind === 'vault' ? 'ribbed' : 'minimal',
    sealMedium, visibility,
  }
}

export function placeGlass(context: BuildContext, centerMm: PointMm, elevationMm: number, reach?: number) {
  const draft = glassPreview(context, centerMm, elevationMm, reach)
  if (!draft) return
  const id = context.apply(() => context.store.addEnclosure(draft))
  if (id) context.onTool({ section: 'enclosure', id })
}
