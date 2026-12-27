import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { expect, test, type Page, type Response } from '@playwright/test'
import { createBlankWorld } from '../src/v2/core/index.js'
import { createBlankMap, openCrawler } from './home-actions'

const mapTab = (page: Page) => page.getByRole('tab', { name: '地图工坊' })
const tokenTab = (page: Page) => page.getByRole('tab', { name: 'Token 棋子' })
const workspaceChunk = /\/StudioWorkspace(?:\.tsx|-[\w-]+\.js)$/
const workshopChunk = /\/TokenWorkshop(?:\.tsx|-[\w-]+\.js)$/
const tokenHomeChunk = /\/StudioTokenHome(?:\.tsx|-[\w-]+\.js)$/
const coreChunk = /\/(?:assets\/core-[\w-]{8}\.js|v2\/core\/index\.ts)$/
const storageChunk = /\/(?:assets\/storage-[\w-]{8}\.js|v2\/storage\/index\.ts)$/
const editorStyles = /\/(?:studio-workspace(?:-styles)?|miniatures)(?:-[\w-]+)?\.css$/
const miniaturePack = /\/pack-miniatures-[\w-]+\.js$|\/packs\/miniatures\//
const heavyAssets = /\.(?:sceneweave2\.zip|glb)$|\/(?:render-three-|three[./_-]|miniature-viewport-|v2\/render\/three\/)/
const lazyData = [coreChunk, storageChunk, /\/vendor-data-|\/\.vite\/deps\/(?:dexie|earcut|fflate|polygon-clipping|zod)\.js$/]

function requestsFrom(page: Page) {
  const paths: string[] = []
  page.on('request', request => paths.push(new URL(request.url()).pathname))
  return paths
}

async function totalResponseBytes(responses: readonly Response[], encoding: 'raw' | 'gzip' = 'raw') {
  const sizes = await Promise.all(responses.map(async response => {
    expect(response.ok(), response.url()).toBe(true)
    const body = await response.body()
    return encoding === 'gzip' ? gzipSync(body).length : body.length
  }))
  return sizes.reduce((total, size) => total + size, 0)
}

