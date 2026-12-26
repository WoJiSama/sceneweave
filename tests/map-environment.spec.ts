import { chooseMapTool, expectThreeReady, openStudioPanel, useSidebarLayout } from './home-actions'
import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'

useSidebarLayout()

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const slider = (page: Page, name: string) => page.getByRole('slider', { name, exact: true })

async function openRiverside(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('.sw-showcase-item').filter({ hasText: '溪岸巡林补给站' }).locator('button').first().click()
  await expect(page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true })).toBeVisible()
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '适应画布', exact: true }).click()
  await page.evaluate(async () => { await Promise.all([...document.images].map(img => img.decode().catch(() => {}))) })
}

/** Count real moving pixels in three disjoint patches of the 44 × 34 m fixture. */
async function movement(page: Page, player = false) {
  return page.getByLabel(player ? '玩家战术地图' : '编辑战术地图', { exact: true }).evaluate(async (c: HTMLCanvasElement) => {
    const zoom = Math.min((c.clientWidth - 56) / 44, (c.clientHeight - 56) / 34) * c.width / c.clientWidth
    const ctx = c.getContext('2d')!
    const read = () => ctx.getImageData(0, 0, c.width, c.height).data
    // Trigger any one-time GPU->CPU readback migration before capturing the baseline frame.
    ctx.getImageData(0, 0, 1, 1)
    for (let i = 0; i < 60 && c.hasAttribute('data-refining'); i++) await new Promise(requestAnimationFrame)
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame)
    for (let i = 0; i < 60 && c.hasAttribute('data-refining'); i++) await new Promise(requestAnimationFrame)
    const before = read()
    await new Promise(resolve => setTimeout(resolve, 480))
    const after = read()
    function count(x: number, y: number, width: number, height: number) {
      const left = Math.round(c.width / 2 + zoom * (x - 22)), top = Math.round(c.height / 2 + zoom * (y - 17))
      let n = 0
      for (let j = top; j < top + height * zoom; j++) for (let i = left; i < left + width * zoom; i++) {
        const k = 4 * (j * c.width + i)
        if (Math.abs(before[k + 1] - after[k + 1]) > 1) n++
      }
      return n
    }
    return { grass: count(9, 1, 8, 5), water: count(35.4, 1, 1.5, 7.9), room: count(12, 10, 9, 6) }
  })
}

test('the plan animates visible grass and current independently beneath rooms without loading Three', async ({ page }) => {
  const three: string[] = []
  page.on('request', request => { if (/\/render\/three\/|\/render-three-|\/three\.module/.test(request.url())) three.push(request.url()) })
  await openRiverside(page)
  const active = await movement(page)
  expect(active.grass).toBeGreaterThan(50)
  expect(active.water).toBeGreaterThan(30)
  expect(active.room).toBe(0)
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true }).click()
  expect(await movement(page)).toEqual({ grass: 0, water: 0, room: 0 })
  await expect(button(page, '撤销')).toBeDisabled()
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true }).click()
  await openStudioPanel(page, '场景')
  await button(page, '风场').click()
  await slider(page, '风力').fill('0')
  const calm = await movement(page)
  expect(calm.grass).toBe(0)
  expect(calm.water).toBeGreaterThan(30)
  await button(page, '动态').click()
  await slider(page, '水流速度').fill('0')
  expect(await movement(page)).toEqual({ grass: 0, water: 0, room: 0 })
  await button(page, '空气').click()
  await slider(page, '云影浓度').fill('100')
  await slider(page, '云影速度').fill('200')
  const overcast = await movement(page)
  expect(overcast.grass).toBeGreaterThan(30)
  expect(overcast.room).toBe(0)
  await slider(page, '云影速度').fill('0')
  expect(await movement(page)).toEqual({ grass: 0, water: 0, room: 0 })
  await button(page, '撤销').click()
  await expect(slider(page, '云影速度')).toHaveValue('200')
  await slider(page, '云影浓度').fill('0')
  await button(page, '风场').click()
  await slider(page, '风力').fill('180')
  const gust = await movement(page)
  expect(gust.water).toBe(0)
  expect(gust.grass).toBeGreaterThan(50)
  await button(page, '玩家').click()
  await expect.poll(async () => (await movement(page, true)).grass).toBeGreaterThan(50)
  // Switching audience reflows the toolbar under the stationary cursor.
  // A synthetic pointer entry there must not warm a hidden WebGL viewport.
  await expect(page.locator('.sw-viewport-3d')).toHaveCount(0)
  expect(three).toEqual([])
})

