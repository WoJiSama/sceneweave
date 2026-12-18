import { expect, test, type Page } from '@playwright/test'
import { openBlueprint } from './home-actions'
import { createBlankWorld, WorldStore, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { planWoodland } from '../src/v2/generators/woodland-planner.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await button(page, '关闭').click()
  return data
}

async function blank(page: Page) {
  await page.goto('./')
  await button(page, '新建地图').click()
  await button(page, '空白地图').click()
  const setup = page.getByRole('dialog', { name: '新建地图' })
  await setup.getByLabel('宽度（米）').fill('42')
  await setup.getByLabel('深度（米）').fill('28')
  await button(page, '创建地图').click()
  const canvas = page.getByLabel('编辑战术地图')
  await expect(canvas).toBeVisible()
  await button(page, '适应画布').click()
  const box = (await canvas.boundingBox())!
  return (x: number, y: number) => page.mouse.move(box.x + box.width * x, box.y + box.height * y)
}

test('a drawn road previews and places native editable houses in one undo step', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const point = await blank(page)
  await button(page, '工具：道路').click()
  for (const x of [.17, .83]) {
    await point(x, .54)
    await page.mouse.down()
    await page.mouse.up()
  }
  await button(page, '完成绘制').click()
  const road = await blueprint(page)
  expect(road.paths).toHaveLength(1)
  await button(page, '沿路建房').click()
  const dialog = page.getByRole('dialog', { name: '沿路建房' })
  await button(page, '独栋住宅').click()
  const apply = dialog.getByRole('button', { name: /^放置 \d+ 栋建筑$/ })
  await expect(apply).toBeEnabled()
  await button(page, '左侧').click()
  const half = Number((await apply.innerText()).split(' ')[1])
  expect(half).toBeGreaterThan(1)
  await button(page, '两侧').click()
  await button(page, '固定这栋').click()
  await button(page, '换一条街').click()
  await expect(button(page, '取消固定')).toBeVisible()
  await expect(button(page, '换这栋')).toBeDisabled()
  const fixed = await dialog.locator('.sw-scenery-house span').innerText()
  await button(page, '取消固定').click()
  await expect(dialog.locator('.sw-scenery-house span')).toHaveText(fixed)
  await dialog.getByLabel('预览建筑').selectOption({ index: 1 })
  await button(page, '换这栋').click()
  await apply.click()
  const built = await blueprint(page)
  expect(built.buildings).toHaveLength(2 * half)
  expect(built.rooms).toHaveLength(built.buildings.length)
  expect(built.paths).toEqual(road.paths)
  for (const room of built.rooms) {
    const walls = built.walls.filter(wall => wall.roomIds.includes(room.id))
    expect(walls).toHaveLength(4)
    expect(walls.flatMap(wall => wall.openings).filter(o => o.kind === 'door')).toHaveLength(1)
  }
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(road)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(built)
  await button(page, '玩家').click()
  await expect(button(page, '沿路建房')).toHaveCount(0)
  await expect(page.locator('.sw-map-counts')).toContainText('房间 ' + built.rooms.length)
  expect(errors).toEqual([])
})

test('a drawn fantasy street defaults to editable rows with shared walls and pinned units', async ({ page }) => {
  const point = await blank(page)
  await button(page, '工具：道路').click()
  for (const x of [.15, .85]) {
    await point(x, .52)
    await page.mouse.down()
    await page.mouse.up()
  }
  await button(page, '完成绘制').click()
  const road = await blueprint(page)
  await button(page, '沿路建房').click()
  await expect(button(page, '连排街坊')).toHaveAttribute('aria-pressed', 'true')
  const dialog = page.getByRole('dialog', { name: '沿路建房' })
  const apply = dialog.getByRole('button', { name: /^放置 \d+ 户住宅$/ })
  await expect(apply).toBeEnabled()
  const fixed = await dialog.locator('.sw-scenery-house span').innerText()
  await button(page, '固定这栋').click()
  await expect(button(page, '独栋住宅')).toBeDisabled()
  await button(page, '换一条街').click()
  await expect(dialog.locator('.sw-scenery-house span')).toHaveText(fixed)
  await dialog.getByLabel('预览建筑').selectOption({ index: 1 })
  await button(page, '换这栋').click()
  const count = Number((await apply.innerText()).split(' ')[1])
  await apply.click()
  const built = await blueprint(page)
  expect(built.rooms).toHaveLength(count)
  expect(built.rooms.every(r => r.frontage)).toBe(true)
  expect(built.buildings.length).toBeLessThan(count)
  const shared = built.walls.filter(w => w.roomIds.length === 2)
  expect(shared).toHaveLength(count - built.buildings.length)
  expect(shared.every(w => !w.openings.length)).toBe(true)
  expect(built.walls.flatMap(w => w.openings.filter(o => o.kind === 'door'))).toHaveLength(count)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(road)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(built)
})

