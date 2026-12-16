import { expect, test } from '@playwright/test'
import { createBlankMap } from './home-actions'

test('desktop rail keeps all four path tools identifiable and directly selectable', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('./')
  await createBlankMap(page)

  const canvas = page.getByLabel('编辑战术地图')
  const rail = page.getByRole('navigation', { name: '绘图工具' })
  const paths = rail.getByRole('group', { name: '通路', exact: true })
  const road = paths.getByRole('button', { name: '工具：道路', exact: true })
  const bridge = paths.getByRole('button', { name: '工具：桥梁', exact: true })
  const gm = rail.getByRole('group', { name: '主持', exact: true })
  const note = gm.getByRole('button', { name: '工具：注记' })

  await expect(rail).toHaveCSS('width', '64px')
  expect((await rail.boundingBox())?.x).toBe(14)
  expect((await canvas.boundingBox())?.x).toBe(82)
  await expect(gm.getByRole('button', { name: '工具：遮罩' })).toBeInViewport({ ratio: 1 })
  await expect(note).toBeInViewport({ ratio: 1 })
  await expect(road).toHaveAttribute('title', '道路 (P)')

  for (const [name, kind] of [['桥梁', 'bridge'], ['楼梯', 'stairs'], ['坡道', 'ramp']]) {
    const tool = paths.getByRole('button', { name: `工具：${name}`, exact: true })
    await expect(tool).toBeInViewport({ ratio: 1 })
    await tool.click()
    await expect(canvas).toHaveAttribute('data-tool', kind)
    await expect(tool).toHaveAttribute('aria-pressed', 'true')
    await expect(road).toHaveText('道路')
    await expect(road).toHaveAttribute('aria-pressed', 'false')
  }

  await canvas.press('p')
  await expect(canvas).toHaveAttribute('data-tool', 'road')
  await bridge.click()
  await road.click()
  await expect(canvas).toHaveAttribute('data-tool', 'road')
  await expect(road).toHaveAttribute('aria-pressed', 'true')
  await expect(bridge).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('toolbar', { name: '绘制选项' }).getByRole('group', { name: '路径形状' })).toBeVisible()

  await canvas.press('b')
  await expect(canvas).toHaveAttribute('data-tool', 'prop-scatter')
  await expect(rail.getByRole('button', { name: '工具：撒点' })).toHaveAttribute('aria-pressed', 'true')

  await page.setViewportSize({ width: 1280, height: 640 })
  await note.click()
  await expect(canvas).toHaveAttribute('data-tool', 'note')
})

test('narrow rail scrolls the focused tool into its single row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./')
  await createBlankMap(page)

  const canvas = page.getByLabel('编辑战术地图')
  const rail = page.getByRole('navigation', { name: '绘图工具' })
  const road = rail.getByRole('button', { name: '工具：道路', exact: true })
  const bridge = rail.getByRole('button', { name: '工具：桥梁', exact: true })
  const note = rail.getByRole('button', { name: '工具：注记', exact: true })

  await expect(rail).toHaveCSS('height', '52px')
  await expect(road).toBeInViewport({ ratio: 1 })
  await expect(bridge).toBeInViewport({ ratio: 1 })
  await expect(note).not.toBeInViewport()

  await road.focus()
  await page.keyboard.press('Tab')
  await expect(bridge).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(canvas).toHaveAttribute('data-tool', 'bridge')

  const tools = await rail.getByRole('button').all()
  await tools[0].focus()
  for (const tool of tools.slice(1)) {
    await page.keyboard.press('Tab')
    await expect(tool).toBeFocused()
  }
  await expect(note).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Space')
  await expect(canvas).toHaveAttribute('data-tool', 'note')
  await expect(note).toHaveAttribute('aria-pressed', 'true')
})
