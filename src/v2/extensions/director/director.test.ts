import { describe, expect, it, vi } from 'vitest'
import type * as THREE from 'three'
import { createBlankWorld, ExtensionRegistry, filterWorldForAudience, WorldStore, type WorldViewV2 } from '@sceneweave/core'
import { createTerrainProvider } from '@sceneweave/terrain'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import directorPlugin, {
  directorCore, validateWorldKitDirectorScript, worldKitDirectorScriptV1Schema,
  type DirectorEase, type DirectorExtensionState, type DirectorPathV1, type DirectorShotV1, type DirectorVec3, type WorldKitDirectorScriptV1,
} from './index.js'
import { getDirectorPlayback } from './playback.js'
import { createPresetDirectorScript, evaluateDirectorFrame, evaluateEase, sampleDirectorPath, serializeWorldKitDirectorJson } from './script.js'

// Only the test harness supplies the engine. Loading the package itself has no Three runtime import.
const three = await vi.importActual<typeof THREE>('three')
const mount = await directorPlugin.load3d()
const base: WorldKitDirectorScriptV1 = { schemaVersion: 1, id: 'test', title: '夜航', duration: 8 }
const viewFor = (audience: 'gm' | 'player' = 'gm') => filterWorldForAudience(createBlankWorld(), audience)
function approxVec(actual: DirectorVec3, expected: DirectorVec3, precision = 8) {
  expected.forEach((v, i) => expect(actual[i]).toBeCloseTo(v, precision))
}
const project = (script: WorldKitDirectorScriptV1): DirectorExtensionState => ({ script, showPaths: true, publishToPlayer: false })
function sceneContext(view: WorldViewV2 | null, state: DirectorExtensionState | undefined) {
  const scene = new three.Scene(), camera = new three.PerspectiveCamera(43, 1.6, 0.05, 500)
  camera.position.set(19, 26, -8)
  const controls = { enabled: true, target: new three.Vector3(4, 1, 6) }
  camera.lookAt(controls.target)
  return { three, scene, camera, controls, view, state }
}

const complete: WorldKitDirectorScriptV1 = {
  ...base, lockInput: false, hideHud: false, restoreCamera: false, cameraFar: 900,
  paths: { route: { type: 'linear', closed: false, tension: 0.4, bankStrength: 0.8, maxBank: 0.6,
    points: [[10, 2, -3], { pos: [18, 4, 5], t: 4, roll: 0.12 }] } },
  actors: [{ id: 'guide', type: 'glb', src: 'echois-guide.glb', clip: 'walk', path: 'route', startTime: 0, endTime: 8,
    position: [10, 1, 3], rotation: [0.2, 0.4, 0.6], scale: 1.4, color: 0xfac765 }],
  shots: [
    { rig: 'fixed', pos: [12, 4, -2], eye: [13, 5, -1], lookAt: [10, 2, 0], drift: [0, 1, 2], start: 0, end: 4, fov: [52, 67] },
    { rig: 'crane', from: [14, 3, 0], to: [16, 9, 3], lookFrom: { actor: 'guide', offset: [1, 0, 0] }, lookTo: [15, 2, 3], start: 4, end: 6 },
    { rig: 'orbit', center: [10, 2, 4], radius: 3, startAngle: -1, endAngle: 2, start: 6, end: 7 },
    { rig: 'chase', target: [18, 2, 4], offset: [1, 2, 3], fallbackLookAt: [15, 1, -3], start: 7, end: 8 },
  ],
  tracks: [
    { type: 'letterbox', start: 0, end: 8, size: 0.12, fadeIn: 2, fadeOut: 1 },
    { type: 'fade', start: 0, end: 2, from: 1, to: 0, color: '#182433', ease: 'in' },
    { type: 'vignette', start: 0, end: 8, intensity: 0.4 },
    { type: 'title', start: 0, end: 3, text: '标题', subText: '副标题', alpha: 0.8, font: 'serif', fadeIn: 2 },
    { type: 'subtitle', start: 1, end: 3, text: '岸灯', alpha: 0.7 },
    { type: 'shake', start: 5, end: 6, frequency: 12, intensity: 0.1 },
    { type: 'audio', at: 2, src: 'echois-theme', volume: 0.4, loop: true },
    { type: 'env', at: 3, weather: 'rain', fog: { near: 3, far: 25 }, skyTexture: 'echois-sky' },
    { type: 'actorClip', at: 4, actor: 'guide', clip: 'land', fade: 0.2 },
    { type: 'event', at: 8, name: 'arrived', payload: { pos: [10, 2, 7], flags: [true, null] } },
  ],
}

