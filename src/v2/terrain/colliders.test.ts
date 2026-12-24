import { expect, it } from 'vitest'
import { filterWorldForAudience } from '../core/audience.js'
import { createBlankWorld } from '../core/starter-scenes.js'
import type { PropV2, RoomV2, WorldDocumentV2 } from '../core/world.js'
import { compileColliders } from './colliders.js'

it('keeps public forest scenery out of player colliders with or without an unmasked GM room', () => {
  const worldA = createBlankWorld({ widthMm: 8000, heightMm: 8000 })
  const floorId = worldA.floors[0].id
  const solidPine: PropV2 = {
    id: 'solid-pine', floorId, name: 'Pine', category: 'pine-tree', volumeKind: 'tree',
    positionMm: { x: 6000, y: 6000 }, sizeMm: { width: 1000, depth: 1200, height: 3000 },
    elevationMm: 0, rotationDeg: 0, layer: 'canopy', visibility: 'public',
  }
  const backdropPine: PropV2 = {
    ...solidPine, id: 'backdrop-pine', positionMm: { x: 2000, y: 2000 }, isDecoration: true, publicBackdrop: true,
  }
  const backdropOak: PropV2 = {
    ...backdropPine, id: 'backdrop-oak', name: 'Oak', category: 'broadleaf-tree', positionMm: { x: 3000, y: 3000 },
  }
  worldA.props = [solidPine, backdropPine, backdropOak]

  const secretRoom: RoomV2 = {
    id: 'secret-room', floorId, name: 'Secret room', purpose: 'hideout', visibility: 'gm',
    polygonMm: [{ x: 1000, y: 1000 }, { x: 4000, y: 1000 }, { x: 4000, y: 4000 }, { x: 1000, y: 4000 }],
    elevationMm: 0, floorMaterial: 'stone-floor',
  }
  const worldB: WorldDocumentV2 = {
    ...worldA, rooms: [secretRoom], walls: [{
      id: 'secret-wall', floorId, roomIds: [secretRoom.id],
      startMm: secretRoom.polygonMm[0], endMm: secretRoom.polygonMm[1],
      heightMm: 2600, thicknessMm: 200, elevationMm: 0, style: 'ruins-stone',
      blocksSight: true, blocksMovement: true, openings: [],
    }],
  }

  const playerA = filterWorldForAudience(worldA, 'player')
  const playerB = filterWorldForAudience(worldB, 'player')
  expect(playerB.props).toStrictEqual(playerA.props)
  expect(playerB.props.map(prop => prop.id)).toEqual([solidPine.id, backdropPine.id, backdropOak.id])

  const boxesA = compileColliders(playerA)
  const boxesB = compileColliders(playerB)
  expect(boxesB).toStrictEqual(boxesA)
  expect(boxesB).toStrictEqual(compileColliders({ ...playerB, props: [solidPine] }))
  expect(boxesB).toStrictEqual([{
    id: 'prop:solid-pine', tag: 'prop', kind: 'solid', minX: 5.5, maxX: 6.5, minY: 0, maxY: 3, minZ: 5.4, maxZ: 6.6,
  }])
})
