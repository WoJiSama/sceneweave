import { expect, test } from '@playwright/test'
import { keyboardProjectBackup, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { openGenerationTask } from './workspace-navigation-helpers'
import { openDetailsBySummary } from './workspace-ux-helpers'
import { sewerExploration } from '../src/shared/generation/exploration-examples'
import { mapMoodEnvironment } from '../src/shared/generation/map-mood'
import { visualBase } from '../src/shared/visual/base'

// Exercise the same Canvas compositing path as the local map harness.
test.use({ launchOptions: { args: ['--disable-accelerated-2d-canvas'] } })

test('exploration generation previews both audiences and saves editable underground structures', async ({ page }, info) => {
  test.setTimeout(120_000)
  await page.goto('./#home')
  await page.getByTestId('workspace-home').getByRole('button', { name: '生成地图', exact: true }).click()
  await openGenerationTask(page, '探索场景')
  const panel = page.getByRole('region', { name: '探索场景生成', exact: true })
  await openDetailsBySummary(panel, /^高级与精细参数$/)
  const title = '灰渠城页面核验'
  const input = { ...sewerExploration, title, checks: [
    { id: 'gm-test-crossing', widthMm: 1200, points: [{ x: 15900, y: 5200 }, { x: 20100, y: 5200 }] },
  ] }
  const loadRecipe = (request: unknown) => panel.locator('input[type=file]').setInputFiles({ name: 'exploration.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(request)) })
  await loadRecipe(input)
  await expect(panel.getByLabel('地图名称', { exact: true })).toHaveValue(title)
  await panel.getByRole('button', { name: '生成探索预览', exact: true }).click()
  const preview = panel.getByRole('region', { name: '探索预览', exact: true })
  const playerImage = preview.getByRole('img', { name: '无房间名的探索场景玩家预览', exact: true })
  const rockInkDensity = () => playerImage.evaluate(async (image, { widthMm, heightMm }) => {
    const bitmap = await createImageBitmap(await (await fetch((image as HTMLImageElement).src)).blob())
    try {
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      const sx = bitmap.width / widthMm, sy = bitmap.height / heightMm
      // Sample equal areas just outside the watch room and farther into solid rock.
      return [2220, 1120].map(y => {
        const { data } = ctx.getImageData(Math.round(4200 * sx), Math.round(y * sy), Math.round(2600 * sx), Math.round(450 * sy))
        let dark = 0
        for (let i = 0; i < data.length; i += 4) if (Math.max(data[i], data[i + 1], data[i + 2]) < 195) dark++
        return dark / (data.length / 4)
      })
    } finally { bitmap.close() }
  }, { widthMm: input.widthMm, heightMm: input.heightMm })
  await expect(playerImage).toBeVisible({ timeout: 60_000 })
  await expect(preview.getByRole('status')).toContainText('13/13')
  const [originalEdge, originalRock] = await rockInkDensity()
  expect(originalEdge).toBeLessThan(.02)
  expect(originalRock).toBeLessThan(.02)
  await preview.getByRole('button', { name: '主持人图', exact: true }).click()
  await expect(preview.getByRole('img', { name: '探索场景主持人预览', exact: true })).toBeVisible()
  const adopt = preview.getByRole('button', { name: '采用并另存新工程', exact: true })
  await panel.getByLabel('地图名称', { exact: true }).fill('已变更')
  await expect(adopt).toBeDisabled()
  await panel.getByLabel('地图名称', { exact: true }).fill('灰渠城页面核验')
  await panel.getByText('水道 · 2 米宽', { exact: true }).click()
  await panel.getByText('水道中心线 · 7', { exact: true }).click()
  const entryWidth = panel.getByRole('spinbutton', { name: '该点渠宽（米）', exact: true }).nth(2)
  await entryWidth.fill('2')
  await entryWidth.fill('')
  const caveApproach = panel.getByText('废弃档案室 ↔ 积水祷告室 · 洞道', { exact: true })
  await caveApproach.click()
  await expect(panel.getByRole('combobox', { name: '洞道轮廓', exact: true }).filter({ visible: true })).toHaveValue('natural')
  await panel.getByRole('combobox', { name: '画法', exact: true }).selectOption('lit')
  await panel.getByRole('combobox', { name: '氛围', exact: true }).selectOption('worked')
  await panel.getByRole('button', { name: '生成探索预览', exact: true }).click()
  await expect(adopt).toBeEnabled({ timeout: 60_000 })
  // Compare the secret cover and its adjoining public masonry at full pixel precision.
  const hideoutCrop = { top: .56, right: .18 }
  const hideoutPixels = () => playerImage.evaluate(async (image, crop) => {
    const bitmap = await createImageBitmap(await (await fetch((image as HTMLImageElement).src)).blob())
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      const top = Math.floor(bitmap.height * crop.top)
      const pixels = ctx.getImageData(0, top, Math.floor(bitmap.width * crop.right), bitmap.height - top).data
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', pixels)))
    } finally { bitmap.close() }
  }, hideoutCrop)
  const withSecret = await hideoutPixels()
  await adopt.click()
  await page.getByRole('dialog', { name: '确认打开工程', exact: true }).getByRole('button', { name: '保存并打开副本', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const { document } = await keyboardProjectBackup(page, info.outputPath('exploration.sceneweave'))
  expect(document.title).toBe(title)
  expect(visualBase(document)?.environment).toEqual(mapMoodEnvironment('warm-lit'))
  expect(Object.values(visualBase(document)?.lights ?? {}).some(light => light.wallOcclusion)).toBe(true)
  expect(Object.values(document.paths).filter(path => path.assembly?.bridge)).toHaveLength(2)
  expect(document.paths['exploration:south-bridge'].assembly?.bridge?.finish).toBe('timber')
  expect(document.terrainConnections['exploration:service-stairs']).toMatchObject({ kind: 'stairs', widthMm: 1610,
    staircase: { preset: 'cut-stone', layout: { kind: 'stretch', stepCount: 9 } } })
  expect(document.terrainAreas['exploration:main-channel']).toMatchObject({ blocksMovement: true, groundElevationMm: -1250 })
  expect(document.terrainAreas['exploration:chapel:pool'].blocksMovement).toBe(true)
  expect(document.rooms['exploration:hideout'].visibility).toBe('gm')
  expect(document.openings['exploration:hidden-tunnel:opening:1']).toMatchObject({ secret: true, revealed: false })
  const cover = Object.values(document.regions).filter(region => region.kind === 'manualMask')
  expect(cover.length).toBeGreaterThan(0)
  const bounds = document.exportBoundsMm
  expect(cover.every(region => region.boundaryMm.every(({ x, y }) =>
    x <= bounds.x + bounds.width * hideoutCrop.right && y >= bounds.y + bounds.height * hideoutCrop.top))).toBe(true)
  const ids = Object.values(document.props).map(prop => prop.definitionRef?.id)
  for (const key of ['pump', 'shelf', 'altar', 'basin']) expect(ids).toContain(`exploration-prop-v1-${key}`)
  expect(document.terrainAreas['exploration:old-outflow'].surfaceStyle?.overlays[0]?.id).toBe('exploration:old-outflow:crushed-stone')

  await openGenerationTask(page, '探索场景')
  const publicTitle = '灰渠城公开范围核验'
  await openDetailsBySummary(panel, /^高级与精细参数$/)
  await loadRecipe({ ...input, title: publicTitle, recipe: { ...input.recipe, finish: 'lit', mood: 'worked',
    spaces: input.recipe.spaces.filter(space => space.visibility !== 'gm'),
    passages: input.recipe.passages.filter(passage => passage.condition !== 'secret') } })
  await expect(panel.getByLabel('地图名称', { exact: true })).toHaveValue(publicTitle)
  await panel.getByRole('button', { name: '生成探索预览', exact: true }).click()
  await expect(adopt).toBeEnabled({ timeout: 60_000 })
  expect(await hideoutPixels()).toEqual(withSecret)

  const handDrawn = { ...input, title: '灰渠城手绘核验', operations: [{ kind: 'art-style', style: 'handDrawn' }] }
  await loadRecipe(handDrawn)
  await expect(panel.getByLabel('地图名称', { exact: true })).toHaveValue(handDrawn.title)
  await panel.getByRole('button', { name: '生成探索预览', exact: true }).click()
  await expect(adopt).toBeEnabled({ timeout: 60_000 })
  const handDrawnSecret = await hideoutPixels()
  const [handDrawnEdge, handDrawnRock] = await rockInkDensity()
  expect(handDrawnEdge).toBeGreaterThan(.10)
  expect(handDrawnRock).toBeLessThan(.02)
  await loadRecipe({ ...handDrawn, title: publicTitle, recipe: { ...input.recipe,
    spaces: input.recipe.spaces.filter(space => space.visibility !== 'gm'),
    passages: input.recipe.passages.filter(passage => passage.condition !== 'secret') } })
  await expect(panel.getByLabel('地图名称', { exact: true })).toHaveValue(publicTitle)
  await panel.getByRole('button', { name: '生成探索预览', exact: true }).click()
  await expect(adopt).toBeEnabled({ timeout: 60_000 })
  expect(await hideoutPixels()).toEqual(handDrawnSecret)
})

test('imports editable outlines for a joined passage', async ({ page }, info) => {
  await page.goto('./#home')
  await page.getByTestId('workspace-home').getByRole('button', { name: '生成地图', exact: true }).click()
  await openGenerationTask(page, '探索场景')
  const panel = page.getByRole('region', { name: '探索场景生成', exact: true })
  await openDetailsBySummary(panel, /^高级与精细参数$/)
  const points = (rows: [number, number][]) => rows.map(([x, y]) => ({ x, y }))
  const input = { title: '接续通廊', widthMm: 13000, heightMm: 7000, recipe: { kind: 'exploration', spaces: [
    { id: 'west', name: '西侧步道', role: 'walkway', at: { x: 3500, y: 4000 },
      outlineMm: points([[1000, 1000], [6500, 1000], [6500, 3100], [5500, 3100], [5500, 5900], [1000, 5900]]) },
    { id: 'east', name: '东侧步道', role: 'walkway', at: { x: 10500, y: 4000 },
      outlineMm: points([[8500, 1000], [12000, 1000], [12000, 5900], [8500, 5900]]) },
  ], passages: [{ id: 'walk', from: 'west', to: 'east', kind: 'corridor', fromSide: 'east', toSide: 'west',
    widthMm: 950, alignmentMm: 2150, outlineMm: points([[6500, 1300], [8500, 1200], [8500, 3000], [7400, 3070], [6500, 3000]]) }] } }
  await panel.locator('input[type=file]').setInputFiles({ name: 'joined-passage.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)) })
  await panel.getByText('西侧步道 ↔ 东侧步道 · 砌石通廊', { exact: true }).click()
  await panel.getByText('通路自定边界 · 5', { exact: true }).click()
  await panel.getByRole('spinbutton', { name: '纵向位置（米）', exact: true }).nth(1).fill('1.1')
  await panel.getByRole('button', { name: '生成探索预览', exact: true }).click()
  const preview = panel.getByRole('region', { name: '探索预览', exact: true })
  await expect(preview.getByRole('status')).toContainText('1/1', { timeout: 30_000 })
  await preview.getByRole('button', { name: '采用并另存新工程', exact: true }).click()
  await page.getByRole('dialog', { name: '确认打开工程', exact: true }).getByRole('button', { name: '保存并打开副本', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const { document } = await keyboardProjectBackup(page, info.outputPath('joined-passage.sceneweave'))
  expect(document.terrainAreas['exploration:walk'].boundaryMm.map(vertex => vertex.positionMm)).toContainEqual({ x: 8500, y: 1100 })
})

test('plans a mine before drawing and saves the built-in hand-drawn result', async ({ page }, info) => {
  test.setTimeout(120_000)
  await page.goto('./#home')
  await page.getByTestId('workspace-home').getByRole('button', { name: '生成地图', exact: true }).click()
  await openGenerationTask(page, '探索场景')
  const panel = page.getByRole('region', { name: '探索场景生成', exact: true })
  await panel.getByRole('combobox', { name: '题材', exact: true }).selectOption('mine')
  await openDetailsBySummary(panel, /^高级与精细参数$/)
  await panel.getByRole('checkbox', { name: '安排秘密空间' }).uncheck()
  await expect(panel.getByRole('combobox', { name: '成图画风' })).toHaveValue('handDrawn')
  const design = panel.getByRole('region', { name: '探索规划' })
  await expect(design.getByRole('list', { name: '计划走查' })).toContainText('窄湿维修梯')
  await design.getByText('查看空间与连通关系', { exact: true }).click()
  await expect(design.getByText('钥匙在支护料库')).toBeVisible()
  await panel.getByRole('button', { name: '生成探索预览', exact: true }).click()
  const preview = panel.getByRole('region', { name: '探索预览', exact: true })
  await expect(preview.getByText('入口走查 · 3/3 条通过')).toBeVisible({ timeout: 60_000 })
  await expect(preview.getByRole('list', { name: '路线取舍' })).toContainText('通行净宽有区别')
  await expect(preview.getByRole('list', { name: '路线取舍' })).toContainText('移动代价有区别')
  const player = preview.getByRole('img', { name: '无房间名的探索场景玩家预览' })
  const handDrawn = await player.getAttribute('src')
  const original = preview.getByRole('button', { name: '原画对照' })
  await original.click()
  await expect(original).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
  await expect(player).not.toHaveAttribute('src', handDrawn!)
  await preview.getByRole('button', { name: '主持人图', exact: true }).click()
  await expect(preview.getByRole('img', { name: '探索场景主持人预览' })).toBeVisible()
  await preview.getByRole('button', { name: '采用并另存新工程', exact: true }).click()
  await page.getByRole('dialog', { name: '确认打开工程', exact: true }).getByRole('button', { name: '保存并打开副本', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const { document } = await keyboardProjectBackup(page, info.outputPath('planned-mine.sceneweave'))
  expect(document.artStyle?.active).toBe('handDrawn')
  expect(document.openings['exploration:stores-cut:opening:1']).toMatchObject({ state: 'closed', locked: true })
  expect(document.notes['exploration:storage:keys']).toMatchObject({ visibility: 'gm', anchor: { type: 'point' } })
  expect(Object.values(document.props).some(prop => prop.definitionRef?.id === 'exploration-prop-v1-ore-cart')).toBe(true)

  await openGenerationTask(page, '探索场景')
  await panel.getByRole('combobox', { name: '题材', exact: true }).selectOption('sewer')
  await openDetailsBySummary(panel, /^高级与精细参数$/)
  await panel.getByRole('button', { name: '按当前规划编辑空间与通路' }).click()
  await expect(panel.getByRole('heading', { name: '空间', exact: true })).toBeVisible()
  await expect(panel.getByText('街井值守室 · 值班室', { exact: true })).toBeVisible()
})
