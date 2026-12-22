import { expect, test, type Page } from '@playwright/test'
import { expectThreeReady, useSidebarLayout } from './home-actions'

useSidebarLayout()

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const labels = (page: Page) => page.getByRole('region', { name: '地图标注' })

async function search(page: Page, query: string) {
  await page.getByRole('button', { name: /^标注 ·/ }).click()
  await labels(page).getByLabel('搜索地点').fill(query)
}

test('locates and edits an address and sign as one command, reopens it and protects the player directory', async ({ page }) => {
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await button(page, '河畔街区').click()
  await search(page, '河湾街-13')
  await labels(page).getByRole('button', { name: /余烬酒馆.*河湾街-13/ }).click()
  const name = page.getByLabel('公开招牌')
  const number = page.getByLabel('门牌号')
  await expect(name).toHaveValue('余烬酒馆')
  await number.fill('15')
  await expect(page.getByText('这条街已有同号住户，请更换门牌号。')).toBeVisible()
  await expect(button(page, '保存标注')).toBeDisabled()
  await number.fill('13甲')
  await name.fill('萤火客栈')
  await button(page, '保存标注').click()
  await button(page, '撤销').click()
  await expect(number).toHaveValue('13')
  await expect(name).toHaveValue('余烬酒馆')
  await button(page, '重做').click()
  await expect(name).toHaveValue('萤火客栈')
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.locator('.sw-project-row').first().getByRole('button', { name: '继续编辑' }).click()
  await search(page, '萤火客栈')
  await labels(page).getByRole('button', { name: /萤火客栈.*河湾街-13甲/ }).click()
  await page.getByLabel('本房间可见性').selectOption('gm')
  await button(page, '玩家').click()
  await search(page, '萤火客栈')
  await expect(labels(page)).toContainText('没有匹配的地点')
  await labels(page).getByLabel('搜索地点').fill('河湾街-13甲')
  await expect(labels(page)).toContainText('没有匹配的地点')
  await labels(page).getByRole('button', { name: '无字' }).click()
  await expect(page.getByLabel('搜索地点')).toHaveCount(0)
  await expect(labels(page)).not.toContainText('萤火客栈')
})

test('keeps the map index usable in a narrow viewport and follows a renamed road', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./?scene=terraced')
  await search(page, '河湾街')
  await labels(page).getByRole('button', { name: '河湾街', exact: true }).click()
  await page.getByLabel('公开街名').fill('白鹭街')
  await button(page, '保存标注').click()
  await search(page, '白鹭街-13')
  await expect(labels(page).getByRole('button', { name: /余烬酒馆/ })).toBeVisible()
  const bounds = await labels(page).boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
})

test('shows the projected public landmark on the 3D overview and removes the layer in wordless mode', async ({ page }) => {
  test.slow()
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-open-3d="terraced"]').click()
  await expectThreeReady(page)
  const layer = page.locator('.sw-sand-table-labels')
  await expect.poll(() => layer.evaluate((canvas: HTMLCanvasElement) => {
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 116 && pixels[i + 1] === 52 && pixels[i + 2] === 30 && pixels[i + 3] === 255) return true
    }
    return false
  }), { timeout: 45_000 }).toBe(true)
  await button(page, '标注 · 自动').click()
  await labels(page).getByRole('button', { name: '无字' }).click()
  await expect(layer).toHaveCount(0)
  await expectThreeReady(page)
})
