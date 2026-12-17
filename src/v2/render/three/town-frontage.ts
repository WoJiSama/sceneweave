import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { FrontageV2, RoomV2, TownFrontageStyle3D, WallV2, WorldViewV2 } from '@sceneweave/core'
import type { PlanPoint, PlanRing } from './architecture.js'

type Material = THREE.MeshStandardMaterial
type Surface = { material: Material; repeat?: [number, number] }
export type TownPalette = {
  wall: Surface
  roof: Surface
  terrace: Surface
  garden?: Material
  trim: Material
  beam?: Material
  roofTrim?: Material
  groundDado?: Surface
  sill: Material
  partition: Material
  door: Material
  glass: Material
  iron: Material
  foliage?: Material
}
type Span = { left: number; right: number }
type PartyWall = Span & { height: number; neighbors: string[] }
type EdgeSpan = Span & { height?: number; neighbors: string[] }
type Edge = {
  start: PlanPoint
  end: PlanPoint
  normal: PlanPoint
  length: number
  halfWall: number
  partyWalls: PartyWall[]
}
export type TownRoomPlan = {
  room: RoomV2
  frontage: FrontageV2
  ring: PlanRing
  base: number
  top: number
  storeyHeight: number
  convex: boolean
  entranceEdge: number
  edges: Edge[]
}

export function planTownRooms(view: WorldViewV2): Map<string, TownRoomPlan> {
  const plans = new Map<string, TownRoomPlan>()
  if (!view.rooms.some(room => room.frontage)) return plans
  const wallsByRoom = new Map<string, WallV2[]>()
  for (const wall of view.walls) for (const id of wall.roomIds) {
    const members = wallsByRoom.get(id)
    if (members) members.push(wall)
    else wallsByRoom.set(id, [wall])
  }
  const heights = new Map(view.rooms.map(room => {
    const walls = wallsByRoom.get(room.id)
    const y = room.elevationMm / 1000
    const base = walls?.length ? Math.max(...walls.map(wall => (wall.elevationMm + wall.heightMm) / 1000)) : y + 2.9
    const storeyHeight = THREE.MathUtils.clamp((base - y) * 0.83, 2.05, 2.68)
    const top = base + ((room.frontage?.storeys ?? 1) - 1) * storeyHeight
    return [room.id, { base, top, storeyHeight }]
  }))
  for (const room of view.rooms) {
    if (!room.frontage) continue
    const ring = room.polygonMm.map(({ x, y }): PlanPoint => [x / 1000, y / 1000])
    if (ring.length > 2 && ring[0].every((value, i) => value === ring.at(-1)![i])) ring.pop()
    if (ring.length < 3) continue
    let area = 0
    for (let i = 1; i + 1 < ring.length; i++) {
      const [x, z] = ring[0], [ax, az] = ring[i], [bx, bz] = ring[i + 1]
      area += (ax - x) * (bz - z) - (az - z) * (bx - x)
    }
    if (Math.abs(area) <= 0.000002) continue
    const sign = Math.sign(area)
    const edges: Edge[] = []
    let entranceEdge: number | undefined
    let convex = true
    for (let i = 0; i < ring.length; i++) {
      const start = ring[i], end = ring[(i + 1) % ring.length], next = ring[(i + 2) % ring.length]
      const dx = end[0] - start[0], dz = end[1] - start[1], length = Math.hypot(dx, dz)
      if (length < 0.001) break
      const ux = dx / length, uz = dz / length
      const normal: PlanPoint = [sign * uz, -sign * ux]
      if ((dx * (next[1] - end[1]) - dz * (next[0] - end[0])) * sign < -0.000001) convex = false
      const partyWalls: PartyWall[] = []
      let halfWall = 0
      for (const wall of wallsByRoom.get(room.id) ?? []) {
        const ax = wall.startMm.x / 1000 - start[0], az = wall.startMm.y / 1000 - start[1]
        const bx = wall.endMm.x / 1000 - start[0], bz = wall.endMm.y / 1000 - start[1]
        if (Math.abs(ax * uz - az * ux) > 0.002 || Math.abs(bx * uz - bz * ux) > 0.002) continue
        const a = ax * ux + az * uz, b = bx * ux + bz * uz
        const left = Math.max(0, Math.min(a, b)), right = Math.min(length, Math.max(a, b))
        if (right - left <= 0.004) continue
        if (entranceEdge === undefined && wall.roomIds.length === 1 && wall.openings.some(opening => {
          const offset = a + Math.sign(b - a) * opening.centerOffsetMm / 1000
          return opening.kind === 'door' && (view.audience === 'gm' || !opening.secret || opening.revealed) && offset > left && offset < right
        })) entranceEdge = i
        halfWall = Math.max(halfWall, wall.thicknessMm / 2000)
        const neighbors = wall.roomIds.filter(id => id !== room.id && heights.has(id))
        if (neighbors.length) partyWalls.push({ left, right, neighbors, height: Math.max(...neighbors.map(id => heights.get(id)!.top)) })
      }
      edges.push({ start, end, normal, length, halfWall: halfWall || 0.1, partyWalls })
    }
    if (edges.length === ring.length) plans.set(room.id, {
      room, frontage: room.frontage, ring, ...heights.get(room.id)!, convex, edges, entranceEdge: entranceEdge ?? 0,
    })
  }
  return plans
}

