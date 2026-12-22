// Run after the production build. Use the real export dialog and an
// independent browser page with the stock Three.js glTF + Meshopt reader.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { preview } from 'vite'

const dist = process.env.SCENEWEAVE_DIST ?? 'dist'
const output = process.env.SCENEWEAVE_GLB_OUTPUT
const gpu = process.env.SCENEWEAVE_E2E_GPU ?? (process.platform === 'win32' ? 'd3d11' : 'auto')
assert(['auto', 'd3d11', 'vulkan', 'metal', 'gl'].includes(gpu))
const all = ['sky-island', 'atlantis', 'cliff-fortress', 'canyon-city']
const keys = process.argv.length > 2 ? process.argv.slice(2) : all
assert(keys.every(key => all.includes(key)))

function monitor(page) {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) errors.push(message.text().slice(0, 300))
  })
  return errors
}

async function download(browser, base, key, compact) {
  const page = await browser.newPage({ viewport: { width: 1512, height: 982 } })
  const errors = monitor(page)
  try {
    await page.goto(base)
    await page.locator('[data-showcase="' + key + '"]').click()
    await page.getByLabel('编辑战术地图').waitFor()
    await page.getByRole('button', { name: '导出', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '导出' })
    await dialog.getByRole('button', { name: '其他格式' }).click()
    await dialog.getByRole('combobox', { name: '格式', exact: true }).selectOption('glb')
    await dialog.getByRole('radio', { name: /玩家视角/ }).check()
    const whole = dialog.getByLabel('整景（天地同显）静态 GLB')
    const small = dialog.getByLabel(/紧凑 GLB/)
    assert(!await whole.isChecked() && !await small.isChecked(), 'Default GLB must stay single-floor and compatible')
    await whole.check()
    if (compact) await small.check()
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }),
      dialog.getByRole('button', { name: /导出 \.glb/ }).click()])
    const bytes = await readFile(await file.path())
    assert.deepEqual(errors, [])
    return bytes
  } finally { await page.close() }
}

function checkContainer(bytes, world, compact) {
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF')
  assert.equal(bytes.readUInt32LE(4), 2)
  assert.equal(bytes.readUInt32LE(8), bytes.length)
  const json = bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))
  const doc = JSON.parse(json)
  assert.equal(doc.extensionsRequired?.includes('EXT_meshopt_compression') ?? false, compact)
  assert(doc.buffers.every(b => !b.uri) && doc.images?.every(i => !i.uri), 'Expected a self-contained GLB')
  const hidden = ['floors', 'rooms', 'props', 'notes', 'paths', 'lights', 'terrainAreas', 'enclosures', 'excavations', 'cameraViewpoints']
    .flatMap(k => world[k] ?? []).filter(entry => entry.visibility === 'gm')
  const hiddenIds = new Set(hidden.map(entry => entry.id))
  for (const entry of [...world.rooms, ...world.props, ...world.walls, ...world.paths]) {
    if (hiddenIds.has(entry.floorId) || hiddenIds.has(entry.spaceId)) hidden.push(entry)
  }
  hidden.push(...world.walls.flatMap(w => w.openings).filter(o => o.secret && !o.revealed))
  for (const entry of hidden) for (const value of [entry.id, entry.name, entry.title, entry.text]) {
    if (value) assert(!json.includes(JSON.stringify(value)), 'Private metadata found in a player export')
  }
  if (compact) assert(bytes.length < 25_000_000, 'Compact GLB exceeded 25 MB')
}

