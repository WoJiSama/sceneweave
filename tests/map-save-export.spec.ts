import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { addRoomWithSharedWalls, createBlankWorld, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { exportProjectArchiveV2, importProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { chooseMapTool, createBlankMap } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const title = (page: Page) => page.getByRole('textbox', { name: '工程名称', exact: true })
const protectedOnClose = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))

async function openArchive(page: Page, buffer: Buffer) {
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: '回归.sceneweave2.zip', mimeType: 'application/zip', buffer,
  })
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
}

function addCrate(doc: WorldDocumentV2) {
  doc.props.push({
    id: 'crate', category: 'crate', layer: 'object', floorId: doc.floors[0].id,
    name: '板条货箱', visibility: 'gm', rotationDeg: 0, elevationMm: 0,
    sizeMm: { width: 720, depth: 630, height: 690 }, positionMm: { x: 5000, y: 5000 },
  })
}

for (const mode of ['missing', 'denied'] as const) {
  test(`shows page-only storage when IndexedDB is ${mode}, protects it on exit and restores the backup`, async ({ page, context }) => {
    await page.addInitScript(mode => {
      if (mode === 'missing') Object.defineProperty(window, 'indexedDB', { value: undefined })
      else IDBFactory.prototype.open = () => { throw new DOMException('Storage denied', 'SecurityError') }
    }, mode)
    if (mode === 'denied') await page.setViewportSize({ width: 390, height: 844 })
    const doc = createBlankWorld({ theme: 'indoor' })
    addCrate(doc)
    const bytes = await readFile('public/assets/models/crate.glb')
    doc.assets.model = { id: 'model', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,' + bytes.toString('base64') }
    doc.props[0].modelAssetId = 'model'
    await openArchive(page, Buffer.from(exportProjectArchiveV2(doc)))
    const notice = page.getByRole('alert').filter({ hasText: '浏览器无法保存到本机' })
    await expect(notice).toBeVisible()
    await expect(button(page, '下载当前工程')).toBeInViewport({ ratio: 1 })
    await title(page).fill('临时编辑的仓库')
    await title(page).press('Enter')
    await expect(page.locator('.sw-save-status')).toHaveText('仅本页暂存')
    await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'false')
    expect(await protectedOnClose(page)).toBe(true)
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, '下载当前工程').click()])
    expect(download.suggestedFilename()).toMatch(/\.sceneweave2\.zip$/)
    const backup = await readFile(await download.path())
    expect(importProjectArchiveV2(backup)).toMatchObject({ name: '临时编辑的仓库', props: doc.props, assets: doc.assets })
    await button(page, '知道了').click()
    await expect(notice).toHaveCount(0)
    await button(page, '首页').click()
    await expect(page.getByRole('alert').filter({ hasText: '刷新或关闭' })).toBeVisible()
    expect(await protectedOnClose(page)).toBe(true)
    await button(page, '继续编辑').click()
    await expect(title(page)).toHaveValue('临时编辑的仓库')
    await expect(page.locator('.sw-save-status')).toHaveText('仅本页暂存')
    const restored = await context.newPage()
    await openArchive(restored, backup)
    await expect(title(restored)).toHaveValue('临时编辑的仓库')
    await expect(restored.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
    expect(await protectedOnClose(restored)).toBe(false)
    await title(restored).fill('等待写入')
    await title(restored).press('Enter')
    expect(await protectedOnClose(restored)).toBe(true)
    await expect(restored.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
    expect(await protectedOnClose(restored)).toBe(false)
  })
}

interface Gltf {
  nodes: { name?: string }[]
  materials: {
    pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: { index: number }; metallicRoughnessTexture?: unknown }
  }[]
}

async function exportGlb(page: Page, audience: 'gm' | 'player'): Promise<Gltf> {
  const dialog = page.getByRole('dialog', { name: '导出' })
  await dialog.getByRole('radio', { name: audience === 'gm' ? /主持人视角/ : /玩家视角/ }).check()
  await dialog.getByRole('button', { name: '其他格式' }).click()
  await dialog.getByRole('combobox', { name: '格式', exact: true }).selectOption('glb')
  const failure = dialog.getByRole('alert').filter({ hasText: '导出 GLB失败' })
  const [download] = await Promise.all([
    Promise.race([
      page.waitForEvent('download'),
      failure.waitFor({ timeout: 0 }).then(async () => { throw new Error(await failure.innerText()) }),
    ]),
    dialog.getByRole('button', { name: /导出 \.glb/ }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.glb$/)
  const data = await readFile(await download.path())
  expect(data.toString('ascii', 0, 4)).toBe('glTF')
  expect(data.readUInt32LE(8)).toBe(data.byteLength)
  return JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString())
}

for (const catalog of ['delayed', 'unavailable'] as const) {
  test(`exports a cold 2D crate with a ${catalog} model catalog`, async ({ page }) => {
    await page.route(/\/assets\/(?:models|packs\/[^/]+)\/manifest\.json$/, async route => {
      if (catalog === 'unavailable') return route.fulfill({ status: 404 })
      await new Promise(resolve => setTimeout(resolve, 700))
      await route.continue()
    })
    await page.goto('./')
    await createBlankMap(page)
    await chooseMapTool(page, '物件')
    await page.getByRole('searchbox', { name: '搜索物件' }).fill('板条货箱')
    await button(page, '板条货箱').click()
    await page.getByLabel('编辑战术地图').click()
    await expect(page.locator('.sw-map-counts')).toContainText('物件 1')
    await button(page, '导出').click()
    const gltf = await exportGlb(page, 'player')
    expect(gltf.nodes.some(node => node.name === 'prop')).toBe(true)
    expect(gltf.nodes.some(node => /^(?:Prop_Crate|hero-crate)/.test(node.name ?? ''))).toBe(catalog === 'delayed')
    if (catalog === 'unavailable') expect(gltf.materials.some(m => m.pbrMetallicRoughness?.metallicRoughnessTexture)).toBe(true)
  })
}

test('applies wall color and embedded texture to both GLBs while excluding GM-only props from the player model', async ({ page }) => {
  const base = createBlankWorld({ theme: 'indoor' })
  const { doc } = addRoomWithSharedWalls(base, {
    floorId: base.floors[0].id, visibility: 'public', name: '仓库',
    polygonMm: [{ x: 2000, y: 2000 }, { x: 9000, y: 2000 }, { x: 9000, y: 8000 }, { x: 2000, y: 8000 }],
  })
  addCrate(doc)
  const textureDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQ8ij6DwADSAHc4n7BagAAAABJRU5ErkJggg=='
  doc.extensions = { 'surface-materials': { slots: { wall: { color: '#ff00ff', textureDataUrl } } } }
  await openArchive(page, Buffer.from(exportProjectArchiveV2(doc)))
  await button(page, '导出').click()
  for (const audience of ['player', 'gm'] as const) {
    const gltf = await exportGlb(page, audience)
    const wall = gltf.materials.find(m => m.pbrMetallicRoughness?.baseColorFactor?.join(',') === '1,0,1,1')
    expect(wall?.pbrMetallicRoughness?.baseColorTexture).toBeDefined()
    expect(gltf.nodes.some(node => node.name === 'prop')).toBe(audience === 'gm')
  }
})