/** Offset each free face, closing the miter on the centreline of a shared wall. */
export function townOutline(plan: TownRoomPlan, overhang = 0): PlanRing {
  if (!plan.convex) return plan.ring
  const offsets = plan.edges.map(edge => edge.partyWalls.length ? 0 : Math.max(0, edge.halfWall + overhang))
  return plan.edges.map((edge, i) => {
    const before = (i + plan.edges.length - 1) % plan.edges.length
    const [ax, az] = plan.edges[before].normal, [bx, bz] = edge.normal
    const a = offsets[before], b = offsets[i]
    const determinant = ax * bz - az * bx
    const x = Math.abs(determinant) > 0.000001 ? (a * bz - az * b) / determinant : bx * Math.min(a, b)
    const z = Math.abs(determinant) > 0.000001 ? (ax * b - a * bx) / determinant : bz * Math.min(a, b)
    const limit = Math.min(1, 2.8 * Math.max(a, b) / Math.max(1e-7, Math.hypot(x, z)))
    return [edge.start[0] + x * limit, edge.start[1] + z * limit]
  })
}

class TownPieces {
  private parts = new Map<string, { material: Material; geometry: THREE.BufferGeometry[]; casts: boolean }>()

  box(name: string, material: Material, dimensions: [number, number, number], point: [number, number, number], angle: number, casts = true): void {
    if (dimensions.some(size => size <= 0.000001)) return
    this.add(name, material, new THREE.BoxGeometry(...dimensions).rotateY(angle).translate(...point), casts)
  }

  add(name: string, material: Material, geometry: THREE.BufferGeometry, casts = true): void {
    const key = `${name}/${material.id}/${Number(casts)}`
    const batch = this.parts.get(key)
    if (batch) batch.geometry.push(geometry)
    else this.parts.set(key, { material, geometry: [geometry], casts })
  }

  mount(group: THREE.Group): void {
    for (const [key, { material, geometry, casts }] of this.parts) {
      const combined = geometry.length === 1 ? geometry[0] : mergeGeometries(geometry)
      if (geometry.length > 1) for (const piece of geometry) piece.dispose()
      if (!combined) continue
      const mesh = new THREE.Mesh(combined, material)
      mesh.name = key.split('/')[0]
      mesh.castShadow = casts
      mesh.receiveShadow = true
      group.add(mesh)
    }
  }
}

function spanSegments(edge: Edge): EdgeSpan[] {
  const stops = [0, edge.length, ...edge.partyWalls.flatMap(({ left, right }) => [left, right])].sort((a, b) => a - b)
  const segments: EdgeSpan[] = []
  for (let i = 1; i < stops.length; i++) {
    const left = stops[i - 1], right = stops[i]
    if (right - left < 0.004) continue
    const connected = edge.partyWalls.filter(span => span.left < right && span.right > left)
    segments.push({
      left, right, height: connected.length ? Math.max(...connected.map(span => span.height)) : undefined,
      neighbors: connected.flatMap(span => span.neighbors),
    })
  }
  return segments
}

