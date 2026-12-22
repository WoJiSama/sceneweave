import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { checkSource } from './check-architecture.mjs'
import { resolvePackageEntry } from './package-aliases.mjs'
import viteConfig from '../vite.config.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const normalize = file => file.replaceAll('\\', '/')
const appConfig = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8'))
const { options } = ts.parseJsonConfigFileContent(appConfig, ts.sys, root)

// The future packages exist only in this resolver fixture, including IDs from outside the spec's examples.
const entries = [
  ['core', 'core/index.ts'], ['terrain', 'terrain/index.ts'], ['render-canvas2d', 'render/canvas2d/index.ts'],
  ['render-three', 'render/three/index.ts'], ['ai', 'ai/index.ts'], ['generators', 'generators/index.ts'],
  ['storage', 'storage/index.ts'], ['storage/home-index', 'storage/home-index.ts'],
  ['exporters', 'exporters/index.ts'], ['exporters/glb', 'exporters/glb-exporter.ts'],
  ['worldkit-bridge', 'bridges/worldkit/index.ts'], ['pack-fantasy-medieval', 'packs/fantasy-medieval/index.ts'],
  ['pack-new-pack', 'packs/new-pack/index.ts'], ['ext-director', 'extensions/director/index.ts'],
  ['ext-future-addon', 'extensions/future-addon/index.ts'],
]
const invalid = ['core/world', 'core/index.js', 'core-extra', 'storage/', 'storage/home-index.js', 'storage/home-index/extra',
  'exporters/glb/extra', 'worldkit-bridge/private',
  'unknown', 'compat', 'ext-', 'pack-', 'ext-..', 'pack-.', 'ext-../core', 'pack-foo/../../storage', 'ext-foo/../bar',
  'pack-foo\\index.js', 'ext-foo/model', 'pack-foo?raw', 'ext-%2e%2e%2fcore', 'ext-foo#anything']

describe('logical package resolution', () => {
  it.each(entries)('resolves @sceneweave/%s to its exact TypeScript and Vite entry', (name, target) => {
    const specifier = `@sceneweave/${name}`
    const entry = normalize(join(root, 'src/v2', target))
    const host = {
      fileExists: file => normalize(file) === entry,
      directoryExists: dir => entry.startsWith(`${normalize(dir).replace(/\/$/, '')}/`),
      readFile: () => undefined,
    }
    const { resolvedModule } = ts.resolveModuleName(specifier, join(root, 'src/v2/studio/file.ts'), options, host)
    expect(resolvedModule?.resolvedFileName).toBe(entry)
    expect(resolvePackageEntry(specifier)).toBe(entry)
    const alias = viteConfig.resolve.alias.find(rule => rule.find.test(specifier))
    expect(specifier.replace(alias.find, alias.replacement)).toBe(entry)
  })

  it.each(invalid)('rejects @sceneweave/%s before a bundler can apply a broad wildcard', name => {
    const specifier = `@sceneweave/${name}`
    expect(resolvePackageEntry(specifier)).toBeUndefined()
    const fallback = viteConfig.resolve.alias.find(rule => rule.find.test(specifier))
    expect(() => fallback.customResolver(specifier)).toThrow('Unknown Sceneweave entry')
    expect(() => checkSource('studio/file.ts', `import ${JSON.stringify(specifier)}`)).toThrow(/dependency outside/)
  })
})

