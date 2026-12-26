import { readFile } from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  addRoomWithSharedWalls, createBlankWorld, type PointMm, type TerrainAreaV2, type WorldDocumentV2,
} from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { chooseMapTool, expectThreeReady, openBlueprint, useSidebarLayout } from './home-actions'

useSidebarLayout()

type MapPoint = readonly [number, number]
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const plan = (page: Page) => page.getByLabel('编辑战术地图', { exact: true })
const context = (page: Page) => page.getByRole('complementary', { name: '画布快捷属性', exact: true })
const operation = (page: Page, mode: string) => page.locator(`[data-district-action="${mode}"]`)
const stage = (page: Page) => context(page).locator('[data-district-mode]')
const confirm = (page: Page) => stage(page).locator('[data-district-confirm]')
const status = (page: Page) => stage(page).getByRole('status')
const rect = (x: number, y: number, w: number, h: number): PointMm[] =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]

async function currentWorld(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图', exact: true })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await button(dialog, '关闭').click()
  return doc
}

async function screenPoint(page: Page, [x, y]: MapPoint, width: number, height: number) {
  const bounds = await plan(page).boundingBox()
  if (!bounds) throw new Error('找不到 2D 画布')
  const padding = Math.min(28, bounds.width * 0.12, bounds.height * 0.12)
  const scale = Math.min(260, (bounds.width - 2 * padding) / width, (bounds.height - 2 * padding) / height)
  return { x: bounds.x + bounds.width / 2 + (x - width / 2) * scale, y: bounds.y + bounds.height / 2 + (y - height / 2) * scale }
}

async function stroke(page: Page, points: readonly MapPoint[], width: number, height: number) {
  const screen = await Promise.all(points.map(point => screenPoint(page, point, width, height)))
  const [start, ...rest] = screen
  await expect.poll(() => plan(page).evaluate((canvas, p) => document.elementFromPoint(p.x, p.y) === canvas, start)).toBe(true)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  for (const point of rest) await page.mouse.move(point.x, point.y, { steps: 4 })
  await page.mouse.up()
}

async function focusDistrict(page: Page, point: MapPoint) {
  await chooseMapTool(page, '选择')
  await button(page, '适应画布').click()
  const p = await screenPoint(page, point, 48, 36)
  await page.mouse.click(p.x, p.y)
  await expect(operation(page, 'split')).toBeVisible()
}

async function expectModeHints(page: Page, mode: string) {
  await expect(page.locator('.sw-ws-hint .sw-hint-keys')).toContainText(mode)
  await expect(page.locator('.sw-ws-hint .sw-hint-touch')).toContainText(mode)
}

async function expectInsertLayout(page: Page, maxHeight: number) {
  const card = context(page)
  await expect(button(card, '全部设置')).toHaveCount(0)
  await expect(card).toBeInViewport({ ratio: 1 })
  await expect.poll(() => card.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const controls = Array.from(element.querySelectorAll('button, input, select'))
    return controls.filter(control => {
      const { left, right, top, bottom, width } = control.getBoundingClientRect()
      return width && (left < bounds.left || right > bounds.right || top < bounds.top || bottom > bounds.bottom)
    }).map(control => control.getAttribute('aria-label') ?? control.textContent)
  })).toEqual([])
  const box = (await card.boundingBox())!
  expect(box.height).toBeLessThanOrEqual(maxHeight)
  return box
}

async function launchInsert(page: Page) {
  const tools = page.getByRole('navigation', { name: '绘图工具' })
  await button(tools, '分区填充').click()
  if (!(await operation(page, 'insert').isVisible())) await button(context(page), '取消').click()
  await operation(page, 'insert').click()
  await expect(stage(page)).toHaveAttribute('data-district-mode', 'insert')
}