describe('WorldKit Director v1 wire format', () => {
  it('round-trips nested payloads, point metadata, factory options, defaults and every built-in track without mutating the input', () => {
    const before = structuredClone(complete)
    expect(validateWorldKitDirectorScript(complete)).toMatchObject({ ok: true })
    expect(JSON.parse(serializeWorldKitDirectorJson(complete))).toEqual(before)
    expect(JSON.parse(serializeWorldKitDirectorJson(base))).toEqual(base)
    expect(complete).toEqual(before)
    expect(directorCore.parse({ script: base })).toEqual({ script: base, publishToPlayer: false, showPaths: true })
  })
  it.each([
    { schemaVersion: 2 }, { id: ' ' }, { duration: 0 }, { duration: Infinity },
    { shots: [{ rig: 'camera', start: 0, end: 1 }] }, { shots: [{ rig: 'fixed', start: 2, end: 2 }] },
    { shots: [{ rig: 'dolly', start: 0, end: 9 }] }, { shots: [{ rig: 'dolly', start: 0, end: 2, path: 'missing' }] },
    { paths: { a: { points: [[0, 0, 0]] } } }, { paths: { a: { points: [[0, 0, 0], [1, 2]] } } },
    { paths: { a: { points: [{ t: 2, pos: [0, 0, 0] }, { t: 2, pos: [1, 0, 0] }] } } },
    { actors: [{ id: 'a', type: 'group' }, { id: 'a', type: 'beacon' }] }, { actors: [{ id: 'a', type: 'group', startTime: 2, endTime: 1 }] },
    { tracks: [{ type: 'audio', at: 2 }] }, { tracks: [{ type: 'env', at: 0, start: 1 }] },
    { tracks: [{ type: 'event', at: 9, name: 'late' }] }, { tracks: [{ type: 'event', at: 1, name: '' }] },
    { tracks: [{ type: 'subtitle', start: 0, end: 1, at: 0 }] }, { tracks: [{ type: 'title', start: 0, end: 1, text: 25 }] },
    { tracks: [{ type: 'custom', at: 1 }] }, { tracks: [{ type: 'env', at: 1, fog: { color: NaN } }] },
  ])('reports invalid wire data with a field diagnostic', patch => {
    const result = validateWorldKitDirectorScript({ ...base, ...patch })
    expect(result.ok).toBe(false)
    expect(result.errors[0]).toBeTruthy()
    expect(() => serializeWorldKitDirectorJson({ ...base, ...patch } as WorldKitDirectorScriptV1)).toThrow()
  })
  it('rejects unsafe nested keys, cycles and accessors before evaluating them', () => {
    const data = JSON.parse('{"type":"event","at":1,"name":"payload","payload":{"__proto__":{"published":true}}}')
    expect(validateWorldKitDirectorScript({ ...base, tracks: [data] }).ok).toBe(false)
    const circular: Record<string, unknown> = {}; circular.self = circular
    expect(validateWorldKitDirectorScript({ ...base, extra: circular }).ok).toBe(false)
    let read = false
    const accessor = Object.defineProperty({ ...base }, 'title', { get() { read = true; return 'private' } })
    expect(validateWorldKitDirectorScript(accessor).ok).toBe(false)
    expect(read).toBe(false)
  })
  it('centers every absolute X/Z position in metres while preserving relative values, cue data and height', () => {
    const view = viewFor(); view.boundsMm = { x: -10000, y: 32000, width: 6000, height: 8000 }
    view.floor.elevationMm = 8000
    const before = structuredClone(complete)
    const exported = worldKitDirectorScriptV1Schema.parse(JSON.parse(serializeWorldKitDirectorJson(complete, { centeredForView: view })))
    const shift = ([x, y, z]: DirectorVec3) => [x + 7, y, z - 36]
    expect(exported.paths!.route.points).toEqual([[17, 2, -39], { pos: [25, 4, -31], t: 4, roll: 0.12 }])
    expect(exported.actors![0]).toEqual({ ...complete.actors![0], position: [17, 1, -33] })
    for (const [i, shot] of complete.shots!.entries()) {
      for (const key of ['pos', 'eye', 'lookAt', 'center', 'from', 'to', 'lookFrom', 'lookTo', 'target', 'fallbackLookAt'] as const) {
        const value = shot[key]
        if (value !== undefined) expect(exported.shots![i][key]).toEqual(Array.isArray(value) ? shift(value) : value)
      }
    }
    expect(exported.shots![0].drift).toEqual(complete.shots![0].drift)
    expect(exported.shots![3].offset).toEqual([1, 2, 3])
    expect(exported.tracks).toEqual(complete.tracks)
    for (const t of [0, 2.5, 4.5, 6.5, 7.5]) {
      const a = evaluateDirectorFrame(complete, t).camera!, b = evaluateDirectorFrame(exported, t).camera!
      approxVec(b.pos, shift(a.pos) as DirectorVec3); approxVec(b.lookAt, shift(a.lookAt) as DirectorVec3)
    }
    expect(complete).toEqual(before)
  })
  it('preserves implicit camera and actor anchors after centering, and preserves the wire shape for a zero shift', () => {
    const rigs = ['fixed', 'orbit', 'crane', 'chase', 'dolly', 'firstLookAt'] as const
    const view = viewFor()
    for (const rig of rigs) {
      const s: WorldKitDirectorScriptV1 = { ...base, shots: [{ rig, start: 0, end: 8 }] }
      view.boundsMm = { x: 13000, y: -16500, width: 4000, height: 3000 }
      const centered = JSON.parse(serializeWorldKitDirectorJson(s, { centeredForView: view })) as WorldKitDirectorScriptV1
      const original = evaluateDirectorFrame(s, 3).camera!, moved = evaluateDirectorFrame(centered, 3).camera!
      for (const key of ['pos', 'lookAt'] as const) approxVec(moved[key], [original[key][0] - 15, original[key][1], original[key][2] + 15])
      view.boundsMm = { x: -2000, y: -1500, width: 4000, height: 3000 }
      expect(JSON.parse(serializeWorldKitDirectorJson(s, { centeredForView: view }))).toEqual(s)
    }
  })
})

