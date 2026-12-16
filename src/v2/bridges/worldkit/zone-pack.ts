import {
  assertSafeJsonKeys, measurePathDeckMm, type MaterialCategory, type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import { compileColliders, createTerrainProvider, hasNonZeroHeightfield, mapClock, roadEndFootprintsMm, terrainAreaOrder, type TerrainProviderV2 } from '@sceneweave/terrain'
import { z } from 'zod'

export const WORLDKIT_CORE_REF = { sbid: '1b8603ff3dd057958260634d436a4861', ver: '9' } as const
export const WORLDKIT_DIRECTOR_REF = { sbid: 'd4343c91d14c54508a1f6d9fb0cb908e', ver: '1' } as const
const htmlLimit = 400 * 1024
const htmlTarget = 35 * 1024

const number = z.number()
const name = z.string().trim().min(1)
const marker = z.object({ id: name, label: z.string(), xMm: z.int(), yMm: z.int(), radiusMm: z.int().positive() })
const physicsSchema = z.object({
  enabled: z.boolean().default(true), gravity: number.default(22), jumpHeight: number.default(1.35), jumpSpeed: number.nullable().default(7.7),
  maxFallSpeed: number.default(28), moveSpeed: number.default(5.5), airControl: number.default(0.45), stepHeight: number.default(0.45),
  ceilingHeight: number.default(12), radius: number.positive().optional(), height: number.positive().optional(),
})
const gameplaySchema = z.object({
  portals: z.array(marker.extend({ targetZoneId: name, secret: z.boolean().optional(), revealed: z.boolean().optional() })).default([]),
  triggers: z.array(marker.extend({ message: z.string(), gmOnly: z.boolean().optional(), once: z.boolean().optional() })).default([]),
  physics: physicsSchema.prefault({}),
}).refine(({ portals, triggers }) => [portals, triggers].every(items => new Set(items.map(item => item.id)).size === items.length))
const color = z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i)
const motion = z.enum(['none', 'spin', 'float', 'sway', 'patrol', 'pulse'])
const atmosphereSchema = z.object({
  season: z.enum(['spring', 'autumn', 'winter', 'blight']).optional(),
  skyEffect: z.enum(['auto', 'aurora', 'galaxy', 'bloodmoon', 'storm']).optional(),
  weatherConfig: z.object({ enabled: z.boolean(), type: z.enum(['rain', 'snow', 'embers', 'spores']),
    color: z.string(), density: number.min(0).max(3), speed: number.min(-3).max(3), size: number.min(0.4).max(3),
    windX: number, windZ: number, opacity: number.min(0).max(1), fogDensity: number.min(0).max(0.08), fogColor: z.string() }).partial().optional(),
  propMotions: z.record(name, motion).default({}), propClips: z.record(name, name).default({}),
})
const surfaceSchema = z.object({
  roadStyle: z.enum(['auto', 'cobble', 'dirt', 'marble', 'dungeon', 'sandstone', 'planks']).default('auto'),
  grassStyle: z.enum(['auto', 'meadow', 'wheat', 'snow', 'desert', 'volcanic', 'swamp']).default('auto'),
  slots: z.partialRecord(z.enum(['ground', 'road', 'wall', 'wood', 'roof']), z.object({ color: color.optional() })).default({}),
})

// Director v1 keeps actor-local offsets and arbitrary host event payloads in their own coordinate spaces.
const vec = z.tuple([number, number, number])
type Vec = z.infer<typeof vec>
const target = z.union([vec, name, z.object({ actor: name, offset: vec.optional(), lead: number.optional() })])
const ease = z.enum(['linear', 'in', 'out', 'inOut', 'smoothstep', 'cubicIn', 'cubicOut', 'cubicInOut']).optional()
const time = number.nonnegative()
const cameraPath = z.object({ type: z.enum(['linear', 'catmullrom']).optional(), closed: z.boolean().optional(),
  tension: number.optional(), bankStrength: number.optional(), maxBank: time.optional(),
  points: z.array(z.union([vec, z.object({ pos: vec, t: time.optional(), roll: number.optional() })])).min(2),
}).refine(path => {
  let last = -Infinity
  for (const point of path.points) {
    if (Array.isArray(point) || point.t === undefined) continue
    if (point.t <= last) return false
    last = point.t
  }
  return true
})
const anchor = target.optional()
const shotSchema = z.object({ id: name.optional(), start: time, end: time, ease, blend: time.optional(),
  rig: z.enum(['fixed', 'orbit', 'dolly', 'crane', 'chase', 'firstLookAt']), path: name.optional(), lookPath: name.optional(),
  eye: anchor, pos: anchor, center: anchor, lookAt: anchor, fallbackLookAt: anchor, lookFrom: anchor, lookTo: anchor,
  from: anchor, to: anchor, target: anchor, actor: name.optional(), offset: vec.optional(), drift: z.union([vec, number]).optional(),
  fov: z.union([number, z.tuple([number, number])]).optional(), startAngle: number.optional(), endAngle: number.optional(),
  radius: time.optional(), height: number.optional(), arc: number.optional(), arcHeight: number.optional(), localOffset: z.boolean().optional(),
  roll: number.optional(), rollFollow: number.optional(), damping: time.optional(), lookDamping: time.optional(), lookAhead: number.optional(),
  sway: z.union([number, vec, z.object({ amplitude: number.optional(), frequency: number.optional() })]).optional(),
})
const actorSchema = z.looseObject({ id: name, type: name.optional(), factory: name.optional(), path: name.optional(), position: vec.optional(),
  rotation: vec.optional(), scale: z.union([number, vec]).optional(), startTime: time.optional(), endTime: time.optional(),
  duration: time.optional(), src: z.string().optional(), clip: z.string().optional(), ease })
