// Run from the repository root. The editor never loads the authoring tools.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'vite'
import { unzipSync, zipSync } from 'fflate'

// GLTFExporter assembles its binary chunks through FileReader in browsers.
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) {
    void blob.arrayBuffer().then(buffer => {
      this.result = buffer
      this.onloadend?.()
    })
  }
}

const service = await createServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null } })
try {
  const { exportProjectArchiveV2 } = await service.ssrLoadModule('/src/v2/storage/index.ts')
  const { flagshipSpecs, verifyFlagship } = await service.ssrLoadModule('/tools/flagships/verify.ts')
  const { showcases } = await service.ssrLoadModule('/src/v2/studio/studio-showcases.ts')
  const featured = showcases.filter(scene => scene.group === '精选')
  assert.deepEqual(featured.map(scene => scene.key), Object.keys(flagshipSpecs), 'Featured projects and acceptance cases disagree')
  const check = process.argv.includes('--check')
  const requested = process.argv.slice(2).filter(a => a !== '--check')
  for (const name of requested) assert(featured.some(scene => scene.key === name), 'Unknown project ' + name)
  for (const { key, title } of featured) {
    if (requested.length && !requested.includes(key)) continue
    const { default: compose } = await service.ssrLoadModule('/tools/flagships/' + key + '.ts')
    const doc = await compose(key, title)
    // Preserve the native ZIP format and freeze local ZIP dates for reproducible builds.
    const entries = unzipSync(exportProjectArchiveV2(doc))
    const archive = zipSync(entries, { level: 9, mtime: new Date(2000, 0, 1) })
    const world = verifyFlagship(key, title, doc, archive)
    const target = 'public/assets/home-scenes/projects/' + key + '.sceneweave2.zip'
    if (check) assert((await readFile(target)).equals(archive), 'Outdated ' + target)
    else await writeFile(target, archive)
    console.log(key, archive.length, 'bytes,', world.floors.length, 'floors,', world.rooms.length, 'rooms,', world.props.length, 'props')
  }
} finally {
  await service.close()
}
