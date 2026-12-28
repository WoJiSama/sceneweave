import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import { allowLongThreeSequence, expectThreeReady, openStudioPanel, useSidebarLayout } from './home-actions'

useSidebarLayout()

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('sceneweave-v2-render-profile', JSON.stringify({ preset: 'high', adaptiveFallback: false }))
  })
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const slider = (page: Page, name: string) => page.getByRole('slider', { name, exact: true })
const metrics = (page: Page) => page.evaluate(() => window.__sceneweave3dMetrics?.())

async function openVisuals(page: Page) {
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-open-3d="wilderness"]').click()
  await expectThreeReady(page)
  await expect.poll(async () => (await metrics(page))?.grass?.tufts ?? 0).toBeGreaterThan(0)
  await openStudioPanel(page, '场景')
  await expect(page.getByRole('region', { name: '3D 视觉效果' })).toBeVisible()
}

async function sample(page: Page) {
  return page.locator('.sw-three-host canvas').evaluate(async (canvas: HTMLCanvasElement) => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    const c = document.createElement('canvas')
    c.width = 120
    c.height = 75
    const ctx = c.getContext('2d')!
    ctx.drawImage(canvas, 0, 0, 120, 75)
    const data = ctx.getImageData(0, 0, 120, 75).data
    let chroma = 0
    for (let i = 0; i < data.length; i += 4) chroma += Math.abs(data[i] - data[i + 2])
    return chroma / (data.length / 4)
  })
}

test('a drag previews once, commits once, and independent adjustments survive weather, history and the project archive', async ({ page }) => {
  // Software WebGL renders multiple passes for every drag, lighting change and comparison.
  allowLongThreeSequence(page, 12)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await openVisuals(page)
  const blur = slider(page, '虚化强度')
  const box = (await blur.boundingBox())!
  await page.mouse.move(box.x + 6, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.66, box.y + box.height / 2, { steps: 8 })
  const value = await blur.inputValue()
  expect(Number(value)).toBeGreaterThan(45)
  await expect(button(page, '撤销')).toBeDisabled()
  await page.mouse.up()
  await button(page, '撤销').click()
  await expect(blur).toHaveValue('0')
  await button(page, '重做').click()
  await expect(blur).toHaveValue(value)
  await button(page, '色彩').click()
  await slider(page, '饱和度').fill('0')
  expect(await sample(page)).toBeLessThan(1)
  await button(page, '光照').click()
  await slider(page, '日光').fill('186')
  await button(page, '材质').click()
  await slider(page, '湿润感').fill('45')
  await button(page, '晴朗').click()
  await expect.poll(async () => (await metrics(page))?.volumetricFog).toBeUndefined()
  await button(page, '空气').click()
  await slider(page, '贴地雾').fill('33')
  await slider(page, '林间斜光').fill('54')
  await expect.poll(async () => (await metrics(page))?.volumetricFog).toBe(true)
  const compare = button(page, '按住对比')
  await compare.focus()
  await page.keyboard.down('Space')
  expect(await sample(page)).toBeGreaterThan(5)
  await page.keyboard.up('Space')
  expect(await sample(page)).toBeLessThan(1)
  await button(page, '景深').click()
  await expect(blur).toHaveValue(value)
  await button(page, '重置景深').click()
  await expect(blur).toHaveValue('0')
  await button(page, '撤销').click()
  await expect(blur).toHaveValue(value)
  const download = page.waitForEvent('download')
  await button(page, '备份工程').click()
  const project = unzipSync(await readFile(await (await download).path()))
  const { environment } = JSON.parse(strFromU8(project['world.json']))
  expect(environment).toMatchObject({ weather: 'clear', visuals3D: {
    color: { saturation: 0 }, light: { sun: 186 }, surface: { wet: 45 },
    focus: { blur: Number(value) }, air: { mist: 33, shafts: 54 },
  } })
  await button(page, '玩家').click()
  await button(page, '更多工具').click()
  await expect(page.getByRole('menu', { name: '更多工具' }).getByRole('menuitem', { name: '场景', exact: true })).toHaveCount(0)
  await expectThreeReady(page)
  expect(await sample(page)).toBeLessThan(1)
  expect(errors).toEqual([])
})