const trackNumbers = { fadeIn: time.optional(), fadeOut: time.optional(), size: time.optional(), intensity: time.optional(), frequency: time.optional() }
const range = { ...trackNumbers, id: name.optional(), start: time, end: time, at: z.never().optional(), ease }
const cue = { ...trackNumbers, id: name.optional(), at: time, start: z.never().optional(), end: z.never().optional() }
const text = z.string().optional()
const trackSchema = z.discriminatedUnion('type', [
  z.looseObject({ ...range, type: z.enum(['letterbox', 'vignette', 'shake']) }),
  z.looseObject({ ...range, type: z.literal('fade'), from: number.optional(), to: number.optional() }),
  z.looseObject({ ...range, type: z.enum(['title', 'subtitle']), text, title: text, subtitle: text, titleText: text, subText: text }),
  z.looseObject({ ...cue, type: z.literal('audio'), cue: text, src: text, volume: time.optional() })
    .refine(track => !!(track.cue?.trim() || track.src?.trim())),
  z.looseObject({ ...cue, type: z.literal('env') }),
  z.looseObject({ ...cue, type: z.literal('actorClip'), actor: name, clip: name, fade: time.optional() }),
  z.looseObject({ ...cue, type: z.literal('event'), name, payload: z.json().optional() }),
])
const scriptSchema = z.object({ schemaVersion: z.literal(1).default(1), id: name.optional(), title: z.string().optional(), duration: number.positive(),
  cameraFar: number.positive().optional(), lockInput: z.boolean().optional(), hideHud: z.boolean().optional(), restoreCamera: z.boolean().optional(),
  paths: z.record(name, cameraPath).optional(), actors: z.array(actorSchema).optional(),
  shots: z.array(shotSchema).optional(), tracks: z.array(trackSchema).optional(),
}).refine(script => {
  const pathExists = (id?: string) => id === undefined || Object.hasOwn(script.paths ?? {}, id)
  const validRange = (start: number, end: number) => start < end && end <= script.duration
  const lists = [script.actors ?? [], script.shots ?? [], script.tracks ?? []]
  return lists.every(items => {
    const ids = items.flatMap(item => item.id === undefined ? [] : [item.id])
    return new Set(ids).size === ids.length
  })
    && (script.actors ?? []).every(a => pathExists(a.path) && (a.startTime ?? 0) <= (a.endTime ?? script.duration) && (a.endTime ?? 0) <= script.duration)
    && (script.shots ?? []).every(s => validRange(s.start, s.end) && pathExists(s.path) && pathExists(s.lookPath))
    && (script.tracks ?? []).every(t => t.at === undefined ? validRange(t.start, t.end) : t.at <= script.duration)
})
const jsonValue = z.json()
const directorSchema = z.object({ script: scriptSchema.refine(script => jsonValue.safeParse(script).success).optional(),
  publishToPlayer: z.boolean().optional() })

function readSlice<T>(view: WorldViewV2, id: string, schema: z.ZodType<T>, warnings: string[]): T | undefined {
  const raw = view.extensions?.[id]
  if (raw === undefined) return
  try {
    assertSafeJsonKeys(raw)
    return schema.parse(raw)
  } catch {
    warnings.push('已跳过格式无效的扩展 ' + id + '。')
  }
}

function centerScript(script: z.infer<typeof scriptSchema>, origin: PointMm) {
  if (!origin.x && !origin.y) return script
  const shift = ([x, y, z]: Vec): Vec => [x - origin.x / 1000, y, z - origin.y / 1000]
  for (const path of Object.values(script.paths ?? {})) {
    path.points = path.points.map(point => Array.isArray(point) ? shift(point) : { ...point, pos: shift(point.pos) })
  }
  for (const actor of script.actors ?? []) {
    if (actor.position || !actor.path) actor.position = shift(actor.position ?? [0, 0, 0])
  }
  for (const shot of script.shots ?? []) {
    if ((shot.rig === 'fixed' || (shot.rig === 'dolly' && !shot.path)) && !shot.pos && !shot.eye) shot.pos = [0, 2, 8]
    if (shot.rig === 'firstLookAt' && !shot.eye) shot.eye = [0, 2, 8]
    if (shot.rig === 'crane' && !shot.from) shot.from = [0, 2, 8]
    const focus = shot.rig === 'orbit' ? [shot.center, shot.lookAt ?? shot.center] : shot.rig === 'chase' ? [shot.target ?? shot.actor] :
      shot.rig === 'crane' ? [shot.lookFrom ?? shot.lookAt, shot.lookTo ?? shot.lookFrom ?? shot.lookAt] :
      shot.rig === 'dolly' && shot.lookPath ? [] : [shot.lookAt]
    if (!shot.fallbackLookAt && focus.some(ref => !Array.isArray(ref))) shot.fallbackLookAt = [0, 0, 0]
    for (const key of ['pos', 'eye', 'from', 'to', 'lookFrom', 'lookTo', 'lookAt', 'center', 'target', 'fallbackLookAt'] as const) {
      const value = shot[key]
      if (Array.isArray(value)) shot[key] = shift(value)
    }
  }
  return script
}

// Variable-length unsigned run counts and zigzag millimetres keep even noisy signed grids compact.
function encodeRuns(runs: readonly number[]): string {
  const bytes: number[] = []
  for (let i = 0; i < runs.length; i++) {
    const n = runs[i]
    let value = i % 2 === 0 ? n : n < 0 ? -2 * n - 1 : 2 * n
    while (value >= 128) { bytes.push(128 + value % 128); value = Math.floor(value / 128) }
    bytes.push(value)
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.slice(i, i + 8192))
  return btoa(binary)
}