test('keeps Maps home, Token home and blank maps within their on-demand loading budgets', async ({ page }) => {
  const requests = requestsFrom(page)
  const responses: Response[] = []
  page.on('response', response => responses.push(response))
  const responsesMatching = (pattern: RegExp) => responses.filter(response => pattern.test(new URL(response.url()).pathname))
  const mapThumbnails = /\/home-scenes\/thumbs\/[^/]+\.webp$/
  const tokenThumbnails = /\/miniatures\/thumbs\//
  const tokenWebPs = /\/miniatures\/thumbs\/[^/]+\.webp$/
  const editor2dChunk = /\/(?:assets\/editor2d-[\w-]+\.js|v2\/render\/canvas2d\/editor2d\.ts)$/
  const themePackChunk = /\/(?:assets\/pack-|v2\/packs\/)/
  const extensionChunk = /\/(?:assets\/ext-|v2\/extensions\/)/
  const blank2dDeferred = [heavyAssets, themePackChunk, extensionChunk]
  const homeDeferred = [workspaceChunk, workshopChunk, editor2dChunk, ...lazyData, ...blank2dDeferred]

  const production = await test.step('Idle Maps home', async () => {
    await page.goto('./')
    await expect(mapTab(page)).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => responsesMatching(mapThumbnails).length).toBe(4)
    await page.waitForLoadState('networkidle')
    expect(responsesMatching(mapThumbnails)).toHaveLength(4)
    const entry = await page.locator('script[type="module"][src]').last()
      .evaluate((script: HTMLScriptElement) => new URL(script.src).pathname)
    const isProduction = entry.includes('/assets/')
    if (isProduction) {
      const bundles = responsesMatching(/\.(?:js|css)$/)
      expect(bundles.map(response => new URL(response.url()).pathname)).toContain(entry)
      expect(bundles.length, 'Initial JS and CSS requests').toBeLessThanOrEqual(4)
      // Measure gzipped bodies consistently even when Vite Preview serves them uncompressed.
      const bytes = await totalResponseBytes(bundles, 'gzip')
      // Report every budget result and continue checking the loading transitions even when a budget fails the test.
      expect.soft(bytes, 'Initial JS and CSS gzip bytes').toBeLessThan(115 * 1024)
      expect.soft(bytes - 110_867, 'Gzip growth from the previous home page').toBeLessThan(819)
      expect.soft(bytes, 'Initial JS and CSS vs. the M1 production bundle').toBeLessThanOrEqual(102_234)
      expect.soft(await totalResponseBytes(responsesMatching(mapThumbnails)), 'Map showcase WebP bytes').toBeLessThan(180_000)
    }
    expect(requests.filter(path => tokenThumbnails.test(path) || homeDeferred.some(pattern => pattern.test(path))),
      'Deferred requests on Maps home').toEqual([])
    expect(requests.some(path => tokenHomeChunk.test(path))).toBe(false)
    return isProduction
  })

  await test.step('Token home', async () => {
    await tokenTab(page).click()
    await expect(page.getByRole('region', { name: '个人棋子库' }).locator('.sw-empty-state')).toBeVisible()
    await expect.poll(() => responsesMatching(tokenWebPs).length).toBe(4)
    expect(requests.filter(path => tokenHomeChunk.test(path))).toHaveLength(1)
    if (production) {
      expect(await totalResponseBytes(responsesMatching(tokenWebPs)), 'Token showcase WebP bytes').toBeLessThan(60 * 1024)
    }
    expect(requests.filter(path => homeDeferred.some(pattern => pattern.test(path))), 'Deferred requests on Token home').toEqual([])
  })

  await test.step('Blank 2D map', async () => {
    await mapTab(page).click()
    await createBlankMap(page)
    await expect(page.getByLabel('编辑战术地图')).toBeVisible()
    // Rollup can inline editor2d in the lazy workspace chunk. In development
    // the source modules are served separately.
    const editorModules = [workspaceChunk, coreChunk, storageChunk]
    if (!production) editorModules.push(editor2dChunk)
    expect(requests, 'Blank 2D editor modules').toEqual(expect.arrayContaining(
      editorModules.map(pattern => expect.stringMatching(pattern)),
    ))
    expect(requests.filter(path => blank2dDeferred.some(pattern => pattern.test(path))), 'Deferred requests in blank 2D').toEqual([])
  })

  await test.step('Blank 3D map', async () => {
    await page.getByLabel('编辑器工具栏').getByRole('button', { name: '3D 沙盘' }).click()
    await expect(page.locator('.sw-three-host canvas')).toBeVisible()
    await expect(page.getByRole('group', { name: '漫游与战争迷雾', exact: true })).toBeVisible()
    expect(requests, 'Blank 3D renderer, theme pack and walkthrough').toEqual(expect.arrayContaining([
      expect.stringMatching(/\/(?:assets\/render-three-[\w-]+\.js|v2\/render\/three\/index\.ts)$/),
      expect.stringMatching(/\/(?:assets\/pack-fantasy-medieval-[\w-]+\.js|v2\/packs\/fantasy-medieval\/index\.ts)$/),
      expect.stringMatching(/\/(?:assets\/ext-walkthrough-[\w-]{8}\.js|v2\/extensions\/walkthrough\/index\.ts)$/),
      expect.stringMatching(/\/(?:assets\/ext-walkthrough-panel-[\w-]+\.js|v2\/extensions\/walkthrough\/panel\.tsx)$/),
    ]))
    expect(requests.filter(path => /\/(?:assets\/ext-[^/]+-layer3d-|v2\/extensions\/[^/]+\/layer3d\.tsx?$)/.test(path)),
      'Extension layers in blank 3D').toEqual([])
    expect(requests.filter(path => /\/(?:assets\/ext-surface-materials-|v2\/extensions\/surface-materials\/)/.test(path)),
      'Surface materials extension in blank 3D').toEqual([])
  })
})

