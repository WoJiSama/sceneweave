import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { importProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { allowLongThreeSequence, expectThreeReady } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const title = (page: Page) => page.getByRole('textbox', { name: '工程名称' })
const featuredKeys = ['sky-island', 'atlantis', 'cliff-fortress', 'canyon-city']
const classicKeys = ['fantasy', 'wilderness', 'ruins', 'terraced']
const groups = {
  精选: ['云境浮空城', '碧海亚特兰蒂斯', '长夜海门 · 雾岭崖堡', '千仞崖城'],
  经典: ['余烬酒馆与旅舍', '溪岸巡林补给站', '旧墓库', '河畔街区'],
  主题对照: ['河湾街 · 中世纪', '河湾街 · 童话', '河湾街 · 现代'],
  街区建筑: ['河畔旅店', '琥珀街', '琥珀镇'],
  地形水域: ['松崖渡口', '晴岚河 · 一河五岸', '山脊与谷地', '黑岩弯 · 熔岩'],
}

test('keeps all four classic scene shortcuts as unsaved 2D previews', async ({ page }) => {
  for (const [i, key] of classicKeys.entries()) {
    await page.goto('./?scene=' + key)
    await expect(title(page)).toHaveValue(groups.经典[i])
    await expect(page.getByLabel('编辑战术地图')).toBeVisible()
    await expect(page.getByText('示范预览 · 编辑后另存')).toBeVisible()
    await button(page, '首页').click()
    await expect(page.locator('.sw-project-library .sw-empty-state')).toBeVisible()
    expect(new URL(page.url()).searchParams.has('scene')).toBe(false)
  }
})

test('downloads each featured map as an editable project with four public story views', async ({ page }) => {
  await page.goto('./')
  for (const [i, key] of featuredKeys.entries()) {
    const card = page.locator('.sw-showcase-item').filter({ has: page.locator(`[data-showcase="${key}"]`) })
    const [download] = await Promise.all([
      page.waitForEvent('download'), card.getByRole('button', { name: '下载工程' }).click(),
    ])
    expect(download.suggestedFilename()).toBe(groups.精选[i] + '.sceneweave2.zip')
    const doc = importProjectArchiveV2(await readFile(await download.path()))
    expect(doc.name).toBe(groups.精选[i])
    expect(doc.relations).toEqual({ enabled: false, spatialVersion: key === 'atlantis' ? 1 : 2 })
    if (key === 'sky-island') expect(doc.terrainAreas.filter(a => a.groundSupport && 'shell' in a.groundSupport &&
      a.groundSupport.shell === 'contour')).toHaveLength(3)
    if (key === 'canyon-city' || key === 'cliff-fortress') {
      expect(doc.escarpments?.some(c => c.visibility === 'public' && c.stations.some(s => (s.overhangMm ?? 0) > 0))).toBe(true)
    }
    const views = doc.cameraViewpoints ?? []
    expect(views).toHaveLength(4)
    for (const view of views) expect(view).toMatchObject({ visibility: 'public', composition: 'world' })
    const opening = doc.opening3D
    expect(views.map(v => v.id)).toContain(opening?.kind === 'viewpoint' ? opening.viewpointId : undefined)
  }
  await expect(page.locator('.sw-project-library .sw-empty-state')).toBeVisible()
})

test('keeps the opening orbit on the same canvas as the editable scene', async ({ page }) => {
  allowLongThreeSequence(page, 2)
  const file = new URL('../public/assets/home-scenes/projects/sky-island.sceneweave2.zip', import.meta.url)
  const doc = importProjectArchiveV2(await readFile(file))
  const opening = doc.opening3D
  const pose = opening?.kind === 'viewpoint' && doc.cameraViewpoints?.find(v => v.id === opening.viewpointId)
  if (!pose) throw new Error('Missing opening viewpoint')
  const start = Math.atan2(pose.positionMm.x - pose.targetMm.x, pose.positionMm.y - pose.targetMm.y)
  await page.goto('./')
  await page.locator('[data-open-3d="sky-island"]').click()
  const pane = page.locator('.sw-viewport-3d')
  const early = pane.locator('[role="status"]').filter({ hasText: '正在加载细节' })
  await expect(early).toBeVisible({ timeout: 30_000 })
  const canvas = (await pane.locator('canvas').first().elementHandle())!
  const box = (await canvas.boundingBox())!
  const x = box.x + box.width * .5, y = box.y + box.height * .5
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x + 100, y + 8, { steps: 4 })
  await page.mouse.up({ button: 'middle' })
  await expect(pane).toHaveAttribute('data-overview', 'true')
  await expectThreeReady(page)
  await expect(early).toHaveCount(0)
  expect(await canvas.evaluate(el => el === document.querySelector('.sw-three-host canvas'))).toBe(true)
  const metrics = (await page.evaluate(() => window.__sceneweave3dMetrics?.()))!
  expect(Math.cos(metrics.azimuth! - start)).toBeLessThan(.999)
  expect(metrics.effects?.performance?.installations).toBe(1)
  expect(metrics.worldFloors).toBe(doc.floors.length)
})