function surfaceOf(material: MaterialCategory) {
  switch (material) {
    case 'bridge-timber': case 'wood-floor': return 'wood'
    case 'basalt-floor': case 'stone-floor': case 'ground-rock': case 'ground-gravel': case 'path-cobble': return 'stone'
    default: return 'ground'
  }
}

function terrainData(view: WorldViewV2, origin: PointMm, terrain: TerrainProviderV2) {
  const relative = (p: PointMm) => [p.x - origin.x, p.y - origin.y]
  const patch = (ring: PointMm[], h: number, surface: string) => ({ ring: ring.map(relative), h, surface })
  const rank = { stairs: 3, ramp: 3, bridge: 2, road: 1 }
  const paths = view.paths.toSorted((a, b) => rank[b.kind] - rank[a.kind]).flatMap(path => {
    const deck = measurePathDeckMm(path)
    if (!deck) return []
    const from = deck.fromElevationMm
    const to = path.kind === 'bridge' || path.kind === 'road' ? path.toElevationMm ?? path.elevationMm : deck.toElevationMm
    const stairs = path.kind === 'stairs'
    const divisions = stairs ? path.stepCount ?? Math.max(2, Math.min(64, Math.round(Math.abs(to - from) / 180))) : 1
    const sections = [], levels = []
    for (const [i, stations] of deck.split(divisions).entries()) {
      const level = (d: number) => from + (to - from) * (stairs ? i / (divisions - 1) : d / deck.lengthMm)
      for (const [j, station] of stations.entries()) {
        // Neighbouring treads share a cross section, even when their heights jump.
        if (j || !sections.length) sections.push([station.left, station.center, station.right].map(relative))
        if (j) levels.push([level(stations[j - 1].distanceMm), level(station.distanceMm)])
      }
    }
    return [{ kind: path.kind, sections, levels }]
  })
  const field = view.floor.heightfield
  const grid = field && { origin: relative(field.originMm), step: field.cellSizeMm, cols: field.cols, rows: field.rows, runs: encodeRuns(field.rleMm) }
  const areas = view.terrainAreas.toSorted(terrainAreaOrder)
  const roadEnds = roadEndFootprintsMm(view).map(ring => ring.map(point => relative(point).map(value => Math.round(value * 1000) / 1000)))
  return { bounds: terrain.getBounds(), datum: view.floor.elevationMm, grid, paths, ...(roadEnds.length ? { roadEnds } : {}),
    rooms: view.rooms.map(r => patch(r.polygonMm, r.elevationMm, surfaceOf(r.floorMaterial))),
    areas: areas.map(a => patch(a.polygonMm, a.elevationMm, a.kind === 'water' ? 'water' : surfaceOf(a.material))) }
}

