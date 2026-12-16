import type { PointMm } from '@sceneweave/core'
import type { ScenePlan } from './index.js'

/** Service wings open onto a continuous main hall. The free west gable is the public entrance. */
export function generateInterior(scene: ScenePlan) {
  const { rng, theme } = scene
  const { interior } = theme
  const serviceCount = { small: 2, medium: 3, large: 4 }[scene.size]
  const columns = Math.ceil(serviceCount / 2)
  const widths = Array.from({ length: columns }, () => rng.int(11, 14) * 500)
  const west = 1400
  const wingDepth = rng.int(10, 13) * 500
  const hallDepth = rng.int(11, 14) * 500
  const vaultDepth = 3500
  const north = 1400 + (scene.reserveVaultSpace ? vaultDepth : 0)
  const hallY = north + wingDepth
  const span = widths.reduce((sum, width) => sum + width, 0)
  const ground = interior?.ground ?? (theme.industrial ? 'ground-gravel' : 'ground-loam')
  scene.ground(span + west * 2, hallY + hallDepth + wingDepth + 1400, ground)
  const hall = scene.room(west, hallY, span, hallDepth, theme.rooms[0], 'hall')
  let chimney: PointMm | undefined
  let x = west
  for (const [column, width] of widths.entries()) {
    const center = x + width / 2
    const tableY = hallY + hallDepth / 2
    scene.prop(theme.table, center, tableY, hall)
    scene.prop(theme.seat, center, tableY - 1000, hall)
    scene.prop(theme.seat, center, tableY + 1000, hall)
    scene.illuminate(scene.prop('lantern', x + 650, hallY + 650, hall))
    for (const [side, y] of [north, hallY + hallDepth].entries()) {
      const index = column * 2 + side + 1
      if (index > serviceCount) continue
      const serviceRoom = interior?.serviceRooms[index - 1]
      const purpose = serviceRoom?.purpose ?? ['hall', 'kitchen', 'quarters', 'stores', 'quarters'][index]
      const room = scene.room(x, y, width, wingDepth, theme.rooms[index], purpose, theme.exterior,
        purpose === 'kitchen' ? 'stone-floor' : theme.floor)
      if (serviceRoom) {
        const [nearProp, farProp] = serviceRoom.props
        scene.prop(nearProp, x + 1500, y + 1150, room)
        scene.prop(farProp, x + width - 1150, y + 1150, room)
      } else if (purpose === 'quarters') {
        scene.prop('bed', x + 1400, y + 1600, room, theme.industrial ? '休眠舱床' : '客床')
        scene.prop('crate', x + width - 1150, y + 1100, room)
      } else if (purpose === 'stores') {
        scene.prop('crate', x + 1150, y + 1000, room)
        scene.prop('barrel', x + width - 1000, y + 1000, room)
      } else {
        scene.prop('counter-kitchen', x + 1500, y + 1000, room)
        const station = scene.prop(theme.industrial ? 'tool-rack' : 'stove-masonry', x + width - 1100, y + 1100, room)
        if (!theme.industrial) chimney = station.positionMm
      }
      scene.illuminate(scene.prop('lantern', x + width - 700, y + wingDepth - 700, room))
    }
    x += width
  }
  const vaultLightColor = scene.reserveVaultSpace ? rng.pick(theme.colors) : undefined
  if (scene.secret) scene.vault(west, north - vaultDepth, widths[0], vaultDepth, vaultLightColor)
  scene.sharedDoors()
  const publicIds = new Set(scene.doc.rooms.filter(room => room.visibility === 'public').map(room => room.id))
  for (const wall of scene.doc.walls) {
    if (wall.roomIds.length !== 1 || !publicIds.has(wall.roomIds[0])) continue
    if (scene.reserveVaultSpace && wall.startMm.y === north && wall.endMm.y === north
      && Math.min(wall.startMm.x, wall.endMm.x) === west) continue
    const entrance = wall.roomIds[0] === hall.id && wall.startMm.x === west && wall.endMm.x === west
    scene.opening(wall, entrance ? 'door' : 'window')
  }
  scene.roof(chimney)
}