test('keeps an untouched Maps home lightweight and reads miniature summaries only on the Token tab', async ({ page }) => {
  await page.route('**/seed-local.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('./seed-local.html')
  await page.evaluate(async () => {
    const request = indexedDB.open('sceneweave-miniature-parts', 30)
    await new Promise<void>((resolve, reject) => {
      request.onupgradeneeded = () => {
        request.result.createObjectStore('miniatures', { keyPath: 'id' }).add({ id: 'legacy-token', name: '旧棋子' })
      }
      request.onsuccess = () => { request.result.close(); resolve() }
      request.onerror = () => reject(request.error)
    })
  })
  await page.addInitScript(() => {
    const getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args: Parameters<typeof getAll>) {
      if (this.name === 'miniatures') performance.mark('home-miniatures-read')
      return getAll.apply(this, args)
    }
  })

  const requests = requestsFrom(page)
  await page.goto('./')
  await expect(mapTab(page)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('region', { name: '精选示范场景' }).locator('img')).toHaveCount(4)
  await page.waitForTimeout(350)
  expect(requests.filter(path => /\/miniatures\/thumbs\//.test(path)
    || [workspaceChunk, workshopChunk, miniaturePack, heavyAssets, ...lazyData].some(pattern => pattern.test(path)))).toEqual([])
  expect(await page.evaluate(() => performance.getEntriesByName('home-miniatures-read').length)).toBe(0)

  // Preview builds load the home entry, React, and the home stylesheet.
  const entry = await page.locator('script[type="module"][src]').last().getAttribute('src')
  if (entry?.includes('/assets/')) {
    const initial = [...new Set(requests.filter(path => /\.(?:js|css)$/.test(path)))].sort()
    expect(initial).toHaveLength(3)
    expect(initial).toContain(entry)
    expect(initial).toEqual(expect.arrayContaining([
      expect.stringMatching(/\/vendor-react-/), expect.stringMatching(/\/index-[\w-]+\.css$/),
    ]))
  }

  await tokenTab(page).click()
  await expect(page.getByRole('heading', { name: '旧棋子' })).toBeVisible()
  await expect(page.getByRole('region', { name: '个人棋子库' }).locator('img')).toHaveCount(0)
  await expect.poll(() => requests.filter(path => /\/miniatures\/thumbs\//.test(path)).map(path => path.split('/').at(-1)).sort())
    .toEqual(['block-player.webp', 'burrower.webp', 'crawler.webp', 'ogre.webp'])
  expect(requests.filter(path => [workspaceChunk, workshopChunk, miniaturePack, heavyAssets, ...lazyData].some(pattern => pattern.test(path)))).toEqual([])
})

test('synchronizes keyboard tabs, direct links, and browser history under the current path', async ({ page }) => {
  await page.goto('./?ref=portal#tokens')
  const path = new URL(page.url()).pathname
  await expect(tokenTab(page)).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#sw-home-panel-maps')).toBeHidden()
  await tokenTab(page).focus()
  await tokenTab(page).press('ArrowLeft')
  await expect(mapTab(page)).toBeFocused()
  await expect(mapTab(page)).toHaveAttribute('aria-selected', 'true')
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(path + '?ref=portal')
  expect(new URL(page.url()).hash).toBe('')
  await mapTab(page).press('ArrowRight')
  await expect(tokenTab(page)).toBeFocused()
  await expect(page.getByRole('tabpanel', { name: 'Token 棋子' })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('tab')).toBe('tokens')

  await page.evaluate(() => {
    history.pushState(null, '', '?ref=portal')
    document.querySelector<HTMLButtonElement>('#sw-home-tab-maps')?.click()
  })
  await expect(mapTab(page)).toHaveAttribute('aria-selected', 'true')
  await page.goBack()
  await expect(tokenTab(page)).toHaveAttribute('aria-selected', 'true')
  await page.goForward()
  await expect(mapTab(page)).toHaveAttribute('aria-selected', 'true')
  await page.goto('./#tab=tokens')
  await expect(tokenTab(page)).toHaveAttribute('aria-selected', 'true')
  await page.goto('./?tab=tokens')
  await expect(tokenTab(page)).toHaveAttribute('aria-selected', 'true')
})

test('cancels quick hover and focus prefetch, then warms only editor modules on intent', async ({ page }) => {
  const requests = requestsFrom(page)
  await page.goto('./')
  const mapStarter = page.locator('[data-showcase="sky-island"]')
  await mapStarter.evaluate(node => {
    node.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    node.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))
    node.focus()
    node.blur()
  })
  await page.waitForTimeout(300)
  expect(requests.filter(path => [workspaceChunk, ...lazyData].some(pattern => pattern.test(path)))).toEqual([])
  await mapStarter.hover()
  await expect.poll(() => requests.some(path => workspaceChunk.test(path))).toBe(true)
  await expect.poll(() => requests.some(path => lazyData.some(pattern => pattern.test(path)))).toBe(true)
  expect(requests.filter(path => workshopChunk.test(path) || miniaturePack.test(path)
    || heavyAssets.test(path) || editorStyles.test(path))).toEqual([])

  await tokenTab(page).click()
  await page.getByRole('button', { name: '新建棋子', exact: true }).evaluate((node: HTMLButtonElement) => node.click())
  const dialog = page.getByRole('dialog', { name: '新建棋子' })
  await expect(dialog.getByRole('group', { name: '方块棋子' }).getByRole('button')).toHaveCount(2)
  await expect(dialog.getByRole('group', { name: '地穴生物' }).getByRole('button')).toHaveCount(4)
  await expect(dialog.getByRole('group', { name: '人形骨架' }).getByRole('button')).toHaveCount(3)
  await expect.poll(() => requests.some(path => workshopChunk.test(path))).toBe(true)
  await expect.poll(() => requests.some(path => miniaturePack.test(path))).toBe(true)
  expect(requests.filter(path => heavyAssets.test(path) || editorStyles.test(path))).toEqual([])
})

