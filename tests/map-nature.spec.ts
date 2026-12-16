import { expect, test, type Locator, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { openBlueprint } from './home-actions'

type MetrePoint = readonly [number, number]
const width = 12
const height = 8
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const tabs = (page: Page) => page.getByRole('navigation', { name: '编辑类别' })
const terrainPanel = (page: Page) => page.getByRole('region', { name: '自然地表', exact: true })

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return doc
}

async function openMap(page: Page) {
  await page.goto('./')
  await button(page, '新建地图').click()
  const dialog = page.getByRole('dialog', { name: '新建地图' })
  await dialog.getByRole('button', { name: '空白地图', exact: true }).click()
  await dialog.getByLabel('宽度（米）').fill(String(width))
  await dialog.getByLabel('深度（米）').fill(String(height))
  await button(page, '创建地图').click()
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
}

async function editNumber(scope: Locator, label: string, value: number) {
  const input = scope.getByRole('spinbutton', { name: label, exact: true })
  await input.fill(String(value))
  await input.press('Enter')
}

async function drag(page: Page, points: readonly MetrePoint[], cancel = false) {
  const box = (await page.getByLabel('编辑战术地图').boundingBox())!
  const scale = Math.min((box.width - 56) / width, (box.height - 56) / height, 260)
  const move = ([x, y]: MetrePoint, steps = 1) => page.mouse.move(
    box.x + box.width / 2 + (x - width / 2) * scale, box.y + box.height / 2 + (y - height / 2) * scale, { steps })
  await move(points[0])
  await page.mouse.down()
  for (const point of points.slice(1)) await move(point, 8)
  if (cancel) await page.keyboard.press('Escape')
  await page.mouse.up()
}

async function editorPixel(page: Page, location: MetrePoint) {
  return page.getByLabel('编辑战术地图').evaluate(async (element: HTMLCanvasElement, { point, width, height }) => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const box = element.getBoundingClientRect()
    const scale = Math.min((box.width - 56) / width, (box.height - 56) / height, 260)
    const x = (box.width / 2 + (point[0] - width / 2) * scale) * element.width / box.width
    const y = (box.height / 2 + (point[1] - height / 2) * scale) * element.height / box.height
    return Array.from(element.getContext('2d')!.getImageData(x, y, 1, 1).data)
  }, { point: location, width, height })
}

async function playerImagePixel(page: Page, point: MetrePoint) {
  await button(page, '玩家图').click()
  const dialog = page.getByRole('dialog', { name: '玩家图预览' })
  const image = dialog.getByAltText('玩家版地图')
  await expect(image).toBeVisible()
  const pixel = await image.evaluate(async (element: HTMLImageElement, unitPoint) => {
    await element.decode()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(element, Math.floor(element.naturalWidth * unitPoint[0]), Math.floor(element.naturalHeight * unitPoint[1]), 1, 1, 0, 0, 1, 1)
    return Array.from(ctx.getImageData(0, 0, 1, 1).data)
  }, [point[0] / width, point[1] / height])
  await expect(dialog.getByRole('link', { name: '下载玩家图 PNG' })).toHaveAttribute('href', await image.getAttribute('src') ?? '')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return pixel
}

