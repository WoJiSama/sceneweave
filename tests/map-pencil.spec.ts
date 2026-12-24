import { expect, test, type Locator, type Page } from '@playwright/test'
import { chooseMapTool, openBlueprint, useSidebarLayout } from './home-actions'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'

useSidebarLayout()

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return data
}

async function openBlankMap(page: Page) {
  await page.goto('./')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('新建地图').click()
  const dialog = page.getByRole('dialog', { name: '新建地图' })
  await dialog.getByRole('button', { name: '空白地图', exact: true }).click()
  await dialog.getByLabel('宽度（米）').fill('12')
  await dialog.getByLabel('深度（米）').fill('8')
  await button('创建地图').click()
  return { button, canvas: page.getByLabel('编辑战术地图') }
}

async function mapPointer(page: Page, canvas: Locator) {
  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  const box = (await canvas.boundingBox())!
  const scale = Math.min((box.width - 56) / 12, (box.height - 56) / 8)
  // Some engines quantize pointer events to whole CSS pixels. Use the same
  // physical endpoints across browsers and check the brush radius in mm.
  const centerX = box.x + box.width / 2
  const pointerX = (x: number) => Math.round(centerX + (x - 6) * scale)
  const worldXmm = (x: number) => Math.round(6000 + (pointerX(x) - centerX) * 1000 / scale)
  const move = (x: number, y: number) => page.mouse.move(pointerX(x), Math.round(box.y + box.height / 2 + (y - 4) * scale))
  const tap = async (x: number, y: number) => {
    await move(x, y)
    await page.mouse.down()
    await page.mouse.up()
  }
  return { move, tap, worldXmm }
}

test('edits a room draft without undoing a built door, then shares the wall in one edit', async ({ page }) => {
  const { button, canvas } = await openBlankMap(page)
  await chooseMapTool(page, '房间')
  const { move, tap } = await mapPointer(page, canvas)
  await move(2, 1.5)
  await page.mouse.down()
  await move(7, 5.5)
  await page.mouse.up()
  await chooseMapTool(page, '门')
  await tap(7.02, 3.48)
  const before = await blueprint(page)
  expect(before.rooms).toHaveLength(1)
  const host = before.walls.find(wall => wall.openings.length)!
  expect(host).toMatchObject({ startMm: { x: 7000, y: 1500 }, endMm: { x: 7000, y: 5500 },
    openings: [{ kind: 'door', centerOffsetMm: 2000, widthMm: 900 }] })

  await chooseMapTool(page, '房间')
  await button('多边形').click()
  await tap(7.02, 1.51)
  await tap(9, 1.5)
  const finish = button('完成绘制')
  const draftPoints = page.getByRole('complementary', { name: '画布快捷属性' }).getByRole('status')
  await expect(finish).toBeDisabled()
  await expect(draftPoints).toHaveText('已定 2 点')

  await page.getByRole('button', { name: '吸附设置' }).click()
  await page.getByLabel('吸附模式').selectOption('grid')
  await button('吸附设置').click()
  await expect(draftPoints).toHaveText('已定 2 点')
  await canvas.focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(draftPoints).toHaveText('已定 1 点')

  await tap(10, 1.5)
  await tap(9, 4)
  await expect(finish).toBeEnabled()
  await button('撤销').click()
  await expect(finish).toBeDisabled()
  await tap(10, 5.5)
  await button('吸附设置').click()
  await page.getByLabel('吸附模式').selectOption('smart')
  await button('吸附设置').click()
  await tap(7.02, 5.49)
  await expect(draftPoints).toHaveText('已定 4 点')
  expect(await blueprint(page)).toEqual(before)
  await finish.click()
  await expect(finish).toHaveCount(0)

  const after = await blueprint(page)
  expect(after.rooms).toHaveLength(2)
  expect(after.rooms[1].polygonMm).toEqual([{ x: 7000, y: 1500 }, { x: 10000, y: 1500 }, { x: 10000, y: 5500 }, { x: 7000, y: 5500 }])
  expect(after.walls.filter(wall => wall.roomIds.length === 2)).toEqual([{
    ...host, roomIds: [before.rooms[0].id, after.rooms[1].id],
  }])
  await button('撤销').click()
  expect(await blueprint(page)).toEqual(before)
  await button('重做').click()
  expect(await blueprint(page)).toEqual(after)
})

test('paints a stream at the chosen width, reports a hole, and undoes complete strokes', async ({ page }) => {
  const { button, canvas } = await openBlankMap(page)
  await chooseMapTool(page, '水域')
  await button('画笔').click()
  const diameter = page.getByLabel('画笔直径')
  await diameter.fill('1250')
  const { move, tap, worldXmm } = await mapPointer(page, canvas)
  const stroke = async (points: readonly (readonly [number, number])[]) => {
    await move(...points[0])
    await page.mouse.down()
    for (const point of points.slice(1)) await move(...point)
    await page.mouse.up()
  }

  const before = await blueprint(page)
  await stroke([[2, 3], [5, 3], [9, 6]])
  const stream = await blueprint(page)
  expect(stream.terrainAreas).toHaveLength(before.terrainAreas.length + 1)
  const channel = stream.terrainAreas.at(-1)!
  expect(channel).toMatchObject({ kind: 'water', material: 'water-stream' })
  expect(Math.min(...channel.polygonMm.map(({ x }) => x))).toBe(worldXmm(2) - 625)
  expect(Math.max(...channel.polygonMm.map(({ x }) => x))).toBe(worldXmm(9) + 625)

  await stroke([[3, 2], [7, 2], [7, 6], [3, 6], [3, 2]])
  await expect(page.getByRole('alert')).toContainText('笔划围成孔洞')
  expect(await blueprint(page)).toEqual(stream)

  await page.getByText('地形转换', { exact: true }).first().click()
  await page.getByRole('combobox', { name: '所选地面材质', exact: true }).selectOption('ground-gravel')
  const gravel = await blueprint(page)
  expect(gravel.terrainAreas.at(-1)).toEqual({ ...channel, kind: 'ground', material: 'ground-gravel' })
  await button('撤销').click()
  expect(await blueprint(page)).toEqual(stream)

  await chooseMapTool(page, '地形')
  await page.getByRole('combobox', { name: '地面材质', exact: true }).selectOption('ground-gravel')
  await diameter.fill('750')
  await tap(5, 6)
  const stamped = await blueprint(page)
  expect(stamped.terrainAreas).toHaveLength(stream.terrainAreas.length + 1)
  expect(stamped.terrainAreas.at(-1)).toMatchObject({ kind: 'ground', material: 'ground-gravel' })
  await button('撤销').click()
  expect(await blueprint(page)).toEqual(stream)
  await button('撤销').click()
  expect(await blueprint(page)).toEqual(before)
})
