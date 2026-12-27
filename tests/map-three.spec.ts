import { expect, test, type Page } from '@playwright/test'
import { createBlankWorld, WorldStore, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { allowLongThreeSequence, chooseMapTool, createBlankMap, expectThreeReady, openBlueprint, useSidebarLayout } from './home-actions'

useSidebarLayout()

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭' }).click()
  return doc
}

test('keeps the plan editable while loading 3D and resumes the same canvas after a trip to 2D', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const plan = page.getByLabel('编辑战术地图', { exact: true })
  const canvas = page.locator('.sw-three-host canvas')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/(?:render-three-[^/?]+\.js|v2\/render\/three\/index\.ts)(\?|$)/, async route => {
    await gate
    await route.continue()
  })
  await page.goto('./')
  await createBlankMap(page)
  await chooseMapTool(page, '地形')
  await chooseMapTool(page, '雕塑')
  const box = (await plan.boundingBox())!
  await button('3D 沙盘').click()
  await expect(button('3D 沙盘')).toHaveAttribute('aria-busy', 'true')
  await expect(page.getByRole('group', { name: '视图模式' }).getByRole('status')).toHaveText('正在切换到 3D')
  await expect(plan).toBeVisible()
  expect(await plan.boundingBox()).toEqual(box)
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  release()
  await canvas.waitFor({ state: 'attached' })
  await page.mouse.move(x + 40, y, { steps: 15 })
  await expect(plan).toBeVisible()
  await expect(canvas).toBeHidden()
  await page.mouse.up()
  await expect(canvas).toBeVisible()
  await expect(button('3D 沙盘')).not.toHaveAttribute('aria-busy')
  await expect(plan).toHaveCount(0)
  expect((await blueprint(page)).floors[0].heightfield).toBeDefined()
  const original = (await canvas.elementHandle())!
  await button('2D 平面').click()
  await expect(canvas).toBeHidden()
  expect(await page.evaluate(() => window.__sceneweave3dMetrics)).toBeUndefined()
  await button('撤销').click()
  await button('3D 沙盘').click()
  await expect(canvas).toBeVisible()
  expect(await original.evaluate(el => el === document.querySelector('.sw-three-host canvas'))).toBe(true)
  expect((await blueprint(page)).floors[0].heightfield).toBeUndefined()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('uses the editor camera for a terrain prop drag when water reflections are active', async ({ page }) => {
  allowLongThreeSequence(page, 4)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('.sw-showcase-item').filter({ hasText: '溪岸巡林补给站' }).locator('button').first().click()
  const before = await blueprint(page)
  await button('3D 沙盘').click()
  await expectThreeReady(page)
  await button('分屏').click()
  await chooseMapTool(page, '选择')
  const rock = before.props.find(prop => prop.category === 'boulder')!
  const bounds = before.floors[0].boundsMm
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '适应画布', exact: true }).click()
  const plan = (await page.getByLabel('编辑战术地图', { exact: true }).boundingBox())!
  const scale = Math.min((plan.width - 56) / bounds.width, (plan.height - 56) / bounds.height)
  await page.mouse.click(plan.x + plan.width / 2 + (rock.positionMm.x - bounds.x - bounds.width / 2) * scale,
    plan.y + plan.height / 2 + (rock.positionMm.y - bounds.y - bounds.height / 2) * scale)
  await expect(page.getByLabel('物件名称', { exact: true })).toHaveValue(rock.name)
  const scene = (await page.locator('.sw-three-host canvas').boundingBox())!
  const x = scene.x + scene.width * .48, y = scene.y + scene.height * .72
  await page.keyboard.down('Shift')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 16, y + 15, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await button('2D 平面').click()
  const after = await blueprint(page)
  expect(after.props.find(prop => prop.id === rock.id)?.positionMm).not.toEqual(rock.positionMm)
  expect(after.props.filter(prop => prop.id !== rock.id)).toEqual(before.props.filter(prop => prop.id !== rock.id))
  await button('撤销').click()
  expect(await blueprint(page)).toEqual(before)
})