test('edits the current floor, keeps a single brush edit, and shares seasons with Atmosphere', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 810 })
  await openMap(page)
  await button(page, '工具：地形').click()
  const panel = terrainPanel(page)
  const toggle = panel.getByLabel('启用本层自然地表')
  await button(page, '适应画布').click()
  expect((await blueprint(page)).floors[0].nature).toBeUndefined()
  const location = [6.3, 4.4] as const
  const legacy = await editorPixel(page, location)
  await toggle.check()
  await panel.getByLabel('地貌预设').selectOption('snow')
  const snow = await editorPixel(page, location)
  expect(snow).not.toEqual(legacy)
  await panel.getByRole('button', { name: '地表画笔' }).click()
  await panel.getByLabel('画笔地貌').selectOption('sand')
  const path = [[3.2, 4.4], [6.3, 4.4], [9.3, 4.4]] as const
  await drag(page, path, true)
  await expect(page.getByLabel('编辑战术地图')).toHaveAttribute('data-tool', 'nature-brush')
  expect((await blueprint(page)).floors[0].nature?.strokes).toEqual([])
  await drag(page, path)
  const stroke = (await blueprint(page)).floors[0].nature?.strokes[0]
  expect(stroke).toMatchObject({ kind: 'biome', biome: 'sand', radiusMm: 1800, strength: 1 })
  expect(stroke?.pointsMm.length).toBeGreaterThan(2)
  expect(await editorPixel(page, location)).not.toEqual(snow)
  await button(page, '撤销').click()
  expect((await blueprint(page)).floors[0].nature?.strokes).toEqual([])
  await button(page, '重做').click()
  expect((await blueprint(page)).floors[0].nature?.strokes).toEqual([stroke])

  await panel.getByText('植被、风与地表状态', { exact: true }).click()
  await editNumber(panel, '草高（米） 精确值', 0.8)
  await panel.getByLabel('草尖颜色').fill('#d9a852')
  await tabs(page).getByRole('button', { name: '场景', exact: true }).click()
  await page.getByRole('combobox', { name: '季节', exact: true }).selectOption('summer')
  await tabs(page).getByRole('button', { name: '属性', exact: true }).click()
  await expect(panel.getByLabel('地表季节')).toHaveValue('summer')
  const summer = (await blueprint(page)).floors[0].nature!
  expect(summer.grass).toMatchObject({ heightMm: 800, tipColor: '#d9a852' })
  expect(summer.strokes).toEqual([stroke])
  await panel.getByText('植被、风与地表状态', { exact: true }).click()
  await panel.getByRole('button', { name: '恢复预设参数' }).click()
  const reset = (await blueprint(page)).floors[0].nature!
  expect(reset.grass).not.toEqual(summer.grass)
  expect(reset).toMatchObject({ seed: summer.seed, season: 'summer', strokes: [stroke] })
  await button(page, '撤销').click()

  await toggle.uncheck()
  expect(await editorPixel(page, location)).toEqual(legacy)
  expect((await blueprint(page)).floors[0].nature).toEqual({ ...summer, enabled: false })
  await button(page, '新增楼层').click()
  await expect(toggle).not.toBeChecked()
  expect((await blueprint(page)).floors[1].nature).toBeUndefined()
  await button(page, '1F').click()
  await toggle.check()
  expect((await blueprint(page)).floors[0].nature).toEqual(summer)
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await button(page, '继续编辑').click()
  expect((await blueprint(page)).floors[0].nature).toEqual(summer)
})

