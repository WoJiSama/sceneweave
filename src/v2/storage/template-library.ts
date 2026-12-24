import { Dexie } from 'dexie'
import type { Table } from 'dexie'
import { Inflate, strFromU8, strToU8, zipSync } from 'fflate'
import type { Zippable } from 'fflate'
import { z } from 'zod'
import {
  assertSafeJsonKeys, clampOpeningOnWall, crc32, createWorldIdAllocator, DEFAULT_WALL_HEIGHT_MM,
  DEFAULT_WALL_STYLE, DEFAULT_WALL_THICKNESS_MM, distancePointToSegmentMm, inspectImageBytes, pointInPolygonMm,
  frontageSchema, propSchema, roofSchema, sha256Bytes, wallLengthMm, worldEntityIds, WorldStore,
} from '@sceneweave/core'
import type {
  BatchEntityRef, EmbeddedAssetV2, Id, ImageHeader, LightV2, NoteV2, OpeningV2, PointMm, PropV2, RoofSpecV2,
  RoomV2, WallV2, WorldDocumentV2,
} from '@sceneweave/core'

type LocalEntity<T> = Omit<T, 'id' | 'floorId' | 'roomId' | 'layerId'>
type TemplateRoom = Pick<RoomV2, 'name' | 'purpose' | 'polygonMm' | 'floorMaterial' | 'floorTextureAssetId' | 'visibility' | 'packId'> & {
  wallStyle: WallV2['style']
  wallThicknessMm: number
  wallHeightMm: number
  roof?: RoofSpecV2
  frontage?: Omit<NonNullable<RoomV2['frontage']>, 'roof' | 'wallStyle'>
}
type TemplateOpening = Omit<OpeningV2, 'id' | 'wallId' | 'centerOffsetMm'> & {
  edgeIndex: number
  /** Distance along the polygon edge to the center of the opening. */
  offsetFromEdgeStartMm: number
}

interface TemplateContents {
  props: LocalEntity<PropV2>[]
  lights: LocalEntity<LightV2>[]
  notes: LocalEntity<NoteV2>[]
}

type TemplateData = TemplateContents & {
  name: string
  tags: string[]
  footprintMm: { width: number; height: number }
  assets: Record<Id, EmbeddedAssetV2>
} & ({ kind: 'group' } | { kind: 'room'; room: TemplateRoom; openings: TemplateOpening[] })

export type TemplateItemV2 = TemplateData & { id: Id; createdAt: number; updatedAt: number }
export type QuarterTurns = 0 | 1 | 2 | 3

type SaveTemplateInput = TemplateData & { id?: Id; createdAt?: number }
type EmbeddedBinary = EmbeddedAssetV2 & { dataUrl: string }
type Segment = Pick<WallV2, 'startMm' | 'endMm'>

const manifestEntry = 'templates.json'
const maxArchiveBytes = 128 * 1024 * 1024
const archiveChunkBytes = 16 * 1024
const mimeExtensions = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'model/gltf-binary': 'glb',
} as const satisfies Record<EmbeddedAssetV2['mimeType'], string>
const forbiddenNames = new Set(['__proto__', 'constructor', 'prototype'])

function isAssetEntry(name: string): boolean {
  const match = /^assets\/([a-z0-9_-]+)\.(?:png|jpg|webp|glb)$/i.exec(name)
  return match !== null && match[0] === name && !forbiddenNames.has(match[1].toLowerCase())
}

const idSchema = propSchema.shape.id
const nameSchema = z.string().min(1)
const mm = z.number().int()
const pointSchema = propSchema.shape.positionMm.strict()
const visibility = propSchema.shape.visibility
const assetFields = z.strictObject({
  id: idSchema, mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'model/gltf-binary']),
  pixelWidth: mm.positive().optional(), pixelHeight: mm.positive().optional(),
})
const embeddedAssetSchema = assetFields.extend({ dataUrl: z.string() })
const archivedAssetSchema = assetFields.extend({ archiveEntry: z.string().refine(isAssetEntry, 'Unsafe template archive asset path') })
const localPositionFields = { positionMm: pointSchema, visibility }
const localPropSchema = z.object(propSchema.shape).omit({ id: true, floorId: true, roomId: true, publicBackdrop: true }).extend({
  // User layers belong to the destination project. Prop-local sightlines stay with the prop.
  layerId: z.never().optional(), positionMm: pointSchema, sizeMm: propSchema.shape.sizeMm.strict(),
}).strict()
const localLightSchema = z.strictObject({
  ...localPositionFields, elevationMm: mm, color: z.string(), radiusMm: mm.nonnegative(),
  intensity: z.number().nonnegative(), flicker: z.number().nonnegative().optional(),
})
const localNoteSchema = z.strictObject({
  ...localPositionFields, text: z.string(), title: z.string().optional(), kind: z.enum(['note', 'clue', 'label']),
})
const templateRoomSchema = z.strictObject({
  name: z.string(), purpose: z.string(), polygonMm: z.array(pointSchema).min(3),
  floorMaterial: z.enum([
    'wood-floor', 'stone-floor', 'basalt-floor', 'dirt-floor', 'ground-grass', 'ground-moss',
    'ground-loam', 'ground-gravel', 'ground-rock', 'water-stream', 'path-gravel', 'path-cobble', 'bridge-timber',
  ]),
  floorTextureAssetId: idSchema.optional(), visibility, packId: propSchema.shape.packId,
  wallStyle: z.enum(['tavern-masonry', 'timber-cabin', 'ruins-stone', 'plaster-timber']),
  wallThicknessMm: mm.positive(), wallHeightMm: mm.positive(),
  roof: roofSchema.extend({ chimneyPositionMm: pointSchema.optional() }).strict().optional(),
  frontage: frontageSchema.omit({ roof: true, wallStyle: true }).optional(),
})
const templateOpeningSchema = z.strictObject({
  edgeIndex: mm.nonnegative(), offsetFromEdgeStartMm: z.number().nonnegative(), kind: z.enum(['door', 'window']),
  widthMm: mm.positive(), sillMm: mm.nonnegative(), heightMm: mm.positive(), state: z.enum(['open', 'closed']),
  locked: z.boolean(), secret: z.boolean(), revealed: z.boolean(),
})

