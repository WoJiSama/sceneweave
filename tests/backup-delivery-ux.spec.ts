import { expect, test, type Download, type Locator, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { createKeyboardProject, keyboardProjectBackup, keyboardWorkspaceSaved, placeKeyboardLamp } from './keyboard-ux-helpers'
import { closeWorkspaceDrawers, openSceneSettings, openWorkspaceModule } from './workspace-navigation-helpers'
import { openExportMenu, openFileMenu, openNewScene, projectBackupButton } from './workspace-ux-helpers'

const backupStatus = (page: Page) => page.getByRole('status', { name: '工程备份状态', exact: true })

for (const size of [{ width: 1512, height: 982 }, { width: 390, height: 844 }]) {
  test(`production backup delivery distinguishes browser storage and tracks only the downloaded project at ${size.width}px`, async ({ page }, info) => {
    test.setTimeout(150_000)
    await page.setViewportSize(size)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const downloads: string[] = []
    page.on('download', download => downloads.push(download.suggestedFilename()))
    const title = `工程备份交付 ${size.width}`
    await page.goto('./#home')
    await expect(page.getByTestId('workspace-home').locator('.home-footer')).toContainText('在「文件」下载 .sceneweave 备份')
    await page.getByRole('region', { name: '保存与交付', exact: true }).screenshot({ path: info.outputPath('home-storage-guide.png') })
    await createKeyboardProject(page, title)
    const generation = await openWorkspaceModule(page, '生成')
    const settingsDisclosure = generation.locator('.workspace-generation-settings')
    await settingsDisclosure.locator(':scope > summary').click()
    await settingsDisclosure.screenshot({ path: info.outputPath('generation-settings.png') })
    await placeKeyboardLamp(page)
    await closeWorkspaceDrawers(page)
    await expect(backupStatus(page)).toHaveCount(0)
    expect(downloads).toEqual([])

    const fileMenu = page.locator('details.workspace-file-menu')
    const fileSummary = fileMenu.locator(':scope > summary')
    const fileOptions = await openFileMenu(page)
    await expect(fileOptions).toContainText('改动自动保存在本地浏览器')
    const fileBackup = fileOptions.getByRole('button', { name: '下载工程备份 (.sceneweave)', exact: true })
    await expect(fileBackup).toBeVisible()
    await expect(fileBackup).toHaveAttribute('title', '备份包含主持人内容，请妥善保管')
    await page.screenshot({ path: info.outputPath('file-storage-and-backup.png') })
    await fileSummary.focus()
    await page.keyboard.press('Escape')
    await expect(fileMenu).not.toHaveAttribute('open', '')
    await expect(fileSummary).toBeFocused()

    const exports = await openExportMenu(page)
    await expect(exports.getByRole('button', { name: '导出玩家地图', exact: true })).toHaveAccessibleDescription('自动隐藏秘密房间与主持人线索')
    await expect(await projectBackupButton(page)).toHaveAttribute('title', '备份包含主持人内容，请妥善保管')
    for (const name of ['导出玩家地图', '导出主持人地图（含秘密）', '下载可编辑工程 (.sceneweave)']) {
      const button = exports.getByRole('button', { name, exact: true })
      await button.scrollIntoViewIfNeeded()
      await expect(button).toBeVisible()
      await expect(button).toBeEnabled()
      await expect(button).toBeInViewport()
    }
    await page.screenshot({ path: info.outputPath('delivery-menu.png') })
    const dimensions = await page.evaluate(() => ({ viewport: innerWidth, root: document.documentElement.scrollWidth, body: document.body.scrollWidth }))
    expect(dimensions.root).toBeLessThanOrEqual(dimensions.viewport)
    expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport)

    // The existing helper clicks the normal menu, saves the real download and
    // reads its complete-project archive; no export data or storage is injected.
    const path = info.outputPath('complete-editable-project.sceneweave')
    const backup = await keyboardProjectBackup(page, path)
    expect(backup.document.title).toBe(title)
    expect(Object.keys(backup.document.props)).toHaveLength(1)
    const files = unzipSync(new Uint8Array(await readFile(path)))
    const assets = Object.entries(files).filter(([name]) => name.startsWith('assets/'))
    const licenses = Object.entries(files).filter(([name]) => name.startsWith('licenses/'))
    expect(assets.length).toBeGreaterThan(0)
    expect(licenses.length).toBeGreaterThan(0)
    for (const [, bytes] of [...assets, ...licenses]) expect(bytes.byteLength).toBeGreaterThan(0)
    for (const [name] of [...assets, ...licenses]) {
      // Archive resource names carry the SHA256 of the actual included bytes.
      expect(name).toContain(backup.hashes[name])
    }
    await expect(backupStatus(page)).toHaveAttribute('data-state', 'started')
    await expect(backupStatus(page)).toContainText('已开始下载工程备份（.sceneweave）')
    expect(downloads).toHaveLength(1)
    await page.screenshot({ path: info.outputPath('download-started.png') })

    const settings = await openSceneSettings(page)
    await settings.getByLabel('工程名称', { exact: true }).and(settings.locator('input:enabled')).fill(`${title} 后续修改`)
    await settings.getByRole('button', { name: '保存名称', exact: true }).and(settings.locator('button:enabled')).click()
    await keyboardWorkspaceSaved(page)
    await closeWorkspaceDrawers(page)
    await expect(backupStatus(page)).toHaveAttribute('data-state', 'stale')
    await expect(backupStatus(page)).toContainText('地图有新改动，请重新下载备份。')
    expect(downloads).toHaveLength(1)
    expect(backup.document.title).toBe(title)
    await page.screenshot({ path: info.outputPath('backup-behind-current-edit.png') })

    // Switch through the real File entry in this workspace, keeping its backup
    // feedback state alive so a different scene cannot inherit the old claim.
    const nextTitle = `另一份工程 ${size.width}`
    const dialog = await openNewScene(page)
    await dialog.getByLabel('场景名称', { exact: true }).fill(nextTitle)
    await dialog.getByRole('button', { name: '创建空白地图', exact: true }).click()
    await expect(dialog).toHaveCount(0, { timeout: 60_000 })
    await keyboardWorkspaceSaved(page)
    await expect(page.getByRole('heading', { name: nextTitle, level: 1, exact: true })).toBeVisible()
    await expect(backupStatus(page)).toHaveCount(0)
    expect(errors).toEqual([])
  })
}

