import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { checkSource, productionFiles } from './check-architecture.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sourceRoot = join(root, 'src/v2')
const kernels = ['core', 'terrain']
let checked = 0
for (const kernel of kernels) {
  const files = await productionFiles(join(sourceRoot, kernel))
  for (const file of files) checkSource(`${kernel}/${file}`, await readFile(join(sourceRoot, kernel, file), 'utf8'))
  checked += files.length
}

function runNode(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stdout + result.stderr)
}

const workDir = join(root, 'work')
await mkdir(workDir, { recursive: true })
const temporary = await mkdtemp(join(workDir, 'shared-esm-'))
if (dirname(temporary) !== workDir) throw new Error(`Unexpected temporary directory: ${temporary}`)
try {
  // Native ESM resolves both @sceneweave/core and ../core/index.js in the emitted layout.
  const scope = join(temporary, 'node_modules', '@sceneweave')
  runNode([fileURLToPath(import.meta.resolve('typescript/bin/tsc')), '--project', 'tsconfig.shared.json', '--noEmit', 'false', '--outDir', scope], root)
  for (const kernel of kernels) {
    await writeFile(join(scope, kernel, 'package.json'), JSON.stringify({ type: 'module', exports: './index.js' }))
  }
  const smoke = `
    import assert from 'node:assert/strict'
    for (const name of ['window', 'self', 'document', 'navigator', 'Image', 'ImageBitmap', 'OffscreenCanvas',
      'createImageBitmap', 'requestAnimationFrame', 'cancelAnimationFrame', 'indexedDB', 'localStorage', 'sessionStorage', 'fetch',
      'crypto', 'performance', 'structuredClone']) {
      Object.defineProperty(globalThis, name, { value: undefined })
    }
    Object.defineProperty(Date, 'now', { value: undefined })
    Object.defineProperty(Math, 'random', { value: undefined })
    const { createEmptyHeightfield, applyTerrainBrush, createTerrainProvider, compileColliders } = await import('@sceneweave/terrain')
    const { createBlankWorld, createCyberpunkHubStarter, WorldStore, parseWorldBlueprint,
      filterWorldForAudience, sha256Bytes } = await import('@sceneweave/core')

    const blank = createBlankWorld({ theme: 'indoor' })
    const parsed = parseWorldBlueprint(JSON.stringify(blank))
    assert.equal(parsed.schemaVersion, 2)
    const store = new WorldStore(parsed)
    const floorId = parsed.floors[0].id
    const added = store.addRoom({
      floorId, name: '暗室',
      polygonMm: [{ x: 2000, y: 2000 }, { x: 6000, y: 2000 }, { x: 6000, y: 5000 }, { x: 2000, y: 5000 }],
      floorMaterial: 'stone-floor', visibility: 'gm',
    })
    assert.ok(added)
    assert.ok(store.getSnapshot().rooms.some(r => r.id === added.roomId))
    assert.equal(filterWorldForAudience(store.getSnapshot(), 'player').rooms.some(r => r.id === added.roomId), false)
    assert.equal(store.undo(), true)
    assert.equal(store.getSnapshot().rooms.some(r => r.id === added.roomId), false)
    assert.equal(store.redo(), true)
    assert.ok(store.getSnapshot().rooms.some(r => r.id === added.roomId))
    const field = createEmptyHeightfield(parsed.floors[0].boundsMm)
    const hill = applyTerrainBrush(field, { mode: 'raise', centerMm: { x: 4000, y: 4000 }, radiusMm: 3000, strengthMm: 1200 })
    assert.ok(store.setFloorHeightfield(floorId, hill))
    assert.ok(store.setEnvironment({ stageMode: 'landscape' }))
    const gm = filterWorldForAudience(store.getSnapshot(), 'gm')
    const player = filterWorldForAudience(store.getSnapshot(), 'player')
    assert.equal(player.environment.stageMode, 'landscape')
    assert.equal(createTerrainProvider(gm).getHeightAt(4, 4), 0)
    assert.equal(createTerrainProvider(player).getHeightAt(4, 4), 1.2)
    assert.ok(compileColliders(gm).some(box => box.kind === 'solid' && box.tag === 'wall'))
    assert.equal(compileColliders(player).length, 0)
    const cyber = parseWorldBlueprint(JSON.stringify(createCyberpunkHubStarter()))
    assert.equal(cyber.packId, 'cyberpunk-industrial')
    assert.match(sha256Bytes(new Uint8Array([1, 2, 3])), /^[0-9a-f]{64}$/)
  `
  runNode(['--input-type=module', '-e', smoke], temporary)
  console.log(`无 DOM 编译与原生 Node ESM 冒烟通过：${kernels.join(' + ')}（${checked} 个源码模块）。`)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