test('reports actual showcase bytes on a scrolled home and in the template dialog', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 670 })
  await page.goto('./')
  // Hold the second half of a real ZIP so the assertions don't depend on network speed.
  await page.evaluate(() => {
    const fetchFile = window.fetch
    window.fetch = async (...args) => {
      const response = await fetchFile(...args)
      if (!/\/(terraced|ruins)\.sceneweave2\.zip$/.test(response.url)) return response
      const bytes = new Uint8Array(await response.arrayBuffer())
      const split = Math.ceil(bytes.length / 2)
      const headers = new Headers()
      if (response.url.endsWith('/terraced.sceneweave2.zip')) headers.set('Content-Length', String(bytes.length))
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, split))
          window.addEventListener('finish-showcase', () => {
            controller.enqueue(bytes.subarray(split))
            controller.close()
          }, { once: true })
        },
      }), { headers })
    }
  })
  const finish = () => page.evaluate(() => window.dispatchEvent(new Event('finish-showcase')))
  const progress = page.getByRole('progressbar')
  const group = page.getByRole('group', { name: '河畔街区', exact: true })
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await group.getByRole('button', { name: '下载工程' }).click()
  await expect(progress).toHaveAccessibleName('河畔街区下载进度')
  await expect(progress).toHaveAttribute('aria-valuenow', '50')
  await expect(progress).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.sw-download')).toContainText(/\d+\.\d+ KB\s*\/\s*\d+\.\d+ KB\s*50%/)
  const [download] = await Promise.all([page.waitForEvent('download'), finish()])
  expect(download.suggestedFilename()).toBe('河畔街区.sceneweave2.zip')
  await expect(progress).toHaveCount(0)
  // Reopening the downloaded example must not start a second (blocked) stream.
  await group.getByRole('button', { name: '河畔街区', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('河畔街区')
  await page.getByRole('button', { name: '首页', exact: true }).click()

  await page.getByRole('button', { name: '新建地图', exact: true }).click()
  const modal = page.getByRole('dialog', { name: '新建地图' })
  await modal.getByRole('button', { name: '使用模板' }).click()
  await modal.getByRole('button', { name: '经典', exact: true }).click()
  await modal.getByRole('button', { name: '旧墓库', exact: true }).click()
  await expect(progress).toHaveAccessibleName('旧墓库下载进度')
  await expect(modal.locator('.sw-download')).toContainText(/已下载 \d+\.\d+ KB/)
  await expect(progress).toBeInViewport({ ratio: 1 })
  await expect(progress).not.toHaveAttribute('aria-valuenow')
  await expect(modal.locator('.sw-download')).not.toContainText('%')
  await finish()
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('旧墓库')
  await expect(progress).toHaveCount(0)
})

