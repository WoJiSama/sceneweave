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