test('tree crowns alone respond to sway, pause, bypass and undo while tokens and private trees stay out of the wind', async ({ page }) => {
  const files = unzipSync(await readFile('public/assets/home-scenes/projects/wilderness.sceneweave2.zip'))
  const doc = JSON.parse(strFromU8(files['world.json'])) as WorldDocumentV2
  delete doc.floors[0].nature
  doc.terrainAreas = doc.terrainAreas.filter(area => area.kind !== 'water')
  const oak = doc.props.find(prop => prop.category === 'broadleaf-tree')!
  doc.props = [
    { ...oak, positionMm: { x: 11000, y: 3300 } },
    { ...oak, id: 'playing-piece', positionMm: { x: 36000, y: 3500 }, token: { footprint: { mode: 'cells', columns: 1, rows: 1 } } },
    { ...oak, id: 'private-tree', positionMm: { x: 15000, y: 13000 }, visibility: 'gm' },
    { ...oak, id: 'second-tree', positionMm: { x: 15000, y: 3300 } },
  ]
  const forest = zipSync({ ...files, 'world.json': strToU8(JSON.stringify(doc)) }, { level: 0 })
  await page.route('**/wilderness.sceneweave2.zip', route => route.fulfill({ body: Buffer.from(forest) }))
  await openRiverside(page)
  await openStudioPanel(page, '场景')
  await button(page, '风场').click()
  const sway = slider(page, '树木摆幅')
  await expect(sway).toHaveValue('0')
  const still = { grass: 0, water: 0, room: 0 }
  expect(await movement(page)).toEqual(still)
  await sway.fill('100')
  const moving = await movement(page)
  expect(moving.grass).toBeGreaterThan(50)
  expect(moving.water).toBe(0)
  expect(moving.room).toBeGreaterThan(10)
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true }).click()
  expect(await movement(page)).toEqual(still)
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true }).click()
  await button(page, '撤销').click()
  await expect(sway).toHaveValue('0')
  await expect.poll(() => movement(page)).toEqual(still)
  await button(page, '重做').click()
  await page.getByRole('switch', { name: '风场调整' }).click()
  expect(await movement(page)).toEqual(still)
  await button(page, '撤销').click()
  await button(page, '玩家').click()
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '适应画布', exact: true }).click()
  const player = await movement(page, true)
  expect(player.grass).toBeGreaterThan(50)
  expect(player.water).toBe(0)
  expect(player.room).toBe(0)
})

