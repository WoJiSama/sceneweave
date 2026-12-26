import { expect, test, type Locator, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { openBlueprint } from './home-actions'
import {
  expectLayoutTogglePreservesState, expectSinglePrimaryViewportControls, expectTopbarSingleRow,
  measureUnobstructedCanvas, WORKSPACE_ACCEPTANCE_VIEWPORTS,
} from './workspace-layout-helpers'

const mapSize = { width: 48, height: 36 }
const desktop = { width: 1440, height: 900 }
const toolNames = ['选择', '室内建筑', '地形水域', '道路桥梁', '分区填充', '建筑拼装', '物品棋子', '主持人']
const canvasSelector = 'canvas.sw-canvas2d'
type MetrePoint = readonly [number, number]

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const group = (scope: Page | Locator, name: string) => scope.getByRole('group', { name, exact: true })
const workspace = (page: Page) => page.locator('.sw-workspace')
const canvas = (page: Page) => page.locator(canvasSelector).and(page.getByLabel('编辑战术地图', { exact: true }))
const tools = (page: Page) => page.getByRole('navigation', { name: '绘图工具', exact: true })
const quick = (page: Page) => page.getByRole('complementary', { name: '画布快捷属性', exact: true })
const settings = (page: Page) => page.getByRole('complementary', { name: '工具设置', exact: true })

async function openBlankMap(page: Page, theme: 'indoor' | 'outdoor' = 'outdoor') {
  await page.goto('./')
  await button(page, '新建地图').click()
  const form = page.getByRole('dialog', { name: '新建地图', exact: true })
  await button(form, '空白地图').click()
  await form.getByRole('combobox', { name: '场景', exact: true }).selectOption(theme)
  await form.getByLabel('宽度（米）').fill(String(mapSize.width))
  await form.getByLabel('深度（米）').fill(String(mapSize.height))
  await button(form, '创建地图').click()
  await expect(canvas(page)).toBeVisible()
  await expect(workspace(page)).toHaveAttribute('data-layout', 'canvas')
}

async function readBlueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图', exact: true })
  await dialog.getByRole('tab', { name: '查看 / 复制当前蓝图与 AI 提示词', exact: true }).click()
  const json = dialog.getByLabel('格式化工程蓝图', { exact: true })
  await expect(json).toBeVisible()
  const document: WorldDocumentV2 = JSON.parse(await json.innerText())
  await button(dialog, '关闭').click()
  return document
}

async function screenPoint(page: Page, [x, y]: MetrePoint) {
  const rect = await canvas(page).boundingBox()
  if (!rect) throw new Error('2D 画布没有边界')
  // The map is fitted at its centre with 28 CSS pixels of padding on desktop.
  const scale = Math.min((rect.width - 56) / mapSize.width, (rect.height - 56) / mapSize.height)
  return {
    x: rect.x + rect.width / 2 + (x - mapSize.width / 2) * scale,
    y: rect.y + rect.height / 2 + (y - mapSize.height / 2) * scale,
  }
}

async function verifyCanvasHit(page: Page, point: { x: number; y: number }) {
  await expect.poll(() => canvas(page).evaluate((element, { x, y }) =>
    document.elementFromPoint(x, y) === element, point), { message: `画布可命中 ${JSON.stringify(point)}` }).toBe(true)
}

async function clickMap(page: Page, point: MetrePoint) {
  const { x, y } = await screenPoint(page, point)
  await verifyCanvasHit(page, { x, y })
  await page.mouse.click(x, y)
}

async function dragMap(page: Page, from: MetrePoint, to: MetrePoint) {
  const start = await screenPoint(page, from)
  const end = await screenPoint(page, to)
  await verifyCanvasHit(page, start)
  await verifyCanvasHit(page, end)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 8 })
  await page.mouse.up()
}

async function largestReachableRectangle(page: Page) {
  return canvas(page).evaluate(element => {
    const rect = element.getBoundingClientRect()
    const left = Math.max(0, rect.left)
    const top = Math.max(0, rect.top)
    const right = Math.min(innerWidth, rect.right)
    const bottom = Math.min(innerHeight, rect.bottom)
    const cell = 12
    const columns = Math.floor((right - left) / cell)
    const rows = Math.floor((bottom - top) / cell)
    const heights = Array<number>(columns).fill(0)
    let best = { width: 0, height: 0 }

    // Each row gives a histogram of consecutive canvas hit tests. For each
    // possible left edge, extend the rectangle while tracking its shortest column.
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const hit = document.elementFromPoint(left + (col + 0.5) * cell, top + (row + 0.5) * cell)
        heights[col] = hit === element ? heights[col] + 1 : 0
      }
      for (let start = 0; start < columns; start++) {
        let height = heights[start]
        for (let end = start; end < columns && height > 0; end++) {
          height = Math.min(height, heights[end])
          const widthPx = (end - start + 1) * cell
          const heightPx = height * cell
          if (widthPx * heightPx > best.width * best.height) best = { width: widthPx, height: heightPx }
        }
      }
    }
    return best
  })
}

