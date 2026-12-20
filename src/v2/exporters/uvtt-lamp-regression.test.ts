import { describe, expect, it } from 'vitest'
import { buildUvttDocument } from './uvtt-exporter.js'
import { buildScene3DBundle } from './scene3d-exporter.js'
import { filterWorldForAudience, WorldStore, createBlankWorld, type PropV2 } from '@sceneweave/core'
import { exportProjectArchiveV2, importProjectArchiveV2 } from '@sceneweave/storage'

const floorId = 'ground'

function lamp(id: string, x: number, y: number, patch: Partial<PropV2> = {}): PropV2 {
  return {
    id, floorId, name: id, category: 'generic', moduleKind: 'lamp', visibility: 'public',
    positionMm: { x, y }, elevationMm: 0, rotationDeg: 0, layer: 'object',
    sizeMm: { width: 560, depth: 400, height: 2350 }, ...patch,
  }
}

function mountedStore(prop: PropV2 = lamp('lamp', 5365, 5370)) {
  const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 16000 }))
  expect(store.addWall({ floorId, startMm: { x: 2500, y: 4900 }, endMm: { x: 8000, y: 4900 }, heightMm: 2750 })).toBeTruthy()
  expect(store.addProp(prop)).toBe(prop.id)
  expect(store.setWorldRelations({ enabled: true })).toBe(true)
  return store
}

describe('UVTT mounted lamp regressions', () => {
  it('uses the live bulb position and preserves the default lamp glow after pinning', () => {
    const store = mountedStore()
    const before = filterWorldForAudience(store.getSnapshot(), 'gm')
    const live = before.props.find(prop => prop.id === 'lamp')!
    const bulb = live.mount?.lightPositionMm
    expect(bulb).toBeDefined()
    const first = buildUvttDocument(before, { gridSizeMm: 1000 }).lights
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ color: 'ffffc087', range: 6.5, intensity: 1.3,
      position: { x: bulb!.x / 1000, y: bulb!.y / 1000 } })
    expect(store.pinPropMount('lamp')).toBe(true)
    const after = filterWorldForAudience(store.getSnapshot(), 'gm')
    expect(after.props[0].mount).toBeUndefined()
    const second = buildUvttDocument(after, { gridSizeMm: 1000 }).lights
    expect(second).toHaveLength(1)
    expect(second[0].position).toEqual(first[0].position)
    const fixture = buildScene3DBundle(before).props[0]
    expect(fixture).toMatchObject({ moduleKind: 'lamp', mountedAs: 'wall', glow: { radius: 6.5,
      position: { x: bulb!.x / 1000, y: bulb!.elevationMm / 1000, z: bulb!.y / 1000 } } })
    expect(buildScene3DBundle(after).props[0]).toEqual(fixture)
    expect(store.updateProp('lamp', { glow: null })).toBe(true)
    expect(buildScene3DBundle(filterWorldForAudience(store.getSnapshot(), 'gm')).props[0].glow).toBeUndefined()
  })

  it('recovers an authored transform and mounted bulb geometry after ZIP reopen', () => {
    const authored = lamp('lamp', 5365, 5370, { rotationDeg: 37.5, scale: 1.3, mirrored: true })
    const store = mountedStore(authored)
    const before = filterWorldForAudience(store.getSnapshot(), 'gm')
    const lightBefore = buildUvttDocument(before, { gridSizeMm: 1000 }).lights[0]
    expect(store.pinPropMount('lamp')).toBe(true)
    const reopened = new WorldStore(importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot())))
    expect(reopened.updateProp('lamp', { autoMount: true })).toBe(true)
    const restored = reopened.getSnapshot().props.find(prop => prop.id === 'lamp')!
    expect(restored).toMatchObject({ positionMm: authored.positionMm, elevationMm: authored.elevationMm,
      sizeMm: authored.sizeMm, rotationDeg: authored.rotationDeg, scale: authored.scale, mirrored: authored.mirrored })
    expect(restored.mountSource).toBeUndefined()
    expect(restored.pinnedMount).toBeUndefined()
    const lightAfter = buildUvttDocument(filterWorldForAudience(reopened.getSnapshot(), 'gm'), { gridSizeMm: 1000 }).lights[0]
    expect(lightAfter.position).toEqual(lightBefore.position)
  })

  it('places a mirrored fixed bulb on the opposite local-depth side', () => {
    const store = mountedStore()
    const mounted = filterWorldForAudience(store.getSnapshot(), 'gm').props[0]
    const center = mounted.positionMm
    expect(store.pinPropMount('lamp')).toBe(true)
    expect(store.updateProp('lamp', { rotationDeg: 90, sizeMm: { width: 560, depth: 400, height: 2350 }, scale: 1.25, mirrored: true })).toBe(true)
    const fixed = filterWorldForAudience(store.getSnapshot(), 'gm').props[0]
    expect(fixed.pinnedMount).toBe('wall')
    const light = buildUvttDocument(filterWorldForAudience(store.getSnapshot(), 'gm'), { gridSizeMm: 1000 }).lights[0]
    expect(light.position).toEqual({ x: (center.x + 90) / 1000, y: center.y / 1000 })
  })

  it('keeps a bulb-only privacy mask from hiding the lamp while removing its UVTT light', () => {
    const store = mountedStore()
    const initial = filterWorldForAudience(store.getSnapshot(), 'gm').props[0]
    const bulb = initial.mount!.lightPositionMm!
    expect(store.pinPropMount('lamp')).toBe(true)
    const doc = store.getSnapshot()
    const player = filterWorldForAudience({ ...doc, privacyMasks: [{ id: 'cover', floorId,
      polygonMm: [{ x: 4900, y: 5250 }, { x: 6200, y: 5250 }, { x: 6200, y: 6100 }, { x: 4900, y: 6100 }],
      preservePublicRooms: false }] }, 'player')
    expect(bulb.x).toBeGreaterThanOrEqual(4900)
    expect(bulb.x).toBeLessThanOrEqual(6200)
    expect(player.props.some(prop => prop.id === 'lamp')).toBe(true)
    expect(buildUvttDocument(player, { gridSizeMm: 1000 }).lights).toEqual([])
    expect(buildScene3DBundle(player).props[0].glow).toBeUndefined()
    expect(buildUvttDocument(filterWorldForAudience(doc, 'gm'), { gridSizeMm: 1000 }).lights).toHaveLength(1)
  })
})
