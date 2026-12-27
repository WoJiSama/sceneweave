import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createBlankWorld, WorldStore, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { exportProjectArchiveV2, importProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { allowLongThreeSequence, chooseMapTool, createBlankMap, expectThreeReady, openBlueprint, openStudioPanel } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const panel = (page: Page) => page.getByRole('region', { name: '世界建造工具' })
const rect = (x: number, y: number, x2: number, y2: number) => [{ x, y }, { x: x2, y }, { x: x2, y: y2 }, { x, y: y2 }]

async function inspectDoc(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return data
}

async function openTools(page: Page) {
  await button(page, '更多工具').click()
  await page.getByRole('menuitem', { name: '世界建造', exact: true }).click()
  await expect(panel(page)).toBeVisible()
}

async function changeNumber(page: Page, name: string, value: string) {
  const input = panel(page).getByRole('spinbutton', { name, exact: true })
  await input.fill(value)
  await input.press('Enter')
  await expect(input).toHaveValue(value)
}

async function sample(page: Page) {
  return page.evaluate(() => window.__sceneweave3dMetrics?.())
}

async function openProject(page: Page, doc: WorldDocumentV2) {
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: '空间灰盒.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(doc)),
  })
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
}

function spatialWorld() {
  const store = new WorldStore(createBlankWorld({ widthMm: 28000, heightMm: 24000 }))
  const upper = store.addFloor({ name: '上方平台', elevationMm: 12000 })!
  const secret = store.addFloor({ name: '暗室楼层', elevationMm: 24000, visibility: 'gm' })!
  store.addTerrainArea({ floorId: upper, kind: 'ground', material: 'ground-rock', groundSupport: { mode: 'flat', depthMm: 6800 },
    visibility: 'public', elevationMm: 12000, priority: 0, polygonMm: rect(6000, 4000, 20000, 15000) })
  store.addExcavation({ floorId: upper, terrainFloorId: upper, bottomElevationMm: 6500, clearHeightMm: 3200, visibility: 'public',
    polygonMm: rect(9000, 1000, 13000, 17000), entranceFrame: 'masonry', ceiling: { kind: 'arch', axisDeg: 90, riseMm: 1200 } })
  store.setEnvironment({ globalWaterLevelMm: 2200, sky: { sunVisible: true, lowClouds: [{ baseElevationMm: 15000, thicknessMm: 2000 }] },
    landscape: { baseFloorId: 'ground' } })
  for (const [i, x] of [9000, 14000].entries()) {
    store.addEnclosure({ floorId: 'ground', baseElevationMm: 0, centerMm: { x, y: 17000 }, rotationDeg: 0, visibility: 'public',
      shape: i ? { kind: 'vault', widthMm: 7000, lengthMm: 3500, heightMm: 3000 } : { kind: 'dome', radiusMm: 4500, heightMm: 4200 },
      frame: 'ribbed', sealMedium: true })
  }
  const camera = { floorId: 'ground', roofMode: 'exterior', composition: 'world', verticalFovDeg: 56,
    positionMm: { x: 21000, y: 23400, elevationMm: 3800 }, targetMm: { x: 11500, y: 11000, elevationMm: 5900 } } as const
  const id = store.addCameraViewpoint({ ...camera, name: '越过水面', visibility: 'public' })!
  store.addCameraViewpoint({ ...camera, name: '暗室镜头', floorId: secret, visibility: 'public' })
  store.setOpening3D({ kind: 'viewpoint', viewpointId: id })
  const result = store.getSnapshot()
  expect(result.excavations).toHaveLength(1)
  expect(result.enclosures).toHaveLength(2)
  expect(result.cameraViewpoints).toHaveLength(2)
  return result
}

