import type { Id, MapTokenV2, TacticalGridV2, TokenFootprintV2 } from './world.js'

export function getTokenFootprintMm({ footprint }: Pick<MapTokenV2, 'footprint'>, grid: Pick<TacticalGridV2, 'sizeMm'>) {
  return footprint.mode === 'cells'
    ? { width: footprint.columns * grid.sizeMm, depth: footprint.rows * grid.sizeMm }
    : { width: footprint.widthMm, depth: footprint.depthMm }
}

export function usesAuthoredTokenTransform(token?: MapTokenV2): boolean {
  return token?.authoredScaleAndAnchor === true || token?.appearance !== undefined
}

/** Copy just the footprint fields published to a player view. */
export function publicTokenFootprint(footprint: TokenFootprintV2): TokenFootprintV2 {
  if (footprint.mode === 'cells') return { mode: 'cells', columns: footprint.columns, rows: footprint.rows }
  return { mode: 'physical', widthMm: footprint.widthMm, depthMm: footprint.depthMm }
}

export function getMapTokenAssetIds(token: MapTokenV2): string[] {
  return Array.from(new Set<Id>(token.appearance?.poses.flatMap(pose => [pose.modelAssetId, pose.textureAssetId])))
}
