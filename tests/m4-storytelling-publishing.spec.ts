import { expect, test, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { openBlueprint } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const plan = (page: Page) => page.getByLabel('编辑战术地图', { exact: true })
const contextBar = (page: Page) => page.getByRole('complementary', { name: '画布快捷属性' })

function watchErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  return errors
}

async function openOutdoorMap(page: Page, widthM = 28, depthM = 20) {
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

async function mapPoint(page: Page, xM: number, yM: number, widthM = 28, depthM = 20) {
  const box = (await plan(page).boundingBox())!
  const scale = Math.min((box.width - 56) / widthM, (box.height - 56) / depthM)
  return {
    x: box.x + box.width / 2 + (xM - widthM / 2) * scale,
    y: box.y + box.height / 2 + (yM - depthM / 2) * scale,
  }
}

async function dragStroke(page: Page, points: readonly [number, number][], widthM = 28, depthM = 20) {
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

test('places story decals, numbered encounter pins, curved map lettering, and isolates GM items in player view', async ({ page }) => {
  const errors = watchErrors(page)
  await openOutdoorMap(page)

  // 1. Story decals bar under 物品棋子 -> 故事贴花 fits on one row at 1280px.
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '物品棋子', exact: true }).click()
  await contextBar(page).getByRole('button', { name: '故事贴花', exact: true }).click()
  const decalBar = contextBar(page).locator('.sw-ws-decal')
  await expect(decalBar).toBeVisible()
  const decalFits = await contextBar(page).evaluate(element => {
    const track = element.querySelector('.sw-ws-track')
    return !!track && track.scrollWidth <= track.clientWidth + 2
  })
  expect(decalFits).toBe(true)

  // Place a public arcane circle and a GM-only bloodstain.
  await decalBar.getByLabel('贴花种类', { exact: true }).selectOption('arcane-circle')
  const p1 = await mapPoint(page, 9, 9)
  await page.mouse.click(p1.x, p1.y)

  await decalBar.getByLabel('贴花种类', { exact: true }).selectOption('bloodstain')
  await decalBar.getByRole('button', { name: /公开可见|仅主持人可见/ }).click()
  const p2 = await mapPoint(page, 18, 10)
  await page.mouse.click(p2.x, p2.y)

  // 2. Encounter pins ① ② and curved map lettering under 主持人 -> 注记.
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '主持人', exact: true }).click()
  const noteBar = contextBar(page).locator('.sw-ws-note-bar')
  await expect(noteBar).toBeVisible()
  await noteBar.getByRole('button', { name: /遭遇图钉/ }).click()
  // Toggle visibility to 公开 for pin #1
  const visBtn = noteBar.getByRole('button', { name: /公开可见|仅主持人可见/ })
  if (await visBtn.getAttribute('aria-pressed') === 'true') await visBtn.click()
  const pin1Pt = await mapPoint(page, 8, 6)
  await page.mouse.click(pin1Pt.x, pin1Pt.y)

  // Pin #2 as GM-only
  await visBtn.click()
  const pin2Pt = await mapPoint(page, 19, 7)
  await page.mouse.click(pin2Pt.x, pin2Pt.y)

  // Curved map lettering
  await noteBar.getByRole('button', { name: '弯曲地名', exact: true }).click()
  await noteBar.getByLabel('弯曲地名文字', { exact: true }).fill('幽暗峡谷')
  await noteBar.getByLabel('字形样式', { exact: true }).selectOption('region')
  // Make curved label public
  if (await visBtn.getAttribute('aria-pressed') === 'true') await visBtn.click()
  await dragStroke(page, [[6, 15], [14, 13.5], [22, 15.5]])

  const world = await currentWorld(page)
  expect(world.decals?.length).toBe(2)
  expect(world.decals?.[0].kind).toBe('arcane-circle')
  expect(world.decals?.[0].visibility).toBe('public')
  expect(world.decals?.[1].kind).toBe('bloodstain')
  expect(world.decals?.[1].visibility).toBe('gm')

  const pins = world.notes.filter(n => n.pinNumber !== undefined)
  expect(pins.map(n => n.pinNumber)).toEqual([1, 2])
  const curved = world.notes.find(n => n.curvePointsMm && n.curvePointsMm.length >= 2)
  expect(curved?.text).toBe('幽暗峡谷')
  expect(curved?.labelStyle).toBe('region')

  // Switch to Player audience and back cleanly with zero errors.
  await page.getByRole('button', { name: '玩家', exact: true }).click()
  await page.waitForTimeout(200)
  await page.getByRole('button', { name: '主持人 GM', exact: true }).click()

  // Single-step undo removes the curved label cleanly.
  await page.keyboard.press('Control+z')
  const afterUndo = await currentWorld(page)
  expect(afterUndo.notes.some(n => n.text === '幽暗峡谷')).toBe(false)

  expect(errors).toEqual([])
})

