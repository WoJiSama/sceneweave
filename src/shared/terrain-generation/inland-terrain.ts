import type { ExecutionBudget } from '../budget/task-budget.js'
import { distanceToSegment, pathPolygon, polygonDistance, polygonInside, polygonValid, polygonsOverlap, terrainPoints } from '../geometry/geometry.js'
import { createSupportQuery } from '../geometry/support-sample.js'
import { reliefBounds, reliefGridPoint, sampleTerrainRelief } from '../geometry/terrain-relief.js'
import { checkRouteOnValidScene } from '../geometry/terrain-travel.js'
import { applyPathAssembly } from '../path-assembly/commands.js'
import { approachEndpoint, facesRoad, hasContinuousBridgeApproach, withBridgeApproach } from '../path-assembly/bridge-link-geometry.js'
import type { Path, PointMm, SceneDocument } from '../model/scene.js'
import { WATER_PRESETS } from '../ocean/contracts.js'
import { naturalEdgeStyle } from '../visual/natural-edge-finish.js'
import { NATURAL_STONE_SHAPES } from '../visual/natural-stone-shapes.js'
import { CANYON_MATERIAL_IDS } from '../visual/canyon-detail-art.js'
import type { TerrainGenerationInputV14 } from './generate.js'
import { canyonPlateWidth, inlandLandform, smoothRange, type CanyonPlate, type InlandLandform, type ValleySide } from './inland-landform.js'
import { simplifyTerrainContour } from './field.js'
import { canyonCrowns, canyonSlopeHeight, canyonUpland } from './canyon-formation.js'
import { bankStyle, DETAILS, finishContact, FLOOR, inlandArea, inlandCurve, inlandPaint, inlandRelief, installInlandCurve, terrainEntity } from './inland-surfaces.js'
export { dressInlandTerrain } from './inland-ecology.js'

const SIDES = [-1, 1] as const
const uplandStone = { west: '#D2C9C1', east: '#EFE2CF' } as const
const sideName = (side: ValleySide) => side === -1 ? 'west' : 'east'
const sample = <T>(count: number, value: (fraction: number) => T) => Array.from({ length: count + 1 }, (_, i) => value(i / count))
const mix = (a: PointMm, b: PointMm, amount: number) => ({ x: a.x + (b.x - a.x) * amount, y: a.y + (b.y - a.y) * amount })
const tau = Math.PI * 2

/** Validate the complete playable crossing from the saved polygons and linked roads. */
export function checkInlandCrossing(scene: SceneDocument) {
  const bridge = scene.paths['terrain-bridge'], assembly = bridge?.assembly?.bridge
  const west = scene.paths['terrain-west-trail'], east = scene.paths['terrain-east-trail']
  if (!assembly || !west || !east || assembly.roadLinks?.start?.pathId !== west.id || assembly.roadLinks?.end?.pathId !== east.id
    || !hasContinuousBridgeApproach(scene, bridge, 'start', west, 'end') || !hasContinuousBridgeApproach(scene, bridge, 'end', east, 'start')) {
    throw new Error('过河木桥需以同高完整净宽连接两岸实际小路。')
  }
  const pointsMm = [...west.centerlineMm, ...bridge.centerlineMm, ...east.centerlineMm]
  const widthMm = Math.min(west.widthMm, bridge.widthMm, east.widthMm)
  const route = checkRouteOnValidScene(scene, { floorId: FLOOR, pointsMm, widthMm })
  if (!route.ok || !route.supportRefs.some(ref => ref.kind === 'terrainArea' && ref.id === assembly.deckId)) {
    throw new Error('河谷小路包含无法以完整净宽通过的转角、桥面或实际障碍。')
  }
  return { pointsMm, widthMm, deckId: assembly.deckId }
}

function summitCrag(scene: SceneDocument, form: InlandLandform, meter: ExecutionBudget, rubble: number) {
  const owner = scene.terrainAreas['terrain-high'], outline = terrainPoints(owner), { scale, verticalScale, center } = form
  const activity = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: center.x + x * 1220 * scale, y: center.y + y * 1020 * scale }))
  const ground = createSupportQuery(scene, FLOOR)
  for (const [v, fraction] of [[.83, .115], [.87, .48], [.715, .11], [.74, .63]]) {
    const p = form.bankPoint(1, v, form.rims(1, v).upper * fraction), heading = .62 + form.unit('summit joint') * .57
    const silhouette = form.detailedCanyon ? NATURAL_STONE_SHAPES.weathered.outline.map(([x,y]) => [(x-47)/44, (y-50)/42])
      : [[-.62,-.99],[.42,-.84],[.89,-.19],[.70,.79],[-.31,1.03],[-.93,.47],[-.85,-.31]]
    const rock = silhouette.map(([x, y]) => ({
      x: Math.round(p.x + scale * (560 * x * Math.cos(heading) - 850 * y * Math.sin(heading))),
      y: Math.round(p.y + scale * (560 * x * Math.sin(heading) + 850 * y * Math.cos(heading))),
    }))
    if (!polygonInside(rock, outline) || polygonDistance(rock, activity) < 130 * scale) continue
    const toe = Math.round(Math.min(...rock.map(q => ground.sample(q)!.zMm)))
    const area = inlandArea(scene, 'terrain-summit-crag', rock, toe + Math.round((form.detailedCanyon ? 72 : 1060) * verticalScale), 7,
      inlandPaint(scene, 'sandDry', '#D9C5A6', form.detailedCanyon ? { id: CANYON_MATERIAL_IDS.stone, tint: uplandStone.east } : undefined))
    area.edgeFinish = { base: { ...naturalEdgeStyle('bare-stone'), color: '#615345', accentColor: '#CCBAA4',
      widthMm: Math.round((form.detailedCanyon ? 180 : 385) * verticalScale), grainMm: Math.round(590 * verticalScale),
      ...(form.detailedCanyon ? { weathering: .91 } : {}), rubble }, local: {} }
    area.blocksMovement = true
    inlandRelief(area, Math.max(150, 220 * scale), q => {
      const x = (q.x - p.x) / (700 * scale), y = (q.y - p.y) / (850 * scale)
      if (form.detailedCanyon) {
        const u = (x * Math.cos(heading) + y * Math.sin(heading)) / .79, v = (-x * Math.sin(heading) + y * Math.cos(heading)) / .98
        const rise = Math.max(0, 1 - Math.hypot(u + .12, (v - .19 * u) * 1.14) ** 1.38)
        const supported = owner.groundElevationMm + sampleTerrainRelief(owner.relief!, reliefBounds(outline), q).offsetMm
        return supported - toe + verticalScale * rise * (950 - 280 * v + 110 * u)
      }
      return verticalScale * (200 + 345 * Math.max(0, 1 - Math.abs(x + y * .42)) - 235 * y)
    }, meter)
    return
  }
}

function roundCanyonWalk(points: PointMm[], radius: number) {
  return points.flatMap((p, i) => {
    if (i < 1 || i >= points.length - 1) return [p]
    const before = points[i - 1], after = points[i + 1]
    const a = Math.hypot(before.x - p.x, before.y - p.y), b = Math.hypot(after.x - p.x, after.y - p.y)
    const cosine = ((p.x - before.x) * (after.x - p.x) + (p.y - before.y) * (after.y - p.y)) / (a * b)
    if (cosine > .985) return [p]
    const reach = Math.min(radius, a * .46, b * .46)
    const from = mix(p, before, reach / a), to = mix(p, after, reach / b)
    return sample(Math.min(5, Math.max(2, Math.ceil(reach / (radius / 4.5)))), t => {
      const q = mix(mix(from, p, t), mix(p, to, t), t)
      return { x: Math.round(q.x), y: Math.round(q.y) }
    })
  })
}

