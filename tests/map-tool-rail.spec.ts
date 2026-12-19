import { expect, test, type Page } from '@playwright/test'
import { createBlankMap } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test.beforeEach(async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page)
})

test('keeps tools on the left and shows only selection properties on the right', async ({ page }) => {
  const canvas = page.getByLabel('编辑战术地图')
  const rail = page.getByRole('navigation', { name: '绘图工具' })
  const options = page.getByRole('complementary', { name: '工具设置' })
  const inspector = page.getByRole('complementary', { name: '对象属性' })
  await expect(rail.getByRole('button')).toHaveCount(8)
  for (const [category, tools] of [
    ['室内建筑', ['房间', '门', '窗', '楼梯', '坡道']],
    ['室外环境', ['地形', '水域', '桥梁', '道路']],
    ['主持人', ['光源', '遮罩', '注记']],
  ] as const) {
    await button(page, category).click()
    for (const tool of tools) {
      const target = options.getByRole('button', { name: '工具：' + tool, exact: true })
      await target.click()
      await expect(target).toHaveAttribute('aria-pressed', 'true')
    }
  }
  await button(page, '物品库').click()
  await expect(options.getByLabel('搜索物件')).toBeVisible()
  await expect(button(page, '撒点笔刷')).toBeVisible()
  await expect(inspector.getByRole('button', { name: /场景|图层|扩展/ })).toHaveCount(0)
  await canvas.click()
  await expect(canvas).toHaveAttribute('data-tool', 'select')
  await expect(inspector.getByLabel('物件名称')).toBeVisible()
  const frame = (await canvas.boundingBox())!
  const left = (await options.boundingBox())!
  expect(left.x + left.width).toBeLessThanOrEqual(frame.x)
  expect((await inspector.boundingBox())!.x).toBeGreaterThanOrEqual(frame.x + frame.width)
  await button(page, '场景').click()
  await expect(options.getByText('场景环境')).toBeVisible()
  await button(page, '扩展').click()
  await expect(options.locator('[data-tab=extensions]')).toBeVisible()
  await button(page, '图层').click()
  await expect(options.getByLabel('图层名称')).toBeVisible()
  await expect(inspector.getByLabel('物件名称')).toBeVisible()
  await button(page, '视图 · 标准').click()
  await options.getByRole('button', { name: '区域规划', exact: true }).click()
  await expect(options.getByLabel('分区边界')).toBeChecked()
  await button(page, '玩家').click()
  await expect(inspector).toHaveCount(0)
  await expect(options).toHaveCount(0)
  await expect(rail).toHaveCount(0)
})

test('WASD moves both cameras without changing tools and leaves form input alone', async ({ page }) => {
  test.slow()
  const canvas = page.getByLabel('编辑战术地图')
  await canvas.press('7')
  const search = page.getByLabel('搜索物件')
  await search.pressSequentially('wasd')
  await expect(search).toHaveValue('wasd')
  await canvas.press('2')
  await button(page, '工具：墙体').click()
  const motion = button(page, '2D 环境动态')
  if (await motion.getAttribute('aria-pressed') === 'true') await motion.click()
  await page.mouse.move(0, 0)
  const pixels = () => canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL())
  const before = await pixels()
  await page.keyboard.down('w')
  await page.waitForTimeout(250)
  await page.keyboard.up('w')
  await expect(canvas).toHaveAttribute('data-tool', 'wall')
  await expect.poll(async () => (await pixels()) !== before).toBe(true)
  for (const key of ['a', 's', 'd']) await canvas.press(key)
  await expect(canvas).toHaveAttribute('data-tool', 'wall')
  await canvas.press('Home')
  await canvas.press('1')
  await canvas.press('Shift+2')
  const three = page.locator('.sw-three-host canvas').first()
  await expect(three).toBeVisible({ timeout: 30000 })
  await three.click()
  await page.keyboard.down('d')
  await page.waitForTimeout(320)
  await page.keyboard.up('d')
  await expect(canvas).toHaveAttribute('data-tool', 'select')
  await button(page, '联动').click()
  await expect(button(page, '联动')).toHaveAttribute('aria-pressed', 'true')
  const linked = await pixels()
  await page.keyboard.down('a')
  await page.waitForTimeout(320)
  await page.keyboard.up('a')
  await expect.poll(async () => (await pixels()) !== linked).toBe(true)
  await page.keyboard.press('Shift+3')
  await expect(canvas).toHaveCount(0)
  await page.keyboard.press('w')
  await expect(button(page, '选择')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Shift+1')
  await expect(canvas).toBeVisible()
})

test('narrow tool strip is keyboard accessible and leaves room for drawing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const rail = page.getByRole('navigation', { name: '绘图工具' })
  await expect(rail).toBeVisible()
  const tools = await rail.getByRole('button').all()
  await tools[0].focus()
  for (const tool of tools.slice(1)) {
    await page.keyboard.press('Tab')
    await expect(tool).toBeFocused()
  }
  await expect(tools[7]).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Space')
  await expect(page.getByLabel('编辑战术地图')).toHaveAttribute('data-tool', 'note')
  const canvas = (await page.getByLabel('编辑战术地图').boundingBox())!
  expect(canvas.height).toBeGreaterThan(240)
  expect(canvas.y + canvas.height).toBeLessThanOrEqual((await page.getByLabel('工具设置', { exact: true }).boundingBox())!.y)
})
