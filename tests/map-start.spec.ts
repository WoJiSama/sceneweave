import { expect, test, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { readFile } from 'node:fs/promises'
import { chooseMapTool, openBlueprint } from './home-actions'

async function startMap(page: Page) {
  await page.getByRole('button', { name: '新建地图', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建地图' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭' }).click()
  return data
}

test('starts a 12 × 8 m map, adds a stable on the east wall and undoes the entire expansion', async ({ page }) => {
  await page.goto('./')
  const dialog = await startMap(page)
  await dialog.getByRole('button', { name: '空白地图' }).click()
  const width = dialog.getByLabel('宽度（米）')
  await width.fill('0')
  await dialog.getByRole('button', { name: '创建地图' }).click()
  expect(await width.evaluate((input: HTMLInputElement) => input.validity.rangeUnderflow)).toBe(true)
  await width.fill('12')
  await dialog.getByLabel('深度（米）').fill('8')
  await dialog.getByRole('button', { name: '创建地图' }).click()
  await page.getByRole('button', { name: '侧栏', exact: true }).click()
  const size = page.getByRole('button', { name: '扩大地图', exact: true })
  await expect(size).toHaveText('扩图 · 12 × 8 米')
  const canvas = page.getByLabel('编辑战术地图')
  await chooseMapTool(page, '房间')
  await page.getByRole('button', { name: '适应画布' }).click()
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: '缩小', exact: true }).click()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Missing drawing canvas')
  const inspector = await page.getByRole('complementary', { name: '对象属性' }).boundingBox()
  expect(box.x + box.width).toBeLessThanOrEqual(inspector!.x)
  // Keep the same projection throughout. The editor must not recenter on commit or undo.
  const scale = Math.min((box.width - 56) / 12, (box.height - 56) / 8) / 1.2 ** 4
  const move = (x: number, y: number) => page.mouse.move(
    box.x + box.width / 2 + (x - 6) * scale, box.y + box.height / 2 + (y - 4) * scale, { steps: 5 },
  )
  const draw = async (from: number, to: number, cancel = false) => {
    await move(from, 2)
    await page.mouse.down()
    await move(to, 6)
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await draw(8, 12)
  const before = await blueprint(page)
  expect(before.rooms).toHaveLength(1)
  expect(before.floors[0].boundsMm).toEqual({ x: 0, y: 0, width: 12000, height: 8000 })
  await draw(12, 16, true)
  await expect(canvas).toHaveAttribute('data-tool', 'room')
  expect(await blueprint(page)).toEqual(before)
  await draw(12, 16)
  await expect(size).toHaveText('扩图 · 16 × 8 米')
  const after = await blueprint(page)
  expect(after.rooms).toHaveLength(2)
  expect(after.rooms[0]).toEqual(before.rooms[0])
  expect(after.rooms[1].polygonMm).toContainEqual({ x: 16000, y: 6000 })
  expect(after.walls.filter(w => w.roomIds.length === 2)).toHaveLength(1)
  // The new wall must be accessible without zooming again or collapsing the inspector.
  await chooseMapTool(page, '门')
  await move(14, 6)
  await page.mouse.down()
  await page.mouse.up()
  expect((await blueprint(page)).walls.flatMap(wall => wall.openings)).toHaveLength(1)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  expect(await blueprint(page)).toEqual(after)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(size).toHaveText('扩图 · 12 × 8 米')
  expect(await blueprint(page)).toEqual(before)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(size).toHaveText('扩图 · 16 × 8 米')
  expect(await blueprint(page)).toEqual(after)
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.getByRole('button', { name: /^继续上次/ }).click()
  expect(await blueprint(page)).toEqual(after)
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('link', { name: '保存 PNG' }).click(),
  ])
  const png = await readFile(await download.path())
  expect(png.readUInt32BE(16)).toBe(2 * png.readUInt32BE(20))
})