function itemSchema<T extends z.ZodType>(asset: T) {
  const fields = {
    id: idSchema, name: nameSchema, tags: z.array(z.string()),
    footprintMm: z.strictObject({ width: mm.nonnegative(), height: mm.nonnegative() }),
    props: z.array(localPropSchema), lights: z.array(localLightSchema), notes: z.array(localNoteSchema),
    createdAt: mm.nonnegative(), updatedAt: mm.nonnegative(), assets: z.record(idSchema, asset),
  }
  return z.discriminatedUnion('kind', [
    z.strictObject({ ...fields, kind: z.literal('group') }),
    z.strictObject({ ...fields, kind: z.literal('room'), room: templateRoomSchema, openings: z.array(templateOpeningSchema) }),
  ]).superRefine((item, ctx) => {
    if (item.kind !== 'room') return
    const edges = polygonEdges(item.room.polygonMm)
    item.openings.forEach(({ edgeIndex, offsetFromEdgeStartMm }, index) => {
      if (!edges[edgeIndex] || offsetFromEdgeStartMm > wallLengthMm(edges[edgeIndex]) + 1e-6) {
        ctx.addIssue({ code: 'custom', path: ['openings', index], message: 'Opening must be on its room edge' })
      }
    })
  })
}

const embeddedItemSchema = itemSchema(embeddedAssetSchema)
const archivedManifestSchema = z.strictObject({
  format: z.literal('sceneweave-template-library'), schemaVersion: z.literal(2), items: z.array(itemSchema(archivedAssetSchema)),
})

function assertArchiveSize(size: number): void {
  if (size > maxArchiveBytes) throw new Error('Template library archive exceeds the 128 MiB uncompressed limit')
}

function decodeBinary({ mimeType, dataUrl }: EmbeddedBinary): Uint8Array {
  const prefix = `data:${mimeType};base64,`
  if (!dataUrl.startsWith(prefix)) throw new Error('Expected an embedded base64 data URL matching the template asset MIME type')
  const base64 = dataUrl.slice(prefix.length)
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const size = base64.length / 4 * 3 - padding
  if (!base64.length || base64.length % 4) throw new Error('Invalid embedded asset base64')
  assertArchiveSize(size)
  if (/[^A-Za-z0-9+/]/.test(base64.slice(0, base64.length - padding))) throw new Error('Invalid embedded asset base64')
  const bytes = new Uint8Array(size)
  // Decode complete base64 quartets without a second full-size binary string.
  let written = 0
  for (let offset = 0; offset < base64.length; offset += archiveChunkBytes) {
    const chunk = atob(base64.slice(offset, offset + archiveChunkBytes))
    for (let i = 0; i < chunk.length; i++) bytes[written++] = chunk.charCodeAt(i)
  }
  return bytes
}

function dataUrlFromBytes(mimeType: EmbeddedAssetV2['mimeType'], bytes: Uint8Array): string {
  const chunks = [`data:${mimeType};base64,`]
  const chunkLength = 12 * 1024 // Only the last chunk can need padding.
  for (let offset = 0; offset < bytes.length; offset += chunkLength) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkLength))))
  }
  return chunks.join('')
}

function inspectBinary(mimeType: EmbeddedAssetV2['mimeType'], bytes: Uint8Array): ImageHeader | undefined {
  if (mimeType === 'model/gltf-binary') {
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes.length < 12 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2
      || header.getUint32(8, true) !== bytes.length) throw new Error('Invalid GLB 2.0 header or length')
    return undefined
  }
  const image = inspectImageBytes(bytes, false)
  if (image.mimeType !== mimeType) throw new Error('Image bytes do not match the template asset MIME type')
  return image
}