test('production backup download setup failure reports no download and permits an explicit retry', async ({ page }, info) => {
  test.setTimeout(120_000)
  await createKeyboardProject(page, '备份下载失败保留工程')
  const originalRevision = await page.locator('.workspace-unified').getAttribute('data-revision')
  const downloads: string[] = []
  page.on('download', value => downloads.push(value.suggestedFilename()))
  // Fail only construction of the final archive download URL, after the real
  // complete-project export. Native data, validation and IndexedDB stay intact.
  await page.evaluate(() => {
    const original = URL.createObjectURL
    const state = { hits: 0 }
    URL.createObjectURL = function (object: Blob | MediaSource) {
      if (object instanceof Blob && object.type === 'application/octet-stream') {
        state.hits++
        throw new Error('备份下载定向失败')
      }
      return original.call(URL, object)
    }
    Reflect.set(window, '__backupDownloadFault', { state, restore: () => { URL.createObjectURL = original } })
  })
  try {
    await (await projectBackupButton(page)).click()
    await expect(backupStatus(page)).toHaveAttribute('data-state', 'failed')
    await expect(backupStatus(page)).toContainText('备份失败。')
    await expect(backupStatus(page)).toContainText('备份下载定向失败')
    await expect(backupStatus(page)).not.toContainText('已开始下载工程备份')
    await expect(page.locator('.asset-busy')).toHaveCount(0)
    await expect(page.getByText(/备份下载定向失败/)).toHaveCount(1)
    expect(await page.evaluate(() => Reflect.get(window, '__backupDownloadFault').state.hits)).toBe(1)
    expect(downloads).toEqual([])
    await expect(page.locator('.workspace-unified')).toHaveAttribute('data-revision', originalRevision!)
    await page.screenshot({ path: info.outputPath('backup-download-failed.png') })
  } finally {
    await page.evaluate(() => Reflect.get(window, '__backupDownloadFault').restore())
  }
  const retry = await keyboardProjectBackup(page, info.outputPath('retry-complete-project.sceneweave'))
  expect(retry.document.title).toBe('备份下载失败保留工程')
  expect(downloads).toHaveLength(1)
  await expect(backupStatus(page)).toHaveAttribute('data-state', 'started')
  await expect(backupStatus(page)).toContainText('已开始下载工程备份')
  await expect(backupStatus(page)).not.toContainText('备份失败')
})