type BankStation = { t: number; point: PointMm }

/** Round the fractured corners of the wet silhouette before the river, bank
 * and rock plates take their shared segments. Keep every junction fixed. */
function roundCanyonShore(rows: BankStation[], anchors: Set<number>, start: number, end: number, radius: number, compact: boolean) {
  return rows.flatMap((row, i) => {
    if (row.t <= start || row.t >= end || anchors.has(row.t) || i === 0 || i === rows.length - 1) return [row]
    const { point: p } = row, before = rows[i - 1], after = rows[i + 1]
    const ax = p.x - before.point.x, ay = p.y - before.point.y
    const bx = after.point.x - p.x, by = after.point.y - p.y
    const a = Math.hypot(ax, ay), b = Math.hypot(bx, by)
    if (a < 20 || b < 20 || (ax * bx + ay * by) / (a * b) > .70) return [row]
    const reach = Math.min(radius, Math.min(a, b) * (compact ? .24 : .44))
    const from = mix(p, before.point, reach / a), to = mix(p, after.point, reach / b)
    const t0 = row.t + (before.t - row.t) * reach / a, t1 = row.t + (after.t - row.t) * reach / b
    const knot = (u: number): BankStation => {
      const t = (1 - u) ** 2 * t0 + 2 * u * (1 - u) * row.t + u ** 2 * t1
      const point = mix(mix(from, p, u), mix(p, to, u), u)
      return { t, point: { x: Math.round(point.x), y: Math.round(point.y) } }
    }
    // Compact recipes spend their existing vertex at the rounded mid-point.
    return compact ? [knot(.5)] : [knot(0), knot(.5), knot(1)]
  })
}

function canyonTrails(scene: SceneDocument, form: InlandLandform) {
  const { across, along, bridgeT, benchLevel, scale } = form
  const width = Math.round(Math.min(1760, 1010 * Math.sqrt(scale))), bridgeWidth = width + 90
  const channel = terrainPoints(scene.terrainAreas['terrain-river-upper']).map(form.local)
  const halfStation = (bridgeWidth / 2 + 160) / along
  const extent = channel.flatMap((p, i) => {
    const q = channel[(i + 1) % channel.length]
    const cuts = [bridgeT - halfStation, bridgeT + halfStation].filter(t => t > Math.min(p.t, q.t) && t < Math.max(p.t, q.t))
    return [...(Math.abs(p.t - bridgeT) <= halfStation ? [p.u] : []), ...cuts.map(t => p.u + (q.u - p.u) * (t - p.t) / (q.t - p.t))]
  })
  const bridgeEnds = SIDES.map(side => {
    const abutment = (side === -1 ? Math.min(...extent) : Math.max(...extent)) + side * (135 + 75 * scale) / across
    return form.world(abutment, bridgeT)
  })
  let serial = 0
  applyPathAssembly(scene, { type: 'setPathAssembly', id: 'terrain-bridge', floorId: FLOOR, layerId: DETAILS, centerlineMm: bridgeEnds, widthMm: bridgeWidth,
    recipe: { section: { kind: 'none' }, sides: 'both', shoulderMm: 120, endClearanceMm: 150 },
    bridge: { elevationMm: benchLevel, finish: 'timber', visibility: 'public', deckAppearance: form.detailedCanyon ? 'rough-boards-v2' : 'rough-boards-v1' },
  }, { clock: { now: () => scene.updatedAt }, ids: { nextId: () => 'terrain-bridge-part-' + ++serial } })
  const bridge = scene.paths['terrain-bridge'], assembly = bridge.assembly!.bridge!
  for (const side of SIDES) {
    const end = side === -1 ? 'start' : 'end', prefix = 'terrain-' + sideName(side)
    const road: Path = { ...terrainEntity(prefix + '-trail'), widthMm: width, centerlineMm: [],
      supportRefs: [{ kind: 'terrainArea', id: prefix + '-trail-bench' }], movementCostMultiplier: 1, renderOrder: 1,
      surfaceStyle: inlandPaint(scene, 'sandDry', '#E1CBAE', form.detailedCanyon ? { id: CANYON_MATERIAL_IDS.trail, tint: '#F2DEB9' } : undefined),
      boundaryBlendMm: Math.round(width * (form.detailedCanyon ? .46 : .29)) }
    const approach = approachEndpoint(bridge, end, road)
    const v0 = form.bankCoordinates(approach).v
    // The first bend starts beyond the alignment lead. In a very narrow west bank the route stays straight until it has room to turn.
    const halfAtEntry = Math.abs((side === -1 ? 0 : 1) - form.edge(side, bridgeT)) * across
    const v1 = v0 + (width + 70 * scale) / halfAtEntry
    const outletT = form.trailT(side, 1), outletSpan = Math.abs((side < 0 ? 0 : 1) - form.edge(side, outletT)) * across
    let lastV = 1 - (width / Math.SQRT2 + 4) / outletSpan
    const tread = (v: number) => form.bankPoint(side, v, form.trailT(side, v))
    if (form.detailedCanyon) {
      // A square end on a diagonal needs room on the actual bent bank at its exit station.
      let inside = v1, outside = 1
      for (let i = 0; i < 14; i++) {
        const v = (inside + outside) / 2, p = tread(v)
        if (Math.min(p.x, form.width - p.x, p.y, form.height - p.y) >= width / Math.SQRT2 + 16) inside = v
        else outside = v
      }
      lastV = inside
    }
    if (v1 + .05 >= lastV) throw new Error('所画河道靠近画布边缘，桥头缺少连接崖路的净宽。请缩窄河框，或把河道移向中央，让两岸分别留出至少3米。')
    const points = sample(28, n => tread(v1 + (lastV - v1) * n))
    // An abrupt bend in a sketched river can compress the inside of a road turn. Keep the first fit
    // whose full-width walking band is simple and still inside the physical bench.
    const bench = terrainPoints(scene.terrainAreas[prefix + '-trail-bench'])
    const fit = (course: PointMm[]) => {
      for (const tolerance of [.084, .18, .30, .52, .75, 1.15]) {
        const route = simplifyTerrainContour({ closed: false, points: course }, width * tolerance)
        road.centerlineMm = [approach, ...(form.detailedCanyon ? roundCanyonWalk(route, 1800 * Math.sqrt(scale)) : route)]
        const candidate = withBridgeApproach(bridge, end, road, 'start', false), band = pathPolygon(candidate)
        if (polygonValid(band, true) && polygonInside(band, bench) && facesRoad(bridge, end, candidate, 'start', approach, true)) return candidate
      }
    }
    let aligned = fit(points)
    // Where a rock nose reaches into a bend, use the other part of the actual
    // shelf. The bridge lead and the square map exit keep their original positions.
    if (!aligned && form.detailedCanyon) for (const offset of [.19, -.19, .40, -.40]) {
      const course = points.map((p, i) => {
        const { u, t } = form.local(p), interior = Math.sin(Math.PI * i / (points.length - 1))
        return form.world(u, t + offset * width * interior / along)
      })
      aligned = fit(course)
      if (aligned) break
    }
    if (!aligned) throw new Error('河道在桥头处转折过紧，整条崖路无法容纳当前净宽。请把折点拉开，或把河道移向中央。')
    // Keep the west path in walking order, from the west edge into the bridge.
    if (side === -1) aligned.centerlineMm.reverse()
    scene.paths[aligned.id] = aligned
    scene.entityLayers[aligned.id] = DETAILS
    assembly.roadLinks ??= {}
    assembly.roadLinks[end] = { pathId: aligned.id, end: side === -1 ? 'end' : 'start', restMm: approach }
  }
}

