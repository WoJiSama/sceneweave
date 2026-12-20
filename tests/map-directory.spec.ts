import { expect, test, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { readFile } from 'node:fs/promises'
import { createBlankMap, openBlueprint } from './home-actions'

const mapTitle = (page: Page) => page.getByRole('textbox', { name: '工程名称' })
const mapRow = (page: Page, name: string) => page.locator('.sw-project-row').filter({
  has: page.getByRole('heading', { name, exact: true }),
})

async function renameInWorkspace(page: Page, name: string) {
  await mapTitle(page).fill(name)
  await mapTitle(page).press('Enter')
}

async function createDirectoryNode(page: Page, kind: '工程' | '分组', name: string) {
  await page.getByRole('button', { name: `新建${kind}`, exact: true }).click()
  await page.getByRole('textbox', { name: `新建${kind}` }).fill(name)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('button', { name, exact: true }).click()
}

async function openLinks(page: Page) {
  await page.getByRole('button', { name: '地图与入口', exact: true }).click()
  return page.getByRole('dialog', { name: '地图与入口' })
}

test('moves independent maps through a nested directory and preserves per-map undo through linked travel', async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page)
  await page.getByRole('button', { name: '新增楼层' }).click()
  await renameInWorkspace(page, '河畔旅店')
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(mapRow(page, '河畔旅店')).toContainText('2 层')

  await createDirectoryNode(page, '工程', '王城')
  await createDirectoryNode(page, '分组', '商业区')
  await page.getByRole('button', { name: '在此新建地图' }).click()
  const start = page.getByRole('dialog', { name: '新建地图' })
  await start.getByRole('button', { name: '空白地图' }).click()
  await start.getByRole('button', { name: '创建地图' }).click()
  await renameInWorkspace(page, '商业街道')

  let links = await openLinks(page)
  await links.getByRole('button', { name: '新建跨图入口' }).click()
  await links.getByLabel('入口名称').fill('旅店入口')
  await links.getByLabel('目标楼层').selectOption({ label: '2F' })
  await links.getByRole('button', { name: '保存入口' }).click()
  await links.getByRole('button', { name: /前往 河畔旅店/ }).click()
  await expect(mapTitle(page)).toHaveValue('河畔旅店')
  await expect(page.getByRole('button', { name: '2F' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(mapTitle(page)).toHaveValue('空白室内')
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(mapTitle(page)).toHaveValue('河畔旅店')
  links = await openLinks(page)
  await links.getByRole('button', { name: /返回 商业街道/ }).click()
  await expect(mapTitle(page)).toHaveValue('商业街道')
  await expect(page.getByRole('button', { name: '1F' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(mapTitle(page)).toHaveValue('空白室内')
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(mapRow(page, '商业街道')).toBeVisible()

  await page.getByRole('button', { name: '目录', exact: true }).click()
  await mapRow(page, '河畔旅店').getByRole('button', { name: '移动' }).click()
  await page.getByLabel('移动 河畔旅店').selectOption({ label: '王城 / 商业区' })
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(mapRow(page, '河畔旅店')).toHaveCount(0)
  await page.getByRole('button', { name: '王城', exact: true }).click()
  await page.getByRole('button', { name: '商业区', exact: true }).click()
  await mapRow(page, '河畔旅店').getByRole('button', { name: '重命名' }).click()
  await page.getByLabel('重命名 河畔旅店').fill('河畔旅店新名')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await mapRow(page, '河畔旅店新名').getByRole('button', { name: '移动' }).click()
  await page.getByLabel('移动 河畔旅店新名').selectOption({ label: '独立地图' })
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(mapRow(page, '河畔旅店新名')).toHaveCount(0)

  await page.reload()
  await expect(mapRow(page, '河畔旅店新名')).toContainText('2 层')
  await mapRow(page, '河畔旅店新名').getByRole('button', { name: '删除', exact: true }).click()
  await expect(mapRow(page, '河畔旅店新名').getByRole('status')).toContainText('商业街道 · 旅店入口')
  await mapRow(page, '河畔旅店新名').getByRole('button', { name: '取消' }).click()
  await page.getByRole('button', { name: '王城', exact: true }).click()
  await page.getByRole('button', { name: '商业区', exact: true }).click()
  await mapRow(page, '商业街道').getByRole('button', { name: '继续编辑' }).click()
  links = await openLinks(page)
  await links.getByRole('button', { name: /前往 河畔旅店新名/ }).click()
  await expect(mapTitle(page)).toHaveValue('河畔旅店新名')
  await expect(page.getByRole('button', { name: '2F' })).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: '首页', exact: true }).click()
  await createBlankMap(page, 'outdoor')
  await renameInWorkspace(page, '郊外')
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await page.getByRole('button', { name: '王城', exact: true }).click()
  await page.getByRole('button', { name: '商业区', exact: true }).click()
  const street = mapRow(page, '商业街道')
  await street.getByRole('button', { name: '删除', exact: true }).click()
  await expect(street.getByRole('status')).toContainText('河畔旅店新名 · 旅店入口')
  await street.getByRole('button', { name: '确认删除', exact: true }).click()
  await expect(street).toHaveCount(0)

  await page.getByRole('button', { name: '目录', exact: true }).click()
  await mapRow(page, '河畔旅店新名').getByRole('button', { name: '继续编辑' }).click()
  await page.getByRole('button', { name: '2F' }).click()
  links = await openLinks(page)
  await expect(links.getByRole('button', { name: '待关联' })).toBeDisabled()
  await links.getByRole('button', { name: '编辑入口' }).click()
  await links.getByLabel('目标地图').selectOption({ label: '郊外' })
  await links.getByRole('button', { name: '保存入口' }).click()
  await expect(links.getByRole('button', { name: /前往 郊外/ })).toBeEnabled()
})

test('confirms deletion of empty groups and projects while keeping a parent with children', async ({ page }) => {
  await page.goto('./')
  await createDirectoryNode(page, '工程', '空工程')
  await createDirectoryNode(page, '分组', '空分组')
  await page.getByRole('button', { name: '目录', exact: true }).click()
  await expect(page.getByRole('button', { name: '删除工程', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '空工程', exact: true }).click()
  await page.getByRole('button', { name: '删除分组', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('删除空分组「空分组」？')
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByRole('button', { name: '空分组', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '删除分组', exact: true }).click()
  await page.getByRole('button', { name: '确认删除分组', exact: true }).click()
  await expect(page.getByRole('button', { name: '空分组', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '目录', exact: true }).click()
  await page.getByRole('button', { name: '删除工程', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('删除空工程「空工程」？')
  await page.getByRole('button', { name: '确认删除工程', exact: true }).click()
  await expect(page.getByRole('button', { name: '空工程', exact: true })).toHaveCount(0)
})

test('rejects oversized project and map archives before reading their contents', async ({ page }) => {
  for (const name of ['旧地图.sceneweave2.zip', '地图包.sceneweave-maps.zip']) {
    await page.goto('./')
    await page.locator('input[type=file][accept*=".zip"]').evaluate((input, filename) => {
      const file = new File(['zip'], filename, { type: 'application/zip' })
      Object.defineProperties(file, {
        size: { value: Number.MAX_SAFE_INTEGER },
        arrayBuffer: { value: () => {
          document.documentElement.dataset.archiveRead = 'true'
          throw new Error('Imported archive body was read')
        } },
      })
      Object.defineProperty(input, 'files', { value: [file] })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }, name)
    await expect(page.getByRole('alert')).toContainText('ZIP 工程包大小超出')
    await expect(page.locator('html[data-archive-read]')).toHaveCount(0)
  }
})

test('exports a selected floor and offers a neutral player package for the same selection', async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page)
  await page.getByRole('button', { name: '新增楼层' }).click()
  await renameInWorkspace(page, '主持人地图 SECRET_LABEL')
  const links = await openLinks(page)
  await links.getByRole('button', { name: '单独打包当前楼层' }).click()
  const exporter = page.getByRole('dialog', { name: '导出地图包' })
  await expect(exporter.getByLabel('受众')).toHaveValue('player')
  await exporter.getByRole('button', { name: '关闭' }).click()

  await page.getByRole('button', { name: '导出', exact: true }).click()
  const sceneExport = page.getByRole('dialog', { name: '导出' })
  await sceneExport.getByRole('button', { name: '其他格式' }).click()
  await sceneExport.getByRole('combobox', { name: '格式', exact: true }).selectOption('floor')
  await sceneExport.getByRole('radio', { name: /主持人视角/ }).check()
  await sceneExport.getByRole('button', { name: '单独打包当前楼层', exact: true }).click()
  await expect(exporter.getByLabel('受众')).toHaveValue('player')
  await exporter.getByLabel('受众').selectOption('gm')
  await expect(exporter.getByRole('status')).toContainText('1 张地图 · 1 层')
  const [editableDownload] = await Promise.all([
    page.waitForEvent('download'), exporter.getByRole('button', { name: '下载主持人地图包（含秘密）' }).click(),
  ])
  const editableBytes = await readFile(await editableDownload.path())
  const { maps } = JSON.parse(strFromU8(unzipSync(editableBytes)['maps.json']))
  expect(maps[0].doc.floors.map((floor: { name: string }) => floor.name)).toEqual(['2F'])

  await exporter.getByLabel('受众').selectOption('player')
  await expect(exporter.getByRole('status')).toHaveText('1 张地图 · 1 张 PNG')
  const [playerDownload] = await Promise.all([
    page.waitForEvent('download'), exporter.getByRole('button', { name: '下载玩家地图包' }).click(),
  ])
  expect(playerDownload.suggestedFilename()).toMatch(/^sceneweave-player-[0-9a-f]{12}\.sceneweave-player\.zip$/)
  const playerFiles = unzipSync(await readFile(await playerDownload.path()))
  expect(Object.keys(playerFiles).sort()).toEqual(['index.json', 'maps/001.png'])
  expect(strFromU8(playerFiles['index.json'])).not.toContain('SECRET_LABEL')
  expect([...playerFiles['maps/001.png'].slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])

  await exporter.getByRole('button', { name: '关闭' }).click()
  await page.reload()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: '导入地图 / 工程' }).click(),
  ])
  await chooser.setFiles({ name: editableDownload.suggestedFilename(), mimeType: 'application/zip', buffer: editableBytes })
  await expect(mapRow(page, '主持人地图 SECRET_LABEL')).toHaveCount(2)
  const rows = await mapRow(page, '主持人地图 SECRET_LABEL').allTextContents()
  expect(rows.some(row => row.includes('1 层'))).toBe(true)
  expect(rows.some(row => row.includes('2 层'))).toBe(true)
})

test('previews UVTT scale and imports a bitmap and editable geometry into the chosen project', async ({ page }) => {
  await page.goto('./')
  await createDirectoryNode(page, '工程', '外部地图')
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 48
    const context = canvas.getContext('2d')!
    context.fillStyle = '#bb7744'
    context.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const uvtt = {
    format: 0.3,
    resolution: { map_origin: { x: -2, y: -1 }, map_size: { x: 4, y: 3 }, pixels_per_grid: 16 },
    line_of_sight: [
      [{ x: -2, y: 0 }, { x: -.5, y: 0 }],
      [{ x: .5, y: 0 }, { x: 2, y: 0 }],
    ],
    portals: [{ position: { x: 0, y: 0 }, bounds: [{ x: -.5, y: 0 }, { x: .5, y: 0 }], closed: true }],
    lights: [{ position: { x: -1, y: 1 }, color: 'ffffbb33', range: 1.5, intensity: .8 }],
    image,
  }
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: '导入到此' }).click(),
  ])
  await chooser.setFiles({ name: '渡口仓库.df2vtt', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(uvtt)) })
  const importer = page.getByRole('dialog', { name: '导入 Universal VTT' })
  await expect(importer).toContainText('4 × 3 格 · 每格 16 像素')
  await importer.getByRole('combobox', { name: '单位', exact: true }).selectOption('ft')
  await importer.getByRole('spinbutton', { name: '每格长度（英尺）' }).fill('5')
  await expect(importer.getByRole('status')).toContainText('20 × 15 英尺')
  await importer.getByRole('button', { name: '导入可编辑地图' }).click()
  await expect(mapTitle(page)).toHaveValue('渡口仓库')
  await openBlueprint(page)
  const blueprint = page.getByRole('dialog', { name: '工程蓝图' })
  await blueprint.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await blueprint.getByLabel('格式化工程蓝图').innerText())
  const boundsMm = { x: -3048, y: -1524, width: 6096, height: 4572 }
  expect(data.grid.sizeMm).toBe(1524)
  expect(data.floors[0]).toMatchObject({ boundsMm, underlay: { visibility: 'gm', boundsMm } })
  expect(data.walls).toHaveLength(1)
  expect(data.walls[0].openings[0]).toMatchObject({ kind: 'door', widthMm: 1524 })
  expect(data.lights[0]).toMatchObject({ color: '#ffbb33', radiusMm: 2286 })
  await blueprint.getByRole('button', { name: '关闭' }).click()
  await page.getByRole('button', { name: '首页', exact: true }).click()
  await expect(page.getByRole('navigation', { name: '工程目录' })).toContainText('外部地图')
  await expect(mapRow(page, '渡口仓库')).toContainText('1 层')
})
