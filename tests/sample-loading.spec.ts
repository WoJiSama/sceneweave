import { acknowledgeAssetQuality } from './asset-quality-helpers'
import { openSceneSettings, openWorkspaceModule } from './workspace-navigation-helpers'
import { openDetailsBySummary } from './workspace-ux-helpers'
import { expect, test, type Page } from '@playwright/test'
import type { MountedWorkspace } from './home-showcase-helpers'

// Targeted loading/cancellation checks; timings here do not certify the deferred performance matrix.
const home = (page: Page) => page.getByTestId('workspace-home')
const library = (page: Page) => page.getByRole('region', { name: '组件素材库', exact: true })
const pageErrors = new WeakMap<Page, string[]>()
test.beforeEach(({ page }) => {
  const errors: string[] = []; pageErrors.set(page, errors)
  page.on('pageerror', error => errors.push(error.message))
})
test.afterEach(({ page }) => { expect(pageErrors.get(page)).toEqual([]) })

async function current(page: Page) {
  return page.evaluate(async () => {
    const { workspace, repository } = Reflect.get(window, '__sceneweaveOutdoorDev') as MountedWorkspace
    const state = workspace.getState(), project = state.project
    if (!project) throw new Error('Expected the actual native workspace project.')
    return { document: structuredClone(project.document), identity: structuredClone(project.historyIdentity),
      appearance: structuredClone(project.appearance), assetCount: Object.keys(project.assets).length,
      status: state.status, canUndo: state.canUndo, canRedo: state.canRedo, checkpoint: workspace.checkpoint(),
      sceneIds: (await repository.list()).map(value => value.sceneId).sort() }
  })
}

async function settled(page: Page) {
  await expect(page.getByTestId('outdoor-workbench')).toBeVisible()
  await expect(page.locator('.asset-save')).toHaveText('已保存', { timeout: 30_000 })
  await expect(page.locator('.asset-busy')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator('.asset-map-wrap')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => {
    const { workspace } = Reflect.get(window, '__sceneweaveOutdoorDev') as MountedWorkspace
    return workspace.getState().status
  }), { timeout: 30_000 }).toBe('saved')
}

