import { expect, test, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { chooseMapTool, createBlankMap, openBlueprint } from './home-actions'

async function readBlueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText()) as WorldDocumentV2
  await dialog.getByRole('button', { name: '关闭' }).click()
  return doc
}

async function makePngBuffer(page: Page, color = '#9c5a2b') {
  const b64 = await page.evaluate(fill => {
    const canvas = document.createElement('canvas')
    canvas.width = 32
    canvas.height = 32
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = fill
    ctx.fillRect(0, 0, 32, 32)
    return canvas.toDataURL('image/png').split(',')[1]
  }, color)
  return Buffer.from(b64, 'base64')
}

test('shows clear Chinese toast reasons for tiny room box and off-wall door click', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  await page.goto('./')
  await createBlankMap(page)

  const canvas = page.getByLabel('编辑战术地图')
  const box = (await canvas.boundingBox())!

  // 1. Tiny box in room rect mode (dragged > 5px but snapped to 0 width/height)
  await chooseMapTool(page, '房间')
  const startX = box.x + box.width * 0.45
  const startY = box.y + box.height * 0.45
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 7, startY + 7, { steps: 3 })
  await page.mouse.up()

  await expect(page.locator('.sw-feedback-toast')).toContainText(/吸附|矩形太小|请拖大/)

  // 2. Clicking empty space with Door tool shows clear guidance toast
  await chooseMapTool(page, '门')
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.2)
  await expect(page.locator('.sw-feedback-toast', { hasText: '请点击在墙体上放置门窗' })).toBeVisible()
  expect(errors).toEqual([])
})

test('imports a tagged custom door in Home Asset Library and uses it alongside CC0 doors in Door, Light, and Note inspectors', async ({ page, request }) => {
  const manifestRes = await request.get('./assets/packs/fantasy-medieval/manifest.json')
  const hasCc0Pack = manifestRes.ok() && Boolean(manifestRes.headers()['content-type']?.includes('application/json'))

  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  await page.goto('./')

  // 1. Open Home Asset Library tab & verify CC0 assets are browseable/searchable
  await page.getByRole('tab', { name: '素材库' }).click()
  const libraryPanel = page.locator('#sw-home-panel-assets')
  await expect(libraryPanel).toBeVisible()
  if (hasCc0Pack) {
    await expect(libraryPanel).toContainText('fantasy-medieval')
    const search = libraryPanel.getByRole('searchbox')
    await search.fill('苹果木箱')
    await expect(libraryPanel).toContainText('苹果木箱')
    await search.fill('红砖砌面')
    await expect(libraryPanel).toContainText('红砖砌面')
    await search.fill('')
  }

  // 2. Import a local PNG tagged with role '门' and custom tag '秘银大门'
  const doorPng = await makePngBuffer(page, '#4e7ea6')
  await libraryPanel.getByRole('button', { name: /导入本地素材/ }).click()
  const importDialog = page.getByRole('dialog', { name: '导入本地素材' })
  await expect(importDialog).toBeVisible()
  await importDialog.locator('input[type="file"]').setInputFiles({
    name: '秘银大门.png',
    mimeType: 'image/png',
    buffer: doorPng,
  })
  await importDialog.locator('.sw-import-role-option', { hasText: /^门/ }).locator('input[type="checkbox"]').check()
  await importDialog.getByPlaceholder(/输入自定义标签/).fill('秘银大门')
  await importDialog.getByRole('button', { name: '添加', exact: true }).click()
  await importDialog.getByRole('button', { name: '确认导入' }).click()
  await expect(importDialog).toBeHidden()

  // Search by custom tag in Home Asset Library
  await libraryPanel.getByRole('searchbox').fill('秘银大门')
  await expect(libraryPanel).toContainText('秘银大门')

  // 3. Switch back to Maps tab, create a blank map, draw a room, place a door, inspect & pick our tagged door
  await page.getByRole('tab', { name: '地图工坊' }).click()
  await createBlankMap(page)
  const canvas = page.getByLabel('编辑战术地图')
  await expect(canvas).toBeVisible()
  const box = (await canvas.boundingBox())!

  await chooseMapTool(page, '房间')
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.35)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.65, { steps: 6 })
  await page.mouse.up()

  // Place a door on the top wall
  await chooseMapTool(page, '门')
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35)

  await chooseMapTool(page, '选择')
  await page.getByRole('button', { name: '编辑属性', exact: true }).click()
  const inspector = page.getByRole('complementary', { name: '对象属性' })
  await expect(inspector).toContainText('所选门')
  await expect(inspector.getByLabel('上锁', { exact: true })).toBeVisible()
  await expect(inspector.getByLabel(/门高/)).toBeVisible()

  // Expand Door Asset Picker -> verify both custom tagged door and CC0 doors appear!
  await inspector.getByRole('button', { name: '更换款式', exact: true }).click()
  const pickerSearch = inspector.getByPlaceholder(/搜索名称或标签/)
  if (hasCc0Pack) {
    await pickerSearch.fill('圆顶木门')
    await expect(inspector).toContainText('圆顶木门')
  }
  await pickerSearch.fill('秘银大门')
  await inspector.getByRole('button', { name: /秘银大门/ }).click()

  // Toggle lock + edit GM note in Advanced section
  await inspector.getByLabel('上锁', { exact: true }).check()
  await inspector.getByText('高级选项', { exact: true }).click()
  const gmNoteBox = inspector.getByLabel(/主持人备注/)
  await gmNoteBox.fill('钥匙藏在吧台暗格')
  await gmNoteBox.blur()

  // 4. Place a Light and verify full LightInspector controls
  await chooseMapTool(page, '光源')
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5)
  await expect(inspector).toContainText('所选光源')
  await expect(inspector.getByLabel(/照射半径/)).toBeVisible()
  await expect(inspector.getByLabel(/光照强度/)).toBeVisible()
  await expect(inspector.getByLabel('仅主持人可见')).toBeVisible()

  // 5. Place a Note and verify editable title & content
  await chooseMapTool(page, '注记')
  await page.mouse.click(box.x + box.width * 0.42, box.y + box.height * 0.52)
  await expect(inspector).toContainText('所选注记')
  const titleInput = inspector.getByLabel('标题')
  await titleInput.fill('密道入口')
  await titleInput.blur()
  const contentInput = inspector.getByLabel('正文内容')
  await contentInput.fill('推开右侧砖块可进入地窖')
  await contentInput.blur()

  // Verify blueprint persists embedded door asset, lock state, GM note, light, and edited note
  const doc = await readBlueprint(page)
  const openings = doc.walls.flatMap(wall => wall.openings)
  expect(openings).toHaveLength(1)
  expect(openings[0].locked).toBe(true)
  expect(openings[0].gmNote).toBe('钥匙藏在吧台暗格')
  expect(openings[0].assetRef?.source).toBe('embedded')
  expect(doc.lights).toHaveLength(1)
  expect(doc.notes).toHaveLength(1)
  expect(doc.notes[0].title).toBe('密道入口')
  expect(doc.notes[0].text).toBe('推开右侧砖块可进入地窖')

  expect(errors).toEqual([])
})