test('活分区切分、合并、划转与局部填充画笔保留世界历史', async ({ page }) => {
  test.slow()
  await page.goto('./')
  await button(page, '新建地图').click()
  const setup = page.getByRole('dialog', { name: '新建地图', exact: true })
  await button(setup, '空白地图').click()
  await setup.getByLabel('场景').selectOption('outdoor')
  await setup.getByLabel('宽度（米）').fill('48')
  await setup.getByLabel('深度（米）').fill('36')
  await button(setup, '创建地图').click()
  await button(page, '适应画布').click()
  await button(page.getByRole('navigation', { name: '绘图工具' }), '分区填充').click()
  await button(context(page), '森林').click()
  await stroke(page, [[12, 9], [36, 27]], 48, 36)
  const planted = await currentWorld(page)
  expect(planted.districts).toHaveLength(1)
  expect(planted.props.length).toBeGreaterThan(1)

  await focusDistrict(page, [12.1, 9.1])
  await operation(page, 'split').click()
  await expectModeHints(page, '切分')
  await button(stage(page), '手绘曲线').click()
  await stroke(page, [[10, 17], [15, 17], [20, 19], [27, 19.5], [33, 18], [38, 18]], 48, 36)
  await expect(confirm(page)).toBeEnabled()
  await page.screenshot({ path: 'work/review-shots/m3-curve-split.png' })
  await expect(page.locator('.sw-ws-hint .sw-hint-keys')).toContainText('Enter 确认')
  await page.keyboard.press('Enter')
  await expect(stage(page)).toHaveCount(0)
  const split = await currentWorld(page)
  expect(split.districts).toHaveLength(2)
  expect(split.props).toEqual(expect.arrayContaining(planted.props))
  expect(split.props).toHaveLength(planted.props.length)
  await button(page, '撤销').click()
  expect(await currentWorld(page)).toEqual(planted)
  await button(page, '重做').click()
  expect(await currentWorld(page)).toEqual(split)

  await focusDistrict(page, [12.1, 9.1])
  await operation(page, 'merge').click()
  await expectModeHints(page, '合并')
  await stroke(page, [[12.2, 26.8]], 48, 36)
  await expect(confirm(page)).toBeEnabled()
  await page.screenshot({ path: 'work/review-shots/m3-merge.png' })
  await confirm(page).click()
  const merged = await currentWorld(page)
  expect(merged.districts).toHaveLength(1)
  expect(merged.props).toEqual(expect.arrayContaining(planted.props))
  await button(page, '撤销').click()
  expect(await currentWorld(page)).toEqual(split)

  await focusDistrict(page, [12.1, 9.1])
  await operation(page, 'transfer').click()
  await expectModeHints(page, '划转')
  await stroke(page, [[12.2, 26.8]], 48, 36)
  await stroke(page, [[15, 15], [18, 15], [18, 20], [15, 20], [15, 15]], 48, 36)
  await expect(confirm(page)).toBeEnabled()
  await page.screenshot({ path: 'work/review-shots/m3-lasso-transfer.png' })
  await confirm(page).click()
  const transferred = await currentWorld(page)
  expect(transferred.districts).toHaveLength(2)
  expect(transferred.terrainAreas).not.toEqual(split.terrainAreas)
  expect(transferred.props).toEqual(expect.arrayContaining(planted.props))
  await button(page, '撤销').click()
  expect(await currentWorld(page)).toEqual(split)

  const ground = split.terrainAreas.find(area => split.districts?.some(d => area.id === d.areaId) &&
    area.polygonMm.some(p => p.x === 12000 && p.y === 9000))
  const district = split.districts?.find(d => d.areaId === ground?.id)
  const member = split.props.find(prop => district?.members.some(item => item.entityId === prop.id))
  expect(member).toBeDefined()
  const { x, y } = member!.positionMm
  const spot: MapPoint = [x / 1000, y / 1000]
  await focusDistrict(page, [12.1, 9.1])
  await operation(page, 'erase').click()
  await expectModeHints(page, '擦除画笔')
  const brushScreen = await screenPoint(page, spot, 48, 36)
  await page.mouse.move(brushScreen.x, brushScreen.y)
  await plan(page).evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.screenshot({ path: 'work/review-shots/m3-erase-brush.png' })
  await stroke(page, [spot], 48, 36)
  await button(stage(page), '结束画笔').click()
  const erased = await currentWorld(page)
  expect(erased.props.some(prop => prop.id === member!.id)).toBe(false)
  await focusDistrict(page, [12.1, 9.1])
  await operation(page, 'restore').click()
  await expectModeHints(page, '恢复画笔')
  await page.mouse.move(brushScreen.x, brushScreen.y)
  await plan(page).evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.screenshot({ path: 'work/review-shots/m3-restore-brush.png' })
  await stroke(page, [spot], 48, 36)
  await button(stage(page), '结束画笔').click()
  const restored = await currentWorld(page)
  expect(restored.props.some(prop => prop.positionMm.x === x && prop.positionMm.y === y)).toBe(true)
  await button(page, '撤销').click()
  expect(await currentWorld(page)).toEqual(erased)
})

