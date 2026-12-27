import { expect, test } from '@playwright/test'
import type { Page, Request } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { chooseMapTool, createBlankMap, openBlueprint, useSidebarLayout } from './home-actions'

useSidebarLayout()

const threeScript = /\/(?:three[./_-]|render-three-|v2\/render\/three\/)/
const themePackScript = /\/(?:assets\/pack-[^/]+-[\w-]{8}\.js$|v2\/packs\/)/
const threeReadyTimeout = 30_000

async function openMoreTools(page: Page) {
  await page.getByRole('button', { name: '更多工具', exact: true }).click()
  return page.getByRole('menu', { name: '更多工具' })
}

function trackExtensionScripts(page: Page) {
  const scripts = new Set<string>()
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (/\/(?:assets\/ext-|v2\/extensions\/)/.test(path)) scripts.add(path)
  })
  return scripts
}

function requestedExtensionPart(scripts: Set<string>, id: string, part: 'panel' | 'layer3d' | 'overlay2d') {
  return [...scripts].some(path => path.includes(`/assets/ext-${id}-${part}-`) || path.includes(`/extensions/${id}/${part}.ts`))
}

function trackErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
  })
  return errors
}

// Vite can emit the WorldKit bridge as index-[hash].js. Inspect the downloaded scripts
// for its generated starter-room dependency placeholder as well as the source module path.
function trackWorldKitBridge(page: Page) {
  const scripts: Request[] = []
  page.on('request', request => { if (request.resourceType() === 'script') scripts.push(request) })
  return async () => {
    for (const script of scripts) {
      expect(script.url()).not.toContain('/bridges/worldkit/')
      const response = await script.response()
      expect(await response?.text(), `WorldKit bridge in ${script.url()}`).not.toContain('REPLACE_WITH_PACK_ID')
    }
  }
}

test.describe('Sceneweave Unified 2D+3D Studio v1', () => {
  test('renders home gallery with 4 showcases and zero overflow', async ({ page }) => {
    const errors = trackErrors(page)
    await page.goto('./')
    await expect(page.getByRole('heading', { name: '地图工坊' })).toBeVisible()

    const cards = page.locator('.sw-showcase-card')
    await expect(cards).toHaveCount(4)
    await expect(cards.locator('.sw-showcase-title strong')).toHaveText(['云境浮空城', '碧海亚特兰蒂斯', '长夜海门 · 雾岭崖堡', '千仞崖城'])
    for (const card of await cards.all()) await expect(card).toBeVisible()
    await expect(cards.last()).toHaveAttribute('data-showcase', 'canyon-city')

    await expect.poll(async () => page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.sw-showcase-image'))
      return imgs.length === 4 && imgs.every(img => img.complete && img.naturalWidth === 640 && img.naturalHeight === 480
        && /\/assets\/home-scenes\/thumbs\/[^/]+\.webp$/.test(img.currentSrc))
    })).toBe(true)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  })

  test('switches 2D, docked split view, 3D roof modes, and cyberpunk ThemePack', async ({ page }) => {
    const errors = trackErrors(page)
    await page.goto('./')

    await page.getByRole('button', { name: '经典', exact: true }).click()
    await page.locator('[data-showcase="fantasy"]').click()
    await expect(page.locator('.sw-canvas2d')).toBeVisible()
    await expect(page.locator('.sw-map-counts')).toContainText('房间')

    // Switch to docked split view and ensure inspector drawer does not overlap the 3D pane.
    await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '分屏' }).click()
    await expect(page.locator('.sw-viewport-2d')).toBeVisible()
    await expect(page.locator('.sw-three-host canvas')).toBeVisible({ timeout: threeReadyTimeout })

    const layout = await page.evaluate(() => {
      const pane3d = document.querySelector('.sw-viewport-3d')?.getBoundingClientRect()
      const drawer = document.querySelector('.sw-drawer')?.getBoundingClientRect()
      return pane3d && drawer ? { paneRight: Math.round(pane3d.right), drawerLeft: Math.round(drawer.left) } : null
    })
    expect(layout).not.toBeNull()
    expect(layout!.paneRight).toBeLessThanOrEqual(layout!.drawerLeft + 2)

    // Focus the 3D pane in split view so the single ViewportRail switches to 3D controls, then toggle roof modes.
    await page.locator('.sw-three-host canvas').click({ position: { x: 40, y: 40 } })
    const roofGroup = page.getByRole('group', { name: '屋顶视图' })
    await expect(roofGroup).toBeVisible({ timeout: threeReadyTimeout })
    for (const label of ['带顶', '剖切', '分层']) {
      await roofGroup.getByRole('button', { name: label }).click()
      await expect(roofGroup.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true')
    }

    // Switch to pure 3D mode.
    await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()
    await expect(page.locator('.sw-viewport-2d')).toHaveCount(0)
    await expect(page.locator('.sw-viewport-3d')).toBeVisible()

    // Legacy sample links remain readable, but new maps use the three creation themes.
    await page.getByRole('button', { name: '首页' }).click()
    await page.getByRole('button', { name: '街区建筑', exact: true }).click()
    await expect(page.locator('[data-showcase="cyberpunk-hub"]')).toHaveCount(0)
    await page.goto('./?scene=cyberpunk-hub')
    await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('冷媒转运枢纽')
    await expect(page.locator('.sw-canvas2d')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('draws a room, supports undo/redo, and persists project in IndexedDB across reload', async ({ page }) => {
    const errors = trackErrors(page)
    await page.goto('./')

    await createBlankMap(page)
    await expect(page.locator('.sw-canvas2d')).toBeVisible()
    await expect(page.locator('.sw-map-counts')).toContainText('房间 0')

    // Draw a room on the 2D canvas.
    await chooseMapTool(page, '房间')
    const canvas = page.locator('.sw-canvas2d')
    const box = await canvas.boundingBox()
    expect(box).not.toBeNull()
    const x1 = box!.x + box!.width * 0.35
    const y1 = box!.y + box!.height * 0.35
    const x2 = box!.x + box!.width * 0.58
    const y2 = box!.y + box!.height * 0.58
    await page.mouse.move(x1, y1)
    await page.mouse.down()
    await page.mouse.move(x2, y2, { steps: 8 })
    await page.mouse.up()

    await expect(page.locator('.sw-map-counts')).toContainText('房间 1')

    // Undo and redo.
    await page.getByRole('button', { name: '撤销' }).click()
    await expect(page.locator('.sw-map-counts')).toContainText('房间 0')
    await page.getByRole('button', { name: '重做' }).click()
    await expect(page.locator('.sw-map-counts')).toContainText('房间 1')

    // Wait for debounced IndexedDB auto-save.
    await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')

    // Reload and reopen the saved project from the home library.
    await page.reload()
    await expect(page.getByRole('heading', { name: '本地工程库' })).toBeVisible()
    await expect(page.locator('.sw-project-row').first()).toContainText('1 间房间')
    await page.locator('.sw-project-row').first().getByRole('button', { name: '继续编辑' }).click()
    await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
    expect(errors).toEqual([])
  })

  test('enforces zero-leakage player view on ruins and exports Echois + project ZIP', async ({ page }) => {
    const errors = trackErrors(page)
    await page.goto('./')

    await page.getByRole('button', { name: '经典', exact: true }).click()
    await page.locator('[data-showcase="ruins"]').click()
    await expect(page.locator('.sw-canvas2d')).toBeVisible()
    const gmCounts = await page.locator('.sw-map-counts').textContent()

    const exportButton = page.getByRole('button', { name: '导出', exact: true })
    const exportDialog = page.getByRole('dialog', { name: '导出' })
    const echoisButton = exportDialog.getByRole('button', { name: /下载 \.echois\.json/ })
    const playerPngButton = exportDialog.getByRole('button', { name: '导出 3D PNG', exact: true })
    const gmPngButton = exportDialog.getByRole('button', { name: '导出 3D PNG（含秘密）', exact: true })
    const otherFormats = exportDialog.getByRole('button', { name: '其他格式' })
    const format = exportDialog.getByRole('combobox', { name: '格式', exact: true })
    const audience = page.getByRole('group', { name: '受众' })

    // Switch to player audience and check zero-leakage filtering & UI badge.
    await audience.getByRole('button', { name: '玩家' }).click()
    await exportButton.click()
    await otherFormats.click()
    await format.selectOption('echois')
    await expect(echoisButton).toBeEnabled()
    await format.selectOption('capture')
    await expect(playerPngButton).toBeDisabled()
    await exportDialog.getByRole('button', { name: '关闭' }).click()
    await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '分屏' }).click()
    await expect(page.locator('.sw-viewport-2d .sw-pane-label')).toHaveText('2D 玩家视图')
    await expect(page.locator('.sw-player-name')).toHaveText('玩家地图')
    await expect((await openMoreTools(page)).getByRole('menuitem', { name: '蓝图 JSON', exact: true })).toHaveCount(0)
    const playerCounts = await page.locator('.sw-map-counts').textContent()
    expect(playerCounts).not.toEqual(gmCounts)
    await expect(page.locator('.sw-three-host canvas')).toBeVisible({ timeout: threeReadyTimeout })

    // Open export modal and verify all delivery formats + real downloads.
    await exportButton.click()
    await expect(exportDialog).toBeVisible()
    await otherFormats.click()

    for (const [value, label] of [['uvtt', '导出 .dd2vtt'], ['capture', '导出 3D PNG'], ['glb', '导出 .glb'],
      ['bundle', '导出 .scene3d.json'], ['echois', '下载 .echois.json']]) {
      await format.selectOption(value)
      await expect(exportDialog.getByRole('button', { name: label, exact: true })).toBeVisible()
    }
    await expect(format.getByRole('option', { name: '当前楼层地图包' })).toHaveCount(0)

    const [echoisDownload] = await Promise.all([
      page.waitForEvent('download'),
      echoisButton.click(),
    ])
    expect(echoisDownload.suggestedFilename()).toMatch(/^sceneweave-player-[0-9a-f]{12}\.echois\.json$/)
    const echoisPath = await echoisDownload.path()
    expect(echoisPath).not.toBeNull()
    const echoisJson = JSON.parse(await readFile(echoisPath!, 'utf8'))
    expect(echoisJson).toBeTruthy()
    await format.selectOption('capture')
    await expect(playerPngButton).toBeEnabled()
    const [playerCapture] = await Promise.all([
      page.waitForEvent('download'), playerPngButton.click(),
    ])
    expect(playerCapture.suggestedFilename()).toBe(echoisDownload.suggestedFilename().replace('.echois.json', '-3d.png'))
    const playerPng = await readFile(await playerCapture.path())
    expect(playerPng.toString('ascii', 1, 4)).toBe('PNG')

    await page.getByRole('radio', { name: /主持人视角/ }).check()
    await expect(gmPngButton).toBeDisabled()
    await exportDialog.getByRole('button', { name: '关闭' }).click()
    await audience.getByRole('button', { name: '主持人 GM' }).click()
    await exportButton.click()
    await expect(page.getByRole('radio', { name: /玩家视角/ })).toBeChecked()
    await otherFormats.click()
    await format.selectOption('capture')
    await expect(playerPngButton).toBeDisabled()
    await page.getByRole('radio', { name: /主持人视角/ }).check()
    await expect(gmPngButton).toBeEnabled({ timeout: threeReadyTimeout })
    const [gmCapture] = await Promise.all([
      page.waitForEvent('download'), gmPngButton.click(),
    ])
    expect(gmCapture.suggestedFilename()).toMatch(/-gm-3d\.png$/)
    const gmPng = await readFile(await gmCapture.path())
    expect(gmPng.toString('ascii', 1, 4)).toBe('PNG')
    expect(gmPng.equals(playerPng)).toBe(false)
    await exportDialog.getByRole('button', { name: '关闭' }).click()
    const [zipDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '备份工程' }).click(),
    ])
    expect(zipDownload.suggestedFilename()).toMatch(/\.sceneweave2\.zip$/)
    const zipPath = await zipDownload.path()
    expect(zipPath).not.toBeNull()
    const zipBytes = await readFile(zipPath!)
    // ZIP local file header magic PK\x03\x04
    expect(zipBytes[0]).toBe(0x50)
    expect(zipBytes[1]).toBe(0x4b)
    expect(zipBytes.byteLength).toBeGreaterThan(200)

    expect(errors).toEqual([])
  })
})