type FaceFrame = { length: number; angle: number; point(x: number, y: number, depth: number): [number, number, number] }

function faceFrame(start: PlanPoint, end: PlanPoint, normal: PlanPoint): FaceFrame {
  const dx = end[0] - start[0], dz = end[1] - start[1], length = Math.hypot(dx, dz)
  return {
    length, angle: -Math.atan2(dz, dx),
    point: (x, y, depth) => [start[0] + dx * x / length + depth * normal[0], y, start[1] + dz * x / length + depth * normal[1]],
  }
}

function wallFace(frame: FaceFrame, left: number, right: number, bottom: number, top: number,
  repeat: [number, number], normal: PlanPoint): THREE.BufferGeometry {
  const positions = [
    ...frame.point(left, bottom, 0), ...frame.point(right, bottom, 0),
    ...frame.point(left, top, 0), ...frame.point(right, top, 0),
  ]
  const [u0, u1, v0, v1] = [left / repeat[0], right / repeat[0], bottom / repeat[1], top / repeat[1]]
  const faces = Math.sin(frame.angle) * normal[0] + Math.cos(frame.angle) * normal[1] > 0 ? [0, 1, 2, 2, 1, 3] : [0, 2, 1, 2, 3, 1]
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([u0, v0, u1, v0, u0, v1, u1, v1], 2))
  geometry.setIndex(faces)
  geometry.computeVertexNormals()
  return geometry
}

type WindowSpan = Span & { center: number; bottom: number; top: number; width: number; height: number }

function windowSpans(span: Span, bottom: number, height: number, maxCount: number): WindowSpan[] {
  const length = span.right - span.left
  if (length < 1.65) return []
  const count = Math.max(1, Math.min(maxCount, Math.floor((length - 0.3) / 1.33)))
  const spacing = length / count
  const width = Math.min(0.96, spacing * 0.57)
  const windowHeight = Math.min(1.02, height * 0.48)
  const center = bottom + height * 0.55
  return Array.from({ length: count }, (_, i) => {
    const x = span.left + (i + 0.5) * spacing
    return { left: x - width / 2 - 0.21, right: x + width / 2 + 0.21, center: x,
      bottom: center - windowHeight / 2, top: center + windowHeight / 2, width, height: windowHeight }
  })
}

function addWindows(pieces: TownPieces, palette: TownPalette, frame: FaceFrame, span: Span, bottom: number, height: number,
  maxCount = 8, style?: TownFrontageStyle3D): WindowSpan[] {
  const windows = windowSpans(span, bottom, height, maxCount)
  for (const window of windows) {
    const { center: x, width, height: windowHeight } = window
    const center = (window.bottom + window.top) / 2
    const box = (name: string, material: Material, w: number, h: number, d: number, lx: number, ly: number, z: number, casts = true) =>
      pieces.box(name, material, [w, h, d], frame.point(x + lx, center + ly, z), frame.angle, casts)
    if (style?.windowStyle === 'medieval-mullion') {
      for (const side of [-1, 1]) {
        box('town-window-frame', palette.trim, 0.09, windowHeight + 0.18, 0.12, side * (width / 2 + 0.045), 0, 0.055)
        box('town-window-frame', palette.trim, width, 0.09, 0.12, 0, side * (windowHeight / 2 + 0.045), 0.055)
      }
      box('town-window-glass', palette.glass, width, windowHeight, 0.025, 0, 0, 0.065, false)
      box('town-window-mullion', palette.trim, 0.055, windowHeight, 0.07, 0, 0, 0.102)
      for (const offset of [-windowHeight / 6, windowHeight / 6]) {
        box('town-window-mullion', palette.trim, width, 0.045, 0.07, 0, offset, 0.102)
      }
      box('town-window-sill', palette.sill, width + 0.3, 0.13, 0.23, 0, -windowHeight / 2 - 0.115, 0.09)
      box('town-window-lintel', palette.beam ?? palette.trim, width + 0.28, 0.17, 0.17, 0, windowHeight / 2 + 0.15, 0.065)
      continue
    }
    box('town-window-frame', palette.trim, width + 0.12, windowHeight + 0.1, 0.055, 0, 0, 0.031)
    box('town-window-glass', palette.glass, width, windowHeight, 0.018, 0, 0, 0.067, false)
    box('town-window-frame', palette.trim, 0.035, windowHeight, 0.024, 0, 0, 0.081)
    box('town-window-frame', palette.trim, width, 0.035, 0.024, 0, windowHeight * 0.14, 0.081)
    box('town-window-sill', palette.sill, width + 0.24, 0.085, 0.15, 0, -windowHeight / 2 - 0.055, 0.075)
    box('town-window-sill', palette.sill, width + 0.18, 0.09, 0.096, 0, windowHeight / 2 + 0.07, 0.05)
  }
  return windows
}