function neighbourhood(conflict = false): WorldDocumentV2 {
  let doc = createBlankWorld({ name: '四邻街坊', theme: 'outdoor', widthMm: 24000, heightMm: 16000 })
  const floorId = doc.floors[0].id
  const ground = (id: string, x: number, y: number, material: TerrainAreaV2['material']): TerrainAreaV2 =>
    ({ id, floorId, polygonMm: rect(x, y, 12000, 8000), kind: 'ground', elevationMm: 0, priority: 1, material, visibility: 'public' })
  doc.terrainAreas = [
    ground('A', 0, 0, 'ground-gravel'), ground('B', 12000, 0, 'ground-moss'),
    ground('C', 0, 8000, 'ground-gravel'), ground('D', 12000, 8000, 'ground-moss'),
  ]
  doc.paths.push({
    id: 'east-road', floorId, kind: 'road', centerlineMm: [{ x: 18000, y: 1000 }, { x: 18000, y: 14500 }],
    widthMm: 1000, elevationMm: 0, material: 'path-cobble', visibility: 'public',
  })
  for (const [name, x, y] of [['A', 2500, 2200], ['B', 14000, 2200], ['C', 2500, 9600], ['D', 14000, 9600]] as const) {
    doc = addRoomWithSharedWalls(doc, { floorId, polygonMm: rect(x, y, 2000, 2200), name }).doc
  }
  doc.notes.push({ id: 'gm-trace', floorId, positionMm: { x: 20500, y: 5050 }, visibility: 'gm', kind: 'clue', text: '主持人专用剪拼标记' })
  if (conflict) doc.terrainAreas.push({
    id: 'crossing-water', floorId, kind: 'water', polygonMm: rect(11500, 6100, 4200, 3700), material: 'water-stream',
    elevationMm: -400, priority: 2, visibility: 'public',
  })
  return doc
}

async function openNeighbourhood(page: Page, doc: WorldDocumentV2) {
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: '四邻街坊.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(doc)),
  })
  await expect(plan(page)).toBeVisible()
  await button(page, '适应画布').click()
}

async function drawEasternCut(page: Page) {
  await button(stage(page), '框选条带').click()
  await stroke(page, [[12, 0], [24, 16]], 24, 16)
  await button(stage(page), '直线').click()
  await stroke(page, [[12, 8], [24, 8]], 24, 16)
}

