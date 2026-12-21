import { expect, test, type Locator, type Page } from '@playwright/test'
import { isSimplePolygonMm, type PointMm, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { allowLongThreeSequence, chooseMapTool, createBlankMap, expectThreeReady, openBlueprint, openStudioPanel, useSidebarLayout } from './home-actions'

useSidebarLayout()

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const handle = (page: Page, id: string, perspective = '2d') =>
  page.locator(`.sw-viewport-${perspective} [data-handle="${id}"]`)

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText()) as WorldDocumentV2
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return data
}

function reportScreenshot(page: Page, file: string) {
  const output = process.env.SCENEWEAVE_PERSPECTIVE_SHOTS
  return output ? page.screenshot({ path: output + '/' + file + '.png' }) : Promise.resolve()
}

async function drag(page: Page, target: Locator, dx: number, dy: number, title: RegExp) {
  await expect(target).toBeVisible()
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 5 })
  const hud = target.locator('..').locator('.sw-handle-value')
  await expect(hud).toHaveText(title)
  await page.mouse.up()
  await expect(hud).toHaveCount(0)
}

function average(points: PointMm[]) {
  return points.reduce((sum, point) => ({ x: sum.x + point.x / points.length, y: sum.y + point.y / points.length }), { x: 0, y: 0 })
}

test('two 3D ground clicks create one round tower and room geometry reverts in one undo', async ({ page }) => {
  allowLongThreeSequence(page, 4)
  await page.goto('./')
  await createBlankMap(page)
  await chooseMapTool(page, '房间')
  await button(page, '圆塔').click()
  await button(page, '3D 沙盘').click()
  await expectThreeReady(page)
  const target = page.locator('.sw-viewport-3d .sw-three-host canvas')
  const box = (await target.boundingBox())!
  await target.click({ position: { x: box.width * .47, y: box.height * .55 } })
  await expect(page.locator('.sw-map-counts')).toContainText('房间 0')
  await target.click({ position: { x: box.width * .59, y: box.height * .56 } })
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
  const created = await blueprint(page)
  const room = created.rooms[0]
  expect(room.footprintKind).toBe('circle')
  expect(room.tower?.radiusMm).toBeGreaterThan(800)
  expect(room.polygonMm.length).toBe(room.tower?.segments ?? 16)
  expect(created.walls.filter(wall => wall.roomIds.includes(room.id)).length).toBe(room.polygonMm.length)
  await chooseMapTool(page, '选择')
  await expect(handle(page, 'radius', '3d')).toBeVisible()
  await reportScreenshot(page, '3d-two-click-tower')
  await button(page, '撤销').click()
  expect((await blueprint(page)).rooms).toEqual([])
  await button(page, '重做').click()
  const restored = await blueprint(page)
  expect(restored.rooms).toEqual(created.rooms)
  expect(restored.walls).toEqual(created.walls)
})