test('planting a painted patch respects preview, cancel, controls, undo and redo', async ({ page }) => {
  const point = await blank(page)
  await button(page, '工具：地形').click()
  await point(.2, .28)
  await page.mouse.down()
  await point(.8, .75)
  await page.mouse.up()
  await button(page, '区域植林').click()
  await page.getByLabel('目标棵数').fill('10001')
  const plant = page.getByRole('button', { name: /^种下 \d+ 棵树$/ })
  await expect(plant).toBeDisabled()
  await button(page, '取消').click()
  const painted = await blueprint(page)
  expect(painted.props).toHaveLength(0)
  expect(painted.terrainAreas).toHaveLength(2)
  await button(page, '区域植林').click()
  await page.getByLabel('目标棵数').fill('6')
  await page.getByLabel('林地类型').selectOption('pine-tree')
  await button(page, '换一片林').click()
  await button(page, '种下 6 棵树').click()
  const planted = await blueprint(page)
  expect(planted.terrainAreas).toEqual(painted.terrainAreas)
  expect(planted.props).toHaveLength(6)
  expect(planted.props.every(p => p.category === 'pine-tree')).toBe(true)
  expect(planted.props.every(p => p.modelSeed !== undefined)).toBe(true)
  expect(new Set(planted.props.map(p => p.scale)).size).toBeGreaterThan(1)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(painted)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(planted)
})

for (const mode of ['play', 'reduce', 'pause'] as const) {
  test(`a numbered house respects ${mode} motion without changing the undo record`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: mode === 'reduce' ? 'reduce' : 'no-preference' })
    await blank(page)
    if (mode === 'pause') await button(page, '2D 环境动态').click()
    const before = await blueprint(page)
    await button(page, '工具：房间').click()
    await button(page, '编号建房').click()
    await page.getByLabel('房型编号').fill('200000000')
    const scales = await page.evaluateHandle(() => {
      const sizes: number[] = []
      const apply = CanvasRenderingContext2D.prototype.transform
      CanvasRenderingContext2D.prototype.transform = function (a, b, c, d, x, y) {
        if (this.canvas.classList.contains('sw-canvas2d') && a === d && !b && !c && a !== 1) sizes.push(a)
        apply.call(this, a, b, c, d, x, y)
      }
      return sizes
    })
    await button(page, '放置这栋').click()
    await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
    if (mode === 'play') await expect.poll(() => scales.evaluate(values => values.some(v => v < 1))).toBe(true)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const after = await blueprint(page)
    expect(after.buildings).toHaveLength(1)
    if (mode !== 'play') expect(await scales.jsonValue()).toEqual([])
    await scales.evaluate(values => { values.length = 0 })
    await button(page, '撤销').click()
    expect(await blueprint(page)).toEqual(before)
    await button(page, '重做').click()
    expect(await blueprint(page)).toEqual(after)
    expect(await scales.jsonValue()).toEqual([])
  })
}