const terrainRuntime = String.raw`
function createTerrain(data) {
  const { bounds, datum, grid, rooms, areas, paths } = data
  let samples
  if (grid) {
    samples = new Int32Array(grid.rows * grid.cols)
    const bytes = atob(grid.runs)
    let cursor = 0, offset = 0
    const integer = () => {
      let value = 0, shift = 0, byte
      do {
        byte = bytes.charCodeAt(cursor++)
        value += (byte & 127) * 2 ** shift
        shift += 7
      } while (byte & 128)
      return value
    }
    while (cursor < bytes.length) {
      const count = integer(), value = integer()
      samples.fill(value % 2 ? -(value + 1) / 2 : value / 2, offset, offset + count)
      offset += count
    }
  }
  function relief(x, z) {
    if (!grid) return 0
    if (!Number.isFinite(x) || !Number.isFinite(z)) throw new RangeError('Expected finite sampling coordinates')
    const gx = Math.max(0, Math.min(grid.cols - 1, (x - grid.origin[0]) / grid.step))
    const gz = Math.max(0, Math.min(grid.rows - 1, (z - grid.origin[1]) / grid.step))
    const i = Math.min(Math.floor(gx), grid.cols - 2), j = Math.min(Math.floor(gz), grid.rows - 2)
    const at = j * grid.cols + i, next = at + grid.cols, tx = gx - i
    const a = samples[at] + (samples[at + 1] - samples[at]) * tx
    const b = samples[next] + (samples[next + 1] - samples[next]) * tx
    return a + (b - a) * (gz - j)
  }
  function extents(points) {
    let left = Infinity, right = -Infinity, back = Infinity, front = -Infinity
    for (const [x,z] of points) {
      left = Math.min(left,x); right = Math.max(right,x); back = Math.min(back,z); front = Math.max(front,z)
    }
    return [left,right,back,front]
  }
  function near([left,right,back,front], x, z, margin = 0) {
    return x >= left-margin && x <= right+margin && z >= back-margin && z <= front+margin
  }
  const roadEnds = (data.roadEnds ?? []).map(ring => ({ ring, box: extents(ring) }))
  for (const layer of [...rooms,...areas]) layer.box = extents(layer.ring)
  for (const path of paths) {
    path.spans = path.levels.map(([low,high],i) => {
      const points = [...path.sections[i], ...path.sections[i+1]]
      return { low, high, points, box: extents(points) }
    })
  }
  // Signed distance is negative inside a polygon. Exact edges also belong to a foundation.
  function distance(layer, x, z) {
    const points = layer.ring
    let inside = false, nearest = Infinity
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax,az] = points[j], [bx,bz] = points[i], dx = bx-ax, dz = bz-az
      const cross = dx * (z-az) - dz * (x-ax)
      if ((az > z) !== (bz > z) && (bz > az ? cross > 0 : cross < 0)) inside = !inside
      const length2 = dx*dx + dz*dz
      const t = length2 ? Math.max(0,Math.min(1,((x-ax)*dx + (z-az)*dz)/length2)) : 0
      nearest = Math.min(nearest, Math.hypot(x-(ax+t*dx), z-(az+t*dz)))
    }
    return inside ? -nearest : nearest
  }
  const layerAt = (list,x,z) => list.find(layer => near(layer.box,x,z) && distance(layer,x,z) < 1e-7)
  function ground(x,z) {
    let weights = 0, weightedHeight = 0
    for (const room of rooms) {
      if (!near(room.box,x,z,500)) continue
      const d = distance(room,x,z)
      if (d < 1e-7) return room.h
      if (d < 500) {
        const t = d / 500, blend = t*t*(3-2*t), weight = (1-blend)/Math.max(Number.EPSILON,blend)
        weights += weight; weightedHeight += weight * room.h
      }
    }
    const area = layerAt(areas,x,z)
    const base = area && (area.surface === 'water' || area.h !== datum) ? area.h : datum + relief(x,z)
    return (base + weightedHeight) / (1 + weights)
  }
  function triangle(x,z,a,b,c,end) {
    const bx = b[0]-a[0], bz = b[1]-a[1], cx = c[0]-a[0], cz = c[1]-a[1], det = bx*cz-bz*cx
    if (!det) return
    const u = ((x-a[0])*cz-(z-a[1])*cx)/det, v = (bx*(z-a[1])-bz*(x-a[0]))/det
    if (u >= -1e-10 && v >= -1e-10 && u+v <= 1+1e-10) return Math.max(0,Math.min(1,end ? u+v : u))
  }
  function deck(span,x,z) {
    if (!near(span.box,x,z)) return
    const [al,ac,ar,bl,bc,br] = span.points
    const t = triangle(x,z,al,bl,bc,true) ?? triangle(x,z,al,bc,ac,false)
      ?? triangle(x,z,ac,bc,br,true) ?? triangle(x,z,ac,br,ar,false)
    if (t !== undefined) return span.low + (span.high-span.low)*t
  }
  return {
    getBounds: () => ({ ...bounds }),
    getGroundHeightAt: (x,z) => ground(x*1000,z*1000)/1000,
    getHeightAt(x,z) {
      x *= 1000; z *= 1000
      let h = ground(x,z)
      for (const path of paths) if (path.kind !== 'road') {
        for (const span of path.spans) h = Math.max(h, deck(span,x,z) ?? -Infinity)
      }
      return h/1000
    },
    getSurfaceType(x,z) {
      x *= 1000; z *= 1000
      for (const path of paths) if (path.spans.some(span => deck(span,x,z) !== undefined)) return path.kind === 'ramp' ? 'stairs' : path.kind
      if (layerAt(roadEnds,x,z)) return 'road'
      return layerAt(rooms,x,z)?.surface ?? layerAt(areas,x,z)?.surface ?? 'ground'
    },
    isInsidePlayable(x,z) {
      if (!Number.isFinite(x) || !Number.isFinite(z) || x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return false
      x *= 1000; z *= 1000
      const area = layerAt(areas,x,z)
      if (area?.surface !== 'water' || datum-area.h <= 300 || layerAt(rooms,x,z)) return true
      const bed = ground(x,z)
      return paths.some(path => path.kind === 'bridge' && path.spans.some(span => (deck(span,x,z) ?? -Infinity) >= bed))
    },
  }
}`

