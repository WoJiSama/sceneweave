import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { createKeyboardProject, keyboardProjectBackup, keyboardWorkspaceSaved, selectKeyboardProp } from './keyboard-ux-helpers'
import { openBuildingTask, openSamples, openSceneObjects, openWorkspaceModule } from './workspace-navigation-helpers'
import { createServer } from 'vite'
import { decodeSceneCoordinates } from '../src/shared/aggregates/scene-coordinates'
import { MANUAL_TRANSACTION_BUDGETS, measureCommandBudget } from '../src/shared/budget/command-budget'
import { expectDirectEdit, mapExportButton, openDetailsBySummary, openFileMenu } from './workspace-ux-helpers'

const innSize = { widthMeters: 32, heightMeters: 24 }

async function openDressing(page: Page) {
  const resources = await openWorkspaceModule(page, '素材与布景')
  await openDetailsBySummary(resources, /^布景与模板$/)
}

async function adopt(page: Page) {
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  await expect(review).toBeVisible({ timeout: 60000 })
  await review.getByRole('button', { name: '应用修改', exact: true }).click()
  await keyboardWorkspaceSaved(page)
}
async function applied(page: Page) {
  await expect(page.locator('.asset-busy')).toHaveCount(0, { timeout: 90000 })
  await expectDirectEdit(page)
  await keyboardWorkspaceSaved(page)
}
async function exportPixels(page: Page, info: import('@playwright/test').TestInfo, prefix: string) {
  const images: Record<string, unknown> = {}
  for (const audience of ['gm', 'player'] as const) {
    const pending = page.waitForEvent('download'); await (await mapExportButton(page, audience)).click()
    const path = info.outputPath(`${prefix}-${audience}.png`); await (await pending).saveAs(path)
    await keyboardWorkspaceSaved(page); await page.locator('.workspace-export-menu > summary').click()
    images[audience] = await page.evaluate(async bytes => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)])), canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height
      const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0); bitmap.close()
      const hash = await crypto.subtle.digest('SHA-256', context.getImageData(0, 0, canvas.width, canvas.height).data)
      return { width: canvas.width, height: canvas.height, rgba: [...new Uint8Array(hash)].map(v => v.toString(16).padStart(2, '0')).join('') }
    }, [...await readFile(path)])
  }
  return images
}