test('a numbered house can be rotated, placed, moved off an occupied site and kept private', async ({ page }) => {
  await blank(page)
  await button(page, '工具：房间').click()
  await button(page, '编号建房').click()
  const dialog = page.getByRole('dialog', { name: '编号建房' })
  const number = dialog.getByLabel('房型编号')
  await number.fill('268738561')
  await expect(button(page, '放置这栋')).toBeDisabled()
  await number.fill('268738560')
  await button(page, '下一栋').click()
  await expect(number).toHaveValue('1')
  await number.fill('200000000')
  await button(page, '旋转 90°').click()
  await expect(dialog).toContainText('入口朝东')
  await button(page, '放置这栋').click()
  const first = await blueprint(page)
  expect(first.buildings).toHaveLength(1)
  expect(first.buildings[0].facade).toBeDefined()
  const doorway = first.walls.find(w => w.openings.some(o => o.kind === 'door'))!
  expect(doorway.startMm.x).toBe(doorway.endMm.x)
  expect(doorway.startMm.x).toBe(Math.max(...first.rooms[0].polygonMm.map(p => p.x)))
  await button(page, '工具：房间').click()
  await button(page, '编号建房').click()
  await expect(button(page, '放置这栋')).toBeDisabled()
  await number.fill('200000000')
  await button(page, '旋转 90°').click()
  await dialog.getByLabel('可见性').selectOption('gm')
  const preview = dialog.getByLabel('编号建房预览')
  const bounds = (await preview.boundingBox())!
  await preview.click({ position: { x: bounds.width / 2 + bounds.height * .38, y: bounds.height / 2 } })
  await button(page, '放置这栋').click()
  const both = await blueprint(page)
  expect(both.rooms.map(r => r.visibility)).toEqual(['public', 'gm'])
  expect(both.buildings[1].facade).toEqual(both.buildings[0].facade)
  expect(both.walls.slice(4).map(w => w.openings.length)).toEqual(both.walls.slice(0, 4).map(w => w.openings.length))
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(first)
  await button(page, '重做').click()
  await button(page, '玩家').click()
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
  await expect(button(page, '编号建房')).toHaveCount(0)
})

test('riverside district creates a complete map, persists edits and opens in the roofed 3D view', async ({ page }) => {
  test.slow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('./')
  await button(page, '参数生成地图').click()
  const generator = page.getByRole('dialog', { name: '参数生成地图' })
  await button(page, '河畔街区').click()
  await expect(generator.getByRole('checkbox', { name: '生成秘密藏室' })).toBeDisabled()
  await generator.getByRole('spinbutton', { name: '种子' }).fill('718')
  await expect(generator.getByRole('status')).toContainText('组连排')
  await expect(generator.getByRole('status')).toContainText('座天台')
  await button(page, '生成并应用到画布').click()
  const original = await blueprint(page)
  expect(original.rooms.length).toBeGreaterThanOrEqual(8)
  expect(original.buildings.length).toBeLessThan(original.rooms.length)
  expect(original.rooms.some(r => r.frontage?.roof.style === 'flat')).toBe(true)
  expect(original.rooms.some(r => (r.frontage?.storeys ?? 0) >= 3)).toBe(true)
  expect(original.walls.some(w => w.roomIds.length === 2)).toBe(true)
  expect(original.paths.filter(path => path.kind === 'bridge')).toHaveLength(1)
  expect(original.props.filter(prop => prop.modelSeed !== undefined).length).toBeGreaterThanOrEqual(4)
  await button(page, '工具：房间').click()
  await page.getByText('本户外观', { exact: true }).first().click()
  await page.getByLabel('墙脚风化', { exact: true }).selectOption('1')
  const weathered = await blueprint(page)
  expect(weathered.buildings[0].facade?.weathering).toBe(1)
  expect(weathered.buildings.slice(1)).toEqual(original.buildings.slice(1))
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(original)
  await button(page, '重做').click()
  const neighbour = page.getByRole('combobox', { name: '同排住户', exact: true })
  await expect(neighbour).toBeVisible()
  await neighbour.selectOption({ index: 1 })
  const id = await neighbour.inputValue()
  const storeys = page.getByRole('combobox', { name: '外观层数', exact: true })
  const next = (await storeys.inputValue()) === '4' ? '2' : '4'
  await storeys.selectOption(next)
  const roof = page.getByRole('combobox', { name: '本户屋顶', exact: true })
  await roof.selectOption('flat')
  await page.getByRole('combobox', { name: '天台布置' }).selectOption('garden')
  await expect(page.getByRole('group', { name: '本户瓦色' })).toHaveCount(0)
  await roof.selectOption('gable')
  await button(page, '青碧').click()
  const updated = await blueprint(page)
  expect(updated.rooms.find(room => room.id === id)?.frontage).toMatchObject({
    storeys: Number(next), roofTone: 'teal', terrace: 'garden', roof: { style: 'gable', material: 'slate' },
  })
  expect(updated.rooms.filter(room => room.id !== id)).toEqual(original.rooms.filter(room => room.id !== id))
  expect(updated.walls).toEqual(original.walls)
  expect(updated.buildings).toEqual(weathered.buildings)
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.locator('.sw-project-row').first().getByRole('button', { name: '继续编辑' }).click()
  expect(await blueprint(page)).toEqual(updated)
  await button(page, '3D 沙盘').click()
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0), { timeout: 60000 }).toBeGreaterThan(0)
  await expect(button(page, '带顶')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '剖切').click()
  await expect(button(page, '剖切')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '带顶').click()
  await button(page, '2D 平面').click()
  expect(await blueprint(page)).toEqual(updated)
  expect(errors).toEqual([])
})