test.describe('M1-1 工作区几何与入口', () => {
  for (const size of [...WORKSPACE_ACCEPTANCE_VIEWPORTS, { width: 1512, height: 982 }]) {
    test(`${size.width}×${size.height} 保留可触达画布及单一视口入口`, async ({ page }) => {
      await page.setViewportSize(size)
      await openBlankMap(page)
      const rail = page.getByRole('complementary', { name: '视口控制', exact: true })
      const controls = group(rail, '2D 视口')
      const expand = button(rail, '展开视口控制')

      if (size.width >= 1280) {
        await expectTopbarSingleRow(page)
        const atmosphere = button(page.locator('.sw-ws-top'), '场景氛围')
        await expect(atmosphere).toBeVisible()
        await expect(atmosphere).toHaveText('正午 · 晴')
        await atmosphere.click()
        await button(group(page, '快捷时段'), '黄昏').click()
        await button(group(page, '快捷天气'), '细雨').click()
        await atmosphere.click()
        await expect(atmosphere).toHaveAttribute('aria-expanded', 'false')
        await expect(atmosphere).toHaveText('暖暮 · 细雨')
        await expectTopbarSingleRow(page)

        const layouts = group(page, '工作区布局')
        await button(layouts, '侧栏').click()
        await expect(workspace(page)).toHaveAttribute('data-layout', 'professional')
        await expectTopbarSingleRow(page)
        await expectSinglePrimaryViewportControls(page)
        await button(layouts, '悬浮').click()
        await expect(workspace(page)).toHaveAttribute('data-layout', 'canvas')
      }

      if (size.width <= 960) {
        await expect(expand).toBeVisible()
        await expect(expand).toHaveAttribute('aria-expanded', 'false')
        await expect(controls).toBeHidden()
      } else {
        await expect(controls).toBeVisible()
        await expect(expand).toBeHidden()
        await expect(button(controls, '网格')).toBeVisible()
        await expect(button(controls, '净宽提示')).toBeVisible()
      }
      await expectSinglePrimaryViewportControls(page)

      const requiredRatio = size.width === desktop.width ? 0.65 : 0.35
      await expect.poll(async () => (await measureUnobstructedCanvas(page)).unobstructedRatio)
        .toBeGreaterThan(requiredRatio)
      const { canvasArea } = await measureUnobstructedCanvas(page)
      const reachable = await largestReachableRectangle(page)
      expect(reachable.width, '连续可触达区的宽度').toBeGreaterThanOrEqual(120)
      expect(reachable.height, '连续可触达区的高度').toBeGreaterThanOrEqual(120)
      expect(reachable.width * reachable.height / canvasArea, '连续可触达区的画布占比').toBeGreaterThan(0.2)

      if (size.width <= 960) {
        await expand.click()
        await expect(controls).toBeVisible()
        await expect(button(controls, '网格')).toBeVisible()
        await expect(button(controls, '净宽提示')).toBeVisible()
        await expectSinglePrimaryViewportControls(page)
        await button(rail, '收起视口控制').click()
        await expect(controls).toBeHidden()
      }
    })
  }

  test.describe('手机触屏', () => {
    test.use({ hasTouch: true })

    for (const size of [{ width: 375, height: 667 }, { width: 390, height: 844 }]) {
      test(`${size.width}×${size.height} 八类主工具及画布落点可直接触达`, async ({ page }) => {
        await page.setViewportSize(size)
        await openBlankMap(page)
        const categories = tools(page).getByRole('button')
        await expect(categories).toHaveCount(toolNames.length)
        for (const [index, label] of toolNames.entries()) await expect(categories.nth(index)).toHaveAccessibleName(label)

        await button(tools(page), '道路桥梁').tap()
        await expect(canvas(page)).toHaveAttribute('data-tool', 'road')
        await canvas(page).tap()
        await expect(quick(page).getByRole('status')).toHaveText('已定 1 点')
        await expect(button(quick(page), '退一点')).toBeEnabled()
      })
    }
  })
})

