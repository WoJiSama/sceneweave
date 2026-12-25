import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, layoutBuildingDetails, WorldStore } from '@sceneweave/core'
import { hitTestRectWorldView2D, togglePlanSelection, type HitResult2D } from '@sceneweave/render-canvas2d'
import { applyBuildingEdit, newAttachment } from './building-edit.js'
import { buildDirectHandles, type DragInput } from './direct-handles.js'
import type { HandleProjection } from './handle-projection.js'

const projection: HandleProjection = {
  project: p => ({ x: p.x / 10, y: p.y / 10 }),
  unproject: p => ({ x: p.x * 10, y: p.y * 10 }),
  verticalDelta: (_, __, a, b) => 10 * (a.y - b.y), width: 1200, height: 900,
}
const initial: DragInput = {
  from: { x: 5000, y: 3000 }, to: { x: 6000, y: 3000 }, dyMm: 0, shiftKey: false, ctrlKey: false, altKey: false,
}

function setup() {
  const store = new WorldStore(createBlankWorld())
  const floorId = store.getSnapshot().floors[0].id
  const layerId = store.addLayer('东翼')!
  function add(x: number, layerId?: string): HitResult2D {
    const room = store.addRoom({ floorId, layerId, polygonMm: [
      { x, y: 1000 }, { x: x + 4000, y: 1000 }, { x: x + 4000, y: 5000 }, { x, y: 5000 },
    ] })!
    return { kind: 'room', id: room.roomId }
  }
  const left = add(1000), right = add(5000, layerId)
  const getView = (player = false) => filterWorldForAudience(store.getSnapshot(), player ? 'player' : 'gm')
  const handles = (selection = [left], player = false) => buildDirectHandles({
    doc: store.getSnapshot(), view: getView(player), selection, buildingLocked: false,
  }, projection, true)
  return { store, handles, getView, left, right, layerId }
}