test('cancels complete and selected-history backup workers without publishing a download, then retries', async ({ page }, info) => {
  test.setTimeout(120_000)
  await createKeyboardProject(page, '取消备份验收')
  await placeKeyboardLamp(page)
  const original = await keyboardProjectBackup(page, info.outputPath('before.sceneweave'))
  const history = await openWorkspaceModule(page, '历史')
  const snapshot = '取消备份之前'
  await history.getByRole('button', { name: '新建命名快照', exact: true }).click()
  await history.getByLabel('命名快照名称', { exact: true }).fill(snapshot)
  await history.getByRole('button', { name: '保存快照', exact: true }).click()
  await expect(page.locator('.asset-busy')).toHaveCount(0)
  await history.getByLabel('备份携带所选快照', { exact: true }).check()
  await history.getByLabel(`备份快照 ${snapshot}`, { exact: true }).check()

  // Delay only publication of the real worker's ZIP. Validation, compression and
  // snapshot reads still execute through the same ports as a normal backup.
  await page.evaluate(() => {
    const Original = window.Worker
    const state = { completed: 0, terminated: 0, hold: true }
    window.Worker = class extends Original {
      private readonly backup: boolean
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        this.backup = options?.name === 'sceneweave-project-backup'
        if (this.backup) this.addEventListener('message', event => {
          if (state.hold && event.data?.archive instanceof Blob) { state.completed++; event.stopImmediatePropagation() }
        })
      }
      terminate() { if (this.backup) state.terminated++; super.terminate() }
    }
    Reflect.set(window, '__backupWorkerCheck', { state, restore: () => { window.Worker = Original } })
  })
  const downloads: string[] = []
  const record = (download: Download) => downloads.push(download.suggestedFilename())
  page.on('download', record)
  const selected = history.getByRole('button', { name: '下载工程与所选历史 · 1 份', exact: true })
  async function cancel(button: Locator, workerCount: number) {
    await button.click()
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__backupWorkerCheck').state.completed)).toBe(workerCount)
    await page.getByRole('button', { name: '取消备份', exact: true }).click()
    await expect(backupStatus(page)).toHaveAttribute('data-state', 'cancelled')
    await expect(backupStatus(page)).toContainText('已取消工程备份。')
    await expect(page.locator('.asset-busy')).toHaveCount(0)
    expect(await page.evaluate(() => Reflect.get(window, '__backupWorkerCheck').state.terminated)).toBe(workerCount)
    await expect(page.locator('.workspace-unified')).toHaveAttribute('data-revision', String(original.document.revision))
    expect(downloads).toEqual([])
  }

  try {
    await cancel(await projectBackupButton(page), 1)
    await page.locator('.workspace-export-menu > summary').press('Escape')
    await cancel(selected, 2)
    await page.evaluate(() => { Reflect.get(window, '__backupWorkerCheck').state.hold = false })
    const pending = page.waitForEvent('download')
    await selected.click()
    const downloaded = await pending
    const historyPath = info.outputPath('retried-history.sceneweave')
    await downloaded.saveAs(historyPath)
    await expect(backupStatus(page)).toHaveAttribute('data-state', 'started')
    await expect(backupStatus(page)).toContainText('已开始下载工程备份')
    const files = unzipSync(new Uint8Array(await readFile(historyPath)))
    const readJson = (path: string) => JSON.parse(new TextDecoder().decode(files[path]))
    expect(readJson('scene.json')).toEqual(original.document)
    const archive = readJson('history.json')
    expect(archive.snapshots).toHaveLength(1)
    expect(archive.snapshots[0].summary).toMatchObject({ name: snapshot, sourceRevision: original.document.revision })
    expect(readJson(archive.snapshots[0].scenePath)).toEqual(original.document)
    expect(downloads).toEqual(['sceneweave-history.sceneweave'])
  } finally {
    page.off('download', record)
    await page.evaluate(() => Reflect.get(window, '__backupWorkerCheck').restore())
  }
})