test('the clock and independent local brushes work on indoor floors, including erasure and undo', async ({ page }) => {
  // Each stroke updates lighting and volumetric effects on the linked 3D view.
  test.slow()
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('.sw-showcase-item').filter({ hasText: '余烬酒馆与旅舍' }).locator('button').first().click()
  await button(page, '分屏').click()
  await expect.poll(async () => (await metrics(page))?.propCount ?? 0).toBeGreaterThan(0)
  await openStudioPanel(page, '场景')
  await button(page, '光照').click()
  const clock = slider(page, '地图时间')
  const times = page.getByRole('group', { name: '时段', exact: true })
  await clock.fill('1320')
  await expect(button(page, '深夜')).toHaveAttribute('aria-pressed', 'true')
  await clock.fill('1250')
  await expect(clock).toHaveAttribute('aria-valuetext', '20:50')
  await expect(times.locator('[aria-pressed="true"]')).toHaveCount(0)
  await expect(page.getByText(/地图时间 20:50/)).toBeVisible()
  const lighting = page.getByRole('switch', { name: '光照调整' })
  await lighting.click()
  await expect(button(page, '黄昏')).toHaveAttribute('aria-pressed', 'true')
  await lighting.click()
  await expect(clock).toHaveValue('1250')
  const bounds = (await page.getByLabel('编辑战术地图', { exact: true }).boundingBox())!
  const stroke = async () => {
    await page.mouse.move(bounds.x + bounds.width * 0.3, bounds.y + bounds.height * 0.6)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * 0.45, bounds.y + bounds.height * 0.55, { steps: 5 })
    await page.mouse.up()
  }
  for (const name of ['局部雾', '局部光照', '挡风']) {
    await button(page, name).click()
    await stroke()
  }
  await button(page, '擦除本项').click()
  await slider(page, '环境笔刷强度').fill('100')
  await stroke()
  await button(page, '撤销').click()
  await button(page, '结束绘制').click()
  const download = page.waitForEvent('download')
  await button(page, '备份工程').click()
  const files = unzipSync(await readFile(await (await download).path()))
  const doc = JSON.parse(strFromU8(files['world.json']))
  expect(doc.floors[0].environmentPaint).toMatchObject([
    { channel: 'fog' }, { channel: 'light' }, { channel: 'shelter', erase: false },
  ])
  expect(doc.environment.visuals3D.light.minute).toBe(1250)
  await button(page, '正午').click()
  await expect(clock).toHaveValue('720')
  await button(page, '撤销').click()
  await expect(clock).toHaveValue('1250')
  expect(errors).toEqual([])
})

test('local fog cancels cleanly, honours bypass and stays out of the player view when private', async ({ page }) => {
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('.sw-showcase-item').filter({ hasText: '余烬酒馆与旅舍' }).locator('button').first().click()
  await button(page, '分屏').click()
  await expect.poll(async () => (await metrics(page))?.propCount ?? 0).toBeGreaterThan(0)
  await openStudioPanel(page, '场景')
  await button(page, '局部雾').click()
  const plan = page.getByLabel('编辑战术地图', { exact: true })
  const box = (await plan.boundingBox())!
  const fog = async () => (await metrics(page))?.volumetricFog === true
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect.poll(fog).toBe(true)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect.poll(fog).toBe(false)
  await expect(button(page, '撤销')).toBeDisabled()
  await page.getByLabel('仅主持人', { exact: true }).check()
  await plan.click()
  await expect.poll(fog).toBe(true)
  await button(page, '按住对比').focus()
  await page.keyboard.down('Space')
  await expect.poll(fog).toBe(false)
  await page.keyboard.up('Space')
  await expect.poll(fog).toBe(true)
  await button(page, '空气').click()
  await page.getByRole('switch', { name: '空气调整' }).click()
  await expect.poll(fog).toBe(false)
  await button(page, '启用空气').click()
  await expect.poll(fog).toBe(true)
  await button(page, '玩家').click()
  await expect.poll(fog).toBe(false)
  await expect(button(page, '局部雾')).toHaveCount(0)
})

