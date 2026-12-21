import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import type { TokenDesign } from '../src/v2/core/miniature.js'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { chooseMapTool, createBlankMap, openBlueprint, openCrawler, useSidebarLayout } from './home-actions'

useSidebarLayout()

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const world = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText()) as WorldDocumentV2
  await dialog.getByRole('button', { name: '关闭' }).click()
  return world
}

function glbJson(bytes: Buffer): {
  nodes: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; skin?: number; extras?: unknown }[]
  images?: { bufferView?: number; mimeType?: string; uri?: string }[]
  animations?: unknown
  skins?: unknown
} {
  expect(bytes.toString('ascii', 0, 4)).toBe('glTF')
  return JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
}

async function workshopDesign(page: Page): Promise<TokenDesign> {
  const menu = page.getByText('导出', { exact: true })
  await menu.click()
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '备份工程' }).click(),
  ])
  await menu.click()
  const archive = unzipSync(await readFile(await download.path()))
  return JSON.parse(strFromU8(archive['world.json'])).extensions['token-workshop']
}

test('places two library miniatures with independent poses, footprint rules, and shared 2D and 3D coordinates', async ({ page }) => {
  test.setTimeout(120_000)
  page.setDefaultTimeout(12_000)
  await page.goto('./')
  await openCrawler(page)
  const sourceDesign = await workshopDesign(page)
  await page.getByText('棋子库', { exact: true }).click()
  const save = page.getByRole('button', { name: '存入个人棋子库' })
  await expect(save).toBeEnabled()
  await save.click()
  await expect(page.getByText('已存入个人棋子库 · 岩甲兽')).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: '返回首页' }).click()
  await page.getByRole('tab', { name: '地图工坊' }).click()
  await page.getByRole('button', { name: '新建地图', exact: true }).click()
  const starter = page.getByRole('dialog', { name: '新建地图' })
  await starter.getByRole('button', { name: '空白地图' }).click()
  await starter.getByRole('button', { name: '创建地图' }).click()
  const canvas = page.getByLabel('编辑战术地图')
  await expect(canvas).toBeVisible()
  await chooseMapTool(page, '物件')
  const picker = page.getByRole('combobox', { name: '个人棋子库', exact: true })
  await picker.selectOption({ label: '岩甲兽' })
  const arm = page.getByRole('button', { name: '在地图上放置', exact: true })
  const armed = page.getByRole('button', { name: '结束落子 · 岩甲兽' })
  await arm.click()
  await expect(armed).toBeVisible()
  const placement = page.getByLabel('2D 战术编辑').getByRole('status')
  await expect(placement).toContainText('战术占地 1 × 1 格')
  await expect(placement).toContainText('外观范围')

  const box = await canvas.boundingBox()
  if (!box) throw new Error('Missing map canvas')
  const left = { x: box.x + box.width / 2 - 115, y: box.y + box.height / 2 }
  const right = { x: box.x + box.width / 2 + 115, y: box.y + box.height / 2 }
  // On a blank floor the first PNG is the library preview, before any media belong to the map.
  await canvas.evaluate(element => {
    const context = (element as HTMLCanvasElement).getContext('2d')!
    const draw = context.drawImage.bind(context)
    context.drawImage = new Proxy(draw, { apply(target, receiver, args) {
      if (args[0] instanceof HTMLImageElement && args[0].src.startsWith('data:image/png;base64,')) {
        element.setAttribute('data-token-preview', 'loaded')
        context.drawImage = draw
      }
      return Reflect.apply(target, receiver, args)
    } })
  })
  await page.mouse.move(left.x, left.y)
  await expect(canvas).toHaveAttribute('data-token-preview', 'loaded')
  await page.mouse.click(left.x, left.y)
  const selected = page.getByRole('region', { name: '本枚棋子' })
  const nextSettings = page.getByText('下一枚的设置', { exact: true })
  await expect(selected).toContainText('战术占地 1 × 1 格')
  await expect(page.getByLabel('下一枚战术占地')).toBeHidden()
  await nextSettings.click()
  await page.getByLabel('下一枚战术占地').selectOption('physical')
  await expect(selected).toContainText('战术占地 1 × 1 格')
  await arm.click()
  await expect(arm).toBeEnabled()
  await canvas.focus()
  await page.keyboard.press('r')
  await page.mouse.click(right.x, right.y)
  const pose = selected.getByRole('combobox', { name: '本枚棋子姿势', exact: true })
  await pose.selectOption({ label: '昂首警戒' })
  await armed.click()
  const original = await blueprint(page)
  expect(original.props).toHaveLength(2)
  const [one, two] = original.props
  expect(one.positionMm.x).toBeLessThan(two.positionMm.x)
  expect(one.rotationDeg).not.toBe(two.rotationDeg)
  expect(one.token).toMatchObject({ appearance: { poseId: 'crawl' }, footprint: { mode: 'cells', columns: 1, rows: 1 } })
  expect(two.token).toMatchObject({ appearance: { poseId: 'alert' }, footprint: { mode: 'physical', widthMm: 1690, depthMm: 1690 } })
  expect(one.modelAssetId).not.toBe(two.modelAssetId)
  expect(one.textureAssetId).not.toBe(two.textureAssetId)
  expect(Object.keys(original.assets)).toHaveLength(4)

  await page.getByRole('button', { name: '战术网格' }).click()
  const grid = page.getByRole('dialog', { name: '战术网格' })
  await grid.getByLabel('每格长度').selectOption({ label: '5 英尺' })
  await grid.getByRole('button', { name: '应用网格' }).click()
  await expect(page.getByText('1.69 × 1.69 米', { exact: true })).toBeVisible()
  await page.mouse.click(left.x, left.y)
  await expect(page.getByText('1.524 × 1.524 米', { exact: true })).toBeVisible()
  const width = selected.getByRole('spinbutton', { name: '占地宽度（格）' })
  await width.fill('2')
  await width.press('Enter')
  const edited = await blueprint(page)
  expect(edited.props[0].token?.footprint).toEqual({ mode: 'cells', columns: 2, rows: 1 })
  expect(edited.props[1]).toEqual(two)
  await page.getByRole('button', { name: '撤销', exact: true }).click()

  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '联动分屏' }).click()
  await expect(page.getByRole('region', { name: 'Three.js 3D 实时同步' }).locator('canvas')).toBeVisible()
  await expect(canvas).toBeVisible()
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const exported = page.getByRole('dialog', { name: '导出' })
  await exported.getByRole('button', { name: '其他格式' }).click()
  await exported.getByRole('combobox', { name: '格式', exact: true }).selectOption('glb')
  const [download] = await Promise.all([
    page.waitForEvent('download'), exported.getByRole('button', { name: '导出 .glb', exact: true }).click(),
  ])
  const { nodes } = glbJson(await readFile(await download.path()))
  const countMeshes = (node: typeof nodes[number]): number => Number(node.mesh !== undefined)
    + (node.children ?? []).reduce((total, child) => total + countMeshes(nodes[child]), 0)
  const exportedTokens = nodes.filter(node => node.name === 'prop').map(countMeshes)
  expect(exportedTokens).toHaveLength(2)
  expect(exportedTokens.every(count => count > 4)).toBe(true)
  await exported.getByRole('button', { name: '关闭' }).click()
  const afterGrid = await blueprint(page)
  expect(afterGrid.grid?.sizeMm).toBe(1524)
  expect(afterGrid.props).toEqual(original.props)
  expect(afterGrid.assets).toEqual(original.assets)

  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: afterGrid.name, exact: true }) })
    .getByRole('button', { name: '继续编辑' }).click()
  expect(await blueprint(page)).toEqual(afterGrid)

  await page.getByRole('button', { name: '首页', exact: true }).click()
  await openCrawler(page)
  await page.getByRole('combobox', { name: '新建棋子' }).selectOption('blank')
  await expect(page.getByRole('textbox', { name: '棋子名称' })).toHaveValue('人形胚子')
  await page.getByText('棋子库', { exact: true }).click()
  await page.getByRole('combobox', { name: '打开个人棋子' }).selectOption({ label: '岩甲兽' })
  await expect(page.getByRole('textbox', { name: '棋子名称' })).toHaveValue('岩甲兽')
  expect(await workshopDesign(page)).toEqual(sourceDesign)
})