test('a passing cursor and a cancelled download do not allocate a WebGL context', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const chunk = /\/(?:render-three-[^/?]+\.js|v2\/render\/three\/index\.ts)(\?|$)/
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let requested = false
  await page.route(chunk, async route => {
    requested = true
    await gate
    await route.continue()
  })
  await page.goto('./')
  await createBlankMap(page)
  const contexts = await page.evaluateHandle(() => {
    const allocated: string[] = []
    HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
      apply(target, canvas, args) {
        if (args[0] === 'webgl2') allocated.push(canvas.className)
        return Reflect.apply(target, canvas, args)
      },
    })
    return allocated
  })
  await button('3D 沙盘').evaluate(el => {
    for (const type of ['pointerover', 'pointerout']) el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }))
  })
  await page.waitForTimeout(250)
  expect(requested).toBe(false)
  await page.keyboard.press('Shift+3')
  await expect.poll(() => requested).toBe(true)
  await page.keyboard.press('Shift+1')
  await expect(page.locator('.sw-viewport-3d')).toHaveCount(0)
  release()
  await page.waitForLoadState('networkidle')
  await expect(button('2D 平面')).toHaveAttribute('aria-pressed', 'true')
  expect(await contexts.jsonValue()).toEqual([])
  await page.keyboard.press('Shift+3')
  await expect(page.locator('.sw-three-host canvas')).toBeVisible()
  expect(await contexts.jsonValue()).toHaveLength(1)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('preheated GM content is discarded before player entry and paused views expire', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
  for (const visibility of ['public', 'gm'] as const) {
    store.addProp({ floorId: 'ground', name: visibility, positionMm: { x: visibility === 'gm' ? 4000 : 6000, y: 4000 },
      sizeMm: { width: 400, depth: 400, height: 600 }, elevationMm: 0, rotationDeg: 0, category: 'crate', layer: 'object', visibility })
  }
  await page.clock.install()
  await page.goto('./')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('导入地图 / 工程').click()])
  await chooser.setFiles({ name: 'boxes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(store.getSnapshot())) })
  await expect(page.locator('.sw-map-counts')).toContainText('物件 2')
  await button('3D 沙盘').hover()
  const canvas = page.locator('.sw-three-host canvas')
  await canvas.waitFor({ state: 'attached' })
  await expect(page.locator('.sw-viewport-3d')).toHaveAttribute('data-preparing', 'false', { timeout: 30000 })
  const gm = (await canvas.elementHandle())!
  await button('玩家').click()
  await expect(page.getByLabel('玩家战术地图')).toBeVisible()
  await expect(canvas).toHaveCount(0)
  await page.keyboard.press('Shift+3')
  await expect(canvas).toBeVisible()
  expect(await gm.evaluate(el => el.isConnected)).toBe(false)
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().propCount)).toBe(1)
  await page.keyboard.press('Shift+1')
  await expect(canvas).toBeHidden()
  await expect(canvas).toHaveCount(1)
  await page.clock.fastForward(61_000)
  await expect(canvas).toHaveCount(0)
  await expect(page.getByLabel('玩家战术地图')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('an intentional 3D hover prepares a paused canvas and picks up subsequent plan edits on entry', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('./')
  await createBlankMap(page)
  const plan = page.getByLabel('编辑战术地图', { exact: true })
  const box = (await plan.boundingBox())!
  const canvas = page.locator('.sw-three-host canvas')
  await button('3D 沙盘').hover()
  await canvas.waitFor({ state: 'attached' })
  await expect(page.locator('.sw-viewport-3d')).toHaveAttribute('data-preparing', 'false', { timeout: 30000 })
  await expect(canvas).toBeHidden()
  const paused = (await canvas.elementHandle())!
  await expect(button('2D 平面')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  expect(await plan.boundingBox()).toEqual(box)
  expect(await page.evaluate(() => window.__sceneweave3dMetrics)).toBeUndefined()
  await chooseMapTool(page, '物件')
  await page.getByLabel('连续放置').check()
  await button('木架长桌').click()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('.sw-map-counts')).toContainText('物件 1')
  await page.keyboard.press('Shift+3')
  await expect(canvas).toBeVisible()
  expect(await paused.evaluate(el => el === document.querySelector('.sw-three-host canvas'))).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().propCount)).toBe(1)
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().propCount)).toBe(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`hands input to the new canvas immediately with motion set to ${reducedMotion}`, async ({ page }) => {
    test.slow()
    await page.emulateMedia({ reducedMotion })
    await page.goto('./')
    await createBlankMap(page)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const exits = await page.locator('.sw-viewport').evaluateHandle(viewport => {
      const states: string[] = []
      // Record at the DOM change itself so even a single frame is checked.
      new MutationObserver(() => {
        const pane = document.querySelector<HTMLElement>('[data-leaving]')
        if (!pane) return
        const inert = pane.inert && pane.getAttribute('aria-hidden') === 'true' && getComputedStyle(pane).pointerEvents === 'none'
        states.push(inert ? pane.classList.contains('sw-viewport-2d') ? '2d' : '3d' : 'interactive')
      }).observe(viewport, { attributes: true, attributeFilter: ['data-leaving'], subtree: true })
      return states
    })
    await button('3D 沙盘').click()
    await expect(page.getByLabel('3D 工具')).toBeVisible()
    await button('2D 平面').click()
    await expect(page.getByLabel('编辑战术地图', { exact: true })).toBeVisible()
    await page.keyboard.press('Shift+3')
    await expect(page.getByLabel('3D 工具')).toBeVisible()
    await button('玩家').click()
    await expect(page.getByLabel('3D 工具')).toHaveCount(0)
    await expect(page.locator('[data-leaving]')).toHaveCount(0)
    await expect(page.locator('.sw-three-host canvas')).toBeVisible()
    expect(await exits.jsonValue()).toEqual(reducedMotion === 'reduce' ? [] : ['2d', '3d', '2d'])
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
}

test('switching to 3D keeps the editing centre of a manually zoomed and panned plan', async ({ page }) => {
  test.slow()
  await page.goto('./')
  await createBlankMap(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const plan = page.getByLabel('编辑战术地图', { exact: true })
  const canvas = page.locator('.sw-three-host canvas')
  await chooseMapTool(page, '物件')
  await page.getByLabel('连续放置').check()
  await button('木架长桌').click()
  for (const offset of [136, -78]) {
    await button('放大').click()
    const box = (await plan.boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.keyboard.down('Space')
    await page.mouse.down()
    await page.mouse.move(x + offset, y + 30, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Space')
    await page.keyboard.down('Alt')
    await page.mouse.click(x, y)
    await page.keyboard.up('Alt')
    await page.keyboard.press('Shift+3')
    await expect(canvas).toBeVisible()
    // The first visible surface must accept a stamp when a tool is armed.
    expect(await canvas.evaluate(el => el.closest<HTMLElement>('.sw-viewport-3d')?.dataset.preparing)).toBe('false')
    await page.getByLabel('3D 放置面').selectOption('ground')
    const frame = (await canvas.boundingBox())!
    await page.mouse.click(frame.x + frame.width / 2, frame.y + frame.height / 2)
    const { props } = await blueprint(page)
    const [flat, solid] = props.slice(-2).map(prop => prop.positionMm)
    expect(Math.hypot(flat.x - solid.x, flat.y - solid.y)).toBeLessThan(50)
    await button('2D 平面').click()
  }
  const { props } = await blueprint(page)
  expect(props).toHaveLength(4)
  expect(Math.abs(props[0].positionMm.x - props[2].positionMm.x)).toBeGreaterThan(500)
})

test('panning and zooming the sandbox carries its ground centre back to the plan', async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await chooseMapTool(page, '物件')
  await page.getByLabel('连续放置').check()
  await button('木架长桌').click()
  await button('3D 沙盘').click()
  await page.getByLabel('3D 放置面').selectOption('ground')
  const frame = (await page.locator('.sw-three-host canvas').boundingBox())!
  const x = frame.x + frame.width / 2, y = frame.y + frame.height / 2
  await page.mouse.move(x, y)
  await page.mouse.wheel(0, -440)
  await page.mouse.down()
  await page.mouse.move(x + 160, y, { steps: 8 })
  await page.mouse.up()
  await page.evaluate(async () => {
    for (let i = 0; i < 85; i++) await new Promise(requestAnimationFrame)
  })
  await page.mouse.click(x, y)
  await button('2D 平面').click()
  const box = (await page.getByLabel('编辑战术地图', { exact: true }).boundingBox())!
  await page.keyboard.down('Alt')
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.up('Alt')
  const { props, floors } = await blueprint(page)
  expect(props).toHaveLength(2)
  const [solid, flat] = props.map(prop => prop.positionMm)
  const { x: left, y: top, width, height } = floors[0].boundsMm
  expect(Math.hypot(solid.x - left - width / 2, solid.y - top - height / 2)).toBeGreaterThan(500)
  expect(Math.hypot(flat.x - solid.x, flat.y - solid.y)).toBeLessThan(50)
})

test('rapid stamps, undo and redo keep one live WebGL canvas and one prop per command', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('./')
  await createBlankMap(page, 'outdoor')
  await button('3D 沙盘').click()
  await page.getByLabel('3D 工具').selectOption('prop')
  await page.getByLabel('连续放置').check()
  await button('木架长桌').click()
  await page.getByLabel('3D 放置面').selectOption('ground')
  const canvas = page.locator('.sw-three-host canvas')
  const original = (await canvas.elementHandle())!
  // Even assigning the existing dimensions wipes the bitmap. Also catch
  // a transient loading state or disappearing pane between two assertions.
  const flashes = await canvas.evaluateHandle(element => {
    const errors: string[] = []
    const mutations = new MutationObserver(rows => {
      for (const row of rows) errors.push(row.attributeName!)
    })
    mutations.observe(element, { attributes: true, attributeFilter: ['width', 'height'] })
    mutations.observe(element.closest('.sw-viewport-3d')!, { attributes: true, attributeFilter: ['hidden', 'data-preparing'] })
    element.addEventListener('webglcontextlost', () => errors.push('context lost'))
    return errors
  })
  const box = (await canvas.boundingBox())!
  const count = () => page.evaluate(() => window.__sceneweave3dMetrics?.().propCount)
  for (let i = 0; i < 6; i++) await page.mouse.click(box.x + box.width * (0.36 + 0.04 * i), box.y + box.height * 0.51)
  await expect.poll(count).toBe(6)
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+z')
  await expect.poll(count).toBe(0)
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+y')
  await expect.poll(count).toBe(6)
  await page.waitForFunction(() => window.__sceneweave3dMetrics?.().refining !== true)
  expect(await original.evaluate(el => el === document.querySelector('.sw-three-host canvas'))).toBe(true)
  expect(await flashes.jsonValue()).toEqual([])
  expect(new Set((await blueprint(page)).props.map(prop => prop.id)).size).toBe(6)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('places an object with the 3D camera, adjusts it and uses the same undo history on the 2D map', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('./')
  await createBlankMap(page)
  await button('3D 沙盘').click()
  await page.getByLabel('3D 工具').selectOption('prop')
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0)).toBeGreaterThan(0)
  const canvas = page.locator('.sw-three-host canvas')
  const frame = (await canvas.boundingBox())!
  const clickScene = (x: number, y: number) => page.mouse.click(frame.x + frame.width * x, frame.y + frame.height * y)
  await button('木架长桌').click()
  await page.getByLabel('3D 放置面').selectOption('ground')
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2)
  await page.keyboard.press('r')
  await expect(button('旋转印章')).toHaveText('旋转 45°')
  await expect(page.locator('.sw-map-counts')).toContainText('物件 0')
  await clickScene(.5, .5)
  await expect(page.locator('.sw-map-counts')).toContainText('物件 1')
  const table = (await blueprint(page)).props[0]
  expect(table.category).toBe('trestle-table')
  expect(table.rotationDeg).toBe(45)
  await expect(page.getByLabel('物件名称')).toBeVisible()
  const coverage = await page.getByAltText('物件俯视预览').evaluate(async (image: HTMLImageElement) => {
    await image.decode()
    const context = document.createElement('canvas').getContext('2d')!
    context.drawImage(image, 0, 0, 32, 32)
    const pixels = context.getImageData(0, 0, 32, 32).data
    return pixels.filter((value, i) => i % 4 === 3 && value > 127).length / (32 * 32)
  })
  expect(coverage).toBeGreaterThan(0.05)
  expect(coverage).toBeLessThan(0.85)
  await button('+15°').click()
  await button('+0.1 米').click()
  await expect(page.getByText(/该高度没有支撑平面/)).toBeVisible()
  await page.getByLabel('允许悬空', { exact: true }).check()
  await button('+0.1 米').click()
  await button('2D 平面').click()
  await expect(page.locator('.sw-canvas2d')).toBeVisible()
  expect((await blueprint(page)).props[0]).toMatchObject({ id: table.id, rotationDeg: 60, airborne: true, elevationMm: table.elevationMm + 100 })
  await button('撤销').click()
  await button('撤销').click()
  await button('撤销').click()
  expect((await blueprint(page)).props[0]).toEqual(table)
  await button('撤销').click()
  await expect(page.locator('.sw-map-counts')).toContainText('物件 0')
  await button('重做').click()
  expect((await blueprint(page)).props[0]).toEqual(table)
})

