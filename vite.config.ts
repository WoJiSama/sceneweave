import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import packageInfo from './package.json'
import { packageAliases } from './tools/package-aliases.mjs'

function writerBuild(): string {
  const version = packageInfo.version
  const options: ExecFileSyncOptionsWithStringEncoding = {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  }
  try {
    const commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], options).trim()
    const dirty = execFileSync('git', ['status', '--porcelain'], options).length > 0
    return `${version}+g${commit}${dirty ? '.dirty' : ''}`
  } catch {
    return version
  }
}

function installedAssetPacks(): string[] {
  if (process.env.VITEST) return []
  const root = fileURLToPath(new URL('./public/assets/packs', import.meta.url))
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-z0-9][a-z0-9-]*$/.test(entry.name)
      && existsSync(join(root, entry.name, 'manifest.json')))
    .map(entry => entry.name)
    .sort()
}

export default defineConfig({
  define: {
    __SCENEWEAVE_BUILD_VERSION__: JSON.stringify(writerBuild()),
    __SCENEWEAVE_ASSET_PACKS__: JSON.stringify(installedAssetPacks()),
  },
  // GitHub Pages 项目站点部署在 /sceneweave/ 子路径下；仅生产构建带前缀，
  // dev/测试保持根路径。素材加载统一走 import.meta.env.BASE_URL
  base: process.env.NODE_ENV === 'production' ? '/sceneweave/' : '/',
  plugins: [react()],
  resolve: {
    alias: [
      ...packageAliases,
      {
        find: /^@sceneweave\//,
        replacement: '@sceneweave/',
        customResolver(id) { throw new Error(`Unknown Sceneweave entry: ${id}`) },
      },
    ],
  },
  optimizeDeps: { entries: ['index.html'] },
  build: {
    rollupOptions: {
      output: {
        chunkFileNames({ facadeModuleId, moduleIds, name }) {
          const entry = facadeModuleId?.replaceAll('\\', '/')
          const pack = entry?.match(/\/src\/v2\/packs\/([^/]+)\/index\.ts$/)
          if (pack) return `assets/pack-${pack[1]}-[hash].js`
          const dataEntry = entry?.match(/\/src\/v2\/(core|storage)\/index\.ts$/)
          if (dataEntry) return `assets/${dataEntry[1]}-[hash].js`
          const modules = moduleIds.map(id => id.replaceAll('\\', '/'))
          if (name === 'pack' && modules.some(id => id.endsWith('/src/v2/core/pack.ts'))) {
            return 'assets/core-pack-[hash].js'
          }
          const extensionPath = /\/src\/v2\/extensions\/([^/]+)\/(index|panel|layer3d|overlay2d|preview|script)\.tsx?$/
          // Rollup can put a dynamic entry into a chunk without a facade.
          const extension = entry?.match(extensionPath) ?? modules.map(id => id.match(extensionPath)).find(Boolean)
          if (extension) {
            const [, id, part] = extension
            return `assets/ext-${id}${part === 'index' ? '' : `-${part}`}-[hash].js`
          }
          if (entry?.endsWith('/src/v2/render/three/index.ts') || modules.some(id => id.endsWith('/src/v2/render/three/index.ts'))) {
            return 'assets/render-three-[hash].js'
          }
          if (name === 'pack-registry' || name === 'pack-tokens') return `assets/studio-${name}-[hash].js`
          return 'assets/[name]-[hash].js'
        },
        manualChunks(id) {
          if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'vendor-react'
          if (/\/node_modules\/(?:zod|dexie|fflate|polygon-clipping|earcut)\//.test(id)) return 'vendor-data'
          if (id.includes('/node_modules/lucide-react/')) return 'vendor-icons'
        },
      },
    },
  },
  server: { watch: { ignored: ['**/work/**', '**/local-data/**', '**/test-results/**', '**/playwright-report/**'] } },
  test: { include: ['src/**/*.test.ts', 'tools/architecture.test.mjs'], environment: 'node' },
})