test('returns from the workshop to the original floor and keeps placement separate from saving a design', async ({ page }) => {
  test.setTimeout(120_000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('./')
  await createBlankMap(page)
  await button('新增楼层').click()
  const before = await blueprint(page)
  await chooseMapTool(page, '物件')
  await button('去棋子工坊制作').click()
  await button('存入并回地图落子').click({ timeout: 30_000 })
  await expect(button('结束落子 · 岩甲兽')).toBeVisible({ timeout: 30_000 })
  await expect(button('2F')).toHaveAttribute('aria-pressed', 'true')
  expect(await blueprint(page)).toEqual(before)
  await expect(page.getByAltText('新棋子俯视图')).toBeVisible()
  await page.getByLabel('下一枚战术占地').selectOption('3')
  await page.getByLabel('落子姿势').selectOption({ label: '昂首警戒' })
  await button('在地图上放置').click()
  await page.getByLabel('编辑战术地图').click()
  const placed = await blueprint(page)
  expect(placed.id).toBe(before.id)
  expect(placed.props).toHaveLength(1)
  expect(placed.props[0]).toMatchObject({ floorId: before.floors[1].id, token: {
    footprint: { mode: 'cells', columns: 3, rows: 3 }, appearance: { poseId: 'alert' },
  } })
  await page.getByText('下一枚的设置', { exact: true }).click()
  await button('改制副本').click()
  await expect(page.getByRole('textbox', { name: '棋子名称' })).toHaveValue('岩甲兽')
  await button('返回地图').click()
  expect(await blueprint(page)).toEqual(placed)
  await button('撤销').click()
  expect(await blueprint(page)).toEqual(before)
  await button('撤销').click()
  expect((await blueprint(page)).floors).toHaveLength(1)
})

test('exports the current pose as a textured, static GLB with a metre-scale anchor', async ({ page }) => {
  page.setDefaultTimeout(12_000)
  await page.goto('./')
  await openCrawler(page)
  await page.getByRole('combobox', { name: '新建棋子' }).selectOption('blockPlayer')
  await expect(page.getByRole('textbox', { name: '棋子名称' })).toHaveValue('方块人')
  await expect(page.getByRole('button', { name: '全身取景' })).toBeEnabled()
  await page.getByText('导出', { exact: true }).click()
  await expect(page.getByRole('button', { name: '导出 PNG' })).toBeEnabled()
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出当前姿势 GLB' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/^方块人-.+\.glb$/)
  const gltf = glbJson(await readFile(await download.path()))
  expect(gltf.nodes.some(node => node.mesh !== undefined)).toBe(true)
  expect(gltf.nodes.find(node => node.matrix?.[0] === 0.001)?.matrix).toEqual(expect.arrayContaining([0.001]))
  expect(gltf.images).toEqual(expect.arrayContaining([expect.objectContaining({ bufferView: expect.any(Number), mimeType: 'image/png' })]))
  expect(gltf.images?.every(image => image.uri === undefined)).toBe(true)
  expect(gltf.nodes.every(node => node.skin === undefined && node.extras === undefined)).toBe(true)
  expect(gltf.animations).toBeUndefined()
  expect(gltf.skins).toBeUndefined()
  const [worldKit] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: '导出回声岛棋子 GLB' }).click(),
  ])
  expect(worldKit.suggestedFilename()).toMatch(/^echois-方块人-.+\.glb$/)
  const kit = glbJson(await readFile(await worldKit.path()))
  expect(kit.images).toEqual(gltf.images)
  expect(kit.nodes.every(node => node.skin === undefined && node.extras === undefined)).toBe(true)
})

test('omits the built-in base from a WorldKit token without changing the original model', async ({ page }) => {
  await page.goto('./')
  await openCrawler(page)
  await expect(page.getByRole('button', { name: '全身取景' })).toBeEnabled()
  await page.getByText('导出', { exact: true }).click()
  await expect(page.getByRole('button', { name: '导出 PNG' })).toBeEnabled()
  const meshCount = async (label: string) => {
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: label, exact: true }).click(),
    ])
    const json = glbJson(await readFile(await download.path()))
    return json.nodes.filter(node => node.mesh !== undefined).length
  }
  const original = await meshCount('导出当前姿势 GLB')
  const hosted = await meshCount('导出回声岛棋子 GLB')
  expect(hosted).toBeGreaterThan(0)
  expect(hosted).toBeLessThan(original)
  expect(await meshCount('导出当前姿势 GLB')).toBe(original)
})