async function readWorkspaceBlueprint(page: Page) {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const blueprint: import('../src/v2/core/world.js').WorldDocumentV2 = JSON.parse(
    await dialog.getByLabel('格式化工程蓝图').innerText(),
  )
  await dialog.getByRole('button', { name: '关闭' }).click()
  return blueprint
}

test('generates a masked dungeon, filters the player delivery, and undoes a wilderness replacement', async ({ page }) => {
  const errors = trackErrors(page)
  await page.goto('./')
  await page.getByRole('button', { name: '参数生成地图' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '探索地城', exact: true }).click()
  await dialog.getByRole('spinbutton', { name: '种子' }).fill('42')
  await expect(dialog.getByRole('checkbox', { name: '生成秘密藏室' })).toBeChecked()
  await dialog.getByLabel('玩家图中的密室').selectOption('fog')
  await dialog.getByRole('button', { name: '生成并应用到画布' }).click()
  await expect(page.locator('.sw-canvas2d')).toBeVisible()

  const dungeon = await readWorkspaceBlueprint(page)
  const publicRooms = dungeon.rooms.filter(room => room.visibility === 'public')
  const publicProps = dungeon.props.filter(prop => prop.visibility === 'public')
  const privateRooms = dungeon.rooms.filter(room => room.visibility !== 'public')
  const privateProps = dungeon.props.filter(prop => prop.visibility !== 'public')
  const privateNotes = dungeon.notes.filter(note => note.visibility !== 'public')
  const secretDoors = dungeon.walls.flatMap(wall => wall.openings.filter(door => door.secret && !door.revealed))
  expect(publicRooms.length).toBeGreaterThan(0)
  expect(privateRooms).toHaveLength(1)
  expect(privateProps.length).toBeGreaterThan(0)
  expect(secretDoors.length).toBeGreaterThan(0)
  expect(privateNotes.length).toBeGreaterThan(0)
  const counts = page.locator('.sw-map-counts')
  const gmCounts = `房间 ${dungeon.rooms.length} · 物件 ${dungeon.props.length}`
  await expect(counts).toHaveText(gmCounts)

  const audience = page.getByRole('group', { name: '受众' })
  await audience.getByRole('button', { name: '玩家' }).click()
  await expect(counts).toHaveText(`房间 ${publicRooms.length} · 物件 ${publicProps.length}`)
  const playerTools = await openMoreTools(page)
  for (const name of ['蓝图 JSON', '生成地图', 'AI 地图助手']) {
    await expect(playerTools.getByRole('menuitem', { name, exact: true })).toHaveCount(0)
  }
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const exportDialog = page.getByRole('dialog', { name: '导出' })
  await exportDialog.getByRole('button', { name: '其他格式', exact: true }).click()
  await exportDialog.getByRole('combobox', { name: '格式', exact: true }).selectOption('bundle')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exportDialog.getByRole('button', { name: /导出 \.scene3d\.json/ }).click(),
  ])
  const json = await readFile((await download.path())!, 'utf8')
  const bundle: import('../src/v2/exporters/scene3d-exporter.js').Scene3DBundleV1 = JSON.parse(json)
  expect(bundle.audience).toBe('player')
  expect(bundle.privacyMasks.length).toBeGreaterThan(0)
  for (const [actual, expected] of [[bundle.rooms, publicRooms], [bundle.props, publicProps],
    [bundle.lights, dungeon.lights.filter(light => light.visibility === 'public')]] as const) {
    expect(actual.map(item => item.id).sort()).toEqual(expected.map(item => item.id).sort())
  }
  const secrets = [...privateRooms.flatMap(room => [room.id, room.name]), ...secretDoors.map(door => door.id),
    ...privateProps.map(prop => prop.id), ...privateNotes.flatMap(note => [note.id, note.text])]
  for (const secret of secrets) expect(json).not.toContain(JSON.stringify(secret))
  await dialog.getByRole('button', { name: '关闭' }).click()

  await audience.getByRole('button', { name: '主持人 GM' }).click()
  await expect(counts).toHaveText(gmCounts)
  await (await openMoreTools(page)).getByRole('menuitem', { name: '生成地图', exact: true }).click()
  await dialog.getByRole('button', { name: '林溪营地', exact: true }).click()
  await dialog.getByRole('spinbutton', { name: '种子' }).fill('42')
  await dialog.getByRole('button', { name: '生成并应用到画布' }).click()
  const camp = await readWorkspaceBlueprint(page)
  expect(camp.id).toBe(dungeon.id)
  expect(camp.paths.some(path => path.kind === 'bridge')).toBe(true)
  expect(camp.rooms.length).toBeLessThan(dungeon.rooms.length)
  await expect(counts).toHaveText(`房间 ${camp.rooms.length} · 物件 ${camp.props.length}`)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(counts).toHaveText(gmCounts)
  expect(await readWorkspaceBlueprint(page)).toEqual(dungeon)
  expect(errors).toEqual([])
})