for (const key of featuredKeys) {
  test(`opens ${key} directly in world mode and switches story views without saving`, async ({ page }) => {
    allowLongThreeSequence(page, 4)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', msg => {
      if (msg.type() === 'error' || /WebGLProgram|Shader Error|KHR_parallel_shader_compile|warning X\d+|GL_INVALID|feedback loop/i.test(msg.text())) {
        errors.push(msg.text())
      }
    })
    const file = new URL(`../public/assets/home-scenes/projects/${key}.sceneweave2.zip`, import.meta.url)
    const doc = importProjectArchiveV2(await readFile(file))
    const views = doc.cameraViewpoints ?? []
    const opening = doc.opening3D
    const start = opening?.kind === 'viewpoint' && views.find(v => v.id === opening.viewpointId)
    if (!start) throw new Error(`Missing opening viewpoint for ${key}`)
    const metrics = () => page.evaluate(() => window.__sceneweave3dMetrics?.())
    const azimuth = (view: typeof views[number]) => Math.atan2(view.positionMm.x - view.targetMm.x, view.positionMm.y - view.targetMm.y)
    await page.goto('./')
    await page.locator(`[data-open-3d="${key}"]`).click()
    await expectThreeReady(page)
    const first = (await metrics())!
    expect(first.frame).toBeGreaterThan(0)
    expect(first.effects?.composition).toBe('world')
    expect(first.worldFloors ?? 1).toBe(doc.floors.length)
    expect(first.stackedFloors).toBeUndefined()
    expect(Math.cos(first.azimuth! - azimuth(start))).toBeCloseTo(1, 5)
    await expect(title(page)).toHaveValue(doc.name)
    const camera = page.getByLabel('切换故事机位')
    await expect(camera.locator('option')).toHaveText(['故事机位', ...views.map(v => v.name)])
    // Compare directions from the actual archive, including across the ±π seam.
    const similarity = (view: typeof views[number]) => Math.cos(azimuth(view) - azimuth(start))
    const next = views.filter(v => v.id !== start.id).sort((a, b) => similarity(a) - similarity(b))[0]
    await camera.selectOption(next.id)
    await expect.poll(async () => {
      const current = await metrics()
      return current?.effects?.composition === 'world' && current.frame > first.frame
        && Math.cos(current.azimuth! - azimuth(next)) > .99999
    }, { timeout: 45_000 }).toBe(true)
    await button(page, '首页').click()
    await expect(page.locator('.sw-project-library .sw-empty-state')).toBeVisible()
    expect(errors).toEqual([])
  })
}

