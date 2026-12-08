import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const coreDir = join(root, 'src/v2/core')
const allowedCorePackages = new Set(['zod', 'earcut', 'polygon-clipping'])

const files = []
async function walk(folder) {
  for (const item of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, item.name)
    if (item.isDirectory()) await walk(path)
    else if (item.name.endsWith('.ts') && !item.name.endsWith('.test.ts')) files.push(path)
  }
}
await walk(coreDir)

for (const path of files) {
  const source = await readFile(path, 'utf8')
  const syntax = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const inspectImport = specifier => {
    if (allowedCorePackages.has(specifier)) return
    if (!specifier.startsWith('.') || !specifier.endsWith('.js') || relative(coreDir, resolve(dirname(path), specifier)).startsWith('..')) {
      throw new Error(`L1 微内核越界依赖：${relative(root, path)} → ${specifier}`)
    }
  }
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      inspectImport(node.moduleSpecifier.text)
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(syntax)
      if (/^(?:crypto\.randomUUID|Date\.now|Math\.random|performance\.now|structuredClone)$/.test(callee)) {
        throw new Error(`L1 微内核含未注入的平台调用：${relative(root, path)}`)
      }
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (node.arguments.length !== 1 || !ts.isStringLiteral(node.arguments[0])) throw new Error('L1 微内核不接受动态模块路径。')
        inspectImport(node.arguments[0].text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(syntax)
}

const temporary = await mkdtemp(join(tmpdir(), 'sceneweave-core-node-'))
try {
  const compiled = spawnSync(
    process.execPath,
    [join(root, 'node_modules/typescript/bin/tsc'), '--project', 'tsconfig.shared.json', '--noEmit', 'false', '--outDir', temporary],
    { cwd: root, encoding: 'utf8' },
  )
  if (compiled.status !== 0) throw new Error(compiled.stdout + compiled.stderr)
  await writeFile(join(temporary, 'package.json'), '{"type":"module"}\n')
  await symlink(join(root, 'node_modules'), join(temporary, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')

  const starterUrl = pathToFileURL(join(temporary, 'starter-scenes.js')).href
  const commandsUrl = pathToFileURL(join(temporary, 'commands.js')).href
  const validateUrl = pathToFileURL(join(temporary, 'validate.js')).href
  const audienceUrl = pathToFileURL(join(temporary, 'audience.js')).href
  const imageUrl = pathToFileURL(join(temporary, 'image-inspect.js')).href

  const smoke = `
    import assert from 'node:assert/strict';
    for (const name of ['window','document','ImageBitmap','OffscreenCanvas','createImageBitmap']) {
      Object.defineProperty(globalThis, name, { value: undefined });
    }
    const { createBlankWorld, createCyberpunkHubStarter } = await import(${JSON.stringify(starterUrl)});
    const { WorldStore } = await import(${JSON.stringify(commandsUrl)});
    const { parseWorldBlueprint } = await import(${JSON.stringify(validateUrl)});
    const { filterWorldForAudience } = await import(${JSON.stringify(audienceUrl)});
    const { sha256Bytes } = await import(${JSON.stringify(imageUrl)});

    const blank = createBlankWorld('indoor');
    const parsed = parseWorldBlueprint(JSON.stringify(blank));
    assert.equal(parsed.schemaVersion, 2);

    const store = new WorldStore(parsed);
    const floorId = parsed.floors[0].id;
    const added = store.addRoom({
      floorId,
      name: '暗室',
      polygonMm: [{ x: 2000, y: 2000 }, { x: 6000, y: 2000 }, { x: 6000, y: 5000 }, { x: 2000, y: 5000 }],
      floorMaterial: 'stone-floor',
      visibility: 'gm',
    });
    assert.ok(added);
    assert.equal(store.getSnapshot().rooms.some(r => r.id === added.roomId), true);
    const playerView = filterWorldForAudience(store.getSnapshot(), 'player');
    assert.equal(playerView.rooms.some(r => r.id === added.roomId), false);

    assert.equal(store.undo(), true);
    assert.equal(store.getSnapshot().rooms.some(r => r.id === added.roomId), false);
    assert.equal(store.redo(), true);
    assert.equal(store.getSnapshot().rooms.some(r => r.id === added.roomId), true);

    const cyber = parseWorldBlueprint(JSON.stringify(createCyberpunkHubStarter()));
    assert.equal(cyber.packId, 'cyberpunk-industrial');
    assert.match(sha256Bytes(new Uint8Array([1, 2, 3])), /^[0-9a-f]{64}$/);
    console.log('L1 微内核纯 Node ESM 冒烟通过：schema 校验、共墙房间命令/撤销、玩家零泄漏过滤、双主题样板与 SHA-256 均不依赖 DOM 或浏览器运行时。');
  `
  const executed = spawnSync(process.execPath, ['--input-type=module', '-e', smoke], { cwd: root, encoding: 'utf8' })
  if (executed.status !== 0) throw new Error(executed.stdout + executed.stderr)
  process.stdout.write(`L1 微内核无 DOM 边界与原生 Node 编译通过（${files.length} 个源码模块）。\n${executed.stdout}`)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
