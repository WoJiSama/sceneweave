import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { allowLongThreeSequence, createBlankMap, expectThreeReady, openStudioPanel, useSidebarLayout } from './home-actions'

useSidebarLayout()

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('sceneweave-v2-render-profile', JSON.stringify({ preset: 'high', adaptiveFallback: false }))
  })
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const camera = (page: Page) => page.getByRole('combobox', { name: '取景', exact: true })
const metrics = (page: Page) => page.evaluate(() => window.__sceneweave3dMetrics?.())

async function expectRiverside(page: Page, mist = true) {
  await expectThreeReady(page)
  await Promise.all([
    expect(camera(page)).toHaveValue('waterside'),
    expect(button(page, '带顶')).toHaveAttribute('aria-pressed', 'true'),
    expect.poll(async () => (await metrics(page))?.grass?.tufts ?? 0).toBeGreaterThan(0),
  ])
  const initial = await metrics(page)
  expect(initial?.fluid?.surfaces ?? 0).toBeGreaterThan(0)
  expect(Boolean(initial?.volumetricFog)).toBe(mist)
  await expect.poll(async () => (await metrics(page))?.fluid?.elapsed ?? 0).toBeGreaterThan(initial!.fluid!.elapsed)
  await expect(page.getByRole('alert')).toHaveCount(0)
}

async function openCamp(page: Page) {
  await button(page, '林溪营地').click()
  await page.getByRole('spinbutton', { name: '种子' }).fill('42')
  await expect(page.getByLabel('生成地图的玩家预览')).toBeVisible()
  await expect(page.locator('.sw-generator-preview')).toContainText('体积雾流动水面风动植被地形起伏远景')
}

async function openWorkspaceGenerator(page: Page) {
  const more = button(page, '更多工具')
  await expect(more.or(button(page, '生成'))).toBeVisible()
  if (await more.isVisible()) {
    await more.click()
    await page.getByRole('menuitem', { name: '生成地图', exact: true }).click()
  } else {
    await button(page, '生成').click()
  }
}