test('applies one BYOK room, lantern and light patch, undoes it once, and opens keyboard help', async ({ page }) => {
  const errors = trackErrors(page)
  const positionMm = { x: 2000, y: 2000 }
  const plan = {
    mode: 'patch', summary: '已添加守夜室、提灯与暖光。', operations: [
      { type: 'addRoom', name: '守夜室', polygonMm: [
        { x: 1000, y: 1000 }, { x: 5000, y: 1000 }, { x: 5000, y: 5000 }, { x: 1000, y: 5000 },
      ] },
      { type: 'addProp', category: 'lantern', name: '守夜提灯', positionMm },
      { type: 'addLight', positionMm, color: '#ffb35c', radiusMm: 3000, intensity: 2 },
    ],
  } satisfies import('../src/v2/ai/protocol.js').AiPlanV2
  await page.route('https://api.openai.com/v1/chat/completions', route => route.fulfill({
    json: { choices: [{ message: { role: 'assistant', content: JSON.stringify(plan) } }] },
  }))
  await page.goto('./')
  await createBlankMap(page)
  const counts = page.locator('.sw-map-counts')
  await expect(counts).toHaveText('房间 0 · 物件 0')
  const blank = await readWorkspaceBlueprint(page)
  expect(blank.lights).toHaveLength(0)
  await (await openMoreTools(page)).getByRole('menuitem', { name: 'AI 地图助手', exact: true }).click()
  const ai = page.getByRole('dialog')
  await ai.getByLabel(/API Key/i).fill('test-key')
  await ai.getByPlaceholder(/^描述想新增的房间/).fill('添加守夜室、一盏提灯和暖光。')
  await ai.getByRole('button', { name: '发送并应用' }).click()
  await expect(ai).toContainText(plan.summary)
  await expect(ai).toContainText(/\+1\s*房间\s*·\s*\+1\s*物件\s*·\s*\+1\s*灯光\s*·\s*\+0\s*遮罩/)
  await expect(counts).toHaveText('房间 1 · 物件 1')
  await ai.getByRole('button', { name: '撤销本次 AI 修改' }).click()
  await expect(counts).toHaveText('房间 0 · 物件 0')
  await page.keyboard.press('Escape')
  expect(await readWorkspaceBlueprint(page)).toEqual(blank)
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled()

  await page.keyboard.press('Control+y')
  await expect(counts).toHaveText('房间 1 · 物件 1')
  const restored = await readWorkspaceBlueprint(page)
  expect(restored.rooms.map(room => room.name)).toEqual(['守夜室'])
  expect(restored.props.map(prop => prop.category)).toEqual(['lantern'])
  expect(restored.lights).toHaveLength(1)
  expect(restored.lights[0]).toMatchObject({ positionMm, color: '#ffb35c', radiusMm: 3000, intensity: 2 })
  await page.keyboard.press('Shift+Slash')
  const help = page.getByRole('dialog', { name: '快捷键与操作指南' })
  await expect(help).toBeVisible()
  await expect(help.getByText('撤销 / 重做', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(help).toBeHidden()
  expect(errors).toEqual([])
})

test('draws stairs and a ramp and toggles stacked 3D floors on a single toolbar row', async ({ page }) => {
  const errors = trackErrors(page)
  await page.goto('./')
  await createBlankMap(page)
  await chooseMapTool(page, '楼梯')
  const canvas = page.getByLabel('编辑战术地图')
  await canvas.click({ position: { x: 430, y: 320 } })
  await canvas.dblclick({ position: { x: 640, y: 370 } })
  const stairs = page.getByRole('region', { name: '所选楼梯' })
  await expect(stairs.getByLabel('起点高度 (m)')).toHaveValue('0')
  await expect(stairs.getByLabel('终点高度 (m)')).toHaveValue('1.2')
  await expect(stairs.getByLabel('扶手')).toBeChecked()
  const steps = stairs.getByLabel('台阶数')
  await expect(steps).toHaveValue('7')
  await steps.fill('9')
  await steps.press('Enter')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(steps).toHaveValue('7')
  await page.getByRole('button', { name: '重做', exact: true }).click()
  const first = await readWorkspaceBlueprint(page)
  expect(first.paths).toMatchObject([{ floorId: first.floors[0].id, kind: 'stairs', stepCount: 9, railing: true }])
  expect(first.paths[0].centerlineMm).toHaveLength(2)

  await page.getByRole('button', { name: '新增楼层' }).click()
  await expect(page.getByRole('button', { name: '2F', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await chooseMapTool(page, '地形')
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + 400, box.y + 340)
  await page.mouse.down()
  await page.mouse.move(box.x + 720, box.y + 460, { steps: 5 })
  await page.mouse.up()
  await chooseMapTool(page, '坡道')
  const newRamp = page.getByRole('region', { name: '新建坡道' })
  await newRamp.getByLabel('起点高度 (m)').fill('3')
  await newRamp.getByLabel('终点高度 (m)').fill('4.2')
  await newRamp.getByLabel('宽度 (m)').fill('1.875')
  await newRamp.getByLabel('扶手').uncheck()
  await canvas.click({ position: { x: 450, y: 400 } })
  await canvas.dblclick({ position: { x: 670, y: 400 } })
  const ramp = page.getByRole('region', { name: '所选坡道' })
  await expect(ramp).toBeVisible()
  await expect(ramp.getByLabel('台阶数')).toHaveCount(0)
  await ramp.getByLabel('材质').selectOption('wood-floor')
  const both = await readWorkspaceBlueprint(page)
  expect(both.paths).toHaveLength(2)
  expect(both.paths[1]).toMatchObject({ kind: 'ramp', floorId: both.floors[1].id, elevationMm: 3000, fromElevationMm: 3000,
    toElevationMm: 4200, widthMm: 1875, material: 'wood-floor', railing: false, visibility: 'public' })
  expect(both.paths[1]).not.toHaveProperty('stepCount')

  const toolbar = page.getByLabel('编辑器工具栏')
  const stack = page.getByRole('group', { name: '楼层组合' }).getByRole('button', { name: '叠层透视' })
  await expect(stack).toHaveCount(0)
  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()
  const canvas3D = page.locator('.sw-three-host canvas')
  await expect(canvas3D).toBeVisible({ timeout: threeReadyTimeout })
  await expect(stack).toHaveAttribute('aria-pressed', 'false')
  await stack.click()
  await expect(stack).toHaveAttribute('aria-pressed', 'true')
  await expect(canvas3D).toBeVisible()
  await expect(page.getByRole('group', { name: '屋顶视图' }).getByRole('button')).toHaveText(['带顶', '剖切', '分层'])
  for (const width of [1280, 1440, 1512]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => toolbar.evaluate(bar => {
      const bounds = bar.getBoundingClientRect()
      const centerY = bounds.top + bounds.height / 2
      const controls = Array.from(bar.querySelectorAll('button, input'), el => el.getBoundingClientRect())
      return { overflow: bar.scrollWidth - bar.clientWidth, insideViewport: bounds.left >= 0 && bounds.right <= window.innerWidth,
        singleRow: controls.every(rect => rect.top <= centerY && rect.bottom >= centerY) }
    }), { message: `Toolbar at ${width}px` }).toEqual({ overflow: 0, insideViewport: true, singleRow: true })
  }
  await toolbar.getByRole('button', { name: '玩家', exact: true }).click()
  await page.getByRole('button', { name: '1F', exact: true }).click()
  await expect(stack).toHaveAttribute('aria-pressed', 'true', { timeout: threeReadyTimeout })
  await expect(canvas3D).toBeVisible()
  const singleFloor = page.getByRole('group', { name: '楼层组合' }).getByRole('button', { name: '单层', exact: true })
  await singleFloor.click()
  await expect(singleFloor).toHaveAttribute('aria-pressed', 'true')
  await expect(stack).toHaveAttribute('aria-pressed', 'false')
  await expect(canvas3D).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('locks and hides a user layer, draws prop sightlines and stamps a room in another project', async ({ page }) => {
  const errors = trackErrors(page)
  await page.goto('./')
  const canvas = page.getByLabel('编辑战术地图')
  const counts = page.locator('.sw-map-counts')
  const drawer = page.locator('.sw-workspace')
  const tabs = page.locator('.sw-workspace')
  const layersTab = tabs.getByRole('button', { name: '图层', exact: true })
  const roomTemplates = page.getByRole('button', { name: '建筑拼装', exact: true })
  const library = drawer.getByRole('region', { name: '房间与布景模板库' })
  const drag = async (fromX: number, fromY: number, toX: number, toY: number) => {
    await canvas.hover({ position: { x: fromX, y: fromY } })
    await page.mouse.down()
    await canvas.hover({ position: { x: toX, y: toY } })
    await page.mouse.up()
  }
  const startProjectWithRoom = async () => {
    await createBlankMap(page)
    await expect(counts).toHaveText('房间 0 · 物件 0')
    await chooseMapTool(page, '房间')
    await drag(300, 250, 550, 410)
    await expect(counts).toHaveText('房间 1 · 物件 0')
  }
  await startProjectWithRoom()
  await chooseMapTool(page, '物件')
  await drawer.getByRole('button', { name: '木架长桌', exact: true }).click()
  await canvas.click({ position: { x: 460, y: 330 } })
  await chooseMapTool(page, '选择')
  const sightlines = drawer.getByText('VTT 视线遮挡线', { exact: true })
  await sightlines.click()
  await drawer.getByRole('button', { name: '一键默认遮挡线' }).click()
  await expect(drawer.getByText('已设 1 条遮挡线', { exact: true })).toBeVisible()
  await drawer.getByLabel('显示全图物件遮挡线').check()
  const draw = drawer.getByRole('button', { name: '手绘遮挡线' })
  await draw.click()
  await expect(draw).toHaveAttribute('aria-pressed', 'true')
  await drag(450, 325, 470, 338)
  await expect(drawer.getByText('已设 2 条遮挡线', { exact: true })).toBeVisible()

  await layersTab.click()
  await page.getByLabel('图层名称').fill('家具层')
  await page.getByRole('button', { name: '新建图层' }).click()
  await page.getByLabel('所属图层', { exact: true }).selectOption({ label: '家具层' })
  const layer = page.getByRole('list', { name: '用户图层' }).getByRole('listitem').filter({ hasText: '家具层' })
  await expect(layer).toContainText('本层 1 项')
  await layer.getByRole('button', { name: '锁定' }).click()
  await page.keyboard.press('Delete')
  await expect(counts).toHaveText('房间 1 · 物件 1')
  await tabs.getByRole('button', { name: '返回工具', exact: true }).click()
  const prop = page.getByRole('region', { name: '所选物件' })
  await expect(prop).toContainText('所属图层已锁定，无法编辑')
  await expect(prop.getByRole('button', { name: '删除' })).toBeDisabled()
  await expect(draw).toHaveAttribute('aria-pressed', 'false')
  await layersTab.click()
  await layer.getByRole('button', { name: '解锁' }).click()
  await layer.getByRole('button', { name: '隐藏' }).click()
  await expect(counts).toHaveText('房间 1 · 物件 0')
  await expect(layer).toContainText('本层 1 项')
  const audience = page.getByRole('group', { name: '受众' })
  await audience.getByRole('button', { name: '玩家' }).click()
  await expect(counts).toHaveText('房间 1 · 物件 1')
  await audience.getByRole('button', { name: '主持人 GM' }).click()
  await layer.getByRole('button', { name: '显示' }).click()

  await canvas.click({ position: { x: 350, y: 300 } })
  await page.getByRole('region', { name: '所选房间' }).getByRole('button', { name: '将此房间存为模板' }).click()
  await chooseMapTool(page, '房间')
  await roomTemplates.click()
  await expect(library.getByText('房间 1', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '首页' }).click()
  await startProjectWithRoom()
  await roomTemplates.click()
  await expect(library.getByText('房间 1', { exact: true })).toBeVisible()
  await library.getByLabel('盖章旋转').selectOption({ label: '90°' })
  await library.getByRole('button', { name: '盖章放入' }).click()
  await expect(counts).toHaveText('房间 2 · 物件 1')
  const stamped = await readWorkspaceBlueprint(page)
  expect(stamped.props[0]).toMatchObject({ rotationDeg: 90, roomId: stamped.rooms[1].id })
  expect(stamped.props[0].sightlineSegmentsMm).toHaveLength(2)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(counts).toHaveText('房间 1 · 物件 0')
  expect(errors).toEqual([])
})

test('switches creation themes and 3D quality, and docks the editor drawer on mobile and tablet', async ({ page }) => {
  test.slow()
  const expectNoWorldKitBridge = trackWorldKitBridge(page)
  const errors = trackErrors(page)
  page.on('dialog', async dialog => {
    errors.push(`${dialog.type()}: ${dialog.message()}`)
    await dialog.dismiss()
  })
  const scripts = new Set<string>()
  page.on('request', request => {
    if (request.resourceType() === 'script') scripts.add(new URL(request.url()).pathname)
  })
  const packRequests = () => [...scripts].flatMap(path => {
    const match = path.match(/\/packs\/([^/]+)\/index\.ts$|\/pack-(.+)-[\w-]{8}\.js$/)
    return match ? [match[1] ?? match[2]] : []
  })
  const requestedThree = () => [...scripts].some(path => /\/(?:render-three-|three\.module[.-]|three\.js$|v2\/render\/three\/)/.test(path))
  await page.addInitScript(() => localStorage.setItem('sceneweave-v2-render-profile', JSON.stringify({ preset: 'high', adaptiveFallback: false })))
  await page.goto('./')
  const canvas2D = page.locator('.sw-canvas2d')

  const checkExtensionsDrawer = async () => {
    const drawer = page.getByRole('complementary', { name: '工具设置' })
    const tabs = page.locator('.sw-workspace')
    await expect(page.getByRole('navigation', { name: '绘图工具' }).getByRole('button')).toHaveCount(8)
    for (const name of ['属性', '图层', '更多工具']) {
      await expect(tabs.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
    }
    const tools = await openMoreTools(page)
    const panel = (name: string) => tools.getByRole('menuitem', { name, exact: true })
    await expect(panel('场景')).toBeInViewport({ ratio: 1 })
    await expect(panel('扩展')).toBeInViewport({ ratio: 1 })
    await panel('扩展').click()
    await expect(drawer.getByRole('switch')).toHaveCount(5)
    expect(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  }

  await test.step('Desktop ThemePacks and 3D quality', async () => {
    await createBlankMap(page)
    await expect(canvas2D).toBeVisible()
    await chooseMapTool(page, '房间')
    const box = await canvas2D.boundingBox()
    if (!box) throw new Error('Expected a visible 2D canvas to draw the room')
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.35)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.58, { steps: 8 })
    await page.mouse.up()
    await expect(page.locator('.sw-map-counts')).toContainText('房间 1')

    await checkExtensionsDrawer()
    await (await openMoreTools(page)).getByRole('menuitem', { name: '场景', exact: true }).click()
    await expect(page.getByText('氛围与画面', { exact: true })).toBeVisible()
    await expect(page.getByText('保密与玩家所见', { exact: true })).toBeVisible()
    const theme = page.getByRole('combobox', { name: '地图主题' })
    const switchTheme = async (label: string) => {
      await theme.selectOption({ label })
      await page.getByRole('dialog', { name: `切换地图主题为「${label}」` })
        .getByRole('button', { name: '确认切换', exact: true }).click()
      await expect(theme.locator('option:checked')).toHaveText(label)
    }
    const themeNames = ['中世纪', '童话']
    await expect.poll(async () => (await theme.locator('option').allTextContents()).sort()).toEqual(themeNames.sort())
    await switchTheme('童话')
    expect(packRequests(), 'Theme packs requested by Home or 2D').toEqual([])
    expect(requestedThree(), 'Three.js requested by Home or 2D').toBe(false)
    await expectNoWorldKitBridge()
    await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()

    const canvas3D = page.locator('.sw-three-host canvas')
    const readMetrics = () => page.evaluate(() => window.__sceneweave3dMetrics?.())
    await expect(canvas3D).toBeVisible({ timeout: threeReadyTimeout })
    await expect.poll(async () => {
      const metrics = await readMetrics()
      if (!metrics) return false
      const { drawCalls, triangles, geometries, textures, quality } = metrics
      return quality === 'high' && [drawCalls, triangles, geometries, textures]
        .every(value => Number.isFinite(value) && value >= 0)
    }).toBe(true)

    await expect.poll(packRequests).toEqual(['fairytale-riverside'])
    expect(requestedThree()).toBe(true)
    const quality = page.getByRole('group', { name: '3D 画质档位' })
    await quality.getByRole('button', { name: '流畅模式' }).click()
    await expect.poll(async () => (await readMetrics())?.quality, { timeout: threeReadyTimeout }).toBe('balanced')
    for (const [id, label] of [['fantasy-medieval', '中世纪']]) {
      await switchTheme(label)
      await expect.poll(packRequests).toContain(id)
      await expect(page.locator('.sw-viewport-3d')).toHaveAttribute('data-preparing', 'false', { timeout: threeReadyTimeout })
      await expect(canvas3D).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)
    }
  })

  for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
    await test.step(`Editor drawer at ${viewport.width}×${viewport.height}`, async () => {
      await page.getByRole('button', { name: '首页', exact: true }).click()
      await page.setViewportSize(viewport)
      await createBlankMap(page)
      await expect(canvas2D).toBeVisible()

      const panel = page.getByRole('button', { name: '属性', exact: true })
      const drawer = page.getByRole('complementary', { name: '对象属性' })
      const horizontalOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      await expect(panel).toHaveAttribute('aria-expanded', 'false')
      await expect(drawer).toBeHidden()
      await expect.poll(horizontalOverflow).toBeLessThanOrEqual(0)

      await panel.click()
      await expect(panel).toHaveAttribute('aria-expanded', 'true')
      await expect(drawer).toBeVisible()
      await checkExtensionsDrawer()
      await expect(drawer).toBeHidden()
      const box = await page.getByRole('complementary', { name: '工具设置' }).boundingBox()
      if (!box) throw new Error('Expected a visible editor drawer')
      expect(box.y).toBeGreaterThan(viewport.height * 0.35)
      expect(box.width).toBeLessThanOrEqual(viewport.width)
      await expect.poll(horizontalOverflow).toBeLessThanOrEqual(0)
      await expect(canvas2D).toHaveCSS('touch-action', 'none')
      await expect(page.getByRole('alert')).toHaveCount(0)
    })
  }

  expect(errors).toEqual([])
})

test('sculpts outdoor terrain in one undo step and renders the landscape stage', async ({ page }) => {
  const errors = trackErrors(page)
  page.on('dialog', async dialog => {
    errors.push(`${dialog.type()}: ${dialog.message()}`)
    await dialog.dismiss()
  })
  await page.goto('./')
  await createBlankMap(page, 'outdoor')
  await chooseMapTool(page, '雕塑')
  const sculptTool = page.getByRole('button', { name: '工具：雕塑' })

  const sculpt = page.getByRole('region', { name: '地形起伏雕塑' })
  const level = sculpt.getByRole('button', { name: '全部整平' })
  await expect(level).toBeDisabled()
  await sculpt.getByRole('group', { name: '雕塑笔刷' }).getByRole('button', { name: '抬升' }).click()
  await expect(sculptTool).toHaveAttribute('aria-pressed', 'true')

  const canvas = page.getByLabel('编辑战术地图')
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Expected a visible 2D canvas')
  const strokeY = box.y + box.height * 0.52
  await page.mouse.move(box.x + box.width * 0.42, strokeY)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.58, strokeY, { steps: 8 })
  await page.mouse.up()

  const sculpted = (await readWorkspaceBlueprint(page)).floors[0].heightfield
  expect(sculpted).toBeDefined()
  expect(sculpted?.rleMm.some((value, index) => index % 2 === 1 && value > 0)).toBe(true)
  const toolbar = page.getByLabel('编辑器工具栏')
  await toolbar.getByRole('button', { name: '撤销', exact: true }).click()
  expect((await readWorkspaceBlueprint(page)).floors[0].heightfield).toBeUndefined()
  await toolbar.getByRole('button', { name: '重做', exact: true }).click()
  expect((await readWorkspaceBlueprint(page)).floors[0].heightfield).toEqual(sculpted)

  const landscape = page.getByRole('group', { name: '3D 舞台边缘' }).getByRole('button', { name: '无限远景山丘' })
  await page.getByText('3D 舞台边缘', { exact: true }).click()
  await landscape.click()
  await expect(landscape).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0),
    { timeout: threeReadyTimeout }).toBeGreaterThan(0)
  await expect(page.locator('.sw-three-host canvas')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)

  for (const width of [1280, 1440, 1512]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => toolbar.evaluate(bar => {
      const bounds = bar.getBoundingClientRect()
      const centerY = bounds.top + bounds.height / 2
      const controls = Array.from(bar.querySelectorAll('button, input'), el => el.getBoundingClientRect())
      return { overflow: bar.scrollWidth - bar.clientWidth, insideViewport: bounds.left >= 0 && bounds.right <= window.innerWidth,
        singleRow: controls.every(rect => rect.top <= centerY && rect.bottom >= centerY) }
    }), { message: `Toolbar layout at ${width}px` }).toEqual({ overflow: 0, insideViewport: true, singleRow: true })
  }

  await level.click()
  const leveled = await readWorkspaceBlueprint(page)
  expect(leveled.floors[0].heightfield).toBeUndefined()
  expect(leveled.environment.stageMode).toBe('landscape')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('wires all five Wave H extensions and keeps Home and 2D free of 3D downloads', async ({ page }) => {
  const expectNoWorldKitBridge = trackWorldKitBridge(page)
  const extensionScripts = trackExtensionScripts(page)
  const errors = trackErrors(page)
  page.on('dialog', async dialog => {
    errors.push(dialog.type() + ': ' + dialog.message())
    await dialog.dismiss()
  })
  const sceneScripts = new Set<string>()
  page.on('request', request => {
    if (request.resourceType() !== 'script') return
    const pathname = new URL(request.url()).pathname
    if (threeScript.test(pathname) || themePackScript.test(pathname)) sceneScripts.add(pathname)
  })

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('./')
  await expect(page.getByRole('heading', { name: '地图工坊' })).toBeVisible()
  expect([...sceneScripts], 'Home scene scripts').toEqual([])
  expect([...extensionScripts], 'Home extension scripts').toEqual([])

  await createBlankMap(page)
  const canvas = page.getByLabel('编辑战术地图')
  await expect(canvas).toBeVisible()
  expect([...extensionScripts], 'Blank 2D extension scripts').toEqual([])
  expect([...sceneScripts], 'Blank 2D scene scripts').toEqual([])
  await chooseMapTool(page, '房间')
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Expected a visible 2D canvas')
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.35)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.58, { steps: 8 })
  await page.mouse.up()
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')

  const drawer = page.getByRole('complementary', { name: '工具设置' })
  const extensions = async () => (await openMoreTools(page)).getByRole('menuitem', { name: '扩展', exact: true })
  await (await extensions()).click()
  await expect(drawer.getByRole('switch')).toHaveCount(5)
  for (const name of ['WorldKit 玩法', '天象与动态物件', '地表材质', '漫游与战争迷雾', '导演分镜（WorldKit-Director v1）']) {
    const toggle = drawer.getByRole('switch', { name, exact: true })
    await expect(toggle).toBeVisible()
    await expect(toggle).toBeEnabled()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
  }
  await expect(drawer.getByRole('button', { name: '添加传送门' })).toBeVisible()
  await expect(drawer.getByRole('button', { name: '环绕开场' })).toBeVisible()
  expect(requestedExtensionPart(extensionScripts, 'worldkit-gameplay', 'panel')).toBe(true)
  expect(requestedExtensionPart(extensionScripts, 'director', 'panel')).toBe(true)
  expect(requestedExtensionPart(extensionScripts, 'worldkit-gameplay', 'overlay2d')).toBe(false)
  expect(requestedExtensionPart(extensionScripts, 'atmosphere-plus', 'panel')).toBe(false)
  await drawer.getByRole('button', { name: '添加传送门' }).click()
  await expect(drawer.getByRole('textbox', { name: '传送门名称' })).toHaveValue('新传送门')
  await expect.poll(() => requestedExtensionPart(extensionScripts, 'worldkit-gameplay', 'overlay2d')).toBe(true)
  const colliders = drawer.getByRole('checkbox', { name: '显示 3D 碰撞盒线框' })
  await colliders.check()
  await expect(colliders).toBeChecked()
  await drawer.getByRole('button', { name: '环绕开场' }).click()
  await expect(drawer.getByRole('button', { name: '导出 Director JSON' })).toBeVisible()

  await chooseMapTool(page, '物件')
  await expect(drawer.getByText('物件动态与动画', { exact: true })).toHaveCount(0)
  expect(requestedExtensionPart(extensionScripts, 'atmosphere-plus', 'panel')).toBe(false)
  await canvas.click({ position: { x: box.width * 0.46, y: box.height * 0.46 } })
  await expect(page.getByRole('region', { name: '所选物件' })).toBeVisible()
  await page.getByText('高级属性', { exact: true }).click()
  await expect(page.getByText('物件动态与动画', { exact: true })).toBeVisible()
  expect(requestedExtensionPart(extensionScripts, 'atmosphere-plus', 'panel')).toBe(true)
  expect([...sceneScripts], 'Scene scripts after selecting a prop in 2D').toEqual([])

  expect(requestedExtensionPart(extensionScripts, 'surface-materials', 'panel')).toBe(false)
  await (await openMoreTools(page)).getByRole('menuitem', { name: '场景', exact: true }).click()
  const sky = drawer.getByRole('combobox', { name: '天空效果' })
  await sky.selectOption({ label: '极光' })
  await expect(sky).toHaveValue('aurora')
  const grass = drawer.getByRole('combobox', { name: '草坡地表预设' })
  await grass.selectOption({ label: '凛冬积雪' })
  await expect(grass).toHaveValue('snow')
  expect(requestedExtensionPart(extensionScripts, 'surface-materials', 'panel')).toBe(true)
  expect([...extensionScripts].filter(path => path.includes('layer3d')), 'Extension layers in 2D').toEqual([])
  expect([...sceneScripts], 'Home and 2D scene scripts before switching to 3D').toEqual([])
  await expectNoWorldKitBridge()

  const toolbar = page.getByLabel('编辑器工具栏')
  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0)).toBeGreaterThan(0)
  expect([...sceneScripts].some(url => threeScript.test(url))).toBe(true)
  expect([...sceneScripts].some(url => themePackScript.test(url))).toBe(true)
  const activeLayers = ['worldkit-gameplay', 'atmosphere-plus', 'surface-materials', 'director']
  await expect.poll(() => activeLayers.filter(id => requestedExtensionPart(extensionScripts, id, 'layer3d'))).toEqual(activeLayers)
  expect(requestedExtensionPart(extensionScripts, 'walkthrough', 'layer3d')).toBe(false)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('loads the atmosphere panel on demand and retries a failed panel request', async ({ page }) => {
  const panelChunk = (url: URL) => /\/(?:assets\/ext-atmosphere-plus-panel-|v2\/extensions\/atmosphere-plus\/panel\.tsx)/.test(url.pathname)
  const extensionScripts = trackExtensionScripts(page)
  const sceneScripts: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (threeScript.test(path)) sceneScripts.push(path)
  })
  let failRequest!: () => void
  const finish = new Promise<void>(resolve => { failRequest = resolve })
  await page.route(panelChunk, async route => { await finish; await route.abort() })
  await page.goto('./')
  await createBlankMap(page)
  const drawer = page.getByRole('complementary', { name: '工具设置' })
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  expect([...extensionScripts]).toEqual([])
  try {
    await (await openMoreTools(page)).getByRole('menuitem', { name: '场景', exact: true }).click()
    await expect(drawer.getByText('正在加载扩展面板…', { exact: true }).first()).toBeVisible()
    await expect.poll(() => requestedExtensionPart(extensionScripts, 'atmosphere-plus', 'panel')).toBe(true)
  } finally { failRequest() }
  const failure = drawer.getByRole('alert').filter({ hasText: '扩展面板加载失败' })
  await expect(failure).toBeVisible()
  await page.unroute(panelChunk)
  await failure.getByRole('button', { name: '重试', exact: true }).click()
  await expect(drawer.getByRole('combobox', { name: '天空效果' })).toBeVisible()
  await expect(drawer.getByRole('combobox', { name: '草坡地表预设' })).toBeVisible()
  expect([...extensionScripts].filter(path => path.includes('layer3d')
    || (!path.includes('atmosphere-plus') && !path.includes('surface-materials')))).toEqual([])
  expect(sceneScripts).toEqual([])
})