test('ordinary hand drawn and imported rooms support purpose furnishing with preview, cancel, undo and cold read', async ({ page }, info) => {
  test.setTimeout(300000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '手绘房间用途布置', innSize)
  await openBuildingTask(page)
  await page.getByLabel('房间形状', { exact: true }).selectOption('rectangle'); await page.getByLabel('房间名称', { exact: true }).fill('手绘客房')
  await openDetailsBySummary(page, /^精确位置$/)
  for (const [label, value] of [['房间起点 X', '2'], ['房间起点 Y', '2'], ['房间宽度', '8'], ['房间高度', '8']]) { await page.getByLabel(label, { exact: true }).fill(value); await page.getByLabel(label, { exact: true }).press('Tab') }
  await page.getByRole('button', { name: '创建房间', exact: true }).click(); await applied(page)
  const initial = await keyboardProjectBackup(page, info.outputPath('hand-room-before.sceneweave')), roomId = Object.keys(initial.document.rooms)[0]
  const objects = await openSceneObjects(page, '结构')
  await objects.locator(`[data-entity-id="${roomId}"]`).click()
  await page.getByRole('button', { name: '按用途布置房间', exact: true }).click()
  const panel = page.getByTestId('workspace-resources').getByRole('region', { name: '按用途布置现有房间', exact: true })
  const targetRoom = panel.getByLabel('用途布置目标房间', { exact: true })
  await expect(targetRoom).toBeVisible()
  await expect(targetRoom).toHaveValue(roomId)
  await expect(panel.getByRole('alert').filter({ hasText: '还缺少' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '预览用途布置', exact: true })).toBeDisabled()
  await panel.getByLabel('用途布置家具来源').selectOption('inn')
  await panel.getByLabel('布置储物柜素材').selectOption('inn-function-v1-prop-nightstand')
  await panel.getByLabel('布置床数量', { exact: true }).fill('13')
  await expect(panel.getByRole('alert').filter({ hasText: '每项数量须为' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '预览用途布置', exact: true })).toBeDisabled()
  await panel.getByLabel('布置床数量', { exact: true }).fill('1')
  await panel.getByLabel('布置用途', { exact: true }).fill('客房 · 自选布置')
  await panel.getByRole('button', { name: '预览用途布置', exact: true }).click()
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  await expect(review).toBeVisible({ timeout: 90000 }); await expect(review.getByLabel('用途布置结果')).toContainText('家具取用（0.6米）')
  await keyboardWorkspaceSaved(page); await page.screenshot({ path: info.outputPath('furnishing-candidate.png') })
  await review.getByRole('button', { name: '返回调整布置', exact: true }).click()
  await expect(panel.getByLabel('布置用途', { exact: true })).toHaveValue('客房 · 自选布置')
  await expect(panel.getByLabel('布置储物柜素材')).toHaveValue('inn-function-v1-prop-nightstand')
  expect((await keyboardProjectBackup(page, info.outputPath('hand-room-cancelled.sceneweave'))).hashes).toEqual(initial.hashes)
  await panel.getByRole('button', { name: '预览用途布置', exact: true }).click(); await adopt(page)
  const adopted = await keyboardProjectBackup(page, info.outputPath('hand-room-furnished.sceneweave'))
  expect(adopted.document.revision).toBe(initial.document.revision + 1)
  expect(adopted.document.rooms[roomId].furnishingPlan?.purpose).toBe('客房 · 自选布置')
  const moveDetails = panel.locator('details').filter({ has: page.getByText('明确允许移动的现有家具（默认全部保留）', { exact: true }) })
  await moveDetails.locator('summary').click()
  const movable = moveDetails.getByRole('checkbox').first()
  await movable.check()
  await panel.getByLabel('用途布置布局变化').fill('2')
  await panel.getByRole('button', { name: '预览用途布置', exact: true }).click()
  await expect(review).toBeVisible({ timeout: 90000 })
  await review.getByRole('button', { name: '返回调整布置', exact: true }).click()
  await expect(movable).toBeChecked()
  await expect(panel.getByLabel('用途布置布局变化')).toHaveValue('2')
  await keyboardWorkspaceSaved(page)
  await page.screenshot({ path: info.outputPath('room-furnishing-workflow.png') })
  expect(Object.keys(adopted.document.props).length).toBeGreaterThan(Object.keys(initial.document.props).length)
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const undone = await keyboardProjectBackup(page, info.outputPath('hand-room-undone.sceneweave'))
  expect(undone.document).toEqual({ ...initial.document, revision: initial.document.revision + 2, updatedAt: undone.document.updatedAt })
  await page.getByRole('button', { name: '重做编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const rendered = await exportPixels(page, info, 'hand-room')
  await page.reload(); await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').locator(`[data-project-key="native:${adopted.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click(); await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('hand-room-cold.sceneweave'))).document.rooms).toEqual(adopted.document.rooms)
  await (await openFileMenu(page)).getByRole('button', { name: '打开工程文件 (.sceneweave)', exact: true }).click()
  await page.getByTestId('native-project-file').setInputFiles(info.outputPath('hand-room-furnished.sceneweave'))
  await keyboardWorkspaceSaved(page)
  await openDressing(page); await targetRoom.selectOption(roomId)
  await panel.getByRole('button', { name: '预览用途布置', exact: true }).click()
  await expect(panel.getByRole('status')).toContainText('没有需要修改', { timeout: 60000 })
  await writeFile(info.outputPath('hand-room-evidence.json'), JSON.stringify({ rendered, errors }, null, 2)); expect(errors).toEqual([])
})

test('complete inn is an ordinary editable sample with real outputs and portable complete template', async ({ page }, info) => {
  test.setTimeout(300000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '完整旅舍验证', innSize); await openSamples(page)
  await page.getByRole('button', { name: '灰橡小旅舍 · 完整可编辑', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '确认打开工程', exact: true }); await expect(dialog).toBeVisible({ timeout: 90000 })
  await dialog.getByRole('button', { name: '保存并打开副本', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const source = await keyboardProjectBackup(page, info.outputPath('complete-inn.sceneweave'))
  expect(Object.keys(source.document.rooms)).toHaveLength(8); expect(source.document.constraints.pathChecks).toHaveLength(7)
  await page.screenshot({ path: info.outputPath('complete-inn-editor.png') })
  const images = await exportPixels(page, info, 'complete-inn')
  expect(images.gm).not.toEqual(images.player)
  await openDressing(page)
  const library = page.getByRole('region', { name: '房间与建筑模板', exact: true })
  await library.getByText('保存当前房间／建筑', { exact: true }).click(); await library.getByLabel('场景模板名称').fill('灰橡完整小旅舍')
  for (const roomId of Object.keys(source.document.rooms)) await library.locator('fieldset').filter({ has: page.getByText('包含的房间', { exact: true }) }).getByLabel(new RegExp(source.document.rooms[roomId].purpose)).check()
  await library.getByRole('button', { name: '保存完整场景模板', exact: true }).click(); await expect(library.getByRole('status').last()).toContainText('已保存', { timeout: 90000 })
  const pending = page.waitForEvent('download'); await library.getByRole('button', { name: '导出所选模板', exact: true }).click(); await (await pending).saveAs(info.outputPath('complete-inn.sceneweave-template'))
  await page.reload(); await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').locator(`[data-project-key="native:${source.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  // Vite serves the backup worker over HTTP in development and inlines it in production.
  const offlineBackup = await page.locator('script[src$="/@vite/client"]').count() === 0
  const context = page.context()
  if (offlineBackup) await context.setOffline(true)
  try {
    const cold = await keyboardProjectBackup(page, info.outputPath('complete-inn-cold.sceneweave'))
    expect(cold.document).toEqual(source.document)
  } finally {
    if (offlineBackup) await context.setOffline(false)
  }
  const coldImages = await exportPixels(page, info, 'complete-inn-cold'); expect(coldImages).toEqual(images)
  await createKeyboardProject(page, '整栋旅舍模板采用', innSize); await openDressing(page)
  await library.getByLabel('场景模板图库').getByRole('button', { name: /灰橡完整小旅舍/ }).click()
  const targetBefore = await keyboardProjectBackup(page, info.outputPath('inn-placement-before.sceneweave'))
  await library.getByRole('button', { name: '在画布上放置模板', exact: true }).click()
  await expect(page.getByTestId('scene-template-placement-outline')).toBeVisible()
  await page.getByRole('button', { name: '结束模板放置', exact: true }).click()
  expect((await keyboardProjectBackup(page, info.outputPath('inn-placement-cancelled.sceneweave'))).hashes).toEqual(targetBefore.hashes)
  await library.getByRole('button', { name: '预览放置场景模板', exact: true }).click(); await applied(page)
  const placed = await keyboardProjectBackup(page, info.outputPath('placed-complete-inn.sceneweave'))
  expect(placed.document.revision).toBe(targetBefore.document.revision + 1)
  const usage = measureCommandBudget(decodeSceneCoordinates(targetBefore.document), decodeSceneCoordinates(placed.document), {
    before: { appearance: targetBefore.appearance, historyIdentity: targetBefore.identity },
    after: { appearance: placed.appearance, historyIdentity: placed.identity },
  })
  // The committed archive also charges its updatedAt change as a scene settings target.
  expect(usage.semanticTargets).toBe(88)
  expect(Object.keys(placed.document.rooms)).toHaveLength(8); expect(Object.keys(placed.document.props)).toHaveLength(39)
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const undone = await keyboardProjectBackup(page, info.outputPath('inn-placement-undone.sceneweave'))
  expect(undone.document).toEqual({ ...targetBefore.document, revision: targetBefore.document.revision + 2, updatedAt: undone.document.updatedAt })
  await page.getByRole('button', { name: '重做编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const placedPropId = Object.keys(placed.document.props)[0]
  await selectKeyboardProp(page, placedPropId)
  const angle = page.getByLabel('物件旋转', { exact: true }), rotationDeg = (placed.document.props[placedPropId].rotationDeg + 180) % 360
  await angle.fill(String(rotationDeg)); await angle.press('Tab'); await keyboardWorkspaceSaved(page)
  await page.reload(); await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').locator(`[data-project-key="native:${placed.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click(); await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('placed-inn-cold-edited.sceneweave'))).document.props[placedPropId].rotationDeg).toBe(rotationDeg)
  await page.screenshot({ path: info.outputPath('placed-complete-inn.png') })
  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').locator(`[data-project-key="native:${source.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click(); await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('inn-source-preserved.sceneweave'))).document).toEqual(source.document)
  await writeFile(info.outputPath('inn-placement-budget.json'), JSON.stringify({ semanticTargets: usage.semanticTargets, sourcePreserved: true, independentlyEdited: true }, null, 2))
  await writeFile(info.outputPath('inn-evidence.json'), JSON.stringify({ images, coldImages, errors }, null, 2)); expect(errors).toEqual([])
})

test('template gallery filters actual dimensions and canvas placement rotates, checks conflicts and repeats independent instances', async ({ page }, info) => {
  test.setTimeout(300000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '模板图库与画布放置', innSize); await openDressing(page)
  const library = page.getByRole('region', { name: '房间与建筑模板', exact: true })
  await library.getByText('灰橡主题房间', { exact: true }).click(); await library.getByRole('button', { name: '准备主题房间模板', exact: true }).click()
  await expect(library.getByRole('status').last()).toContainText('已入库', { timeout: 90000 })
  const gallery = library.getByLabel('场景模板图库'), card = gallery.getByRole('button', { name: /灰橡客房/ })
  await expect(card).toBeVisible({ timeout: 60000 }); await gallery.getByLabel('筛选模板最大宽度米').fill('5'); await expect(card).toHaveCount(0)
  await gallery.getByLabel('筛选模板最大宽度米').fill('6'); await gallery.getByLabel('筛选模板名称或用途').fill('客房'); await expect(card).toBeVisible(); await card.click()
  const templateDownload = page.waitForEvent('download')
  await library.getByRole('button', { name: '导出所选模板', exact: true }).click(); await (await templateDownload).saveAs(info.outputPath('guest-room.sceneweave-template'))
  await library.getByRole('button', { name: '在画布上放置模板', exact: true }).click()
  const controls = page.getByRole('region', { name: '模板画布放置', exact: true })
  await expect(controls).toBeVisible({ timeout: 60000 }); await controls.getByLabel('连续放置', { exact: true }).check()
  await expect(page.getByTestId('scene-template-placement-outline')).toBeVisible()
  const canvas = page.locator('.asset-map-wrap'), oldX = await controls.getByLabel('画布模板锚点X米').inputValue()
  await canvas.hover({ position: { x: 180, y: 160 } })
  await expect(controls.getByLabel('画布模板锚点X米')).not.toHaveValue(oldX)
  await controls.getByLabel('画布模板锚点X米').fill('12'); await controls.getByLabel('画布模板锚点Y米').fill('2')
  const placeTemplate = controls.getByRole('button', { name: '放置模板', exact: true })
  await controls.getByRole('button', { name: '旋转模板90°', exact: true }).click(); await placeTemplate.click(); await applied(page)
  await expect(controls).toBeVisible(); await controls.getByLabel('画布模板锚点X米').fill('12'); await controls.getByLabel('画布模板锚点Y米').fill('10')
  await placeTemplate.click(); await applied(page)
  await expect(controls.getByRole('status')).toContainText('重叠')
  await controls.getByRole('button', { name: '结束模板放置', exact: true }).click()
  const result = await keyboardProjectBackup(page, info.outputPath('two-independent-templates.sceneweave'))
  expect(Object.keys(result.document.rooms)).toHaveLength(2)
  const firstId = Object.keys(result.document.props)[0], otherId = Object.values(result.document.props).find(prop => prop.roomId !== result.document.props[firstId].roomId)!.id
  await selectKeyboardProp(page, firstId)
  const changedAngle = (result.document.props[firstId].rotationDeg + 180) % 360
  const angle = page.getByLabel('物件旋转', { exact: true }); await angle.fill(String(changedAngle)); await angle.press('Tab'); await keyboardWorkspaceSaved(page)
  const edited = await keyboardProjectBackup(page, info.outputPath('two-templates-edited.sceneweave'))
  expect(edited.document.props[firstId].rotationDeg).toBe(changedAngle); expect(edited.document.props[otherId]).toEqual(result.document.props[otherId])
  await openDressing(page)
  const furnishing = page.getByRole('region', { name: '按用途布置现有房间', exact: true })
  await furnishing.getByLabel('用途布置目标房间').selectOption(Object.keys(result.document.rooms)[0])
  await furnishing.getByRole('button', { name: '预览用途布置', exact: true }).click()
  const review = page.getByRole('region', { name: '候选审阅', exact: true }); await expect(review).toBeVisible(); await expect(review).toContainText('新增0件')
  await review.getByRole('button', { name: '取消结构预览', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('template-gallery-canvas.png') })
  await createKeyboardProject(page, '跨工程独立模板', innSize); await openDressing(page)
  await library.getByLabel('场景模板图库').getByRole('button', { name: /灰橡客房/ }).first().click()
  await library.getByRole('button', { name: '在画布上放置模板', exact: true }).click()
  await controls.getByLabel('画布模板锚点X米').fill('12'); await controls.getByLabel('画布模板锚点Y米').fill('2')
  await placeTemplate.click(); await applied(page)
  if (await controls.isVisible()) await controls.getByRole('button', { name: '结束模板放置', exact: true }).click()
  const cross = await keyboardProjectBackup(page, info.outputPath('cross-project-template.sceneweave'))
  expect(cross.document.sceneId).not.toBe(result.document.sceneId); expect(Object.keys(cross.document.rooms)).toHaveLength(1)
  const crossId = Object.keys(cross.document.props)[0], crossAngle = (cross.document.props[crossId].rotationDeg + 180) % 360
  expect(result.document.props[crossId]).toBeUndefined()
  await selectKeyboardProp(page, crossId); await angle.fill(String(crossAngle)); await angle.press('Tab'); await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('cross-project-edited.sceneweave'))).document.props[crossId].rotationDeg).toBe(crossAngle)
  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').locator(`[data-project-key="native:${edited.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click(); await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('original-project-preserved.sceneweave'))).document).toEqual(edited.document)
  await writeFile(info.outputPath('template-evidence.json'), JSON.stringify({ errors }, null, 2)); expect(errors).toEqual([])
})


test('ordinary page cancels large template preparation, adopts 633 targets once and preserves the project on overflow', async ({ page }, info) => {
  test.setTimeout(300000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  const tooling = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
  let entry: { bytes: Uint8Array }, overflow: { bytes: Uint8Array }
  try {
    const { largerBuildingTemplate } = await tooling.ssrLoadModule('/tests/scene-template-budget-fixtures.ts')
    entry = await largerBuildingTemplate(); overflow = await largerBuildingTemplate(65)
  } finally { await tooling.close() }
  await createKeyboardProject(page, '大型建筑模板预算', { widthMeters: 60, heightMeters: 60 }); await openDressing(page)
  const library = page.getByRole('region', { name: '房间与建筑模板', exact: true })
  await expect(library.getByLabel('导入场景模板文件')).toBeEnabled()
  await library.getByLabel('导入场景模板文件').setInputFiles({ name: 'large.sceneweave-template', mimeType: 'application/octet-stream', buffer: Buffer.from(entry.bytes) })
  await expect(library.getByRole('status').last()).toContainText('已导入', { timeout: 60000 })
  const before = await keyboardProjectBackup(page, info.outputPath('large-before.sceneweave'))
  await library.getByRole('button', { name: '预览放置场景模板', exact: true }).click()
  await page.locator('.asset-busy').getByRole('button', { name: '取消准备', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  await expect(page.getByRole('region', { name: '候选审阅', exact: true })).toHaveCount(0)
  expect((await keyboardProjectBackup(page, info.outputPath('large-cancelled.sceneweave'))).hashes).toEqual(before.hashes)
  await library.getByRole('button', { name: '预览放置场景模板', exact: true }).click()
  await applied(page)
  const adopted = await keyboardProjectBackup(page, info.outputPath('large-adopted.sceneweave'))
  const profile = MANUAL_TRANSACTION_BUDGETS.expanded
  const usage = measureCommandBudget(decodeSceneCoordinates(before.document), decodeSceneCoordinates(adopted.document), {
    before: { appearance: before.appearance, historyIdentity: before.identity },
    after: { appearance: adopted.appearance, historyIdentity: adopted.identity },
  }, {}, profile)
  expect(usage.semanticTargets).toBe(633)
  expect(profile.semanticTargets).toBe(1024)
  expect(adopted.document.revision).toBe(before.document.revision + 1)
  expect(Object.keys(adopted.document.rooms)).toHaveLength(16); expect(Object.keys(adopted.document.props)).toHaveLength(576)
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const undone = await keyboardProjectBackup(page, info.outputPath('large-undone.sceneweave'))
  expect(undone.document).toEqual({ ...before.document, revision: before.document.revision + 2, updatedAt: undone.document.updatedAt })
  await page.getByRole('button', { name: '重做编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  await page.reload(); await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').locator(`[data-project-key="native:${adopted.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const cold = await keyboardProjectBackup(page, info.outputPath('large-cold.sceneweave')); expect(cold.document.rooms).toEqual(adopted.document.rooms); expect(cold.document.props).toEqual(adopted.document.props)
  await page.screenshot({ path: info.outputPath('large-building.png') })
  await openDressing(page)
  await expect(library.getByLabel('导入场景模板文件')).toBeEnabled()
  await library.getByLabel('导入场景模板文件').setInputFiles({ name: 'overflow.sceneweave-template', mimeType: 'application/octet-stream', buffer: Buffer.from(overflow.bytes) })
  await expect(library.getByRole('status').last()).toContainText('已导入', { timeout: 60000 })
  const beforeOverflow = await keyboardProjectBackup(page, info.outputPath('large-before-overflow.sceneweave'))
  await library.getByRole('button', { name: '预览放置场景模板', exact: true }).click()
  await expect(library.getByRole('status').last()).toContainText('semanticTargets', { timeout: 60000 })
  expect((await keyboardProjectBackup(page, info.outputPath('large-overflow-preserved.sceneweave'))).hashes).toEqual(beforeOverflow.hashes)
  await writeFile(info.outputPath('large-budget-evidence.json'), JSON.stringify({ semanticTargets: usage.semanticTargets, limit: profile.semanticTargets, errors, overflowPreserved: true }, null, 2)); expect(errors).toEqual([])
})
