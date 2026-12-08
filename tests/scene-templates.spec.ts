import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createKeyboardProject, keyboardProjectBackup, keyboardResourceHashes, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { openSceneObjects, openWorkspaceModule } from './workspace-navigation-helpers'
import { expectDirectEdit, mapExportButton, openDetailsBySummary } from './workspace-ux-helpers'

const { PNG } = createRequire(import.meta.url)('../node_modules/playwright-core/lib/utilsBundle.js')

async function saveDownload(page: Page, button: Locator, path: string) {
  await expect(button).toBeEnabled({ timeout: 30_000 })
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), button.click()])
  await download.saveAs(path)
}

async function pixels(page: Page, info: TestInfo, phase: string) {
  const result: Record<string, unknown> = {}
  for (const audience of ['gm', 'player'] as const) {
    const path = info.outputPath(`${phase}-${audience}.png`)
    await saveDownload(page, await mapExportButton(page, audience, 1024), path)
    await keyboardWorkspaceSaved(page)
    const { width, height, data } = PNG.sync.read(await readFile(path)) as { width: number; height: number; data: Buffer }
    result[audience] = { width, height, rgbaSha256: createHash('sha256').update(data).digest('hex') }
  }
  const openExport = page.locator('details.workspace-export-menu[open] > summary')
  if (await openExport.isVisible()) await openExport.click()
  return result
}

