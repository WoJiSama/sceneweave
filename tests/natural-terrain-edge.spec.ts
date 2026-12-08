import { expectDirectEdit, openDetailsBySummary } from './workspace-ux-helpers'
import { expect, test, type Page } from '@playwright/test'
import type { SceneDocument } from '../src/shared/model/scene'
import { createKeyboardProject, keyboardProjectBackup } from './keyboard-ux-helpers'
import { openGenerationTask, openSceneObjects } from './workspace-navigation-helpers'

async function current(page: Page): Promise<SceneDocument> {
  return page.evaluate(async () => {
    const source = '/src/editor/main/Workbench.tsx'
    const { nativeWorkspace } = await import(source)
    return structuredClone(nativeWorkspace.getState().project!.document)
  })
}

async function saved(page: Page) {
  await expect(page.locator('.asset-save')).toHaveText('已保存', { timeout: 90_000 })
}

async function openEdgePanel(page: Page, id = 'ridge') {
  const list = await openSceneObjects(page)
  await list.getByLabel('搜索场景对象', { exact: true }).fill(id)
  await list.locator(`.asset-entity-list [data-entity-id=${JSON.stringify(id)}]`).click()
  const inspector = page.getByRole('region', { name: '室外对象属性', exact: true })
  await openDetailsBySummary(inspector, /^地形边缘大样$/)
  const panel = inspector.getByRole('group', { name: '地形边缘大样', exact: true })
  await expect(panel).toBeVisible()
  return panel
}

async function applied(page: Page) {
  await expectDirectEdit(page)
  await saved(page)
}

test('edge defaults and per-field overrides survive the editor preview, undo and cold import', async ({ page, context }) => {
  test.setTimeout(180_000)
  await page.goto('/')
  const archive = await page.evaluate(async () => {
    const sample = '/src/platform/browser/content/visual-samples.ts'
    const commands = '/src/application/workspace/prepare.ts'
    const workspace = '/src/application/workspace/project.ts'
    const file = '/src/shared/project/file.ts'
    const runtime = '/src/platform/browser/runtime.ts'
    const { createVisualBlankProject } = await import(sample)
    const { prepareCompositionCommands } = await import(commands)
    const { toBundle } = await import(workspace)
    const { exportProject } = await import(file)
    const { validation } = await import(runtime)
    const project = await createVisualBlankProject({ title: '独立编辑验证 · 层岩', widthMm: 24000, heightMm: 18000, preset: 'narrative' })
    const ctx = { ids: { nextId: () => crypto.randomUUID() }, clock: { now: () => project.document.createdAt } }
    const placed = await prepareCompositionCommands(project, [{
      type: 'createTerrainArea', id: 'ridge', floorId: Object.keys(project.document.floors)[0], groundElevationMm: 2000,
      boundaryMm: [{ x: 4000, y: 4000 }, { x: 20000, y: 4000 }, { x: 20000, y: 14000 }, { x: 4000, y: 14000 }],
    }], { runtime: ctx, validation })
    const bytes = await exportProject(toBundle(placed), validation)
    let text = ''
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
    return btoa(text)
  })
  await page.getByRole('button', { name: '打开工程文件', exact: true }).click()
  await page.getByTestId('native-project-file').setInputFiles({ name: 'earth.sceneweave', mimeType: 'application/octet-stream', buffer: Buffer.from(archive, 'base64') })
  await expect(page.getByTestId('outdoor-workbench')).toBeVisible({ timeout: 90_000 })
  await saved(page)
  const footprint = (await current(page)).terrainAreas.ridge.boundaryMm
  let panel = await openEdgePanel(page)
  await panel.getByLabel('选用大样', { exact: true }).selectOption('weathered-ledge')
  await panel.getByRole('button', { name: '预览地形边缘', exact: true }).click()
  await applied(page)
  expect((await current(page)).terrainAreas.ridge.edgeFinish?.base).toMatchObject({ form: 'layered', weathering: .86 })

  panel = await openEdgePanel(page)
  await panel.getByLabel('作用范围', { exact: true }).selectOption('span')
  await panel.getByLabel('贴地草木', { exact: true }).fill('0.35')
  await panel.getByRole('button', { name: '预览地形边缘', exact: true }).click()
  await applied(page)
  expect((await current(page)).terrainAreas.ridge.edgeFinish?.local[footprint[0].segmentId]).toEqual({ grass: .35 })

  panel = await openEdgePanel(page)
  await panel.getByLabel('边缘宽度（毫米）', { exact: true }).fill('1500')
  await panel.getByRole('button', { name: '预览地形边缘', exact: true }).click()
  await applied(page)
  const ridge = (await current(page)).terrainAreas.ridge
  expect(ridge.boundaryMm).toEqual(footprint)
  expect(ridge.edgeFinish?.base?.widthMm).toBe(1500)
  expect(ridge.edgeFinish?.local[footprint[0].segmentId]).toEqual({ grass: .35 })
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click()
  await saved(page)
  expect((await current(page)).terrainAreas.ridge.edgeFinish?.base?.widthMm).toBe(3050)
  await page.getByRole('button', { name: '重做编辑', exact: true }).click()
  await saved(page)
  panel = await openEdgePanel(page)
  await panel.locator('summary').filter({ hasText: /^我的大样$/ }).click()
  await panel.getByLabel('大样名称', { exact: true }).fill('苔台示例')
  await panel.getByRole('button', { name: '保存当前设置到我的大样', exact: true }).click()
  await expect(panel.getByRole('status').filter({ hasText: '已保存到本浏览器的我的大样。' })).toBeVisible()

  const cold = await context.newPage()
  await cold.goto('/#home')
  await expect(cold.getByTestId('workspace-home')).toBeVisible({ timeout: 90_000 })
  await cold.getByTestId('workspace-home').locator('.home-project-row').filter({ hasText: '独立编辑验证 · 层岩' })
    .getByRole('button', { name: /^(打开|继续编辑)$/ }).click()
  await saved(cold)
  expect((await current(cold)).terrainAreas.ridge).toEqual(ridge)
  const reopenedPanel = await openEdgePanel(cold)
  const preset = reopenedPanel.getByLabel('选用大样', { exact: true })
  await preset.selectOption({ label: '我的 · 苔台示例' })
  await expect(reopenedPanel.getByLabel('岩层风化', { exact: true })).toHaveValue('0.86')
})

