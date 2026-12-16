import { expect, test, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { createBlankMap, openBlueprint } from './home-actions'

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭' }).click()
  return doc
}

test('places an object with the 3D camera, adjusts it and uses the same undo history on the 2D map', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('./')
  await createBlankMap(page)
  await button('3D 沙盘').click()
  await page.getByLabel('3D 工具').selectOption('prop')
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0)).toBeGreaterThan(0)
  const canvas = page.locator('.sw-three-host canvas')
  const frame = (await canvas.boundingBox())!
  const clickScene = (x: number, y: number) => page.mouse.click(frame.x + frame.width * x, frame.y + frame.height * y)
  await button('木架长桌').click()
  await page.getByLabel('3D 放置面').selectOption('ground')
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2)
  await page.keyboard.press('r')
  await expect(button('旋转印章')).toHaveText('旋转印章 · 45°')
  await expect(page.locator('.sw-map-counts')).toContainText('物件 0')
  await clickScene(.5, .5)
  await expect(page.locator('.sw-map-counts')).toContainText('物件 1')
  const table = (await blueprint(page)).props[0]
  expect(table.category).toBe('trestle-table')
  expect(table.rotationDeg).toBe(45)
  await page.getByText('编辑所选物件', { exact: true }).click()
  await button('+15°').click()
  await button('+0.1 米').click()
  await button('2D 平面').click()
  await expect(page.locator('.sw-canvas2d')).toBeVisible()
  expect((await blueprint(page)).props[0]).toMatchObject({ id: table.id, rotationDeg: 60, elevationMm: table.elevationMm + 100 })
  await button('撤销').click()
  await button('撤销').click()
  expect((await blueprint(page)).props[0]).toEqual(table)
  await button('撤销').click()
  await expect(page.locator('.sw-map-counts')).toContainText('物件 0')
  await button('重做').click()
  expect((await blueprint(page)).props[0]).toEqual(table)
})

test('places a room and sculpts ground directly in 3D while camera drags do not commit edits', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('./')
  await createBlankMap(page)
  await button('3D 沙盘').click()
  const tools = page.getByLabel('3D 工具')
  await tools.selectOption('room')
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0)).toBeGreaterThan(0)
  const canvas = page.locator('.sw-three-host canvas')
  const frame = (await canvas.boundingBox())!
  const x = (n: number) => frame.x + frame.width * n
  const y = (n: number) => frame.y + frame.height * n
  await page.mouse.click(x(.42), y(.46))
  await expect(page.locator('.sw-tool-hint')).toContainText('请点选对角')
  await page.mouse.click(x(.58), y(.51))
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
  await button('撤销').click()
  await expect(page.locator('.sw-map-counts')).toContainText('房间 0')
  await button('结束绘制').click()
  await expect(tools).toHaveValue('select')
  await tools.selectOption('terrain-sculpt')
  await page.mouse.move(x(.48), y(.50))
  await page.mouse.down()
  await page.mouse.move(x(.52), y(.50), { steps: 5 })
  await page.mouse.up()
  expect((await blueprint(page)).floors[0].heightfield).toBeUndefined()
  await page.mouse.click(x(.5), y(.5))
  expect((await blueprint(page)).floors[0].heightfield).toBeDefined()
  await button('撤销').click()
  expect((await blueprint(page)).floors[0].heightfield).toBeUndefined()
  await button('玩家').click()
  await expect(tools).toHaveCount(0)
})