describe('shared plan and sandbox controls', () => {
  it('previews just the moved room in the sandbox and commits a single undoable move', () => {
    const { store, handles, right } = setup()
    const before = store.getSnapshot()
    const move = handles([right]).find(handle => handle.key === 'room-move')!
    expect(move.change!({ ...initial, to: initial.from }).action).toBeUndefined()
    const { action } = move.change!(initial)
    const preview = store.previewCommand(action!)
    if (!('doc' in preview)) throw new Error(preview.error)
    expect(preview.doc.rooms[1].polygonMm[0].x).toBe(6000)
    expect(preview.doc.rooms[0].polygonMm).toEqual(before.rooms[0].polygonMm)
    expect(store.getSnapshot()).toBe(before)
    expect(action!(store)).toBe(true)
    expect(store.getSnapshot().rooms[1].polygonMm).toEqual(preview.doc.rooms[1].polygonMm)
    expect(store.undo() && store.getSnapshot()).toBe(before)
  })

  it('ignores movement within a snap step and distinguishes wall height from storey count', () => {
    const { handles } = setup()
    const height = handles().find(handle => handle.key === 'height')!
    const start = height.change!(initial)
    expect(start.action).toBeUndefined()
    expect(height.change!({ ...initial, dyMm: 100 }).previewKey).toBe(start.previewKey)
    expect(height.change!({ ...initial, dyMm: 100, shiftKey: true }).previewKey).not.toBe(start.previewKey)
    expect(height.change!({ ...initial, dyMm: 3000 }).action).toBeDefined()
  })

  it('keeps the height grip reachable when a low camera projects a flip button onto it', () => {
    const { store, getView, left } = setup()
    const camera: HandleProjection = {
      ...projection, project: p => ({ x: 300 + (p.x - 3000) * .0055, y: 200 + (p.y - 3000) * .004 }),
    }
    const handles = buildDirectHandles({ doc: store.getSnapshot(), view: getView(), selection: [left], buildingLocked: false }, camera, true)
    const position = (key: string) => {
      const handle = handles.find(item => item.key === key)!
      const p = camera.project(handle.point, handle.elevation)!
      return { x: p.x + (handle.offset?.x ?? 0), y: p.y + (handle.offset?.y ?? 0) }
    }
    const height = position('height')
    for (const handle of handles.filter(h => h.key !== 'height')) {
      const p = position(handle.key)
      expect(Math.hypot(height.x - p.x, height.y - p.y)).toBeGreaterThanOrEqual(36)
    }
  })

  it('includes only enclosed rooms in a host marquee and edits the group as a unit', () => {
    const { store, left, right, getView, handles, layerId } = setup()
    const enclosed = { x: 1000, y: 1000, width: 8000, height: 4000 }
    expect(hitTestRectWorldView2D(getView(), enclosed)).toEqual([left, right])
    expect(hitTestRectWorldView2D(getView(), { ...enclosed, width: 7999 })).toEqual([left])
    expect(hitTestRectWorldView2D(getView(true), enclosed)).toEqual([])
    expect(togglePlanSelection([left, right], left)).toEqual([right])
    const group = togglePlanSelection([left], right)
    expect(handles(group, true)).toEqual([])
    const scale = handles(group).find(h => h.kind === 'scale')!
    const before = store.getSnapshot()
    expect(scale.change!({ ...initial, from: { x: 7000, y: 3000 } }).action!(store)).toBe(true)
    expect(store.getSnapshot().rooms[1].polygonMm[1].x).toBe(7000)
    expect(store.undo() && store.getSnapshot()).toBe(before)
    expect(store.updateLayer(layerId, { locked: true })).toBe(true)
    expect(handles(group)).toEqual([])
    // These rooms share a wall, so locking one also protects their building.
    expect(handles([left])).toEqual([])
    expect(store.updateLayer(layerId, { locked: false })).toBe(true)
    expect(handles([left]).length).toBeGreaterThan(0)
  })

  it('reports the dimensions and rejects a collapsed edge without changing the selection or history', () => {
    const { store, handles } = setup()
    const edge = handles().find(handle => handle.key === 'edge-3')!
    const before = store.getSnapshot()
    const shrink = edge.change!(initial)
    expect(shrink.text).toContain('3 × 4.0 米')
    expect(store.previewCommand(shrink.action!)).toHaveProperty('doc')
    const collapse = edge.change!({ ...initial, to: { x: 10000, y: 3000 } })
    expect(store.previewCommand(collapse.action!)).toHaveProperty('error')
    expect(store.getSnapshot()).toBe(before)
  })

  it('de-clutters a compact 5m×4m room in 3D split view and keeps interior furniture clear', () => {
    const store = new WorldStore(createBlankWorld())
    const floorId = store.getSnapshot().floors[0].id
    const room = store.addRoom({ floorId, polygonMm: [
      { x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 },
    ] })!
    // Typical 3D split-pane projection: 5m×4m room spans ~160×120px on a 640×700 pane.
    const splitCamera: HandleProjection = {
      width: 640, height: 700,
      project: (p, elev) => ({ x: 240 + p.x * 0.032, y: 290 + p.y * 0.03 - elev * 0.018 }),
      unproject: p => ({ x: Math.round((p.x - 240) / 0.032), y: Math.round((p.y - 290) / 0.03) }),
      verticalDelta: (_, __, a, b) => Math.round((a.y - b.y) * 55),
    }
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const handles = buildDirectHandles({
      doc: store.getSnapshot(), view, selection: [{ kind: 'room', id: room.roomId }], buildingLocked: false,
    }, splitCamera, true)
    const keys = handles.map(h => h.key)
    expect(keys).toHaveLength(7)
    expect(keys).toEqual(expect.arrayContaining(['height', 'rotate', 'room-move', 'edge-0', 'edge-1', 'edge-2', 'edge-3']))
    expect(keys).not.toContain('pitch')
    expect(keys).not.toContain('flip-x')
    expect(keys).not.toContain('flip-y')
    const screenPos = (h: (typeof handles)[number]) => {
      const p = splitCamera.project(h.point, h.elevation)!
      return { x: p.x + (h.offset?.x ?? 0), y: p.y + (h.offset?.y ?? 0) }
    }
    // Floor box is [240..400] × [290..410]; no handle may sit inside the interior furniture zone.
    for (const handle of handles) {
      const p = screenPos(handle)
      const inside = p.x > 248 && p.x < 392 && p.y > 298 && p.y < 402
      expect(inside, `${handle.key} landed inside room interior at (${p.x}, ${p.y})`).toBe(false)
    }
    // Non-edge buttons maintain at least 36px clearance from every other handle.
    const buttons = handles.filter(h => h.kind !== 'edge' && h.kind !== 'radius')
    for (const btn of buttons) {
      const a = screenPos(btn)
      for (const other of handles) {
        if (other.key === btn.key) continue
        const b = screenPos(other)
        expect(Math.hypot(a.x - b.x, a.y - b.y), `${btn.key} crowded ${other.key}`).toBeGreaterThanOrEqual(36)
      }
    }
  })

  it('frames a large 3D room from outside and pushes corner handles outward even when camera orbits 180°', () => {
    const store = new WorldStore(createBlankWorld())
    const floorId = store.getSnapshot().floors[0].id
    const room = store.addRoom({ floorId, polygonMm: [
      { x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 6000 }, { x: 0, y: 6000 },
    ] })!
    const largeCamera: HandleProjection = {
      width: 1200, height: 900,
      project: (p, elev) => ({ x: 400 + p.x * 0.04, y: 300 + p.y * 0.04 - elev * 0.02 }),
      unproject: p => ({ x: Math.round((p.x - 400) / 0.04), y: Math.round((p.y - 300) / 0.04) }),
      verticalDelta: (_, __, a, b) => Math.round((a.y - b.y) * 50),
    }
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const full = buildDirectHandles({
      doc: store.getSnapshot(), view, selection: [{ kind: 'room', id: room.roomId }], buildingLocked: false,
    }, largeCamera, true)
    expect(full.map(h => h.key)).toEqual(expect.arrayContaining(['height', 'rotate', 'room-move', 'flip-x', 'flip-y']))
    const pos = (list: typeof full, cam: HandleProjection, key: string) => {
      const h = list.find(item => item.key === key)!
      const p = cam.project(h.point, h.elevation)!
      return { x: p.x + (h.offset?.x ?? 0), y: p.y + (h.offset?.y ?? 0) }
    }
    // room-move sits outside the floor interior [400..720] × [300..540].
    const move = pos(full, largeCamera, 'room-move')
    expect(move.x < 400 || move.y > 540).toBe(true)
    const flipX = pos(full, largeCamera, 'flip-x')
    const flipY = pos(full, largeCamera, 'flip-y')
    expect(Math.hypot(flipX.x - flipY.x, flipX.y - flipY.y)).toBeGreaterThanOrEqual(36)

    // Orbited 180° camera: corner offsets must still push away from center (560, 420).
    const orbit180: HandleProjection = {
      ...largeCamera,
      project: (p, elev) => ({ x: 720 - p.x * 0.04, y: 540 - p.y * 0.04 - elev * 0.02 }),
    }
    const orbited = buildDirectHandles({
      doc: store.getSnapshot(), view, selection: [{ kind: 'room', id: room.roomId }], buildingLocked: false,
    }, orbit180, true)
    const oRotate = pos(orbited, orbit180, 'rotate')
    const oMove = pos(orbited, orbit180, 'room-move')
    expect(Math.hypot(oRotate.x - 560, oRotate.y - 420)).toBeGreaterThan(Math.hypot(400 - 560, 540 - 420))
    expect(Math.hypot(oMove.x - 560, oMove.y - 420)).toBeGreaterThan(Math.hypot(720 - 560, 300 - 420))
  })

  it('retains the ID, colour and room of an added piece across a mirror, removal and undo', () => {
    const { store, getView } = setup()
    const view = getView(), room = view.rooms[0], building = view.buildings[0]
    const layout = layoutBuildingDetails(view, room, building)
    const item = newAttachment(view, room, building, layout, 'flowerbox', 0)!
    expect(item?.id).toBe('added-1')
    expect(applyBuildingEdit(store, room, building, { kind: 'attachment', item: { ...item, color: '#86209c' } })).toBe(true)
    const piece = (index = 0) => {
      const current = getView()
      const member = current.rooms[index]
      const owner = current.buildings.find(b => b.id === member.buildingId)!
      return layoutBuildingDetails(current, member, owner).attachments.find(a => a.id === item.id)
    }
    expect(store.flipRooms([room.id], 'x')).toBe(true)
    expect(piece()).toMatchObject({ color: '#86209c', pinned: true })
    expect(piece(1)).toBeUndefined()
    const snapshot = store.getSnapshot()
    expect(store.deleteBuildingAttachmentOverride(building.id, item.id, room.id)).toBe(true)
    expect(piece()).toBeUndefined()
    expect(store.undo() && store.getSnapshot()).toBe(snapshot)
    expect(piece()?.color).toBe('#86209c')
  })
})