test('reuses a saved light and wind preset across themes from the plan without loading Three', async ({ page }) => {
  const three: string[] = []
  page.on('request', request => { if (/\/render\/three\/|\/render-three-|\/three\.module/.test(request.url())) three.push(request.url()) })
  const open = async (name: string) => {
    await page.goto('./')
    await button(page, name === '河湾街 · 现代' ? '主题对照' : '经典').click()
    await page.locator('.sw-showcase-item').filter({ hasText: name }).locator('button').first().click()
    await expect(page.getByLabel('编辑战术地图', { exact: true })).toBeVisible()
    await openStudioPanel(page, '场景')
  }
  await open('余烬酒馆与旅舍')
  await button(page, '光照').click()
  await slider(page, '地图时间').fill('1050')
  await slider(page, '灯光').fill('167')
  await button(page, '风场').click()
  await slider(page, '树木摆幅').fill('82')
  await button(page, '存为预设').click()
  await page.getByLabel('预设名称').fill('日落前的微光')
  await button(page, '保存在本机').click()
  const menu = page.getByLabel('视觉预设')
  await expect(menu.locator('option:checked')).toHaveText('日落前的微光')
  for (const scene of ['旧墓库', '河湾街 · 现代']) {
    await open(scene)
    await menu.selectOption({ label: '日落前的微光' })
    await button(page, '撤销').click()
    await expect(menu.locator('option:checked')).toHaveText('原始画面')
    await button(page, '重做').click()
    await button(page, '光照').click()
    await expect(slider(page, '地图时间')).toHaveValue('1050')
    await expect(slider(page, '灯光')).toHaveValue('167')
    await button(page, '风场').click()
    await expect(slider(page, '树木摆幅')).toHaveValue('82')
  }
  expect(three).toEqual([])
})

test('a named preset and disabled module values survive reload, and a preset can be undone in one step', async ({ page }) => {
  allowLongThreeSequence(page, 9)
  await openVisuals(page)
  const presets = page.getByLabel('视觉预设')
  await presets.selectOption({ label: '林间暖光' })
  await button(page, '风场').click()
  await slider(page, '树木摆幅').fill('73')
  await page.getByRole('switch', { name: '风场调整' }).click()
  await button(page, '动态').click()
  await slider(page, '水流速度').fill('0')
  await expect.poll(async () => (await metrics(page))?.fluid?.elapsed).toBe(0)
  await button(page, '存为预设').click()
  await page.getByLabel('预设名称').fill('溪岸微光')
  await button(page, '保存在本机').click()
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.locator('.sw-project-row').first().getByRole('button', { name: '继续编辑' }).click()
  await button(page, '3D 沙盘').click()
  await expectThreeReady(page)
  await openStudioPanel(page, '场景')
  await expect(presets.locator('option:checked')).toHaveText('溪岸微光')
  await presets.selectOption({ label: '原始画面' })
  await button(page, '撤销').click()
  await button(page, '风场').click()
  const toggle = page.getByRole('switch', { name: '风场调整' })
  const sway = slider(page, '树木摆幅')
  await Promise.all([expect(toggle).not.toBeChecked(), expect(sway).toHaveValue('73')])
  await toggle.click()
  await Promise.all([expect(toggle).toBeChecked(), expect(sway).toHaveValue('73')])
  await presets.selectOption({ label: '清冷薄暮' })
  await presets.selectOption({ label: '溪岸微光' })
  await Promise.all([expect(toggle).not.toBeChecked(), expect(sway).toHaveValue('73')])
})
