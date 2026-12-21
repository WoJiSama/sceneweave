import { expect, test, type Page } from '@playwright/test'

// Coordinate-based editing and inspector tests opt into the docked workbench.
// Layout and startup tests can still exercise the default floating workspace.
export function useSidebarLayout() {
  test.use({
    storageState: async ({ baseURL }, use) => {
      await use({
        cookies: [],
        origins: [{ origin: new URL(baseURL!).origin, localStorage: [
          { name: 'sceneweave.v2.workspace-layout', value: 'professional' },
        ] }],
      })
    },
  })
}

// On software WebGL several rendered frames can take 15–20 seconds per click.
// Budget the whole sequence separately while keeping individual actions bounded.
export function allowLongThreeSequence(page: Page, softwareMinutes: number) {
  if (!test.info().project.metadata.softwareWebGL) return test.slow()
  test.setTimeout(softwareMinutes * 60_000)
  page.setDefaultTimeout(60_000)
}

// During WebGL warm-up the host already exists, but its canvas is hidden and
// the plan remains interactive. Wait for presentation before sampling a scene.
export async function expectThreeReady(page: Page) {
  await expect(page.locator('.sw-viewport-3d[data-preparing="false"] .sw-three-host canvas')).toBeVisible({ timeout: 45_000 })
}

export async function openBlueprint(page: Page) {
  await page.getByRole('button', { name: '更多工具', exact: true }).click()
  await page.getByRole('menu', { name: '更多工具' }).getByRole('menuitem', { name: '蓝图 JSON' }).click()
}

export async function openStudioPanel(page: Page, name: '场景' | '扩展') {
  await page.getByRole('button', { name: '更多工具', exact: true }).click()
  const menu = page.getByRole('menu', { name: '更多工具' })
  await menu.getByRole('menuitem', { name, exact: true }).click()
}

export async function createBlankMap(page: Page, theme: 'indoor' | 'outdoor' = 'indoor') {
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

export async function chooseMapTool(page: Page, name: string) {
  const category = ['房间', '墙体', '门', '窗', '楼梯', '坡道'].includes(name) ? '室内建筑'
    : ['光源', '注记', '遮罩'].includes(name) ? '主持人'
      : ['物件', '撒点'].includes(name) ? '物品库'
        : name === '选择' ? '选择' : '室外环境'
  const button = page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: category, exact: true })
  await button.click()
  if (name === '物件' || name === '选择') return
  await page.getByRole('button', { name: name === '撒点' ? '撒点笔刷' : '工具：' + name, exact: true }).click()
}
