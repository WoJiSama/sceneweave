import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

function trackErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
  })
  return errors
}

test.describe('Sceneweave Unified 2D+3D Studio v1', () => {
  test('renders home gallery with 4 showcases and zero overflow', async ({ page }) => {
    const errors = trackErrors(page)
    await page.goto('./')
    await expect(page.getByRole('heading', { name: '织境 · Sceneweave' })).toBeVisible()

    const cards = page.locator('.sw-showcase-card')
    await expect(cards).toHaveCount(4)
    for (const title of ['余烬酒馆与旅舍', '溪岸巡林补给站', '旧墓库', '冷媒转运枢纽']) {
      await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible()
    }

    // Verify all 4 eager showcase PNGs decoded cleanly.
    await expect.poll(async () => page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.sw-showcase-image'))
      return imgs.length === 4 && imgs.every(img => img.complete && img.naturalWidth > 0)
    })).toBe(true)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  })

  test('switches 2D, docked split view, 3D roof modes, and cyberpunk ThemePack', async ({ page }) => {
    const errors = trackErrors(page)
    await page.goto('./')

    await page.locator('[data-showcase="fantasy"]').click()
    await expect(page.locator('.sw-canvas2d')).toBeVisible()
    await expect(page.locator('.sw-map-counts')).toContainText('房间')

    // Switch to docked split view and ensure inspector drawer does not overlap the 3D pane.
    await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '联动分屏' }).click()
    await expect(page.locator('.sw-viewport-2d')).toBeVisible()
    await expect(page.locator('.sw-viewport-3d')).toBeVisible()

    const layout = await page.evaluate(() => {
      const pane3d = document.querySelector('.sw-viewport-3d')?.getBoundingClientRect()
      const drawer = document.querySelector('.sw-drawer')?.getBoundingClientRect()
      return pane3d && drawer ? { paneRight: Math.round(pane3d.right), drawerLeft: Math.round(drawer.left) } : null
    })
    expect(layout).not.toBeNull()
    expect(layout!.paneRight).toBeLessThanOrEqual(layout!.drawerLeft + 2)

    // Toggle roof modes in 3D view.
    const roofGroup = page.getByRole('group', { name: '屋顶视图' })
    await expect(roofGroup).toBeVisible()
    for (const label of ['带顶', '剖切', '分层']) {
      await roofGroup.getByRole('button', { name: label }).click()
      await expect(roofGroup.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true')
    }

    // Switch to pure 3D mode.
    await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()
    await expect(page.locator('.sw-viewport-2d')).toHaveCount(0)
    await expect(page.locator('.sw-viewport-3d')).toBeVisible()

    // Return home and verify independent cyberpunk ThemePack showcase loads cleanly.
    await page.getByRole('button', { name: '首页' }).click()
    await page.locator('[data-showcase="cyberpunk-hub"]').click()
    await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('冷媒转运枢纽')
    await expect(page.locator('.sw-canvas2d')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('draws a room, supports undo/redo, and persists project in IndexedDB across reload', async ({ page }) => {
    const errors = trackErrors(page)
    await page.goto('./')

    await page.getByRole('button', { name: /新建室内建筑/ }).click()
    await expect(page.locator('.sw-canvas2d')).toBeVisible()
    await expect(page.locator('.sw-map-counts')).toContainText('房间 0')

    // Draw a room on the 2D canvas.
    await page.getByRole('button', { name: '画房间（自动共墙）' }).click()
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

    await page.locator('[data-showcase="ruins"]').click()
    await expect(page.locator('.sw-canvas2d')).toBeVisible()
    const gmCounts = await page.locator('.sw-map-counts').textContent()

    // Switch to player audience and check zero-leakage filtering & UI badge.
    await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '联动分屏' }).click()
    await page.getByRole('group', { name: '受众' }).getByRole('button', { name: '玩家' }).click()
    await expect(page.locator('.sw-viewport-2d .sw-pane-label')).toHaveText('2D 玩家视图')
    await expect(page.locator('.sw-player-name')).toHaveText('玩家地图')
    await expect(page.getByRole('button', { name: '蓝图' })).toBeDisabled()
    const playerCounts = await page.locator('.sw-map-counts').textContent()
    expect(playerCounts).not.toEqual(gmCounts)

    // Open export modal and verify all delivery formats + real downloads.
    await page.getByRole('button', { name: '导出' }).click()
    await expect(page.getByRole('dialog', { name: '导出场景' })).toBeVisible()

    for (const label of ['导出 \\.dd2vtt', '导出 3D PNG', '导出 \\.glb', '导出 \\.scene3d\\.json', '下载 \\.echois\\.json', '完整可编辑工程包']) {
      await expect(page.getByRole('button', { name: new RegExp(label) })).toBeVisible()
    }

    const [echoisDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /下载 \.echois\.json/ }).click(),
    ])
    expect(echoisDownload.suggestedFilename()).toMatch(/\.echois\.json$/)
    const echoisPath = await echoisDownload.path()
    expect(echoisPath).not.toBeNull()
    const echoisJson = JSON.parse(await readFile(echoisPath!, 'utf8'))
    expect(echoisJson).toBeTruthy()

    const [zipDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /完整可编辑工程包/ }).click(),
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
  await page.getByRole('button', { name: '蓝图', exact: true }).click()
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
  await expect(dialog.getByRole('checkbox', { name: '生成带遮罩的秘密藏室' })).toBeChecked()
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
  for (const name of ['蓝图', '生成', 'AI 地图助手']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeDisabled()
  }
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: /导出 \.scene3d\.json/ }).click(),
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
  await page.getByRole('button', { name: '生成', exact: true }).click()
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
  await page.getByRole('button', { name: /新建室内建筑/ }).click()
  const counts = page.locator('.sw-map-counts')
  await expect(counts).toHaveText('房间 0 · 物件 0')
  const blank = await readWorkspaceBlueprint(page)
  expect(blank.lights).toHaveLength(0)
  await page.getByRole('button', { name: 'AI 地图助手' }).click()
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