type BankLine = (side: ValleySide, start: number, stop: number) => PointMm[]

function canyonBankAreas(scene: SceneDocument, input: TerrainGenerationInputV14, form: InlandLandform, side: ValleySide,
  bank: BankLine, meter: ExecutionBudget) {
  const { scale, verticalScale } = form, name = sideName(side), compact = input.budgetProfileId === 'small'
  const upland = form.detailedCanyon ? canyonUpland(form, side) : undefined
  const local = (v: number, t: number) => form.bankPoint(side, v, t)
  const rims = form.rims(side, 0), exposed = input.edgeFinish ? naturalEdgeStyle(input.edgeFinish) : bankStyle(scale)
  // Fallen stone is placed as editable, fixed stone assets. An explicitly selected edge finish owns its rubble density.
  const rubble = input.edgeFinish ? exposed.rubble : 0
  const bankVertices = bank(side, 0, 1).map(form.local)
  const section = (key: 'upper' | 'lower') => {
    const knots = simplifyTerrainContour({ closed: false, points: sample(49, v => local(v, form.rims(side, v)[key])) }, (compact ? 100 : 65) * scale)
    const rounded = knots.flatMap((p, i) => {
      const a = knots[i - 1], b = knots[i + 1]
      if (!a || !b) return [p]
      const ab = Math.hypot(p.x - a.x, p.y - a.y), bc = Math.hypot(b.x - p.x, b.y - p.y)
      const cosine = ((p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y)) / (ab * bc)
      if (cosine > (form.detailedCanyon ? .88 : .70)) return [p]
      const reach = form.detailedCanyon ? Math.min(ab * .46, bc * .46, 770 * scale) : Math.min(ab * .31, bc * .31, 390 * scale)
      const toward = (q: PointMm, length: number) => ({ x: Math.round(p.x + (q.x - p.x) * reach / length), y: Math.round(p.y + (q.y - p.y) * reach / length) })
      return [toward(a, ab), toward(b, bc)]
    })
    // A concave bank's sampled chord can lie inside the analytic river. At each intervening waterline station enforce
    // the dry side on the actual shared polyline. This also preserves the first three-way junction at millimetre precision.
    return rounded.flatMap((p, i) => {
      if (!i) return [p]
      const a = form.local(rounded[i - 1]), b = form.local(p)
      const cuts = bankVertices.filter(q => q.t > Math.min(a.t, b.t) && q.t < Math.max(a.t, b.t))
      if (b.t < a.t) cuts.reverse()
      return [...cuts.flatMap(q => {
        const fraction = (q.t - a.t) / (b.t - a.t), u = a.u + (b.u - a.u) * fraction
        return (u - q.u) * side < .002 ? [form.world(q.u + side * .004, q.t)] : []
      }), p]
    })
  }
  // Separate crowns reach the valley from beyond the picture. Fault gaps of different lengths expose the underlying beds.
  const caps = side === 1 ? [[.073, .278], [.303, .538], [.558, .992]] : [[.080, .48], [.543, .973]]
  const capProfiles = form.detailedCanyon ? canyonCrowns(form, side) : caps.map(([a, b], i) => {
    const v = (a + b) / 2, shift = (form.unit(name + ' headwall/' + i) - .5) * .23
    const headwall = sample(12, n => {
      const rad = n * Math.PI, s = (1 - Math.cos(rad)) / 2, station = a + (b - a) * s
      const shoulder = Math.sin(rad) ** .75 * (.82 + shift * (s - .5) + .08 * Math.sin(rad * 3 + .87 * i))
      const inner = form.rims(side, station).upper
      return local(station, n === 0 || n === 1 ? 0 : inner * shoulder * (.87 + .095 * form.unit(name + '/crown length/' + i)))
    })
    return { v, knots: headwall, sideExit: false }
  })
  const crownLines = capProfiles.map(({ v, knots, sideExit }, i) => {
    const id = side === 1 && i === capProfiles.length - 1 ? 'terrain-high' : 'terrain-' + name + '-crown-' + i
    const crest = inlandCurve(id + '-curve', knots, false, scale * (compact ? 1.58 : 1.24), form.detailedCanyon)
    return { v, id, crest, sideExit }
  })
  const top = [local(0, 0), ...crownLines.flatMap(({ crest, sideExit }) => sideExit ? [crest.points[0]]
    : [crest.points[0], crest.points.at(-1)!]), local(1, 0)]
  const front = section('upper'), toe = section('lower')
  const contacts = [top, front, toe, [local(0, 1), local(1, 1)]], tip = [0, rims.upper, rims.lower, 1]
  const ids = ['terrain-' + name + '-bluff', 'terrain-' + name + '-trail-bench', side === -1 ? 'terrain-low' : 'terrain-east-bank']
  const levels = [(form.detailedCanyon ? side < 0 ? 4500 : 3020 : side < 0 ? 2780 : 2870) * verticalScale,
    form.benchLevel, (side < 0 ? 510 : 620) * verticalScale]
  const colors = form.detailedCanyon ? [side < 0 ? '#A49A91' : '#BEA58A', '#D9C7AB', side < 0 ? '#625557' : '#82745A']
    : [side < 0 ? '#988581' : '#BAA58F', side < 0 ? '#BDAEAA' : '#DECCB2', side < 0 ? '#686061' : '#87785D']
  const areas = ids.map((id, i) => {
    const contact = bank(side, tip[i], tip[i + 1])
    const mapEdge = i === 0 && crownLines.at(-1)?.sideExit ? [crownLines.at(-1)!.crest.points.at(-1)!] : []
    const ring = [...contacts[i], ...mapEdge, ...contacts[i + 1].slice().reverse(), ...contact.slice(1, -1).reverse()]
    const detail = form.detailedCanyon ? { id: CANYON_MATERIAL_IDS.stone,
      tint: i === 1 ? side < 0 ? '#E1D4CC' : '#EEE1C9' : i === 0 ? uplandStone[name]
        : side < 0 ? '#89868C' : form.tracedRiver ? '#A39C89' : '#ABAA87' } : undefined
    const area = inlandArea(scene, id, ring, Math.round(levels[i]), [4, 3, 2][i], inlandPaint(scene, i === 1 ? 'sandDry' : i === 0 ? 'rockDry' : 'rockWet', colors[i], detail))
    // The same weathered beds continue across the inclined upper faces and their exposed edges.
    if (i !== 1) area.edgeFinish = { base: { ...exposed, grainMm: Math.min(5000, Math.round((i === 2 ? 1950 : 1680) * Math.sqrt(scale))),
      color: i === 2 ? '#342D26' : '#51433D', accentColor: i === 2 ? '#C2A77B' : '#BBA591',
      grass: i === 2 ? form.tracedRiver ? .41 : .82 : .34, rubble, weathering: .95 }, local: {} }
    // Borders use only the exposed shoulder. The lower face is already present in the graded slope.
    const style = { ...exposed, widthMm: Math.min(4600, Math.max(220, Math.round(exposed.widthMm * (i === 0 ? .72 : .48)))),
      rubble, grass: i === 0 ? .53 : .74 }
    if (i < 2) finishContact(area, contacts[i + 1], style)
    finishContact(area, contact, { ...exposed, widthMm: Math.min(740, Math.round(290 * Math.sqrt(scale))), rubble })
    if (i === 1) return area
    const ridges = sample(6, n => {
      const v = .041 + .82 * n, t = form.rims(side, v).lower + .065 + .085 * form.unit(name + '/ridge/' + n)
      const at = local(v, t), along = local(Math.min(.99, v + .18), t + (side > 0 ? .053 : -.055))
      const dx = along.x - at.x, dy = along.y - at.y, length = Math.hypot(dx, dy)
      return { at, x: dx / length, y: dy / length, major: (1840 + 1110 * form.unit(name + '/span/' + n)) * scale,
        minor: (450 + 370 * form.unit(name + '/joint/' + n)) * scale, rise: (430 + 580 * form.unit(name + '/exposure/' + n)) * verticalScale }
    })
    const pitch = (compact ? 425 : 325) * scale
    inlandRelief(area, pitch, p => {
      const { u, t, v } = form.bankCoordinates(p), rim = form.rims(side, v)
      const parting = form.noise('faults', u * 9 + t * 3, t * 11), shear = form.noise('mineral bedding', u * 22 + t * 6, t * 17)
      if (i === 0) {
        const apron = smoothRange(.0, .20, rim.upper - t)
        if (upland) {
          const shelves = .45 * smoothRange(.028, .054, rim.upper - t + .016 * parting)
            + .36 * smoothRange(.073, .128, rim.upper - t + .021 * parting)
            + .19 * smoothRange(.14, .19, rim.upper - t - .018 * shear)
          const cove = side < 0 ? 1190 * Math.exp(-(((v - .633) / .076) ** 2)) * (1 - smoothRange(.018, .16, rim.upper - t)) : 0
          return verticalScale * (65 + shelves * (side < 0 ? 770 : 530) + 88 * parting + 60 * shear - cove) + upland(p) * .67
        }
        return verticalScale * (60 + 1040 * apron + 160 * parting + 75 * shear + 185 * smoothRange(.14, .73, Math.sin((rim.upper - t) * 53 + u * 6 + parting)))
      }
      const water = form.middleLevel + (form.lowerLevel - form.middleLevel) * smoothRange(form.fall - .033, form.fall + .037, t)
      const wet = Math.abs(u - form.edge(side, t)) * form.across
      const bottom = water + (140 + 80 * shear) * verticalScale
      const high = form.benchLevel - 260 * verticalScale
      if (form.detailedCanyon) return canyonSlopeHeight(form, side, v, t, rim.lower, bottom, high, wet, parting, shear) - area.groundElevationMm
      const lip = Math.max(0, (t - rim.lower) * form.along), foot = Math.min(wet, 3340 * scale + 1500 * scale * parting)
      const descent = Math.max(0, lip - 220 * scale) / (Math.max(0, lip - 220 * scale) + foot + 150 * scale)
      const beds = .27 * smoothRange(.045 + parting * .04, .32 + shear * .05, descent)
        + .34 * smoothRange(.27 + shear * .075, .64 + parting * .06, descent)
        + .39 * smoothRange(.59 + parting * .10, .95 + shear * .03, descent)
      const rock = ridges.reduce((sum, r) => {
        const dx = p.x - r.at.x, dy = p.y - r.at.y, along = (dx * r.x + dy * r.y) / r.major
        const across = (dy * r.x - dx * r.y) / r.minor + .19 * Math.sin(along * 3 + parting)
        return sum + r.rise * Math.exp(-1.55 * Math.abs(along) ** 2.3 - 2.1 * across * across)
      }, 0)
      return bottom - area.groundElevationMm + smoothRange(55 * scale, 920 * scale, wet)
        * ((high - bottom) * (1 - beds) + rock + verticalScale * (135 * parting + 105 * shear))
    }, meter)
    return area
  })
  for (const { crest, v, id, sideExit } of crownLines) {
    const outline = sideExit ? [...crest.points, local(1, 0)] : crest.points
    const ridge = inlandArea(scene, id, outline, Math.round((form.detailedCanyon ? side === 1 ? 4360 : 5740 : side === 1 ? 3970 : 3650) * verticalScale), 5,
      inlandPaint(scene, 'rockDry', side === 1 ? '#C1AB95' : '#A18E89', form.detailedCanyon ? { id: CANYON_MATERIAL_IDS.stone, tint: uplandStone[name] } : undefined))
    ridge.edgeFinish = { base: { ...exposed, weathering: .75, grass: .29, rubble }, local: {} }
    finishContact(ridge, crest.points, { ...exposed, widthMm: Math.round(900 * Math.sqrt(scale)), grass: .42, rubble })
    installInlandCurve(scene, crest, [ridge])
    const depth = form.rims(side, v).upper
    inlandRelief(ridge, (compact ? 450 : 340) * scale, p => {
      const c = form.bankCoordinates(p), mass = smoothRange(.87, .29, c.t / (form.detailedCanyon ? form.rims(side, c.v).upper : depth))
      const grain = 135 * form.noise('sandstone bedding', c.u * 9, c.t * 12)
        + 90 * form.noise('splintered crown', c.u * 19 + c.t * 4, c.t * 18)
      if (upland) return verticalScale * (-590 + 310 * mass + grain * .67) + upland(p)
      return verticalScale * (140 + 590 * mass + grain)
    }, meter)
  }
  if (form.detailedCanyon) {
    const cliff = areas[0], shoulder = terrainPoints(cliff), cliffBox = reliefBounds(shoulder)
    const at = front.map(p => ({ p, v: form.bankCoordinates(p).v }))
    // The upper east shelf beyond the inner two shoulders carries the stone stair landings.
    const seams = side < 0 ? [[.20, .44], [.50, .65], [.69, .84]] : [[.08, .31], [.35, .54]]
    const otherCaps = crownLines.map(row => terrainPoints(scene.terrainAreas[row.id]))
    for (const [index, [lo, hi]] of seams.entries()) {
      const toe = at.filter(row => row.v >= lo && row.v <= hi)
      if (toe.length < 3) continue
      const span = toe.at(-1)!.v - toe[0].v
      const reach = (side < 0 ? 1560 : 1940) * scale
      for (const depth of [1, .62, .35]) {
        const back = toe.slice(1, -1).map(({ p, v }) => {
          const f = (v - toe[0].v) / span, width = Math.sin(Math.PI * f) ** .63 * reach * depth
          const { u, t } = form.local(p)
          return form.world(u + side * width * (index % 2 ? .15 : -.19) / form.across, t - width / form.along)
        })
        const face = toe.map(row => row.p), ring = [...face, ...back.slice().reverse()]
        if (!polygonValid(ring, false) || !polygonInside(ring, shoulder)
          || otherCaps.some(cap => polygonsOverlap(ring, cap))) continue
        const bed = inlandArea(scene, 'terrain-' + name + '-shoulder-' + index, ring, cliff.groundElevationMm + Math.round(325 * verticalScale),
          6, inlandPaint(scene, 'rockDry', '#AE9C87', { id: CANYON_MATERIAL_IDS.stone, tint: uplandStone[name] }))
        bed.edgeFinish = { base: { ...exposed, widthMm: Math.round(510 * verticalScale), grainMm: Math.round(1010 * verticalScale),
          color: '#4B4142', accentColor: '#BDA48A', weathering: .91, grass: .29, rubble }, local: {} }
        finishContact(bed, face, { ...bed.edgeFinish.base!, widthMm: Math.round((side < 0 ? 980 : 860) * verticalScale) })
        const roots = [face[0], ...back, face.at(-1)!]
        inlandRelief(bed, Math.max(120, 235 * scale), p => {
          const v = form.bankCoordinates(p).v, f = Math.max(0, Math.min(1, (v - toe[0].v) / span))
          const host = cliff.groundElevationMm + sampleTerrainRelief(cliff.relief!, cliffBox, p).offsetMm
          const inner = Math.min(...roots.slice(1).map((b, i) => distanceToSegment(p, roots[i], b)))
          const outer = Math.min(...face.slice(1).map((b, i) => distanceToSegment(p, face[i], b)))
          const weathering = smoothRange(0, 450 * scale, inner) * Math.sin(Math.PI * f) ** .53
          const lip = smoothRange(0, 190 * scale, outer) * (1 - smoothRange(350 * scale, 1450 * scale, outer))
          return host - bed.groundElevationMm + verticalScale * weathering * (590 + 255 * lip + 100 * f)
        }, meter)
        break
      }
    }
  }
  return areas
}
/** Complete editable terrain with a shared water contact and a sloping root
 * that merges back into its host hillside. Its distal edge drops into the pool. */