test.describe('M1-2 布局切换保留编辑会话', () => {
  test.use({ viewport: desktop })

  test('20 次切换保留道路草稿、楼层、画布节点与撤销栈', async ({ page }) => {
    await openBlankMap(page)
    await button(page, '新增楼层').click()
    const floor = button(group(page, '楼层'), '2F')
    await expect(floor).toHaveAttribute('aria-pressed', 'true')
    await button(page, '适应画布').click()
    await button(tools(page), '地形水域').click()
    await dragMap(page, [14, 14], [34, 22])
    const initial = await readBlueprint(page)
    expect(initial.paths).toEqual([])

    await button(tools(page), '道路桥梁').click()
    await expect(button(group(quick(page), '路径形状'), '折线')).toHaveAttribute('aria-pressed', 'true')
    await clickMap(page, [18, 18])
    const draft = quick(page).getByRole('status')
    await expect(draft).toHaveText('已定 1 点')
    await expect(button(quick(page), '完成绘制')).toBeDisabled()
    await expect(button(page, '撤销')).toBeEnabled()
    await expect(button(page, '重做')).toBeDisabled()

    const originalCanvas = await canvas(page).elementHandle()
    try {
      await expectLayoutTogglePreservesState(page, 20, async () => {
        await expect(draft).toHaveText('已定 1 点')
        await expect(canvas(page)).toHaveAttribute('data-tool', 'road')
        await expect(floor).toHaveAttribute('aria-pressed', 'true')
        expect(await originalCanvas.evaluate((element, selector) =>
          element.isConnected && document.querySelector(selector) === element, canvasSelector)).toBe(true)
      })
    } finally {
      await originalCanvas.dispose()
    }

    await clickMap(page, [30, 18])
    await expect(draft).toHaveText('已定 2 点')
    await button(quick(page), '完成绘制').click()
    const completed = await readBlueprint(page)
    expect(completed.id).toBe(initial.id)
    expect(completed.paths).toHaveLength(1)
    expect(completed.paths[0]).toMatchObject({
      kind: 'road', floorId: initial.floors.find(item => item.index === 1)?.id,
      centerlineMm: [{ x: 18000, y: 18000 }, { x: 30000, y: 18000 }],
    })
    await button(page, '撤销').click()
    expect(await readBlueprint(page)).toEqual(initial)
    // The upper-floor slab and floor creation must still be the previous history entries.
    await button(page, '撤销').click()
    await button(page, '撤销').click()
    expect((await readBlueprint(page)).floors).toHaveLength(1)
  })

  test('侧栏与悬浮往返保留所选水域的流向编辑', async ({ page }) => {
    await openBlankMap(page)
    await button(page, '适应画布').click()
    await button(tools(page), '地形水域').click()
    await button(quick(page), '工具：水域').click()
    await dragMap(page, [16, 12], [32, 24])
    const initial = await readBlueprint(page)
    expect(initial.terrainAreas.filter(area => area.kind === 'water')).toHaveLength(1)

    await button(tools(page), '选择').click()
    await clickMap(page, [24, 18])
    await button(group(page, '工作区布局'), '侧栏').click()
    const water = page.getByRole('region', { name: '所选水域', exact: true })
    await expect(water.getByRole('combobox', { name: '流动方式', exact: true })).toHaveValue('still')
    const guide = button(water, '画引导线')
    await guide.click()
    const assertEditingFluid = async () => {
      await expect(canvas(page)).toHaveAttribute('data-tool', 'draw-guide')
      await expect(quick(page).getByRole('status')).toHaveText('在水域内从上游拖到下游')
      await expect(button(quick(page), '完成水域编辑')).toBeEnabled()
    }
    await assertEditingFluid()
    await expectLayoutTogglePreservesState(page, 6, assertEditingFluid)
    await expect(workspace(page)).toHaveAttribute('data-layout', 'professional')
    await expect(guide).toHaveAttribute('aria-pressed', 'true')
    await button(quick(page), '取消水域编辑').click()
    await expect(canvas(page)).toHaveAttribute('data-tool', 'select')
    expect(await readBlueprint(page)).toEqual(initial)
  })

  test('手动固定工具设置后换工具保持打开，收起后恢复自动行为', async ({ page }) => {
    await openBlankMap(page)
    const panel = settings(page)
    await button(tools(page), '地形水域').click()
    await expect(panel).toBeHidden()
    await button(quick(page), '全部设置').click()
    await expect(panel).toBeVisible()
    await expect(canvas(page)).toHaveAttribute('data-tool', 'terrain')

    await button(tools(page), '道路桥梁').click()
    await expect(panel).toBeVisible()
    await expect(panel.getByText('道路桥梁', { exact: true })).toBeVisible()
    await expect(canvas(page)).toHaveAttribute('data-tool', 'road')
    await button(panel, '收起工具设置').click()
    await expect(panel).toBeHidden()

    await button(tools(page), '物品棋子').click()
    await expect(panel).toBeVisible()
    await button(tools(page), '地形水域').click()
    await expect(canvas(page)).toHaveAttribute('data-tool', 'terrain')
    await expect(panel).toBeHidden()
  })
})