for (const [category, names] of Object.entries(groups)) {
  test(`opens the ${category} examples in 2D without installing unedited copies`, async ({ page }) => {
    const heavy: string[] = []
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', req => {
      if (/\/render\/three\/|\/render-three-|\/three\.module|\.glb$/.test(req.url())) heavy.push(req.url())
    })
    await page.goto('./')
    await button(page, category).click()
    const covers = await page.locator('.sw-showcase-image').evaluateAll(images => images.map(image => image.getAttribute('src')))
    expect(new Set(covers).size).toBe(names.length)
    for (const name of names) {
      await expect(page.locator('.sw-showcase-title strong')).toHaveText(names)
      await page.locator('.sw-showcase-image').evaluateAll(images => Promise.all(images.map(async image => {
        const thumb = image as HTMLImageElement
        await thumb.decode()
        if (thumb.naturalWidth !== 640 || thumb.naturalHeight !== 480) throw new Error(thumb.src)
      })))
      await button(page, name).click()
      await expect(title(page)).toHaveValue(name)
      await expect(page.getByText('示范预览 · 编辑后另存')).toBeVisible()
      await expect(page.getByLabel('编辑战术地图')).toBeVisible()
      if (category === '精选') {
        const plan = page.locator('.sw-canvas2d')
        await expect.poll(() => plan.evaluate((canvas: HTMLCanvasElement) => {
          if (canvas.hasAttribute('data-refining')) return false
          const ctx = document.createElement('canvas').getContext('2d')!
          ctx.drawImage(canvas, 0, 0, 100, 80)
          const pixels = ctx.getImageData(0, 0, 100, 80).data
          return new Set(new Uint32Array(pixels.buffer)).size > 100
        })).toBe(true)
      }
      await button(page, '首页').click()
      await expect(button(page, category)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.sw-project-library .sw-empty-state')).toBeVisible()
    }
    expect(heavy).toEqual([])
    expect(errors).toEqual([])
  })
}

test('opens the classic riverside town with its roofs on and all 86 rooms in the preview', async ({ page }) => {
  // Software WebGL draws the full town, then its close-up, before the return click.
  test.slow()
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-open-3d="terraced"]').click()
  await expect(title(page)).toHaveValue('河畔街区')
  await expectThreeReady(page)
  const camera = page.getByRole('combobox', { name: '取景', exact: true })
  await Promise.all([
    expect(camera).toHaveValue('overview'),
    expect(button(page, '带顶')).toHaveAttribute('aria-pressed', 'true'),
    expect(page.locator('.sw-map-counts')).toContainText('房间 86'),
  ])
  await camera.selectOption('waterside')
  await expect(camera).toHaveValue('waterside')
  await button(page, '首页').click()
  await expect(page.locator('.sw-project-library .sw-empty-state')).toBeVisible()
})

test('downloads a full editable example and a generated scene, keeping private edits separate from the original', async ({ page }) => {
  await page.goto('./')
  for (const [category, name] of [['主题对照', '河湾街 · 现代'], ['街区建筑', '河畔旅店']]) {
    await button(page, category).click()
    const scene = page.getByRole('group', { name, exact: true })
    const [download] = await Promise.all([
      page.waitForEvent('download'), scene.getByRole('button', { name: '下载工程' }).click(),
    ])
    expect(download.suggestedFilename()).toBe(name + '.sceneweave2.zip')
    const buffer = await readFile(await download.path())
    const project = unzipSync(buffer)
    expect(JSON.parse(strFromU8(project['world.json'])).name).toBe(name)
    if (name === '河畔旅店') {
      expect(Object.values(project).some(bytes => bytes.length > 60_000)).toBe(true)
      await page.getByLabel('选择要导入的地图或工程').setInputFiles({ buffer, name: download.suggestedFilename(), mimeType: 'application/zip' })
      await expect(title(page)).toHaveValue(name)
      await title(page).fill('我的旅店')
      await title(page).press('Enter')
      await button(page, '首页').click()
      await expect(page.locator('.sw-project-row')).toContainText('我的旅店')
    }
  }
  await page.goto('./?scene=riverside-inn')
  await expect(title(page)).toHaveValue('河畔旅店')
  await button(page, '首页').click()
  await expect(page.locator('.sw-project-row')).toHaveCount(1)
  await expect(page.locator('.sw-project-row')).toContainText('我的旅店')
})