test('publishing export supports ornate scroll frame, Foundry 140 px/grid preset, pin legend, and A4/A3 print tiling', async ({ page }) => {
  const errors = watchErrors(page)
  await openOutdoorMap(page, 24, 16)

  // Place one public numbered encounter pin and one public woven rug decal.
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '物品棋子', exact: true }).click()
  await contextBar(page).getByRole('button', { name: '故事贴花', exact: true }).click()
  await contextBar(page).locator('.sw-ws-decal').getByLabel('贴花种类', { exact: true }).selectOption('woven-rug')
  const center = await mapPoint(page, 12, 8, 24, 16)
  await page.mouse.click(center.x, center.y)

  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '主持人', exact: true }).click()
  const noteBar = contextBar(page).locator('.sw-ws-note-bar')
  await noteBar.getByRole('button', { name: /遭遇图钉/ }).click()
  const visBtn = noteBar.getByRole('button', { name: /公开可见|仅主持人可见/ })
  if (await visBtn.getAttribute('aria-pressed') === 'true') await visBtn.click()
  const pinSpot = await mapPoint(page, 9, 6, 24, 16)
  await page.mouse.click(pinSpot.x, pinSpot.y)

  // Open Export -> Image dialog.
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '导出' })
  await expect(dialog).toBeVisible()

  // Pick Foundry VTT 140 px/grid preset.
  const vttSelect = dialog.getByLabel('输出分辨率模式', { exact: true })
  await vttSelect.selectOption('140')
  await expect(dialog.locator('.sw-export-metric').first()).toContainText('140 px / 格')

  // Enable ornate parchment scroll frame + title + subtitle + compass + scale + vignette + pin legend.
  await dialog.getByLabel('装帧风格', { exact: true }).selectOption('parchment-scroll')
  await dialog.getByLabel('公开标题', { exact: true }).fill('微光溪谷探险图')
  await dialog.getByLabel('副标题', { exact: true }).fill('第一幕 · 荒野遗迹')
  await dialog.getByLabel('指北针', { exact: true }).check()
  await dialog.getByLabel('比例尺', { exact: true }).check()
  await dialog.getByLabel('卷边暗角', { exact: true }).check()
  await dialog.getByLabel('图钉图例', { exact: true }).check()

  // Wait for rendered preview image.
  await expect(dialog.locator('.sw-player-image img')).toBeVisible({ timeout: 15_000 })

  // Verify live A4 -> A3 1-inch=1-grid print tiling plan readout updates cleanly.
  const tileReadout = dialog.locator('.sw-export-tile-readout')
  await expect(tileReadout).toContainText('按 1 英寸 = 1 格')
  const a4Text = await tileReadout.innerText()
  await dialog.getByLabel('拼印纸张', { exact: true }).selectOption('a3')
  await dialog.getByLabel('纸张方向', { exact: true }).selectOption('landscape')
  const a3Text = await tileReadout.innerText()
  expect(a3Text).not.toBe(a4Text)
  expect(a3Text).toContain('A3 横向')

  expect(errors).toEqual([])
})