async function createBlank(page: Page, title: string) {
  await page.goto('/#home')
  await home(page).getByRole('button', { name: '新建地图', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建空白场景', exact: true })
  await dialog.getByLabel('场景名称', { exact: true }).fill(title)
  await dialog.getByRole('button', { name: '创建空白地图', exact: true }).click()
  await expect(dialog).toHaveCount(0); await settled(page)
}

async function placeExistingLamp(page: Page) {
  await openWorkspaceModule(page, '素材')
  const lib = library(page)
  await lib.getByLabel('素材来源', { exact: true }).selectOption('starter')
  await lib.getByLabel('搜索组件素材', { exact: true }).fill('铜色桌灯')
  await lib.getByRole('button', { name: '放置组件 铜色桌灯', exact: true }).click()
  await page.getByRole('button', { name: '在此放置', exact: true }).click(); await settled(page)
  await lib.getByLabel('搜索组件素材', { exact: true }).fill('')
}

test('sample loading shows preparation before blocked archive bytes and cancels without changing the current branch', async ({ page }, info) => {
  test.setTimeout(120_000)
  await createBlank(page, '加载取消保护当前工程')
  await placeExistingLamp(page)
  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await expect(home(page)).toBeVisible()
  const before = await current(page)
  expect(before.canUndo).toBe(true)

  const openRuins = home(page).locator('[data-sample="ruins"]').getByRole('button', { name: '打开编辑', exact: true })
  let heldUrl = '', release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const pattern = (url: URL) => url.pathname.endsWith('/assets/home-scenes/projects/ruins.sceneweave')
  await page.route(pattern, async route => {
    if (heldUrl) { await route.continue(); return }
    heldUrl = route.request().url()
    const response = await route.fetch()
    await gate
    // Chromium may already have cancelled this request; a late network completion must not publish a candidate.
    await route.fulfill({ response }).catch(() => {})
  })
  try {
    await openRuins.click()
    const preparation = page.getByRole('dialog', { name: '准备打开工程', exact: true })
    await expect(preparation).toBeVisible()
    await expect(preparation.getByLabel('工程准备进度', { exact: true })).toBeVisible()
    await expect.poll(() => heldUrl).not.toBe('')
    await expect(page.getByRole('dialog', { name: '确认打开工程', exact: true })).toHaveCount(0)
    expect(await current(page)).toEqual(before)
    await preparation.getByRole('button', { name: '取消准备', exact: true }).click()
    release()
    await expect(preparation).toHaveCount(0, { timeout: 30_000 })
    await settled(page)
    await expect(page.getByRole('dialog', { name: '确认打开工程', exact: true })).toHaveCount(0)
    expect(await current(page)).toEqual(before)
  } finally {
    release()
    await page.unroute(pattern)
  }

  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await openRuins.click()
  const candidate = page.getByRole('dialog', { name: '确认打开工程', exact: true })
  await expect(candidate).toBeVisible({ timeout: 30_000 })
  expect(await current(page)).toEqual(before)
  await candidate.getByRole('button', { name: '保存并打开副本', exact: true }).click()
  await expect(candidate).toHaveCount(0); await settled(page)
  const after = await current(page)
  expect(after.document.sceneId).not.toBe(before.document.sceneId)
  expect(after.sceneIds).toHaveLength(before.sceneIds.length + 1)
  const original = await page.evaluate(async sceneId => {
    const path = '/src/platform/browser/runtime.ts'
    const { projectRepository } = await import(path) as typeof import('../src/platform/browser/runtime')
    return (await projectRepository.load(sceneId))?.project.document
  }, before.document.sceneId)
  expect(original).toEqual(before.document)
  await info.attach('sample-cancellation.json', { body: JSON.stringify({ heldUrl, originalSceneId: before.document.sceneId,
    originalRevision: before.document.revision, originalCanUndo: before.canUndo, openedSceneId: after.document.sceneId,
    originalPreserved: true, cancelledPreparationCreatedNoScene: true }), contentType: 'application/json' })
})

test('builtin resources load only on explicit demand, allow a failed read to retry and survive Home continuation', async ({ page }, info) => {
  test.setTimeout(120_000)
  const contentRequests: string[] = []
  page.on('request', request => { if (new URL(request.url()).pathname.includes('/assets/sceneweave-handdrawn-content/')) contentRequests.push(request.url()) })
  await createBlank(page, '按需读取内置素材')
  expect(contentRequests).toHaveLength(0)
  await placeExistingLamp(page)
  expect(contentRequests).toHaveLength(0)
  const before = await current(page), lib = library(page)

  let failures = 0
  const pattern = '**/assets/sceneweave-handdrawn-content/*.png'
  await page.route(pattern, async route => {
    if (!failures) { failures++; await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Deliberate unavailable builtin resource.' }) }
    else await route.continue()
  })
  await lib.getByLabel('搜索组件素材', { exact: true }).fill('阔叶树冠·精修')
  await openDetailsBySummary(lib, /^详细筛选/)
  await lib.getByRole('button', { name: '绿色', exact: true }).click()
  await lib.locator('.catalog-filters > summary').click()
  expect(contentRequests).toHaveLength(0)
  await lib.getByLabel('素材来源', { exact: true }).selectOption('builtin')
  await expect(lib.locator('.catalog-count')).toHaveText('1 项匹配', { timeout: 30_000 })
  const canopy = lib.getByRole('button', { name: '查看素材 阔叶树冠·精修', exact: true })
  await canopy.scrollIntoViewIfNeeded()
  const retry = lib.getByRole('button', { name: '重试图片 阔叶树冠·精修', exact: true })
  await expect(retry).toBeVisible({ timeout: 30_000 })
  expect(failures).toBe(1)
  expect(contentRequests).toHaveLength(1)
  expect(await current(page)).toEqual(before)
  await retry.click()
  await expect(retry).toHaveCount(0)
  await expect.poll(() => canopy.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  const requestCount = contentRequests.length
  expect(requestCount).toBe(2)
  expect(await current(page)).toEqual(before)

  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await home(page).getByRole('button', { name: '继续编辑', exact: true }).first().click(); await settled(page)
  await openWorkspaceModule(page, '素材')
  await expect(lib.getByLabel('素材来源', { exact: true })).toHaveValue('builtin')
  await expect(lib.locator('.catalog-count')).toHaveText('1 项匹配')
  expect(contentRequests).toHaveLength(requestCount)
  const continuationAddedRequests = contentRequests.length - requestCount
  expect(await current(page)).toEqual(before)
  const catalogItems = 85
  await lib.getByRole('button', { name: '清空筛选', exact: true }).click()
  await expect(lib.locator('.catalog-count')).toHaveText(`${catalogItems} 项匹配`)
  await page.unroute(pattern)
  await info.attach('builtin-demand.json', { body: JSON.stringify({ additionalContentRequestsBeforeDemand: 0,
    deliberateFailures: failures, additionalContentRequestsAfterRetry: requestCount,
    catalogItems, continuationAddedRequests,
    sceneRevision: before.document.revision }), contentType: 'application/json' })
})

test('SCN-01 explicitly adopts only its required materials, furniture and groups without browsing the builtin directory', async ({ page }, info) => {
  test.setTimeout(120_000)
  let contentRequests = 0
  page.on('request', request => { if (new URL(request.url()).pathname.includes('/assets/sceneweave-handdrawn-content/')) contentRequests++ })
  await createBlank(page, '分步制作按需读取缺少素材')
  expect(contentRequests).toBe(0)
  const before = await current(page)
  await openSceneSettings(page)
  await page.locator('.workspace-authoring-details > summary').click()
  const guide = page.getByRole('region', { name: '场景分步制作', exact: true })
  await guide.getByLabel('制作基线', { exact: true }).selectOption('scn-01')
  await expect(guide).toContainText('所选教程还需 13 项固定素材')
  await guide.getByRole('button', { name: '预览采用本教程所需素材', exact: true }).click()
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  const adopt = review.getByRole('button', { name: '应用修改', exact: true })
  await expect(adopt).toBeVisible({ timeout: 30_000 })
  expect(contentRequests).toBe(7)
  expect(await current(page)).toEqual(before)
  await acknowledgeAssetQuality(page)
  await adopt.click(); await expect(adopt).toHaveCount(0); await settled(page)
  const after = await current(page)
  expect(after.document.sceneId).toBe(before.document.sceneId)
  expect(after.document.revision).toBe(before.document.revision + 1)
  expect(before.assetCount).toBe(2)
  expect(after.assetCount).toBe(18)
  expect(after.document.props).toEqual(before.document.props)
  expect(after.document.rooms).toEqual(before.document.rooms)
  expect(Object.keys(after.document.propDefinitions)).toHaveLength(15)
  expect(Object.keys(after.document.prefabDefinitions).sort()).toEqual(['b2-pf-01', 'b2-pf-02'])
  await expect(guide.getByRole('button', { name: '预览采用本教程所需素材', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await settled(page)
  const undone = await current(page)
  expect(undone.document.props).toEqual(before.document.props)
  expect(undone.document.rooms).toEqual(before.document.rooms)
  expect(undone.assetCount).toBe(before.assetCount)
  await expect(guide.getByRole('button', { name: '预览采用本教程所需素材', exact: true })).toBeVisible()
  await info.attach('authoring-demand.json', { body: JSON.stringify({ sceneId: before.document.sceneId,
    initialAssets: before.assetCount, adoptedAssets: after.assetCount, undoAssets: undone.assetCount,
    explicitDemandContentRequests: contentRequests, installedFurniture: 7 }), contentType: 'application/json' })
})