describe('spline and frame sampling', () => {
  it.each<[DirectorEase, number]>([['linear', 0.25], ['in', 0.0625], ['out', 0.4375], ['inOut', 0.125], ['smoothstep', 0.15625],
    ['cubicIn', 0.015625], ['cubicOut', 0.578125], ['cubicInOut', 0.0625]])('evaluates %s easing at and beyond its endpoints', (ease, quarter) => {
    expect(evaluateEase(ease, 0.25)).toBeCloseTo(quarter)
    expect(evaluateEase(ease, 2)).toBe(1); expect(evaluateEase(ease, -2)).toBe(0)
  })
  it('uses travel distance on uneven linear segments and closes a loop exactly once', () => {
    const path: DirectorPathV1 = { type: 'linear', points: [[0, 2, 0], [1, 2, 0], [1, 2, 9]] }
    expect(sampleDirectorPath(path, -1)).toEqual({ pos: [0, 2, 0], tangent: [1, 0, 0] })
    approxVec(sampleDirectorPath(path, 0.5).pos, [1, 2, 4]); approxVec(sampleDirectorPath(path, 0.5).tangent, [0, 0, 1])
    approxVec(sampleDirectorPath(path, 2).pos, [1, 2, 9])
    const loop = { ...path, closed: true, points: [...path.points, path.points[0]] }
    expect(sampleDirectorPath(loop, 1).pos).toEqual(sampleDirectorPath(loop, 0).pos)
    const same: DirectorPathV1 = { points: [[2, 3, 4], [2, 3, 4]] }
    expect(sampleDirectorPath(same, 0.5)).toEqual({ pos: [2, 3, 4], tangent: [0, 0, 1] })
  })
  it('reproduces WorldKit v1 reference samples for open and closed centripetal curves', () => {
    const curve: DirectorPathV1 = { points: [[1, 2, 0], [4, -1, 7], [-2, 3, 9], [9, 0, 12]] }
    const p = sampleDirectorPath(curve, 0.19)
    approxVec(p.pos, [3.3267204815, -0.1795516587, 4.2516638740]); approxVec(p.tangent, [0.4214760978, -0.4002612304, 0.8137252893])
    curve.closed = true
    const q = sampleDirectorPath(curve, 0.8)
    approxVec(q.pos, [6.2869056721, 0.8403164317, 6.6286475725]); approxVec(q.tangent, [-0.5634975945, 0.1667169857, -0.8091204531])
    approxVec(sampleDirectorPath(curve, 0).tangent, sampleDirectorPath(curve, 1).tangent)
    curve.points[0] = [44, 12, 8]
    expect(sampleDirectorPath(curve, 1).pos).toEqual([44, 12, 8])
  })
  it.each([0.2, 2])('hits normalized and absolute waypoint clocks at their specified times (%s)', key => {
    const duration = 8, middle: DirectorVec3 = [1, 3, 5]
    const path: DirectorPathV1 = { points: [{ pos: [0, 0, 0], t: 0 }, { pos: middle, t: key }, { pos: [12, 9, 8], t: key > 1 ? 6 : 1 }] }
    const script: WorldKitDirectorScriptV1 = { ...base, paths: { p: path }, shots: [{ rig: 'dolly', start: 0, end: duration, path: 'p', lookPath: 'p' }] }
    const f = evaluateDirectorFrame(script, key > 1 ? key : key * duration).camera!
    approxVec(f.pos, middle); approxVec(f.lookAt, middle)
  })
  it('evaluates camera, letterbox, title/subtitle envelopes, vignette and fade, including reverse seeks and overlapping tracks', () => {
    const frame = evaluateDirectorFrame(complete, 1)
    expect(frame.camera).toEqual({ pos: [12, 4.25, -1.5], lookAt: [10, 2, 0], fov: 55.75 })
    expect(frame.letterbox).toBeCloseTo(0.06); expect(frame.fade).toEqual({ opacity: 0.75, color: '#182433' })
    expect(frame.vignette).toBe(0.4); expect(frame.title).toEqual({ text: '标题', subText: '副标题', alpha: 0.4 })
    expect(evaluateDirectorFrame(complete, 2).subtitle).toEqual({ text: '岸灯', alpha: 0.7 })
    expect(evaluateDirectorFrame(complete, 7).title).toBeUndefined(); expect(evaluateDirectorFrame(complete, 1)).toEqual(frame)
    expect(evaluateDirectorFrame({ ...base, tracks: [{ type: 'fade', start: 0, end: 8 }, { type: 'fade', start: 1, end: 2, from: 0.4, to: 0.4 }] }, 1.5).fade.opacity).toBe(0.4)
    expect(evaluateDirectorFrame(base, 3).camera).toBeUndefined()
  })
  it('evaluates all six camera rigs using radians, actor-relative offsets and independent gaze paths', () => {
    const script: WorldKitDirectorScriptV1 = { ...base, paths: { flight: { type: 'linear', points: [[0, 1, 0], [0, 1, 8]] } },
      actors: [{ id: 'a', type: 'beacon', path: 'flight', startTime: 0, endTime: 8 }] }
    const pose = (shot: Omit<DirectorShotV1, 'start' | 'end'> & Pick<DirectorShotV1, 'rig'>) => evaluateDirectorFrame({ ...script, shots: [{ ...shot, start: 0, end: 8 }] }, 4).camera!
    expect(pose({ rig: 'fixed', eye: [2, 5, 9], lookAt: [0, 1, 0] }).pos).toEqual([2, 5, 9])
    approxVec(pose({ rig: 'orbit', center: [1, 2, 3], radius: 4, height: 2, startAngle: 0, endAngle: Math.PI }).pos, [1, 4, 7])
    expect(pose({ rig: 'dolly', path: 'flight', lookPath: 'flight' })).toEqual({ pos: [0, 1, 4], lookAt: [0, 1, 4], fov: 60 })
    expect(pose({ rig: 'crane', from: [0, 2, 0], to: [8, 4, 0], arcHeight: 3, lookFrom: [0, 0, 0], lookTo: [4, 0, 0] })).toEqual({ pos: [4, 6, 0], lookAt: [2, 0, 0], fov: 60 })
    expect(pose({ rig: 'chase', actor: 'a', offset: [1, 3, -2], lookAhead: 1 })).toEqual({ pos: [1, 4, 2], lookAt: [0, 1, 5], fov: 60 })
    expect(pose({ rig: 'firstLookAt', eye: [3, 2, 2], lookAt: { actor: 'a', offset: [1, 0, 0], lead: 2 } })).toEqual({ pos: [3, 2, 2], lookAt: [1, 1, 6], fov: 60 })
  })
  it('samples moving actors on the current timeline while blending out of an earlier shot', () => {
    const script: WorldKitDirectorScriptV1 = { ...base, paths: { guide: { type: 'linear', points: [[0, 0, 0], [0, 0, 8]] } },
      actors: [{ id: 'guide', type: 'beacon', path: 'guide', endTime: 8 }], shots: [
        { rig: 'chase', actor: 'guide', offset: [0, 0, -2], start: 0, end: 4 },
        { rig: 'fixed', pos: [0, 0, 5], lookAt: [0, 0, 7], start: 4, end: 8, blend: 2 },
      ] }
    expect(evaluateDirectorFrame(script, 5).camera).toEqual({ pos: [0, 0, 4], lookAt: [0, 0, 10], fov: 60 })
  })
  it('selects the latest active shot and smoothly blends opposing views through a cut', () => {
    const script: WorldKitDirectorScriptV1 = { ...base, shots: [
      { rig: 'fixed', start: 2, end: 7, blend: 2, pos: [4, 0, 0], lookAt: [4, 0, -2], fov: 80 },
      { rig: 'fixed', start: 0, end: 4, pos: [0, 0, 0], lookAt: [0, 0, 2], fov: 60 },
    ] }
    expect(evaluateDirectorFrame(script, 2).camera?.pos).toEqual([0, 0, 0])
    const cut = evaluateDirectorFrame(script, 3).camera!
    expect(cut.pos).toEqual([2, 0, 0]); expect(cut.fov).toBe(70)
    expect(Math.hypot(...cut.lookAt.map((x, i) => x - cut.pos[i]))).toBeCloseTo(2)
    expect(evaluateDirectorFrame(script, 8).camera).toBeUndefined()
  })
})