describe('production import firewall', () => {
  const pureLibraries = ['zod', 'earcut', 'polygon-clipping']
  it.each([
    ['core/file.ts', pureLibraries], ['terrain/file.ts', pureLibraries],
    ['packs/new-pack/file.ts', [...pureLibraries, 'three/addons/geometries/BoxLineGeometry.js']],
    ['render/canvas2d/file.ts', pureLibraries], ['render/three/file.ts', [...pureLibraries, 'three']],
    ['ai/file.ts', pureLibraries], ['generators/file.ts', pureLibraries],
    ['storage/file.ts', [...pureLibraries, 'dexie', 'fflate']],
    ['exporters/file.ts', [...pureLibraries, 'dexie', 'fflate', 'three']],
    ['extensions/custom/view.ts', ['zod', 'react', 'lucide-react', 'three']],
    ['bridges/custom/file.ts', [...pureLibraries, 'fflate', 'three']],
    ['studio/file.ts', ['@vendor/library/subpath', 'another-library', 'react-dom/client', 'node:path']],
  ])('preserves allowed external dependencies in %s', (file, libraries) => {
    const imports = libraries.map(name => `import ${JSON.stringify(name)}`).join('\n')
    expect(() => checkSource(file, imports)).not.toThrow()
  })

  const allowed = [
    ['studio/view.ts', "import '../../styles.css'"],
    ['core/index.ts', "export * from './private.js'"],
    ['core/private.ts', "import { z } from 'zod'"],
    ['terrain/index.ts', "export type { WorldViewV2 } from '@sceneweave/core'"],
    ['terrain/sample.ts', "type Point = import('../core/index.js').PointMm"],
    ['terrain/private.ts', "import polygonClipping from 'polygon-clipping'"],
    ['render/canvas2d/editor.ts', "import type { T } from '../../terrain/index.js'"],
    ['render/three/engine.ts', "import('three/addons/loaders/GLTFLoader.js')"],
    ['packs/new-pack/props.ts', "import type { Object3D } from 'three'"],
    ['packs/new-pack/index.ts', "export * from './internal/props.js'"],
    ['storage/archive.ts', "import 'fflate'; import 'dexie'; import 'zod'"],
    ['storage/home-index.ts', "import type { MapDirectoryV2 } from './project-db.js'"],
    ['generators/level.ts', "import '@sceneweave/terrain'; import '@sceneweave/core'"],
    ['ai/plan.ts', "import type { WorldStore } from '../core/index.js'"],
    ['extensions/future-addon/model.ts', "import { z } from 'zod'; export * from '@sceneweave/terrain'"],
    ['extensions/future-addon/panel.tsx', "import 'react'; import 'lucide-react'; import './style.css'"],
    ['extensions/future-addon/layer.ts', "import 'three'; import './model.js'"],
    ['exporters/view.ts', "import('@sceneweave/render-three'); export type { T } from '@sceneweave/render-canvas2d'"],
    ['bridges/worldkit/index.ts', "import 'fflate'; import '@sceneweave/exporters'; import('@sceneweave/exporters/glb')"],
    ['bridges/worldkit/publish.ts', "import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'"],
    ['bridges/other/index.ts', "export { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'"],
    ['bridges/other/index.ts', "import '@sceneweave/core'; import '@sceneweave/terrain'; import '@sceneweave/render-three'; import '../../exporters/index.js'"],
    ['studio/view.ts', "export type { T } from 'three'; type X = typeof import('@sceneweave/render-three'); import('three')"],
    ['studio/view.ts', "import type { T } from '@sceneweave/pack-new-pack'; import('@sceneweave/render-three')"],
    ['studio/view.ts', "export type * from '../render/three/index.js'; import('../packs/new-pack/index.js')"],
    ['studio/view.ts', "import '../bridges/other/index.js'"],
    ['studio/view.ts', "import { readHomeMapDirectory } from '@sceneweave/storage/home-index'"],
    ['studio/view.ts', "import type { T } from '@sceneweave/exporters/glb'; import('@sceneweave/ext-future-addon')"],
    ['studio/view.ts', "import type { T } from '@sceneweave/ext-future-addon'"],
    ['studio/view.ts', 'import(`@sceneweave/worldkit-bridge`); import("@sceneweave/pack-new-pack")'],
  ]
  it('keeps showcase identity in the catalog and out of spatial features', () => {
    expect(() => checkSource('studio/studio-showcases.ts', "export const example = { key: 'sky-island' }")).not.toThrow()
    expect(() => checkSource('studio/studio-showcases.ts', "export const data = [{ key: 'atlantis' }] as const")).not.toThrow()
    for (const [file, source] of [
      ['core/world.ts', "type Form = 'vault' | 'atlantis'"],
      ['terrain/ground.ts', 'const cliffFortress = true'],
      ['studio/studio-showcases.ts', "if (key === 'sky-island') loadWithOverrides()"],
      ['render/three/frame.ts', 'const isAtlantisFrame = true'],
      ['core/world.ts', "type Settings = { 'useCanyonCityWalls': boolean }"],
      ['render/three/sky.ts', "if (id === 'canyon-city') sky()"],
      ['studio/Tools.tsx', 'const menu = <button>云境浮空城专用</button>'],
    ]) expect(() => checkSource(file, source)).toThrow(/showcase-specific/)
  })

  it.each(allowed)('allows %s → %s', (file, source) => expect(() => checkSource(file, source)).not.toThrow())

  const forbidden = [
    ['studio/view.ts', "import '../storage/private.css'"],
    ['studio/view.ts', "import 'src/v2/core/world.js'"],
    ['studio/view.ts', "import '@sceneweave/ext-future-addon'"],
    ['terrain/file.ts', "import 'fflate'"],
    ['extensions/custom/file.ts', "import 'earcut'"],
    ['bridges/other/file.ts', "import type { T } from '../../studio/index.js'"],
    ['bridges/other/file.ts', "import '@sceneweave/worldkit-bridge'"],
    ['bridges/other/file.ts', "import '@sceneweave/render-canvas2d'"],
    ['bridges/other/file.ts', "import 'react'"],
    ['bridges/other/file.ts', "import 'dexie'"],
    ['studio/view.ts', "import '@sceneweave/pack-new-pack'"],
    ['studio/view.ts', "export * from '../packs/new-pack/index.js'"],
    ['studio/view.ts', "import { Engine } from '@sceneweave/render-three'"],
    ['studio/view.ts', "import { type T } from 'three'"],
    ['studio/view.ts', "export { T } from 'three/addons/loaders/GLTFLoader.js'"],
    ['core/index.ts', "export * from '@sceneweave/terrain'"],
    ['core/index.ts', "import type { MapDirectoryV2 } from '@sceneweave/storage/home-index'"],
    ['core/model.ts', "import type { T } from 'three'"],
    ['core/model.ts', "export * from '../terrain/index.js'"],
    ['core/model.ts', "import './local'"],
    ['terrain/model.ts', "import type { Schema } from '../core/validate.js'"],
    ['terrain/model.ts', "type A = typeof import('node:fs')"],
    ['terrain/model.ts', "import('react')"],
    ['terrain/model.ts', "import 'three/addons/math/Noise.js'"],
    ['terrain/model.ts', "import './terrain.css'"],
    ['terrain/model.ts', 'globalThis.Math.random()'],
    ['terrain/model.ts', '/// <reference lib="dom" />\nexport const root = document'],
    ['render/canvas2d/index.ts', "import '@sceneweave/render-three'"],
    ['render/three/index.ts', "import('@sceneweave/pack-new-pack')"],
    ['packs/new-pack/index.ts', "export * from '@sceneweave/pack-sibling'"],
    ['packs/new-pack/index.ts', "type A = import('../sibling/index.js').Themes"],
    ['extensions/future-addon/view.ts', "import type { T } from '@sceneweave/ext-sibling'"],
    ['extensions/future-addon/view.ts', "export type * from '../sibling/index.js'"],
    ['extensions/future-addon/view.ts', "import('@sceneweave/pack-new-pack')"],
    ['extensions/future-addon/model.ts', "import 'react'"],
    ['extensions/future-addon/view.ts', "import '../../studio/index.js'"],
    ['bridges/worldkit/export.ts', "type A = typeof import('../../studio/index.js')"],
    ['bridges/worldkit/export.ts', "import('@sceneweave/ext-director')"],
    ['bridges/worldkit/export.ts', "import('@sceneweave/storage')"],
    ['generators/level.ts', "import '../core/private/index.js'"],
    ['ai/request.ts', "import '@sceneweave/generators'"],
    ['exporters/index.ts', "export { serialize } from './glb-exporter.js'"],
    ['exporters/glb-plugin.ts', "import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'"],
    ['bridges/other/compile.ts', "import '../../exporters/glb-exporter.js'"],
    ['studio/view.ts', "import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'"],
    ['exporters/compile.ts', "import '@sceneweave/storage'"],
    ['storage/index.ts', "export type { T } from '@sceneweave/exporters'"],
    ['storage/home-index.ts', "import 'dexie'"],
    ['storage/home-index.ts', "import 'zod'"],
    ['storage/home-index.ts', "import('fflate')"],
    ['storage/home-index.ts', "import '@sceneweave/core'"],
    ['storage/home-index.ts', "import '@sceneweave/storage'"],
    ['storage/home-index.ts', "export * from './project-db.js'"],
    ['studio/view.ts', "import '../storage/home-index.js'"],
    ['studio/view.ts', "export * from '../core/private.js'"],
    ['studio/view.ts', "type A = import('../render/three/engine.js').Size"],
    ['studio/view.ts', "import('../packs/new-pack/props.js')"],
    ['studio/view.ts', "import '../storage/index.ts'"],
    ['studio/view.ts', "import '../core'"],
    ['studio/view.ts', "import '../core/index.js?raw'"],
    ['studio/view.ts', "import('../exporters/glb-exporter.js')"],
    ['studio/view.ts', "import { type T } from '@sceneweave/exporters/glb'"],
    ['studio/view.ts', "import '/src/v2/core/validate.ts'"],
    ['studio/view.ts', 'import(`@sceneweave/ext-${id}`)'],
    ['studio/view.ts', 'import(path)'],
    ['studio/view.ts', "import.meta.glob('../packs/*/props.ts')"],
    ['studio/view.ts', "import type X = require('../core/private.js')"],
    ['studio/view.ts', "require('../core/private.js')"],
    ['studio/view.ts', "import '../compat/index.js'"],
    ['compat/index.ts', 'export {}'],
  ]
  it.each(forbidden)('rejects %s → %s', (file, source) => expect(() => checkSource(file, source)).toThrow())
})