test('24 × 16 米右列推开保留左列，2D 与 3D 同步预览且单步撤销', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await openNeighbourhood(page, neighbourhood())
  const before = await currentWorld(page)
  const playerCanvas = page.getByLabel('玩家战术地图', { exact: true })
  await button(page, '玩家').click()
  await expect(playerCanvas).toBeVisible()
  await button(page, '适应画布').click()
  const originalPlayerFrame = await playerCanvas.screenshot()
  await button(page, '主持人 GM').click()
  await button(page, '适应画布').click()

  await launchInsert(page)
  await drawEasternCut(page)
  await stage(page).getByLabel('拉开距离（米）', { exact: true }).fill('3')
  await expect(status(page)).toHaveText(/新空腔 36 ㎡ · 扩图 72 ㎡ · 端口 [1-9]\d* 个/)
  await button(page, '玩家').click()
  await expect(playerCanvas).toBeVisible()
  await button(page, '适应画布').click()
  await expect.poll(async () => (await playerCanvas.screenshot()).equals(originalPlayerFrame)).toBe(true)
  await expect(stage(page)).toHaveCount(0)
  await button(page, '主持人 GM').click()
  expect(await currentWorld(page)).toEqual(before)
  await button(page, '适应画布').click()

  await launchInsert(page)
  await drawEasternCut(page)
  await stage(page).getByLabel('推挤方式').selectOption('push-positive')
  await stage(page).getByLabel('拉开距离（米）', { exact: true }).fill('4')
  await expect(confirm(page)).toBeEnabled()
  await expect(status(page)).toHaveText(/新空腔 48 ㎡ · 扩图 96 ㎡ · 端口 [1-9]\d* 个/)
  await expectModeHints(page, '弹性插块')
  await stage(page).getByLabel('拉开距离（米）', { exact: true }).press('Enter')
  await expect(confirm(page)).toBeEnabled()
  await button(page, '分屏').click()
  await expectThreeReady(page)
  const three = page.locator('.sw-three-host canvas')
  const fourMetres = await three.screenshot()
  await stage(page).getByLabel('拉开距离滑块').focus()
  await page.keyboard.press('ArrowRight')
  await expect(status(page)).toContainText('新空腔 49.2 ㎡')
  await expect.poll(async () => (await three.screenshot()).equals(fourMetres)).toBe(false)
  await stage(page).getByLabel('拉开距离（米）', { exact: true }).fill('4')
  await expect(status(page)).toContainText('新空腔 48 ㎡')
  await button(page.getByRole('group', { name: '工作区布局', exact: true }), '悬浮').click()
  const properties = button(page, '属性')
  if (await properties.getAttribute('aria-expanded') === 'true') await properties.click()
  await button(page, '适应画布').click()
  await expectThreeReady(page)

  await expect(button(stage(page), '更多参数')).toBeHidden()
  await expect(stage(page).getByLabel('推挤方式')).toBeVisible()
  await expect(stage(page).getByLabel('新空腔填充')).toBeVisible()
  const floatingBox = await expectInsertLayout(page, 100)
  const expandedCorner = await screenPoint(page, [24, 20], 24, 20)
  expect(floatingBox.y - expandedCorner.y).toBeGreaterThanOrEqual(8)
  await page.screenshot({ path: 'work/review-shots/m4-right-strip-split-view.png' })
  await confirm(page).click()
  await button(page, '2D 平面').click()
  const after = await currentWorld(page)
  expect(after.floors[0].boundsMm).toEqual({ x: 0, y: 0, width: 24000, height: 20000 })
  for (const name of ['A', 'B', 'C', 'D']) {
    const original = before.rooms.find(r => r.name === name)
    expect(original).toBeDefined()
    const actual = after.rooms.find(r => r.id === original!.id)
    expect(actual?.polygonMm).toEqual(original!.polygonMm.map(({ x, y }) => ({ x, y: y + (name === 'D' ? 4000 : 0) })))
  }
  expect(after.terrainAreas.filter(area => area.id === 'A' || area.id === 'C')).toEqual(before.terrainAreas.filter(area => area.id === 'A' || area.id === 'C'))
  expect(after.paths.find(path => path.id === 'east-road')?.centerlineMm.at(-1)).toEqual({ x: 18000, y: 18500 })
  await button(page, '撤销').click()
  expect(await currentWorld(page)).toEqual(before)
})