function verifyDimensions(asset: EmbeddedAssetV2, image: ImageHeader | undefined): void {
  if (image && ((asset.pixelWidth !== undefined && asset.pixelWidth !== image.width)
    || (asset.pixelHeight !== undefined && asset.pixelHeight !== image.height))) {
    throw new Error('Template asset dimensions do not match the image bytes')
  }
}

function readBinary(asset: EmbeddedBinary): Uint8Array {
  const bytes = decodeBinary(asset)
  verifyDimensions(asset, inspectBinary(asset.mimeType, bytes))
  return bytes
}

function* assetReferences(props: TemplateContents['props'], floorTextureAssetId?: Id) {
  if (floorTextureAssetId !== undefined) yield { id: floorTextureAssetId, model: false }
  for (const prop of props) {
    if (prop.textureAssetId !== undefined) yield { id: prop.textureAssetId, model: false }
    if (prop.sideTextureAssetId !== undefined) yield { id: prop.sideTextureAssetId, model: false }
    if (prop.modelAssetId !== undefined) yield { id: prop.modelAssetId, model: true }
    for (const pose of prop.token?.appearance?.poses ?? []) {
      yield { id: pose.modelAssetId, model: true }
      yield { id: pose.textureAssetId, model: false }
    }
  }
}

function checkAssetReferences(props: TemplateContents['props'], assets: Record<Id, EmbeddedAssetV2>, floorTextureAssetId?: Id): void {
  const used = new Set<Id>()
  for (const { id, model } of assetReferences(props, floorTextureAssetId)) {
    if (!Object.hasOwn(assets, id)) throw new Error(`Missing referenced template asset: ${id}`)
    const asset = assets[id]
    if (asset.id !== id || (asset.mimeType === 'model/gltf-binary') !== model) throw new Error(`Invalid template asset reference: ${id}`)
    used.add(id)
  }
  if (used.size !== Object.keys(assets).length) throw new Error('Template contains unreferenced assets')
}

function checkItemAssetReferences(item: TemplateItemV2): void {
  checkAssetReferences(item.props, item.assets, item.kind === 'room' ? item.room.floorTextureAssetId : undefined)
}

function parseItem(value: unknown): TemplateItemV2 {
  assertSafeJsonKeys(value)
  const item = embeddedItemSchema.parse(value)
  checkItemAssetReferences(item)
  for (const asset of Object.values(item.assets)) readBinary(asset)
  return item
}

function collectAssets(doc: WorldDocumentV2, props: TemplateContents['props'], floorTextureAssetId?: Id): TemplateData['assets'] {
  const ids = new Set(Array.from(assetReferences(props, floorTextureAssetId), ref => ref.id))
  const assets = Object.fromEntries(Array.from(ids, id => {
    if (!Object.hasOwn(doc.assets, id)) throw new Error(`Missing referenced template asset: ${id}`)
    const raw = doc.assets[id]
    assertSafeJsonKeys(raw)
    const asset = embeddedAssetSchema.parse(raw)
    readBinary(asset)
    return [id, asset]
  }))
  assertSafeJsonKeys(assets)
  checkAssetReferences(props, assets, floorTextureAssetId)
  return assets
}

function polygonEdges(polygon: PointMm[]): Segment[] {
  return polygon.map((startMm, i) => ({ startMm, endMm: polygon[(i + 1) % polygon.length] }))
}

function pointAlong({ startMm, endMm }: Segment, offsetMm: number): PointMm {
  const t = offsetMm / wallLengthMm({ startMm, endMm })
  return { x: startMm.x + (endMm.x - startMm.x) * t, y: startMm.y + (endMm.y - startMm.y) * t }
}

function matchingSegment<T extends Segment>(source: Segment, point: PointMm, segments: readonly T[]) {
  const dx = source.endMm.x - source.startMm.x
  const dy = source.endMm.y - source.startMm.y
  const length = Math.hypot(dx, dy)
  // Mirror the shared-wall snap tolerance and angular alignment in core/topology.
  const minAlignment = Math.cos(5 * Math.PI / 180)
  let best: { segment: T; offsetMm: number; distMm: number } | undefined
  for (const segment of segments) {
    const alignment = Math.abs(dx * (segment.endMm.x - segment.startMm.x) + dy * (segment.endMm.y - segment.startMm.y))
      / (length * wallLengthMm(segment))
    if (!(alignment >= minAlignment)) continue
    const { distMm, offsetMm } = distancePointToSegmentMm(point, segment.startMm, segment.endMm)
    if (distMm <= 40 + 1e-6 && (!best || distMm < best.distMm)) best = { segment, offsetMm, distMm }
  }
  return best
}

function pointBounds(points: Iterable<PointMm>) {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const { x, y } of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, width: Math.ceil(maxX - minX), height: Math.ceil(maxY - minY) }
}

