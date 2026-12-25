import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, distancePointToSegmentMm, extractPublicBoundaryPorts, filterWorldForAudience, measurePathDeckMm, parseWorldBlueprint, planElasticInsert,
  type ElasticInsertRequest, type PathV2, type PointMm, type PropV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { fillElasticCavity } from './elastic-cavity-fill.js'
import { roadHalfWidthMm } from './prop-fill-clearance.js'

const floorId = 'ground'
const p = (x: number, y: number): PointMm => ({ x, y })
const rect = (x: number, y: number, width: number, height: number) =>
  [p(x, y), p(x + width, y), p(x + width, y + height), p(x, y + height)]
const scope = rect(0, 0, 28000, 24000)
const request: ElasticInsertRequest = {
  floorId, axis: 'y', scopePolygonMm: scope, cutCurveMm: [p(0, 12000), p(28000, 12000)], insertGapMm: 14000,
}
const reserved = new Set<string>()

function terrain(): WorldDocumentV2 {
  const doc = createBlankWorld({ widthMm: 28000, heightMm: 24000 })
  doc.terrainAreas = [{ ...doc.terrainAreas[0], polygonMm: scope, material: 'ground-moss' }]
  return doc
}

function road(id: string, centerlineMm: PointMm[]): PathV2 {
  return { id, floorId, kind: 'road', visibility: 'public', widthMm: 1600, material: 'path-cobble',
    elevationMm: 0, centerlineMm }
}

function tree(id: string, positionMm: PointMm, visibility: PropV2['visibility'] = 'public'): PropV2 {
  return { id, floorId, visibility, category: 'pine-tree', layer: 'canopy', positionMm, elevationMm: 0,
    sizeMm: { width: 1000, depth: 1000, height: 2000 }, rotationDeg: 0, name: '松树' }
}

function plan(doc = terrain(), options: Partial<ElasticInsertRequest> = {}) {
  const result = planElasticInsert(doc, { ...request, ...options })
  if (!result.ok) throw new Error(result.reason)
  return result
}