function canyonMouthPlate(scene: SceneDocument, form: InlandLandform, plate: CanyonPlate,
  face: PointMm[], rubble: number, meter: ExecutionBudget) {
  const { side, start, end } = plate
  const owner = scene.terrainAreas[side < 0 ? 'terrain-low' : 'terrain-east-bank'], ownerOutline = terrainPoints(owner)
  const control = face.slice(1, -1).map(p => {
    const { u, t } = form.local(p)
    const width = canyonPlateWidth(plate, t, 'back') * plate.landwardMm
    const distance = Math.min(width, Math.abs((side > 0 ? 1 : 0) - u) * form.across * .55)
    return form.world(u + side * distance / form.across, t + distance / form.along * (side > 0 ? -.28 : .14))
  })
  const rooted = [face[0], ...control, face.at(-1)!]
  // The shoulder runs *upstream* into the mother bed. A direct chord between
  // its first coarse joint samples used to cut diagonally across the hillside.
  const backAt = (reduction: number) => rooted.slice(1).flatMap((p, i) => {
    const a = rooted[i], length = Math.hypot(p.x - a.x, p.y - a.y)
    const count = Math.max(1, Math.ceil(length / (780 * form.scale)))
    return Array.from({length: count}, (_, k) => {
      const f = (k + 1) / count, u = (i + f) / (face.length - 1)
      const shore = { x: face[i].x + (face[i+1].x - face[i].x) * f, y: face[i].y + (face[i+1].y - face[i].y) * f }
      const bank = { x: a.x + (p.x - a.x) * f, y: a.y + (p.y - a.y) * f }
      const bend = form.local(bank)
      const reach = Math.sin(Math.PI * u) * (.44 + .56 * Math.sin(Math.PI * (1.38 * u + .14)) ** 2)
      const joint = Math.sin(Math.PI * f) * Math.min(330 * form.scale, length * .13)
      const upstream = bend.t - (reach * (side < 0 ? 1150 : 1360) * form.scale + joint) / form.along
      // Where the downstream flank curves back into the slot, its dry joint
      // turns across the bank with it. A diagonal chord here can cross water.
      const shoreT = form.local(shore).t, turn = smoothRange(plate.tip, end - (end - plate.tip) * .27, shoreT)
      const root = form.world(bend.u + side * joint * .27 / form.across, upstream + turn * (shoreT - upstream))
      return { x: Math.round(shore.x + (root.x - shore.x) * reduction), y: Math.round(shore.y + (root.y - shore.y) * reduction) }
    })
  }).slice(0, -1)
  let back = backAt(1), ring = [...face, ...back.slice().reverse()]
  // A broad drawn or turning channel can bring the outer trail close to a block.
  // Its nose remains part of the waterline while its landward roots fit the host.
  for (const reduction of [.74, .48, .22]) {
    if (polygonValid(ring, false) && polygonInside(ring, ownerOutline)) break
    back = backAt(reduction)
    ring = [...face, ...back.slice().reverse()]
  }
  if (face.length < 3 || !polygonValid(ring, false) || !polygonInside(ring, ownerOutline)) return
  const level = form.middleLevel + Math.round((side < 0 ? 280 : 520) * form.verticalScale)
  const rock = inlandArea(scene, 'terrain-' + sideName(side) + '-fall-buttress', ring, level, 6,
    { base: { ...owner.surfaceStyle!.base }, overlays: [] })
  const stone = { ...naturalEdgeStyle('weathered-ledge'), widthMm: Math.round(770 * form.verticalScale),
    grainMm: Math.round(950 * form.verticalScale), color: side < 0 ? '#393036' : '#38352C',
    accentColor: side < 0 ? '#C0AC8B' : '#ABA485', grass: side < 0 ? .38 : .53, weathering: .95, rubble }
  rock.edgeFinish = { base: { ...owner.edgeFinish!.base! }, local: {} }
  rock.blocksMovement = true
  for (let i = 1; i < face.length; i++) {
    const a = face[i - 1], b = face[i]
    const phase = ((form.local(a).t + form.local(b).t) / 2 - plate.tip) / (end - plate.tip)
    // The freshly broken downstream end exposes the whole bed to the pool.
    // Keep the much shorter, stream-worn flank along the narrow channel.
    const crossJoint = smoothRange(.02, .20, phase) * (1 - smoothRange(.54, .83, phase))
    const width = (side > 0 ? 460 : 330) + (side > 0 ? 620 : 1050) * crossJoint
    finishContact(rock, [a, b], { ...stone, widthMm: Math.round(width * form.verticalScale) })
  }
  const roots = [face[0], ...back, face.at(-1)!], box = reliefBounds(ownerOutline)
  const z = form.verticalScale, ownerGrid = owner.relief!
  const distanceToLine = (p: PointMm, line: PointMm[]) => {
    let distance = Infinity
    for (let i = 1; i < line.length; i++) distance = Math.min(distance, distanceToSegment(p, line[i - 1], line[i]))
    return distance
  }
  const outerLip = (t: number) => {
    const phase = (t - start) / (end - start)
    return smoothRange(.38, .64, phase) * (1 - smoothRange(.78, 1, phase))
  }
  // Across its upstream root the inclined bedding of the hillside and slab are
  // one plane. Blend that plane into the host over at least two of its saved
  // cells so both relief meshes interpolate the same height and normal there.
  const pitch = Math.hypot(box.width / (ownerGrid.columns - 1), box.height / (ownerGrid.rows - 1))
  const axis = form.local(face[Math.floor(face.length / 2)])
  const plane = (p: PointMm) => {
    const {u,t} = form.local(p)
    return level + z * (280 + (side < 0 ? -1 : 1) * (u - axis.u) * form.across / form.scale * .14
      - (t - plate.tip) * form.along / form.scale * .25)
  }
  const former = ownerGrid.offsetsMm, footprint = reliefBounds(roots), reach = pitch * 1.6 + 730 * form.scale
  for (let i = 0; i < former.length; i++) {
    const p = reliefGridPoint(ownerGrid, box, i % ownerGrid.columns, Math.floor(i / ownerGrid.columns))
    if (p.x < footprint.x - reach || p.x > footprint.x + footprint.width + reach ||
      p.y < footprint.y - reach || p.y > footprint.y + footprint.height + reach) continue
    const distance = distanceToLine(p, roots), t = form.local(p).t, dry = smoothRange(.32, .02, outerLip(t))
    const blend = dry * (1 - smoothRange(pitch * 1.6, reach, distance))
    former[i] = Math.round(former[i] + blend * (plane(p) - owner.groundElevationMm - former[i]))
  }
  meter.charge({ fieldEvaluations: former.length * 2 })
  inlandRelief(rock, Math.max(90, Math.min(245 * form.scale, plate.landwardMm / 12)), p => {
    const { u, t } = form.local(p), phase = (t - start) / (end - start)
    const fromBack = distanceToLine(p, roots), fromWater = distanceToLine(p, face)
    const host = owner.groundElevationMm + sampleTerrainRelief(owner.relief!, box, p).offsetMm
    // Only the upstream root feathers into the parent. The downstream corner
    // breaks across the same rock bed and stands above the lower bank and pool.
    const outer = outerLip(t)
    const join = Math.max(outer, smoothRange(pitch * .90, pitch * .90 + 660 * form.scale, fromBack)) *
      smoothRange(.005, .19, phase) * (1 - smoothRange(.80, 1, phase))
    const landward = fromWater / Math.max(100, fromBack + fromWater)
    const crest = Math.min(1, Math.max(0, landward * 1.65))
    const across = (t - plate.tip) / (end - start) - (side < 0 ? .23 : -.23) * landward
    const down = .62 * smoothRange(-.04, .055, across) + .44 * smoothRange(.18, .32, across)
    const bed = level + z * ((side > 0 ? 435 : 255) + 370 * crest - (side > 0 ? 865 : 720) * down +
      94 * form.noise('wet rock bedding/' + side, u * 17, t * 18))
    const exposed = host + outer * z * (side > 0 ? 1100 : 780) * (.82 + .18 * crest)
    // A shallow crown dips toward the slot and breaks across a single joint.
    // Its ridge continues inland at an angle to the wetted end of the slab.
    const course = ((t - plate.tip) * form.along + fromWater * (side < 0 ? .26 : -.16)) / form.scale
    const cap = (side < 0 ? 650 : 350) * smoothRange(-1040, -570, course) * (1 - smoothRange(35, 315, course))
      * (1 - smoothRange(880, 2240, fromWater / form.scale))
    return Math.round(host + (Math.max(bed, exposed) + z * cap - host) * join - level)
  }, meter)
  const plateBox = reliefBounds(ring)
  for (let i = 1; i < roots.length; i++) {
    const a = roots[i - 1], b = roots[i], mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const drop = level + sampleTerrainRelief(rock.relief!, plateBox, mid).offsetMm -
      owner.groundElevationMm - sampleTerrainRelief(ownerGrid, box, mid).offsetMm
    if (drop > 160 * z) finishContact(rock, [a,b], { ...stone, widthMm: Math.round((180 + 590 * smoothRange(160 * z, 720 * z, drop)) * z) })
  }
}