test('a shelter stroke stops a single tree on both canvases, including undo, redo and player filtering', async ({ page }) => {
  const files = unzipSync(await readFile('public/assets/home-scenes/projects/wilderness.sceneweave2.zip'))
  const doc = JSON.parse(strFromU8(files['world.json'])) as WorldDocumentV2
  const floor = doc.floors[0]
  delete floor.nature
  delete floor.heightfield
  floor.boundsMm = { x: 0, y: 0, width: 12000, height: 12000 }
  doc.props = [{ ...doc.props.find(prop => prop.category === 'broadleaf-tree')!, positionMm: { x: 6000, y: 6000 } }]
  doc.lights = []; doc.rooms = []; doc.buildings = []; doc.walls = []; doc.terrainAreas = []; doc.paths = []; doc.notes = []
  doc.environment = { ...doc.environment, stageMode: 'plinth', weather: 'clear',
    visuals3D: { light: { minute: 720, canopy: 64 }, wind: { strength: 195, sway: 100, angle: 42 } } }
  const body = Buffer.from(zipSync({ ...files, 'world.json': strToU8(JSON.stringify(doc)) }, { level: 0 }))
  await page.route('**/wilderness.sceneweave2.zip', route => route.fulfill({ body }))
  await openRiverside(page)
  await button(page, '分屏').click()
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.()?.propCount)).toBe(1)
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '适应画布', exact: true }).click()
  const movementBoth = () => page.evaluate(async () => {
    const source = [document.querySelector<HTMLCanvasElement>('canvas[aria-label$="战术地图"]')!,
      document.querySelector<HTMLCanvasElement>('.sw-three-host canvas')!]
    const contexts = source.map(() => document.createElement('canvas').getContext('2d', { willReadFrequently: true })!)
    const sample = () => source.map((el, i) => {
      const ctx = contexts[i]
      ctx.clearRect(0, 0, 300, 150)
      ctx.drawImage(el, 0, 0, 300, 150)
      return ctx.getImageData(0, 0, 300, 150).data
    })
    await new Promise(requestAnimationFrame)
    const start = sample(), changes = [0, 0]
    for (let n = 0; n < 4; n++) {
      await new Promise(resolve => setTimeout(resolve, 150))
      await new Promise(requestAnimationFrame)
      sample().forEach((img, i) => {
        let count = 0
        for (let j = 1; j < img.length; j += 4) if (Math.abs(img[j] - start[i][j]) > 2) count++
        changes[i] = Math.max(changes[i], count)
      })
    }
    return changes
  })
  const moving = () => expect.poll(async () => Math.min(...await movementBoth())).toBeGreaterThan(30)
  await moving()
  await openStudioPanel(page, '场景')
  await button(page, '挡风').click()
  await slider(page, '环境笔刷半径').fill('3500')
  await slider(page, '环境笔刷强度').fill('100')
  await slider(page, '边缘柔和度').fill('20')
  await page.getByLabel('仅主持人', { exact: true }).check()
  await page.getByLabel('编辑战术地图', { exact: true }).click()
  await button(page, '结束绘制').click()
  await expect.poll(movementBoth).toEqual([0, 0])
  await button(page, '撤销').click()
  await moving()
  await button(page, '重做').click()
  await expect.poll(movementBoth).toEqual([0, 0])
  await button(page, '玩家').click()
  await moving()
})

test('reduced motion and ink stay still, and a shared water edit reaches the split view', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openRiverside(page)
  await expect(page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true })).toHaveAttribute('aria-pressed', 'false')
  expect(await movement(page)).toEqual({ grass: 0, water: 0, room: 0 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await openStudioPanel(page, '场景')
  await button(page, '线稿').click()
  await expect(page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true })).toHaveCount(0)
  expect(await movement(page)).toEqual({ grass: 0, water: 0, room: 0 })
  await button(page, '原画').click()
  await button(page, '细雨').click()
  await button(page, '动态').click()
  await slider(page, '水流速度').fill('0')
  await button(page, '分屏').click()
  await expectThreeReady(page)
  const waterTime = () => page.evaluate(() => window.__sceneweave3dMetrics?.()?.fluid?.elapsed)
  await expect.poll(waterTime).toBe(0)
  await button(page, '撤销').click()
  await expect.poll(waterTime).toBeGreaterThan(0)
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true }).click()
  const t = (await waterTime())!
  await expect.poll(waterTime).toBeGreaterThan(t)
  expect(errors).toEqual([])
})

