import { z } from 'zod'
import { effectiveEditLocked } from '../commands/layers.js'
import type { CompositionContent } from '../model/appearance.js'
import type { SceneDocument } from '../model/scene.js'
import type { PreparationContext } from '../ports/runtime.js'
import { id } from '../validation/primitives.js'
import { canonicalJson, cloneJson } from '../validation/json.js'
import { canReplaceInstanceFloor, copiedMapAnchor, copiedMapId, copyMap, discardInstanceFloor, mapFloorDigest } from './copy-map.js'
import { floorContainsPoint } from './links.js'
import { instanceBasisVersion, mapBasisFloors, mapEndpointSchema, mapNameSchema, validateMapLayout, type MapBasisVersion, type MapEndpoint, type MapInstance, type MapLayout, type MapLink } from './map-layout.js'
import { initialMapLayout } from './map-commands.js'

export const mapBasisCommandSchemas = [
  z.object({ type: z.literal('publishMapBasis'), id, versionId: id, name: mapNameSchema, sourcePlaceId: id }).strict(),
  z.object({ type: z.literal('assignMapBasis'), id, name: mapNameSchema, basisId: id, versionId: id, arrivalLevel: id, departure: mapEndpointSchema.optional() }).strict(),
  z.object({ type: z.literal('openMapInstance'), id }).strict(),
  z.object({ type: z.literal('syncMapInstances'), basisId: id, versionId: id, ids: z.array(id).min(1).max(64), keepLocal: z.boolean() }).strict(),
] as const
export type MapBasisCommand = z.infer<typeof mapBasisCommandSchemas[number]>
const kinds = new Set<string>(mapBasisCommandSchemas.map(schema => schema.shape.type.value))
export const isMapBasisCommand = (command: { type: string }): command is MapBasisCommand => kinds.has(command.type)

function mappedEndpoint(endpoint: MapEndpoint, floorId: string): MapEndpoint {
  return { ...endpoint, floorId, ...(endpoint.anchor ? { anchor: { ...endpoint.anchor, id: copiedMapAnchor(endpoint.floorId, endpoint.anchor.id, floorId) } } : {}) }
}

function internalLinks(layout: MapLayout, scene: SceneDocument, floors: ReadonlySet<string>): MapLink[] {
  const links = Object.values(layout.links).filter(link => floors.has(link.from.floorId) && floors.has(link.to.floorId))
  for (const floorId of floors) for (const link of scene.floors[floorId].links ?? []) {
    if (floors.has(link.targetFloorId)) links.push({
      id: copiedMapId(floorId, link.id), name: link.name, direction: 'both',
      from: { floorId, pointMm: link.fromMm }, to: { floorId: link.targetFloorId, pointMm: link.toMm },
    })
  }
  return links
}

function publish(content: CompositionContent, layout: MapLayout, command: Extract<MapBasisCommand, { type: 'publishMapBasis' }>, runtime: PreparationContext): number {
  const scene = content.document, place = Object.hasOwn(layout.places, command.sourcePlaceId) ? layout.places[command.sourcePlaceId] : undefined
  if (!place) throw new Error('请先把图编入一个地点，再保存为基准图。')
  const bases = layout.bases ??= {}
  const old = Object.hasOwn(bases, command.id) ? bases[command.id] : undefined
  if (old && (old.sourcePlaceId !== place.id || old.versions.some(version => version.id === command.versionId)))
    throw new Error('基准新版须从原编排地点发布并使用新版本身份。')
  if (old?.versions.length === 32) throw new Error('此基准已达版本容量。可以另存为新基准。')
  const savedLevels = Object.values(bases).flatMap(base => base.versions.flatMap(version => version.levels))
  let cost = 1
  const levels = place.levels.map(({ floorId: sourceFloorId, offsetMm }) => {
    const digest = mapFloorDigest(content, sourceFloorId)
    const matching = savedLevels.find(row => row.sourceFloorId === sourceFloorId && row.digest === digest)
    const floorId = matching?.floorId ?? runtime.ids.nextId()
    if (!matching) {
      cost += copyMap(content, { type: 'copyMap', floorId: sourceFloorId, newFloorId: floorId, name: scene.floors[sourceFloorId].name }, runtime, true).cost
      scene.floors[floorId].environment ??= cloneJson(scene.visual.base.base.environment)
    }
    return { sourceFloorId, floorId, offsetMm, digest }
  })
  const lookup = new Map(levels.map(row => [row.sourceFloorId, row.floorId]))
  const links = internalLinks(layout, scene, new Set(lookup.keys())).map(link => ({
    ...link, from: mappedEndpoint(link.from, lookup.get(link.from.floorId)!), to: mappedEndpoint(link.to, lookup.get(link.to.floorId)!),
  }))
  const version = { id: command.versionId, levels, links }
  bases[command.id] = { id: command.id, name: command.name, sourcePlaceId: place.id, versions: [...(old?.versions ?? []), version] }
  return cost + links.length
}

