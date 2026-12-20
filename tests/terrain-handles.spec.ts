import { expect, test, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/index.js'
import { allowLongThreeSequence, createBlankMap, expectThreeReady, openBlueprint } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function floor(page: Page) {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText()) as WorldDocumentV2
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return data.floors[0]
}

test('a split sandbox adjusts a plateau and shares the move preview with the plan', async ({ page }) => {
  allowLongThreeSequence(page, 5)
  await page.goto('./')
  await createBlankMap(page, 'outdoor')
  const canvas = page.getByLabel('编辑战术地图')
  await canvas.press('t')
  await button(page, '台地').click()
  await canvas.click()
  await expect(button(page, '台地中心')).toBeVisible()
  const initial = await floor(page)
  expect(initial.terrainLandforms?.[0].kind).toBe('plateau')

  await button(page, '联动分屏').click()
  await expectThreeReady(page)
  const plan = page.getByRole('group', { name: '平面地形操控' })
  const space = page.getByRole('group', { name: '沙盘地形操控' })
  const planCenter = plan.getByRole('button', { name: '台地中心' })
  const spaceCenter = space.getByRole('button', { name: '台地中心' })
  await expect(spaceCenter).toHaveAttribute('aria-pressed', 'true')
  const previous = (await planCenter.boundingBox())!
  const from = (await spaceCenter.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 34, from.y + from.height / 2 - 18, { steps: 5 })
  await expect(space.getByRole('status')).toContainText('标高')
  await expect.poll(async () => (await planCenter.boundingBox())?.x).not.toBe(previous.x)
  await page.mouse.up()
  const moved = await floor(page)
  expect(moved.terrainLandforms![0].centerMm).not.toEqual(initial.terrainLandforms![0].centerMm)
  expect(moved.heightfield).not.toEqual(initial.heightfield)
  await button(page, '撤销').click()
  expect(await floor(page)).toEqual(initial)

  await page.getByRole('group', { name: '受众' }).getByRole('button', { name: '玩家' }).click()
  await expect(page.getByLabel('玩家战术地图')).toBeVisible()
  await expect(plan).toHaveCount(0)
  await expect(space).toHaveCount(0)
})