function timberBrace(pieces: TownPieces, material: Material, frame: FaceFrame,
  start: [number, number], end: [number, number], name = 'town-timber-brace'): void {
  const dx = end[0] - start[0], dy = end[1] - start[1]
  if (Math.hypot(dx, dy) < 0.2) return
  const geometry = new THREE.BoxGeometry(Math.hypot(dx, dy), 0.105, 0.12)
    .rotateZ(Math.atan2(dy, dx)).rotateY(frame.angle)
    .translate(...frame.point((start[0] + end[0]) / 2, (start[1] + end[1]) / 2, 0.058))
  pieces.add(name, material, geometry)
}

function addTimberPanels(pieces: TownPieces, palette: TownPalette, frame: FaceFrame,
  span: Span, windows: WindowSpan[], bottom: number, height: number): void {
  const beam = palette.beam ?? palette.trim
  const gaps = windows.length ? windows.slice(1).map((window, i) => ({ left: windows[i].right, right: window.left })) : [span]
  for (const gap of gaps) {
    const width = gap.right - gap.left
    if (width < 0.3) continue
    const x = (gap.left + gap.right) / 2
    pieces.box('town-timber-post', beam, [0.16, height - 0.31, 0.14],
      frame.point(x, bottom + 0.23 + (height - 0.31) / 2, 0.055), frame.angle)
    if (width >= 0.72) {
      timberBrace(pieces, beam, frame, [gap.left + 0.09, bottom + 0.38], [x - 0.1, bottom + 0.98])
      timberBrace(pieces, beam, frame, [gap.right - 0.09, bottom + 0.38], [x + 0.1, bottom + 0.98])
    }
  }
}

export type NeighbourRoofHeight = (id: string, start: PlanPoint, end: PlanPoint, outward: PlanPoint) => number

function neighborHeight(
  span: EdgeSpan, frame: FaceFrame, left: number, right: number, normal: PlanPoint, roofHeight: NeighbourRoofHeight,
): number {
  const [ax, , az] = frame.point(left, 0, 0), [bx, , bz] = frame.point(right, 0, 0)
  return Math.max(span.height ?? -Infinity, ...span.neighbors.map(id => roofHeight(id, [ax, az], [bx, bz], normal)))
}