function* groupFootprintPoints({ props, lights, notes }: TemplateContents): Iterable<PointMm> {
  for (const { positionMm } of [...lights, ...notes]) yield positionMm
  for (const { positionMm: { x, y }, rotationDeg, sizeMm, scale = 1 } of props) {
    const angle = (rotationDeg % 360) * Math.PI / 180
    const cos = Math.abs(Math.cos(angle))
    const sin = Math.abs(Math.sin(angle))
    const a = cos < 1e-15 ? 0 : cos
    const b = sin < 1e-15 ? 0 : sin
    const halfWidth = scale / 2 * (a * sizeMm.width + b * sizeMm.depth)
    const halfHeight = scale / 2 * (b * sizeMm.width + a * sizeMm.depth)
    yield { x: x - halfWidth, y: y - halfHeight }
    yield { x: x + halfWidth, y: y + halfHeight }
  }
}

function relativePoint({ x, y }: PointMm, center: PointMm): PointMm {
  return { x: x - center.x, y: y - center.y }
}

type Occupant = Pick<PropV2, 'id' | 'floorId' | 'visibility' | 'positionMm' | 'roomId'> & { layerId?: Id }

function localContents(
  doc: WorldDocumentV2, center: PointMm, { props, lights, notes }: Pick<WorldDocumentV2, 'props' | 'lights' | 'notes'>,
): TemplateContents {
  const privateRooms = doc.rooms.filter(room => room.visibility === 'gm')
  function localize<T extends Occupant>({ id, floorId, roomId, layerId, ...entity }: T) {
    const privateOccupant = entity.visibility === 'gm' || privateRooms.some(room => room.id === roomId
      || (room.floorId === floorId && pointInPolygonMm(entity.positionMm, room.polygonMm)))
    return { ...entity, visibility: privateOccupant ? 'gm' : entity.visibility, positionMm: relativePoint(entity.positionMm, center) }
  }
  return {
    props: props.map(prop => localPropSchema.parse(localize(prop))),
    lights: lights.map(light => localLightSchema.parse(localize(light))),
    notes: notes.map(note => localNoteSchema.parse(localize(note))),
  }
}

export function extractGroupTemplate(
  doc: WorldDocumentV2, floorId: Id, refs: readonly BatchEntityRef[], name: string,
): Extract<TemplateData, { kind: 'group' }> {
  const selected = { prop: new Set<Id>(), light: new Set<Id>(), note: new Set<Id>() }
  for (const { kind, id } of refs) selected[kind].add(id)
  const props = doc.props.filter(prop => prop.floorId === floorId && selected.prop.has(prop.id))
  const lights = doc.lights.filter(light => light.floorId === floorId && selected.light.has(light.id))
  const notes = doc.notes.filter(note => note.floorId === floorId && selected.note.has(note.id))
  const entities = [...props, ...lights, ...notes]
  if (!entities.length) throw new Error('No selected props, lights or notes on the template floor')
  const sum = entities.reduce((total, { positionMm }) => ({ x: total.x + positionMm.x, y: total.y + positionMm.y }), { x: 0, y: 0 })
  const center = { x: Math.round(sum.x / entities.length), y: Math.round(sum.y / entities.length) }
  const content = localContents(doc, center, { props, lights, notes })
  const { width, height } = pointBounds(groupFootprintPoints(content))
  return {
    ...content, kind: 'group', name: nameSchema.parse(name), tags: [], footprintMm: { width, height },
    assets: collectAssets(doc, content.props),
  }
}

export function extractRoomTemplate(doc: WorldDocumentV2, roomId: Id, name?: string): Extract<TemplateData, { kind: 'room' }> {
  const source = doc.rooms.find(room => room.id === roomId)
  if (!source) throw new Error(`Unknown room: ${roomId}`)
  const { floorId, polygonMm, purpose, floorMaterial, visibility, floorTextureAssetId } = source
  const { minX, minY, width, height } = pointBounds(polygonMm)
  const center = { x: minX + Math.round(width / 2), y: minY + Math.round(height / 2) }
  const walls = doc.walls.filter(wall => wall.floorId === floorId && wall.roomIds.includes(roomId))
  const wall = walls.find(wall => wall.roomIds.length === 1) ?? walls[0]
  const buildings = doc.buildings.filter(building => building.floorId === floorId)
  const building = buildings.find(building => building.id === source.buildingId)
    ?? buildings.find(building => building.roomIds.includes(roomId))
  const roof = source.frontage ? { ...source.frontage.roof } : building && { ...building.roof }
  if (roof?.chimneyPositionMm) roof.chimneyPositionMm = relativePoint(roof.chimneyPositionMm, center)

  const edges = polygonEdges(polygonMm).map((segment, edgeIndex) => ({ ...segment, edgeIndex }))
  const openings = walls.flatMap(wall => wall.openings.map(({ id, wallId, centerOffsetMm, ...opening }) => {
    const match = matchingSegment(wall, pointAlong(wall, centerOffsetMm), edges)
    if (!match) throw new Error(`No room edge for opening: ${id}`)
    return { ...opening, edgeIndex: match.segment.edgeIndex, offsetFromEdgeStartMm: match.offsetMm }
  }))
  const insideRoom = (entity: Pick<Occupant, 'floorId' | 'roomId' | 'positionMm'>) => entity.floorId === floorId
    && (entity.roomId === roomId || pointInPolygonMm(entity.positionMm, polygonMm))
  const content = localContents(doc, center, {
    props: doc.props.filter(insideRoom), lights: doc.lights.filter(insideRoom), notes: doc.notes.filter(insideRoom),
  })
  return {
    ...content, kind: 'room', name: nameSchema.parse(name ?? source.name), tags: [], footprintMm: { width, height }, openings,
    room: {
      name: source.name, purpose, polygonMm: polygonMm.map(point => relativePoint(point, center)), floorMaterial, visibility,
      ...(source.packId !== undefined && { packId: source.packId }),
      wallStyle: source.frontage?.wallStyle ?? wall?.style ?? building?.wallStyle ?? DEFAULT_WALL_STYLE,
      ...(source.frontage && { frontage: { storeys: source.frontage.storeys, roofTone: source.frontage.roofTone,
        ...(source.frontage.facadeSeed !== undefined && { facadeSeed: source.frontage.facadeSeed }),
        ...(source.frontage.terrace && { terrace: source.frontage.terrace }) } }),
      wallThicknessMm: wall?.thicknessMm ?? DEFAULT_WALL_THICKNESS_MM, wallHeightMm: wall?.heightMm ?? DEFAULT_WALL_HEIGHT_MM,
      ...(floorTextureAssetId !== undefined && { floorTextureAssetId }), ...(roof && { roof }),
    },
    assets: collectAssets(doc, content.props, floorTextureAssetId),
  }
}