test.describe('M2 活分区、陈设与物件微变体', () => {
  test.use({ viewport: desktop })

  test('背景森林直绘、玩家可见、单步撤销重做与解除自动填充', async ({ page }) => {
    await openBlankMap(page)
    await button(page, '适应画布').click()
    const blank = await readBlueprint(page)
    expect(blank.floors[0].boundsMm).toEqual({ x: 0, y: 0, width: 48000, height: 36000 })
    expect(blank.terrainAreas).toMatchObject([{ id: 'base-ground', kind: 'ground' }])
    expect(blank.districts ?? []).toEqual([])
    expect(blank.props).toEqual([])
    await expect(button(page, '撤销')).toBeDisabled()

    await button(tools(page), '分区填充').click()
    const drawing = group(quick(page), '画分区')
    await button(drawing, '森林').click()
    const backdrop = button(drawing, '背景景观')
    const solid = button(drawing, '实体阻挡')
    await expect(backdrop).toHaveAttribute('aria-pressed', 'true')
    await expect(solid).toHaveAttribute('aria-pressed', 'false')
    await solid.click()
    await expect(solid).toHaveAttribute('aria-pressed', 'true')
    await expect(backdrop).toHaveAttribute('aria-pressed', 'false')
    await backdrop.click()
    await expect(backdrop).toHaveAttribute('aria-pressed', 'true')
    await expect(button(drawing, '矩形')).toHaveAttribute('aria-pressed', 'true')
    await expect(canvas(page)).toHaveAttribute('data-intent', 'drawDistrict')

    await dragMap(page, [15, 10], [33, 26])
    const planted = await readBlueprint(page)
    expect(planted.terrainAreas).toHaveLength(blank.terrainAreas.length + 1)
    expect(planted.terrainAreas).toEqual(expect.arrayContaining(blank.terrainAreas))
    const [ground] = planted.terrainAreas.filter(area => !blank.terrainAreas.some(base => base.id === area.id))
    expect(ground).toMatchObject({ kind: 'ground', polygonMm: expect.arrayContaining([
      { x: 15000, y: 10000 }, { x: 33000, y: 10000 }, { x: 33000, y: 26000 }, { x: 15000, y: 26000 },
    ]) })
    expect(planted.districts).toHaveLength(1)
    expect(planted.districts?.[0]).toMatchObject({ kind: 'forest', areaId: ground.id })
    const trees = planted.props.filter(prop => prop.category === 'pine-tree' || prop.category === 'broadleaf-tree')
    expect(trees.length).toBeGreaterThan(1)
    for (const tree of trees) {
      expect(tree).toMatchObject({ layer: 'canopy', visibility: 'public', publicBackdrop: true })
    }

    const audience = group(page, '受众')
    await button(audience, '玩家').click()
    await expect(page.getByLabel('玩家战术地图', { exact: true })).toBeVisible()
    await expect(quick(page)).toHaveText('玩家视图 · 只读')
    const playerCounts = page.locator('.sw-map-counts')
    await expect(playerCounts).toBeVisible()
    await expect(playerCounts).toHaveText(`房间 0 · 物件 ${planted.props.length}`)
    await button(audience, '主持人 GM').click()

    await button(page, '撤销').click()
    expect(await readBlueprint(page)).toEqual(blank)
    await expect(button(page, '撤销')).toBeDisabled()
    await button(page, '重做').click()
    expect(await readBlueprint(page)).toEqual(planted)

    await button(page, '适应画布').click()
    await clickMap(page, [15.25, 10.25])
    const edit = group(quick(page), '编辑分区')
    await expect(button(edit, '森林')).toHaveAttribute('aria-pressed', 'true')
    const detach = button(edit, '解除自动填充（保留实体）')
    await detach.click()
    await expect(detach).toBeHidden()
    const detached = await readBlueprint(page)
    expect(detached.districts ?? []).toEqual([])
    expect(detached.terrainAreas).toEqual(planted.terrainAreas)
    expect(detached.props).toEqual(planted.props)
    await button(page, '撤销').click()
    expect(await readBlueprint(page)).toEqual(planted)
  })

  test('6×5 米有门房间一键陈设，家具与暖光一起撤销和重做', async ({ page }) => {
    await openBlankMap(page, 'indoor')
    await button(page, '适应画布').click()
    await button(tools(page), '室内建筑').click()
    await expect(canvas(page)).toHaveAttribute('data-tool', 'room')
    await dragMap(page, [21, 15], [27, 20])
    await button(quick(page), '工具：门').click()
    await clickMap(page, [24, 20])
    await button(tools(page), '选择').click()
    await clickMap(page, [24, 17])

    const emptyRoom = await readBlueprint(page)
    expect(emptyRoom.rooms).toHaveLength(1)
    const room = emptyRoom.rooms[0]
    const xs = room.polygonMm.map(point => point.x)
    const ys = room.polygonMm.map(point => point.y)
    expect(Math.max(...xs) - Math.min(...xs)).toBe(6000)
    expect(Math.max(...ys) - Math.min(...ys)).toBe(5000)
    const openings = emptyRoom.walls.filter(wall => wall.roomIds.includes(room.id)).flatMap(wall => wall.openings)
    expect(openings).toMatchObject([{ kind: 'door' }])
    expect(emptyRoom.props).toEqual([])
    expect(emptyRoom.lights).toEqual([])

    const furnishing = group(quick(page), '一键陈设')
    const purpose = furnishing.getByRole('combobox', { name: '陈设用途', exact: true })
    await purpose.selectOption({ label: '卧室' })
    await expect(purpose).toHaveValue('bedroom')
    await purpose.selectOption({ label: '酒馆' })
    await expect(purpose).toHaveValue('tavern')
    await button(furnishing, '一键陈设').click()
    const furnished = await readBlueprint(page)
    expect(furnished.props.length).toBeGreaterThan(0)
    expect(furnished.lights.length).toBeGreaterThan(0)
    for (const prop of furnished.props) expect(prop).toMatchObject({ roomId: room.id, floorId: room.floorId })
    for (const light of furnished.lights) {
      expect(light).toMatchObject({ roomId: room.id, floorId: room.floorId, color: '#ffbd75' })
    }
    await button(page, '撤销').click()
    expect(await readBlueprint(page)).toEqual(emptyRoom)
    await button(page, '重做').click()
    expect(await readBlueprint(page)).toEqual(furnished)
  })

  test('同族六个微变体可选择，连续放置采用不同随机旋转和微缩放', async ({ page }) => {
    await openBlankMap(page, 'indoor')
    await button(page, '适应画布').click()
    await button(tools(page), '物品棋子').click()
    const catalog = settings(page).getByRole('region', { name: '物件目录', exact: true })
    await catalog.getByRole('searchbox', { name: '搜索物件', exact: true }).fill('木架长桌')
    await button(catalog, '木架长桌').click()
    await expect(button(catalog, '木架长桌')).toHaveAttribute('aria-pressed', 'true')
    await quick(page).getByLabel('连续放置', { exact: true }).check()

    const random = group(settings(page), '单件随机化')
    const variants = group(random, '微变体快选')
    await expect(variants.getByRole('button')).toHaveCount(6)
    for (let slot = 1; slot <= 6; slot++) {
      const variant = button(variants, `微变体 ${slot}`)
      await variant.click()
      await expect(variant).toHaveAttribute('aria-pressed', 'true')
    }
    const rotation = random.getByRole('checkbox', { name: '随机旋转', exact: true })
    const scale = random.getByRole('checkbox', { name: '随机微缩放', exact: true })
    await rotation.check()
    await scale.check()
    const reroll = button(random, '重抽种子')
    await expect(reroll).toHaveAttribute('title', '当前种子 1')
    await reroll.click()
    await expect(reroll).toHaveAttribute('title', '当前种子 2')

    await button(variants, '微变体 2').click()
    await expect(button(variants, '微变体 2')).toHaveAttribute('aria-pressed', 'true')
    await clickMap(page, [20, 18])
    await button(variants, '微变体 5').click()
    await expect(button(variants, '微变体 5')).toHaveAttribute('aria-pressed', 'true')
    await clickMap(page, [28, 18])
    await expect(canvas(page)).toHaveAttribute('data-tool', 'prop')

    const { props } = await readBlueprint(page)
    expect(props).toMatchObject([
      { category: 'trestle-table', modelVariant: 1, scale: expect.any(Number) },
      { category: 'trestle-table', modelVariant: 4, scale: expect.any(Number) },
    ])
    expect(props[0].modelSeed).not.toBe(props[1].modelSeed)
    expect(props[0].rotationDeg).not.toBe(props[1].rotationDeg)
    expect(props[0].scale).not.toBe(props[1].scale)
  })
})