export function addTownStoreys(group: THREE.Group, plan: TownRoomPlan, palette: TownPalette,
  adjoiningRoof: NeighbourRoofHeight, style?: TownFrontageStyle3D): void {
  if (plan.frontage.storeys <= 1) return
  const outline = townOutline(plan)
  const pieces = new TownPieces()
  for (const [edgeIndex, edge] of plan.edges.entries()) {
    const frame = faceFrame(outline[edgeIndex], outline[(edgeIndex + 1) % outline.length], edge.normal)
    if (frame.length <= 0.01) continue
    const ratio = frame.length / edge.length
    for (const segment of spanSegments(edge)) {
      const left = segment.left * ratio, right = segment.right * ratio
      const bottom = Math.max(plan.base - 0.006, segment.height ?? -Infinity)
      if (bottom >= plan.top) continue
      pieces.add('town-upper-wall', palette.wall.material,
        wallFace(frame, left, right, bottom, plan.top + 0.005, palette.wall.repeat ?? [1, 1], edge.normal))
      if (segment.height !== undefined) {
        const roofTop = neighborHeight(segment, frame, left, right, edge.normal, adjoiningRoof)
        for (let level = 0; level < plan.frontage.storeys - 1; level++) {
          const y = plan.base + level * plan.storeyHeight
          if (y + plan.storeyHeight * 0.27 > roofTop + 0.16) {
            const windows = addWindows(pieces, palette, frame, { left: left + 0.23, right: right - 0.23 }, y, plan.storeyHeight, 2, style)
            if (style?.cornerStyle === 'timber-post') addTimberPanels(pieces, palette, frame, { left, right }, windows, y, plan.storeyHeight)
          }
        }
        continue
      }
      const apron = Math.min(0.025, (right - left) / 8)
      const beltWidth = right - left - 2 * apron
      const center = (left + right) / 2
      for (let level = 0; level < plan.frontage.storeys - 1; level++) {
        const y = plan.base + level * plan.storeyHeight
        if (style?.storeyTrim === 'timber-beam') {
          const beam = palette.beam ?? palette.trim
          pieces.box('town-storey-belt', beam, [beltWidth, 0.18, 0.17], frame.point(center, y + 0.16, 0.055), frame.angle)
          const count = Math.max(1, Math.round(beltWidth / 1.2))
          for (let index = 0; index < count; index++) {
            const x = left + apron + (index + 0.5) * beltWidth / count
            pieces.box('town-timber-corbel', beam, [0.14, 0.1, 0.21], frame.point(x, y + 0.02, 0.065), frame.angle)
          }
        } else {
          pieces.box('town-storey-belt', palette.trim, [beltWidth, 0.115, 0.095], frame.point(center, y + 0.03, 0.038), frame.angle)
          pieces.box('town-storey-belt', palette.sill, [beltWidth, 0.04, 0.113], frame.point(center, y + 0.106, 0.048), frame.angle)
        }
        const windows = addWindows(pieces, palette, frame, { left: left + 0.08, right: right - 0.08 }, y, plan.storeyHeight, 8, style)
        if (style?.cornerStyle === 'timber-post') addTimberPanels(pieces, palette, frame, { left, right }, windows, y, plan.storeyHeight)
      }
      const columnHeight = plan.top - plan.base
      if (right - left > 1.8) for (const x of [left + 0.125, right - 0.125]) {
        const timber = style?.cornerStyle === 'timber-post'
        pieces.box('town-end-pilaster', timber ? palette.beam ?? palette.trim : palette.sill,
          timber ? [0.18, columnHeight - 0.05, 0.16] : [0.13, columnHeight - 0.05, 0.058],
          frame.point(x, plan.base + columnHeight / 2, timber ? 0.05 : 0.018), frame.angle)
      }
    }
  }
  pieces.mount(group)
}