test('剪切边的水域冲突在两种布局与界面外观中可见，玩家视角清除草稿', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await openNeighbourhood(page, neighbourhood(true))
  const before = await currentWorld(page)
  await button(page.getByRole('navigation', { name: '绘图工具' }), '分区填充').click()
  const panel = page.getByRole('complementary', { name: '工具设置', exact: true })
  await expect(panel).toContainText('结构嫁接')
  await button(panel, '弹性插块').click()
  await expectModeHints(page, '弹性插块')
  await drawEasternCut(page)
  await expect(status(page)).toContainText('水域')
  await expect(confirm(page)).toBeDisabled()
  await expect(page.locator('.sw-ws-hint .sw-hint-keys')).not.toContainText('Enter')
  await page.keyboard.press('Enter')
  await expect(status(page)).toContainText('水域')
  const theme = button(page, '切换界面外观')
  if (await theme.getAttribute('title') === '切换到深色') await theme.click()
  await expect(theme).toHaveAttribute('title', '切换到浅色')

  const sidebarBox = await expectInsertLayout(page, 140)
  const rail = (await page.locator('[data-viewport-rail]').boundingBox())!
  expect(rail.x - sidebarBox.x - sidebarBox.width).toBeGreaterThanOrEqual(16)
  await page.screenshot({ path: 'work/review-shots/m4-conflict-dark-sidebar.png' })

  await button(page.getByRole('group', { name: '工作区布局', exact: true }), '悬浮').click()
  await theme.click()
  await expect(theme).toHaveAttribute('title', '切换到深色')
  await expect(status(page)).toContainText('水域')
  await expectInsertLayout(page, 100)
  await page.screenshot({ path: 'work/review-shots/m4-conflict-light-floating.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(button(stage(page), '更多参数')).toHaveAttribute('aria-expanded', 'false')

  await button(page, '玩家').click()
  await expect(page.getByLabel('玩家战术地图', { exact: true })).toBeVisible()
  await expect(page.locator('[data-district-mode], [data-district-action]')).toHaveCount(0)
  await expect(context(page)).toHaveText('玩家视图 · 只读')
  await expect(page.getByText('主持人专用剪拼标记')).toHaveCount(0)
  await button(page, '主持人 GM').click()
  await page.setViewportSize({ width: 1512, height: 982 })
  await expect(page.locator('[data-district-mode]')).toHaveCount(0)
  await launchInsert(page)
  await page.keyboard.press('Escape')
  await expect(stage(page)).toHaveCount(0)

  expect(await currentWorld(page)).toEqual(before)
})

test.describe('插块触屏操作', () => {
  test.use({ hasTouch: true })

  test('390 × 844 点按展开和收起参数，保留草稿和填充值', async ({ page }) => {
    await openNeighbourhood(page, neighbourhood(true))
    await launchInsert(page)
    await drawEasternCut(page)
    await button(page.getByRole('group', { name: '工作区布局', exact: true }), '悬浮').tap()
    const theme = button(page, '切换界面外观')
    if (await theme.getAttribute('title') === '切换到浅色') await theme.tap()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(status(page)).toContainText('水域')
    await expect(page.locator('.sw-ws-hint .sw-hint-touch')).toBeVisible()
    await expect(page.locator('.sw-ws-hint .sw-hint-touch')).toContainText('点「取消」')
    await button(page, '展开视口控制').tap()
    await button(page, '适应画布').tap()
    await button(page, '收起视口控制').tap()
    const more = button(stage(page), '更多参数')
    const push = stage(page).getByLabel('推挤方式')
    const fill = stage(page).getByLabel('新空腔填充')
    const seed = stage(page).getByLabel('插块种子')
    const density = stage(page).getByLabel('填充密度')
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(stage(page).getByLabel('拉开距离滑块')).toBeVisible()
    for (const control of [push, fill, seed, density]) await expect(control).toBeHidden()
    await expect.poll(() => page.locator('.sw-ws-top > div').evaluateAll(rows =>
      rows.every(row => row.scrollWidth <= row.clientWidth + 1))).toBe(true)
    const captureMobile = async (suffix = '') => {
      // Chromium's native tap highlight briefly covers the touched control after tap() resolves.
      await page.waitForTimeout(350)
      await page.screenshot({ path: `work/review-shots/m4-conflict-light-mobile${suffix}.png` })
    }
    await expectInsertLayout(page, 190)
    await captureMobile()

    await more.tap()
    await expect(more).toHaveAttribute('aria-expanded', 'true')
    for (const control of [push, fill, seed, density]) await expect(control).toBeInViewport({ ratio: 1 })
    const expandedBox = await expectInsertLayout(page, 270)
    const bottom = await screenPoint(page, [24, 16], 24, 16)
    expect(expandedBox.y).toBeGreaterThan(bottom.y)
    await captureMobile('-expanded')
    await seed.fill('42')
    await more.tap()
    await expect(seed).toBeHidden()
    await more.tap()
    await expect(seed).toHaveValue('42')
    await page.setViewportSize({ width: 320, height: 568 })
    await expectInsertLayout(page, 285)
    await expect(seed).toHaveValue('42')
    await button(stage(page), '取消').tap()
    await expect(stage(page)).toHaveCount(0)
  })
})

test('住宅区结构嫁接整体搬迁房间、共属墙门与家具并支持单步撤销重做', async ({ page }) => {
  test.slow()
  const base = createBlankWorld({ name: '住宅区嫁接验收', theme: 'outdoor', widthMm: 48000, heightMm: 36000 })
  const floorId = base.floors[0].id
  for (const [id, x] of [['source-quarter', 0], ['receiver-quarter', 16000]] as const) {
    base.terrainAreas.push({
      id, floorId, kind: 'ground', polygonMm: rect(x, 0, 10000, 10000), material: 'ground-moss',
      elevationMm: 0, priority: 2, visibility: 'public',
    })
  }
  const { doc, roomId } = addRoomWithSharedWalls(base, {
    floorId, polygonMm: rect(6500, 2500, 2500, 4000), name: '待搬住宅',
  })
  doc.districts = [
    { areaId: 'source-quarter', floorId, kind: 'village', seed: 12, density: 0, side: 'both', anchorMm: { x: 2000, y: 2000 },
      members: [{ slot: 'home:left:0', kind: 'room', entityId: roomId, pinned: true }] },
    { areaId: 'receiver-quarter', floorId, kind: 'village', seed: 18, density: 0, side: 'both', anchorMm: { x: 20000, y: 2000 }, members: [] },
  ]
  const doorWall = doc.walls.find(wall => wall.roomIds.includes(roomId))!
  doorWall.openings.push({
    id: 'graft-door', wallId: doorWall.id, kind: 'door', centerOffsetMm: 1200, widthMm: 850, heightMm: 2050,
    sillMm: 0, state: 'closed', locked: false, secret: false, revealed: true,
  })
  doc.props.push({
    id: 'graft-stool', roomId, floorId, category: 'stool', positionMm: { x: 7500, y: 4000 }, name: '木凳',
    sizeMm: { width: 360, depth: 380, height: 500 }, elevationMm: 0, rotationDeg: 15, layer: 'object', visibility: 'public',
  })
  await openNeighbourhood(page, doc)
  const before = await currentWorld(page)
  await focusDistrict(page, [2, 2])
  await operation(page, 'graft').click()
  await expectModeHints(page, '结构嫁接')
  await expect(stage(page)).toHaveAttribute('data-district-mode', 'graft')
  await expect(status(page)).toContainText('目标分区')
  await stroke(page, [[20, 3]], 48, 36)
  await expect(status(page)).toContainText('圈住')
  await stage(page).getByLabel('偏移 X（米）', { exact: true }).fill('6')

  await stroke(page, [[7.5, 1], [11, 1], [11, 9], [7.5, 9], [7.5, 1]], 48, 36)
  await expect(confirm(page)).toBeDisabled()
  await expect(status(page)).toContainText('切过')
  await button(stage(page), '重画搬迁范围').click()
  await stroke(page, [[6, 1], [11, 1], [11, 9], [6, 9], [6, 1]], 48, 36)
  await expect(confirm(page)).toBeEnabled()
  await page.screenshot({ path: 'work/review-shots/m3-structure-graft.png' })
  await confirm(page).click()

  const after = await currentWorld(page)
  const shifted = ({ x, y }: PointMm): PointMm => ({ x: x + 6000, y })
  const room = before.rooms.find(item => item.id === roomId)!
  expect(after.rooms.find(item => item.id === roomId)).toEqual({ ...room, polygonMm: room.polygonMm.map(shifted) })
  const wall = before.walls.find(item => item.id === doorWall.id)!
  expect(after.walls.find(item => item.id === doorWall.id)).toEqual({
    ...wall, startMm: shifted(wall.startMm), endMm: shifted(wall.endMm),
  })
  expect(after.props.find(item => item.id === 'graft-stool')).toMatchObject({ roomId, positionMm: { x: 13500, y: 4000 }, rotationDeg: 15 })
  expect(after.districts?.find(item => item.areaId === 'source-quarter')?.members.some(item => item.entityId === roomId)).toBe(false)
  expect(after.districts?.find(item => item.areaId === 'receiver-quarter')?.members).toContainEqual(expect.objectContaining({
    entityId: roomId, pinned: true, originKey: 'source-quarter',
  }))
  await button(page, '撤销').click()
  expect(await currentWorld(page)).toEqual(before)
  await button(page, '重做').click()
  expect(await currentWorld(page)).toEqual(after)
})

test('应用插块后，实际下载的玩家 PNG 和 WebP 与有无主持人私密内容逐字节一致', async ({ page }) => {
  test.slow()
  const publicMap = neighbourhood()
  publicMap.notes = []
  const privateMap = structuredClone(publicMap)
  privateMap.id += '-private-variant'
  const privateNote = 'GRAFT_PRIVACY_NOTE_94'
  const privateProp = 'GRAFT_PRIVACY_OBJECT_27'
  const floorId = privateMap.floors[0].id
  const hiddenPosition = { x: 21000, y: 11000 }
  privateMap.notes.push({ id: privateNote, floorId, positionMm: hiddenPosition, visibility: 'gm', kind: 'clue', text: privateNote })
  privateMap.props.push({
    id: privateProp, floorId, positionMm: hiddenPosition, category: 'crate', name: privateProp,
    sizeMm: { width: 720, depth: 630, height: 690 }, visibility: 'gm', rotationDeg: 0, elevationMm: 0, layer: 'object',
  })

  async function applyAndExport(doc: WorldDocumentV2) {
    await openNeighbourhood(page, doc)
    await launchInsert(page)
    await drawEasternCut(page)
    await stage(page).getByLabel('推挤方式').selectOption('push-positive')
    await expect(status(page)).toContainText('新空腔 48 ㎡ · 扩图 96 ㎡')
    await confirm(page).click()
    const applied = await currentWorld(page)
    expect(applied.floors[0].boundsMm.height).toBe(20000)
    if (doc === privateMap) {
      const moved = { x: 21000, y: 15000 }
      expect(applied.notes.find(item => item.id === privateNote)).toMatchObject({ positionMm: moved, text: privateNote })
      expect(applied.props.find(item => item.id === privateProp)).toMatchObject({ positionMm: moved, name: privateProp })
    }

    await button(page, '导出').click()
    const dialog = page.getByRole('dialog', { name: '导出', exact: true })
    await dialog.getByRole('radio', { name: /玩家视角/ }).check()
    await dialog.getByLabel('长边分辨率').selectOption('1024')
    const pngLink = dialog.getByRole('link', { name: '保存 PNG', exact: true })
    const webpButton = button(dialog, '保存 WebP')
    await expect(pngLink).toBeEnabled()
    const [png] = await Promise.all([page.waitForEvent('download'), pngLink.click()])
    const [webp] = await Promise.all([page.waitForEvent('download'), webpButton.click()])
    await button(dialog, '关闭').click()
    return {
      png: { name: png.suggestedFilename(), data: await readFile(await png.path()) },
      webp: { name: webp.suggestedFilename(), data: await readFile(await webp.path()) },
    }
  }

  const baseline = await applyAndExport(publicMap)
  const projected = await applyAndExport(privateMap)
  expect(projected.png.data.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect(projected.webp.data.toString('ascii', 8, 12)).toBe('WEBP')
  for (const format of ['png', 'webp'] as const) {
    const rendered = projected[format]
    expect(rendered.data.equals(baseline[format].data)).toBe(true)
    expect(rendered.name).toMatch(/^sceneweave-player-[0-9a-f]{12}-2d\.(png|webp)$/)
    for (const marker of [privateNote, privateProp]) {
      expect(rendered.name).not.toContain(marker)
      expect(rendered.data.includes(Buffer.from(marker, 'utf8'))).toBe(false)
    }
  }
})