test('a generated river keeps its selected edge preset through adoption, local editing and fresh import', async ({ page, browser }, info) => {
  test.setTimeout(240_000)
  await createKeyboardProject(page, '河谷大样验证', { widthMeters: 24, heightMeters: 18 })
  const before = await current(page)
  await openGenerationTask(page, '自然地形')
  const generation = page.getByRole('region', { name: '生成自然地形', exact: true })
  await generation.getByRole('button', { name: '选择河谷地形', exact: true }).click()
  await openDetailsBySummary(generation, /^高级与精细参数$/)
  await generation.getByLabel('地形方案种子', { exact: true }).fill('terrain-v1-0')
  await generation.getByLabel('地形边缘大样', { exact: true }).selectOption('weathered-ledge')
  await generation.getByRole('button', { name: '生成地形预览', exact: true }).click()
  const preview = page.getByRole('group', { name: '当前画布生成预览', exact: true })
  await expect(preview).toBeVisible({ timeout: 90_000 })
  await preview.getByRole('button', { name: '候选详情', exact: true }).click()
  const candidate = page.getByRole('article', { name: '当前地形候选', exact: true })
  await expect(candidate).toContainText('河谷 · terrain-v1-0', { timeout: 90_000 })
  expect(await current(page)).toEqual(before)
  await preview.getByRole('button', { name: '加入当前画布', exact: true }).click()
  await expect(candidate).toHaveCount(0, { timeout: 90_000 })
  await saved(page)

  const generated = await current(page)
  expect(generated.sceneId).toBe(before.sceneId)
  const bank = Object.values(generated.terrainAreas).find(area => area.groundElevationMm > 0 && area.edgeFinish?.base?.form === 'layered')
  if (!bank?.edgeFinish) throw new Error('Expected a layered canyon bank with the selected edge finish.')
  const finish = bank.edgeFinish
  expect(finish.base).toMatchObject({ form: 'layered', widthMm: 3050, rubble: .45, weathering: .95 })
  const segment = bank.boundaryMm.find(row => finish.local[row.segmentId]?.weathering === .86)
  if (!segment) throw new Error('Expected an exposed edge segment with the preset weathering.')
  const { segmentId } = segment
  const panel = await openEdgePanel(page, bank.id)
  await panel.getByLabel('作用范围', { exact: true }).selectOption('span')
  await panel.getByLabel('起始边段', { exact: true }).selectOption(segmentId)
  await panel.getByLabel('贴地草木', { exact: true }).fill('0.31')
  await panel.getByRole('button', { name: '预览地形边缘', exact: true }).click()
  await applied(page)

  const file = info.outputPath('river.sceneweave')
  const backup = await keyboardProjectBackup(page, file)
  const edited = backup.document.terrainAreas[bank.id]
  expect(edited).toEqual({ ...bank, edgeFinish: { ...finish, local: {
    ...finish.local, [segmentId]: { ...finish.local[segmentId], grass: .31 },
  } } })
  expect(backup.document.terrainConnections).toEqual(generated.terrainConnections)
  expect(backup.document.paths).toEqual(generated.paths)

  const cold = await browser.newContext()
  try {
    const reopened = await cold.newPage()
    await reopened.goto(new URL('./#home', page.url()).href)
    await reopened.getByTestId('native-project-file').setInputFiles(file)
    await saved(reopened)
    expect((await current(reopened)).terrainAreas[edited.id]).toEqual(edited)
  } finally { await cold.close() }
})
