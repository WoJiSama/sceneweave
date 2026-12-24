import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, filterWorldForAudience, parseWorldBlueprint,
  type Audience, type TerrainExcavationV2,
} from '@sceneweave/core'
import { compileGeology, geologyForView } from './geology.js'
import { extractExcavationApertures } from './portal-apertures.js'
import { prepareSpatialScene } from './spatial-query.js'

const p = (x: number, y: number) => ({ x, y })
const rect = (x: number, y: number, w: number, h: number) => [p(x,y),p(x+w,y),p(x+w,y+h),p(x,y+h)]

function published(name: string, audience: Audience) {
  const url = new URL('../../../public/assets/home-scenes/projects/' + name + '.sceneweave2.zip', import.meta.url)
  const doc = parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
  const scene = prepareSpatialScene(filterSceneForAudience(doc, audience))
  const geology = compileGeology(scene)
  const portals = scene.floors.flatMap(v => extractExcavationApertures(v,geology,scene))
  return { scene, portals }
}

function gallery(audience: Audience = 'gm') {
  const v = filterWorldForAudience(createBlankWorld({ widthMm: 16000, heightMm: 14000 }), audience)
  const floorId = v.floor.id
  v.escarpments = [{ id: 'ledge', visibility: 'public', highSide: 'left', floorId, guideMm: [p(0,9500),p(16000,9500)],
    stations: [0,16000].map(distanceMm => ({ distanceMm, bottomElevationMm: 0, topElevationMm: 7200 })) }]
  const cut: TerrainExcavationV2 = { id: 'passage', visibility: 'public', floorId, terrainFloorId: floorId,
    bottomElevationMm: 250, clearHeightMm: 3500, ceiling: { kind: 'flat' }, entranceFrame: 'none',
    polygonMm: rect(3500,2500,6000,9000) }
  v.excavations = [cut]
  return { v, cut, floorId }
}

describe('public exterior excavation mouths', () => {
  it.each([
    ['canyon-city','cut-87',7,11800,230,14630,27500,5750],
    ['cliff-fortress','cut-192',2,16000,680,21580,23600,7800],
  ] as const)('fits the unframed %s gate and excludes private neighbours', (name,id,count,width,sill,top,y,rise) => {
    const { scene, portals } = published(name,'player')
    const gm = published(name,'gm')
    expect(scene.excavations.find(c => c.id === id)?.entranceFrame).toBe('none')
    expect(portals).toHaveLength(count)
    expect(new Set(portals.map(p => p.spaceId))).toEqual(new Set(scene.excavations.map(c => c.id)))
    expect(portals).toEqual(gm.portals)
    const portal = portals.find(p => p.spaceId === id)!
    expect(portal).toMatchObject({ sourceKind: 'excavation', shape: 'arch', sillElevationMm: sill, halfWidthMm: width / 2,
      halfHeightMm: (top-sill)/2, floorId: scene.excavations.find(c => c.id === id)!.floorId })
    expect(portal.centerMm.elevationMm).toBe((sill + top) / 2)
    expect(Math.abs(portal.centerMm.y - y)).toBeLessThan(300)
    expect(portal.archFraction).toBeCloseTo(rise / (top - sill))
    expect(portal.outward.y).toBeGreaterThan(.99)
    expect(Math.hypot(portal.outward.x, portal.outward.y)).toBeCloseTo(1, 8)
    if (name === 'cliff-fortress') {
      expect(gm.scene.excavations.some(c => c.visibility === 'gm' && c.id === 'cut-225')).toBe(true)
      expect(portals.some(p => p.spaceId === 'cut-219')).toBe(true)
      expect(JSON.stringify(gm.portals)).not.toContain('cut-225')
    }
  }, 25000)

  it('finds no excavations among the published island arches', () => {
    expect(published('sky-island','player').portals).toEqual([])
  })

  it('cancels adjacent floor and wall seams, preserving opposite mouths of a through cut', () => {
    const { v, cut } = gallery()
    v.excavations!.push({ ...cut, id: 'annex', polygonMm: rect(9500,2500,3000,9000) })
    const portals = extractExcavationApertures(v).sort((a,b) => a.centerMm.y - b.centerMm.y)
    expect(portals).toHaveLength(2)
    expect(portals[0].outward.y).toBeCloseTo(-1)
    expect(portals[1].outward.y).toBeCloseTo(1)
    expect(portals[0].id).not.toBe(portals[1].id)
    for (const aperture of portals) expect(aperture).toMatchObject({ shape: 'rect', archFraction: 0, halfWidthMm: 4500 })
  })

  it('recovers the same public rim beside a private cut without rebinding the GM shell', () => {
    const { v, cut } = gallery()
    const publicRim = extractExcavationApertures(v)
    const annex = { ...cut, id: 'annex', visibility: 'gm' as const, polygonMm: rect(9500,2500,3000,9000) }
    const privateView = { ...v, excavations: [cut, annex] }
    const gm = geologyForView(privateView)
    expect(extractExcavationApertures(privateView,gm)).toEqual(publicRim)
    expect(geologyForView(privateView)).toBe(gm)
    const nested = { ...v, excavations: [{ ...cut, spaceId: annex.id }, annex] }
    expect(extractExcavationApertures(nested)).toEqual([])
  })

  it.each(['gm','player'] as const)('rejects hidden layers, private cuts and even narrow masks for %s', audience => {
    const { v, cut, floorId } = gallery(audience)
    const geometry = geologyForView(v)
    const open = extractExcavationApertures(v,geometry)
    expect(open).toHaveLength(2)
    const layer = { id: 'hidden', visible: false, order: 1, locked: false, name: '' }
    expect(extractExcavationApertures({ ...v, layers: [layer], excavations: [{ ...cut, layerId: layer.id }] },geometry)).toEqual([])
    expect(extractExcavationApertures({ ...v, excavations: [{ ...cut, visibility: 'gm' }] },geometry)).toEqual([])
    const mask = { id: 'slit', floorId, outerMm: rect(4200,1000,80,11000), holesMm: [] }
    expect(extractExcavationApertures({ ...v, privacyMasks: [mask] },geometry)).toEqual([])
    const elevated = { ...mask, bottomElevationMm: 3000, topElevationMm: 8000 }
    expect(extractExcavationApertures({ ...v, privacyVolumes: [elevated] },geometry)).toEqual([])
    expect(extractExcavationApertures({ ...v, privacyVolumes: [{ ...elevated, bottomElevationMm: 5000 }] },geometry)).toEqual(open)
    const window = { ...mask, outerMm: rect(0,0,15000,14000), holesMm: [rect(3000,1000,8000,11000)] }
    expect(extractExcavationApertures({ ...v, privacyMasks: [window] },geometry)).toEqual(open)
  })

  it('cannot reuse a private geology on a different audience', () => {
    const { v } = gallery()
    expect(() => extractExcavationApertures({ ...v, audience: 'player' }, geologyForView(v))).toThrow()
  })
})