describe('terrain presets and audience projection', () => {
  it.each(['flyover', 'orbit-reveal'] as const)('keeps %s above sculpted ground, foundations and a narrow raised deck on an offset floor', preset => {
    const view = viewFor(), bounds = { x: -31000, y: 56000, width: 24000, height: 14000 }
    view.boundsMm = view.floor.boundsMm = bounds
    view.floor.elevationMm = 14000
    view.floor.heightfield = { originMm: { x: bounds.x, y: bounds.y }, cellSizeMm: 7000, cols: 4, rows: 3, rleMm: [5, 0, 1, 16000, 6, -2000] }
    view.paths = [{ id: 'ridge', floorId: view.floor.id, kind: 'bridge', centerlineMm: [{ x: -19000, y: 56000 }, { x: -19000, y: 70000 }],
      widthMm: 120, elevationMm: 38000, material: 'wood-floor', visibility: 'public' }]
    const terrain = createTerrainProvider(view), script = createPresetDirectorScript(view, preset)
    expect(validateWorldKitDirectorScript(script).ok).toBe(true)
    expect(Object.values(script.paths!)[0].type).toBe('catmullrom')
    expect(script.shots!.some(s => s.rig === 'dolly')).toBe(true)
    expect(script.shots!.some(s => s.rig === (preset === 'flyover' ? 'crane' : 'orbit'))).toBe(true)
    expect(script.tracks!.some(t => t.type === 'letterbox')).toBe(true)
    expect(evaluateDirectorFrame(script, 1.5).title?.text).toBe(view.name)
    const centered = JSON.parse(serializeWorldKitDirectorJson(script, { centeredForView: view })) as WorldKitDirectorScriptV1
    const cx = -19, cz = 63
    for (let i = 0; i <= 160; i++) {
      const time = script.duration * i / 160
      const frame = evaluateDirectorFrame(script, time).camera!, [x, y, z] = frame.pos
      expect(y).toBeGreaterThan(terrain.getHeightAt(x, z))
      expect(y).toBeGreaterThan(38)
      approxVec(frame.lookAt, [cx, terrain.getHeightAt(cx, cz) + 1, cz])
      approxVec(evaluateDirectorFrame(centered, time).camera!.pos, [x - cx, y, z - cz])
    }
  })
  it('publishes only on explicit opt-in through the real registry, including undo, redo and malformed-state fail-closed behavior', () => {
    const registry = new ExtensionRegistry(); registry.register(directorCore)
    const doc = createBlankWorld(), store = new WorldStore(doc, registry), privateState = project(complete)
    const player = () => filterWorldForAudience(store.getSnapshot(), 'player', registry)
    expect(store.setExtensionData('director', privateState)).toBe(true)
    expect(player().extensions).toBeUndefined()
    const ctx = { audience: 'player' as const, doc, floorId: doc.floors[0].id }
    expect(directorCore.filterForAudience({ showPaths: true, publishToPlayer: true }, ctx)).toBeUndefined()
    expect(store.patchExtensionData<DirectorExtensionState>('director', cur => ({ ...cur!, publishToPlayer: true }))).toBe(true)
    expect(player().extensions?.director).toEqual({ script: complete, showPaths: false, publishToPlayer: true })
    store.undo(); expect(player().extensions).toBeUndefined()
    store.redo(); expect(player().extensions?.director).toHaveProperty('showPaths', false)
    const malformed = { ...doc, extensions: { director: { ...privateState, publishToPlayer: true, script: { ...base, duration: -1 } } } }
    expect(filterWorldForAudience(malformed, 'player', registry).extensions).toBeUndefined()
  })
  it('exposes the two Studio slots and keeps unpublished text out of player markup', async () => {
    const view = viewFor(), state = project(complete), props = { view, state, patchState: () => false }
    expect(directorPlugin.core).toBe(directorCore)
    const slots = await directorPlugin.loadSlots()
    const { extensions: DirectorPanel, viewport3d: DirectorViewport } = slots
    expect(Object.keys(slots).sort()).toEqual(['extensions', 'viewport3d'])
    const gm = renderToStaticMarkup(createElement(DirectorPanel, props))
    for (const text of ['导演分镜（WorldKit-Director v1）', '一键俯冲巡览', '环绕开场', '3D 显示航线预览', '允许玩家查看剧本', '添加控制点', '添加镜头', '添加轨道', '播放预览', '暂停', '停止', '导出 Director JSON']) expect(gm).toContain(text)
    expect(renderToStaticMarkup(createElement(DirectorViewport, props))).toBe('')
    expect(renderToStaticMarkup(createElement(DirectorPanel, { ...props, view: viewFor('player') }))).toBe('')
    const published = renderToStaticMarkup(createElement(DirectorPanel, { ...props, state: { ...state, publishToPlayer: true }, view: viewFor('player') }))
    expect(published).toContain('夜航'); expect(published).not.toContain('添加镜头')
  })
})

