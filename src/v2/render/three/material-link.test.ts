import { Camera, Mesh, MeshBasicMaterial, Scene, type Object3D, type WebGLRenderer } from 'three'
import { expect, it, vi } from 'vitest'
import { collectPrograms, compileMaterials, earlyProgramQueue, initializePrograms, releaseMaterial, waitForUploads, type Program } from './material-link.js'
import { ResourceTracker } from './resource-tracker.js'

function earlyFixture() {
  const frames = new Map<number, () => void>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.set(++id, callback); return id })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => { frames.delete(key) })
  const next = () => {
    for (const [key, callback] of [...frames]) {
      frames.delete(key)
      callback()
    }
  }
  const gl = {
    TIMEOUT_EXPIRED: 1, CONDITION_SATISFIED: 2, WAIT_FAILED: 3,
    isContextLost: vi.fn(() => false), fenceSync: vi.fn(() => ({})), flush: vi.fn(),
    clientWaitSync: vi.fn(() => 1), deleteSync: vi.fn(),
  }
  const program = { usedTimes: 1, program: {}, isReady: vi.fn(() => true), getUniforms: vi.fn() }
  const material = new MeshBasicMaterial()
  const programs = new Map([['first', program]])
  const renderer = {
    info: { programs: [program] }, getContext: () => gl, properties: { get: () => ({ programs }) },
  } as unknown as WebGLRenderer
  const controller = new AbortController()
  const queue = earlyProgramQueue(renderer, controller.signal)
  const dispose = () => { queue.dispose(); material.dispose(); vi.unstubAllGlobals() }
  const materials = new Set([material])
  return { frames, gl, next, queue, program, materials, programs, renderer, controller, dispose }
}

it('schedules independent uploads between frames, waits for links on a frame and ignores a cancelled task', () => {
  const tasks: (() => void)[] = []
  vi.stubGlobal('scheduler', { postTask(task: () => void) { tasks.push(task); return Promise.resolve() } })
  const { frames, gl, next, queue, materials, controller, dispose } = earlyFixture()
  const upload = vi.fn()
  try {
    queue.prime(materials)
    queue.enqueueUpload(upload)
    expect(frames.size).toBe(0)
    expect(tasks).toHaveLength(1)
    tasks.shift()!()
    expect(frames.size).toBe(1)
    expect(tasks).toHaveLength(0)
    expect(upload).not.toHaveBeenCalled()
    gl.clientWaitSync.mockReturnValue(gl.CONDITION_SATISFIED)
    next()
    while (tasks.length) tasks.shift()!()
    expect(upload).toHaveBeenCalledOnce()
    queue.enqueueUpload(upload)
    controller.abort()
    tasks.shift()!()
    expect(upload).toHaveBeenCalledOnce()
    expect(frames.size).toBe(0)
  } finally { dispose() }
})

it('leaves a rejected optional task for the authoritative pass', () => {
  vi.stubGlobal('scheduler', { postTask() { throw Error('unavailable') } })
  const { queue, materials, renderer, dispose } = earlyFixture()
  try {
    expect(() => queue.prime(materials)).not.toThrow()
    const remaining = new Set<Program>()
    collectPrograms(renderer, materials, remaining)
    expect(remaining.size).toBe(1)
  } finally { dispose() }
})

it.each(['cancel', 'throw', 'unavailable'])('closes both the GPU fence and independent builder on %s', mode => {
  const { renderer, gl, dispose } = earlyFixture()
  const cleanup = vi.fn()
  function* build() {
    try {
      yield
      if (mode === 'throw') throw Error('projection failed')
    } finally { cleanup() }
  }
  try {
    if (mode === 'unavailable') Object.assign(gl, { fenceSync: undefined })
    const steps = waitForUploads(renderer, build())
    expect(steps.next()).toEqual({ done: false, value: undefined })
    if (mode === 'cancel') steps.return()
    if (mode === 'throw') expect(() => steps.next()).toThrow('projection failed')
    if (mode === 'unavailable') expect(steps.next().done).toBe(true)
    expect(gl.clientWaitSync).not.toHaveBeenCalled()
    expect(gl.deleteSync).toHaveBeenCalledTimes(mode === 'unavailable' ? 0 : 1)
    expect(cleanup).toHaveBeenCalledOnce()
  } finally { dispose() }
})