function rotatePoint({ x, y }: PointMm, turns: QuarterTurns): PointMm {
  switch (turns) {
    case 0: return { x, y }
    case 1: return { x: -y, y: x }
    case 2: return { x: -x, y: -y }
    case 3: return { x: y, y: -x }
  }
}

function sameBinary(existing: EmbeddedAssetV2, asset: EmbeddedAssetV2): boolean {
  if (!existing.dataUrl || !asset.dataUrl || existing.mimeType !== asset.mimeType) return false
  if (existing.dataUrl === asset.dataUrl) return true
  try {
    const a = decodeBinary({ ...existing, dataUrl: existing.dataUrl })
    const b = decodeBinary({ ...asset, dataUrl: asset.dataUrl })
    return a.length === b.length && a.every((byte, i) => byte === b[i])
  } catch {
    return false
  }
}

function embedAssets(draft: WorldStore, assets: TemplateData['assets']): Map<Id, Id> {
  const doc = draft.getSnapshot()
  const occupied = worldEntityIds(doc)
  const allocate = createWorldIdAllocator(doc, new Set(Object.keys(assets)))
  const ids = new Map<Id, Id>()
  for (const asset of Object.values(assets)) {
    const existing = Object.hasOwn(doc.assets, asset.id) ? doc.assets[asset.id] : undefined
    if (existing && sameBinary(existing, asset)) {
      ids.set(asset.id, asset.id)
      continue
    }
    const id = occupied.has(asset.id) ? allocate('asset') : asset.id
    if (!draft.upsertAsset({ ...asset, id })) throw new Error(`Could not embed template asset: ${asset.id}`)
    ids.set(asset.id, id)
  }
  return ids
}

function stampOpenings(draft: WorldStore, roomId: Id, polygon: PointMm[], openings: readonly TemplateOpening[]): void {
  const edges = polygonEdges(polygon)
  for (const { edgeIndex, offsetFromEdgeStartMm, revealed, ...opening } of openings) {
    const edge = edges[edgeIndex]
    const walls = draft.getSnapshot().walls.filter(wall => wall.roomIds.includes(roomId))
    const match = matchingSegment(edge, pointAlong(edge, offsetFromEdgeStartMm), walls)
    const placement = match && clampOpeningOnWall(match.segment, match.offsetMm, opening.widthMm)
    if (!match || !placement) throw new Error(`Could not place template ${opening.kind} on edge ${edgeIndex}`)
    const wallId = match.segment.id
    const id = draft.addOpening(wallId, { ...opening, ...placement })
    if (!id || (revealed && !draft.updateOpening(wallId, id, { revealed }))) {
      throw new Error(`Could not add template ${opening.kind} on edge ${edgeIndex}`)
    }
  }
}