test('retries a failed showcase download and preserves query and hash shortcuts', async ({ page }) => {
  let failDownload: (() => void) | undefined
  const firstDownload = new Promise<void>(resolve => { failDownload = resolve })
  let downloads = 0
  await page.route('**/projects/ruins.sceneweave2.zip', async route => {
    if (++downloads === 1) {
      await firstDownload
      await route.fulfill({ status: 503 })
    } else await route.continue()
  })
  await page.goto('./?scene=ruins&ref=portal')
  try {
    await expect(page.getByRole('status')).toHaveText('正在下载示范场景…')
  } finally {
    failDownload?.()
  }
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('样板下载失败（503）')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await alert.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('旧墓库')
  expect(downloads).toBe(2)
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(mapTab(page)).toHaveAttribute('aria-selected', 'true')
  expect(new URL(page.url()).search).toBe('?ref=portal')
  await page.goto('./#cyberpunk-hub')
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('冷媒转运枢纽')
})

test('keeps the map tab available and retries a failed Token home download', async ({ page }) => {
  const tokens = (url: URL) => tokenHomeChunk.test(url.pathname)
  await page.route(tokens, route => route.abort())
  await page.goto('./')
  await tokenTab(page).click()
  await expect(page.getByRole('alert')).toContainText('加载所需的文件失败')
  await page.getByRole('button', { name: '返回地图工坊' }).click()
  await expect(mapTab(page)).toHaveAttribute('aria-selected', 'true')
  await tokenTab(page).click()
  await expect(page.getByRole('alert')).toContainText('加载所需的文件失败')
  await page.unroute(tokens)
  await page.getByRole('button', { name: '重试加载' }).click()
  await expect(page.getByRole('region', { name: '个人棋子库' })).toBeVisible()
})

test('recovers a workspace chunk with retry and returns to Token home after a workshop chunk failure', async ({ page }) => {
  const workspace = (url: URL) => workspaceChunk.test(url.pathname)
  const workshop = (url: URL) => workshopChunk.test(url.pathname)
  await page.route(workspace, route => route.abort())
  await page.route(workshop, route => route.abort())
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-showcase="terraced"]').click()
  await expect(page.getByRole('alert')).toContainText('加载所需的文件失败')
  await page.unroute(workspace)
  await page.getByRole('button', { name: '重试加载' }).click()
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await openCrawler(page)
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: '重试加载' })).toBeVisible()
  await page.getByRole('button', { name: '返回首页' }).click()
  await expect(tokenTab(page)).toHaveAttribute('aria-selected', 'true')
  expect(new URL(page.url()).searchParams.get('tab')).toBe('tokens')
})