test('a concave plan can rotate at a low angle and stretch a single edge from overhead', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 982 })
  allowLongThreeSequence(page, 5)
  await page.goto('./')
  await createBlankMap(page)
  await chooseMapTool(page, '房间')
  await button(page, '多边形').click()
  const canvas = page.getByLabel('编辑战术地图')
  const box = (await canvas.boundingBox())!
  const px = (u: number, v: number) => ({ x: box.width * u, y: box.height * v })
  for (const p of [[.37, .40], [.56, .40], [.56, .49], [.49, .49], [.49, .59], [.37, .59]]) {
    await canvas.click({ position: px(p[0], p[1]) })
  }
  await button(page, '完成绘制').click()
  const initial = await blueprint(page)
  expect(initial.rooms[0].polygonMm.length).toBe(6)
  await chooseMapTool(page, '选择')
  await expect(handle(page, 'rotate')).toBeVisible()
  await button(page, '联动分屏').click()
  await expectThreeReady(page)
  await openStudioPanel(page, '场景')
  const camera = page.getByRole('group', { name: '3D 镜头预设' })
  await camera.getByRole('button', { name: '街道低角' }).click()
  await expect(camera.getByRole('button', { name: '街道低角' })).toHaveAttribute('aria-pressed', 'true')
  await button(page, '带顶').click()
  await button(page, '聚焦 F').click()
  const viewport = page.locator('.sw-viewport-3d .sw-three-host canvas')
  const viewportBox = (await viewport.boundingBox())!
  await page.mouse.move(viewportBox.x + viewportBox.width * .44, viewportBox.y + viewportBox.height * .86)
  for (let i = 0; i < 12 && !await handle(page, 'rotate', '3d').isVisible(); i++) {
    await page.mouse.wheel(0, 120)
  }
  await page.keyboard.down('Alt')
  await drag(page, handle(page, 'rotate', '3d'), -34, 47, /^旋转 -?[1-9]/)
  await page.keyboard.up('Alt')
  const rotated = await blueprint(page)
  expect(rotated.rooms[0].polygonMm).not.toEqual(initial.rooms[0].polygonMm)
  expect(isSimplePolygonMm(rotated.rooms[0].polygonMm)).toBe(true)
  expect(rotated.walls.every(wall => wall.roomIds.includes(initial.rooms[0].id))).toBe(true)
  await reportScreenshot(page, 'split-concave-low-angle')

  await camera.getByRole('button', { name: '战棋俯视' }).click()
  await expect(camera.getByRole('button', { name: '战棋俯视' })).toHaveAttribute('aria-pressed', 'true')
  const edge = handle(page, 'edge-0', '3d')
  const angle = await edge.locator('svg').evaluate(svg => {
    const angle = (svg as SVGElement).style.transform.match(/rotate\(([-\d.]+)deg\)/)?.[1]
    return Number(angle ?? 0) * Math.PI / 180
  })
  await drag(page, edge, Math.round(19 * Math.cos(angle)), Math.round(19 * Math.sin(angle)), /外扩 (?:[1-9]|0\.[1-9])/)
  const stretched = await blueprint(page)
  expect(stretched.rooms[0].polygonMm).not.toEqual(rotated.rooms[0].polygonMm)
  expect(stretched.rooms[0].polygonMm.slice(2)).toEqual(rotated.rooms[0].polygonMm.slice(2))
  expect(isSimplePolygonMm(stretched.rooms[0].polygonMm)).toBe(true)
  await reportScreenshot(page, 'split-concave-overhead')
  await button(page, '撤销').click()
  expect((await blueprint(page)).rooms).toEqual(rotated.rooms)
  await button(page, '撤销').click()
  expect((await blueprint(page)).rooms).toEqual(initial.rooms)
})

test('selection transfers between rooms, category locks hide handles and a group flip undoes together', async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page)
  await chooseMapTool(page, '房间')
  const canvas = page.getByLabel('编辑战术地图')
  const box = (await canvas.boundingBox())!
  const at = (x: number, y: number) => ({ x: box.x + x * box.width, y: box.y + y * box.height })
  for (const [x1, y1, x2, y2] of [[.24, .38, .40, .58], [.57, .40, .75, .62]]) {
    const a = at(x1, y1), b = at(x2, y2)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 5 })
    await page.mouse.up()
  }
  await expect(page.locator('.sw-map-counts')).toContainText('房间 2')
  const initial = await blueprint(page)
  await chooseMapTool(page, '选择')
  const first = at(.31, .47), second = at(.65, .52)
  await page.mouse.click(first.x, first.y)
  const left = (await handle(page, 'height').boundingBox())!.x
  await page.mouse.click(second.x, second.y)
  await expect.poll(async () => (await handle(page, 'height').boundingBox())?.x ?? 0).toBeGreaterThan(left + 20)
  await button(page, '图层').click()
  const lock = page.getByRole('button', { name: /^锁定.*房间.*分类$/ })
  await lock.click()
  await expect(handle(page, 'height')).toHaveCount(0)
  expect((await blueprint(page)).rooms).toEqual(initial.rooms)
  await page.getByRole('button', { name: /^解锁.*房间.*分类$/ }).click()
  await expect(handle(page, 'height')).toBeVisible()
  await page.keyboard.down('Shift')
  await page.mouse.click(first.x, first.y)
  await page.keyboard.up('Shift')
  await expect(handle(page, 'scale')).toBeVisible()
  await expect(handle(page, 'height')).toHaveCount(0)
  await handle(page, 'flip-x').click()
  const flipped = await blueprint(page)
  expect(average(flipped.rooms[0].polygonMm).x).toBeGreaterThan(average(flipped.rooms[1].polygonMm).x)
  expect(flipped.buildings.every(building => building.profile?.mirroredX === true)).toBe(true)
  await reportScreenshot(page, 'group-flip')
  await button(page, '撤销').click()
  const restored = await blueprint(page)
  expect(restored.rooms).toEqual(initial.rooms)
  expect(restored.buildings).toEqual(initial.buildings)
  expect(restored.walls).toEqual(initial.walls)
})