test('previews slider and precision input locally, commits once, and reuses ground tiles while panning', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 810 })
  await page.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.putImageData
    CanvasRenderingContext2D.prototype.putImageData = function (this: CanvasRenderingContext2D,
      data: ImageData, x: number, y: number, ...dirty: number[]) {
      if (!this.canvas.isConnected) performance.mark('terrain-tile-painted')
      Reflect.apply(paint, this, [data, x, y, ...dirty])
    }
    const clear = CanvasRenderingContext2D.prototype.clearRect
    CanvasRenderingContext2D.prototype.clearRect = function (...args: Parameters<typeof clear>) {
      if (this.canvas.getAttribute('aria-label') === '编辑战术地图') performance.mark('terrain-frame')
      clear.apply(this, args)
    }
  })
  const counts = () => page.evaluate(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    return { tiles: performance.getEntriesByName('terrain-tile-painted').length, frames: performance.getEntriesByName('terrain-frame').length }
  })
  await openMap(page)
  await button(page, '工具：地形').click()
  await button(page, '适应画布').click()
  const panel = terrainPanel(page)
  await panel.getByLabel('启用本层自然地表').check()
  await panel.getByText('植被、风与地表状态', { exact: true }).click()
  const slider = panel.getByRole('slider', { name: '草密度（%）', exact: true })
  const number = panel.getByRole('spinbutton', { name: '草密度（%） 精确值', exact: true })
  const initial = await blueprint(page)
  const baseline = await number.inputValue()
  await slider.scrollIntoViewIfNeeded()
  const box = (await slider.boundingBox())!
  const moveSlider = (ratio: number, steps = 1) => page.mouse.move(box.x + ratio * box.width, box.y + box.height / 2, { steps })
  const paintBefore = await counts()
  expect(paintBefore.tiles).toBeGreaterThan(0)
  await moveSlider(0.22)
  await page.mouse.down()
  await moveSlider(0.92, 8)
  const preview = await slider.inputValue()
  expect(Number(preview)).toBeGreaterThan(Number(baseline))
  await expect(number).toHaveValue(preview)
  expect((await counts()).tiles).toBe(paintBefore.tiles)
  await page.keyboard.press('Escape')
  await moveSlider(0.55, 8)
  await page.mouse.up()
  await expect(slider).toHaveValue(baseline)
  await expect(number).toHaveValue(baseline)
  expect(await blueprint(page)).toEqual(initial)

  await moveSlider(0.13)
  await page.mouse.down()
  await moveSlider(0.42, 8)
  const committed = await number.inputValue()
  expect(Number(committed)).toBeLessThan(Number(baseline))
  await page.mouse.up()
  expect((await blueprint(page)).floors[0].nature?.grass.density).toBe(Number(committed) / 100)
  await button(page, '撤销').click()
  await expect(slider).toHaveValue(baseline)
  await expect(number).toHaveValue(baseline)
  expect(await blueprint(page)).toEqual(initial)
  await button(page, '重做').click()
  await expect(number).toHaveValue(committed)

  const heightSlider = panel.getByRole('slider', { name: '草高（米）', exact: true })
  const heightNumber = panel.getByRole('spinbutton', { name: '草高（米） 精确值', exact: true })
  await heightNumber.fill('0.417')
  await expect(heightSlider).toHaveValue('0.417')
  await expect(heightSlider).toHaveAttribute('aria-valuetext', '0.417米')
  await heightNumber.press('Enter')
  expect((await blueprint(page)).floors[0].nature?.grass.heightMm).toBe(417)
  await heightSlider.press('End')
  await expect(heightNumber).toHaveValue('2')
  await heightSlider.press('ArrowLeft')
  await expect(heightNumber).toHaveValue('1.99')
  await button(page, '撤销').click()
  await expect(heightSlider).toHaveValue('2')

  await button(page, '适应画布').click()
  const canvas = (await page.getByLabel('编辑战术地图').boundingBox())!
  const beforePan = await counts()
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  await page.mouse.down({ button: 'middle' })
  for (let step = 1; step <= 6; step++) {
    await page.mouse.move(canvas.x + canvas.width / 2 + 3 * step, canvas.y + canvas.height / 2 + 2 * step)
    await counts()
  }
  await page.mouse.up({ button: 'middle' })
  const afterPan = await counts()
  expect(afterPan.frames - beforePan.frames).toBeGreaterThan(3)
  expect(afterPan.tiles).toBe(beforePan.tiles)

  // The live relief overlay must not invalidate all grass and soil tiles on each move.
  await button(page, '工具：雕塑').click()
  await button(page, '山脊').click()
  const beforeBrush = await counts()
  await page.mouse.move(canvas.x + canvas.width * 0.4, canvas.y + canvas.height / 2)
  await page.mouse.down()
  await page.mouse.move(canvas.x + canvas.width * 0.6, canvas.y + canvas.height / 2, { steps: 8 })
  await expect(page.getByLabel('地形读数')).toHaveText(/标高 0\.[1-4]\d m/)
  const brushing = await counts()
  expect(brushing.frames).toBeGreaterThan(beforeBrush.frames)
  expect(brushing.tiles).toBe(beforeBrush.tiles)
  await page.mouse.up()
  expect((await counts()).tiles).toBeGreaterThan(brushing.tiles)
})