function canyonTailwaterRock(scene: SceneDocument, form: InlandLandform, side: ValleySide,
  face: PointMm[], landwardMm: number, rubble: number, compact: boolean, meter: ExecutionBudget) {
  if (face.length < 3) return
  const owner = scene.terrainAreas[side < 0 ? 'terrain-low' : 'terrain-east-bank'], ownerRing = terrainPoints(owner)
  const first = form.local(face[0]), last = form.local(face.at(-1)!), span = last.t - first.t
  const fracture = side < 0 ? [[.14,.47],[.38,.89],[.77,1],[1.11,.69],[1.18,.32]]
    : [[-.14,.31],[-.04,.68],[.27,1],[.64,.92],[.91,.43]]
  const back = fracture.filter((_, i) => !compact || i !== 1).map(([f, reach]) => {
    const t = first.t + f * span, chord = (1 - f) * first.u + f * last.u
    const shore = form.edge(side, t)
    const root = Math.max(side * chord + landwardMm * reach / form.across,
      side * shore + landwardMm * reach * .39 / form.across)
    return form.world(side * root, t)
  })
  const ring = [...face, ...back.reverse()]
  if (!polygonValid(ring, false) || !polygonInside(ring, ownerRing)) return
  const level = form.lowerLevel + Math.round(125 * form.verticalScale)
  const rock = inlandArea(scene, 'terrain-' + sideName(side) + '-tailwater-rock', ring, level, 6,
    inlandPaint(scene, 'rockWet', side < 0 ? '#706666' : '#80796E',
      { id: CANYON_MATERIAL_IDS.stone, tint: side < 0 ? '#88838B' : '#ABA493' }))
  rock.blocksMovement = true
  const stone = { ...naturalEdgeStyle('weathered-ledge'), color: side < 0 ? '#342F34' : '#383531',
    accentColor: side < 0 ? '#9A8E85' : '#AD9E83', grainMm: Math.round(690 * form.verticalScale),
    widthMm: Math.round(190 * form.verticalScale), grass: .15, rubble, weathering: .90 }
  rock.edgeFinish = { base: stone, local: {} }
  finishContact(rock, face, { ...stone, widthMm: Math.round((side < 0 ? 350 : 420) * form.verticalScale), grass: .045 })
  const ownerBox = reliefBounds(ownerRing), root = [face.at(-1)!, ...back, face[0]]
  const distanceTo = (p: PointMm, line: PointMm[]) => Math.min(...line.slice(1).map((b, i) => distanceToSegment(p, line[i], b)))
  // The dipped cap crosses the new dry ground. It breaks steeply at the water
  // and feathers into the old bank at its landward end.
  inlandRelief(rock, Math.max(70, Math.min(155 * form.scale, landwardMm / 7)), p => {
    const { u, t } = form.local(p), f = (t - first.t) / span
    const fromWater = distanceTo(p, face), fromRoot = distanceTo(p, root)
    const across = fromWater / Math.max(1, fromRoot + fromWater)
    const host = owner.groundElevationMm + sampleTerrainRelief(owner.relief!, ownerBox, p).offsetMm
    const nose = (side < 0 ? .53 : .47) + (side < 0 ? -.19 : .16) * across
    const dome = Math.max(0, 1 - Math.abs(f - nose) * (f < nose ? 1.53 : 1.32))
    const joint = smoothRange(.94, .63, across) * smoothRange(-.03, .17, f) * (1 - smoothRange(.83, 1.02, f))
    const crown = smoothRange(.0, .46, across) * (1 - .33 * smoothRange(.5, .83, across))
    const texture = 47 * form.noise('tailwater bedding/' + side, u * 21, t * 22)
    return host - level + form.verticalScale * joint * (330 + (side < 0 ? 505 : 610) * crown + texture) * dome
  }, meter)
}