describe('弹性插块空腔填充', () => {
  it('自动沿用公共接触材质和植被，忽略私密植被', () => {
    const doc = terrain()
    const clean = plan(doc)
    const privateTree = tree('private-tree', p(12000, 10500), 'gm')
    doc.props.push(privateTree)
    const withSecret = fillElasticCavity(plan(doc), { seed: 24, density: 80 }, reserved)
    const meadow = fillElasticCavity(clean, { seed: 24, density: 80 }, reserved)
    expect(meadow.districts?.at(-1)?.kind).toBe('meadow')
    expect(filterWorldForAudience(withSecret, 'player', floorId).props)
      .toEqual(filterWorldForAudience(meadow, 'player', floorId).props)

    doc.props.push(tree('public-tree', p(17000, 10500)))
    const forest = fillElasticCavity(plan(doc), { seed: 24, density: 80 }, reserved)
    expect(forest.terrainAreas.at(-1)?.material).toBe('ground-moss')
    expect(forest.districts?.at(-1)?.kind).toBe('forest')
    expect(forest.props.filter(prop => prop.publicBackdrop && prop.layer === 'canopy').length)
      .toBeGreaterThan(meadow.props.filter(prop => prop.layer === 'canopy').length)
  })

  it('支持显式草地、背景森林、密度与确定性种子，计划保持 immutable', () => {
    const base = plan()
    const before = structuredClone(base.doc)
    const options = { kind: 'forest', seed: 71, density: 100 } as const
    const forest = fillElasticCavity(base, options, reserved)
    const bareMeadow = fillElasticCavity(base, { ...options, kind: 'meadow', density: 0 }, reserved)
    expect(forest).toEqual(fillElasticCavity(base, options, reserved))
    expect(forest.props).not.toEqual(fillElasticCavity(base, { ...options, seed: 15 }, reserved).props)
    expect(forest.props.filter(prop => prop.layer === 'canopy').every(prop => prop.publicBackdrop && prop.isDecoration)).toBe(true)
    expect(bareMeadow).toMatchObject({ props: [], districts: [{ kind: 'meadow', density: 0 }] })
    expect(base.doc).toEqual(before)
    expect(() => parseWorldBlueprint(forest)).not.toThrow()
  })

  it('住宅沿空腔道路布局，留白交还原计划', () => {
    const base = plan(terrain(), { insertGapMm: 24000 })
    const village = fillElasticCavity(base, { kind: 'village', density: 0 }, reserved)
    expect(village.paths).toHaveLength(1)
    expect(village.districts?.at(-1)).toMatchObject({ kind: 'village', roadId: village.paths[0].id })
    expect(village.rooms.length).toBeGreaterThan(0)
    expect(() => parseWorldBlueprint(village)).not.toThrow()
    const blank = plan(terrain(), { fillCompatibleGround: false })
    expect(fillElasticCavity(blank, { kind: 'blank' }, reserved)).toBe(blank.doc)
  })

  it('配对延接两个公开端点，并保留原路和材质', () => {
    const doc = terrain()
    doc.paths.push(road('south', [p(12000, 500), p(12000, 12000)]), road('north', [p(12000, 12000), p(12000, 23500)]))
    const base = plan(doc)
    const fill = fillElasticCavity(base, { kind: 'meadow', density: 0 }, new Set(['elastic-road-1']))
    expect(fill.paths.slice(0, 2)).toEqual(base.doc.paths)
    expect(fill.paths.slice(2)).toEqual([expect.objectContaining({
      centerlineMm: [p(12000, 19000), p(12000, 5000)], material: 'path-cobble', widthMm: 1600,
    })])
    expect(fill.paths.at(-1)?.id).not.toBe('elastic-road-1')
  })

  it('单端道路延长到对边，既有跨缝直路没有重复接段', () => {
    const doc = terrain()
    doc.paths.push(road('end', [p(6000, 500), p(6000, 12000)]), road('main', [p(22000, 500), p(22000, 23500)]))
    const base = plan(doc)
    expect(fillElasticCavity(base, { density: 0 }, reserved).paths).toEqual([
      ...base.doc.paths,
      expect.objectContaining({ centerlineMm: [p(6000, 5000), p(6000, 19000)] }),
    ])
  })

  it('斜曲线的单端道路在整数舍入跨边时落向空腔内侧', () => {
    const base = plan(terrain(), { cutCurveMm: [p(0, 10000), p(12000, 12200), p(19000, 12900), p(28000, 13300)] })
    base.doc.paths.push(road('curved-end', [p(14050, -5200), p(13000, 5300)]))
    base.ports = extractPublicBoundaryPorts(base.doc, floorId, base.cavityPolygonMm)
    const filled = fillElasticCavity(base, { density: 0 }, reserved)
    expect(filled.paths).toHaveLength(2)
    const [start, end] = filled.paths[1].centerlineMm
    expect(start).toEqual(p(13000, 5300))
    expect(end.x).toBeLessThan(11800)
    expect(end.y).toBeGreaterThan(18800)
    expect(end.y).toBeLessThan(19200)
    const cap = measurePathDeckMm(filled.paths[1])!.corners.at(-1)!
    for (const point of [cap.left, cap.right]) expect(point.y).toBeLessThanOrEqual(Math.min(17000 + 11 / 60 * point.x, 18000 + .1 * point.x))
    expect(base.doc.paths).toEqual(filled.paths.slice(0, 1))
  })

  it('过窄的转角拒绝超出空腔的路面，并返回原道路 ID', () => {
    const base = plan()
    base.doc.paths.push(road('near-side', [p(400, -5000), p(400, 5000)]))
    base.ports = extractPublicBoundaryPorts(base.doc, floorId, base.cavityPolygonMm)
    expect(() => fillElasticCavity(base, { density: 0 }, reserved)).toThrow(expect.objectContaining({
      message: expect.stringContaining('道路超出空腔'),
      conflictIds: ['near-side'],
    }))
  })

  it('源道路衔接只允许复用已铺区域，拒绝附近新铺出的三角区域', () => {
    const base = plan(terrain(), { cutCurveMm: [p(0, 11000), p(12000, 12200), p(19000, 12900), p(28000, 13300)] })
    base.doc.paths.push(road('angled-end', [p(13950, -5000), p(15000, 5500)]))
    base.ports = extractPublicBoundaryPorts(base.doc, floorId, base.cavityPolygonMm)
    expect(() => fillElasticCavity(base, { density: 0 }, reserved)).toThrow(expect.objectContaining({
      message: expect.stringContaining('道路超出空腔'), conflictIds: ['angled-end'],
    }))
  })

  it('转角实际铺面碰到私密物件时拒绝，即使物件在中线半宽之外', () => {
    const base = plan(terrain(), { cutCurveMm: [p(0, 12000), p(14000, 16500), p(28000, 12000)] })
    const options = { kind: 'village', density: 0 } as const
    const current = fillElasticCavity(base, options, reserved).paths[0]
    const half = roadHalfWidthMm(current)
    const corner = measurePathDeckMm({ ...current, widthMm: half * 2 })!.corners[1]
    const outer = corner.left.y > corner.right.y ? corner.left : corner.right
    const position = p(corner.center.x, Math.round(outer.y - 18))
    expect(current.centerlineMm.slice(1).every((end, i) =>
      distancePointToSegmentMm(position, current.centerlineMm[i], end).distMm > half + 10)).toBe(true)
    const obstacle = { ...tree('miter-obstacle', position, 'gm'), sizeMm: { width: 16, depth: 16, height: 250 } }
    const blocked = { ...base, doc: { ...base.doc, props: [obstacle] } }
    expect(() => fillElasticCavity(blocked, options, reserved)).toThrow(expect.objectContaining({
      message: expect.stringContaining('道路与现有结构'), conflictIds: ['miter-obstacle'],
    }))
  })

  it('新增住宅与私密房间冲突时保留具体房间 ID', () => {
    const base = plan(terrain(), { insertGapMm: 24000 })
    const options = { kind: 'village', density: 0 } as const
    const occupied = fillElasticCavity(base, options, reserved).rooms[0]
    expect(occupied).toBeDefined()
    const secret = { ...occupied, id: 'private-room', buildingId: undefined, visibility: 'gm' as const }
    const blocked = { ...base, doc: { ...base.doc, rooms: [secret] } }
    expect(() => fillElasticCavity(blocked, options, reserved)).toThrow(expect.objectContaining({
      message: expect.stringContaining('公开住宅与私密房间冲突'),
      conflictIds: ['private-room'],
    }))
    expect(blocked.doc.rooms).toEqual([secret])
  })

  it('结构冲突拒绝整次填充，背景草木仍只依赖公开输入', () => {
    const doc = terrain()
    doc.paths.push(road('end', [p(6000, 500), p(6000, 12000)]))
    const base = plan(doc)
    const conflict = tree('private', p(6000, 12000), 'gm')
    const distant = tree('private-elsewhere', p(26000, 12000), 'gm')
    const blocked = { ...base, doc: { ...base.doc, props: [...base.doc.props, conflict, distant] } }
    expect(() => fillElasticCavity(blocked, { density: 0 }, reserved)).toThrow(expect.objectContaining({
      message: expect.stringContaining('冲突'), conflictIds: ['private'],
    }))
    expect(blocked.doc.paths).toEqual(base.doc.paths)
    expect(blocked.doc.props).toEqual([conflict, distant])
  })
})