async function openWoodland(page: Page, count: number) {
  const map = createBlankWorld({ theme: 'outdoor', widthMm: 650000, heightMm: 650000 })
  const forest = planWoodland(map, map.terrainAreas[0].id, { count, seed: 73, species: 'mixed' })
  const store = new WorldStore(map)
  expect(store.addPropsBatch(forest, { requireAll: true })).toHaveLength(count)
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: 'woodland.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(store.getSnapshot())),
  })
  await expect(page.locator('.sw-map-counts')).toContainText('物件 ' + count)
}

test('large saves still detect a conflicting tab when one browser blocks the autosave worker', async ({ page, context }) => {
  test.slow()
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        if (String(url).includes('project-autosave.worker')) {
          document.documentElement.dataset.workerBlocked = 'true'
          throw new DOMException('Blocked by browser', 'SecurityError')
        }
        super(url, options)
      }
    }
  })
  const saved = page.getByText('已存此浏览器', { exact: true })
  const title = (tab: Page) => tab.getByRole('textbox', { name: '工程名称', exact: true })
  await openWoodland(page, 4096)
  await expect(saved).toBeVisible()
  const stale = await context.newPage()
  await stale.goto('./')
  await button(stale, '继续编辑').click()
  await expect(stale.locator('.sw-map-counts')).toContainText('物件 4096')
  await title(page).fill('林地原稿')
  await title(page).press('Enter')
  await expect(page.locator('html')).toHaveAttribute('data-worker-blocked', 'true')
  await expect(saved).toBeVisible()

  const writer = stale.waitForEvent('worker', worker => worker.url().includes('project-autosave.worker'))
  await title(stale).fill('另一页林地')
  await title(stale).press('Enter')
  await writer
  const conflict = stale.getByRole('alert').filter({ hasText: '保存冲突' })
  await expect(conflict).toBeVisible()
  await conflict.getByRole('button', { name: '另存为副本', exact: true }).click()
  await expect(title(stale)).toHaveValue('另一页林地 · 副本')
  await expect(stale.getByText('已存此浏览器', { exact: true })).toBeVisible()
  await page.reload()
  for (const name of ['林地原稿', '另一页林地 · 副本']) {
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  }
})

test('a 10,000-tree project opens with a simplified overview and restores full trees on approach', async ({ page }) => {
  test.slow()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width: 1080, height: 720 })
  await openWoodland(page, 10000)
  await button(page, '3D 沙盘').click()
  const metrics = () => page.evaluate(() => window.__sceneweave3dMetrics?.())
  await expect.poll(async () => {
    const sample = await metrics()
    return (sample?.frame ?? 0) > 3 && sample?.propCount === 10000
  }, { timeout: 90_000 }).toBe(true)
  const far = (await metrics())!
  expect(far.propCount).toBe(10000)
  expect(far.drawCalls).toBeGreaterThan(0)
  expect(far.drawCalls).toBeLessThan(100)
  expect(far.triangles).toBeGreaterThan(100000)
  expect(far.triangles).toBeLessThan(2000000)
  await page.mouse.move(480, 360)
  await page.mouse.wheel(0, -5000)
  await expect.poll(async () => (await metrics())?.drawCalls ?? 0, { timeout: 30000 }).toBeGreaterThan(far.drawCalls)
  const near = (await metrics())!
  expect(near.propCount).toBe(far.propCount)
  expect(near.geometries).toBeLessThan(150)
  const writer = page.waitForEvent('worker', worker => worker.url().includes('project-autosave.worker'))
  await page.getByLabel('3D 工具').selectOption('terrain-sculpt')
  const box = (await page.locator('.sw-three-host canvas').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(button(page, '撤销')).toBeEnabled()
  await writer
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await button(page, '2D 平面').click()
  await expect(page.locator('.sw-map-counts')).toContainText('物件 10000')
  await page.reload()
  await page.locator('.sw-project-row').first().getByRole('button', { name: '继续编辑' }).click()
  await expect(page.locator('.sw-map-counts')).toContainText('物件 10000')
  expect((await blueprint(page)).floors[0].heightfield).toBeDefined()
  expect(errors).toEqual([])
})