test('retries a failed editor stylesheet and restores the styled workspace', async ({ page }) => {
  const stylesheet = (url: URL) => editorStyles.test(url.pathname) && url.pathname.includes('studio-workspace-styles')
  await page.route(stylesheet, route => route.abort())
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-showcase="terraced"]').click()
  await expect(page.getByRole('alert')).toContainText('加载所需的文件失败')
  await page.unroute(stylesheet)
  await page.getByRole('button', { name: '重试加载' }).click()
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await expect(page.locator('.sw-workspace')).toHaveCSS('isolation', 'isolate')
})

test('imports a PNG from Token home and routes an imported map to its editor', async ({ page }) => {
  await page.goto('./?tab=tokens')
  const button = page.getByRole('button', { name: '导入棋子 / MC 皮肤' })
  const choose = async (name: string, mimeType: string, buffer: Buffer) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button.click()])
    await picker.setFiles({ name, mimeType, buffer })
  }
  await choose('invalid.png', 'image/png', Buffer.from('invalid png'))
  await expect(page.getByRole('alert').getByRole('button', { name: '重试' })).toBeVisible()
  const png = await readFile(new URL('../public/assets/miniatures/wayfarer-skin-classic.png', import.meta.url))
  const name = '岩门卫士 ' + 'A'.repeat(94)
  await choose(`  ${name} 夜巡.PNG`, 'image/png', png)
  await expect(page.getByRole('textbox', { name: '棋子名称' })).toHaveValue(name)
  await expect(page.getByRole('button', { name: '恢复示例皮肤' })).toBeVisible()
  await page.getByRole('button', { name: '返回首页' }).click()
  await expect(tokenTab(page)).toHaveAttribute('aria-selected', 'true')
  await choose('map.json', 'application/json', Buffer.from(JSON.stringify(createBlankWorld({ name: '导入的地图' }))))
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('导入的地图')
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(mapTab(page)).toHaveAttribute('aria-selected', 'true')
  expect(new URL(page.url()).searchParams.has('tab')).toBe(false)
  await expect(page.getByRole('region', { name: '本地工程库' }).getByRole('heading', { name })).toHaveCount(0)
})

test('prepares an imported heightfield and its stored copy off the main thread without a showcase', async ({ page }) => {
  const doc = createBlankWorld({ name: '自建潮汐谷', widthMm: 64000, heightMm: 64000 })
  doc.relations = { enabled: false, spatialVersion: 2 }
  doc.environment.globalWaterLevelMm = 0
  doc.floors[0].heightfield = {
    originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 129, rows: 129,
    rleMm: Array.from({ length: 129 ** 2 }, (_, i) => [1, (i % 129 - 64) * 35]).flat(),
  }
  const workers: string[] = []
  const errors: string[] = []
  page.on('worker', worker => workers.push(worker.url()))
  page.on('pageerror', error => errors.push(error.message))
  const requests = requestsFrom(page)
  const checkReady = async () => {
    await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue(doc.name)
    await expect(page.locator('.sw-canvas2d:not([data-refining])')).toBeVisible()
    await expect.poll(() => workers).toEqual(expect.arrayContaining([
      expect.stringContaining('project-reader.worker'), expect.stringContaining('plan-ground.worker'),
    ]))
  }
  await page.goto('./')
  await page.getByLabel('选择要导入的地图或工程').setInputFiles({
    name: 'valley.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
  })
  await checkReady()
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(page.locator('.sw-project-row')).toContainText(doc.name)
  await page.reload()
  workers.length = 0
  await page.locator('.sw-project-row').getByRole('button', { name: '继续编辑' }).click()
  await checkReady()
  expect(requests.filter(path => heavyAssets.test(path))).toEqual([])
  expect(errors).toEqual([])
})

