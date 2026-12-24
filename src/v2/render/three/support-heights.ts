import type { AudienceSceneV2 } from '@sceneweave/core'

/** Undo the additive foundation offset using the same floors projected
 * twice. Preserve the original order, mounting and explicit path ends. */
export function restoreSupportHeights(floors: AudienceSceneV2['floors'], shifted: AudienceSceneV2) {
  const undo = <T extends { elevationMm: number }>(item: T, twice: T) =>
    item === twice ? item : { ...item, elevationMm: item.elevationMm - (twice.elevationMm - item.elevationMm) }
  return floors.map((v, i) => {
    const next = shifted.floors[i]
    return { ...v, walls: v.walls.map((w, j) => undo(w, next.walls[j])),
      rooms: v.rooms.map((r, j) => undo(r, next.rooms[j])),
      lights: v.lights.map((l, j) => undo(l, next.lights[j])),
      paths: v.paths.map((p, j) => {
        const other = next.paths[j]
        if (p === other) return p
        const from = p.fromElevationMm ?? p.elevationMm, to = p.toElevationMm ?? p.elevationMm
        return { ...undo(p, other), fromElevationMm: from - ((other.fromElevationMm ?? from) - from),
          toElevationMm: to - ((other.toElevationMm ?? to) - to) }
      }),
      props: v.props.map((p, j) => {
        const other = next.props[j], mount = p.mount
        const prop = undo(p, other)
        if (!mount || !other.mount || p === other) return prop
        const light = mount.lightPositionMm
        return { ...prop, mount: { ...undo(mount, other.mount),
          ...(light && other.mount.lightPositionMm && { lightPositionMm: undo(light, other.mount.lightPositionMm) }) } }
      }) }
  })
}
