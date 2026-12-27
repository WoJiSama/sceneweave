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

async function openOutdoorMap(page: Page, widthM = 30, depthM = 22) {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('./')
  await button(page, '新建地图').click()
  const setup = page.getByRole('dialog', { name: '新建地图' })
  await setup.getByRole('button', { name: '空白地图' }).click()
  await setup.getByLabel('场景').selectOption('outdoor')
  await setup.getByLabel('宽度（米）').fill(String(widthM))
  await setup.getByLabel('深度（米）').fill(String(depthM))
  await setup.getByRole('button', { name: '创建地图' }).click()
  await expect(plan(page)).toBeVisible()
  await button(page, '适应画布').click()
}

async function mapPoint(page: Page, xM: number, yM: number, widthM = 30, depthM = 22) {
  const box = (await plan(page).boundingBox())!
  const scale = Math.min((box.width - 56) / widthM, (box.height - 56) / depthM)
  return {
    x: box.x + box.width / 2 + (xM - widthM / 2) * scale,
    y: box.y + box.height / 2 + (yM - depthM / 2) * scale,
  }
}

async function dragStroke(page: Page, points: readonly [number, number][], widthM = 30, depthM = 22) {
  const screen = []
  for (const [x, y] of points) screen.push(await mapPoint(page, x, y, widthM, depthM))
  await page.mouse.move(screen[0].x, screen[0].y)
  await page.mouse.down()
  for (let i = 1; i < screen.length; i++) {
    await page.mouse.move(screen[i].x, screen[i].y, { steps: 10 })
  }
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

test('carves organic cavern with boolean union, erases rock pillar, and furnishes non-convex cavern with 10 themes', async ({ page }) => {
  const errors = watchErrors(page)
  await openOutdoorMap(page)

  // Enter room tool and pick 天然洞穴 (auto-switches to 画笔).
  await chooseMapTool(page, '房间')
  const carveBar = contextBar(page).locator('.sw-ws-carve')
  await expect(carveBar).toBeVisible()
  await carveBar.locator('[data-carve-kind="cavern"]').click()
  await expect(carveBar.getByRole('button', { name: '画笔', exact: true })).toHaveAttribute('aria-pressed', 'true')

  // Widen brush slightly to 3.8m so a large cavern chamber is carved smoothly,
  // and verify the entire carve bar (including 纯地底) fits on one row at 1280x720 with zero overflow.
  const subToggle = carveBar.locator('[data-carve-subterranean]')
  await expect(subToggle).toBeVisible()
  const barFitsAt1280 = await contextBar(page).evaluate(element => {
    const track = element.querySelector('.sw-ws-track')
    const sub = element.querySelector('[data-carve-subterranean]')
    if (!track || !sub) return false
    const trackRect = track.getBoundingClientRect()
    const subRect = sub.getBoundingClientRect()
    return track.scrollWidth <= track.clientWidth + 2 && subRect.right <= trackRect.right + 2
  })
  expect(barFitsAt1280).toBe(true)

  const widthSlider = carveBar.getByRole('slider', { name: '笔径' })
  await widthSlider.fill('3800')

  // Drag two overlapping strokes to carve an organic L-shaped cavern.
  await dragStroke(page, [[7, 6], [17, 6], [17, 15]])
  await dragStroke(page, [[7, 6], [7, 15], [17, 15]])
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')

  // Press X to switch to erase mode, shrink brush to 1.8m, and punch a central rock pillar hole.
  await page.keyboard.press('x')
  await expect(carveBar.locator('[data-carve-op="erase"]')).toHaveAttribute('aria-pressed', 'true')
  await widthSlider.fill('1800')
  await dragStroke(page, [[11.8, 10.2], [12.3, 10.6]])

  const afterCarve = await currentWorld(page)
  expect(afterCarve.rooms).toHaveLength(1)
  expect(afterCarve.rooms[0].carveKind).toBe('cavern')
  expect(afterCarve.rooms[0].holesMm?.length ?? 0).toBeGreaterThanOrEqual(1)
  expect(afterCarve.walls.some(wall => wall.style === 'cavern-rock')).toBe(true)

  // Select the pillared cavern and verify 10-theme furnishing auto-suggests 洞穴营地 and succeeds.
  await chooseMapTool(page, '选择')
  const floorSpot = await mapPoint(page, 7.5, 6.5)
  await page.mouse.click(floorSpot.x, floorSpot.y)

  const furnishSelect = contextBar(page).getByRole('combobox', { name: '陈设用途' })
  await expect(furnishSelect).toBeVisible()
  await expect(furnishSelect).toHaveValue('cavern-camp')
  const optionCount = await furnishSelect.locator('option').count()
  expect(optionCount).toBe(10)

  await contextBar(page).getByRole('button', { name: '一键陈设', exact: true }).click()
  await expect.poll(async () => {
    const text = await page.locator('.sw-map-counts').innerText()
    const match = text.match(/物件\s+(\d+)/)
    return match ? Number(match[1]) : 0
  }).toBeGreaterThan(2)

  // Single-step Ctrl+Z cleanly undoes the entire furnishing batch.
  await page.keyboard.press('Control+z')
  await expect(page.locator('.sw-map-counts')).toContainText('物件 0')

  expect(errors).toEqual([])
})

test('subterranean backdrop toggle, dungeon carving, and linear prop brush work cleanly', async ({ page }) => {
  const errors = watchErrors(page)
  await openOutdoorMap(page)

  // Switch to 石砌地城 and toggle 纯地底深岩底板.
  await chooseMapTool(page, '房间')
  const carveBar = contextBar(page).locator('.sw-ws-carve')
  await carveBar.locator('[data-carve-kind="dungeon"]').click()
  const subToggle = carveBar.locator('[data-carve-subterranean]')
  await subToggle.click()
  await expect(subToggle).toHaveAttribute('aria-pressed', 'true')

  // Carve a dungeon chamber using rectangle mode.
  await carveBar.getByRole('button', { name: '矩形', exact: true }).click()
  await dragStroke(page, [[5, 5], [14, 12]])
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')

  // Switch to 物品棋子 -> 沿线刷 and brush a row of fences in one drag.
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '物品棋子', exact: true }).click()
  await contextBar(page).getByRole('button', { name: '沿线刷', exact: true }).click()
  await expect(contextBar(page).locator('.sw-ws-linear-prop')).toBeVisible()

  await dragStroke(page, [[17, 6], [25, 6], [25, 14]])
  await expect.poll(async () => {
    const text = await page.locator('.sw-map-counts').innerText()
    const match = text.match(/物件\s+(\d+)/)
    return match ? Number(match[1]) : 0
  }).toBeGreaterThanOrEqual(4)

  const world = await currentWorld(page)
  expect(world.floors[0].subterraneanBackdrop).toBe(true)
  expect(world.rooms[0].carveKind).toBe('dungeon')
  expect(world.walls.some(wall => wall.style === 'dungeon-stone')).toBe(true)
  expect(world.props.length).toBeGreaterThanOrEqual(4)

  // Single-step undo removes the entire brushed fence line at once.
  await page.keyboard.press('Control+z')
  await expect(page.locator('.sw-map-counts')).toContainText('物件 0')

  expect(errors).toEqual([])
})
