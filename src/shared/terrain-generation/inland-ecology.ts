import { measureBudgetGeometry, taskBudgetProfile, type ExecutionBudget } from '../budget/task-budget.js'
import { connectionCenterline } from '../geometry/connection-route.js'
import { indexEdges } from '../geometry/edge-index.js'
import { connectionFootprint, corridor, distanceToSegment, pathPolygon, pointInPolygon, polygonDistance, polygonInside, propFootprint, supportedPolygon, terrainPoints, transformBounds } from '../geometry/geometry.js'
import { createSupportQuery } from '../geometry/support-sample.js'
import type { PointMm, SceneDocument, SurfaceRef, TerrainArea } from '../model/scene.js'
import { naturalStoneDefinitionId, SCREE_STONES } from '../visual/natural-stone-shapes.js'
import { CANYON_MATERIAL_IDS, CANYON_PLANT_DEFINITION_IDS, compactCanyonId } from '../visual/canyon-detail-art.js'
import { visualBase } from '../visual/base.js'
import { groundCoverPatch } from './coastal-ascent.js'
import { terrainProp } from './coastal-dressing.js'
import type { TerrainGenerationInputV14 } from './generate.js'
import { smoothRange, type InlandLandform } from './inland-landform.js'
import { DETAILS, FLOOR, inlandCanyonLighting, inlandPaint, PROPS } from './inland-surfaces.js'

function canyonShore(water: TerrainArea[], { width, height }: InlandLandform) {
  const edges = new Map<string, { segment: [PointMm, PointMm]; area: TerrainArea; elevation: number } | null>()
  for (const area of water) {
    const ring = terrainPoints(area)
    for (const [i, a] of ring.entries()) {
      const b = ring[(i + 1) % ring.length]
      if (a.x === b.x && (a.x === 0 || a.x === width) || a.y === b.y && (a.y === 0 || a.y === height)) continue
      const key = [`${a.x},${a.y}`, `${b.x},${b.y}`].sort().join('/')
      // Shared lips between two water levels are not banks.
      edges.set(key, edges.has(key) ? null : { segment: [a, b], area, elevation: area.groundElevationMm })
    }
  }
  return [...edges.values()].filter(edge => edge !== null)
}