const packRuntime = String.raw`
function instantiate(data, { THREE, EI }) {
  const terrain = createTerrain(data.terrain)
  const { atmosphere, physics, surfaceMaterials, animatedProps } = data
  const colliders = data.boxes.map(([id,tag,kind,minX,maxX,minY,maxY,minZ,maxZ]) => ({ id,tag,kind,minX,maxX,minY,maxY,minZ,maxZ }))
  const roadColors = { cobble: '#a8a298', dirt: '#98704d', marble: '#e5ded8', dungeon: '#696776', sandstone: '#cfad74', planks: '#aa744b' }
  const grassColors = { meadow: '#78ad54', wheat: '#d6b75d', snow: '#eaf1fb', desert: '#dcaf69', volcanic: '#4b4343', swamp: '#566849' }
  const fogDensity = { clear: 0.004, fog: 0.035, rain: 0.018, snow: 0.012 }
  const times = Object.entries({ dawn: [0xf1c8ab,0xffd9ac,1.5], noon: [0xbadff2,0xfff5e2,2.4],
    dusk: [0xd1998b,0xffb780,1.4], night: [0x263553,0xa5bee9,0.28] }).map(([id,[horizon,color,intensity]]) => ({ id,
    config: { sky: { horizon, zenith: id === 'night' ? 0x101831 : 0x6d92ab, stars: id === 'night' ? 0.9 : 0 },
      sun: { color,intensity }, hemisphere: { intensity: id === 'night' ? 0.6 : 1.4 } } }))
  const weathers = Object.entries(fogDensity).map(([id,density]) => ({ id, config: { fog: { density },
    particles: id === 'rain' || id === 'snow' ? { type: id } : null } }))
  function slotFor(name) {
    if (/^(terrain-ground|sloped-ground-skirt|distant-landscape|guide-ground)/.test(name)) return 'ground'
    if (/^(road-ribbon|path-|stair-tread|ramp-wedge)/.test(name)) return 'road'
    if (/^wall-/.test(name)) return 'wall'
    if (/^(room-floor|bridge-)/.test(name)) return 'wood'
    if (/^(roof-|flat-roof-|pitched-roof-|parapet-)/.test(name)) return 'roof'
  }
  function styleMeshes(group, style, ctx, originals, variants) {
    const uniforms = ctx.world?.scene?.userData?.worldkitFow
    const seasons = { autumn: '#cead70', winter: '#e4edf0', blight: '#69635a' }
    group.traverse(node => {
      if (!node.isMesh) return
      const slot = slotFor(node.name)
      const color = surfaceMaterials?.slots[slot]?.color ?? (slot === 'road' ? roadColors[style.road] : slot === 'ground' ? grassColors[style.grass] ?? seasons[style.season] : undefined)
      if (!originals.has(node)) originals.set(node,node.material)
      const original = originals.get(node)
      function materialFor(material) {
        if (!material) return material
        // WorldKit patches standard meshes itself. Shader water uses the same live uniform handles.
        if (uniforms && material.uniforms) Object.assign(material.uniforms, uniforms)
        if (!color || !material.color) return material
        let tints = variants.get(material)
        if (!tints) { tints = new Map(); variants.set(material,tints) }
        if (!tints.has(slot)) {
          const tinted = material.clone()
          ctx.track?.(material); ctx.track?.(tinted)
          tints.set(slot,tinted)
        }
        const tinted = tints.get(slot)
        tinted.color.set(color)
        if (uniforms && tinted.uniforms) Object.assign(tinted.uniforms,uniforms)
        return tinted
      }
      node.material = Array.isArray(original) ? original.map(materialFor) : materialFor(original)
    })
  }
  function fallback() {
    const group = new THREE.Group(), { minX,maxX,minZ,maxZ } = terrain.getBounds()
    group.name = 'sceneweave-offline-guide'
    const width = maxX-minX, depth = maxZ-minZ
    const plane = new THREE.PlaneGeometry(width,depth,Math.min(64,Math.ceil(width)),Math.min(64,Math.ceil(depth)))
    plane.rotateX(-Math.PI/2)
    const vertices = plane.attributes.position
    for (let i = 0; i < vertices.count; i++) vertices.setY(i, terrain.getGroundHeightAt(vertices.getX(i),vertices.getZ(i)))
    plane.computeVertexNormals()
    const ground = new THREE.Mesh(plane,new THREE.MeshStandardMaterial({ color: 0x77856d }))
    ground.name = 'guide-ground'; ground.receiveShadow = true; group.add(ground)
    if (colliders.length) {
      const boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial({ color: 0x866e52, wireframe: true }),colliders.length)
      const transform = new THREE.Object3D()
      colliders.forEach((b,i) => {
        transform.position.set((b.minX+b.maxX)/2,(b.minY+b.maxY)/2,(b.minZ+b.maxZ)/2)
        transform.scale.set(b.maxX-b.minX,b.maxY-b.minY,b.maxZ-b.minZ); transform.updateMatrix(); boxes.setMatrixAt(i,transform.matrix)
      })
      boxes.name = 'collider-guide'; group.add(boxes)
    }
    if (data.masks?.length) {
      const material = new THREE.MeshBasicMaterial({ color: 0x15181c, side: THREE.DoubleSide, depthWrite: true })
      for (const rings of data.masks) {
        const [outer, ...holes] = rings.map(ring => ring.map(([x,z]) => new THREE.Vector2(x,-z)))
        const shape = new THREE.Shape(outer)
        shape.holes = holes.map(hole => new THREE.Path(hole))
        const geometry = new THREE.ExtrudeGeometry(shape,{ depth: 2.65, bevelEnabled: false })
        geometry.rotateX(-Math.PI/2)
        const mask = new THREE.Mesh(geometry,material)
        mask.name = 'player-privacy-mask'; mask.userData.privacyMask = true
        mask.position.y = data.terrain.datum / 1000; group.add(mask)
      }
    }
    return group
  }
  function fitClipModel(model, p) {
    const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3())
    if (box.isEmpty()) return
    const scale = Math.min(...size.toArray().map((extent,i) => extent > 0 ? p.size[i]/extent : Infinity))
    if (Number.isFinite(scale)) model.scale.multiplyScalar(scale)
    box.setFromObject(model)
    model.position.sub(box.getCenter(new THREE.Vector3()).setY(box.min.y))
    model.position.y += p.lift / p.sc
  }
  const assets = Object.fromEntries(animatedProps.map(p => [p.k, p.src ? {
    type: 'glb', src: p.src, defaultClip: p.clip, onLoaded(model) { fitClipModel(model,p) },
  } : { type: 'procedural', build() {
    const root = new THREE.Group()
    const shape = new THREE.Mesh(new THREE.BoxGeometry(...p.size),new THREE.MeshStandardMaterial({ color: 0x968164 }))
    shape.name = 'sceneweave-prop-guide'; shape.position.y = p.size[1]/2 + p.lift/p.sc
    root.add(shape); return root
  } }]))
  function applySceneweaveExtras(world) {
    const immediate = { immediate: true }
    world.setTime(atmosphere.timeOfDay,immediate); world.setWeather(atmosphere.weather,immediate)
    world.setSeason(atmosphere.season); world.setSkyEffect(atmosphere.skyEffect)
    const weather = atmosphere.weatherConfig
    if (weather && weather.enabled !== false) {
      const type = { embers: 'fireflies', spores: 'dust' }[weather.type] ?? weather.type
      const config = { ...weather, type }; delete config.enabled
      if (weather.fogDensity !== undefined) config.fogDensity = weather.fogDensity > 0 ? weather.fogDensity/fogDensity[atmosphere.weather] : 1
      world.setWeatherConfig(config)
    } else world.setWeatherConfig(null)
    if (physics) world.setPhysicsConfig(physics)
    if (surfaceMaterials) world.setSurfaceStyle({ road: surfaceMaterials.roadStyle, grass: surfaceMaterials.grassStyle })
    if (animatedProps.length) world.setProps(animatedProps)
  }
  function build(ctx) {
    const root = new THREE.Group(), world = ctx.world
    root.userData.colliders = colliders
    let disposed = false, scenery, pending = []
    const attached = [], mixers = []
    const originals = new WeakMap(), variants = new Map()
    let style = { road: surfaceMaterials?.roadStyle, grass: surfaceMaterials?.grassStyle, season: atmosphere.season }
    const restyle = next => {
      style = { ...style, ...next }
      if (scenery) styleMeshes(scenery,style,ctx,originals,variants)
    }
    root.userData.applySurfaceStyle = restyle
    function attachAnimated(dt) {
      pending = pending.filter(({ p,node,clips }) => {
        const holder = world?.getPropObject?.(p.id)
        if (!holder) return true
        if (p.src) {
          if (holder.userData.assetStatus === 'loading') return true
          if (holder.userData.assetStatus === 'ready') node.visible = false
          return false
        }
        const guide = holder.getObjectByName('sceneweave-prop-guide')
        if (guide) guide.visible = false
        node.position.set(0,p.lift/p.sc,0); node.rotation.y = 0; node.scale.setScalar(1); holder.add(node)
        attached.push(node)
        const clip = p.clip && clips.find(c => c.name === p.clip)
        if (clip) { const mixer = new THREE.AnimationMixer(node); mixer.clipAction(clip).play(); mixers.push(mixer) }
        return false
      })
      for (const mixer of mixers) mixer.update(dt)
    }
    const portals = data.portals.map(p => {
      const marker = new THREE.Mesh(new THREE.RingGeometry(p.radiusM*0.8,p.radiusM,32),new THREE.MeshBasicMaterial({ color: 0xe3b568, side: THREE.DoubleSide }))
      marker.rotation.x = -Math.PI/2; marker.position.set(p.x,terrain.getHeightAt(p.x,p.z)+0.035,p.z); root.add(marker)
      return { ...p, radius: p.radiusM, object: marker }
    })
    const triggers = data.triggers.map(t => {
      let fired = false
      return { ...t, radius: t.radiusM, onEnter(event) {
        if (t.once && fired) return
        fired = true; world?.bus?.emit('sceneweaveTrigger',{ ...event, message: t.message }); EI?.toast?.(t.message)
      } }
    })
    function unmount() {
      if (disposed) return
      disposed = true
      for (const mixer of mixers) { mixer.stopAllAction(); mixer.uncacheRoot(mixer.getRoot()) }
      for (const node of attached) { node.removeFromParent(); ctx.resources?.dispose(node) }
      pending = []
    }
    ctx.onDispose?.(unmount)
    const ready = (async () => {
      try {
        const model = await EI.loadModel(data.staticGlbAssetName)
        if (!model?.scene?.isObject3D) throw new Error('Invalid GLB scene')
        if (disposed) { ctx.resources?.dispose(model.scene); return }
        scenery = model.scene
        scenery.position.x -= data.centerM[0]; scenery.position.z -= data.centerM[1]
        const propNodes = []
        scenery.traverse(n => { if (n.userData?.name === 'prop' || /^prop(?:_?\d+)?$/.test(n.name)) propNodes.push(n) })
        pending = animatedProps.flatMap(p => propNodes[p.index] ? [{ p, node: propNodes[p.index], clips: model.animations ?? [] }] : [])
        attachAnimated(0)
      } catch {
        if (disposed) return
        scenery = fallback()
      }
      root.add(scenery); restyle(style)
    })()
    return { root, terrain, colliders, portals, triggers, update: attachAnimated, unmount, ready }
  }
  const zone = { id: data.zoneId, name: data.zoneName, label: data.zoneName, terrain, build }
  return { id: data.packId, name: data.name, label: data.name, version: '1.0.0', zones: [zone], assets, times, weathers,
    atmosphere, physics, surfaceMaterials, animatedProps, applySceneweaveExtras,
    applySurfaceStyle(style,{ zone }) { zone?.root.userData.applySurfaceStyle?.(style) },
    applySeason(season,{ zone }) { zone?.root.userData.applySurfaceStyle?.({ season }) },
  }
}`