export function addTownGables(
  group: THREE.Group, plan: TownRoomPlan, palette: TownPalette, roofHeight: (x: number, z: number) => number,
  adjoiningRoof: NeighbourRoofHeight, style?: TownFrontageStyle3D,
): void {
  const outline = townOutline(plan)
  const pieces = new TownPieces()
  for (const [i, edge] of plan.edges.entries()) {
    const frame = faceFrame(outline[i], outline[(i + 1) % outline.length], edge.normal)
    if (frame.length < 2.25 || edge.partyWalls.length > 1) continue
    const center = frame.length / 2
    const height = (u: number) => {
      const [x, , z] = frame.point(u, 0, 0)
      return roofHeight(x, z)
    }
    const peak = height(center)
    if (peak - Math.max(height(0), height(frame.length)) < 0.6) continue
    const roofClearance = Math.min(height(center - 0.38), height(center + 0.38))
    const span = spanSegments(edge)
    const lowest = Math.max(plan.top + 0.29, ...span.map(segment => neighborHeight(
      segment, frame, center - 0.38, center + 0.38, edge.normal, adjoiningRoof,
    )))
    const medieval = style?.windowStyle === 'medieval-mullion'
    if (style?.cornerStyle === 'timber-post') {
      const beam = palette.beam ?? palette.trim
      for (const side of [-1, 1]) {
        const outer = center + side * (center - 0.55), inner = center + side * 0.49
        const lower = lowest + 0.03, upper = Math.min(height(inner) - 0.21, lowest + 1.15)
        if (Math.abs(outer - inner) < 0.45 || height(outer) < lower + 0.15 || upper <= lower + 0.3) continue
        const safe = [0, 0.25, 0.5, 0.75, 1].every(t => {
          const x = THREE.MathUtils.lerp(outer, inner, t), y = THREE.MathUtils.lerp(lower, upper, t)
          return height(x) > y + 0.1
        })
        const exposed = span.every(segment => {
          if (segment.height === undefined) return true
          const ratio = frame.length / edge.length
          if (segment.right * ratio < Math.min(outer, inner) || segment.left * ratio > Math.max(outer, inner)) return true
          return neighborHeight(segment, frame, Math.min(outer, inner), Math.max(outer, inner), edge.normal, adjoiningRoof) + 0.2 < lower
        })
        if (safe && exposed) timberBrace(pieces, beam, frame, [outer, lower], [inner, upper], 'town-gable-brace')
      }
    }
    if (roofClearance - lowest < (medieval ? 0.92 : 0.78)) continue
    const y = lowest + 0.34
    if (medieval) {
      for (const side of [-1, 1]) {
        pieces.box('town-attic-frame', palette.trim, [0.08, 0.65, 0.115], frame.point(center + side * 0.2525, y, 0.048), frame.angle)
        pieces.box('town-attic-frame', palette.trim, [0.425, 0.08, 0.115], frame.point(center, y + side * 0.285, 0.048), frame.angle)
      }
    } else {
      pieces.box('town-attic-frame', palette.trim, [0.56, 0.65, 0.068], frame.point(center, y, 0.032), frame.angle)
    }
    pieces.box('town-attic-window', palette.glass, [0.425, 0.49, 0.022], frame.point(center, y, 0.072), frame.angle, false)
    pieces.box('town-attic-frame', palette.trim, medieval ? [0.045, 0.49, 0.045] : [0.027, 0.49, 0.019],
      frame.point(center, y, medieval ? 0.1 : 0.089), frame.angle)
    if (medieval) {
      pieces.box('town-attic-mullion', palette.trim, [0.425, 0.043, 0.045], frame.point(center, y, 0.1), frame.angle)
      pieces.box('town-attic-lintel', palette.beam ?? palette.trim, [0.76, 0.14, 0.16], frame.point(center, y + 0.4, 0.055), frame.angle)
    }
    pieces.box('town-attic-sill', palette.sill, medieval ? [0.76, 0.12, 0.19] : [0.70, 0.075, 0.106], frame.point(center, y - 0.36, 0.050), frame.angle)
  }
  pieces.mount(group)
}

function terraceVariant({ storeys, wallStyle, roofTone, roof }: FrontageV2): number {
  // These specifications travel with the unit when a template is placed.
  const finish = [storeys, wallStyle, roofTone, roof.material, roof.overhangMm].join('/')
  let hash = 0x811c9dc5
  for (let i = 0; i < finish.length; i++) hash = Math.imul(hash ^ finish.charCodeAt(i), 0x01000193)
  return (hash >>> 0) % 5
}