it.each([true, false, null])('keeps diagnostics unless the driver confirms a successful production link (%s)', linked => {
  const { program, renderer, gl, dispose } = earlyFixture()
  const debug = { checkShaderErrors: true }
  const status = vi.fn(() => linked)
  Object.assign(renderer, { debug })
  Object.assign(gl, { LINK_STATUS: 7, getProgramParameter: status })
  vi.stubEnv('DEV', false)
  try {
    const read = () => initializePrograms(renderer, new Set([program as unknown as Program])).next()
    program.getUniforms.mockImplementationOnce(() => {
      expect(debug.checkShaderErrors).toBe(linked !== true)
      throw Error('driver')
    })
    expect(read).toThrow('driver')
    expect(status).toHaveBeenCalledWith(program.program, 7)
    expect(debug.checkShaderErrors).toBe(true)
    read()
    expect(program.getUniforms).toHaveBeenCalledTimes(2)
    expect(debug.checkShaderErrors).toBe(true)
  } finally {
    vi.unstubAllEnvs()
    dispose()
  }
})

it('coalesces early links, waits for uploads and leaves late shader variants to the final warm-up', () => {
  const { frames, gl, next, queue, program, materials, programs, renderer, dispose } = earlyFixture()
  try {
    queue.prime()
    expect(frames.size).toBe(0)
    queue.prime(materials)
    queue.prime(materials)
    expect(frames.size).toBe(1)
    next()
    expect(program.isReady).not.toHaveBeenCalled()
    gl.clientWaitSync.mockReturnValue(gl.CONDITION_SATISFIED)
    program.isReady.mockReturnValueOnce(false)
    next()
    expect(gl.deleteSync).toHaveBeenCalledTimes(1)
    expect(program.getUniforms).not.toHaveBeenCalled()
    next()
    expect(program.getUniforms).toHaveBeenCalledTimes(1)
    expect(gl.fenceSync).toHaveBeenCalledTimes(1)
    queue.prime(materials)
    expect(frames.size).toBe(0)
    const second = { ...program, getUniforms: vi.fn() }
    programs.set('second', second)
    const remaining = new Set<Program>()
    collectPrograms(renderer, materials, remaining)
    expect([...remaining]).toEqual([second])
  } finally { dispose() }
})