function fileSlug(name: string) {
  const slug = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '')
  return [...slug].slice(0, 48).join('').replace(/-+$/, '') || 'scene'
}

function inlineJson(value: unknown) {
  // HTML parsers recognize closing script tags even in quoted JavaScript strings.
  return JSON.stringify(value).replace(/[<\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

const forbiddenApis = [
  ['Three.js import', /(?:\bimport\s*(?:\(\s*)?|\bfrom\s*)['"]three(?:['"/])/],
  ['fetch', /\bfetch\s*\(/], ['XMLHttpRequest', /\bnew\s+XMLHttpRequest\b/],
  ['WebSocket', /\bnew\s+WebSocket\b/], ['EventSource', /\bnew\s+EventSource\b/],
  ['navigator.sendBeacon', /\bnavigator\.sendBeacon\b/], ['document.cookie', /\bdocument\.cookie\b/],
  ['indexedDB', /\bindexedDB\b/], ['localStorage', /\blocalStorage\b/], ['sessionStorage', /\bsessionStorage\b/],
] as const

function checkHtml(html: string, filename: string) {
  const bytes = new TextEncoder().encode(html).byteLength
  const forbiddenApiHits = forbiddenApis.filter(([, pattern]) => pattern.test(html)).map(([api]) => api)
  if (bytes >= htmlLimit) throw new RangeError(filename + ' 为 ' + bytes + ' 字节，回声岛要求单个 HTML 小于 409600 字节。请拆分楼层或简化场景。')
  if (forbiddenApiHits.length) throw new Error(filename + ' 含回声岛禁用的 API 字样：' + forbiddenApiHits.join('、'))
  return { bytes, forbiddenApiHits }
}

type ClipAsset = { assetId: string; filename: string }
export interface WorldKitZoneCompiled {
  slug: string
  staticGlbAssetName: string
  clipAssets: ClipAsset[]
  zonePackJs: string
  echoisPackHtml: string
  starterRoomHtml: string
  echoisJson: string
  directorScriptJson?: string
  readmeMd: string
  lintReport: { echoisPackHtmlBytes: number; under400KiB: boolean; forbiddenApiHits: string[]; warnings: string[] }
}

function roomHtml(director?: z.infer<typeof scriptSchema>) {
  const playback = director ? `
  const directorKit = await EI.use('director')
  const director = directorKit.createDirector({ ...world, container }, { EI })
  const removeFrame = world.onBeforeRender(({ dt }) => director.update(dt))
  cleanups.push(() => { removeFrame(); director.dispose() })
  const play = document.getElementById('play')
  play.disabled = false
  play.onclick = async () => {
    try { await director.audio.unlock(); await director.play(${inlineJson(director)}) }
    catch (error) { status.textContent = String(error.message ?? error) }
  }` : ''
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body,#stage{height:100%;margin:0}#controls{position:absolute;top:0.5rem;left:0.5rem;font:16px sans-serif;color:white;background:#262622cc}#controls:empty{display:none}</style>
<div id="stage"></div><div id="controls">${director ? '<button id="play" disabled>播放分镜</button>' : ''}<span id="status" role="status"></span></div>
<script type="module">
const status = document.getElementById('status'), cleanups = []
window.addEventListener('pagehide', () => { for (const stop of cleanups.reverse()) stop() }, { once: true })
try {
  await EI.ready
  const kit = await EI.use('worldkit')
  const pack = await EI.use('sceneweave-pack').catch(error => {
    if (error.code === 'NOT_DECLARED') return EI.use('sceneweave_pack')
    throw error
  })
  const container = document.getElementById('stage')
  const world = kit.createWorld(container, { pack, zone: pack.zones[0].id })
  cleanups.push(() => world.dispose())
  pack.applySceneweaveExtras(world)
  cleanups.push(world.on('portalClick', ({ targetZoneId, label }) => {
    const current = world.assets.getPack()
    const target = [current, ...world.assets.listPacks()].find(p => p?.zones?.some(zone => zone.id === targetZoneId))
    if (!target) { status.textContent = label + ' · 请先安装目标区域 ' + targetZoneId; return }
    if (current === target) world.switchZone(targetZoneId)
    else world.usePack(target.id,{ zone: targetZoneId })
    target.applySceneweaveExtras?.(world)
  }))${playback}
} catch (error) { status.textContent = String(error.message ?? error) }
</script></html>
`
}

/** Compile only a floor already selected and filtered by filterWorldForAudience. */
export function compileWorldKitZoneBundle(view: WorldViewV2): WorldKitZoneCompiled {
  if (view.audience !== 'gm' && view.audience !== 'player') throw new TypeError('WorldKit export requires a view from filterWorldForAudience')
  const { x, y, width, height } = view.boundsMm
  const origin = { x: x + width / 2, y: y + height / 2 }
  const terrain = createTerrainProvider(view, { centered: true })
  const colliders = compileColliders(view, { centered: true, terrain })
  const slug = fileSlug(view.name), staticGlbAssetName = 'echois-' + slug + '-static.glb'
  const warnings: string[] = []
  const gameplay = readSlice(view, 'worldkit-gameplay', gameplaySchema, warnings)
  const plus = readSlice(view, 'atmosphere-plus', atmosphereSchema, warnings)
  const surfaceMaterials = readSlice(view, 'surface-materials', surfaceSchema, warnings)
  const director = readSlice(view, 'director', directorSchema, warnings)
  const script = director?.script && (view.audience === 'gm' || director.publishToPlayer === true) ? centerScript(director.script, origin) : undefined
  const center = (xMm: number, yMm: number) => ({ x: (xMm - origin.x) / 1000, z: (yMm - origin.y) / 1000 })
  const masks = view.audience === 'player' && view.privacyMasks.length ? view.privacyMasks.map(mask =>
    [mask.outerMm, ...mask.holesMm].map(ring => ring.map(point => [(point.x - origin.x) / 1000, (point.y - origin.y) / 1000]))) : undefined
  const portals = gameplay?.portals.filter(p => view.audience === 'gm' || !p.secret || p.revealed)
    .map(p => ({ id: p.id, label: p.label, ...center(p.xMm, p.yMm), radiusM: p.radiusMm / 1000, targetZoneId: p.targetZoneId })) ?? []
  const triggers = gameplay?.triggers.filter(t => view.audience === 'gm' || !t.gmOnly)
    .map(t => ({ id: t.id, label: t.label, ...center(t.xMm, t.yMm), radiusM: t.radiusMm / 1000, message: t.message, once: t.once ?? true })) ?? []
  const atmosphere = { timeOfDay: mapClock(view.environment).period, weather: view.environment.weather, season: plus?.season ?? 'spring',
    skyEffect: plus?.skyEffect ?? 'auto', weatherConfig: plus?.weatherConfig, stageMode: view.environment.stageMode ?? 'plinth' }
  const raisedFloor = hasNonZeroHeightfield(view.floor.heightfield)
  const clipFiles = new Map<string, string>()
  const animatedProps = view.props.flatMap((prop, index) => {
    const an = plus && Object.hasOwn(plus.propMotions, prop.id) ? plus.propMotions[prop.id] : undefined
    const clip = plus && Object.hasOwn(plus.propClips, prop.id) ? plus.propClips[prop.id] : undefined
    if ((!an || an === 'none') && !clip) return []
    const { x, z } = center(prop.positionMm.x, prop.positionMm.y)
    let src: string | undefined
    if (clip) {
      const id = prop.modelAssetId
      if (id && Object.hasOwn(view.assets, id) && view.assets[id].mimeType === 'model/gltf-binary' && view.assets[id].dataUrl?.startsWith('data:model/gltf-binary;base64,')) {
        src = clipFiles.get(id) ?? 'echois-' + slug + '-clip-' + (clipFiles.size + 1) + '.glb'
        clipFiles.set(id, src)
      } else warnings.push('摆件「' + prop.name + '」的动画 ' + clip + ' 需要静态 GLB 内含同名轨道。')
    }
    const base = raisedFloor && !prop.roomId
      ? terrain.getGroundHeightAt(x, z) + (prop.elevationMm - view.floor.elevationMm) / 1000 : prop.elevationMm / 1000
    return [{ id: prop.id, k: 'sceneweave-prop-' + index, lb: prop.name, index, x, z, r: -prop.rotationDeg, sc: prop.scale ?? 1,
      lift: base - terrain.getHeightAt(x, z), size: [prop.sizeMm.width, prop.sizeMm.height, prop.sizeMm.depth].map(v => Math.max(0.05, v / 1000)),
      an: an === 'none' ? undefined : an, clip, src }]
  })
  const clipAssets = Array.from(clipFiles, ([assetId, filename]) => ({ assetId, filename }))
  const data = { packId: 'sceneweave-' + slug, name: view.name, zoneId: view.floor.id, zoneName: view.floor.name, staticGlbAssetName,
    centerM: [origin.x / 1000, origin.y / 1000], terrain: terrainData(view, origin, terrain),
    boxes: colliders.map(b => [b.id, b.tag, b.kind, b.minX, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ]),
    masks, portals, triggers, physics: gameplay?.physics, atmosphere, surfaceMaterials, animatedProps }
  const runtime = terrainRuntime + '\n' + packRuntime + '\n'
  const factory = 'function createSceneweaveZonePack({ THREE, EI }) {\n  return instantiate(' + inlineJson(data) + ', { THREE, EI })\n}\n'
  const zonePackJs = runtime + 'export ' + factory
  const echoisPackHtml = '<!doctype html><meta charset="utf-8">\n<script type="ei/export">\n' + runtime + factory + 'return createSceneweaveZonePack({ THREE, EI })\n</script>\n'
  const starterRoomHtml = roomHtml(script)
  const { bytes, forbiddenApiHits } = checkHtml(echoisPackHtml, 'echois-pack.html')
  const starterBytes = checkHtml(starterRoomHtml, 'starter-room.html').bytes
  if (bytes > htmlTarget) warnings.push('主题包 HTML 超过 35 KiB 建议体积，实际为 ' + bytes + ' 字节。')
  const uses = { worldkit: WORLDKIT_CORE_REF, ...(script && { director: WORLDKIT_DIRECTOR_REF }),
    'sceneweave-pack': { sbid: 'REPLACE_WITH_PACK_ID', ver: '1' } }
  const echoisJson = JSON.stringify({ title: view.name, entry: 'starter-room.html', eiVersion: 2, uses }, null, 2)
  const uploads = [staticGlbAssetName, ...clipFiles.values()].map(file => '`' + file + '`').join('、')
  const readmeMd = [ '# 回声岛 WorldKit 发布', '',
    '1. 将 ' + uploads + ' 按原文件名上传到回声岛 3D 素材库。每个 GLB 上限为 32 MiB，模型占用 HTML 预算 0 字节。缺少静态模型时，房间会显示地面与碰撞轮廓。',
    '2. 新建独立主题作品，把 echois-pack.html 粘贴到一个代码节点，依赖留空。发布后记下作品 ID 与版本号。',
    '3. 在下游房间导入 echois.json 的平级依赖，把 sceneweave-pack 的 sbid 和 ver 改为上一步的值，再粘贴 starter-room.html。' + (script ? '点击「播放分镜」播放内置剧本，独立副本见 director-script.json。' : ''), '',
    '主题节点 ' + bytes + ' 字节，房间节点 ' + starterBytes + ' 字节。按 UTF-8 计算，每个节点必须小于 409600 字节，主题节点建议不超过 35840 字节。',
    '当前受众为' + (view.audience === 'player' ? '玩家' : '主持人') + '。zone-pack.js 也可作为独立 ES 模块使用。', '',
  ].join('\n')
  return { slug, staticGlbAssetName, clipAssets, zonePackJs, echoisPackHtml, starterRoomHtml, echoisJson,
    ...(script && { directorScriptJson: JSON.stringify(script, null, 2) }), readmeMd,
    lintReport: { echoisPackHtmlBytes: bytes, under400KiB: bytes < htmlLimit, forbiddenApiHits, warnings } }
}
