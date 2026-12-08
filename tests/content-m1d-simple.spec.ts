import { acknowledgeAssetQuality } from './asset-quality-helpers'
import { openSamples, openSceneSettings, openWorkspaceModule } from './workspace-navigation-helpers'
import { expectDirectEdit, openDetailsBySummary } from './workspace-ux-helpers'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import type { Workspace } from '../src/application/workspace/workspace'
import type { WorkspaceRepository } from '../src/editor/main/repository'

// Bounded feature checks, not the postponed full regression/4K/performance matrix.
type Dev = { workspace: Workspace; repository: WorkspaceRepository }
const home = (page: Page) => page.getByTestId('workspace-home')
const library = (page: Page) => page.getByRole('region', { name: '组件素材库', exact: true })
async function settled(page: Page) {
  await expect(page.getByTestId('outdoor-workbench')).toBeVisible()
  await expect(page.locator('.asset-busy')).toHaveCount(0, { timeout: 30000 })
  await expect(page.locator('.asset-save')).toHaveText('已保存', { timeout: 30000 })
  await expect(page.locator('.asset-map-wrap')).toHaveAttribute('aria-busy', 'false', { timeout: 30000 })
}
async function current(page: Page) {
  return page.evaluate(async () => {
    const { workspace, repository } = Reflect.get(window, '__sceneweaveOutdoorDev') as Dev
    const state = workspace.getState(), project = state.project
    if (!project) throw new Error('Expected real UI-created project')
    const saved = await repository.load(project.document.sceneId)
    return { document: structuredClone(project.document), assetCount: Object.keys(project.assets).length,
      persisted: saved ? structuredClone(saved.document) : null, canUndo: state.canUndo }
  })
}
async function blank(page: Page, recipe: string) {
  await page.goto('/#home')
  await home(page).getByRole('button', { name: '新建地图', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建空白场景', exact: true })
  await dialog.getByLabel('场景名称', { exact: true }).fill(`M1-D 分步制作 ${recipe}`)
  await dialog.getByRole('button', { name: '创建空白地图', exact: true }).click()
  await expect(dialog).toHaveCount(0); await settled(page)
}
async function adoptCandidate(page: Page) {
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  const button = review.getByRole('button', { name: '应用修改', exact: true })
  await expect(review).toBeVisible({ timeout: 30000 })
  const maskImpact = review.getByRole('checkbox', { name: '确认遮罩对公开内容的影响', exact: true })
  if (await maskImpact.count()) await maskImpact.check({ timeout: 30_000 })
  await acknowledgeAssetQuality(page)
  await expect(button).toBeEnabled({ timeout: 30000 }); await button.click(); await settled(page)
}

for (const sample of [{ name: '苔石墓园', kind: 'graveyard' }, { name: '灰烬熔脉', kind: 'volcano' }]) {
  test(`content simple: ${sample.name} opens a real editable sample and saves a property edit`, async ({ page }, info) => {
    test.setTimeout(90000)
    await blank(page, sample.kind)
    await openSamples(page)
    await page.getByTestId('workspace-inspector').getByRole('region', { name: '场景样板', exact: true })
      .getByRole('button', { name: sample.name + ' · 内容小样', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '确认打开工程', exact: true })
    await expect(dialog).toBeVisible({ timeout: 30000 })
    await dialog.getByRole('button', { name: '保存并打开副本', exact: true }).click()
    await expect(dialog).toHaveCount(0); await settled(page)
    const before = await current(page)
    expect(before.persisted).toEqual(before.document)
    expect(before.assetCount).toBe(sample.kind === 'graveyard' ? 57 : 58)
    expect(Object.keys(before.document.prefabInstances)).toHaveLength(sample.kind === 'graveyard' ? 4 : 2)
    if (sample.kind === 'volcano') {
      expect(before.document.terrainAreas['volcano-lava-visual'].blocksMovement).toBe(false)
      expect(before.document.terrainAreas['volcano-lava-visual'].surfaceStyle?.base.materialRef).toEqual({ id: 'content-m-lava-hot', version: 1 })
      expect(before.document.regions['volcano-lava-hazard']).toMatchObject({ kind: 'hazard', blocksMovement: true })
      expect(before.document.terrainConnections['volcano-access-ramp'].kind).toBe('ramp')
      const resources = await page.evaluate(async () => {
        const project = (Reflect.get(window, '__sceneweaveOutdoorDev') as Dev).workspace.getState().project!
        const hot = project.document.assets['content-a-lava-hot'], original = project.document.assets['content-a-lava']
        const sha = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer)), value => value.toString(16).padStart(2, '0')).join('')
        const bindings = project.licenseBindings.filter(binding => ['content-a-lava-hot', 'content-m-lava-hot'].includes(binding.subjectId))
        return { hot, original, material: project.document.materials['content-m-lava-hot'], record: project.assets[hot.sha256],
          actualHash: await sha(await project.resources.read(hot.sha256)), originalActualHash: await sha(await project.resources.read(original.sha256)), bindings,
          licenses: await Promise.all(bindings.map(async binding => {
            const hash = binding.licensePath.slice('licenses/'.length, -'.txt'.length), license = project.licenses[hash]
            return { hash, sha256: license.sha256, actualHash: await sha(new TextEncoder().encode(license.text)) }
          })) }
      })
      const [hotBytes, originalBytes] = await Promise.all([
        readFile('public/assets/sceneweave-handdrawn-content/lava-hot.png'),
        readFile('public/assets/sceneweave-handdrawn-content/lava.png'),
      ])
      const hotHash = createHash('sha256').update(hotBytes).digest('hex'), originalHash = createHash('sha256').update(originalBytes).digest('hex')
      expect(resources.hot).toMatchObject({ sha256: hotHash, mimeType: 'image/png', pixelWidth: 512, pixelHeight: 512, origin: { kind: 'original', canEmbed: true } })
      expect(resources.actualHash).toBe(hotHash); expect(resources.original.sha256).toBe(originalHash); expect(resources.originalActualHash).toBe(originalHash)
      expect(hotHash).not.toBe(originalHash)
      expect(resources.material).toMatchObject({ version: 1, textureAssetId: resources.hot.id, origin: { kind: 'original', canEmbed: true } })
      expect(resources.record).toMatchObject({ sha256: hotHash, sizeBytes: hotBytes.length, pixelWidth: 512, pixelHeight: 512 })
      expect(resources.bindings).toHaveLength(2)
      expect(resources.bindings).toEqual(expect.arrayContaining([
        expect.objectContaining({ subjectKind: 'asset', subjectId: 'content-a-lava-hot', licenseRef: 'MIT', embedding: 'allowed' }),
        expect.objectContaining({ subjectKind: 'material', subjectId: 'content-m-lava-hot', licenseRef: 'MIT', embedding: 'allowed' }),
      ]))
      for (const license of resources.licenses) { expect(license.actualHash).toBe(license.hash); expect(license.sha256).toBe(license.hash) }
      await info.attach('volcano-original-and-hot-resources.json', { body: JSON.stringify(resources, null, 2), contentType: 'application/json' })
    }
    await openWorkspaceModule(page, '场景')
    await page.getByRole('group', { name: '场景对象分类', exact: true }).getByRole('button', { name: '物件与装饰', exact: true }).click()
    const id = sample.kind === 'graveyard' ? 'graveyard-tree-west' : 'volcano-refined-rock'
    await page.getByLabel('搜索场景对象', { exact: true }).fill(id)
    await page.locator(`.asset-entity-list [data-entity-id="${id}"]`).click()
    const field = page.getByRole('spinbutton', { name: '物件旋转', exact: true })
    await field.fill('25'); await field.press('Tab'); await settled(page)
    const after = await current(page)
    expect(after.document.props[id].rotationDeg).toBe(25)
    expect(after.document.revision).toBe(before.document.revision + 1)
    expect(after.persisted).toEqual(after.document)
    await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await settled(page)
    expect((await current(page)).document.props[id]).toEqual(before.document.props[id])
    await page.getByRole('button', { name: '返回工程信息', exact: true }).click()
    await info.attach(`${sample.kind}.png`, { body: await page.screenshot(), contentType: 'image/png' })
    await info.attach(`${sample.kind}.json`, { body: JSON.stringify({ method: 'Normal blank creation and file-menu legacy sample review, actual PNG render, normal property edit, native save and undo; DEV observation only.', before, after }), contentType: 'application/json' })
  })
}