export function stampTemplateOntoStore(
  store: WorldStore, template: TemplateItemV2, floorId: Id, targetCenterMm: PointMm, quarterTurns: QuarterTurns = 0,
): { ok: boolean; roomId?: Id; addedRefs: BatchEntityRef[]; error?: string } {
  let draft: WorldStore
  let roomId: Id | undefined
  const addedRefs: BatchEntityRef[] = []
  try {
    const item = parseItem(template)
    const center = pointSchema.parse(targetCenterMm)
    if (![0, 1, 2, 3].includes(quarterTurns)) throw new Error('Expected a rotation of 0, 1, 2 or 3 quarter turns')
    const before = store.getSnapshot()
    if (!before.floors.some(floor => floor.id === floorId)) throw new Error(`Unknown floor: ${floorId}`)
    draft = new WorldStore(before)
    const assetIds = embedAssets(draft, item.assets)
    const assetId = (id: Id | undefined) => id === undefined ? undefined : assetIds.get(id)
    const place = (point: PointMm): PointMm => {
      const { x, y } = rotatePoint(point, quarterTurns)
      return { x: center.x + x, y: center.y + y }
    }
    if (item.kind === 'room') {
      const { roof, frontage, polygonMm, floorTextureAssetId, ...room } = item.room
      const polygon = polygonMm.map(place)
      const added = draft.addRoom({ ...room, floorId, polygonMm: polygon, floorTextureAssetId: assetId(floorTextureAssetId) })
      if (!added) throw new Error('Could not add template room')
      roomId = added.roomId
      const building = draft.getSnapshot().buildings.find(building => building.id === added.buildingId)
      if (frontage && !roof) throw new Error('Expected a roof for this street unit')
      if (roof && building && (frontage || building.roomIds.length === 1)) {
        const { ridgeAxis, chimneyPositionMm, ...spec } = roof
        const placed: RoofSpecV2 = {
          ...spec, ridgeAxis: quarterTurns % 2 && ridgeAxis !== 'auto' ? (ridgeAxis === 'x' ? 'y' : 'x') : ridgeAxis,
          ...(chimneyPositionMm && { chimneyPositionMm: place(chimneyPositionMm) }),
        }
        if (frontage) {
          if (!draft.updateRoomFrontage(roomId, { ...frontage, wallStyle: room.wallStyle, roof: placed })) {
            throw new Error('Could not place the street unit')
          }
        } else draft.updateBuildingRoof(added.buildingId, placed)
      }
      stampOpenings(draft, roomId, polygon, item.openings)
    }

    const roomRef = roomId === undefined ? {} : { roomId }
    const addRef = (kind: BatchEntityRef['kind'], id: Id | null) => {
      if (!id) throw new Error(`Could not add template ${kind}`)
      addedRefs.push({ kind, id })
    }
    for (const prop of item.props) {
      const appearance = prop.token?.appearance
      const token = appearance ? { ...prop.token!, appearance: { ...appearance, poses: appearance.poses.map(pose => ({
        ...pose, modelAssetId: assetId(pose.modelAssetId)!, textureAssetId: assetId(pose.textureAssetId)!,
      })) } } : prop.token
      addRef('prop', draft.addProp({
        ...prop, ...roomRef, floorId, positionMm: place(prop.positionMm), rotationDeg: (prop.rotationDeg + quarterTurns * 90) % 360,
        modelAssetId: assetId(prop.modelAssetId), textureAssetId: assetId(prop.textureAssetId), sideTextureAssetId: assetId(prop.sideTextureAssetId),
        ...(token && { token }),
      }))
    }
    for (const light of item.lights) addRef('light', draft.addLight({ ...light, ...roomRef, floorId, positionMm: place(light.positionMm) }))
    for (const note of item.notes) addRef('note', draft.addNote({ ...note, ...roomRef, floorId, positionMm: place(note.positionMm) }))
  } catch (error) {
    return { ok: false, addedRefs: [], error: error instanceof Error ? error.message : String(error) }
  }
  if (!store.replaceDocument(draft.getSnapshot())) return { ok: false, addedRefs: [], error: 'Template stamp made no changes' }
  return { ok: true, ...(roomId === undefined ? {} : { roomId }), addedRefs }
}

class TemplateLibraryDatabase extends Dexie {
  templates!: Table<TemplateItemV2, Id>

  constructor(indexedDB: IDBFactory, IDBKeyRange: typeof globalThis.IDBKeyRange) {
    super('sceneweave-v2-templates', { indexedDB, IDBKeyRange })
    this.version(1).stores({ templates: '&id, name, kind, updatedAt' })
  }
}

const unavailableErrors = new Set([
  'MissingAPIError', 'SecurityError', 'NotAllowedError', 'NotSupportedError', 'InvalidStateError', 'UnknownError',
])

async function openTemplateDatabase(): Promise<TemplateLibraryDatabase | undefined> {
  let db: TemplateLibraryDatabase | undefined
  try {
    const { indexedDB, IDBKeyRange } = globalThis
    if (!indexedDB || !IDBKeyRange) return undefined
    db = new TemplateLibraryDatabase(indexedDB, IDBKeyRange)
    await db.open()
    return db
  } catch (error) {
    db?.close()
    if (error && typeof error === 'object' && 'name' in error
      && typeof error.name === 'string' && unavailableErrors.has(error.name)) return undefined
    throw error
  }
}

function newTemplateId(): Id {
  return globalThis.crypto.randomUUID?.() ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
}