test('starts from either home image picker, offers the inn practice, and resumes on the first mobile screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./')
  const png = await readFile(new URL('../public/assets/miniatures/wayfarer-skin-classic.png', import.meta.url))
  const choose = async (entry: string) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: entry, exact: true }).click()])
    const accepts = await picker.element().getAttribute('accept')
    expect(accepts).toContain('image/png')
    if (entry === '导入地图 / 工程') {
      expect(accepts).toContain('.uvtt')
      expect(accepts).toContain('.zip')
    }
    await picker.setFiles({ name: '参考图.PNG', mimeType: 'image/png', buffer: png })
    const dialog = page.getByRole('dialog', { name: '新建地图' })
    await expect(dialog.getByText('参考图.PNG', { exact: false })).toBeVisible()
    return dialog
  }
  const first = await choose('导入地图 / 工程')
  await first.getByRole('button', { name: '关闭', exact: true }).click()
  const second = await choose('从图片开始')
  await second.getByRole('button', { name: '创建描图地图' }).click()
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('描图地图')
  await page.getByRole('button', { name: '首页', exact: true }).click()

  await page.getByRole('button', { name: /跟画旅店/ }).click()
  const practice = page.getByRole('dialog', { name: '跟画旅店' })
  await expect(practice.getByRole('img', { name: '河畔旅店一层平面图' })).toBeVisible()
  await practice.getByRole('button', { name: '从空白练习' }).click()
  await expect(page.getByRole('region', { name: '河畔旅店制图练习' })).toBeVisible()
  await page.getByRole('button', { name: '首页', exact: true }).click()
  const resume = page.getByRole('button', { name: '继续上次 河畔旅店' })
  await expect(resume).toBeInViewport({ ratio: 1 })
  await page.reload()
  await expect(resume).toBeInViewport({ ratio: 1 })
  await resume.click()
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('河畔旅店')
})

test('refreshes finished miniatures and drafts after editing and manages them independently', async ({ page }) => {
  await page.goto('./')
  await openCrawler(page)
  await page.getByText('棋子库', { exact: true }).click()
  await page.getByRole('button', { name: '存入个人棋子库' }).click()
  await expect(page.getByText('已存入个人棋子库 · 岩甲兽')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: '返回首页' }).click()
  const library = page.getByRole('region', { name: '个人棋子库' })
  const draftList = page.getByRole('region', { name: '编辑中草稿' })
  const row = (name: string) => draftList.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) })
  await expect(library.locator('img')).toHaveAttribute('src', /^data:image\/png/)
  await expect(library.locator('time')).toBeVisible()
  await expect(row('岩甲兽')).toContainText('3D 棋子')
  await library.getByRole('button', { name: '重命名' }).click()
  await library.getByRole('textbox', { name: '重命名 岩甲兽' }).fill('巡林岩甲兽')
  await library.getByRole('button', { name: '保存' }).click()
  await expect(library.getByRole('heading', { name: '巡林岩甲兽' })).toBeVisible()
  await library.getByRole('button', { name: '改制副本' }).click()
  await expect(page.getByRole('textbox', { name: '棋子名称' })).toHaveValue('巡林岩甲兽')
  await page.getByRole('button', { name: '返回首页' }).click()
  await row('巡林岩甲兽').getByRole('button', { name: '复制' }).click()
  const copy = row('巡林岩甲兽 · 副本')
  await copy.getByRole('button', { name: '重命名' }).click()
  await copy.getByRole('textbox').fill('巡林草稿')
  await copy.getByRole('button', { name: '保存' }).click()
  const renamed = row('巡林草稿')
  await renamed.getByRole('button', { name: '删除', exact: true }).click()
  await renamed.getByRole('button', { name: '确认删除' }).click()
  await expect(renamed).toHaveCount(0)
  await library.getByRole('button', { name: '删除', exact: true }).click()
  await library.getByRole('button', { name: '取消' }).click()
  await expect(library.getByRole('heading', { name: '巡林岩甲兽' })).toBeVisible()
  await library.getByRole('button', { name: '删除', exact: true }).click()
  await library.getByRole('button', { name: '确认删除' }).click()
  await expect(library.getByRole('listitem')).toHaveCount(0)
  await expect(row('巡林岩甲兽')).toBeVisible()
  await mapTab(page).click()
  await expect(page.getByText('暂无本地工程。', { exact: false })).toBeVisible()
})