test('switches cover stills without loading a renderer and opens the selected view', async ({ page }) => {
  allowLongThreeSequence(page, 3)
  const requests: string[] = []
  page.on('request', req => requests.push(new URL(req.url()).pathname))
  await page.goto('./')
  const cover = page.locator('.sw-scene-landscape')
  await expect(cover).toHaveAttribute('src', /\/sky-island-view\.webp$/)
  await cover.evaluate((image: HTMLImageElement) => image.decode())
  await button(page, '2D').click()
  await expect(cover).toHaveAttribute('src', /\/sky-island-plan\.webp$/)
  await button(page, '3D').click()
  await expect(button(page, '3D')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '2D').click()
  await cover.evaluate((image: HTMLImageElement) => image.decode())
  expect(requests.filter(path => /\/render-three-|\/three\.module|\/v2\/render\/|\.glb$|\.sceneweave2\.zip$/.test(path))).toEqual([])
  await button(page, '进入封面地图').locator('img').click()
  await expect(title(page)).toHaveValue('云境浮空城')
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await button(page, '首页').click()
  await expect(button(page, '2D')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '3D').click()
  await button(page, '进入封面沙盘').press('Enter')
  await expectThreeReady(page)
  await expect(title(page)).toHaveValue('云境浮空城')
  expect(await page.evaluate(() => window.__sceneweave3dMetrics?.().effects?.composition)).toBe('world')
})

test('fits all five categories on the home page and inside the template picker at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('./')
  const categories = page.getByRole('group', { name: '示范场景分类' })
  await expect(categories.getByRole('button')).toHaveText(Object.keys(groups))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await button(page, '新建地图').click()
  const dialog = page.getByRole('dialog', { name: '新建地图' })
  await dialog.getByRole('button', { name: '使用模板' }).click()
  const picker = dialog.getByRole('group', { name: '示范场景分类' })
  await expect(picker.getByRole('button')).toHaveText(Object.keys(groups))
  await picker.getByRole('button', { name: '地形水域' }).click()
  await expect(dialog.locator('.sw-showcase-title strong')).toHaveText(groups.地形水域)
  expect(await dialog.locator('.sw-modal-body').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('keeps a narrow home usable, returns focus and finds a nested map from the library', async ({ page }) => {
  for (const width of [320, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('./')
    await button(page, '街区建筑').click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await expect(button(page, '新建地图')).toBeInViewport({ ratio: 1 })
  }
  const create = button(page, '新建地图')
  await create.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(create).toBeFocused()
  await button(page, '前往本地工程库').click()
  await expect(page.getByRole('heading', { name: '本地工程库' })).toBeFocused()
  await button(page, '新建工程').click()
  await page.getByRole('textbox', { name: '新建工程' }).fill('王城')
  await button(page, '保存').click()
  await button(page, '王城').click()
  await button(page, '在此新建地图').click()
  const dialog = page.getByRole('dialog', { name: '新建地图' })
  await dialog.getByRole('button', { name: '使用模板' }).click()
  await dialog.getByRole('button', { name: '地形水域' }).click()
  await dialog.getByRole('button', { name: '松崖渡口' }).click()
  await title(page).fill('西门渡口')
  await title(page).press('Enter')
  await button(page, '首页').click()
  await expect(button(page, '街区建筑')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '目录').click()
  const search = page.getByRole('searchbox', { name: '搜索所有工程和地图' })
  await search.fill('不存在')
  await expect(page.locator('.sw-project-library .sw-empty-state')).toContainText('没有匹配项')
  await search.fill('渡口')
  await expect(page.locator('.sw-project-row')).toContainText('西门渡口')
  await expect(page.locator('.sw-project-row')).toContainText('王城')
  await button(page, '继续编辑').click()
  await expect(title(page)).toHaveValue('西门渡口')
})
