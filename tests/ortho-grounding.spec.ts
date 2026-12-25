import { expect, test, type Page } from '@playwright/test'
import { createBlankWorld, type PropV2, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { chooseMapTool, expectThreeReady, openBlueprint } from './home-actions'

function platform() {
  const doc = createBlankWorld({ widthMm: 16000, heightMm: 10000 })
  doc.floors[0].terrainDomain = 'patches'
  doc.terrainAreas = [{ id: 'island', floorId: 'ground', kind: 'ground', material: 'ground-grass',
    priority: 1, elevationMm: 0, visibility: 'public', groundSupport: { mode: 'flat', depthMm: 1400 },
    polygonMm: [{ x: 1000, y: 1000 }, { x: 10000, y: 1000 }, { x: 10000, y: 9000 }, { x: 1000, y: 9000 }] }]
  return doc
}

async function openWorld(page: Page, doc: WorldDocumentV2) {
  await page.goto('./')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '导入地图 / 工程' }).click()])
  await picker.setFiles({ name: 'platform.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(doc)) })
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
}

async function snapshot(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭' }).click()
  return doc
}

async function at(page: Page, x: number, y: number) {
  const rect = (await page.locator('.sw-canvas2d').boundingBox())!
  const zoom = Math.min((rect.width - 56) / 16, (rect.height - 56) / 10)
  return { x: rect.x + rect.width / 2 + (x - 8) * zoom, y: rect.y + rect.height / 2 + (y - 5) * zoom }
}

test('refuses a stamp in empty space and saves only explicitly airborne props', async ({ page }) => {
  await openWorld(page, platform())
  await chooseMapTool(page, '物件')
  const allow = page.getByRole('toolbar', { name: '绘制选项' }).getByLabel('允许悬空')
  await expect(allow).not.toBeChecked()
  const voidPoint = await at(page, 12, 6)
  await page.mouse.click(voidPoint.x, voidPoint.y)
  await expect(page.getByText(/此处无支撑平面/).first()).toBeVisible()
  expect((await snapshot(page)).props).toHaveLength(0)
  await allow.check()
  await page.mouse.click(voidPoint.x, voidPoint.y)
  expect((await snapshot(page)).props).toMatchObject([{ airborne: true, positionMm: { x: 12000, y: 6000 } }])
  await page.keyboard.press('Control+z')
  expect((await snapshot(page)).props).toHaveLength(0)
  await page.keyboard.press('Control+y')
  expect((await snapshot(page)).props[0].airborne).toBe(true)
})

test('removing a table drops the item and a single undo restores its original level', async ({ page }) => {
  const doc = platform()
  const table: PropV2 = { id: 'table', name: '承重桌', floorId: 'ground', category: 'trestle-table', layer: 'object',
    positionMm: { x: 6000, y: 5000 }, sizeMm: { width: 3000, depth: 1600, height: 800 },
    elevationMm: 0, rotationDeg: 0, visibility: 'public' }
  doc.props.push(table, { ...table, id: 'crate', name: '小箱子', category: 'crate',
    elevationMm: 800, supportElevationMm: 800, sizeMm: { width: 500, depth: 500, height: 500 } })
  await openWorld(page, doc)
  const edge = await at(page, 5, 5)
  await page.mouse.click(edge.x, edge.y)
  await page.keyboard.press('Delete')
  expect((await snapshot(page)).props).toMatchObject([{ id: 'crate', elevationMm: 0 }])
  await page.keyboard.press('Control+z')
  expect((await snapshot(page)).props).toEqual(doc.props)
  await page.keyboard.press('Control+y')
  expect((await snapshot(page)).props).toMatchObject([{ id: 'crate', elevationMm: 0 }])
})

test('orthographic overlays stay editable and opaque for players, sharing the WebGL scene across projections', async ({ page }) => {
  test.slow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const doc = platform()
  doc.privacyMasks.push({ id: 'covered', floorId: 'ground', preservePublicRooms: false, polygonMm: [
    { x: 3000, y: 2500 }, { x: 8000, y: 2500 }, { x: 8000, y: 7500 }, { x: 3000, y: 7500 },
  ] })
  await openWorld(page, doc)
  const quality = page.getByLabel('2D 画质', { exact: true })
  await expect(quality).toHaveValue('vector')
  await quality.selectOption('ortho-high')
  await expectThreeReady(page)
  const canvas = page.locator('.sw-three-host canvas')
  const original = (await canvas.elementHandle())!
  const installs = () => page.evaluate(() => window.__sceneweave3dMetrics?.()?.effects?.performance?.installations)
  const before = await installs()
  expect(before).toBeGreaterThan(0)
  await expect(page.locator('[data-plan-quality="ortho-high"]')).toHaveAttribute('aria-busy', 'false')
  await page.keyboard.press('Shift+3')
  await page.getByRole('button', { name: '垂直俯视' }).click()
  await expect(page.locator('[data-projection="ortho-topdown"]')).toBeVisible()
  await page.keyboard.press('Shift+1')
  await expect(quality).toHaveValue('ortho-high')
  expect(await canvas.evaluate((node, first) => node === first, original)).toBe(true)
  expect(await installs()).toBe(before)
  await chooseMapTool(page, '物件')
  const point = await at(page, 6, 5)
  await page.mouse.click(point.x, point.y)
  expect((await snapshot(page)).props).toMatchObject([{ positionMm: { x: 6000, y: 5000 } }])
  await page.getByRole('button', { name: '玩家', exact: true }).click()
  await expectThreeReady(page)
  const overlay = page.getByLabel('玩家战术地图')
  const sample = async () => overlay.evaluate((node, p) => {
    const canvas = node as HTMLCanvasElement
    const rect = canvas.getBoundingClientRect()
    return Array.from(canvas.getContext('2d')!.getImageData((p.x - rect.x) * canvas.width / rect.width,
      (p.y - rect.y) * canvas.height / rect.height, 1, 1).data)
  }, await at(page, 6, 5))
  await expect.poll(sample).toEqual([20, 22, 26, 255])
  await quality.selectOption('ortho-balanced')
  await expect(page.locator('[data-plan-quality="ortho-balanced"]')).toBeVisible()
  await expect.poll(sample).toEqual([20, 22, 26, 255])
  await page.keyboard.press('Shift+2')
  await expect(page.locator('[data-plan-quality="vector"]')).toBeVisible()
  await expect(canvas).toHaveCount(1)
  expect(errors).toEqual([])
})

test('legacy floating objects keep their pose and the GM can resolve or hide them without changing the player view', async ({ page }) => {
  const doc = platform()
  doc.props.push({ id: 'old', name: '旧货箱', floorId: 'ground', category: 'crate', layer: 'object',
    positionMm: { x: 12500, y: 6000 }, sizeMm: { width: 500, depth: 500, height: 500 },
    elevationMm: 3000, rotationDeg: 0, visibility: 'public' })
  await openWorld(page, doc)
  const warning = page.getByRole('button', { name: '悬空告警 · 1' })
  await expect(warning).toBeVisible()
  expect((await snapshot(page)).props).toEqual(doc.props)
  await warning.click()
  const list = page.getByRole('region', { name: '悬空告警' })
  await expect(list).toContainText('旧货箱')
  await list.getByRole('button', { name: '设为允许悬空' }).click()
  await expect(warning).toBeHidden()
  const show = page.getByLabel('显示空中物体', { exact: true })
  await show.uncheck()
  await expect(page.locator('.sw-map-counts')).toContainText('物件 0')
  await show.check()
  await expect(page.locator('.sw-map-counts')).toContainText('物件 1')
  expect((await snapshot(page)).props).toEqual([{ ...doc.props[0], airborne: true }])
  await page.keyboard.press('Control+z')
  await expect(warning).toBeVisible()
  await page.getByRole('button', { name: '玩家', exact: true }).click()
  await expect(page.getByLabel('玩家战术地图')).toBeVisible()
  await expect(warning).toBeHidden()
  await expect(list).toBeHidden()
})
