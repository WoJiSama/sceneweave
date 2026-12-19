import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { houseId, readCatalogList } from './catalog-preferences.js'
import { filterGroups, hitGroup } from './map-views.js'
import { defaults, loadBindings, rebind } from './use-map-navigation.js'

afterEach(() => vi.unstubAllGlobals())

describe('workshop key and catalog preferences', () => {
  it('upgrades movement-only settings and swaps collisions across movement and editing', () => {
    const legacy = { w: 'i', a: 'j', s: 'k', d: 'd', q: 'q', e: 'e' }
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(legacy) })
    const previous = loadBindings()
    expect(previous).toEqual({ ...defaults, ...legacy })
    const changed = rebind(previous, 'rotate', 'i')
    expect(changed).toEqual({ ...previous, rotate: 'i', w: 'r' })
    expect(rebind(changed, 'w', 'b')).toBe(changed)
    expect(rebind(changed, 'fit', 'v')).toBe(changed)
    expect(rebind(changed, 'focus', 'home')).toMatchObject({ focus: 'home', fit: 'f' })
  })

  it('recovers from damaged, conflicting, reserved and inaccessible key settings', () => {
    for (const stored of ['{', '{"rotate":"w"}', '{"panels":"p"}', '{"fit":12}']) {
      vi.stubGlobal('localStorage', { getItem: () => stored })
      expect(loadBindings()).toEqual(defaults)
    }
    vi.stubGlobal('localStorage', { getItem() { throw new Error('unavailable') } })
    expect(loadBindings()).toEqual(defaults)
  })

  it('only restores known public IDs, canonicalizes numbers and keeps the most recent placements', () => {
    expect(houseId('0021')).toBe('21')
    expect(houseId('268738561')).toBeUndefined()
    expect(readCatalogList('favoriteHouses', ['1', '01', 2, '1e2', '-8', '0', '268738560'])).toEqual(['1', '268738560'])
    expect(readCatalogList('recentHouses', Array.from({ length: 10 }, (_, i) => String(i + 1)))).toHaveLength(8)
    expect(readCatalogList('favoriteProps', ['trestle-table', 'private-id', null, 'trestle-table'])).toEqual(['trestle-table'])
    expect(readCatalogList('recentProps', null)).toEqual([])
  })

  it('filters categories on the GM side alone and keeps player masking independent of GM visibility', () => {
    const store = new WorldStore(createBlankWorld())
    expect(store.addPrivacyMask({ floorId: 'ground', preservePublicRooms: false,
      polygonMm: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 2000 }, { x: 0, y: 2000 }] })).toBeTruthy()
    const gm = filterWorldForAudience(store.getSnapshot(), 'gm')
    const player = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(hitGroup.opening).toBe(hitGroup.wall)
    expect(filterGroups(gm, ['privacyMasks']).privacyMasks).toHaveLength(0)
    expect(gm.privacyMasks).toHaveLength(1)
    expect(player.privacyMasks).toHaveLength(1)
    expect(filterGroups(player, ['privacyMasks', 'rooms', 'walls'])).toBe(player)
  })
})
