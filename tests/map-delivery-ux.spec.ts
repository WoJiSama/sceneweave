import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { addRoomWithSharedWalls, createBlankWorld } from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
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

test('defaults to player files and discards a stale GM render after switching audience', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  const setup = await generator(page)
  await setup.getByRole('checkbox', { name: '生成秘密藏室' }).check()
  await expect(setup.getByRole('status')).toContainText('已隐藏 1 间密室')
  await setup.getByRole('button', { name: '生成并应用到画布' }).click()
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const exporter = page.getByRole('dialog', { name: '导出' })
  await expect(exporter.getByRole('radio', { name: /玩家视角/ })).toBeChecked()
  await expect(exporter.getByRole('button', { name: '图片', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const player = await downloadPng(page, exporter.getByRole('link', { name: '保存 PNG' }))
  expect(player.filename).toMatch(playerFilename)
  await exporter.getByRole('radio', { name: /主持人视角/ }).check()
  const gm = await downloadPng(page, exporter.getByRole('link', { name: '保存 PNG（含秘密）' }))
  await expect(exporter.getByRole('button', { name: '复制图片（含秘密）' })).toBeEnabled()
  await expect(exporter.getByText('主持人版含秘密，请确认分享对象。')).toBeVisible()
  expect(gm.filename).toMatch(/-gm-2d\.png$/)
  expect(gm.png.equals(player.png)).toBe(false)
  await exporter.getByRole('button', { name: '关闭' }).click()

  await page.getByRole('button', { name: '导出', exact: true }).click()
  const preview = page.getByRole('dialog', { name: '导出' })
  const image = preview.getByAltText('玩家版地图')
  const link = preview.getByRole('link', { name: '保存 PNG' })
  await expectFullPreview(image, 'portrait')
  const standard = await downloadPng(page, link)
  expect(standard.png.equals(player.png)).toBe(true)
  expect(standard.filename).toMatch(playerFilename)
  expect(standard.filename).not.toBe(player.filename)
  const previousLinkBox = await link.boundingBox()
  const previousDialogBox = await preview.boundingBox()
  expect(previousLinkBox).toBeTruthy()

  // Hold the GM and player encodes independently and release the old one first.
  await page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
      const size = Math.max(this.width, this.height)
      document.documentElement.dataset.playerPngEncoding = String(size)
      window.addEventListener(`release-png-${size}`, () => toBlob.call(this, callback, type, quality), { once: true })
    }
  })
  await preview.getByRole('radio', { name: /主持人视角/ }).check()
  await preview.getByLabel('长边分辨率').selectOption('1024')
  await page.waitForFunction(() => document.documentElement.dataset.playerPngEncoding === '1024')
  await preview.getByRole('radio', { name: /玩家视角/ }).check()
  await expect(preview.getByAltText(/主持人版地图/)).toHaveCount(0)
  await expect(preview.getByRole('button', { name: '复制图片' })).toBeDisabled()
  await preview.getByLabel('简明线稿').check()
  await preview.getByLabel('显示战术网格').uncheck()
  await preview.getByLabel('战术高对比').check()
  await preview.getByLabel('显示战术网格').check()
  await preview.getByLabel('标记入口').selectOption({ index: 1 })
  await preview.getByLabel('长边分辨率').selectOption('4096')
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
  await page.evaluate(() => window.dispatchEvent(new Event('release-png-1024')))
  await expect(link).toBeDisabled()
  await page.evaluate(() => window.dispatchEvent(new Event('release-png-4096')))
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

test('copies the preview PNG bytes and saves the decorated map as PNG or WebP', async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page)
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '导出' })
  const image = dialog.getByAltText('玩家版地图')
  const link = dialog.getByRole('link', { name: '保存 PNG' })
  const copy = dialog.getByRole('button', { name: '复制图片' })
  await expect(image).toBeVisible()
  const rawWidth = await image.evaluate((element: HTMLImageElement) => element.naturalWidth)
  await expect(dialog.getByLabel('公开标题')).toHaveValue('')
  await dialog.getByLabel('公开标题').fill('河湾游览图')
  await dialog.getByLabel('图框').check()
  await dialog.getByLabel('比例尺').check()
  await dialog.getByLabel('指北针').check()
  await dialog.getByRole('combobox', { name: '标注', exact: true }).selectOption('full')
  await dialog.getByLabel('图例', { exact: true }).check()

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'write', { configurable: true, value: async ([item]: ClipboardItem[]) => {
      const bytes = await (await item.getType('image/png')).arrayBuffer()
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      document.documentElement.dataset.clipboardHash = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
    } })
  })
  const decorated = await downloadPng(page, link)
  expect(decorated.png.readUInt32BE(16)).toBeGreaterThan(rawWidth)
  await expect(link).toHaveAttribute('href', (await image.getAttribute('src'))!)
  await copy.click()
  await expect(page.locator('html')).toHaveAttribute('data-clipboard-hash', createHash('sha256').update(decorated.png).digest('hex'))
  const [webp] = await Promise.all([
    page.waitForEvent('download'), dialog.getByRole('button', { name: '保存 WebP', exact: true }).click(),
  ])
  const bytes = await readFile(await webp.path())
  expect(bytes.toString('ascii', 8, 12)).toBe('WEBP')
  expect(webp.suggestedFilename()).toBe(decorated.filename.replace(/\.png$/, '.webp'))

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'write', { configurable: true, value: () => Promise.reject(new Error('denied')) })
  })
  await copy.click()
  await expect(dialog.getByRole('alert')).toContainText('请保存 PNG')
  await expect(link).toBeEnabled()
})

