import { expect, type Locator, type Page } from '@playwright/test'

async function closeHeaderMenu(menu: Locator): Promise<void> {
  if (await menu.getAttribute('open') !== null) await menu.locator(':scope > summary').click()
}

async function openHeaderMenu(page: Page, name: 'file' | 'export'): Promise<Locator> {
  await closeHeaderMenu(page.locator(`details.workspace-${name === 'file' ? 'export' : 'file'}-menu`))
  const menu = page.locator(`details.workspace-${name}-menu`)
  if (await menu.getAttribute('open') === null) await menu.locator(':scope > summary').click()
  return menu
}

/** Reveal a folded form without closing it again when the caller reuses it. */
export async function openDetailsBySummary(scope: Page | Locator, name: RegExp): Promise<void> {
  const summary = scope.locator('summary').filter({ hasText: name })
  await expect(summary).toBeVisible()
  const details = summary.locator('..')
  if (await details.getAttribute('open') === null) await summary.click()
  await expect(details).toHaveAttribute('open', '')
}

export async function openFileMenu(page: Page): Promise<Locator> {
  const options = (await openHeaderMenu(page, 'file')).getByRole('group', { name: '文件操作', exact: true })
  await expect(options).toBeVisible()
  return options
}

/** Open the product menu through its visible summary, preserving native details behavior. */
export async function openExportMenu(page: Page): Promise<Locator> {
  const options = (await openHeaderMenu(page, 'export')).getByRole('group', { name: '导出选项', exact: true })
  await expect(options).toBeVisible()
  return options
}

/** Start a new scene from the workspace's current file menu. */
export async function openNewScene(page: Page): Promise<Locator> {
  await (await openFileMenu(page)).getByRole('button', { name: '新建空白地图', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建空白场景', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

export async function projectBackupButton(page: Page): Promise<Locator> {
  return (await openExportMenu(page)).getByRole('button', { name: '下载可编辑工程 (.sceneweave)', exact: true })
}

export async function mapExportButton(page: Page, audience: 'gm' | 'player', longEdgePx?: number): Promise<Locator> {
  const menu = await openExportMenu(page)
  if (longEdgePx !== undefined) {
    await menu.getByRole('combobox', { name: '长边像素', exact: true }).selectOption(String(longEdgePx))
  }
  return menu.getByRole('button', { name: audience === 'gm' ? '导出主持人地图（含秘密）' : '导出玩家地图', exact: true })
}

export async function openVttExport(page: Page): Promise<void> {
  await (await openExportMenu(page)).getByRole('button', { name: 'VTT 导出', exact: true }).click()
}

export async function reloadSaved(page: Page): Promise<void> {
  const menu = await openFileMenu(page)
  await openDetailsBySummary(menu, /^更多文件操作$/)
  await menu.getByRole('button', { name: '重新载入已保存版本', exact: true }).click()
}

export async function expectDirectEdit(page: Page): Promise<void> {
  await expect(page.getByRole('status').and(page.locator('.asset-notice[data-floating="true"]'))).toContainText('Ctrl+Z 可撤销')
  await expect(page.getByRole('region', { name: '候选审阅', exact: true, includeHidden: true })).toHaveCount(0)
}