function requireInstance(layout: MapLayout, id: string): MapInstance {
  const row = layout.instances && Object.hasOwn(layout.instances, id) ? layout.instances[id] : undefined
  if (!row) throw new Error('这个地点实例已不存在。')
  return row
}

function copyLevel(content: CompositionContent, level: MapBasisVersion['levels'][number], runtime: PreparationContext) {
  const floorId = runtime.ids.nextId()
  const { cost } = copyMap(content, { type: 'copyMap', floorId: level.floorId, newFloorId: floorId, name: content.document.floors[level.floorId].name }, runtime, true)
  return { cost, level: { floorId, offsetMm: { ...level.offsetMm } },
    reference: { floorId, basisFloorId: level.floorId, baselineDigest: mapFloorDigest(content, floorId) } }
}

function resolveInstanceLink(instance: MapInstance, version: MapBasisVersion, link: MapLink): MapLink | undefined {
  const from = version.levels.find(level => level.floorId === link.from.floorId)
  const to = version.levels.find(level => level.floorId === link.to.floorId)
  const fromCopy = from && instance.levels?.[from.sourceFloorId], toCopy = to && instance.levels?.[to.sourceFloorId]
  if (!fromCopy || !toCopy || fromCopy.basisFloorId !== from.floorId || toCopy.basisFloorId !== to.floorId) return
  const id = copiedMapId(instance.id, link.id)
  return { ...link, id, from: mappedEndpoint(link.from, fromCopy.floorId), to: mappedEndpoint(link.to, toCopy.floorId) }
}

function open(content: CompositionContent, layout: MapLayout, instance: MapInstance, runtime: PreparationContext): number {
  if (instance.levels) return 0
  const scene = content.document, version = instanceBasisVersion({ ...scene, mapLayout: layout }, instance)
  if (!version) throw new Error('基准版本已不存在。')
  let cost = 1
  const orderedLevels = version.levels.map(level => {
    const copied = copyLevel(content, level, runtime)
    cost += copied.cost
    return { ...copied, key: level.sourceFloorId }
  })
  instance.levels = Object.fromEntries(orderedLevels.map(level => [level.key, level.reference]))
  layout.places[instance.id] = { id: instance.id, name: instance.name, levels: orderedLevels.map(row => row.level) }
  for (const link of version.links) {
    const resolved = resolveInstanceLink(instance, version, link)
    if (!resolved || Object.hasOwn(layout.links, resolved.id)) throw new Error('新实例连接无法映射到专属楼层。')
    layout.links[resolved.id] = resolved
  }
  if (instance.departure) {
    const floorId = instance.levels[instance.arrivalLevel].floorId, bounds = scene.floors[floorId].boundsMm
    const id = copiedMapId(instance.id, 'entrance')
    if (Object.hasOwn(layout.links, id)) throw new Error('实例入口与已有连接身份重复。')
    layout.links[id] = { id, name: instance.name, direction: 'both', from: instance.departure, to: { floorId,
      pointMm: { x: bounds.x + Math.floor(bounds.width / 2), y: bounds.y + Math.floor(bounds.height / 2) } } }
    delete instance.departure
    cost++
  }
  return cost + version.links.length
}

