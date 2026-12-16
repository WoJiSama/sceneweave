import type { Page } from '@playwright/test'

export async function openBlueprint(page: Page) {
  await page.getByRole('button', { name: '更多工具', exact: true }).click()
  await page.getByRole('menuitem', { name: '蓝图 JSON' }).click()
}

export async function createBlankMap(page: Page, theme: 'indoor' | 'outdoor' | 'cyberpunk' = 'indoor') {
  await page.getByRole('button', { name: '新建地图', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建地图' })
  await dialog.getByRole('button', { name: '空白地图' }).click()
  if (theme !== 'indoor') await dialog.getByLabel('场景').selectOption(theme)
  await dialog.getByRole('button', { name: '创建地图' }).click()
}

export async function openCrawler(page: Page) {
  await page.getByRole('tab', { name: 'Token 棋子' }).click()
  await page.getByRole('button', { name: '岩甲兽', exact: true }).click()
}