test('draw, resize and undo spaces, change support and save without starting Three', async ({ page }) => {
  const loaded: string[] = []
  page.on('request', req => { if (/render\/three|three\.module|three\.core/.test(req.url())) loaded.push(req.url()) })
  await page.goto('./')
  await createBlankMap(page, 'outdoor')
  await openTools(page)
  await panel(page).getByRole('button', { name: '透明围护' }).click()
  await button(page, '放置圆顶').click()
  const overlay = page.locator('.sw-space-handles')
  await overlay.click()
  const radius = button(page, '调整半径')
  await expect(radius).toBeVisible()
  const b = (await radius.boundingBox())!
  expect(b.width).toBeGreaterThanOrEqual(24)
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2 + 52, b.y + b.height / 2, { steps: 4 })
  await page.mouse.up()
  expect(Number(await panel(page).getByLabel('半径').inputValue())).toBeGreaterThan(4)
  await button(page, '撤销').click()
  await expect(panel(page).getByLabel('半径')).toHaveValue('4')
  await button(page, '重做').click()
  await panel(page).getByRole('button', { name: '凿岩掏洞' }).click()
  await button(page, '绘制洞腔').click()
  const box = (await overlay.boundingBox())!
  for (const [x, y] of [[.33, .38], [.55, .38], [.55, .62], [.33, .62]]) {
    await page.mouse.click(box.x + x * box.width, box.y + y * box.height)
  }
  await button(page, '完成凿岩').click()
  await changeNumber(page, '洞底标高', '-4')
  await panel(page).getByLabel('洞顶形态').selectOption('arch')
  await panel(page).getByRole('button', { name: '海平面' }).click()
  await panel(page).getByLabel('启用全局海平面').check()
  await changeNumber(page, '海平面标高', '-2.2')
  await button(page, '新增楼层').click()
  await expect(panel(page).getByLabel('本层地形')).toHaveValue('patches')
  await panel(page).getByLabel('本层地形').selectOption('none')
  await panel(page).getByLabel('建筑落脚').selectOption({ index: 1 })
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, '备份工程').click()])
  const saved = importProjectArchiveV2(await readFile(await download.path()))
  expect(saved.relations?.spatialVersion).toBe(1)
  expect(saved.environment.globalWaterLevelMm).toBe(-2200)
  expect(saved.excavations?.[0]).toMatchObject({ bottomElevationMm: -4000, ceiling: { kind: 'arch' } })
  expect(saved.floors[1]).toMatchObject({ terrainDomain: 'none', surfaceHostFloorId: saved.floors[0].id })
  expect(saved.enclosures).toHaveLength(1)
  await chooseMapTool(page, '雕塑')
  const canvas = page.getByLabel('编辑战术地图', { exact: true })
  await expect(canvas).toHaveAttribute('data-tool', 'select')
  await button(page, '全部设置').click()
  await button(page, '切换到' + saved.floors[0].name + '塑形').click()
  await expect(canvas).toHaveAttribute('data-tool', 'terrain-sculpt')
  expect(loaded).toEqual([])
})