export function createTemplateLibraryStorage() {
  const memory = new Map<Id, TemplateItemV2>()
  let database: Promise<TemplateLibraryDatabase | undefined> | undefined
  const getDatabase = () => database ??= openTemplateDatabase().catch(error => {
    database = undefined
    throw error
  })

  async function listTemplates(): Promise<TemplateItemV2[]> {
    const db = await getDatabase()
    const rows = db ? await db.templates.toArray() : [...memory.values()]
    return rows.map(parseItem).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  }

  async function getTemplate(id: Id): Promise<TemplateItemV2 | undefined> {
    const db = await getDatabase()
    const row = db ? await db.templates.get(id) : memory.get(id)
    return row === undefined ? undefined : parseItem(row)
  }

  async function editTemplate<T extends TemplateItemV2 | undefined>(
    id: Id, change: (existing: TemplateItemV2 | undefined) => T,
  ): Promise<T> {
    const db = await getDatabase()
    if (db) return db.transaction('rw', db.templates, async () => {
      const row = await db.templates.get(id)
      const item = change(row === undefined ? undefined : parseItem(row))
      if (item) await db.templates.put(item)
      return item
    })
    const item = change(memory.get(id))
    if (item) memory.set(id, embeddedItemSchema.parse(item))
    return item
  }

  async function saveTemplate(input: SaveTemplateInput): Promise<TemplateItemV2> {
    assertSafeJsonKeys(input)
    const now = Date.now()
    const { id = newTemplateId(), createdAt = now } = input
    const item = parseItem({ ...input, id, createdAt, updatedAt: now })
    return editTemplate(id, previous => ({ ...item, createdAt: previous?.createdAt ?? item.createdAt }))
  }

  async function renameTemplate(id: Id, name: string): Promise<TemplateItemV2 | undefined> {
    const newName = nameSchema.parse(name)
    return editTemplate(id, item => item && { ...item, name: newName, updatedAt: Date.now() })
  }

  async function deleteTemplate(id: Id): Promise<void> {
    const db = await getDatabase()
    if (db) await db.templates.delete(id)
    else memory.delete(id)
  }

  /** Preserve backup timestamps. The last template for each ID wins within an import. */
  async function importMany(items: readonly TemplateItemV2[]): Promise<TemplateItemV2[]> {
    const byId = new Map<Id, TemplateItemV2>()
    for (const raw of items) {
      const item = parseItem(raw)
      byId.set(item.id, item)
    }
    const rows = [...byId.values()]
    const db = await getDatabase()
    if (db) await db.transaction('rw', db.templates, () => db.templates.bulkPut(rows))
    else for (const row of rows) memory.set(row.id, embeddedItemSchema.parse(row))
    return rows
  }

  return { listTemplates, getTemplate, saveTemplate, renameTemplate, deleteTemplate, importMany }
}

export function exportTemplateLibraryZip(items: readonly TemplateItemV2[]): Uint8Array {
  assertSafeJsonKeys(items)
  const entries: Zippable = {}
  let binaryBytes = 0
  const archivedItems = items.map(raw => {
    const item = embeddedItemSchema.parse(raw)
    checkItemAssetReferences(item)
    const { assets, ...metadata } = item
    const archivedAssets = Object.fromEntries(Object.entries(assets).map(([id, asset]) => {
      const bytes = readBinary(asset)
      const { dataUrl, ...descriptor } = asset
      const archiveEntry = `assets/${sha256Bytes(bytes)}.${mimeExtensions[asset.mimeType]}`
      if (!Object.hasOwn(entries, archiveEntry)) {
        binaryBytes += bytes.length
        assertArchiveSize(binaryBytes)
        entries[archiveEntry] = [bytes, { level: 0 }]
      }
      return [id, { ...descriptor, archiveEntry }]
    }))
    return { ...metadata, assets: archivedAssets }
  })
  const manifest = strToU8(JSON.stringify({ format: 'sceneweave-template-library', schemaVersion: 2, items: archivedItems }))
  assertArchiveSize(binaryBytes + manifest.length)
  entries[manifestEntry] = manifest
  if (Object.keys(entries).length > 0xffff) throw new Error('Too many template library ZIP entries')
  return zipSync(entries, { level: 3 })
}

interface ZipEntry {
  name: string
  start: number
  dataStart: number
  dataEnd: number
  end: number
  size: number
  method: 0 | 8
  checksum: number
}

function invalidZip(): never {
  throw new Error('Invalid template library ZIP archive')
}