const same = (left: unknown, right: unknown) => canonicalJson(left ?? null) === canonicalJson(right ?? null)

function replaceUnanchoredEndpoints(scene: SceneDocument, layout: MapLayout, oldId: string, publishedId: string): ((floorId: string) => void) | undefined {
  const endpoints = [
    ...Object.values(layout.links).flatMap(link => [link.from, link.to]),
    ...Object.values(layout.instances ?? {}).flatMap(row => row.departure ?? []),
  ].filter(endpoint => endpoint.floorId === oldId)
  if (endpoints.some(endpoint => endpoint.anchor || !floorContainsPoint(scene.floors[publishedId], endpoint.pointMm))) return
  return floorId => {
    for (const endpoint of endpoints) endpoint.floorId = floorId
    for (const route of Object.values(layout.draftRoutes)) {
      if (route.fromFloorId === oldId) route.fromFloorId = floorId
      if (route.toFloorId === oldId) route.toFloorId = floorId
    }
    if (layout.entryFloorId === oldId) layout.entryFloorId = floorId
  }
}

function syncOpenedInstance(content: CompositionContent, layout: MapLayout, instance: MapInstance, previous: MapBasisVersion,
  version: MapBasisVersion, keepLocal: boolean, runtime: PreparationContext): number {
  const place = layout.places[instance.id], levels = instance.levels!
  const conflict = (subject: string) => {
    if (!keepLocal) throw new Error(`「${place.name}」的${subject}涉及实例布置或入口。请复核，或选择保留有冲突的布置。`)
  }
  const oldOrder = previous.levels.map(level => levels[level.sourceFloorId]?.floorId)
  const followsOrder = same(place.levels.map(level => level.floorId), oldOrder)
  const oldLevels = new Map(previous.levels.map(level => [level.sourceFloorId, level]))
  const oldLinks = new Map(previous.links.map(link => {
    const id = copiedMapId(instance.id, link.id)
    return [link.id, { expected: resolveInstanceLink(instance, previous, link), live: layout.links[id] && cloneJson(layout.links[id]) }]
  }))
  const newLevelIds = new Set(version.levels.map(level => level.sourceFloorId))
  for (const key of oldLevels.keys()) if (!newLevelIds.has(key)) conflict('已移除楼层')
  let cost = 0
  for (const level of version.levels) {
    const key = level.sourceFloorId, prior = levels[key]
    if (!prior) {
      const copied = copyLevel(content, level, runtime)
      levels[key] = copied.reference; place.levels.push(copied.level); cost += copied.cost
      continue
    }
    const live = place.levels.find(item => item.floorId === prior.floorId)!
    const offset = same(live.offsetMm, oldLevels.get(key)?.offsetMm) ? level.offsetMm : live.offsetMm
    if (prior.basisFloorId === level.floorId) { live.offsetMm = { ...offset }; continue }
    const rewire = replaceUnanchoredEndpoints(content.document, layout, prior.floorId, level.floorId)
    if (!rewire || !prior.baselineDigest || mapFloorDigest(content, prior.floorId) !== prior.baselineDigest
      || !canReplaceInstanceFloor(content.document, prior.floorId)) {
      conflict(content.document.floors[prior.floorId].name)
      continue
    }
    const copied = copyLevel(content, level, runtime)
    rewire(copied.level.floorId)
    cost += copied.cost + discardInstanceFloor(content, prior.floorId)
    live.floorId = copied.level.floorId; live.offsetMm = { ...offset }; levels[key] = copied.reference
  }
  if (followsOrder) {
    const order = new Map(version.levels.map((level, i) => [levels[level.sourceFloorId].floorId, i]))
    place.levels.sort((a, b) => (order.get(a.floorId) ?? order.size) - (order.get(b.floorId) ?? order.size))
  }
  const targets = new Map(version.links.map(link => [link.id, link]))
  for (const key of new Set([...oldLinks.keys(), ...targets.keys()])) {
    const id = copiedMapId(instance.id, key), old = oldLinks.get(key), target = targets.get(key)
    const next = target && resolveInstanceLink(instance, version, target)
    const current = Object.hasOwn(layout.links, id) ? layout.links[id] : undefined
    if (same(current, next) || old?.expected && !old.live) continue // A locally removed link stays removed.
    if (target && !next || !same(old?.expected, old?.live) || !old && current
      || current && [current.from, current.to].some(row => row.anchor && effectiveEditLocked(content.document, row.anchor.id))) {
      conflict('内部连接')
      continue
    }
    if (next) layout.links[id] = next
    else delete layout.links[id]
    cost++
  }
  return cost
}

