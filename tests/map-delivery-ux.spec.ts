import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createBlankMap } from './home-actions'

const playerFilename = /^sceneweave-player-[0-9a-f]{12}-2d\.png$/

test.use({ deviceScaleFactor: 1.25 })

async function generator(page: Page) {
  await page.goto('./')
  await page.getByRole('button', { name: '参数生成地图', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '参数生成地图' })
  await dialog.getByRole('spinbutton', { name: '种子', exact: true }).fill('224459')
  await expect(dialog.getByRole('checkbox', { name: '生成秘密藏室' })).not.toBeChecked()
  return dialog
}

async function downloadPng(page: Page, target: Locator) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), target.click({ timeout: 10_000 })])
  return { filename: download.suggestedFilename(), png: await readFile(await download.path()) }
}

async function expectFullPreview(image: Locator, orientation: 'portrait' | 'landscape') {
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => {
    const frame = element.parentElement!
    const box = frame.getBoundingClientRect()
    const picture = element.getBoundingClientRect()
    const { naturalWidth, naturalHeight } = element
    const scale = Math.min(box.width / naturalWidth, box.height / naturalHeight)
    return {
      orientation: naturalWidth < naturalHeight ? 'portrait' : 'landscape',
      contained: picture.left >= box.left && picture.top >= box.top
        && picture.right <= box.right && picture.bottom <= box.bottom,
      proportionate: Math.abs(picture.width - naturalWidth * scale) < 1
        && Math.abs(picture.height - naturalHeight * scale) < 1,
      noOverflow: frame.scrollWidth === frame.clientWidth && frame.scrollHeight === frame.clientHeight,
    }
  })).toEqual({ orientation, contained: true, proportionate: true, noOverflow: true })
}

test('conceals the generated vault against continuous public ground and offers opaque fog', async ({ page }) => {
  const dialog = await generator(page)
  const canvas = dialog.getByLabel('生成地图的玩家预览')
  const mode = dialog.getByLabel('玩家图中的密室')
  const include = dialog.getByLabel('生成秘密藏室')
  const image = async () => createHash('sha256').update(await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL())).digest('hex')
  await expect(dialog.getByRole('status')).toContainText('玩家可见 4 个房间')
  const withoutVault = await image()
  await include.check()
  await expect(dialog.getByRole('status')).toContainText('已隐藏 1 间密室')
  await expect(mode).toHaveValue('conceal')
  expect(await image()).toBe(withoutVault)
  await mode.selectOption('fog')
  const opaquePixels = await canvas.evaluate((element: HTMLCanvasElement) => {
    const data = element.getContext('2d')!.getImageData(0, 0, element.width, element.height).data
    let count = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 20 && data[i + 1] === 22 && data[i + 2] === 26 && data[i + 3] === 255) count++
    }
    return count
  })
  expect(opaquePixels).toBeGreaterThan(100)
  await mode.selectOption('conceal')
  expect(await image()).toBe(withoutVault)
  await include.uncheck()
  await expect(dialog.getByRole('status')).not.toContainText('已隐藏')
  expect(await image()).toBe(withoutVault)
})

test('defaults to player files and keeps the exact tactical preview available after regenerating', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  const setup = await generator(page)
  await setup.getByRole('checkbox', { name: '生成秘密藏室' }).check()
  await expect(setup.getByRole('status')).toContainText('已隐藏 1 间密室')
  await setup.getByRole('button', { name: '生成并应用到画布' }).click()
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const exporter = page.getByRole('dialog', { name: '导出场景' })
  await expect(exporter.getByRole('radio', { name: /玩家视角/ })).toBeChecked()
  await expect(exporter.getByRole('button', { name: /完整可编辑工程包/ })).toHaveCount(0)
  const player = await downloadPng(page, exporter.getByRole('button', { name: '下载玩家图 PNG' }))
  expect(player.filename).toMatch(playerFilename)
  await exporter.getByRole('radio', { name: /主持人视角/ }).check()
  const gm = await downloadPng(page, exporter.getByRole('button', { name: '下载主持人图（含秘密） PNG' }))
  expect(gm.filename).toMatch(/-gm-2d\.png$/)
  expect(gm.png.equals(player.png)).toBe(false)
  await exporter.getByRole('button', { name: '关闭' }).click()

  await page.getByRole('button', { name: '发给玩家', exact: true }).click()
  const preview = page.getByRole('dialog', { name: '玩家图预览' })
  const image = preview.getByAltText('玩家版地图')
  const link = preview.getByRole('link', { name: '下载玩家图 PNG' })
  await expectFullPreview(image, 'portrait')
  const standard = await downloadPng(page, link)
  expect(standard.png.equals(player.png)).toBe(true)
  expect(standard.filename).toMatch(playerFilename)
  expect(standard.filename).not.toBe(player.filename)
  const previousLinkBox = await link.boundingBox()
  const previousDialogBox = await preview.boundingBox()
  expect(previousLinkBox).toBeTruthy()

  // Hold encoding so rapid settings changes and clicking the original position are deterministic.
  await page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
      document.documentElement.dataset.playerPngEncoding = String(Math.max(this.width, this.height))
      window.addEventListener('release-player-png', () => toBlob.call(this, callback, type, quality), { once: true })
    }
  })
  await preview.getByLabel('简明线稿').check()
  await preview.getByLabel('显示战术网格').uncheck()
  await preview.getByLabel('战术高对比').check()
  await preview.getByLabel('显示战术网格').check()
  await preview.getByLabel('标记入口').selectOption({ index: 1 })
  await preview.getByLabel('图片长边').selectOption('4096')
  await expect(link).toBeDisabled()
  expect(await link.getAttribute('href')).toBeNull()
  expect(await preview.boundingBox()).toEqual(previousDialogBox)
  expect(await link.boundingBox()).toEqual(previousLinkBox)
  const accidentalDownloads: string[] = []
  page.on('download', download => accidentalDownloads.push(download.suggestedFilename()))
  const { x, y, width, height } = previousLinkBox!
  await page.mouse.click(x + width / 2, y + height / 2)
  await expect(preview).toBeVisible()
  expect(accidentalDownloads).toEqual([])
  await page.waitForFunction(() => document.documentElement.dataset.playerPngEncoding === '4096')
  await page.evaluate(() => window.dispatchEvent(new Event('release-player-png')))
  await expect(link).toBeEnabled()
  await expectFullPreview(image, 'portrait')
  await expect(link).toHaveAttribute('href', (await image.getAttribute('src'))!)
  const styled = await downloadPng(page, link)
  expect(styled.filename).toBe(standard.filename)
  expect(Math.max(styled.png.readUInt32BE(16), styled.png.readUInt32BE(20))).toBe(4096)
  expect(styled.png.equals(standard.png)).toBe(false)
  const digest = await image.evaluate(async (element: HTMLImageElement) => {
    const bytes = await (await fetch(element.src)).arrayBuffer()
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  })
  expect(createHash('sha256').update(styled.png).digest('hex')).toBe(digest)
  await page.setViewportSize({ width: 390, height: 844 })
  await expectFullPreview(image, 'portrait')
})

test('fits the full landscape image in the player preview on a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./')
  await createBlankMap(page)
  await page.getByRole('button', { name: '发给玩家', exact: true }).click()
  await expectFullPreview(page.getByRole('dialog', { name: '玩家图预览' }).getByAltText('玩家版地图'), 'landscape')
})