function canyonBanks(scene: SceneDocument, input: TerrainGenerationInputV14, form: InlandLandform, meter: ExecutionBudget) {
  const { scale, verticalScale } = form
  const compact = input.budgetProfileId === 'small'
  const rubble = input.edgeFinish ? naturalEdgeStyle(input.edgeFinish).rubble : 0
  // Insert every three-way junction into the shared waterlines, including both waterfall lips.
  const mouth = form.mouth
  const junctions = [0, 1, form.riffle, form.fall, ...SIDES.flatMap(side => [form.rims(side, 0).upper, form.rims(side, 0).lower]),
    ...(mouth ? [mouth.pool, mouth.outlet] : [])]
  // The front of each resistant plate is sampled before there is any water or bank
  // polygon. Tag each tip with the same logical station but keep its physical position.
  const physicalStation = (side: ValleySide, t: number) => {
    if (!mouth) return t
    const plate = mouth.plates[side < 0 ? 0 : 1]
    if (t < plate.start || t > plate.end) return t
    return t <= form.fall ? plate.start + (t - plate.start) * (plate.tip - plate.start) / (form.fall - plate.start)
      : plate.tip + (t - form.fall) * (plate.end - plate.tip) / (plate.end - form.fall)
  }
  const logicalStation = (plate: CanyonPlate, t: number) => t <= plate.tip ?
    plate.start + (t - plate.start) * (form.fall - plate.start) / (plate.tip - plate.start) :
    form.fall + (t - plate.tip) * (plate.end - form.fall) / (plate.end - plate.tip)
  const stationsFor = (side: ValleySide) => {
    const plate = mouth?.plates[side < 0 ? 0 : 1]
    const controls = plate ? [...junctions, plate.start, plate.end, ...plate.noseProfile
      .filter(([f]) => f > 0 && f < 1 && f !== plate.tipFraction)
      .map(([f]) => logicalStation(plate, plate.start + (plate.end - plate.start) * f))] : junctions
    if (mouth && plate) {
      const block = mouth.tailwater[side < 0 ? 0 : 1]
      controls.push(block.start, block.end)
      const joints = block.joints.map(([t]) => t)
      const anchors = [...new Set(controls.filter(t => t >= plate.end && t <= mouth.outlet))].sort((a, b) => a - b)
      // Save the joint where it changes the real bank silhouette. The existing
      // lip segments, wet/dry contacts and level outlet keep their exact ends.
      for (let i = 1; i < anchors.length; i++) {
        const a = anchors[i - 1], b = anchors[i]
        const stations = [a, ...joints.filter(t => t > a + .001 && t < b - .001), b]
        const points = stations.map(t => form.bankPoint(side, 0, t))
        const bends = simplifyTerrainContour({ closed: false, points }, (compact ? 97 : 60) * scale)
        for (const p of bends.slice(1, -1)) controls.push(stations[points.findIndex(q => q.x === p.x && q.y === p.y)])
      }
    }
    const regular = sample(compact ? 27 : 34, t => t).filter(t => (!mouth || !plate || t < plate.end || t > mouth.outlet)
      && controls.every(j => Math.abs(t - j) > .004))
    return [...new Set([...controls, ...regular])].sort((a, b) => a - b)
  }
  const westStations = stationsFor(-1), eastStations = mouth ? stationsFor(1) : westStations
  const bendStart = mouth ? westStations.indexOf(mouth.outlet) : westStations.findIndex(t => t > form.fall + .045)
  const bendEnd = westStations.findIndex(t => t >= .88)
  const oxbow = inlandCurve('terrain-river-bend-curve', westStations.slice(bendStart, bendEnd + 1).map(t => form.bankPoint(-1, 0, t)),
    false, scale * (compact ? 1.35 : 1))
  const shorelines = SIDES.map(side => {
    const rows = (side < 0 ? westStations : eastStations).map(t => ({ t, point: form.bankPoint(side, 0, physicalStation(side, t)) }))
    if (side === -1) rows.splice(bendStart + 1, bendEnd - bendStart - 1,
      ...oxbow.points.slice(1, -1).map(point => ({ t: form.local(point).t, point })))
    if (!mouth) return rows
    const plate = mouth.plates[side < 0 ? 0 : 1], block = mouth.tailwater[side < 0 ? 0 : 1]
    const anchors = new Set([...junctions, plate.start, plate.end, block.start, block.end])
    return roundCanyonShore(rows, anchors, mouth.fall, mouth.outlet, 310 * Math.sqrt(scale), compact)
  })
  const bank = (side: ValleySide, start: number, stop: number) => {
    const points = shorelines[side === -1 ? 0 : 1].filter(row => row.t >= start && row.t <= stop).map(row => row.point)
    // Different junctions may round to the same millimetre. Retain their
    // logical stations for every adjoining face and emit the shared vertex once.
    return points.filter((p, i) => !i || p.x !== points[i - 1].x || p.y !== points[i - 1].y)
  }
  for (const side of SIDES) canyonBankAreas(scene, input, form, side, bank, meter)

  const reaches: [string, number, number, number][] = [
    ['terrain-river-head', 0, form.riffle, form.upperLevel], ['terrain-river-upper', form.riffle, form.fall, form.middleLevel],
    ['terrain-river-lower', form.fall, mouth?.outlet ?? 1, form.lowerLevel],
  ]
  if (mouth) reaches.push(['terrain-river-outflow', mouth.outlet, 1, form.lowerLevel])
  for (const [id, start, stop, height] of reaches) {
    const left = bank(-1, start, stop), right = bank(1, start, stop)
    const area = inlandArea(scene, id, [...left, ...right.slice().reverse()], height, 1,
      inlandPaint(scene, 'waterDeep', '#879DAC', form.detailedCanyon ? { id: CANYON_MATERIAL_IDS.water, tint: null } : undefined), true)
    const a = form.world(form.axis(start), start), b = form.world(form.axis(stop), stop)
    const direction = (Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI + 360) % 360
    area.waterSurface = { ...WATER_PRESETS.rough, flow: form.detailedCanyon ? 'mountain-stream-v2' : 'mountain-stream', color: height === form.lowerLevel ? '#425F72' : '#476C88',
      highlightColor: '#EDF4F1', waveSpacingMm: Math.min(5300, Math.round(670 * Math.sqrt(scale))), waveDirectionDeg: direction,
      waveStrength: .90, clarity: .72, seed: input.seed.slice(0, 95) + '/' + id }
    if (stop === form.riffle || stop === form.fall) finishContact(area, [left.at(-1)!, right.at(-1)!], { ...naturalEdgeStyle('waterfall'),
      widthMm: Math.round((stop === form.fall ? 1190 : 520) * verticalScale),
      ...(mouth && stop === form.fall && { color: '#25323B', weathering: .90 }) })
  }
  installInlandCurve(scene, oxbow, [scene.terrainAreas['terrain-low'], scene.terrainAreas[mouth ? 'terrain-river-outflow' : 'terrain-river-lower']])
  if (mouth) for (const plate of mouth.plates) {
    canyonMouthPlate(scene, form, plate, bank(plate.side, plate.start, plate.end), rubble, meter)
  }
  if (mouth) for (const block of mouth.tailwater) {
    canyonTailwaterRock(scene, form, block.side, bank(block.side, block.start, block.end), block.landwardMm, rubble, compact, meter)
  }
  // Joint-bounded blocks project from the banks at the lips. They share the complete wetted outline, including any intermediate junction.
  for (const side of SIDES) {
    const owner = scene.terrainAreas[side === -1 ? 'terrain-low' : 'terrain-east-bank']
    const pockets = side === -1 ? [form.fall - .057, .915] : [form.fall + .014, form.fall + .185]
    for (const [i, t] of pockets.entries()) {
      const contact = bank(side, t - (side === 1 ? .058 : .033), t + (side === 1 ? .044 : .030))
      if (contact.length < 2) continue
      if (form.detailedCanyon) continue
      const a = form.local(contact[0]).t, b = form.local(contact.at(-1)!).t, span = b - a
      const out = (n: number, v: number) => form.bankPoint(side, v * (side === 1 ? 1.25 : .58), a + span * n)
      const ring = [...contact, out(1.07, .036), out(.80, .098), out(.35, .129), out(-.13, .084), out(-.19, .030)]
      if (!polygonInside(ring, terrainPoints(owner))) continue
      const rock = inlandArea(scene, 'terrain-' + sideName(side) + '-rock-spur-' + i, ring, owner.groundElevationMm, 6,
        inlandPaint(scene, 'rockWet', i === 0 ? '#8C8070' : '#777164'))
      rock.boundaryBlendMm = Math.round(230 * scale)
      finishContact(rock, contact, { ...naturalEdgeStyle('bare-stone'), widthMm: Math.round((side === 1 ? 490 : 265) * verticalScale),
        grass: .22, rubble })
      const hostBox = reliefBounds(terrainPoints(owner))
      inlandRelief(rock, Math.max(160, 245 * scale), q => {
        const c = form.bankCoordinates(q), middle = (a + b) / 2
        const rise = (side === 1 ? 820 : 325) * verticalScale * Math.exp(-(((c.t - middle) / (span * .66)) ** 2))
          * (1 - smoothRange(.006, side === 1 ? .13 : .058, c.v))
        return sampleTerrainRelief(owner.relief!, hostBox, q).offsetMm + rise
      }, meter)
    }
  }
  summitCrag(scene, form, meter, rubble)
  // Stream-worn stones sit low in the water. Each saved relief rises from a submerged skirt to an asymmetric crown.
  const stones = [[form.riffle + .074, -1, 'shingle'], [form.fall - .062, 1, 'cobble'], [form.fall + .159, -1, 'weathered']] as const
  for (const [i, [t, side, shape]] of stones.entries()) {
    // The tailwater is already flanked by two full rock heads.
    if (mouth && t > form.fall && t < mouth.outlet) continue
    const half = form.bank(t, side), center = form.world(form.axis(t) + side * half * .43, t)
    const a = form.world(form.axis(t - .012), t - .012), b = form.world(form.axis(t + .012), t + .012)
    const heading = Math.atan2(b.y - a.y, b.x - a.x) + (form.unit('worn rock heading/' + i) - .5) * .85
    const dx = Math.cos(heading), dy = Math.sin(heading), size = Math.sqrt(scale)
    const length = Math.min(510 * size, half * form.across * .70), breadth = Math.min(370 * size, half * form.across * .48)
    const ring = NATURAL_STONE_SHAPES[shape].outline.map(([x, y]) => {
      const u = (x - 50) / 50 * length, v = (y - 50) / 50 * breadth
      return { x: Math.round(center.x + dx * u - dy * v), y: Math.round(center.y + dy * u + dx * v) }
    })
    const water = scene.terrainAreas[t < form.fall ? 'terrain-river-upper' : mouth && t >= mouth.outlet ? 'terrain-river-outflow' : 'terrain-river-lower']
    if (!polygonInside(ring, terrainPoints(water))) continue
    const area = inlandArea(scene, 'terrain-stream-rock-' + i, ring, water.groundElevationMm + 18, 2, inlandPaint(scene, 'rockDry', '#B9B2A1'))
    area.edgeFinish = { base: { ...naturalEdgeStyle('bare-stone'), widthMm: 180, grainMm: Math.round(480 * size),
      color: '#746E64', accentColor: '#B8B3A0', weathering: .92, rubble }, local: {} }
    inlandRelief(area, Math.max(35, Math.min(90 * size, breadth / 3)), q => {
      const x = q.x - center.x, y = q.y - center.y
      const u = (dx * x + dy * y) / length, v = (dx * y - dy * x) / breadth
      const radius = Math.hypot((u + .08) / .89, (v - .10 * u) / .76)
      const crown = Math.max(0, 1 - radius ** 1.6)
      return crown * Math.min(365 * verticalScale, breadth * 1.05) * (1 + .17 * u - .28 * v)
    }, meter)
  }
  canyonTrails(scene, form)
  for (const side of SIDES) {
    const prefix = 'terrain-' + sideName(side), trail = scene.paths[prefix + '-trail'], area = scene.terrainAreas[prefix + '-trail-bench']
    const pitch = 360 * scale
    const bridge = scene.paths['terrain-bridge'], end = side === -1 ? 'start' : 'end'
    const line = side === -1 ? [...trail.centerlineMm, ...bridge.centerlineMm] : [...bridge.centerlineMm, ...trail.centerlineMm]
    inlandRelief(area, pitch, p => {
      const d = Math.min(...line.slice(1).map((q, i) => distanceToSegment(p, line[i], q)))
      // Grade the entire width and the surrounding grid vertices, so the interpolated surface under deck connections stays exactly level.
      const margin = trail.widthMm / Math.SQRT2 + pitch * 1.6 + 85
      const mask = smoothRange(margin, margin + 1200 * scale, d), at = form.local(p)
      return mask * verticalScale * (105 + 180 * form.noise('bench runnels/' + side, at.u * 11, at.t * 12))
    }, meter)
    if (!hasContinuousBridgeApproach(scene, bridge, end, trail, side === -1 ? 'end' : 'start')) {
      throw new Error('河谷桥头没有整段同高承托：' + trail.id)
    }
  }
}