describe('injected Three scene and transport lifetime', () => {
  function disposalSpies(scene: THREE.Scene) {
    const resources = new Set<{ dispose(): void }>()
    scene.traverse(object => {
      if (object instanceof three.Mesh || object instanceof three.Line) {
        resources.add(object.geometry)
        for (const mat of Array.isArray(object.material) ? object.material : [object.material]) resources.add(mat)
      }
      if (object instanceof three.InstancedMesh) resources.add(object)
    })
    return [...resources].map(resource => vi.spyOn(resource, 'dispose'))
  }
  it('mounts amber paths with shared glowing waypoints, replaces resources on edits, and disposes each allocation exactly once', () => {
    const view = viewFor(), state = project(complete), ctx = sceneContext(null, undefined), layer = mount(ctx)
    expect(ctx.scene.children).toHaveLength(0)
    layer.sync(view, state)
    const group = ctx.scene.getObjectByName('director-flight-paths')!, line = group.getObjectByName('route') as THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>
    expect(line.isLine).toBe(true); expect(line.material.color.getHex()).toBe(0xffac42)
    expect(Array.from(line.geometry.getAttribute('position').array)).toEqual([10, 2, -3, 18, 4, 5])
    expect(group.children.filter(o => o instanceof three.InstancedMesh).map(o => o.count)).toEqual([2, 2])
    const first = disposalSpies(ctx.scene)
    layer.sync(view, state)
    layer.sync(view, project(structuredClone({ ...complete, title: 'revised' })))
    expect(ctx.scene.children).toEqual([group]); expect(first.every(s => s.mock.calls.length === 0)).toBe(true)
    const next = project(createPresetDirectorScript(view, 'flyover')); layer.sync(view, next)
    expect(group.parent).toBeNull(); expect(first.every(s => s.mock.calls.length === 1)).toBe(true)
    const second = disposalSpies(ctx.scene)
    const curved = ctx.scene.getObjectByName('flight') as THREE.Line
    expect(curved.geometry.getAttribute('position').count).toBeGreaterThan(next.script!.paths!.flight.points.length)
    layer.sync(view, { ...next, showPaths: false }); expect(ctx.scene.children).toHaveLength(0)
    expect(second.every(s => s.mock.calls.length === 1)).toBe(true)
    layer.sync(view, next); const last = disposalSpies(ctx.scene)
    layer.dispose(); layer.dispose(); layer.update(1, 1); layer.sync(view, next)
    expect(ctx.scene.children).toHaveLength(0); expect(last.every(s => s.mock.calls.length === 1)).toBe(true)
  })
  it('plays, pauses, scrubs, restores exact target/orientation/lens and controls, and releases the final frame automatically', () => {
    const view = viewFor(), state = project(complete), ctx = sceneContext(view, state)
    const initial = ctx.camera.position.clone(), rotation = ctx.camera.quaternion.clone(), target = ctx.controls.target.clone()
    const layer = mount(ctx), control = getDirectorPlayback(view), listener = vi.fn(), unsubscribe = control.subscribe(listener)
    expect(control.getState()).toMatchObject({ ready: true, status: 'stopped' })
    control.play(); expect(ctx.controls.enabled).toBe(false); expect(ctx.camera.far).toBe(900)
    layer.update(1, 1); expect(control.getState()).toMatchObject({ timeSec: 1, status: 'playing' })
    const expected = evaluateDirectorFrame(complete, 1).camera!
    approxVec(ctx.camera.position.toArray(), expected.pos); approxVec(ctx.controls.target.toArray(), expected.lookAt)
    expect(ctx.camera.fov).toBe(expected.fov)
    control.pause(); ctx.camera.position.set(8, 8, 8); layer.update(5, 6)
    expect(control.getState().timeSec).toBe(1); approxVec(ctx.camera.position.toArray(), expected.pos)
    control.seek(6.5); expect(control.getState()).toMatchObject({ timeSec: 6.5, status: 'paused' })
    control.stop(); expect(ctx.camera.position.equals(initial)).toBe(true); expect(ctx.camera.quaternion.equals(rotation)).toBe(true)
    expect(ctx.camera.fov).toBe(43); expect(ctx.camera.far).toBe(500); expect(ctx.controls.target.equals(target)).toBe(true)
    expect(ctx.controls.enabled).toBe(true); expect(control.getState().frame).toBeUndefined()
    control.seek(-8); expect(control.getState()).toMatchObject({ timeSec: 0, status: 'paused' }); expect(ctx.controls.enabled).toBe(false)
    control.seek(999); expect(control.getState().timeSec).toBe(8); control.play(); expect(control.getState().timeSec).toBe(0)
    layer.update(10, 16); expect(control.getState()).toMatchObject({ timeSec: 8, status: 'stopped' }); expect(ctx.controls.enabled).toBe(true)
    expect(ctx.camera.quaternion.equals(rotation)).toBe(true)
    control.play(); unsubscribe(); const calls = listener.mock.calls.length
    layer.dispose(); expect(listener).toHaveBeenCalledTimes(calls); expect(control.getState()).toEqual({ ready: false, timeSec: 0, status: 'stopped' })
    control.play(); control.seek(3); expect(ctx.camera.position.equals(initial)).toBe(true); expect(ctx.controls.enabled).toBe(true)
  })
  it('holds the last shot through gaps and restores even an initially disabled orbit controller on disposal', () => {
    const view = viewFor(), shot: DirectorShotV1 = { rig: 'fixed', start: 1, end: 2, pos: [1, 2, 3], lookAt: [1, 0, 4] }
    const ctx = sceneContext(view, project({ ...base, shots: [shot] })), original = ctx.camera.position.clone()
    ctx.controls.enabled = false
    const layer = mount(ctx), playback = getDirectorPlayback(view)
    playback.seek(0.5); expect(ctx.camera.position.equals(original)).toBe(true)
    playback.seek(5); expect(ctx.camera.position.toArray()).toEqual(shot.pos); expect(ctx.camera.fov).toBe(43)
    layer.dispose(); expect(ctx.controls.enabled).toBe(false); expect(ctx.camera.position.equals(original)).toBe(true)
  })
  it('lets a freshly mounted viewport take ownership without a stale tick or disposer stopping it', () => {
    const view = viewFor(), state = project(complete), original = sceneContext(view, state), replacement = sceneContext(view, state)
    const first = mount(original), control = getDirectorPlayback(view)
    control.play(); first.update(1)
    const second = mount(replacement)
    expect(original.controls.enabled).toBe(true)
    control.seek(3); first.update(2); first.dispose()
    expect(control.getState()).toMatchObject({ status: 'paused', timeSec: 3, ready: true })
    expect(replacement.controls.enabled).toBe(false)
    second.dispose(); expect(control.getState().ready).toBe(false)
  })
  it('keeps studios with equal document IDs isolated, transfers edits to the new snapshot, and immediately revokes private playback', () => {
    const gm = viewFor(), other = viewFor(), state = project(complete)
    const a = sceneContext(gm, state), b = sceneContext(other, state), original = a.camera.position.clone()
    const left = mount(a), right = mount(b), old = getDirectorPlayback(gm), independent = getDirectorPlayback(other)
    old.seek(1); old.play(); expect(independent.getState().status).toBe('stopped'); expect(b.controls.enabled).toBe(true)
    const revised = { ...gm }, newState = project({ ...complete, title: '新版' }); left.sync(revised, newState)
    expect(old.getState().ready).toBe(false); old.stop(); expect(getDirectorPlayback(revised).getState()).toMatchObject({ timeSec: 1, status: 'playing' })
    const player = viewFor('player'); left.sync(player, state)
    expect(a.scene.children).toHaveLength(0); expect(a.controls.enabled).toBe(true); expect(a.camera.position.equals(original)).toBe(true)
    const playerControl = getDirectorPlayback(player); playerControl.play(); expect(playerControl.getState().ready).toBe(false)
    left.sync(player, { ...state, showPaths: true, publishToPlayer: true }); expect(a.scene.children).toHaveLength(0)
    playerControl.seek(2); expect(playerControl.getState().frame?.title?.text).toBe('标题')
    left.sync(player, undefined); expect(playerControl.getState().frame).toBeUndefined(); expect(a.controls.enabled).toBe(true)
    left.dispose(); right.dispose()
  })
})
