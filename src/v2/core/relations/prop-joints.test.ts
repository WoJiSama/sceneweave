import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from '../audience.js'
import { WorldStore } from '../commands.js'
import { createBlankWorld } from '../starter-scenes.js'
import type { PointMm, PropV2, WorldViewV2 } from '../world.js'
import { joinedPropIds, resolvePropRelations } from './prop-joints.js'
import { resolveRelationsConfig } from './types.js'

const cfg = resolveRelationsConfig({ enabled: true })
const base = createBlankWorld({ theme: 'outdoor', widthMm: 22_000, heightMm: 20_000 })
const floorId = base.floors[0].id
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const prop = (id: string, x: number, y: number, rotationDeg = 0, rest: Partial<PropV2> = {}): PropV2 => ({
  id, floorId, name: id, positionMm: { x, y }, rotationDeg, elevationMm: 0, category: 'generic', moduleKind: 'counter',
  layer: 'object', visibility: 'public', sizeMm: { width: 1600, depth: 550, height: 1030 }, ...rest,
})

function effective(props: PropV2[], patch: Partial<WorldViewV2> = {}) {
  const view = { ...filterWorldForAudience(base, 'gm'), ...patch, props }
  const solved = resolvePropRelations(view, cfg)
  return { ...solved, view: { ...view, props: solved.props } }
}

function rotatePosition({ x, y }: PointMm, angle: number) {
  const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180)
  return { x: Math.round(x * c - y * s + 6000), y: Math.round(x * s + y * c + 5500) }
}

describe('module endpoints', () => {
  it('derives deterministic symmetric neighbors and a single owner for every straight splice', () => {
    const pieces = [prop('b', 3700, 2100, 180, { mirrored: true }), prop('a', 2020, 2100), prop('c', 5300, 2100)]
    const first = effective(pieces), reordered = effective(pieces.toReversed())
    expect(first.records).toEqual(reordered.records)
    expect(first.records).toHaveLength(2)
    expect(joinedPropIds(first.view, 'b')).toEqual(['a', 'b', 'c'])
    const a = first.props.find(p => p.id === 'a')!, b = first.props.find(p => p.id === 'b')!
    expect(a.joint?.ends.end).toMatchObject({ peerId: 'b', peerEnd: 'end', gapMm: 80, owner: true, turn: 'straight' })
    expect(a.joint?.ends.end?.polygonMm).toHaveLength(4)
    expect(b.joint?.ends.end).toMatchObject({ peerId: 'a', peerEnd: 'end', owner: false })
    expect(b.joint?.ends.end?.polygonMm).toBeUndefined()
    expect(pieces.every(piece => !('joint' in piece))).toBe(true)
    expect(effective(pieces.filter(piece => piece.id !== 'b')).records).toEqual([])
  })

  it('connects a rotated closed ring with four corners, integer geometry and unique endpoint ownership', () => {
    const ring = [prop('a', 0, 0), prop('b', 800, 800, 90), prop('c', 0, 1600, 180), prop('d', -800, 800, 270)]
      .map(piece => ({ ...piece, positionMm: rotatePosition(piece.positionMm, 31), rotationDeg: piece.rotationDeg + 31 }))
    const result = effective(ring)
    expect(result.records).toHaveLength(4)
    expect(joinedPropIds(result.view, 'a')).toEqual(['a', 'b', 'c', 'd'])
    expect(result.props.every(piece => piece.joint?.ends.start && piece.joint.ends.end)).toBe(true)
    const corners = result.props.flatMap(piece => Object.values(piece.joint?.ends ?? {})).filter(edge => edge.owner)
    expect(corners.every(corner => corner.turn === 'corner' && (corner.polygonMm?.length ?? 0) >= 4
      && corner.polygonMm!.every(point => Number.isInteger(point.x) && Number.isInteger(point.y)))).toBe(true)
    expect(effective(ring.slice(0, 3)).records).toHaveLength(2)
  })

  it('matches only one peer per endpoint and rejects mixed levels, disabled pieces and user GLBs', () => {
    const canvas = [prop('a', 2000, 1000), prop('b', 3600, 1000), prop('c', 3600, 1000), prop('d', 600, 1000, 0, { autoJoin: false }),
      prop('e', 5200, 1000, 0, { floorId: 'upper' }), prop('f', 5200, 1000, 0, { modelAssetId: 'user-model' })]
    const result = effective(canvas)
    expect(result.records.map(record => record.sourceIds)).toEqual([['a', 'b']])
    expect(joinedPropIds(result.view, 'c')).toEqual(['c'])
    expect(resolvePropRelations({ ...result.view, props: canvas }, { ...cfg, autoPropJoin: false }).props).toEqual(canvas)
  })

  it('rejects seams that pass through walls or opaque player masks', () => {
    const store = new WorldStore(base)
    const wall = store.addWall({ floorId, startMm: { x: 2830, y: 1000 }, endMm: { x: 2830, y: 3200 } })!
    const pieces = [prop('left', 1960, 2000), prop('right', 3700, 2000)]
    expect(effective(pieces).records).toHaveLength(1)
    expect(effective(pieces, { walls: store.getSnapshot().walls.filter(candidate => candidate.id === wall) }).records).toEqual([])
    const masked = filterWorldForAudience({ ...base, privacyMasks: [{ id: 'cover', floorId,
      polygonMm: box(2810, 2050, 40, 190), preservePublicRooms: false }] }, 'player')
    expect(effective(pieces, masked).records).toEqual([])
  })

  it('publishes the same endpoints with a secret middle piece as with no middle piece', () => {
    const source = { ...base, relations: { enabled: true }, props: [prop('l', 2600, 5000), prop('r', 5800, 5000)] }
    const hidden = prop('secret-middle', 4200, 5000, 0, { visibility: 'gm' })
    const withSecret = { ...source, props: [...source.props, hidden] }
    expect(filterWorldForAudience(withSecret, 'gm').derivedRelations?.records.filter(r => r.kind === 'prop-joint')).toHaveLength(2)
    expect(filterWorldForAudience(withSecret, 'player')).toEqual(filterWorldForAudience(source, 'player'))
  })

  it('drops hidden-layer join candidates and keeps the original hidden entities available to the GM', () => {
    const layer = { id: 'off', name: 'Hidden furniture', order: 0, visible: false, locked: false }
    const pieces = [prop('left', 2600, 5000), prop('middle', 4200, 5000, 0, { layerId: layer.id }), prop('right', 5800, 5000)]
    const hidden = effective(pieces, { layers: [layer] })
    expect(hidden.props).toEqual(pieces)
    expect(hidden.records).toEqual([])
    expect(effective(pieces, { layers: [{ ...layer, visible: true }] }).records).toHaveLength(2)
  })
})