// Isolate the loader from the editor. Only the installed Three modules and
// the downloaded GLB are served. Any external dependency fails the check.
async function reload(browser, bytes, masked) {
  const page = await browser.newPage()
  const errors = monitor(page)
  const modules = ['build/three.module.js', 'build/three.core.js', 'examples/jsm/loaders/GLTFLoader.js',
    'examples/jsm/utils/SkeletonUtils.js', 'examples/jsm/utils/BufferGeometryUtils.js', 'examples/jsm/libs/meshopt_decoder.module.js']
  try {
    const root = 'http://127.0.0.1/'
    await page.route('**/*', route => {
      const url = route.request().url()
      if (url === root) return route.fulfill({ contentType: 'text/html', body:
        '<!doctype html><link rel="icon" href="data:,"><script type=importmap>{"imports":{"three":"/build/three.module.js"}}</script>' })
      if (url === root + 'model.glb') return route.fulfill({ contentType: 'model/gltf-binary', body: bytes })
      const file = modules.find(path => root + path === url)
      return file ? route.fulfill({ contentType: 'text/javascript', path: join('node_modules/three', file) }) : route.abort()
    })
    await page.goto(root)
    const summary = await page.evaluate(async masked => {
      const { GLTFLoader } = await import('/examples/jsm/loaders/GLTFLoader.js')
      const { MeshoptDecoder } = await import('/examples/jsm/libs/meshopt_decoder.module.js')
      const { Box3, Matrix4, Raycaster, Vector3 } = await import('/build/three.module.js')
      const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('/model.glb')
      const box = new Box3().setFromObject(scene)
      const cover = scene.getObjectByName('player-privacy-mask')
      const coverBox = cover && new Box3().setFromObject(cover).expandByScalar(-.00005)
      // Probe the actual exported caps, respecting concave outlines and
      // public courtyards. A position can sit right on a clipped edge.
      const ray = new Raycaster(), probe = new Vector3(), point = new Vector3(), transform = new Matrix4()
      function inside(position) {
        if (!coverBox.containsPoint(position)) return false
        for (const sign of [1, -1]) {
          ray.ray.direction.set(0, sign, 0)
          for (const [x, z] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
            ray.ray.origin.copy(position).add(probe.set(x * .00005, 0, z * .00005))
            const hit = ray.intersectObject(cover, false)[0]
            if (!hit || hit.distance < .00005 || hit.face.normal.y * sign <= 0) return false
          }
        }
        return true
      }
      const counts = { meshes: 0, instances: 0, triangles: 0, textured: 0, transparent: 0, masks: 0 }
      const geometry = new Set()
      scene.traverse(node => {
        if (!node.isMesh) return
        const g = node.geometry, p = g.getAttribute('position')
        const copies = node.isInstancedMesh ? node.count : 1
        counts.meshes++
        counts.instances += copies
        counts.triangles += (g.index?.count ?? p.count) * copies / 3
        if (node.name === 'player-privacy-mask') {
          if (node.material.transparent || node.material.opacity !== 1) throw Error('Player mask is transparent')
          counts.masks++
        } else if (cover) {
          for (let i = 0; i < copies; i++) {
            if (node.isInstancedMesh) {
              node.getMatrixAt(i, transform)
              transform.premultiply(node.matrixWorld)
            } else transform.copy(node.matrixWorld)
            for (let j = 0; j < p.count; j++) {
              if (inside(point.fromBufferAttribute(p, j).applyMatrix4(transform))) throw Error('Geometry inside player mask')
            }
          }
        }
        for (const material of [node.material].flat()) {
          if (material.map) counts.textured++
          if (material.transparent) counts.transparent++
          for (const tex of [material.map, material.normalMap, material.roughnessMap, material.metalnessMap, material.emissiveMap]) {
            if (tex && !(tex.image?.width && tex.image.height)) throw Error('Broken material texture')
          }
        }
        if (geometry.has(g)) return
        geometry.add(g)
        if (!p.count || !g.attributes.normal) throw Error('Missing vertex data')
        for (const attr of Object.values(g.attributes)) {
          if (!attr.isInstancedBufferAttribute && attr.count !== p.count) throw Error('Attribute length mismatch')
        }
        if (g.index) for (let i = 0; i < g.index.count; i++) {
          if (g.index.getX(i) >= p.count) throw Error('Index outside vertex buffer')
        }
        for (let i = 0; i < p.count; i++) {
          if (!Number.isFinite(p.getX(i) + p.getY(i) + p.getZ(i))) throw Error('Non-finite position')
        }
      })
      // Meshopt must leave all player positions bit-identical around opaque masks.
      let positions
      if (masked) {
        const data = await new Blob([...geometry].map(g => g.attributes.position.array)).arrayBuffer()
        positions = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
      }
      return { counts, positions, bounds: [...box.min.toArray(), ...box.max.toArray()] }
    }, masked)
    assert.deepEqual(errors, [])
    assert(summary.counts.textured > 0 && summary.counts.triangles > 0)
    if (masked) assert(summary.counts.masks > 0, 'Expected an opaque privacy mesh')
    return summary
  } finally { await page.close() }
}

const server = await preview({ build: { outDir: dist }, preview: { host: '127.0.0.1', port: 4299 } })
let browser
try {
  browser = await chromium.launch({ args: gpu === 'auto' ? [] : ['--use-gl=angle', '--use-angle=' + gpu, '--ignore-gpu-blocklist'] })
  for (const key of keys) {
    const zip = await readFile(join(dist, 'assets/home-scenes/projects', key + '.sceneweave2.zip'))
    const world = JSON.parse(strFromU8(unzipSync(zip, { filter: f => f.name === 'world.json' })['world.json']))
    let original
    for (const compact of [false, true]) {
      const mode = compact ? 'compact' : 'raw'
      const bytes = await download(browser, server.resolvedUrls.local[0], key, compact)
      checkContainer(bytes, world, compact)
      const result = await reload(browser, bytes, !!world.privacyMasks?.length)
      if (compact) {
        assert(bytes.length < original.size)
        assert.deepEqual(result.counts, original.counts)
        assert.deepEqual(result.positions, original.positions)
        assert(result.bounds.every((value, i) => Math.abs(value - original.bounds[i]) < .002), 'Bounds changed by 2 mm or more')
      } else original = { ...result, size: bytes.length }
      if (output) {
        const directory = output + '-' + mode
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, key + '.glb'), bytes)
      }
      console.log(key, mode, bytes.length, 'bytes', JSON.stringify(result.counts))
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
