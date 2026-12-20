import {
  isRoofAttachment, layoutBuildingDetails, moveBuildingDetail, resolveBuildingProfile,
  type BuildingAttachmentKind, type BuildingAttachmentOverrideV2, type BuildingDetailLayout, type BuildingStoreys,
  type BuildingV2, type Id, type PointMm, type RoofSpecV2, type RoomV2, type WorldDocumentV2, type WorldStore, type WorldViewV2,
} from '@sceneweave/core'

export type BuildingEditMode = 'shape' | 'face' | 'attachment'
export interface BuildingFocus {
  roomId: Id
  mode: BuildingEditMode
  edgeIndex?: number
  attachmentId?: Id
}

export const attachmentLabels: Record<BuildingAttachmentKind, string> = {
  chimney: '烟囱', dormer: '老虎窗', flowerbox: '花箱', ivy: '爬藤',
  awning: '雨棚', balcony: '阳台', pennant: '塔旗', 'door-lantern': '门灯',
}

export type BuildingEdit =
  | { kind: 'storeys'; storeys: number }
  | { kind: 'height'; heightMm: number }
  | { kind: 'pitch'; pitchDeg: number }
  | { kind: 'radius'; radiusMm: number }
  | { kind: 'edge'; edgeIndex: number; deltaMm: number }
  | { kind: 'rotate'; angleDeg: number; pivotMm?: PointMm }
  | { kind: 'flip'; axis: 'x' | 'y' }
  | { kind: 'attachment'; item: BuildingAttachmentOverrideV2 }

export function setRoomRoof(store: WorldStore, room: RoomV2, building: BuildingV2, patch: Partial<RoofSpecV2>) {
  return room.frontage
    ? store.updateRoomFrontage(room.id, { roof: { ...room.frontage.roof, ...patch } })
    : store.updateBuildingRoof(building.id, patch)
}

export function setRoomChimney(
  store: WorldStore, room: RoomV2, building: BuildingV2,
  change: { enabled: boolean } | { style: 'stone' | 'brick' | 'industrial' },
): boolean {
  if (room.frontage) {
    const roof = room.frontage.roof
    const override: BuildingAttachmentOverrideV2 = { id: 'auto:chimney', kind: 'chimney',
      ...('style' in change ? { style: change.style } : change.enabled ? { deleted: false } : {}) }
    return store.updateRoomFrontage(room.id, 'enabled' in change ? { roof: { ...roof, hasChimney: change.enabled } } : {}, override)
  }
  if ('style' in change) return store.updateBuildingProfile(building.id, { attachments: { chimneyStyle: change.style } })
  const previous = resolveBuildingProfile(building, room).attachmentOverrides
  const chimney = change.enabled && previous?.find(item => item.id === 'auto:chimney' && item.deleted)
  if (!chimney) return store.updateBuildingProfile(building.id, { attachments: { chimney: change.enabled } })
  const attachmentOverrides = previous!.map(item => item === chimney ? { ...item, deleted: false } : item)
  const roomOverrides = building.profile?.roomOverrides
  const scoped = roomOverrides?.[room.id]
  return store.updateBuildingProfile(building.id, { attachments: { chimney: true },
    ...(scoped?.attachmentOverrides || room.id !== building.roomIds[0]
      ? { roomOverrides: { ...roomOverrides, [room.id]: { ...scoped, attachmentOverrides } } }
      : { attachmentOverrides }) })
}

export function convertedStoreys(doc: WorldDocumentV2, roomIds: readonly Id[]) {
  const sourceIds = new Set(roomIds)
  return doc.rooms.filter(room => room.storeySection?.sourceRoomId && sourceIds.has(room.storeySection.sourceRoomId))
}

/** Inspector, plan and sandbox all commit through the same atomic commands. */
export function applyBuildingEdit(
  store: WorldStore, room: RoomV2, building: BuildingV2, edit: BuildingEdit, roomIds: Id[] = [room.id],
) {
  switch (edit.kind) {
    case 'storeys': {
      const storeys = Math.min(6, Math.max(1, Math.round(edit.storeys))) as BuildingStoreys
      return room.frontage ? store.updateRoomFrontage(room.id, { storeys }) : store.setBuildingStoreys(building.id, storeys)
    }
    case 'height': return store.updateBuildingProfile(building.id, { storeyHeightMm: edit.heightMm })
    case 'pitch': return setRoomRoof(store, room, building, { pitchDeg: edit.pitchDeg })
    case 'radius': return store.resizeRoundTower(room.id, { radiusMm: edit.radiusMm })
    case 'edge': return store.stretchRoomEdge(room.id, edit.edgeIndex, edit.deltaMm) !== null
    case 'rotate': return store.rotateRooms(roomIds, edit.angleDeg, edit.pivotMm)
    case 'flip': return store.flipRooms(roomIds, edit.axis)
    case 'attachment': return store.upsertBuildingAttachmentOverride(building.id, edit.item, room.id)
  }
}

export function newAttachment(
  view: WorldViewV2, room: RoomV2, building: BuildingV2, layout: BuildingDetailLayout,
  kind: BuildingAttachmentKind, edgeIndex: number,
): BuildingAttachmentOverrideV2 | undefined {
  const profile = resolveBuildingProfile(building, room)
  const previous = profile.attachmentOverrides ?? []
  let next = 1
  while (previous.some(item => item.id === 'added-' + next)) next++
  const id = 'added-' + next
  const candidates = layout.faces.slice().sort((a, b) => Number(b.edgeIndex === edgeIndex) - Number(a.edgeIndex === edgeIndex))
  for (const face of candidates) {
    if (!face.spans.length && !isRoofAttachment(kind)) continue
    for (const ratio of [.5, .25, .75, .38, .62, .12, .88]) {
      const item: BuildingAttachmentOverrideV2 = { id, kind, edgeIndex: face.edgeIndex, pinned: true, alongRatio: ratio }
      if (kind === 'pennant' && room.tower) item.positionMm = room.tower.centerMm
      const trial = layoutBuildingDetails(view, room, { ...building, profile: { ...building.profile, roomOverrides: {
        [room.id]: { ...profile, attachmentOverrides: [...previous, item] },
      } } })
      const placed = trial.attachments.find(part => part.id === id)
      if (!placed || layout.attachments.some(other => other.kind === kind &&
        Math.hypot(other.positionMm.x - placed.positionMm.x, other.positionMm.y - placed.positionMm.y) < 400)) continue
      return moveBuildingDetail(room, trial, placed, placed.positionMm) ?? undefined
    }
  }
}