test('draw a private cave room and its public surface counterpart on the same editing floor', async ({ page }) => {
  const store = new WorldStore(createBlankWorld({ widthMm: 18000, heightMm: 14000 }))
  const cut = store.addExcavation({ floorId: 'ground', terrainFloorId: 'ground', visibility: 'gm',
    bottomElevationMm: -6000, clearHeightMm: 4000, polygonMm: rect(500, 500, 17500, 13500) })!
  expect(cut).toBeTruthy()
  await openProject(page, store.getSnapshot())
  await chooseMapTool(page, '房间')
  await button(page, '矩形').click()
  const space = page.getByLabel('新房间空间')
  await expect(space).toHaveValue('')
  const box = (await page.getByLabel('编辑战术地图').boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  for (let i = 0; i < 2; i++) {
    if (i) await space.selectOption('surface')
    await page.mouse.move(x - 65, y - 50)
    await page.mouse.down()
    await page.mouse.move(x + 55, y + 50, { steps: 4 })
    await page.mouse.up()
    await expect(page.locator('.sw-map-counts')).toContainText('房间 ' + (i + 1))
  }
  await chooseMapTool(page, '光源')
  const site = page.getByRole('combobox', { name: '建造空间', exact: true })
  await expect(site).toHaveValue('surface')
  await page.mouse.click(x, y)
  await chooseMapTool(page, '光源')
  await site.selectOption('cave:' + cut)
  await page.mouse.click(x, y)
  const doc = await inspectDoc(page)
  expect(doc.rooms[0]).toMatchObject({ spaceId: cut, elevationMm: -6000 })
  expect(doc.rooms[1].spaceId).toBeUndefined()
  expect(doc.rooms[1].elevationMm).toBe(0)
  expect(doc.walls).toHaveLength(8)
  expect(doc.lights).toHaveLength(2)
  expect(doc.lights[0].spaceId).toBeUndefined()
  expect(doc.lights[0].roomId).toBe(doc.rooms[1].id)
  expect(doc.lights[1]).toMatchObject({ spaceId: cut, roomId: doc.rooms[0].id, elevationMm: doc.lights[0].elevationMm - 6000 })
  await button(page, '玩家').click()
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
})

test('world first presentation, viewer privacy, camera editing and independent xray', async ({ page }) => {
  allowLongThreeSequence(page, 15)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => {
    if (msg.type() === 'error' || /INVALID_OPERATION|Shader Error|warning X\d+|GL_INVALID|WebGL: .*error/i.test(msg.text())) errors.push(msg.text())
  })
  await page.addInitScript(() => localStorage.setItem('sceneweave-v2-render-profile', JSON.stringify({ preset: 'high', adaptiveFallback: true })))
  await openProject(page, spatialWorld())
  await button(page, '3D 沙盘').click()
  await expectThreeReady(page)
  const first = await sample(page)
  expect(first?.worldFloors).toBe(3)
  expect(first?.effects).toMatchObject({ composition: 'world', performance: { automatic: true, medium: true } })
  expect(first?.stackedFloors).toBeUndefined()
  await button(page, '玩家').click()
  await expectThreeReady(page)
  await expect.poll(async () => (await sample(page))?.worldFloors).toBe(2)
  await expect(page.getByLabel('切换故事机位').locator('option')).toHaveText(['故事机位', '越过水面'])
  await expect(page.getByText('暗室镜头')).toHaveCount(0)
  await expect(page.locator('.sw-ws-floor-list').getByRole('button')).toHaveCount(2)
  await button(page, '叠层透视').click()
  await expectThreeReady(page)
  await expect.poll(async () => (await sample(page))?.effects?.composition).toBe('xray')
  expect((await sample(page))?.worldFloors).toBeUndefined()
  await button(page, '主持人 GM').click()
  await expectThreeReady(page)
  await button(page, '天地同显').click()
  await expectThreeReady(page)
  await openTools(page)
  await button(page, '故事机位').click()
  await button(page, '保存当前 3D 机位').click()
  await expect(panel(page).getByLabel('可见范围')).toHaveValue('gm')
  await panel(page).getByLabel('机位名称').fill('观察台')
  await panel(page).getByLabel('机位名称').press('Enter')
  await button(page, '设为默认打开机位').click()
  const doc = await inspectDoc(page)
  expect(doc.cameraViewpoints?.at(-1)?.name).toBe('观察台')
  expect(doc.opening3D).toEqual({ kind: 'viewpoint', viewpointId: doc.cameraViewpoints?.at(-1)?.id })
  expect(errors).toEqual([])
})

test('3D handles preview a shell, cancel without writing and commit one reversible change', async ({ page }) => {
  allowLongThreeSequence(page, 9)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', msg => {
    if (msg.type() === 'error' || /INVALID_OPERATION|Shader Error|warning X\d+|GL_INVALID|WebGL: .*error/i.test(msg.text())) errors.push(msg.text())
  })
  await page.goto('./')
  await createBlankMap(page, 'outdoor')
  await button(page, '3D 沙盘').click()
  await expectThreeReady(page)
  await openStudioPanel(page, '场景')
  const adaptive = page.getByRole('checkbox', { name: '自动稳帧', exact: true })
  await expect(adaptive).not.toBeChecked()
  await button(page, '高画质').click()
  await expect.poll(async () => (await sample(page))?.effects?.performance?.automatic).toBe(false)
  await adaptive.check()
  await expect.poll(async () => (await sample(page))?.effects?.performance?.automatic).toBe(true)
  await openTools(page)
  await button(page, '透明围护').click()
  await button(page, '放置圆顶').click()
  const overlay = page.locator('.sw-space-handles')
  const box = (await overlay.boundingBox())!
  const x = box.x + box.width * .47, y = box.y + box.height * .55
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 74, y, { steps: 6 })
  await expect(overlay.locator('svg.sw-handle-guides polyline')).toHaveCount(4)
  await page.mouse.up()
  const grip = button(page, '调整半径')
  await expect(grip).toBeVisible()
  await expect.poll(async () => !!(await sample(page))?.effects?.performance?.medium).toBe(true)
  const size = (await grip.boundingBox())!
  expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(24)
  const radius = panel(page).getByLabel('半径', { exact: true })
  const original = await radius.inputValue()
  await grip.hover()
  await page.mouse.down()
  await page.mouse.move(size.x + 65, size.y + 20, { steps: 5 })
  await expect(overlay.locator('.sw-handle-value')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(radius).toHaveValue(original)
  await button(page, '调整净高').press('ArrowUp')
  const taller = await panel(page).getByLabel('围护高度', { exact: true }).inputValue()
  await button(page, '撤销').click()
  await expect(panel(page).getByLabel('围护高度', { exact: true })).not.toHaveValue(taller)
  await button(page, '重做').click()
  await expect(panel(page).getByLabel('围护高度', { exact: true })).toHaveValue(taller)
  expect((await inspectDoc(page)).enclosures).toHaveLength(1)
  await button(page, '撤销').click()
  await button(page, '撤销').click()
  await expect.poll(async () => (await sample(page))?.effects?.performance?.medium).toBe(false)
  await button(page, '重做').click()
  await expect.poll(async () => (await sample(page))?.effects?.performance?.medium).toBe(true)
  expect(errors).toEqual([])
})