for (const [project, detail] of [['wilderness', 'tree crowns'], ['fantasy', 'tiled floors']]) {
  test(`player PNGs with ${detail} stay identical across a split zoom and reopening the project`, async ({ page, context }) => {
    const downloadHash = async (p: Page) => {
      await button(p, '导出').click()
      const dialog = p.getByRole('dialog', { name: '导出' })
      await expect(dialog.getByAltText('玩家版地图')).toBeVisible()
      const saved = p.waitForEvent('download')
      await dialog.getByRole('link', { name: '保存 PNG' }).click()
      const bytes = await readFile(await (await saved).path())
      await dialog.getByRole('button', { name: '关闭', exact: true }).click()
      return createHash('sha256').update(bytes).digest('hex')
    }
    await page.setViewportSize({ width: 1928, height: 850 })
    await page.goto('./')
    await page.locator('input[type=file][accept*=".zip"]').setInputFiles(`public/assets/home-scenes/projects/${project}.sceneweave2.zip`)
    await expect(page.getByLabel('编辑战术地图', { exact: true })).toBeVisible()
    const original = await downloadHash(page)
    const backup = page.waitForEvent('download')
    await button(page, '备份工程').click()
    const file = await readFile(await (await backup).path())
    await button(page, '分屏').click()
    await expectThreeReady(page)
    await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.()?.propCount ?? 0)).toBeGreaterThan(0)
    await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '适应画布', exact: true }).click()
    for (let step = 0; step < 5; step++) await button(page, '放大').click()
    expect(await downloadHash(page)).toEqual(original)
    const reopened = await context.newPage()
    await reopened.goto('./')
    await reopened.locator('input[type=file][accept*=".zip"]').setInputFiles({
      name: `${project}.sceneweave2.zip`, mimeType: 'application/zip', buffer: file,
    })
    await expect(reopened.getByLabel('编辑战术地图', { exact: true })).toBeVisible()
    expect(await downloadHash(reopened)).toEqual(original)
  })
}

test('the player cover stays opaque above the moving plan and two static player images match', async ({ page }) => {
  await openRiverside(page)
  await openStudioPanel(page, '场景')
  await button(page, '风场').click()
  await slider(page, '树木摆幅').fill('90')
  await chooseMapTool(page, '遮罩')
  const box = (await page.getByLabel('编辑战术地图').boundingBox())!
  const zoom = Math.min((box.width - 56) / 44, (box.height - 56) / 34)
  const move = (x: number, y: number) => page.mouse.move(box.x + box.width / 2 + (x - 22) * zoom,
    box.y + box.height / 2 + (y - 17) * zoom, { steps: 6 })
  await move(8, 0.5)
  await page.mouse.down()
  await move(18, 7)
  await page.mouse.up()
  await expect(button(page, '撤销')).toBeEnabled()
  const imageHash = async () => {
    await button(page, '导出').click()
    const dialog = page.getByRole('dialog', { name: '导出' })
    const preview = dialog.getByAltText('玩家版地图')
    await expect(preview).toBeVisible()
    const digest = await preview.evaluate(async (image: HTMLImageElement) => {
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(image, 0, 0)
      const buffer = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)))
    })
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    return digest
  }
  const first = await imageHash()
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true }).click()
  expect(await imageHash()).toEqual(first)
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '2D 环境动态', exact: true }).click()
  await button(page, '玩家').click()
  await page.getByRole('complementary', { name: '视口控制' }).getByRole('button', { name: '适应画布', exact: true }).click()
  const moving = await movement(page, true)
  expect(moving.water).toBeGreaterThan(30)
  expect(moving.grass).toBe(0)
  const opaque = await page.getByLabel('玩家战术地图').evaluate((c: HTMLCanvasElement) => {
    const scale = Math.min((c.clientWidth - 56) / 44, (c.clientHeight - 56) / 34) * c.width / c.clientWidth
    const pixels = c.getContext('2d')!.getImageData(c.width / 2 - scale * 12, c.height / 2 - scale * 15, 60, 32).data
    return pixels.every((value, i) => i % 4 === 3 ? value === 255 : value === pixels[i % 4])
  })
  expect(opaque).toBe(true)
})