test('places a room and sculpts ground directly in 3D while camera drags do not commit edits', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('./')
  await createBlankMap(page)
  await button('3D 沙盘').click()
  const tools = page.getByLabel('3D 工具')
  await tools.selectOption('room')
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0)).toBeGreaterThan(0)
  const canvas = page.locator('.sw-three-host canvas')
  const frame = (await canvas.boundingBox())!
  const x = (n: number) => frame.x + frame.width * n
  const y = (n: number) => frame.y + frame.height * n
  await page.mouse.click(x(.42), y(.46))
  await expect(page.locator('.sw-ws-hint')).toContainText('请点选对角')
  await page.mouse.click(x(.58), y(.51))
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
  await button('撤销').click()
  await expect(page.locator('.sw-map-counts')).toContainText('房间 0')
  await button('结束绘制').click()
  await expect(tools).toHaveValue('select')
  await tools.selectOption('terrain-sculpt')
  await page.mouse.move(x(.48), y(.50))
  await page.mouse.down()
  await page.mouse.move(x(.52), y(.50), { steps: 5 })
  await page.mouse.up()
  expect((await blueprint(page)).floors[0].heightfield).toBeUndefined()
  await page.mouse.click(x(.5), y(.5))
  expect((await blueprint(page)).floors[0].heightfield).toBeDefined()
  await button('撤销').click()
  expect((await blueprint(page)).floors[0].heightfield).toBeUndefined()
  await button('玩家').click()
  await expect(tools).toHaveCount(0)
})