test('content simple: supplemental tags and refined comparison leave the original blank unchanged until explicit adoption', async ({ page }, info) => {
  test.setTimeout(90000)
  await blank(page, '目录与精修'); const before = await current(page)
  expect(before.assetCount).toBe(2)
  await openWorkspaceModule(page, '素材')
  const lib = library(page)
  const refinedCatalogId = 'prop.sw.tree-broadleaf.refined'
  await lib.getByLabel('搜索组件素材', { exact: true }).fill('阔叶树冠·精修')
  await openDetailsBySummary(lib, /^详细筛选/)
  await lib.getByRole('button', { name: '绿色', exact: true }).click()
  await lib.locator('.catalog-filters > summary').click()
  await lib.getByLabel('素材来源', { exact: true }).selectOption('builtin')
  await expect(lib.getByRole('button', { name: '刷新素材库', exact: true })).toBeEnabled({ timeout: 30000 })
  const row = lib.locator('.catalog-entries article')
  await expect(row).toHaveCount(1)
  await row.getByRole('button', { name: '查看素材 阔叶树冠·精修', exact: true }).click()
  await expect(page.getByTestId('workspace-inspector').locator('.catalog-source')).toContainText('目录补充标签／颜色')
  const comparison = page.getByTestId('workspace-inspector').getByRole('group', { name: '精修素材与旧版对照', exact: true })
  await expect(comparison).toBeVisible()
  await expect.poll(() => comparison.locator('img').evaluateAll(images => images.length === 2 && images.every(img => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0))).toBe(true)
  expect(await current(page)).toEqual(before)
  await info.attach('refined-comparison.png', { body: await page.screenshot(), contentType: 'image/png' })
  await row.getByRole('checkbox').check()
  await lib.getByRole('group', { name: '素材库操作', exact: true }).getByRole('button', { name: /^导入\/管理/ }).click()
  if (!await lib.locator('.catalog-management').evaluate(element => (element as HTMLDetailsElement).open)) await lib.locator('.catalog-management > summary').click()
  await lib.getByRole('button', { name: '预览采用到本工程', exact: true }).click()
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  await expect(review.getByRole('button', { name: '取消预览', exact: true })).toBeVisible()
  expect(await current(page)).toEqual(before)
  await expect(review.getByRole('region', { name: '素材质量初筛', exact: true })).toBeVisible({ timeout: 30000 })
  await adoptCandidate(page)
  const after = await current(page)
  expect(after.assetCount).toBe(before.assetCount + 1)
  expect(after.document.props).toEqual(before.document.props)
  expect(Object.values(after.document.propDefinitions).filter(item => item.catalogId.endsWith('tree-broadleaf.refined')))
    .toEqual([expect.objectContaining({ id: 'content-p-refined-tree-broadleaf', catalogId: refinedCatalogId, version: 1 })])
  await lib.getByRole('group', { name: '素材库操作', exact: true }).getByRole('button', { name: '浏览素材', exact: true }).click()
  await expect(lib.getByRole('button', { name: '浏览素材', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await lib.getByRole('button', { name: '放置组件 阔叶树冠·精修', exact: true }).click()
  await page.getByRole('button', { name: '在此放置', exact: true }).click()
  await expect.poll(async () => Object.keys((await current(page)).document.props).length).toBe(1)
  await settled(page)
  const placed = await current(page), id = Object.keys(placed.document.props)[0]
  const choice = page.getByLabel('物件外观变体', { exact: true })
  await choice.selectOption('b2-p-06')
  await expect(page.locator('.asset-inspector')).toContainText('图片比例可能变化')
  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await expect(home(page)).toBeHidden()
  await expect(page.getByRole('button', { name: '取消换图草稿', exact: true })).toBeVisible()
  expect((await current(page)).document).toEqual(placed.document)
  await page.getByRole('button', { name: '预览外观替换', exact: true }).click()
  await expectDirectEdit(page)
  await settled(page)
  const replaced = await current(page)
  expect(replaced.document.props[id].definitionRef?.id).toBe('b2-p-06')
  for (const key of ['footprintMm', 'footprintOffsetMm', 'visualBoundsMm', 'positionMm', 'rotationDeg', 'blocksMovement', 'blocksSight', 'supportRef', 'visibility'] as const) expect(replaced.document.props[id][key]).toEqual(placed.document.props[id][key])
  await info.attach('appearance-swap.json', { body: JSON.stringify({ method: 'Real selected prop: source/mapping warning, The form draft guards Home until applied. Direct appearance replacement preserves physical and privacy fields.', placed, replaced }), contentType: 'application/json' })
  await info.attach('curation-and-adoption.json', { body: JSON.stringify({ method: 'Actual fixed old/refined PNG comparison and explicit preview/adopt; no scene mutation while browsing.', before, after }), contentType: 'application/json' })
})

for (const recipe of ['scn-01', 'scn-04'] as const) test(`M1-D simple: ${recipe} ordinary staged UI authoring from blank`, async ({ page }, info) => {
  test.setTimeout(240000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  await blank(page, recipe)
  const initial = await current(page)
  expect(Object.keys(initial.document.rooms)).toHaveLength(0)
  const floorId = Object.keys(initial.document.floors)[0]
  expect(Object.keys(initial.document.terrainAreas)).toEqual([`canvas-ground-${floorId}`])
  const guide = page.getByRole('region', { name: '场景分步制作', exact: true })
  const openGuide = async () => {
    const settings = await openSceneSettings(page)
    await openDetailsBySummary(settings, /^制作教程 · 调查宅邸与海岸哨所$/)
    await guide.getByLabel('制作基线', { exact: true }).selectOption(recipe)
  }
  await openGuide()
  await guide.getByRole('button', { name: '预览采用本教程所需素材', exact: true }).click()
  await adoptCandidate(page)
  const equipped = await current(page)
  expect(equipped.assetCount).toBeGreaterThan(initial.assetCount)
  expect(Object.values(equipped.document.materials).map(material => material.catalogId)).toContain('material.sw.wood-dark')
  expect(Object.values(equipped.document.prefabDefinitions).map(group => group.catalogId)).toContain('prefab.sw.study-desk')
  const stages: { id: string | null; revision: number }[] = []
  for (let step = 0; step < 35; step++) {
    const ready = guide.locator('li[data-status="ready"]')
    if (!await ready.count()) break
    const id = await ready.getAttribute('data-authoring-stage'), before = await current(page)
    console.log(`${recipe}: preview ${id} at r${before.document.revision}`)
    await ready.getByRole('button', { name: /^预览本步/ }).click()
    if (id === 'house-room-HS' || id === 'house-openings') {
      await adoptCandidate(page)
    } else {
      await expectDirectEdit(page)
      await settled(page)
    }
    if (!await guide.isVisible()) await openGuide()
    await expect(guide.locator(`li[data-authoring-stage="${id}"]`)).toHaveAttribute('data-status', 'complete')
    const after = await current(page)
    expect(after.document.revision).toBe(before.document.revision + 1)
    stages.push({ id, revision: after.document.revision })
  }
  await expect(guide.locator('li:not([data-status="complete"])')).toHaveCount(0)
  const result = await current(page)
  expect(result.persisted).toEqual(result.document)
  expect(stages.length).toBeGreaterThan(10)
  if (recipe === 'scn-01') {
    expect(Object.keys(result.document.rooms)).toHaveLength(7)
    expect(Object.values(result.document.openings).filter(item => item.kind === 'door')).toHaveLength(9)
    expect(Object.values(result.document.openings).filter(item => item.kind === 'window')).toHaveLength(3)
    expect(Object.keys(result.document.props)).toHaveLength(19)
  } else {
    expect(Object.keys(result.document.rooms)).toHaveLength(2)
    expect(Object.keys(result.document.scatterGroups)).toHaveLength(3)
    expect(Object.keys(result.document.prefabInstances)).toHaveLength(2)
  }
  await info.attach(`${recipe}.png`, { body: await page.screenshot(), contentType: 'image/png' })
  await info.attach(`${recipe}.json`, { body: JSON.stringify({ method: 'Normal Home creation, direct application of routine guide stages, explicit review of private structure and openings, and native save with one revision per stage.', initial, stages, result, errors }), contentType: 'application/json' })
  expect(errors).toEqual([])
})