test('public story arrivals move the player to a supported storey and block private export previews', async ({ page }) => {
  allowLongThreeSequence(page, 10)
  const store = new WorldStore(spatialWorld())
  const upper = store.getSnapshot().floors[1]
  const id = store.addCameraViewpoint({ name: '平台入口', visibility: 'public', floorId: upper.id,
    composition: 'world', roofMode: 'exterior', verticalFovDeg: 60, arrivalFeetMm: { x: 15700, y: 9000, elevationMm: 12000 },
    positionMm: { x: 15700, y: 9000, elevationMm: 13600 }, targetMm: { x: 15700, y: 13000, elevationMm: 13400 } })!
  expect(id).toBeTruthy()
  await openProject(page, store.getSnapshot())
  await button(page, '3D 沙盘').click()
  await expectThreeReady(page)
  await button(page, '玩家').click()
  await expectThreeReady(page)
  await page.getByLabel('切换故事机位').selectOption(id)
  await expectThreeReady(page)
  await expect(button(page, '2F')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText(/抵达处缺少/)).toHaveCount(0)
  await expect.poll(async () => (await sample(page))?.worldFloors).toBe(2)
  await button(page, '导出').click()
  const dialog = page.getByRole('dialog', { name: '导出' })
  await dialog.getByRole('radio', { name: /主持人视角/ }).check()
  await expect(dialog.getByText(/请先在工作区切换到主持人视角/)).toBeVisible()
  await expect(dialog.locator('canvas')).toHaveCount(0)
  await dialog.getByRole('button', { name: '其他格式' }).click()
  await dialog.getByRole('combobox', { name: '格式', exact: true }).selectOption('glb')
  await expect(dialog.getByRole('button', { name: /导出 \.glb/ })).toBeDisabled()
  await dialog.getByRole('radio', { name: /玩家视角/ }).check()
  await expect(dialog.getByRole('button', { name: /导出 \.glb/ })).toBeEnabled()
})

test('a fully private world switches to an empty player view without an inferred host', async ({ page }) => {
  const store = new WorldStore(createBlankWorld())
  expect(store.setFloorSpatial('ground', { visibility: 'gm' })).toBe(true)
  await openProject(page, store.getSnapshot())
  await button(page, '玩家').click()
  await expect(page.getByText('当前没有公开楼层')).toBeVisible()
  await expect(page.locator('.sw-ws-floor-list').getByRole('button')).toHaveCount(0)
  await expect(page.getByLabel('切换故事机位')).toHaveCount(0)
  await button(page, '主持人 GM').click()
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await expect(button(page, '1F')).toHaveAttribute('aria-pressed', 'true')
})

test('GLB defaults to one floor and explicitly merges only audience-visible static layers', async ({ page }) => {
  allowLongThreeSequence(page, 8)
  await openProject(page, spatialWorld())
  await button(page, '导出').click()
  const dialog = page.getByRole('dialog', { name: '导出' })
  await dialog.getByRole('button', { name: '其他格式' }).click()
  await dialog.getByRole('combobox', { name: '格式', exact: true }).selectOption('glb')
  const all = dialog.getByLabel('整景（天地同显）静态 GLB')
  await expect(all).not.toBeChecked()
  async function getBytes() {
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: /导出 \.glb/ }).click()])
    const data = await readFile(await download.path())
    expect(data.toString('ascii', 0, 4)).toBe('glTF')
    const json = data.toString('utf8', 20, 20 + data.readUInt32LE(12))
    expect(json).not.toMatch(/暗室楼层|暗室镜头/)
    return JSON.parse(json) as { meshes: unknown[] }
  }
  const single = await getBytes()
  await all.check()
  const world = await getBytes()
  expect(world.meshes.length).toBeGreaterThan(single.meshes.length)
})
