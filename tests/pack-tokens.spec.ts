import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { chooseMapTool, createBlankMap, useSidebarLayout } from './home-actions'

useSidebarLayout()

async function backup(page: Page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '备份工程', exact: true }).click(),
  ])
  const files = unzipSync(await readFile(await download.path()))
  const doc = JSON.parse(strFromU8(files['world.json'])) as WorldDocumentV2
  return { doc, files }
}

test('places CC0 tokens in 2D without Three.js and preserves embedded GLB and PNG files offline', async ({ page, request }) => {
  const response = await request.get('./assets/packs/fantasy-medieval/manifest.json')
  const available = response.ok() && response.headers()['content-type']?.includes('application/json')
  test.skip(!process.env.CI && !available, 'Local development without an optional CC0 pack')
  expect(available).toBe(true)
  const models: string[] = []
  const renderers: string[] = []
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (/\/models\/token-.*\.glb$/.test(path)) models.push(path)
    if (/\/render\/three\/|\/render-three-|\/node_modules\/.*?three[._]/i.test(path)) renderers.push(path)
  })
  await page.addInitScript(() => {
    const prototype = HTMLCanvasElement.prototype
    prototype.getContext = new Proxy(prototype.getContext, {
      apply(target, receiver, args) {
        if (String(args[0]).includes('webgl')) return null
        return Reflect.apply(target, receiver, args)
      },
    })
  })
  await page.goto('./')
  await createBlankMap(page)
  await chooseMapTool(page, '物件')
  const picker = page.getByLabel('内置奇幻棋子（CC0）')
  await expect(picker.locator('option')).toHaveCount(12)
  const name = '居民 · 男（绛褐）'
  await picker.selectOption({ label: name })
  await page.getByAltText(name + '俯视图').evaluate(image => (image as HTMLImageElement).decode())
  expect(models).toEqual([])
  await page.getByLabel('下一枚战术占地').selectOption('physical')
  await page.getByRole('button', { name: '放置 CC0 棋子' }).click()
  await expect(page.getByRole('button', { name: '结束落子 · ' + name })).toBeVisible()
  expect(models).toHaveLength(1)
  expect(models[0]).toMatch(/token-peasant-m-russet\.glb$/)
  const canvas = page.getByLabel('编辑战术地图')
  const box = (await canvas.boundingBox())!
  for (const offset of [-80, 80]) await canvas.click({ position: { x: box.width / 2 + offset, y: box.height / 2 } })
  await expect(page.getByRole('region', { name: '本枚棋子' })).toContainText(name)
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  const original = await backup(page)
  expect(original.doc.props).toHaveLength(2)
  expect(original.doc.props[0].token?.footprint).toEqual({ mode: 'physical', widthMm: 680, depthMm: 680 })
  expect(Object.keys(original.doc.assets)).toHaveLength(2)
  const assets = Object.keys(original.files).filter(path => path.startsWith('assets/'))
  expect(assets.map(path => path.split('.').at(-1)).sort()).toEqual(['glb', 'png'])

  await page.route('**/assets/packs/**', route => route.abort())
  await page.reload()
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(canvas).toBeVisible()
  const restored = await backup(page)
  expect(restored.doc).toEqual(original.doc)
  for (const path of assets) expect(Buffer.from(restored.files[path]).equals(original.files[path])).toBe(true)
  expect(renderers).toEqual([])
})