/** Bedrock traps soil in its lee. Trees, fringe scrub, joint rubble and low cover use the same sites and real supports. */
export function dressInlandTerrain(scene: SceneDocument, input: TerrainGenerationInputV14, form: InlandLandform, activity: PointMm[], meter: ExecutionBudget) {
  const { scale, width, height, unit, detailedCanyon } = form
  const visual = visualBase(scene)!, environment = scene.floors[FLOOR].environment
    ?? (detailedCanyon ? inlandCanyonLighting(form, visual.environment) : undefined)
  const query = createSupportQuery(scene, FLOOR)
  const areas = Object.values(scene.terrainAreas), roads = Object.values(scene.paths), connections = Object.values(scene.terrainConnections)
  const blocked = [activity, ...roads.map(pathPolygon)]
  const water = detailedCanyon ? areas.filter(area => !!area.waterSurface) : []
  const buttresses = new Set(detailedCanyon ? areas.filter(area => area.id === 'terrain-west-fall-buttress' || area.id === 'terrain-east-fall-buttress') : [])
  const waterRings = water.map(terrainPoints), buttressRings = [...buttresses].map(terrainPoints)
  if (detailedCanyon) for (const connection of connections) {
    const line = connectionCenterline(connection), width = connection.widthMm
    blocked.push(connectionFootprint(connection), corridor(line[0], line[1], width, true))
    if (line.length > 2) blocked.push(corridor(line.at(-2)!, line.at(-1)!, width, true))
  }
  const footprints: PointMm[][] = [], compact = input.budgetProfileId === 'small'
  const propLimit = compact ? 40 : input.budgetProfileId === 'standard' ? 79 : 155
  const structure = [...areas, ...roads, ...connections, ...Object.values(visual.boundaries)]
    .reduce((sum, row) => sum + measureBudgetGeometry(row).geometrySegments, 0)
  const physical = areas.reduce((sum, area) => sum + area.boundaryMm.length, 0)
    + roads.reduce((sum, road) => sum + road.centerlineMm.length * 2 + 2, 0)
    + connections.length * 4
  const remainingPairs = taskBudgetProfile(input.budgetProfileId).limits.intersectionPairs - meter.snapshot().intersectionPairs
  let patchEdges = 0, shorePairs = 0, supportSamples = 0
  const fitsBudget = (propCount: number, coverEdges: number) => {
    const propEdges = propCount * 4, edges = structure + propEdges + coverEdges
    return 2 * edges ** 2 + (physical + propEdges) ** 2 + shorePairs <= remainingPairs
  }
  const growth = Math.min(1.9, Math.sqrt(scale)), allowed = (p: PointMm) => p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height
  const dryArea = (ref?: SurfaceRef | null) => {
    const area = ref?.kind === 'terrainArea' ? scene.terrainAreas[ref.id] : undefined
    return area && !area.waterSurface && !area.id.startsWith('terrain-bridge-part') && !area.id.startsWith('terrain-stream-rock') ? area : undefined
  }
  const landSite = (p: PointMm) => {
    supportSamples++
    const sample = query.sample(p), owner = dryArea(sample?.rootSupportRef)
    if (!sample || !owner || owner.blocksMovement && !buttresses.has(owner) || sample.sourcePathId || sample.sourceConnectionId || sample.sourceRockShellAreaId) return
    return { owner, sample }
  }
  const shore = canyonShore(water, form), findShore = indexEdges(shore.map(edge => edge.segment))
  const shoreDistance = (p: PointMm, reach: number) => {
    const indices = findShore(p, p, reach)
    shorePairs += indices.length
    return indices.reduce((distance, i) => Math.min(distance, distanceToSegment(p, ...shore[i].segment)), reach)
  }
  const available = (ids: string[]) => ids.filter(id => !!scene.propDefinitions[id])
  const canyonPlants = (ids: string[]) => ids.map(id => scene.propDefinitions[id] ? id : compactCanyonId(id)).filter(id => !!scene.propDefinitions[id])
  const canyonTrees = detailedCanyon ? canyonPlants([CANYON_PLANT_DEFINITION_IDS.oak, CANYON_PLANT_DEFINITION_IDS.oakSpur]) : []
  const canopy = canyonTrees.length ? canyonTrees : available(['whole-plants-v1-prop-oak-spreading', 'whole-plants-v1-prop-pine-branched', 'whole-plants-v1-prop-oak-spreading'])
  const trees = canopy.length ? canopy : available(['refined-prop-island-tree-north-asym', 'refined-prop-island-tree-windbent', 'refined-prop-island-tree-split-crown'])
  const canyonShrubs = detailedCanyon ? canyonPlants([CANYON_PLANT_DEFINITION_IDS.brush]) : []
  const shrubs = canyonShrubs.length ? canyonShrubs : available(['whole-plants-v1-prop-hazel-bush', 'refined-prop-island-shrub-coastal-heath'])
  const lowPlants = available(['whole-plants-v1-prop-fern-full-crown', 'refined-prop-island-shrub-scree-sedge'])
  const rocks = available((detailedCanyon ? ['weathered', 'cobble', 'slab', 'shingle'] as const : SCREE_STONES).map(naturalStoneDefinitionId))
  const rubble = rocks.length ? rocks : available(['refined-prop-island-rock-layered-shelf', 'refined-prop-island-debris-scree'])
  const count = { tree: 0, shrub: 0, grass: 0, stone: 0 }
  const minNormal = { tree: .80, shrub: .76, grass: .68, stone: .60 }
  function plant(p: PointMm, type: keyof typeof count, palette: string[], size: number, key: string, wetBearingDeg?: number) {
    if (!palette.length || footprints.length >= propLimit || !fitsBudget(footprints.length + 1, patchEdges + 20)) return false
    const point = { x: Math.round(p.x), y: Math.round(p.y) }, site = detailedCanyon ? landSite(point) : undefined
    const owner = detailedCanyon ? site?.owner : dryArea(query.rootAt(point))
    if (!owner || site && (site.sample.normal.z < minNormal[type] || buttresses.has(owner) && type !== 'stone')
      || key.startsWith('grove/') && owner.id.endsWith('trail-bench')) return false
    const definition = scene.propDefinitions[palette[Math.floor(unit(key + '/species') * palette.length)]]
    const id = 'terrain-' + type + '-' + key.replaceAll('/', '-')
    const bearing = unit(key + '/bearing'), oak = canyonTrees.includes(definition.id)
    const rotation = wetBearingDeg ?? (oak && environment
      ? (Math.round(environment.lightDirectionDeg - 54 + 48 * (bearing - .5)) + 360) % 360
      : Math.round(359 * bearing))
    const prop = terrainProp(definition, id, FLOOR, owner.id, point, size, rotation)
    const footprint = propFootprint(prop), appearance = transformBounds(prop.visualBoundsMm, point, prop.rotationDeg)
    if (appearance.some(p => !allowed(p)) || blocked.some(poly => polygonDistance(appearance, poly) < 50)
      || waterRings.some(ring => polygonDistance(appearance, ring) < 45 * growth)
      || (type === 'tree' || type === 'shrub') && buttressRings.some(ring => polygonDistance(appearance, ring) < 95 * growth)
      || footprints.some(other => polygonDistance(footprint, other) < (type === 'tree' ? 170 : 45) * growth)
      || !supportedPolygon(scene, footprint, prop.supportRef, FLOOR)) return false
    if (wetBearingDeg !== undefined && prop.appearance.kind === 'image') prop.appearance.tint = '#A99A94'
    if (detailedCanyon && type === 'tree') prop.renderOrder = Math.round(1000 * size)
    scene.props[id] = prop
    scene.entityLayers[id] = prop.renderLayer === 'ground' ? DETAILS : PROPS
    footprints.push(footprint)
    count[type]++
    return true
  }
  const candidates = Array.from({ length: 168 }, (_, i) => {
    const u = (i % 14 + .14 + .72 * unit('ecology/x/' + i)) / 14
    const t = (Math.floor(i / 14) + .14 + .72 * unit('ecology/y/' + i)) / 12
    const p = form.world(u, t), wood = form.woodland(p)
    const score = wood + unit('grove rank/' + i) * .19, site = detailedCanyon && wood >= .53 ? landSite(p) : undefined
    const sheltered = site && !input.guide?.woodland && t > form.fall
      ? .13 * smoothRange(.81, .98, site.sample.normal.z) * smoothRange(5100 * growth, 1850 * growth, shoreDistance(p, 5100 * growth)) : 0
    return { p, key: 'grove/' + i, wood, score: score + sheltered }
  }).sort((a, b) => b.score - a.score)
  meter.charge({ fieldEvaluations: candidates.length * 8 })
  const reach = input.quality === 'detailed' ? 1.35 : 1
  const maxTrees = Math.round((form.river ? input.kind === 'mixed' ? 20 : 11 : input.kind === 'forest' ? 32 : 15) * reach * (compact ? .70 : 1))
  const groves: { p: PointMm; key: string }[] = []
  const companionTrees = [...trees, ...canyonPlants([CANYON_PLANT_DEFINITION_IDS.pine])]
  for (const { p, key, wood } of candidates) {
    if (count.tree >= maxTrees || !detailedCanyon && wood < .59) break
    if (detailedCanyon && (wood < .53 || groves.some(grove => Math.hypot(grove.p.x - p.x, grove.p.y - p.y) < 3000 * growth))) continue
    const formSize = unit(key + '/height')
    const size = (detailedCanyon ? .83 + .25 * formSize : .54 + .30 * formSize) * growth
    if (!plant(p, 'tree', trees, size, key) && !(detailedCanyon && plant(p, 'tree', trees, size * .82, key))) continue
    if (detailedCanyon) {
      const { side, t } = form.bankCoordinates(p)
      const lead = !groves.some(grove => form.bankCoordinates(grove.p).side === side)
      groves.push({ p, key })
      const before = form.bankPoint(side, 0, t - .02), after = form.bankPoint(side, 0, t + .02)
      const bearing = Math.atan2(after.y - before.y, after.x - before.x), dx = Math.cos(bearing), dy = Math.sin(bearing)
      const phase = unit(key + '/copse bearing') * Math.PI * 2
      const slots = compact ? 5 : 8, extras = compact ? 1 : lead ? 4 : 2
      const limit = Math.min(maxTrees, count.tree + extras)
      for (let i = 0; i < slots && count.tree < limit; i++) {
        const branch = key + '/copse/' + i, angle = phase + 2.399963 * i
        const distance = (1050 + 970 * unit(branch + '/reach')) * growth
        const along = Math.cos(angle) * distance, cross = Math.sin(angle) * distance * .69
        const q = { x: p.x + dx * along - dy * cross, y: p.y + dy * along + dx * cross }
        meter.charge({ fieldEvaluations: 8 })
        if (form.woodland(q) < .45 || form.bankCoordinates(q).side !== side) continue
        plant(q, 'tree', i === 3 ? companionTrees : trees, ((lead ? .54 : .47) + .27 * unit(branch + '/size')) * growth, branch)
      }
    }
    for (let i = 0; i < (compact ? 2 : 3); i++) {
      const branch = key + '/fringe/' + i, theta = unit(branch + '/aspect') * Math.PI * 2, distance = (530 + unit(branch) * 1250) * growth
      const q = { x: p.x + Math.cos(theta) * distance, y: p.y + Math.sin(theta) * distance }
      if (form.woodland(q) < .29) continue
      const shrub = i !== 1
      plant(q, shrub ? 'shrub' : 'grass', shrub ? shrubs : lowPlants, (.47 + .38 * unit(branch + '/size')) * growth, branch)
    }
  }

  const coverCounts = new Map<TerrainArea, number>()
  function paintCover(owner: TerrainArea, patch: PointMm[], color: string, opacity: number, blendWidthMm: number, gravel = false) {
    if (!owner.surfaceStyle || !fitsBudget(footprints.length, patchEdges + patch.length)) return false
    if (blocked.some(clear => polygonDistance(patch, clear) < blendWidthMm)
      || !supportedPolygon(scene, patch, { kind: 'terrainArea', id: owner.id }, FLOOR)) return false
    const index = coverCounts.get(owner) ?? 0
    const paint = inlandPaint(scene, gravel ? 'rockDry' : 'grass', color,
      gravel ? { id: CANYON_MATERIAL_IDS.gravel, tint: null } : undefined).base
    paint.opacity = opacity
    owner.surfaceStyle.overlays.push({ id: owner.id + '-cover-' + index, boundaryMm: patch, paint, blendWidthMm, renderOrder: index })
    patchEdges += patch.length
    coverCounts.set(owner, index + 1)
    return true
  }

  function dressWetRock() {
    const pool = scene.terrainAreas['terrain-river-lower'], mouth = form.mouth
    if (!mouth || !pool) return
    const outlet = scene.terrainAreas['terrain-river-outflow']
    const slab = available([naturalStoneDefinitionId('slab')]), shingle = available([naturalStoneDefinitionId('shingle')])
    const poolSpan = mouth.outlet - form.fall, poolStation = (mouth.pool - form.fall) / poolSpan
    const outletReach = 790 * growth / (poolSpan * form.along)
    // Read the basin and the short bank past its same-level outlet from the saved
    // shore. Their common water edge was removed by canyonShore.
    const sites = shore.filter(edge => edge.area === pool || edge.area === outlet && edge.elevation === pool.groundElevationMm).flatMap(({ segment: [a, b] }) => {
      const dx = b.x - a.x, dy = b.y - a.y, span = Math.hypot(dx, dy)
      const slots = Math.ceil(span / (470 * growth)), bearing = Math.atan2(dy, dx) * 180 / Math.PI
      return Array.from({ length: slots }, (_, i) => (i + .5) / slots).flatMap(f => {
        const edge = { x: a.x + f * dx, y: a.y + f * dy }, { side, t } = form.bankCoordinates(edge)
        const station = (t - form.fall) / poolSpan
        if (station < poolStation || station > 1 + outletReach) return []
        return [250, 380, 550].flatMap(depth => {
          const p = { x: Math.round(edge.x + dy / span * depth * growth), y: Math.round(edge.y - dx / span * depth * growth) }
          const site = landSite(p), rise = ((site?.sample.zMm ?? Infinity) - pool.groundElevationMm) / form.verticalScale
          if (!site || site.sample.normal.z < .63 || rise < -75 || rise > 1050 || site.owner.id.endsWith('trail-bench')) return []
          return [{ p, edge, side, station, bearing, owner: site.owner, rank: rise / 1600 + (1 - site.sample.normal.z) * .6 }]
        })
      })
    })
    let poolRock: typeof sites[number] | undefined
    for (const cluster of [
      { key: 'pool', at: (poolStation + 1) / 2, side: -1, size: .84, anchor: slab, pieces: compact ? [.51] : [.62, .39] },
      { key: 'outlet', at: 1, side: 1, size: .68, anchor: shingle, pieces: [.40] },
    ]) {
      const candidates = sites.filter(site => Math.abs(site.station - cluster.at) < .18
        && (!poolRock || site.side !== poolRock.side || Math.hypot(site.p.x - poolRock.p.x, site.p.y - poolRock.p.y) > 1450 * growth)).map(site => ({
        ...site, score: Math.abs(site.station - cluster.at) * 2 + (site.side === cluster.side ? 0 : .25) + site.rank,
      })).sort((a, b) => a.score - b.score)
      const place = (site: typeof sites[number], palette: string[], size: number, key: string) => {
        const bearing = (Math.round(site.bearing + (unit(key + '/joint') - .5) * 40) + 360) % 360
        return plant(site.p, 'stone', palette, size * growth, key, bearing)
      }
      const key = 'wet-' + cluster.key
      const base = candidates.find(site => place(site, cluster.anchor, cluster.size, key)
        || place(site, cluster.anchor, cluster.size * .82, key))
      if (!base) continue
      if (cluster.key === 'pool') poolRock = base
      for (const [i, size] of cluster.pieces.entries()) {
        const direction = (base.bearing + (i ? 180 : 0)) * Math.PI / 180
        const target = { x: base.edge.x + Math.cos(direction) * 670 * growth, y: base.edge.y + Math.sin(direction) * 670 * growth }
        const neighbors = sites.filter(site => site.side === base.side && site.owner === base.owner
          && Math.hypot(site.p.x - base.p.x, site.p.y - base.p.y) < 1160 * growth)
          .map(site => ({ site, score: Math.hypot(site.edge.x - target.x, site.edge.y - target.y) }))
          .sort((a, b) => a.score - b.score)
        neighbors.some(({ site }) => place(site, shingle, size, key + '/' + i))
      }
    }
  }

  if (detailedCanyon) {
    dressWetRock()
    // The two lips meet water on both sides. From the remaining saved bank edges,
    // step onto dry relief and find low pockets sheltered by the rise behind them.
    const upper = scene.terrainAreas['terrain-river-upper']
    const lipIndex = upper.boundaryMm.findIndex(p => upper.edgeFinish?.local[p.segmentId]?.form === 'waterfall')
    const lipStart = upper.boundaryMm[lipIndex].positionMm, lipEnd = upper.boundaryMm[(lipIndex + 1) % upper.boundaryMm.length].positionMm
    const wetPockets = shore.flatMap(({ segment: [a, b], elevation }, i) => {
      const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
      const slots = Math.max(1, Math.ceil(length / (1300 * growth)))
      return Array.from({ length: slots }, (_, j) => {
        const key = `bank/${i}/${j}`, f = (j + .24 + .52 * unit(key + '/station')) / slots
        const depth = (370 + 560 * unit(key + '/depth') ** 1.6) * growth
        const normal = { x: dy / length, y: -dx / length }
        const p = { x: Math.round(a.x + dx * f + normal.x * depth), y: Math.round(a.y + dy * f + normal.y * depth) }
        const site = landSite(p)
        if (!site || site.sample.normal.z < .60 || site.owner.id.endsWith('trail-bench')) return
        const { owner, sample } = site, rise = (sample.zMm - elevation) / form.verticalScale
        if (rise < -185 || rise > 1440) return
        const wet = shoreDistance(p, 1150 * growth)
        if (wet < 140 * growth || wet >= 1150 * growth) return
        const behind = landSite({ x: p.x + normal.x * 460 * growth, y: p.y + normal.y * 460 * growth })
        const shelter = behind?.owner === owner ? smoothRange(20, 295, (behind.sample.zMm - sample.zMm) / form.verticalScale) : 0
        const { side, t } = form.bankCoordinates(p), angle = Math.atan2(dy, dx)
        const spray = buttresses.has(owner) ? 1.5 * smoothRange(1950, 450, distanceToSegment(p, lipStart, lipEnd) / growth) : 0
        const score = spray + 1.06 * smoothRange(.165, .019, Math.abs(t - form.fall)) + .34 * smoothRange(1220, 160, rise)
          + .29 * shelter + .31 * smoothRange(.63, .95, sample.normal.z) + .25 * unit(key + '/rank')
        return { p, owner, side, angle, key, score }
      }).filter(row => row !== undefined)
    }).sort((a, b) => b.score - a.score)
    const pockets: PointMm[] = []
    for (const side of [-1, 1] as const) {
      let dressed = 0
      for (const { p, owner, side: bank, angle, key } of wetPockets) {
        if (dressed >= (compact ? 4 : 6)) break
        if (bank !== side || pockets.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 1050 * growth)) continue
        const width = (445 + 390 * unit(key + '/spread')) * growth, depth = (170 + 165 * unit(key + '/thickness')) * growth
        const color = unit(key + '/moss') < .53 ? '#60704F' : '#465F49'
        const added = [1, .71].some(fit => {
          const narrow = form.tracedRiver ? .73 : 1
          const patch = groundCoverPatch(p, width * fit, depth * fit * narrow, input.seed, key, angle).filter((_, i) => i % 2 === 0)
          return (!buttresses.has(owner) || patch.every(q => distanceToSegment(q, lipStart, lipEnd) < 1800 * growth))
            && paintCover(owner, patch, color, form.tracedRiver ? .54 : .68, Math.round(112 * growth))
        })
        if (!added) continue
        pockets.push(p)
        dressed++
        for (const [i, offset] of [(-460 - 210 * unit(key + '/first')) * growth, (255 + 225 * unit(key + '/second')) * growth].entries()) {
          const q = { x: p.x + Math.cos(angle) * offset, y: p.y + Math.sin(angle) * offset }
          plant(q, 'stone', rubble, (i === 0 ? .36 + .30 * unit(key + '/block') : .24 + .21 * unit(key + '/chip')) * growth, key + '/stone/' + i)
        }
      }
    }
    // Loose mineral soil accumulates in actual hollows further back from the water.
    let talusPatches = 0
    for (const { p, key, wood } of candidates) {
      if (talusPatches >= (compact ? 3 : 6)) break
      const { t, side } = form.bankCoordinates(p)
      if (wood > .69 || t < form.fall - .075 || shoreDistance(p, 1450 * growth) < 1250 * growth) continue
      const site = landSite(p)
      if (!site || site.sample.normal.z < .72 || site.owner.id !== (side === -1 ? 'terrain-low' : 'terrain-east-bank')) continue
      const reach = 435 * growth
      const rim = [{ x: p.x + reach, y: p.y }, { x: p.x - reach, y: p.y }, { x: p.x, y: p.y + reach }, { x: p.x, y: p.y - reach }]
        .map(landSite)
      if (rim.some(q => q?.owner !== site.owner)) continue
      const hollow = rim.reduce((sum, q) => sum + q!.sample.zMm - site.sample.zMm, 0) / rim.length
      if (hollow < 16 * form.verticalScale) continue
      const angle = (unit(key + '/talus bearing') - .5) * Math.PI * 2, width = (430 + 540 * unit(key + '/talus spread')) * growth
      const patch = groundCoverPatch(p, width, width * .56, input.seed, key + '/talus ground', angle).filter((_, i) => i % 2 === 0)
      if (!paintCover(site.owner, patch, '#B1A18A', .46, Math.round(155 * growth), true)) continue
      talusPatches++
      plant(p, 'stone', rubble, (.41 + .27 * unit(key + '/talus block')) * growth, key + '/talus')
    }
  }

  // Short rock trains align with each cliff toe. The unadorned recipe keeps its original placement.
  if (form.river && !detailedCanyon) for (const side of [-1, 1] as const) for (let i = 0; i < 20; i++) {
    const key = 'talus/' + (side < 0 ? 'west' : 'east') + '/' + i
    const v = .016 + .935 * unit(key + '/station'), rim = form.rims(side, v)
    const toe = i % 3 ? rim.lower : rim.upper
    const y = toe + .014 + .040 * unit(key + '/toe')
    const p = form.bankPoint(side, v, y), size = .49 + .53 * unit(key + '/mass')
    if (!plant(p, 'stone', rubble, size * growth, key)) continue
    for (let j = 0; j < 2; j++) {
      const part = key + '/offcut/' + j
      const q = form.bankPoint(side, Math.max(.006, Math.min(.985, v + (.018 + .022 * unit(part)) * (j ? -1 : 1))), y + .006 + .012 * unit(part + '/depth'))
      plant(q, j ? 'grass' : 'stone', j ? lowPlants : rubble, (.31 + .29 * unit(part + '/angle')) * growth, part)
    }
  }
  for (const { p, key } of groves) {
    const owner = landSite(p)?.owner
    if (!owner?.surfaceStyle) continue
    const at = form.local(p), downstream = form.world(at.u, at.t + .1), across = form.world(at.u + .1, at.t)
    const angle = Math.atan2(downstream.y - p.y, downstream.x - p.x) + .32 * (unit(key + '/soil bearing') - .5)
    for (const [i, center] of [p, { x: p.x - (across.x - p.x) * .31, y: p.y - (across.y - p.y) * .31 }].entries()) {
      const radiusMm = (i === 0 ? 1870 : 1160) * growth
      for (const fit of [1, .71]) {
        const patch = groundCoverPatch(center, radiusMm * fit, radiusMm * fit * .76, input.seed, key + '/grove ground/' + i, angle)
          .filter((_, index) => index % 2 === 0)
        if (paintCover(owner, patch, i === 0 ? '#3F5145' : '#82905C', i === 0 ? .86 : .69, Math.round(210 * growth))) break
      }
    }
  }
  if (!detailedCanyon) for (const [i, { p, wood }] of candidates.entries()) {
    const owner = dryArea(query.rootAt(p)), key = 'cover/' + i
    if (!owner || (coverCounts.get(owner) ?? 0) >= (compact ? 2 : 3) || owner.id.endsWith('trail-bench') || unit(key) > .48) continue
    const rocky = wood < .40, angle = unit(key + '/direction') * Math.PI * 2
    const patch = groundCoverPatch(p, scale * (580 + 1020 * unit(key + '/width')), scale * (310 + 590 * unit(key + '/depth')), input.seed, key, angle).filter((_, k) => k % 2 === 0)
    if (!fitsBudget(footprints.length, patchEdges + patch.length)) continue
    if (!polygonInside(patch, terrainPoints(owner)) || blocked.some(clear => polygonDistance(patch, clear) < 25)) continue
    const paint = inlandPaint(scene, rocky ? 'rockDry' : 'grass', rocky ? '#AA9A89' : '#77805A').base
    paint.opacity = rocky ? .45 : .68
    const index = coverCounts.get(owner) ?? 0
    owner.surfaceStyle!.overlays.push({ id: owner.id + '-cover-' + index, boundaryMm: patch, paint, blendWidthMm: Math.round(250 * scale), renderOrder: index })
    patchEdges += patch.length
    coverCounts.set(owner, index + 1)
  }
  // Use the same coherent field inside a drawn grove. The fixed crown extent can extend over the inferred forest edge.
  for (const [i, { p, wood }] of candidates.entries()) {
    if (wood < .37 || wood > .83 || count.shrub + count.grass >= Math.round((detailedCanyon ? 19 : form.river ? 31 : 48) * reach)) continue
    if (detailedCanyon && !groves.some(grove => Math.hypot(grove.p.x - p.x, grove.p.y - p.y) < 3800 * growth)) continue
    const key = 'margin/' + i, shrub = unit(key + '/habit') < .43
    plant(p, shrub ? 'shrub' : 'grass', shrub ? shrubs : lowPlants, (.48 + .37 * unit(key + '/scale')) * growth, key)
  }
  if (!form.river) for (const [i, { p, wood }] of candidates.entries()) {
    if (count.stone >= 12 || wood > .58 || !pointInPolygon(p, terrainPoints(scene.terrainAreas['terrain-high']))) continue
    plant(p, 'stone', rubble, (.44 + .62 * unit('meadow stone/' + i)) * growth, 'outcrop/' + i)
  }
  if (detailedCanyon) meter.charge({ fieldEvaluations: supportSamples, intersectionPairs: shorePairs })
}
