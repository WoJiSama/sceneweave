import { expect, test } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/index.js'
import { openBlueprint } from './home-actions'

test('the riverside depth setting updates the player preview and applies furnished rooms', async ({ page }) => {
  await page.goto('./')
  await page.getByRole('button', { name: '参数生成地图', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '参数生成地图' })
  const depths = dialog.getByRole('group', { name: '生成深度' })
  await expect(depths).toHaveCount(0)
  await dialog.getByRole('button', { name: '河畔街区', exact: true }).click()
  const seed = dialog.getByRole('spinbutton', { name: '种子' })
  await seed.fill('718')
  await expect(depths.getByRole('button', { name: '标准', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('status')).toContainText(/物件 [1-9]\d*/)
  await depths.getByRole('button', { name: '基础', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('物件 0 · 灯光 0')
  await depths.getByRole('button', { name: '精细', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText(/灯光 [1-9]\d*/)
  await expect(dialog.getByLabel('生成地图的玩家预览')).toBeVisible()
  await expect(seed).toHaveValue('718')
  await dialog.getByRole('button', { name: '生成并应用到画布' }).click()

  async function readWorld(): Promise<WorldDocumentV2> {
    await openBlueprint(page)
    const blueprint = page.getByRole('dialog', { name: '工程蓝图' })
    await blueprint.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
    const world = JSON.parse(await blueprint.getByLabel('格式化工程蓝图').innerText())
    await blueprint.getByRole('button', { name: '关闭', exact: true }).click()
    return world
  }
  const world = await readWorld()
  expect(world.paths.some(path => path.kind === 'bridge')).toBe(true)
  expect(world.props.some(prop => prop.roomId && prop.category === 'tableware')).toBe(true)
  expect(world.lights.some(light => light.roomId)).toBe(true)
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.locator('.sw-project-row').first().getByRole('button', { name: '继续编辑' }).click()
  expect(await readWorld()).toEqual(world)
})
