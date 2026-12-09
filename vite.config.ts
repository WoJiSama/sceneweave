import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process'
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

export default defineConfig({
  define: { __SCENEWEAVE_BUILD_VERSION__: JSON.stringify(writerBuild()) },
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
        chunkFileNames({ facadeModuleId, name }) {
          const entry = facadeModuleId?.replaceAll('\\', '/')
          const pack = entry?.match(/\/src\/v2\/packs\/([^/]+)\/index\.ts$/)
          if (pack) return `assets/pack-${pack[1]}-[hash].js`
          if (entry?.endsWith('/src/v2/render/three/index.ts')) return 'assets/render-three-[hash].js'
          if (name === 'pack-registry') return 'assets/studio-pack-registry-[hash].js'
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