function preflightZip(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset: number) => view.getUint16(offset, true)
  const u32 = (offset: number) => view.getUint32(offset, true)
  const earliestEnd = Math.max(0, bytes.length - 22 - 0xffff)
  let end = bytes.length - 22
  while (end >= earliestEnd && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  if (end < earliestEnd || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) invalidZip()
  const entryCount = u16(end + 10)
  const centralStart = u32(end + 16)
  if (centralStart + u32(end + 12) !== end) invalidZip()

  const entries: ZipEntry[] = []
  const names = new Set<string>()
  let declaredBytes = 0
  let cursor = centralStart
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50 || u16(cursor + 34)) invalidZip()
    const nameEnd = cursor + 46 + u16(cursor + 28)
    const next = nameEnd + u16(cursor + 30) + u16(cursor + 32)
    if (next > end) invalidZip()
    const name = strFromU8(bytes.subarray(cursor + 46, nameEnd), true)
    if (name !== manifestEntry && !isAssetEntry(name)) throw new Error(`Unsafe template archive path: ${name}`)
    if (names.has(name)) throw new Error(`Duplicate template archive entry: ${name}`)
    names.add(name)
    const method = u16(cursor + 10)
    if (method !== 0 && method !== 8) throw new Error('Unsupported template archive compression')
    const flags = u16(cursor + 8)
    if (flags & ~0x080e) throw new Error('Unsupported template archive entry flags')
    const checksum = u32(cursor + 16)
    const compressedSize = u32(cursor + 20)
    const size = u32(cursor + 24)
    declaredBytes += size
    assertArchiveSize(declaredBytes)
    const start = u32(cursor + 42)
    if (start + 30 > centralStart || u32(start) !== 0x04034b50 || u16(start + 6) !== flags || u16(start + 8) !== method) invalidZip()
    const localNameEnd = start + 30 + u16(start + 26)
    const dataStart = localNameEnd + u16(start + 28)
    const dataEnd = dataStart + compressedSize
    if (dataEnd > centralStart || strFromU8(bytes.subarray(start + 30, localNameEnd), true) !== name) invalidZip()
    let localEnd = dataEnd
    const hasDescriptor = Boolean(flags & 8)
    if (hasDescriptor && localEnd + 4 <= centralStart && u32(localEnd) === 0x08074b50) localEnd += 4
    const sizes = hasDescriptor ? localEnd : start + 14
    if ((hasDescriptor && sizes + 12 > centralStart) || u32(sizes) !== checksum
      || u32(sizes + 4) !== compressedSize || u32(sizes + 8) !== size) invalidZip()
    if ((method === 0 && compressedSize !== size) || (method === 8 && !compressedSize)) invalidZip()
    entries.push({ name, start, dataStart, dataEnd, end: hasDescriptor ? localEnd + 12 : localEnd, size, method, checksum })
    cursor = next
  }
  if (cursor !== end) invalidZip()
  if (!names.has(manifestEntry)) throw new Error('Template library archive is missing templates.json')
  let nextStart = 0
  for (const entry of entries.sort((a, b) => a.start - b.start)) {
    if (entry.start !== nextStart) invalidZip()
    nextStart = entry.end
  }
  if (nextStart !== centralStart) invalidZip()
  return entries
}

function readZipEntry(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const packed = bytes.subarray(entry.dataStart, entry.dataEnd)
  let contents = packed
  if (entry.method === 8) {
    contents = new Uint8Array(entry.size)
    let written = 0
    const inflate = new Inflate(chunk => {
      if (written + chunk.length > contents.length) throw new Error(`Template archive entry exceeds its declared size: ${entry.name}`)
      contents.set(chunk, written)
      written += chunk.length
    })
    // Bound temporary inflation even if a deflate stream expands beyond its declaration.
    for (let offset = 0; offset < packed.length; offset += archiveChunkBytes) {
      const end = Math.min(offset + archiveChunkBytes, packed.length)
      inflate.push(packed.subarray(offset, end), end === packed.length)
    }
    if (written !== contents.length) throw new Error(`Truncated template archive entry: ${entry.name}`)
  }
  if (crc32(contents) !== entry.checksum) throw new Error(`Invalid template archive entry checksum: ${entry.name}`)
  return contents
}

export function importTemplateLibraryZip(bytes: Uint8Array): TemplateItemV2[] {
  const entries = new Map(preflightZip(bytes).map(entry => [entry.name, entry]))
  const manifestBytes = readZipEntry(bytes, entries.get(manifestEntry)!)
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes))
  assertSafeJsonKeys(raw)
  const manifest = archivedManifestSchema.parse(raw)
  entries.delete(manifestEntry)
  const restored = new Map<string, { dataUrl: string; image: ImageHeader | undefined }>()
  const items = manifest.items.map(({ assets, ...metadata }) => {
    checkAssetReferences(metadata.props, assets, metadata.kind === 'room' ? metadata.room.floorTextureAssetId : undefined)
    const embedded = Object.fromEntries(Object.entries(assets).map(([id, { archiveEntry, ...asset }]) => {
      if (!archiveEntry.endsWith(`.${mimeExtensions[asset.mimeType]}`)) throw new Error(`Invalid template asset extension: ${archiveEntry}`)
      let binary = restored.get(archiveEntry)
      if (!binary) {
        const entry = entries.get(archiveEntry)
        if (!entry) throw new Error(`Missing template archive asset: ${archiveEntry}`)
        const binaryBytes = readZipEntry(bytes, entry)
        binary = { image: inspectBinary(asset.mimeType, binaryBytes), dataUrl: dataUrlFromBytes(asset.mimeType, binaryBytes) }
        entries.delete(archiveEntry)
        restored.set(archiveEntry, binary)
      }
      verifyDimensions(asset, binary.image)
      return [id, { ...asset, dataUrl: binary.dataUrl }]
    }))
    return { ...metadata, assets: embedded }
  })
  if (entries.size) throw new Error('Template library archive contains unreferenced entries')
  return items
}