test('toggles the 3D walkthrough and keeps its controls within desktop and mobile layouts', async ({ page }) => {
  // Software WebGL on CI makes pointer actions and viewport resizes wait on several slow frames.
  test.setTimeout(120_000)
  const errors = trackErrors(page)
  const extensionScripts = trackExtensionScripts(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('./')
  await createBlankMap(page)
  const toolbar = page.getByLabel('编辑器工具栏')
  const drawer = page.getByRole('complementary', { name: '工具设置' })
  const extensions = async () => (await openMoreTools(page)).getByRole('menuitem', { name: '扩展', exact: true })

  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0),
    { timeout: threeReadyTimeout }).toBeGreaterThan(0)

  const capsule = page.locator('.sw-viewport3d-extensions')
  const firstPerson = capsule.getByRole('button', { name: '1P 漫游', exact: true })
  const fog = capsule.getByRole('button', { name: '3D 迷雾', exact: true })
  const freeCamera = capsule.getByRole('button', { name: '自由', exact: true })
  await expect(capsule).toBeVisible()
  await expect(capsule).toHaveCSS('pointer-events', 'none')
  await expect(firstPerson).toHaveCSS('pointer-events', 'auto')
  expect(await capsule.evaluate(bar => {
    const { left, top, width } = bar.getBoundingClientRect()
    return document.elementFromPoint(left + width / 2, top + 2)?.matches('.sw-three-host canvas')
  })).toBe(true)
  expect(requestedExtensionPart(extensionScripts, 'walkthrough', 'panel')).toBe(true)
  expect([...extensionScripts].filter(path => !path.includes('walkthrough')), 'Other extensions in a blank 3D viewport').toEqual([])
  expect(requestedExtensionPart(extensionScripts, 'walkthrough', 'layer3d')).toBe(false)

  const audience = toolbar.getByRole('group', { name: '受众' })
  await audience.getByRole('button', { name: '玩家', exact: true }).click()
  await firstPerson.click()
  await expect(firstPerson).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => requestedExtensionPart(extensionScripts, 'walkthrough', 'layer3d')).toBe(true)
  await fog.click()
  await expect(fog).toHaveAttribute('aria-pressed', 'true')
  await audience.getByRole('button', { name: '主持人 GM', exact: true }).click()
  await firstPerson.click()
  await expect(firstPerson).toHaveAttribute('aria-pressed', 'true')
  await fog.click()
  await expect(fog).toHaveAttribute('aria-pressed', 'true')
  await freeCamera.click()
  await expect(freeCamera).toHaveAttribute('aria-pressed', 'true')

  await (await extensions()).click()
  const walkthrough = drawer.getByRole('switch', { name: '漫游与战争迷雾', exact: true })
  await walkthrough.click()
  await expect(walkthrough).toHaveAttribute('aria-checked', 'false')
  await expect(capsule).toBeHidden()
  await walkthrough.click()
  await expect(walkthrough).toHaveAttribute('aria-checked', 'true')
  await expect(fog).toHaveAttribute('aria-pressed', 'true')

  for (const width of [1280, 1440, 1512]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => toolbar.evaluate(bar => {
      const bounds = bar.getBoundingClientRect()
      const centerY = bounds.top + bounds.height / 2
      const controls = Array.from(bar.querySelectorAll('button, input'), control => control.getBoundingClientRect())
      return {
        overflow: bar.scrollWidth - bar.clientWidth,
        insideViewport: bounds.left >= 0 && bounds.right <= window.innerWidth,
        singleRow: controls.every(rect => rect.top <= centerY && rect.bottom >= centerY),
      }
    }), { message: 'Toolbar layout at ' + width + 'px' }).toEqual({ overflow: 0, insideViewport: true, singleRow: true })
  }

  for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
    await page.setViewportSize(viewport)
    await expect.poll(() => capsule.evaluate(bar => {
      const bounds = bar.getBoundingClientRect()
      const pane = bar.parentElement!.getBoundingClientRect()
      const controls = Array.from(bar.querySelectorAll('button, input'), control => control.getBoundingClientRect())
      return {
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        capsuleFits: bounds.left >= pane.left && bounds.right <= pane.right
          && controls.every(rect => rect.left >= bounds.left && rect.right <= bounds.right),
      }
    }), { message: 'Capsule layout at ' + viewport.width + 'px' }).toEqual({ pageOverflow: 0, capsuleFits: true })
  }

  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('draws polygon rooms, freehand water, reshapes via vertex handles, and scatters props in one undo step', async ({ page }) => {
  test.slow()
  const expectNoWorldKitBridge = trackWorldKitBridge(page)
  const extensionScripts = trackExtensionScripts(page)
  const errors = trackErrors(page)
  page.on('dialog', async dialog => {
    errors.push(`${dialog.type()}: ${dialog.message()}`)
    await dialog.dismiss()
  })
  const sceneScripts = new Set<string>()
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.resourceType() === 'script'
      && (threeScript.test(path) || themePackScript.test(path) || path.includes('/v2/bridges/worldkit/'))) {
      sceneScripts.add(path)
    }
  })
  await page.goto('./')
  await expect(page.getByRole('button', { name: '新建地图', exact: true })).toBeVisible()
  expect([...sceneScripts], 'Home scene scripts').toEqual([])
  await createBlankMap(page)

  const canvas = page.getByLabel('编辑战术地图')
  const rail = page.getByRole('navigation', { name: '绘图工具' })
  const options = page.getByRole('complementary', { name: '画布快捷属性' })
  const shape = options.getByRole('group', { name: '绘制形状' })
  const toolbar = page.getByLabel('编辑器工具栏')
  const undo = toolbar.getByRole('button', { name: '撤销', exact: true })
  await expect(canvas).toBeVisible()
  await expect(rail).toBeVisible()
  await expect(rail.getByRole('button')).toHaveCount(8)
  await expect(options).toBeVisible()
  expect([...extensionScripts], 'Blank 2D extension scripts').toEqual([])
  expect([...sceneScripts], 'Blank 2D scene scripts').toEqual([])
  const blank = await readWorkspaceBlueprint(page)
  const bounds = blank.floors[0].boundsMm
  await chooseMapTool(page, '房间')
  const snap = options.getByRole('button', { name: '吸附设置' })
  await snap.click()
  await expect(page.getByRole('group', { name: '吸附选项' }).getByLabel('网格吸附')).toHaveValue('250')
  await snap.click()
  await shape.getByRole('button', { name: '多边形', exact: true }).click()
  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Expected a visible 2D canvas')
  // fitToView centers the floor and reserves up to 28 CSS pixels on each side.
  const padding = Math.min(28, box.width * 0.12, box.height * 0.12)
  const pxPerMm = Math.min((box.width - 2 * padding) / bounds.width, (box.height - 2 * padding) / bounds.height)
  type Point = { x: number; y: number }
  const screen = (p: Point) => ({
    x: box.x + box.width / 2 + (p.x - bounds.x - bounds.width / 2) * pxPerMm,
    y: box.y + box.height / 2 + (p.y - bounds.y - bounds.height / 2) * pxPerMm,
  })
  async function stroke(points: Point[]) {
    const [start, ...rest] = points.map(screen)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    for (const p of rest) await page.mouse.move(p.x, p.y, { steps: 8 })
    await page.mouse.up()
  }
  const vertices = [{ x: 3000, y: 4000 }, { x: 6000, y: 3500 }, { x: 7500, y: 5000 },
    { x: 7000, y: 7000 }, { x: 3500, y: 6500 }]
  for (const vertex of vertices) {
    const p = screen(vertex)
    await page.mouse.click(p.x, p.y)
  }
  await canvas.press('Enter')
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
  const [room] = (await readWorkspaceBlueprint(page)).rooms
  expect(room.name).toBe('房间 1')
  expect(room.polygonMm).toHaveLength(vertices.length)
  expect(room.polygonMm).toEqual(expect.arrayContaining(vertices))

  await chooseMapTool(page, '水域')
  await shape.getByRole('button', { name: '手绘', exact: true }).click()
  const lake = [{ x: 9500, y: 6500 }, { x: 11000, y: 5750 }, { x: 12000, y: 6500 },
    { x: 11750, y: 8000 }, { x: 10000, y: 8250 }]
  await stroke([...lake, lake[0]])
  const water = (await readWorkspaceBlueprint(page)).terrainAreas.filter(area => area.kind === 'water')
  expect(water).toHaveLength(1)
  expect(water[0].polygonMm.length).toBeGreaterThan(lake.length)

  await chooseMapTool(page, '选择')
  const inside = screen({ x: 5000, y: 5000 })
  await page.mouse.click(inside.x, inside.y)
  const moved = { x: 2500, y: 3000 }
  await stroke([vertices[0], moved])
  const reshaped = (await readWorkspaceBlueprint(page)).rooms
  expect(reshaped).toMatchObject([{ id: room.id, polygonMm: room.polygonMm.map(p =>
    p.x === vertices[0].x && p.y === vertices[0].y ? moved : p) }])
  await undo.click()
  expect((await readWorkspaceBlueprint(page)).rooms).toEqual([room])

  // This mask corner lies inside the public room and is absent from the clipped view.
  await canvas.press('m')
  await shape.getByRole('button', { name: '矩形' }).click()
  const corner = { x: 5000, y: 5000 }
  await stroke([{ x: 2000, y: 3000 }, corner])
  const [mask] = (await readWorkspaceBlueprint(page)).privacyMasks
  expect(mask.polygonMm).toContainEqual(corner)
  await canvas.press('v')
  const newCorner = { x: 5500, y: 5250 }
  await stroke([corner, newCorner])
  expect((await readWorkspaceBlueprint(page)).privacyMasks).toEqual([{ ...mask,
    polygonMm: mask.polygonMm.map(p => p.x === corner.x && p.y === corner.y ? newCorner : p) }])
  await undo.click()
  expect((await readWorkspaceBlueprint(page)).privacyMasks).toEqual([mask])

  await chooseMapTool(page, '撒点')
  await stroke([{ x: 3500, y: 10000 }, { x: 7500, y: 11000 }, { x: 11500, y: 10500 }])
  const scattered = (await readWorkspaceBlueprint(page)).props
  expect(scattered.length).toBeGreaterThanOrEqual(2)
  await undo.click()
  expect((await readWorkspaceBlueprint(page)).props).toEqual([])
  await toolbar.getByRole('button', { name: '重做', exact: true }).click()
  expect((await readWorkspaceBlueprint(page)).props).toEqual(scattered)
  expect([...sceneScripts], 'Scene scripts before switching to 3D').toEqual([])
  await expectNoWorldKitBridge()

  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()
  await expect(page.locator('.sw-three-host canvas')).toBeVisible({ timeout: threeReadyTimeout })
  await expect(rail).toBeVisible()
  await expect(page.getByRole('combobox', { name: '3D 工具' })).toBeVisible()
  await expect(shape).toBeHidden()
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0)).toBeGreaterThan(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '2D 平面' }).click()
  await toolbar.getByRole('button', { name: '玩家', exact: true }).click()
  await expect(rail).toBeHidden()
  await expect(options).toHaveText('玩家视图 · 只读')
  await toolbar.getByRole('button', { name: '主持人 GM', exact: true }).click()
  await expect(rail).toBeVisible()
  for (const viewport of [{ width: 1280, height: 900 }, { width: 820, height: 1180 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    await expect(canvas).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      { message: `Page overflow at ${viewport.width}px` }).toBeLessThanOrEqual(0)
    if (viewport.width === 1280) {
      await expect.poll(() => toolbar.evaluate(bar => {
        const rect = bar.getBoundingClientRect()
        const centerY = rect.top + rect.height / 2
        const controls = Array.from(bar.querySelectorAll('button, input'), el => el.getBoundingClientRect())
        return { overflow: bar.scrollWidth - bar.clientWidth, singleRow: controls.every(r => r.top <= centerY && r.bottom >= centerY) }
      })).toEqual({ overflow: 0, singleRow: true })
    }
  }
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})
