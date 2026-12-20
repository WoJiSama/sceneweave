import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { expectThreeReady } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const title = (page: Page) => page.getByRole('textbox', { name: '工程名称' })
const groups = {
  精选: ['余烬酒馆与旅舍', '溪岸巡林补给站', '旧墓库', '河畔街区'],
  主题对照: ['河湾街 · 中世纪', '河湾街 · 童话', '河湾街 · 现代'],
  街区建筑: ['河畔旅店', '琥珀街', '琥珀镇'],
  地形水域: ['松崖渡口', '晴岚河 · 一河五岸', '山脊与谷地', '黑岩弯 · 熔岩'],
}

for (const [category, names] of Object.entries(groups)) {
  test(`opens the ${category} examples in 2D without installing unedited copies`, async ({ page }) => {
    const heavy: string[] = []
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
      await button(page, '首页').click()
      await expect(button(page, category)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.sw-project-library .sw-empty-state')).toBeVisible()
    }
    expect(heavy).toEqual([])
  })
}

test('opens the featured riverside town with its roofs on and all 86 rooms in the preview', async ({ page }) => {
  // Software WebGL draws the full town, then its close-up, before the return click.
  test.slow()
  await page.goto('./')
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
  const requests: string[] = []
  page.on('request', req => requests.push(new URL(req.url()).pathname))
  await page.goto('./')
  await button(page, '2D').click()
  await expect(page.locator('.sw-scene-landscape')).toHaveAttribute('src', /plan\.webp$/)
  await button(page, '3D').click()
  await expect(button(page, '3D')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '2D').click()
  await page.locator('.sw-scene-landscape').evaluate((image: HTMLImageElement) => image.decode())
  expect(requests.filter(path => /\/render-three-|\/three\.module|\/v2\/render\/|\.glb$|\.sceneweave2\.zip$/.test(path))).toEqual([])
  await button(page, '进入封面地图').locator('img').click()
  await expect(title(page)).toHaveValue('溪岸巡林补给站')
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await button(page, '首页').click()
  await expect(button(page, '2D')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '3D').click()
  await button(page, '进入封面沙盘').press('Enter')
  await expectThreeReady(page)
  await expect(title(page)).toHaveValue('溪岸巡林补给站')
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