function addTerraceAccent(pieces: TownPieces, plan: TownRoomPlan, palette: TownPalette, outline: PlanRing, y: number,
  style?: TownFrontageStyle3D): void {
  if (!plan.convex || outline.length !== 4) return
  const i = plan.entranceEdge
  const start = outline[i], end = outline[(i + 1) % outline.length], backCorner = outline[(i + 3) % outline.length]
  const frontage = plan.edges[i], frame = faceFrame(start, end, frontage.normal)
  const dx = start[0] - backCorner[0], dz = start[1] - backCorner[1]
  const depth = dx * frontage.normal[0] + dz * frontage.normal[1]
  const parallel = Math.abs(dx * Math.cos(frame.angle) - dz * Math.sin(frame.angle))
  const far = outline[(i + 2) % outline.length]
  const farCorner = frame.point(frame.length, y, -depth)
  if (frame.length < 2.7 || depth < 2.7 || parallel > 0.04 || Math.hypot(farCorner[0] - far[0], farCorner[2] - far[1]) > 0.05) return
  const variant = terraceVariant(plan.frontage)
  const accent = plan.frontage.terrace ?? (variant < 2 ? 'stairs' : variant < 4 ? 'planters' : 'open')
  if (accent === 'open') return
  if (accent === 'stairs') {
    const width = 1.22, houseDepth = 1.13, height = 1.72
    const x = frame.length * (variant % 2 ? 0.68 : 0.32)
    const back = -depth + 0.52 + houseDepth / 2
    pieces.box('town-terrace-access', palette.wall.material, [width, height, houseDepth], frame.point(x, y + height / 2, back), frame.angle)
    if (style?.stairhouseStyle === 'pitched-timber') {
      const halfWidth = width / 2 + 0.15, rise = 0.46, roofDepth = houseDepth + 0.3
      const slope = Math.atan2(rise, halfWidth)
      for (const side of [-1, 1]) {
        const geometry = new THREE.BoxGeometry(Math.hypot(halfWidth, rise), 0.07, roofDepth)
          .rotateZ(-side * slope).rotateY(frame.angle)
          .translate(...frame.point(x + side * halfWidth / 2, y + height + 0.055 + rise / 2, back))
        pieces.add('town-terrace-cover', palette.roof.material, geometry)
        pieces.box('town-terrace-roof-trim', palette.roofTrim ?? palette.beam ?? palette.trim,
          [0.1, 0.13, roofDepth + 0.04], frame.point(x + side * halfWidth, y + height + 0.025, back), frame.angle)
      }
      const beam = palette.beam ?? palette.trim
      pieces.box('town-terrace-roof-trim', palette.roofTrim ?? beam, [0.12, 0.1, roofDepth + 0.04],
        frame.point(x, y + height + rise + 0.07, back), frame.angle)
      for (const side of [-1, 1]) {
        pieces.box('town-terrace-timber-frame', beam, [0.12, height, 0.14],
          frame.point(x + side * (width / 2 - 0.03), y + height / 2, back + houseDepth / 2 + 0.015), frame.angle)
      }
      pieces.box('town-terrace-timber-frame', beam, [width + 0.12, 0.14, 0.15],
        frame.point(x, y + height - 0.045, back + houseDepth / 2 + 0.015), frame.angle)
    } else {
      pieces.box('town-terrace-cover', palette.trim, [width + 0.16, 0.145, houseDepth + 0.16],
        frame.point(x, y + height + 0.045, back), frame.angle)
    }
    pieces.box('town-terrace-door', palette.trim, [0.77, 1.53, 0.042], frame.point(x, y + 0.79, back + houseDepth / 2 + 0.012), frame.angle)
    pieces.box('town-terrace-door', palette.door, [0.64, 1.4, 0.037], frame.point(x, y + 0.753, back + houseDepth / 2 + 0.038), frame.angle)
    pieces.box('town-terrace-step', palette.sill, [0.83, 0.1, 0.2], frame.point(x, y + 0.05, back + houseDepth / 2 + 0.1), frame.angle)
    return
  }
  const lawn = accent === 'garden' && palette.garden
  if (lawn) {
    // Leave a strip of paving inside the rails and clearance for the front planter.
    const width = frame.length - 0.94, length = depth - 1.68
    const center = frame.length / 2
    pieces.box('town-terrace-curb', palette.sill, [width + 0.12, 0.13, length + 0.12],
      frame.point(center, y + 0.065, -depth / 2 - 0.27), frame.angle)
    pieces.box('town-terrace-garden', lawn, [width, 0.068, length],
      frame.point(center, y + 0.144, -depth / 2 - 0.27), frame.angle, false)
  }
  if (palette.foliage) {
    const width = Math.min(frame.length * 0.58, 2.05)
    const back = accent === 'garden' || variant % 2 ? -0.52 : -depth + 0.52
    pieces.box('town-terrace-planter', palette.sill, [width + 0.1, 0.29, 0.42], frame.point(frame.length / 2, y + 0.145, back), frame.angle)
    pieces.box('town-terrace-planter', style?.stairhouseStyle === 'pitched-timber' ? palette.beam ?? palette.trim : palette.trim,
      [width + 0.14, 0.053, 0.47], frame.point(frame.length / 2, y + 0.276, back), frame.angle)
    for (let i = 0; i < 5; i++) {
      const height = 0.16 + (i % 3) * 0.045
      const geometry = new THREE.IcosahedronGeometry(1)
      const indexed = new THREE.BufferGeometry()
      indexed.copy(geometry)
      indexed.setIndex(Array.from({ length: geometry.getAttribute('position').count }, (_, vertex) => vertex))
      geometry.dispose()
      const x = frame.length / 2 + (i - 2) * width / 5
      indexed.scale(width / 7, height, 0.195).rotateY(frame.angle).translate(...frame.point(x, y + 0.35, back))
      pieces.add('town-terrace-foliage', palette.foliage, indexed, false)
    }
  }
}