test('rejects corrupt images and keeps a fitted reference visible only to the GM, including after reload', async ({ page }) => {
  await page.goto('./')
  const dialog = await startMap(page)
  const input = dialog.getByLabel('选择底图')
  // Match the native <input type=file> event, distinct from cancelling the dialog itself.
  const cancelFileChooser = () => input.evaluate(node => node.dispatchEvent(new Event('cancel', { bubbles: true })))
  await cancelFileChooser()
  await expect(dialog).toBeVisible()
  const choose = async (buffer: Buffer) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), dialog.getByRole('button', { name: '从底图描图' }).click(),
    ])
    await chooser.setFiles({ name: 'floor.png', mimeType: 'image/png', buffer })
  }
  await choose(Buffer.from('corrupt'))
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(page.locator('.sw-project-row')).toHaveCount(0)
  const png = await page.evaluate(() => {
    const sheet = document.createElement('canvas')
    sheet.width = 120
    sheet.height = 60
    const ctx = sheet.getContext('2d')!
    ctx.fillStyle = '#0000ff'
    ctx.fillRect(0, 0, sheet.width, sheet.height)
    return sheet.toDataURL().split(',')[1]
  })
  await choose(Buffer.from(png, 'base64'))
  const preview = dialog.getByRole('img', { name: '底图预览' })
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(120)
  await expect(dialog).toContainText('地图范围 18 × 14 米')
  await expect(dialog).toContainText('底图自动居中 18 × 9 米')
  await expect(dialog).toContainText('底图仅主持人可见')
  await dialog.getByRole('button', { name: '识别图中方格' }).click()
  await expect(dialog).toContainText('方格辨识度不足')
  await expect(dialog).toContainText('地图范围 18 × 14 米')
  await expect(input).toHaveValue('')
  await cancelFileChooser()
  await expect(preview).toBeVisible()
  await expect(page.locator('.sw-project-row')).toHaveCount(0)
  await dialog.getByRole('button', { name: '创建描图地图' }).click()
  const canvas = page.locator('.sw-canvas2d')
  await expect(canvas).toBeVisible()
  // A successful asset insert alone cannot detect an opaque starter ground hiding the reference.
  const visibleBlue = () => canvas.evaluate((element: HTMLCanvasElement) => {
    const { data } = element.getContext('2d')!.getImageData(element.width / 2 - 40, element.height / 2 - 40, 80, 80)
    let blue = 0
    for (let i = 0; i < data.length; i += 4) if (data[i + 2] > data[i] + 25) blue++
    return blue > 3200
  })
  await expect.poll(visibleBlue).toBe(true)
  const doc = await blueprint(page)
  const reference = doc.floors[0].underlay!
  expect(reference).toMatchObject({ visibility: 'gm', boundsMm: { x: 0, y: 2500, width: 18000, height: 9000 } })
  expect(doc.assets[reference.assetId]).toMatchObject({ pixelWidth: 120, pixelHeight: 60 })
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  const audience = page.getByRole('group', { name: '受众' })
  await audience.getByRole('button', { name: '玩家' }).click()
  await expect(page.locator('.sw-player-name')).toBeVisible()
  await expect.poll(visibleBlue).toBe(false)
  await expect(page.locator('.sw-save-status')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.sw-project-row')).toHaveCount(1)
  await page.getByRole('button', { name: /^继续上次/ }).click()
  await expect.poll(visibleBlue).toBe(true)
  expect(await blueprint(page)).toEqual(doc)
})

test('opens a fresh editable template copy from the mobile creation dialog', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./')
  const dialog = await startMap(page)
  await dialog.getByRole('button', { name: '使用模板' }).click()
  await expect(dialog.locator('[data-showcase]')).toHaveCount(4)
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: '经典', exact: true }).click()
  await dialog.locator('[data-showcase="fantasy"]').click()
  await expect(page.locator('.sw-canvas2d')).toBeVisible()
  const name = page.getByRole('textbox', { name: '工程名称' })
  await expect(name).toHaveValue('余烬酒馆与旅舍')
  await expect(page.getByText('示范预览 · 编辑后另存')).toBeVisible()
  await name.fill('河畔旅店')
  await name.blur()
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(page.locator('.sw-project-row')).toContainText('河畔旅店')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  for (let i = 0; i < 2; i++) {
    await page.locator('[data-showcase="fantasy"]').click()
    await expect(name).toHaveValue('余烬酒馆与旅舍')
    await page.getByRole('button', { name: '首页', exact: true }).click()
    await expect(page.locator('.sw-project-row')).toHaveCount(1)
  }
  await page.getByRole('button', { name: '继续上次 河畔旅店' }).click()
  await expect(name).toHaveValue('河畔旅店')
})

test('backs up and packages a showcase preview and returns from Token Workshop without saving a map', async ({ page }) => {
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-showcase="fantasy"]').click()
  const preview = page.getByText('示范预览 · 编辑后另存')
  await expect(preview).toBeVisible()
  const [backup] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '备份工程' }).click(),
  ])
  expect(backup.suggestedFilename()).toMatch(/\.sceneweave2\.zip$/)

  await page.getByRole('button', { name: '地图与入口', exact: true }).click()
  await page.getByRole('button', { name: '单独打包当前楼层', exact: true }).click()
  const exportDialog = page.getByRole('dialog', { name: '导出地图包' })
  await expect(exportDialog.getByLabel('受众')).toHaveValue('player')
  await expect(exportDialog.getByRole('button', { name: '下载玩家地图包' })).toBeEnabled()
  await exportDialog.getByRole('button', { name: '关闭' }).click()
  await expect(preview).toBeVisible()

  await chooseMapTool(page, '物件')
  await page.getByRole('button', { name: '去棋子工坊制作', exact: true }).click()
  await page.getByRole('button', { name: '返回地图', exact: true }).click()
  await expect(preview).toBeVisible()
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('余烬酒馆与旅舍')
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(page.getByText('暂无本地工程。', { exact: false })).toBeVisible()
})