it.each(['ready', 'cancelled', 'lost'])('dequeues decoded images after the pending links on %s', mode => {
  const { next, queue, program, materials, controller, gl, dispose } = earlyFixture()
  const upload = vi.fn()
  try {
    queue.enqueueUpload(upload)
    queue.prime(materials)
    next()
    expect(upload).not.toHaveBeenCalled()
    gl.clientWaitSync.mockReturnValue(gl.CONDITION_SATISFIED)
    if (mode === 'cancelled') controller.abort()
    if (mode === 'lost') gl.isContextLost.mockReturnValue(true)
    next()
    next()
    if (mode === 'ready') {
      expect(upload).toHaveBeenCalledOnce()
      expect(program.getUniforms).toHaveBeenCalledBefore(upload)
    } else expect(upload).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('waits for a shader submitted by a second pass after the original fence', () => {
  const { next, queue, program, materials, renderer, gl, dispose } = earlyFixture()
  try {
    queue.prime(materials)
    next()
    renderer.info.programs!.push({ ...program } as unknown as Program)
    gl.clientWaitSync.mockReturnValueOnce(gl.CONDITION_SATISFIED)
    next()
    expect(gl.fenceSync).toHaveBeenCalledTimes(2)
    expect(program.getUniforms).not.toHaveBeenCalled()
    gl.clientWaitSync.mockReturnValue(gl.CONDITION_SATISFIED)
    next()
    expect(program.getUniforms).toHaveBeenCalledOnce()
  } finally { dispose() }
})

it('joins repeated early submissions to the current fence and refences only newly linked programs', () => {
  const { frames, next, queue, program, programs, materials, renderer, gl, dispose } = earlyFixture()
  const second = { ...program, getUniforms: vi.fn() }
  const upload = vi.fn()
  try {
    queue.prime(materials)
    next()
    queue.prime(materials)
    queue.enqueueUpload(upload)
    programs.set('second', second)
    renderer.info.programs!.push(second as unknown as Program)
    queue.prime(materials)
    gl.clientWaitSync.mockReturnValueOnce(gl.CONDITION_SATISFIED)
    next()
    expect(gl.fenceSync).toHaveBeenCalledTimes(2)
    expect(program.getUniforms).not.toHaveBeenCalled()
    expect(second.getUniforms).not.toHaveBeenCalled()
    queue.prime(materials)
    gl.clientWaitSync.mockReturnValue(gl.CONDITION_SATISFIED)
    while (frames.size) next()
    expect(gl.fenceSync).toHaveBeenCalledTimes(2)
    expect(gl.deleteSync).toHaveBeenCalledTimes(2)
    expect(program.getUniforms).toHaveBeenCalledOnce()
    expect(second.getUniforms).toHaveBeenCalledOnce()
    expect(second.getUniforms).toHaveBeenCalledBefore(upload)
    expect(upload).toHaveBeenCalledOnce()
  } finally { dispose() }
})

it.each(['abort', 'context', 'failed', 'dispose'])('releases a pending fence and leaves incomplete links pending on %s', reason => {
  const { frames, gl, next, queue, program, materials, renderer, controller, dispose } = earlyFixture()
  try {
    queue.prime(materials)
    next()
    if (reason === 'context') gl.isContextLost.mockReturnValue(true)
    if (reason === 'abort') controller.abort()
    if (reason === 'failed') gl.clientWaitSync.mockReturnValue(gl.WAIT_FAILED)
    if (reason === 'dispose') queue.dispose()
    next()
    queue.dispose()
    expect(frames.size).toBe(0)
    expect(gl.deleteSync).toHaveBeenCalledTimes(1)
    expect(program.getUniforms).not.toHaveBeenCalled()
    const remaining = new Set<Program>()
    collectPrograms(renderer, materials, remaining)
    expect([...remaining]).toEqual([program])
  } finally { dispose() }
})

it('compiles in the same light stage without polling on drivers lacking parallel shader compilation', async () => {
  const renderer = { extensions: { has: vi.fn(() => false) }, compile: vi.fn(), compileAsync: vi.fn() }
  const root = new Mesh(undefined, new MeshBasicMaterial()), stage = new Scene(), camera = new Camera()
  const dispose = vi.spyOn(root.material, 'dispose')
  const job = compileMaterials(renderer as unknown as WebGLRenderer, root, camera, stage)
  expect(renderer.extensions.has).toHaveBeenCalledWith('KHR_parallel_shader_compile')
  expect(renderer.compile).toHaveBeenCalledExactlyOnceWith(root, camera, stage)
  expect(renderer.compileAsync).not.toHaveBeenCalled()
  releaseMaterial(root.material)
  expect(dispose).toHaveBeenCalledOnce()
  await expect(job).resolves.toBe(root)
  root.geometry.dispose()
})

it('keeps shared programs alive across cancelled warmup batches and releases them once even on rejection', async () => {
  let finish!: (value: Object3D) => void, fail!: (e: Error) => void
  const first = new Promise<Object3D>(resolve => { finish = resolve })
  const last = new Promise<Object3D>((_, reject) => { fail = reject })
  const renderer = { extensions: { has: () => true }, compileAsync: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(last) }
  const tracker = new ResourceTracker()
  const material = tracker.trackMaterial(new MeshBasicMaterial())
  const shared = new Mesh(undefined, [material, material])
  const scene = new Scene().add(shared)
  const dispose = vi.spyOn(material, 'dispose')
  const warm = () => compileMaterials(renderer as unknown as WebGLRenderer, scene, new Camera())
  const one = warm(), two = warm()
  scene.clear()
  tracker.disposeAll()
  expect(tracker.isDisposed()).toBe(true)
  finish(scene)
  await one
  expect(dispose).not.toHaveBeenCalled()
  fail(new Error('Shader linking failed'))
  await expect(two).rejects.toThrow('Shader linking failed')
  expect(dispose).toHaveBeenCalledTimes(1)
})