function sync(content: CompositionContent, layout: MapLayout, command: Extract<MapBasisCommand, { type: 'syncMapInstances' }>, runtime: PreparationContext): number {
  const scene = content.document, version = layout.bases?.[command.basisId]?.versions.find(row => row.id === command.versionId)
  if (!version || new Set(command.ids).size !== command.ids.length) throw new Error('同步须选择一个存在的版本和互不重复的实例。')
  let cost = 0
  for (const id of command.ids) {
    const instance = requireInstance(layout, id)
    if (instance.basisId !== command.basisId) throw new Error('请选择同一基准的实例。')
    if (instance.versionId === version.id) continue
    const previous = instanceBasisVersion({ ...scene, mapLayout: layout }, instance)
    if (!previous || !version.levels.some(level => level.sourceFloorId === instance.arrivalLevel)) throw new Error('新版已移除入口楼层，请先重新指定入口。')
    if (instance.levels) cost += syncOpenedInstance(content, layout, instance, previous, version, command.keepLocal, runtime)
    instance.versionId = version.id
    cost++
  }
  return cost
}

export function applyMapBasisCommand(content: CompositionContent, command: MapBasisCommand, runtime: PreparationContext): number {
  const scene = content.document
  if (scene.mapMode !== 'scene') throw new Error('请在场景工程中使用地图基准。')
  const layout: MapLayout = cloneJson(scene.mapLayout ?? initialMapLayout(scene))
  let cost: number
  switch (command.type) {
    case 'publishMapBasis':
      cost = publish(content, layout, command, runtime)
      break
    case 'assignMapBasis': {
      const instances = layout.instances ??= {}
      if (Object.hasOwn(instances, command.id) || Object.hasOwn(layout.places, command.id)) throw new Error('地点实例须使用独立身份。')
      if (command.departure?.anchor && effectiveEditLocked(scene, command.departure.anchor.id)) throw new Error('请先解锁要绑定的入口物件。')
      const { type: _type, ...instance } = command
      instances[instance.id] = cloneJson(instance)
      cost = 1
      break
    }
    case 'openMapInstance':
      cost = open(content, layout, requireInstance(layout, command.id), runtime)
      break
    case 'syncMapInstances':
      cost = sync(content, layout, command, runtime)
      break
  }
  const issues = validateMapLayout({ ...scene, mapLayout: layout })
  if (issues.length) throw new Error(issues.map(issue => issue.message).join('；'))
  scene.mapLayout = layout
  return cost
}

export function assertPublishedMapsUnchanged(before: Pick<CompositionContent, 'document' | 'appearance'>, after: Pick<CompositionContent, 'document' | 'appearance'>) {
  const published = mapBasisFloors(before.document)
  for (const id of published) if (!after.document.floors[id] || mapFloorDigest(before, id) !== mapFloorDigest(after, id)) {
    throw new Error('已发布基准图是固定版本。请编辑它的原地点，再发布新版。')
  }
}