export function addTownTerrace(group: THREE.Group, plan: TownRoomPlan, palette: TownPalette, outline: PlanRing, y: number,
  style?: TownFrontageStyle3D): void {
  const pieces = new TownPieces()
  for (const [i, edge] of plan.edges.entries()) {
    const frame = faceFrame(outline[i], outline[(i + 1) % outline.length], edge.normal)
    if (frame.length < 0.5) continue
    const ratio = frame.length / edge.length
    for (const span of spanSegments(edge)) {
      if (span.height !== undefined && span.height > y + 0.68) continue
      const left = span.left * ratio + 0.17, right = span.right * ratio - 0.17
      const length = right - left
      if (length < 0.14) continue
      const center = (right + left) / 2
      if (style?.terraceRailing === 'stone-parapet') {
        pieces.box('town-terrace-parapet', palette.groundDado?.material ?? palette.wall.material, [length + 0.08, 0.69, 0.22],
          frame.point(center, y + 0.345, -0.14), frame.angle)
        pieces.box('town-terrace-parapet-cap', palette.sill, [length + 0.14, 0.105, 0.28],
          frame.point(center, y + 0.7425, -0.14), frame.angle)
        continue
      }
      if (style?.terraceRailing === 'timber-post-rail') {
        const beam = palette.beam ?? palette.trim
        for (const height of [0.23, 0.86]) {
          pieces.box('town-terrace-rail', beam, [length + 0.1, 0.12, 0.13], frame.point(center, y + height, -0.14), frame.angle)
        }
        const count = Math.max(1, Math.min(32, Math.ceil(length / 0.95)))
        for (let post = 0; post <= count; post++) {
          const x = THREE.MathUtils.lerp(left, right, post / count)
          pieces.box('town-terrace-post', beam, [0.13, 0.98, 0.13], frame.point(x, y + 0.49, -0.14), frame.angle)
          pieces.box('town-terrace-post-cap', beam, [0.18, 0.075, 0.18], frame.point(x, y + 0.9925, -0.14), frame.angle)
        }
        continue
      }
      for (const height of [0.19, 0.94]) {
        pieces.box('town-terrace-rail', palette.iron, [length + 0.052, height > 0.5 ? 0.052 : 0.033, 0.047],
          frame.point(center, y + height, -0.14), frame.angle)
      }
      const count = Math.max(1, Math.min(96, Math.ceil(length / 0.27)))
      for (let post = 0; post <= count; post++) {
        const major = post % 5 === 0 || post === count
        const width = major ? 0.067 : 0.027
        const x = THREE.MathUtils.lerp(left, right, post / count)
        pieces.box('town-terrace-rail', palette.iron, [width, major ? 0.99 : 0.75, width],
          frame.point(x, y + (major ? 0.495 : 0.56), -0.14), frame.angle)
      }
    }
  }
  addTerraceAccent(pieces, plan, palette, outline, y, style)
  pieces.mount(group)
}