test('the home 3D shortcut opens live water, grass and fog, with full-map and player views', async ({ page }) => {
  // Capture animated frames and recompile the scene after changing audience.
  allowLongThreeSequence(page, 6)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-open-3d="wilderness"]').click()
  await expectRiverside(page)
  // Read real rendered frames at a stationary camera as well as the renderer counters.
  const changed = await page.locator('.sw-three-host canvas').evaluate(async (canvas: HTMLCanvasElement) => {
    const sample = document.createElement('canvas')
    sample.width = 120
    sample.height = 80
    const ctx = sample.getContext('2d')!
    function frame() {
      ctx.drawImage(canvas, 0, 0, sample.width, sample.height)
      return ctx.getImageData(0, 0, sample.width, sample.height).data
    }
    const before = frame()
    for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame)
    const after = frame()
    return before.filter((value, i) => Math.abs(value - after[i]) > 1).length
  })
  expect(changed).toBeGreaterThan(50)
  await camera(page).selectOption('overview')
  await expect.poll(async () => (await metrics(page))?.grass?.tufts).toBe(0)
  await camera(page).selectOption('waterside')
  await openStudioPanel(page, '场景')
  await button(page, '调整水流').click()
  await expect(page.getByRole('spinbutton', { name: '最大流速（米/秒）' })).toHaveValue('0.78')
  await button(page, '玩家').click()
  await expectRiverside(page)
  await expect(button(page, '应用林溪环境')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('generated camp preview, saved copy and workspace replacement use the selected weather', async ({ page }) => {
  // Four 3D openings include a reload, a replacement and its undo.
  allowLongThreeSequence(page, 6)
  await page.goto('./')
  await button(page, '参数生成地图').click()
  await openCamp(page)
  await button(page, '生成并打开 3D 沙盘').click()
  await expectRiverside(page)
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.locator('.sw-project-row').first().getByRole('button', { name: '继续编辑' }).click()
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await button(page, '3D 沙盘').click()
  await expectRiverside(page)
  await camera(page).selectOption('overview')
  await openWorkspaceGenerator(page)
  await openCamp(page)
  await page.getByRole('combobox', { name: '天气', exact: true }).selectOption('clear')
  await expect(page.locator('.sw-generator-preview')).toContainText('晴朗')
  await button(page, '生成并打开 3D 沙盘').click()
  await expectRiverside(page, false)
  await button(page, '撤销').click()
  await expectRiverside(page)
})

test('the ordinary 2D opening leaves a saved legacy river alone until one undoable upgrade', async ({ page }) => {
  // Exercise both weather transitions and resample the animated river.
  test.slow()
  const files = unzipSync(await readFile('public/assets/home-scenes/projects/wilderness.sceneweave2.zip'))
  const doc = JSON.parse(strFromU8(files['world.json'])) as WorldDocumentV2
  delete doc.floors[0].nature
  delete doc.floors[0].heightfield
  delete doc.environment.stageMode
  doc.environment.weather = 'clear'
  for (const area of doc.terrainAreas) if (area.fluid) delete area.fluid.surfaceElevationMm
  const legacy = zipSync({ ...files, 'world.json': strToU8(JSON.stringify(doc)) }, { level: 0 })
  await page.route('**/wilderness.sceneweave2.zip', route => route.fulfill({ body: Buffer.from(legacy) }))
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-showcase="wilderness"]').click()
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await expect(page.locator('.sw-three-host canvas')).toHaveCount(0)
  await openStudioPanel(page, '场景')
  const summary = page.getByRole('region', { name: '场景环境' })
  await expect(summary).toContainText('晴朗 · 流动水面')
  await button(page, '应用林溪环境').click()
  await expect(summary).toContainText('体积雾 · 流动水面 · 风动植被 · 地形起伏 · 远景')
  await button(page, '撤销').click()
  await expect(button(page, '应用林溪环境')).toBeVisible()
  await expect(summary).toContainText('晴朗 · 流动水面')
  await button(page, '重做').click()
  await button(page, '查看水岸近景').click()
  await expectRiverside(page)
  await button(page, '调整天气').click()
  await button(page, '晴朗').click()
  await expect.poll(async () => (await metrics(page))?.volumetricFog).toBeUndefined()
  await button(page, '薄雾').click()
  await expectRiverside(page)
})

test('a hand-drawn outdoor map starts with editable grass and no invented river', async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page, 'outdoor')
  await openStudioPanel(page, '场景')
  await button(page, '查看地表近景').click()
  await expect(camera(page)).toHaveValue('street')
  await expect.poll(async () => (await metrics(page))?.grass?.tufts ?? 0).toBeGreaterThan(0)
  expect((await metrics(page))?.fluid).toBeUndefined()
  await button(page, '植被与地表').click()
  await expect(page.getByRole('region', { name: '自然地表' })).toBeVisible()
})

test('a dry template exposes the river brush without changing the interior on open', async ({ page }) => {
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-showcase="fantasy"]').click()
  await openStudioPanel(page, '场景')
  await expect(button(page, '查看水岸近景')).toHaveCount(0)
  await button(page, '绘制溪流').click()
  await expect(page.getByLabel('水域形态')).toHaveValue('river')
  await expect(page.getByLabel('新建液体')).toHaveValue('water')
  await expect(button(page, '撤销')).toBeDisabled()
})

test('3D generation reframes the new floor after its theme has loaded', async ({ page }) => {
  await page.goto('./')
  await button(page, '新建地图').click()
  await button(page, '空白地图').click()
  await page.getByLabel('宽度（米）').fill('120')
  await page.getByLabel('深度（米）').fill('80')
  await button(page, '创建地图').click()
  await button(page, '3D 沙盘').click()
  await expect.poll(async () => (await metrics(page))?.triangles ?? 0).toBeGreaterThan(0)
  await openWorkspaceGenerator(page)
  await openCamp(page)
  const dialog = page.getByRole('dialog', { name: '参数生成地图' })
  await dialog.getByRole('combobox', { name: '主题包' }).selectOption('fairytale-riverside')
  await button(page, '生成并打开 3D 沙盘').click()
  await expectRiverside(page)
})