test('keeps the player mask opaque in the natural raster and undoes generated height and a sculpt separately', async ({ page }) => {
  await openMap(page)
  await button(page, '工具：地形').click()
  const panel = terrainPanel(page)
  const location = [6.3, 4.4] as const
  await button(page, '适应画布').click()
  await panel.getByLabel('启用本层自然地表').check()
  await panel.getByLabel('地貌预设').selectOption('snow')
  const before = await playerImagePixel(page, location)
  await panel.getByRole('button', { name: '地表画笔' }).click()
  await drag(page, [location])
  expect(await playerImagePixel(page, location)).not.toEqual(before)

  await button(page, '工具：遮罩').click()
  await drag(page, [[4, 2], [8, 6]])
  const masked = await playerImagePixel(page, location)
  expect(masked).not.toEqual(before)
  expect(masked[3]).toBe(255)
  await button(page, '工具：地形').click()
  await panel.getByRole('button', { name: '地表画笔' }).click()
  await panel.getByLabel('画笔用途').selectOption('erase')
  await drag(page, [location])
  expect(await playerImagePixel(page, location)).toEqual(masked)

  await panel.getByLabel('画笔用途').selectOption('lock')
  await drag(page, [[9.1, 4.4]])
  const painted = (await blueprint(page)).floors[0].nature
  expect(painted?.strokes.map(stroke => stroke.kind)).toEqual(['biome', 'erase', 'lock'])
  await panel.getByText('自然起伏', { exact: true }).click()
  await editNumber(panel, '地表种子', 42)
  await editNumber(panel, '起伏强度（米）', 1.2)
  await editNumber(panel, '起伏尺度（米）', 3)
  await panel.getByRole('button', { name: '生成起伏' }).click()
  const generated = (await blueprint(page)).floors[0].heightfield
  expect(generated?.rleMm.length).toBeGreaterThan(2)
  await button(page, '工具：雕塑').click()
  await drag(page, [[9.1, 4.4], [10.3, 4.4]])
  expect((await blueprint(page)).floors[0].heightfield).not.toEqual(generated)
  await button(page, '撤销').click()
  expect((await blueprint(page)).floors[0].heightfield).toEqual(generated)
  await button(page, '撤销').click()
  expect((await blueprint(page)).floors[0].heightfield).toBeUndefined()
  await button(page, '重做').click()
  await button(page, '玩家').click()
  await expect(page.getByLabel('玩家战术地图')).toBeVisible()
  await expect(terrainPanel(page)).toHaveCount(0)
  expect(await playerImagePixel(page, location)).toEqual(masked)
})

test('can adjust vegetation and arm the nature brush from the narrow panel', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 820 })
  await openMap(page)
  await button(page, '面板').click()
  await button(page, '工具：地形').click()
  const panel = terrainPanel(page)
  await panel.getByLabel('启用本层自然地表').check()
  const parameters = panel.getByText('植被、风与地表状态', { exact: true })
  await parameters.click()
  const slider = panel.getByRole('slider', { name: '风力（%）', exact: true })
  const number = panel.getByRole('spinbutton', { name: '风力（%） 精确值', exact: true })
  await slider.scrollIntoViewIfNeeded()
  const sliderBox = (await slider.boundingBox())!
  expect(sliderBox.width).toBeGreaterThan(80)
  if (browserName === 'chromium') {
    const touch = await page.context().newCDPSession(page)
    const at = (ratio: number) => ({ x: sliderBox.x + ratio * sliderBox.width, y: sliderBox.y + sliderBox.height / 2 })
    const oldWind = await number.inputValue()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(0.3)] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(0.75)] })
    expect(Number(await number.inputValue())).toBeGreaterThan(Number(oldWind))
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await expect(number).toHaveValue(oldWind)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(0.3)] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(0.85)] })
    const newWind = await slider.inputValue()
    expect(Number(newWind)).toBeGreaterThan(Number(oldWind))
    await expect(number).toHaveValue(newWind)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    expect((await blueprint(page)).floors[0].nature?.grass.windStrength).toBe(Number(newWind) / 100)
    await touch.detach()
  }
  await parameters.click()
  await panel.getByRole('button', { name: '地表画笔' }).click()
  await expect(panel.getByLabel('画笔用途')).toBeVisible()
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await button(page, '面板').click()
  await expect(panel).toHaveCount(0)
  await expect(page.getByLabel('编辑战术地图')).toHaveAttribute('data-tool', 'nature-brush')
  await button(page, '适应画布').click()
  await drag(page, [[4.3, 4], [7.8, 4]])
  expect((await blueprint(page)).floors[0].nature?.strokes).toHaveLength(1)
})