describe('wall and bridge mounts', () => {
  it('moves the effective lamp to a door post once and restores it when mounting is disabled', () => {
    const store = new WorldStore(base)
    const wallId = store.addWall({ floorId, startMm: { x: 2500, y: 4900 }, endMm: { x: 8000, y: 4900 }, heightMm: 2750 })!
    const doorId = store.addOpening(wallId, { kind: 'door', centerOffsetMm: 2200, widthMm: 900 })!
    const lamp = prop('lamp', 5365, 5370, 15, { moduleKind: 'lamp', sizeMm: { width: 560, depth: 460, height: 2350 },
      glow: { color: '#e8cc81', intensity: 2, radiusMm: 5500, flicker: .13 } })
    const { walls } = store.getSnapshot()
    const { props, records } = effective([lamp], { walls })
    expect(records).toHaveLength(1)
    expect(props[0].mount).toMatchObject({ kind: 'door-post', hostId: wallId, openingId: doorId })
    expect(props[0].mount!.lightPositionMm!.y).toBeGreaterThan(props[0].positionMm.y)
    expect(props[0].glow).toEqual(lamp.glow)
    const disabled = { ...lamp, autoMount: false }
    expect(effective([disabled], { walls }).props).toEqual([disabled])
    expect(effective([lamp]).props).toEqual([lamp])
    expect(effective([lamp], { walls: walls.map(wall => ({ ...wall,
      openings: wall.openings.map(opening => ({ ...opening, secret: true, revealed: false })) })), audience: 'player' }).props[0].mount?.openingId).toBeUndefined()
  })

  it('uses a filtered bridge head, keeps split-layer lamps independent and refuses a masked fixture', () => {
    const bridge: WorldViewV2['paths'][number] = { id: 'bridge', floorId, kind: 'bridge', railing: true,
      centerlineMm: [{ x: 5000, y: 9000 }, { x: 10000, y: 9000 }], widthMm: 1350, elevationMm: 0,
      material: 'path-gravel', visibility: 'public' }
    const lamp = prop('lamp', 5090, 9840, 0, { moduleKind: 'lamp' })
    const upper = { ...lamp, id: 'up', floorId: 'upper' }
    const mounted = effective([lamp, upper], { paths: [bridge] })
    expect(mounted.props[0].mount?.kind).toBe('bridge-post')
    expect(mounted.props[1].mount).toBeUndefined()
    const mask = filterWorldForAudience({ ...base, privacyMasks: [{ id: 'cover', floorId,
      polygonMm: box(4600, 9210, 500, 1050), preservePublicRooms: false }] }, 'player').privacyMasks
    expect(effective([lamp], { paths: [bridge], privacyMasks: mask, audience: 'player' }).props[0].mount).toBeUndefined()
  })

  it('ignores hidden host walls, bridge heads and lamp occupancy on the same floor', () => {
    const layer = { id: 'off', name: 'Hidden hosts', order: 0, visible: false, locked: false }
    const store = new WorldStore(base)
    const wallId = store.addWall({ floorId, startMm: { x: 5000, y: 5200 }, endMm: { x: 8000, y: 5200 }, heightMm: 2750 })!
    const wall = store.getSnapshot().walls.find(item => item.id === wallId)!
    const lamp = prop('visible', 6600, 5520, 0, { moduleKind: 'lamp' })
    const hiddenLamp = { ...lamp, id: 'a-hidden-lamp', layerId: layer.id }
    const bridge = { ...store.getSnapshot().paths[0], id: 'hidden-bridge', floorId, layerId: layer.id, kind: 'bridge' as const,
      centerlineMm: [{ x: 6580, y: 4920 }, { x: 6580, y: 8150 }], widthMm: 1300, elevationMm: 0,
      material: 'bridge-timber' as const, railing: true, visibility: 'public' as const }
    const hidden = effective([hiddenLamp, lamp], { layers: [layer], walls: [wall], paths: [bridge] })
    expect(hidden.records.map(record => record.entityId)).toEqual([lamp.id])
    expect(hidden.props[1].mount?.kind).toBe('wall')
    expect(effective([lamp], { layers: [layer], walls: [{ ...wall, layerId: layer.id }], paths: [bridge] }).records).toEqual([])
  })

  it('restores the authored dimensions and pose in one operation after fixing a fitted mount', () => {
    const store = new WorldStore(base)
    const wallId = store.addWall({ floorId, startMm: { x: 2500, y: 4900 }, endMm: { x: 8000, y: 4900 }, heightMm: 2750 })!
    store.setWorldRelations({ enabled: true, autoMount: true })
    const lamp = prop('restore', 5365, 5370, 15, { moduleKind: 'lamp', scale: 1.25, mirrored: true,
      sizeMm: { width: 560, depth: 460, height: 2350 } })
    expect(store.addProp(lamp)).toBe(lamp.id)
    const read = () => store.getSnapshot().props.find(prop => prop.id === lamp.id)!
    const mounted = () => filterWorldForAudience(store.getSnapshot(), 'gm').props.find(prop => prop.id === lamp.id)!
    const before = read(), fitted = mounted()
    expect(fitted.mount?.hostId).toBe(wallId)
    expect(store.pinPropMount(lamp.id, fitted.mount?.relationKey)).toBe(true)
    expect(read()).toMatchObject({ pinnedMount: 'wall', autoMount: false, mountSource: { sizeMm: lamp.sizeMm, scale: lamp.scale, mirrored: true } })
    expect(filterWorldForAudience(store.getSnapshot(), 'player').props.find(prop => prop.id === lamp.id)?.mountSource).toBeUndefined()
    expect(store.updateProp(lamp.id, { autoMount: true })).toBe(true)
    expect(read()).toEqual({ ...before, autoMount: true })
    expect(mounted()).toEqual({ ...fitted, autoMount: true })
    expect(store.undo()).toBe(true)
    expect(read().pinnedMount).toBe('wall')
    expect(store.redo()).toBe(true)
    expect(read().mountSource).toBeUndefined()
  })
})