test('ordinary themed room templates support canvas cancellation, direct placement, undo, portable backup and cold reuse', async ({ page }, info) => {
  test.setTimeout(300000)
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  await page.goto('./#home'); await createKeyboardProject(page, '模板目标工程')
  const resources = await openWorkspaceModule(page, '素材与布景')
  await openDetailsBySummary(resources, /^布景与模板$/)
  const library = resources.getByRole('region', { name: '房间与建筑模板', exact: true })
  await openDetailsBySummary(library, /^灰橡主题房间$/)
  await library.getByRole('button', { name: '准备主题房间模板', exact: true }).click()
  await expect(library.getByRole('status')).toContainText('已入库', { timeout: 90000 })
  await expect(library.getByLabel('我的场景模板')).toContainText('紧凑单床')
  await saveDownload(page, library.getByRole('button', { name: '导出所选模板', exact: true }), info.outputPath('guest-compact.sceneweave-template'))
  const backupPath = info.outputPath('rooms.sceneweave-templates')
  await saveDownload(page, library.getByRole('button', { name: '备份全部场景模板', exact: true }), backupPath)
  await expect(library.getByRole('status')).toContainText('已导出模板库备份')
  const before = await keyboardProjectBackup(page, info.outputPath('before.sceneweave'))
  const place = library.getByRole('button', { name: '预览放置场景模板', exact: true })
  await library.getByRole('button', { name: '在画布上放置模板', exact: true }).click()
  const placement = page.getByRole('region', { name: '模板画布放置', exact: true })
  await expect(placement).toContainText('紧凑单床', { timeout: 60000 })
  await page.screenshot({ path: info.outputPath('guest-placement.png') })
  await placement.getByRole('button', { name: '结束模板放置', exact: true }).click()
  await expect(placement).toHaveCount(0)
  await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('cancelled.sceneweave'))).hashes).toEqual(before.hashes)
  await place.click()
  await expectDirectEdit(page); await keyboardWorkspaceSaved(page)
  const adopted = await keyboardProjectBackup(page, info.outputPath('adopted.sceneweave'))
  expect(Object.keys(adopted.document.rooms)).toHaveLength(1)
  expect(Object.keys(adopted.document.props).length).toBeGreaterThan(1)
  await page.screenshot({ path: info.outputPath('guest-adopted.png') })
  const adoptedPixels = await pixels(page, info, 'adopted')
  const groups = await openSceneObjects(page, '组合'), groupId = Object.keys(adopted.document.prefabInstances)[0]
  await groups.locator(`[data-entity-id=${JSON.stringify(groupId)}]`).click(); await openWorkspaceModule(page, '素材与布景')
  await openDetailsBySummary(resources, /^布景与模板$/)
  const dressing = page.getByRole('region', { name: '保存当前布景', exact: true })
  await dressing.getByLabel('布景模板名称').fill('当前客房真实布景')
  await dressing.getByRole('button', { name: '保存当前布景到我的素材', exact: true }).click()
  await expect(dressing.getByRole('status')).toContainText('已保存', { timeout: 60000 })
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('undone.sceneweave'))).document.rooms).toEqual({})
  await page.getByRole('button', { name: '重做编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  await page.reload(); await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').locator(`[data-project-key="native:${adopted.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  // Vite serves the backup worker and lazy renderer modules over HTTP in development.
  const offlineBackup = await page.locator('script[src$="/@vite/client"]').count() === 0
  const context = page.context()
  if (offlineBackup) await context.setOffline(true)
  try {
    const cold = await keyboardProjectBackup(page, info.outputPath('cold.sceneweave'))
    expect(cold.document.props).toEqual(adopted.document.props)
    expect(keyboardResourceHashes(cold.hashes)).toEqual(keyboardResourceHashes(adopted.hashes))
    const coldPixels = await pixels(page, info, 'cold')
    expect(coldPixels).toEqual(adoptedPixels)
    await writeFile(info.outputPath('pixel-comparison.json'), JSON.stringify({ adopted: adoptedPixels, cold: coldPixels }, null, 2))
  } finally {
    if (offlineBackup) await context.setOffline(false)
  }
  await openWorkspaceModule(page, '素材与布景')
  await openDetailsBySummary(resources, /^布景与模板$/)
  await library.getByLabel('我的场景模板').selectOption({ label: '灰橡客房 · 紧凑单床' })
  await library.getByRole('button', { name: '移除所选本机模板', exact: true }).click()
  await expect(library.getByRole('status')).toContainText('已移除')
  await library.getByLabel('导入场景模板文件', { exact: true }).setInputFiles(backupPath)
  await expect(library.getByRole('status')).toContainText('已导入1个模板', { timeout: 60000 })
  await createKeyboardProject(page, '另一工程放置模板')
  await openWorkspaceModule(page, '素材与布景')
  await openDetailsBySummary(resources, /^布景与模板$/)
  await library.getByLabel('我的场景模板').selectOption({ label: '灰橡客房 · 紧凑单床' })
  await library.getByLabel('场景模板X米').fill('12'); await library.getByLabel('场景模板朝向').selectOption('1')
  await place.click()
  await expectDirectEdit(page); await keyboardWorkspaceSaved(page)
  const independent = await keyboardProjectBackup(page, info.outputPath('independent.sceneweave'))
  expect(Object.keys(independent.document.rooms)).toHaveLength(1)
  expect(Object.keys(independent.document.props).some(id => adopted.document.props[id])).toBe(false)
  await writeFile(info.outputPath('page-errors.json'), JSON.stringify(errors, null, 2)); expect(errors).toEqual([])
})

test('six coordinated purpose rooms export editable source results and independent real GM/player images', async ({ page }, info) => {
  test.setTimeout(600000)
  const presets = ['guest-compact', 'guest-spacious', 'kitchen-compact', 'kitchen-spacious', 'storage-compact', 'storage-spacious']
  const manifest: unknown[] = [], errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  for (const id of presets) await test.step(id, async () => {
    await createKeyboardProject(page, `灰橡主题交付 ${id}`)
    const resources = await openWorkspaceModule(page, '素材与布景')
    await openDetailsBySummary(resources, /^布景与模板$/)
    const library = resources.getByRole('region', { name: '房间与建筑模板', exact: true })
    await openDetailsBySummary(library, /^灰橡主题房间$/)
    await library.getByLabel('主题房间样板').selectOption(id)
    await library.getByRole('button', { name: '准备主题房间模板', exact: true }).click()
    await expect(library.getByRole('status').last()).toContainText('已入库', { timeout: 90000 })
    const status = await library.getByRole('status').last().textContent()
    await saveDownload(page, library.getByRole('button', { name: '导出所选模板', exact: true }), info.outputPath(`${id}.sceneweave-template`))
    await library.getByRole('button', { name: '预览放置场景模板', exact: true }).click()
    await expectDirectEdit(page); await keyboardWorkspaceSaved(page)
    const project = await keyboardProjectBackup(page, info.outputPath(`${id}.sceneweave`)), images = await pixels(page, info, id)
    await openDetailsBySummary(library, /^保存当前房间／建筑$/)
    const room = Object.values(project.document.rooms)[0]
    await library.getByRole('checkbox', { name: room.purpose, exact: true }).check()
    await library.getByLabel('场景模板名称').fill(`实际摆位副本 ${id}`)
    await library.getByRole('button', { name: '保存完整场景模板', exact: true }).click()
    await expect(library.getByRole('status').last()).toHaveText(`已保存「实际摆位副本 ${id}」到场景模板库。`, { timeout: 60000 })
    await expect(page.getByTestId('outdoor-workbench')).toHaveAttribute('data-revision', String(project.document.revision))
    manifest.push({ id, status, sceneId: project.document.sceneId, props: Object.keys(project.document.props).length, rooms: Object.keys(project.document.rooms).length, images })
  })
  const library = page.getByRole('region', { name: '房间与建筑模板', exact: true })
  await saveDownload(page, library.getByRole('button', { name: '备份全部场景模板', exact: true }), info.outputPath('gray-oak-six-rooms.sceneweave-templates'))
  await expect(library.getByRole('status').last()).toContainText('已导出模板库备份')
  await writeFile(info.outputPath('six-room-manifest.json'), JSON.stringify({ examples: manifest, errors }, null, 2))
  expect(errors).toEqual([])
})