const execFileAsync = promisify(execFile)

async function withTerrainFixture(check) {
  const work = join(root, 'work')
  mkdirSync(work, { recursive: true })
  const fixture = mkdtempSync(join(work, 'terrain-firewall-'))
  if (dirname(fixture) !== work) throw new Error('Unexpected fixture directory')
  try {
    mkdirSync(join(fixture, 'tools'))
    for (const file of ['tsconfig.json', 'tsconfig.shared.json', 'tools/check-shared.mjs', 'tools/check-architecture.mjs', 'tools/package-aliases.mjs']) {
      cpSync(join(root, file), join(fixture, file))
    }
    mkdirSync(join(fixture, 'src/v2/terrain'), { recursive: true })
    await check(fixture)
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
}

async function runSharedCheck(fixture) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ['tools/check-shared.mjs'], {
      cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 25000,
    })
    return { status: 0, stdout, stderr }
  } catch (error) {
    if (typeof error?.code !== 'number') throw error
    return { status: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
}

it.concurrent('rejects direct browser globals in core and terrain, including in functions never called by the smoke test', { timeout: 30000 }, async () => {
  await withTerrainFixture(async fixture => {
    const core = join(fixture, 'src/v2/core')
    const terrain = join(fixture, 'src/v2/terrain')
    mkdirSync(core)
    writeFileSync(join(core, 'index.ts'), [
      "import { z } from 'zod'",
      'export const height = z.number().parse(1)',
      "export const canvas = () => document.createElement('canvas')",
      'export const location = () => window.location',
      "export const request = () => fetch('/')",
    ].join('\n'))
    writeFileSync(join(terrain, 'index.ts'), [
      "export { height } from '@sceneweave/core'",
      'export const canvas = () => new OffscreenCanvas(1, 1)',
      'export const language = () => globalThis.navigator.language',
      "export const storage = () => globalThis['localStorage']",
      'export const cwd = () => process.cwd()',
    ].join('\n'))
    writeFileSync(join(terrain, 'terrain.test.ts'), 'const testOnly: never = 123')
    const result = await runSharedCheck(fixture)
    expect(result.status).toBe(1)
    const diagnostics = [...normalize(result.stderr).matchAll(/src\/v2\/(\S+\.ts)\((\d+),\d+\): error TS/g)]
    expect(diagnostics.map(([, file, line]) => `${file}:${line}`).sort()).toEqual([
      'core/index.ts:3', 'core/index.ts:4', 'core/index.ts:5',
      'terrain/index.ts:2', 'terrain/index.ts:3', 'terrain/index.ts:4', 'terrain/index.ts:5',
    ])
  })
})

it.concurrent('executes the public terrain entry in native Node and surfaces initialization failures', { timeout: 30000 }, async () => {
  await withTerrainFixture(async fixture => {
    cpSync(join(root, 'src/v2/core'), join(fixture, 'src/v2/core'), { recursive: true, filter: file => !file.endsWith('.test.ts') })
    writeFileSync(join(fixture, 'src/v2/terrain/index.ts'), `
      import { createBlankWorld } from '@sceneweave/core'
      import { createBlankWorld as relativeCore } from '../core/index.js'
      if (createBlankWorld !== relativeCore) throw new Error('Core loaded twice')
      for (const name of ['navigator', 'fetch', 'sessionStorage']) {
        if (Reflect.get(globalThis, name) !== undefined) throw new Error('Browser global visible: ' + name)
      }
      throw new Error('terrain initialization failed')
    `)
    const result = await runSharedCheck(fixture)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Error: terrain initialization failed')
  })
})