function meadow(scene: SceneDocument, input: TerrainGenerationInputV14, form: InlandLandform, meter: ExecutionBudget) {
  const { width, height, scale, verticalScale, center } = form, location = form.local(center)
  const floor = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]
  const low = inlandArea(scene, 'terrain-low', floor, 800, 1,
    inlandPaint(scene, 'grass', input.kind === 'forest' ? '#919E71' : '#A4A273'))
  inlandRelief(low, 420 * scale, p => {
    const { u, t } = form.local(p)
    return verticalScale * (195 + 310 * form.noise('meadow rolls', u * 4, t * 4) + 97 * form.noise('meadow ridges', u * 10, t * 10))
  }, meter)
  const line = inlandCurve('terrain-high-curve', sample(16, n => {
    const a = n * tau, r = .90 + .11 * Math.sin(a * 3 + form.unit('crest notch') * 6) + .07 * Math.cos(a * 5 - .8)
    return form.world(location.u + .180 * Math.cos(a) * r, location.t + .20 * Math.sin(a) * r)
  }).slice(0, -1), true, scale)
  const high = inlandArea(scene, 'terrain-high', line.points, Math.round(1680 * verticalScale), 3, inlandPaint(scene, 'rockDry', '#ADA58D'))
  high.edgeFinish = { base: input.edgeFinish ? naturalEdgeStyle(input.edgeFinish) : bankStyle(scale), local: {} }
  inlandRelief(high, 370 * scale, p => {
    const { u, t } = form.local(p), d = Math.hypot((u - location.u) / .19, (t - location.t) / .20)
    return verticalScale * (720 * smoothRange(1.13, .17, d) + 148 * form.noise('ridge exposure', u * 10, t * 12))
  }, meter)
  installInlandCurve(scene, line, [high])
  if (form.lake) {
    const shore = inlandCurve('terrain-lake-curve', sample(17, n => {
      const a = n * tau, r = .92 + .13 * Math.cos(a * 3 + 1) + .077 * Math.sin(a * 5 - .4)
      return form.world(.29 + .178 * r * Math.cos(a), .54 + .292 * r * Math.sin(a))
    }).slice(0, -1), true, scale)
    const water = inlandArea(scene, 'terrain-lake', shore.points, 360, 2, inlandPaint(scene, 'waterDeep', '#728E98'), true)
    water.waterSurface = { ...WATER_PRESETS.calm, seed: input.seed.slice(0, 114) + '/lake' }
    installInlandCurve(scene, shore, [water])
  }
}

export function buildInlandTerrain(scene: SceneDocument, input: TerrainGenerationInputV14, variant: number, meter: ExecutionBudget) {
  const form = inlandLandform(input, variant)
  if (form.river) canyonBanks(scene, input, form, meter)
  else meadow(scene, input, form, meter)
  if (form.detailedCanyon) for (const area of Object.values(scene.terrainAreas)) {
    if (area.relief) area.reliefFinish = 'canyon-strata-v1'
  }
  return form
}