test('fits the full landscape image in the player preview on a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./')
  await createBlankMap(page)
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await expectFullPreview(page.getByRole('dialog', { name: '导出' }).getByAltText('玩家版地图'), 'landscape')
})

test('lists only visible destinations inside a crop and fits a whole street directory on the full image', async ({ page }) => {
  let doc = createBlankWorld({ theme: 'indoor', name: '秘密工程名称', widthMm: 20000, heightMm: 12000 })
  const floorId = doc.floors[0].id
  doc.paths.push({ id: 'riverside-road', floorId, kind: 'road', visibility: 'public', material: 'path-cobble',
    widthMm: 500, elevationMm: 0, centerlineMm: [{ x: 11000, y: 6700 }, { x: 19500, y: 6700 }], mapLabel: { name: '河湾街' } })
  for (const [x, caption, visibility] of [[1000, '余烬酒馆', 'public'], [6000, '秘密藏室', 'gm'], [13000, '河岸客栈', 'public']] as const) {
    const result = addRoomWithSharedWalls(doc, {
      floorId, visibility, name: '内部工作名称',
      polygonMm: [{ x, y: 2000 }, { x: x + 4000, y: 2000 }, { x: x + 4000, y: 6000 }, { x, y: 6000 }],
    })
    doc = result.doc
    const room = doc.rooms.find(room => room.id === result.roomId)!
    room.mapLabel = { name: caption, landmark: caption === '余烬酒馆' }
    if (caption === '余烬酒馆') room.address = { streetId: 'riverside-road', number: '13' }
  }
  for (let number = 1; number <= 86; number++) {
    if (number === 13) continue
    const x = 11000 + (number % 10) * 850
    const y = 7100 + Math.floor(number / 10) * 500
    const result = addRoomWithSharedWalls(doc, { floorId, visibility: 'public', name: '内部住宅',
      polygonMm: [{ x, y }, { x: x + 350, y }, { x: x + 350, y: y + 350 }, { x, y: y + 350 }],
    })
    doc = result.doc
    doc.rooms.find(room => room.id === result.roomId)!.address = { streetId: 'riverside-road', number: String(number) }
  }
  const file = { name: 'legend.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(doc)) }
  await page.goto('./')
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: '导入地图 / 工程' }).click(),
  ])
  await picker.setFiles(file)
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '导出' })
  await dialog.getByRole('button', { name: '框选局部图片' }).click()
  await dialog.getByLabel('图片宽度').fill('10')
  await dialog.getByLabel('图片宽度').blur()
  await dialog.getByRole('button', { name: '预览选区' }).click()
  await page.evaluate(() => {
    const labels: string[] = []
    Reflect.set(window, 'exportLegendLabels', labels)
    const fillText = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function(text, x, y, maxWidth) {
      if (this.fillStyle === '#392e22') labels.push(text)
      fillText.call(this, text, x, y, maxWidth)
    }
  })
  await dialog.getByLabel('图例', { exact: true }).check()
  await expect(dialog.getByRole('link', { name: '保存 PNG' })).toBeEnabled()
  const labels = await page.evaluate(() => Reflect.get(window, 'exportLegendLabels') as string[])
  expect(labels).toEqual(['图例', '余烬酒馆 · 河湾街-13'])
  await expect(dialog.getByLabel('公开标题')).toHaveValue('')
  await dialog.getByRole('combobox', { name: '标注', exact: true }).selectOption('full')
  await dialog.getByLabel('长边分辨率').selectOption('4096')
  await expect(dialog.getByRole('link', { name: '保存 PNG' })).toBeEnabled()
  await page.evaluate(() => { Reflect.get(window, 'exportLegendLabels').length = 0 })
  await dialog.getByRole('combobox', { name: '图片范围' }).selectOption('floor')
  await expect(dialog.getByRole('link', { name: '保存 PNG' })).toBeEnabled()
  const full = await page.evaluate(() => Reflect.get(window, 'exportLegendLabels') as string[])
  expect(full.slice(0, 2)).toEqual(['图例', '余烬酒馆 · 河湾街-13'])
  expect(full.filter(label => label.includes('河湾街-'))).toHaveLength(86)
  expect(full.at(-1)).toBe('河湾街-86')
  expect(full).not.toContain('秘密藏室')
})
