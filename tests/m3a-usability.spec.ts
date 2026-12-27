import { expect, test, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { chooseMapTool, openBlueprint } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const plan = (page: Page) => page.getByLabel('编辑战术地图', { exact: true })
const contextBar = (page: Page) => page.getByRole('complementary', { name: '画布快捷属性' })

function watchErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  return errors
}

async function openBlankIndoorMap(page: Page, widthM = 24, depthM = 18) {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('./')
  await button(page, '新建地图').click()
  const setup = page.getByRole('dialog', { name: '新建地图' })
  await setup.getByRole('button', { name: '空白地图' }).click()
  await setup.getByLabel('宽度（米）').fill(String(widthM))
  await setup.getByLabel('深度（米）').fill(String(depthM))
  await setup.getByRole('button', { name: '创建地图' }).click()
  await expect(plan(page)).toBeVisible()
  await button(page, '适应画布').click()
}

async function mapPoint(page: Page, xM: number, yM: number, widthM = 24, depthM = 18) {
  const box = (await plan(page).boundingBox())!
  const scale = Math.min((box.width - 56) / widthM, (box.height - 56) / depthM)
  return {
    x: box.x + box.width / 2 + (xM - widthM / 2) * scale,
    y: box.y + box.height / 2 + (yM - depthM / 2) * scale,
  }
}

async function dragRect(page: Page, from: [number, number], to: [number, number], widthM = 24, depthM = 18) {
  const a = await mapPoint(page, from[0], from[1], widthM, depthM)
  const b = await mapPoint(page, to[0], to[1], widthM, depthM)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 6 })
  await page.mouse.up()
}

async function currentWorld(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const world = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return world
}

test('rich context menu with overlap picker, mirror, z-order, room clipboard and Alt+Click cycling', async ({ page }) => {
  const errors = watchErrors(page)
  await openBlankIndoorMap(page)

  // Draw one room and place a prop inside it so room + prop overlap at the center.
  await chooseMapTool(page, '房间')
  await dragRect(page, [4, 4], [10, 10])
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')

  // Add a door on the south wall so room duplication verifies opening cloning.
  await chooseMapTool(page, '门')
  const southWall = await mapPoint(page, 7, 10)
  await page.mouse.click(southWall.x, southWall.y)

  // Place a prop in the middle of the room.
  await chooseMapTool(page, '物件')
  const center = await mapPoint(page, 7, 7)
  await page.mouse.click(center.x, center.y)
  await expect(page.locator('.sw-map-counts')).toContainText('物件 1')

  // Switch to select and right-click the prop over the room.
  await chooseMapTool(page, '选择')
  await page.mouse.click(center.x, center.y, { button: 'right' })

  const menu = page.getByRole('menu', { name: '画布快捷菜单' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /旋转 90°/ })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /水平镜像/ })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /吸取样式/ })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /置于顶层/ })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /拾取下方对象|房间/ }).or(menu.locator('.sw-cmenu-stack-item')).first()).toBeVisible()

  // Pick the underlying room from the overlap stack inside the context menu.
  await menu.locator('.sw-cmenu-stack-item', { hasText: '房间' }).click()
  await expect(menu).toBeHidden()

  // Duplicate the selected room via Ctrl+D -> clones room + interior prop + door!
  await page.keyboard.press('Control+d')
  await expect(page.locator('.sw-map-counts')).toContainText('房间 2')
  await expect(page.locator('.sw-map-counts')).toContainText('物件 2')

  const afterDup = await currentWorld(page)
  const totalOpenings = afterDup.walls.reduce((sum, wall) => sum + wall.openings.length, 0)
  expect(afterDup.rooms).toHaveLength(2)
  expect(afterDup.props).toHaveLength(2)
  expect(totalOpenings).toBeGreaterThanOrEqual(2)

  // Single-step atomic undo restores original 1 room / 1 prop.
  await page.keyboard.press('Control+z')
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
  await expect(page.locator('.sw-map-counts')).toContainText('物件 1')

  // Alt+Click at center cycles through overlapping prop and room with feedback toast.
  await page.keyboard.down('Alt')
  await page.mouse.click(center.x, center.y)
  await page.keyboard.up('Alt')
  await expect(page.getByRole('status').filter({ hasText: /\/3 ·|\/2 ·/ }).first()).toBeVisible()

  // Right-click blank canvas shows view shortcuts.
  const blank = await mapPoint(page, 19, 14)
  await page.mouse.click(blank.x, blank.y, { button: 'right' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /适配全图/ })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /隐藏格线/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()

  expect(errors).toEqual([])
})

test('eyedropper shortcut (I), multi-floor onion skin, and slim 1280px district bar', async ({ page }) => {
  const errors = watchErrors(page)
  await openBlankIndoorMap(page)

  // Draw a 1F room so we can sample it with Eyedropper and view it via 2F Onion Skin.
  await chooseMapTool(page, '房间')
  await dragRect(page, [4, 4], [11, 10])
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
  await chooseMapTool(page, '选择')

  // Activate eyedropper via I shortcut, hover room, then cancel with Escape.
  await page.keyboard.press('i')
  await expect(contextBar(page)).toContainText('吸管取样中')
  const roomMid = await mapPoint(page, 7.5, 7)
  await page.mouse.move(roomMid.x, roomMid.y)
  await expect(page.locator('.sw-eyedropper-cursor-pill')).toContainText('房间')
  await page.keyboard.press('Escape')
  await expect(contextBar(page)).not.toContainText('吸管取样中')

  // Re-activate eyedropper and pick the room -> switches to room tool with toast.
  await page.keyboard.press('i')
  await page.mouse.click(roomMid.x, roomMid.y)
  await expect(contextBar(page)).not.toContainText('吸管取样中')
  await expect(page.getByRole('status').filter({ hasText: /已吸取样式/ }).first()).toBeVisible()

  // Add a 2nd floor -> ViewportRail reveals the 2D onion-skin toggle; enabling shows 1F badge.
  await button(page, '新增楼层').click()
  const onionToggle = page.getByRole('button', { name: '跨层洋葱皮', exact: true })
  await expect(onionToggle).toBeVisible()
  await expect(onionToggle).toHaveAttribute('aria-pressed', 'false')
  await onionToggle.click()
  await expect(onionToggle).toHaveAttribute('aria-pressed', 'true')
  await expect(onionToggle).toContainText('1F')

  // Slim DistrictInlineBar fits cleanly inside 1280px without clipping primary controls, and 更多 opens popover.
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '分区填充', exact: true }).click()
  const drawBar = contextBar(page).getByRole('group', { name: '画分区' })
  await expect(drawBar).toBeVisible()
  const barFits = await contextBar(page).evaluate(element => {
    const rect = element.getBoundingClientRect()
    return rect.left >= 0 && rect.right <= window.innerWidth + 1
  })
  expect(barFits).toBe(true)

  const moreDetails = drawBar.locator('details.sw-ws-district-more')
  await expect(moreDetails).toBeVisible()
  await moreDetails.locator('summary').click()
  await expect(moreDetails.getByLabel('种子', { exact: true })).toBeVisible()

  expect(errors).toEqual([])
})
