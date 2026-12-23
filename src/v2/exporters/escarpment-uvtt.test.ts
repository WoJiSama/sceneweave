import { expect, it } from 'vitest'
import { createBlankWorld, filterSceneForAudience, WorldStore } from '@sceneweave/core'
import { compileGeology } from '@sceneweave/terrain'
import { buildUvttDocument } from './uvtt-exporter.js'

it('exports a physical eye-height cliff section and omits a private host from UVTT', () => {
  const store = new WorldStore(createBlankWorld({ widthMm: 20000, heightMm: 16000 }))
  const id = store.addEscarpment({
    floorId: 'ground', visibility: 'public', highSide: 'left',
    guideMm: [{ x: 2500, y: 8000 }, { x: 17500, y: 8000 }],
    stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 6000, overhangMm: 3000 }],
  })!
  expect(id).toBeTruthy()
  function exported(audience: 'gm' | 'player') {
    const scene = filterSceneForAudience(store.getSnapshot(), audience)
    compileGeology(scene)
    return buildUvttDocument(scene.floors[0], { gridSizeMm: 1000 })
  }
  const open = exported('player').line_of_sight
  expect(open.length).toBeGreaterThan(0)
  // At an eye height of 1.2 m the straight face is 0.6 m ahead of
  // the 8 m foot. Export the solid slice, neither the foot nor the lip.
  expect(open.some(([a, b]) => a.y === 8.6 && b.y === 8.6)).toBe(true)
  expect(store.updateEscarpment(id, { visibility: 'gm' })).toBe(true)
  expect(exported('gm').line_of_sight).toEqual(open)
  expect(exported('player').line_of_sight).toEqual([])
})
