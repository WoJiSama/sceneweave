import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import { chooseMapTool, createBlankMap } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const saved = (page: Page) => page.getByText('已存此浏览器', { exact: true })
const title = (page: Page) => page.getByRole('textbox', { name: '工程名称', exact: true })

async function rename(page: Page, name: string) {
  await title(page).fill(name)
  await title(page).press('Enter')
}

async function fitTouchPlan(page: Page) {
  await button(page, '展开视口控制').tap()
  await button(page, '适应画布').tap()
  await button(page, '收起视口控制').tap()
}

test('keeps the next room default separate and applies it to the selected room explicitly', async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page)
  await button(page, '侧栏').click()
  await chooseMapTool(page, '房间')
  const canvas = page.getByLabel('编辑战术地图')
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * .3, box.y + box.height * .32)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .55, box.y + box.height * .6, { steps: 8 })
  await page.mouse.up()

  const defaults = page.getByLabel('下一间房默认可见性')
  const current = page.getByRole('region', { name: '所选房间' }).getByLabel('本房间可见性')
  const secret = page.getByText('所选秘密房间', { exact: true })
  await expect(current).toHaveValue('public')
  await defaults.selectOption('gm')
  await expect(current).toHaveValue('public')
  await expect(secret).toHaveCount(0)
  await button(page, '同时应用到所选房间').click()
  await expect(current).toHaveValue('gm')
  await expect(secret).toBeInViewport({ ratio: 1 })
  await button(page, '撤销').click()
  await expect(current).toHaveValue('public')
  await expect(defaults).toHaveValue('gm')
  await button(page, '重做').click()
  await expect(current).toHaveValue('gm')

  const toolbar = page.getByLabel('编辑器工具栏', { exact: true })
  await toolbar.getByRole('button', { name: '导出' }).click()
  const preview = page.getByRole('dialog', { name: '导出' })
  await expect(preview.getByAltText('玩家版地图')).toBeVisible()
  await expect(preview.getByRole('link', { name: '保存 PNG' })).toHaveAttribute('download', /^sceneweave-player-[0-9a-f]{12}-2d\.png$/)
  await preview.getByRole('button', { name: '关闭' }).click()
  await button(page, '玩家').click()
  await expect(secret).toHaveCount(0)
  await expect(page.locator('.sw-map-counts')).toContainText('房间 0')
})

test('a stale tab can download its current work and preserve both project copies', async ({ page, context, baseURL }) => {
  await page.goto('./')
  await createBlankMap(page)
  await rename(page, '保存冲突演练')
  await expect(saved(page)).toBeVisible()
  await expect(button(page, '备份工程')).toBeVisible()

  const second = await context.newPage()
  await second.goto(baseURL!)
  const original = second.getByRole('listitem').filter({ has: second.getByRole('heading', { name: '保存冲突演练', exact: true }) })
  await original.getByRole('button', { name: '继续编辑', exact: true }).click()
  // The second tab must read the original revision before the first tab saves again.
  await expect(title(second)).toHaveValue('保存冲突演练')
  await rename(page, '原稿的编辑')
  await expect(saved(page)).toBeVisible()
  await rename(second, '旧页的编辑')

  const conflict = second.getByRole('alert').filter({ hasText: '保存冲突' })
  await expect(conflict).toBeVisible()
  await button(second, '玩家').click()
  await expect(button(second, '备份工程')).toHaveCount(0)
  await expect(button(second, '下载当前工程')).toHaveCount(0)
  await button(second, '主持人 GM').click()
  const [download] = await Promise.all([
    second.waitForEvent('download'), conflict.getByRole('button', { name: '下载当前工程', exact: true }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.sceneweave2\.zip$/)
  const files = unzipSync(await readFile(await download.path()))
  const backup = JSON.parse(strFromU8(files['world.json'])) as { id: string; name: string }
  expect(backup.name).toBe('旧页的编辑')

  await conflict.getByRole('button', { name: '另存为副本', exact: true }).click()
  await expect(title(second)).toHaveValue('旧页的编辑 · 副本')
  await expect(saved(second)).toBeVisible()
  await expect(conflict).toHaveCount(0)
  await rename(second, '恢复副本继续编辑')
  await expect(saved(second)).toBeVisible()
  const [copyDownload] = await Promise.all([second.waitForEvent('download'), button(second, '备份工程').click()])
  const copyFiles = unzipSync(await readFile(await copyDownload.path()))
  const copyBackup = JSON.parse(strFromU8(copyFiles['world.json'])) as typeof backup
  expect(copyBackup.id).not.toBe(backup.id)
  expect(copyBackup.name).toBe('恢复副本继续编辑')

  const library = await context.newPage()
  await library.goto(baseURL!)
  const current = library.getByRole('listitem').filter({ has: library.getByRole('heading', { name: '原稿的编辑', exact: true }) })
  const copy = library.getByRole('listitem').filter({ has: library.getByRole('heading', { name: '恢复副本继续编辑', exact: true }) })
  await expect(current).toHaveCount(1)
  await expect(copy).toHaveCount(1)
  await copy.getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(title(library)).toHaveValue('恢复副本继续编辑')
})

test('a stale tab can cancel discarding and then return to the latest saved project', async ({ page, context, baseURL }) => {
  await page.goto('./')
  await createBlankMap(page)
  await rename(page, '双页工程')
  await expect(saved(page)).toBeVisible()

  const second = await context.newPage()
  await second.goto(baseURL!)
  await button(second, '继续编辑').click()
  await expect(title(second)).toHaveValue('双页工程')
  await rename(page, '另一页已保存的编辑')
  await expect(saved(page)).toBeVisible()
  await rename(second, '准备放弃的编辑')
  const conflict = second.getByRole('alert').filter({ hasText: '保存冲突' })
  const exit = conflict.getByRole('button', { name: '返回首页', exact: true })
  await expect(exit).toBeVisible()

  second.once('dialog', dialog => dialog.dismiss())
  await exit.click()
  await expect(title(second)).toHaveValue('准备放弃的编辑')
  second.once('dialog', dialog => dialog.accept())
  await exit.click()
  await expect(second.getByRole('region', { name: '本地工程库' }).getByRole('listitem')).toHaveCount(1)
  await button(second, '继续编辑').click()
  await expect(title(second)).toHaveValue('另一页已保存的编辑')
})

test.describe('touch map editing', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('holds the reference image temporarily and keeps wall and stamp targets fixed between tools', async ({ page, context }) => {
    await page.goto('./')
    await button(page, '新建地图').tap()
    await button(page, '描示范底图').tap()
    const canvas = page.getByLabel('编辑战术地图')
    const guide = page.getByRole('region', { name: '河畔旅店制图练习' })
    const drawer = page.getByRole('complementary', { name: '工具设置' })
    const panel = button(page, '属性')
    const peek = button(page, '按住叠看底图')
    await fitTouchPlan(page)
    const frame = (await canvas.boundingBox())!
    const drawerFrame = (await drawer.boundingBox())!
    const margin = Math.min(28, frame.width * .12, frame.height * .12)
    const scale = Math.min((frame.width - 2 * margin) / 12, (frame.height - 2 * margin) / 8)
    const tap = (x: number, y: number) => page.touchscreen.tap(
      frame.x + frame.width / 2 + (x - 6) * scale, frame.y + frame.height / 2 + (y - 4) * scale)
    const sameFrame = async () => {
      expect(await canvas.boundingBox()).toEqual(frame)
      if (await drawer.count()) expect(await drawer.boundingBox()).toEqual(drawerFrame)
    }

    for (const action of ['按图放置大厅', '按图放置账房', '按图放置库房', '将库房设为秘密', '开账房门', '开库房暗门', '使用门工具']) {
      await button(page, action).tap()
      await sameFrame()
    }
    await tap(4, 8)
    await expect(guide).toContainText('7 / 9')
    await button(page, '使用窗工具').tap()
    await panel.tap()
    await sameFrame()
    await button(page, '室内建筑').tap()
    await sameFrame()
    await tap(0, 2)
    await expect(guide).toContainText('8 / 9')
    await expect(guide).toContainText('工具设置中的「旋转」')
    await button(page, '选用长桌双凳').tap()
    await sameFrame()

    await canvas.evaluate(element => {
      const ctx = (element as HTMLCanvasElement).getContext('2d')!
      ctx.drawImage = new Proxy(ctx.drawImage, { apply(draw, self, args) {
        const image = args[0]
        if (image instanceof HTMLImageElement && image.naturalWidth === 1152 && image.naturalHeight === 768) {
          element.setAttribute('data-reference-opacity', String(ctx.globalAlpha))
        }
        return Reflect.apply(draw, self, args)
      } })
    })
    await canvas.focus()
    await page.keyboard.down('u')
    await expect(peek).toHaveAttribute('aria-pressed', 'true')
    await expect(canvas).toHaveAttribute('data-reference-opacity', '0.65')
    await page.keyboard.up('u')
    await expect(peek).toHaveAttribute('aria-pressed', 'false')
    await expect(canvas).not.toHaveAttribute('data-reference-opacity', '0.65')
    await page.keyboard.down('u')
    await expect(peek).toHaveAttribute('aria-pressed', 'true')
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await expect(peek).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.up('u')

    await peek.scrollIntoViewIfNeeded()
    const target = (await peek.boundingBox())!
    const touch = await context.newCDPSession(page)
    for (const type of ['touchEnd', 'touchCancel'] as const) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height / 2 }] })
      await expect(peek).toHaveAttribute('aria-pressed', 'true')
      await expect(canvas).toHaveAttribute('data-reference-opacity', '0.65')
      await touch.send('Input.dispatchTouchEvent', { type, touchPoints: [] })
      await expect(peek).toHaveAttribute('aria-pressed', 'false')
      await expect(canvas).not.toHaveAttribute('data-reference-opacity', '0.65')
    }
    const rotate = button(page, '旋转印章')
    await expect(rotate).toBeInViewport({ ratio: 1 })
    await rotate.tap()
    await expect(rotate).toHaveText('旋转 45°')
    await tap(3, 4)
    await expect(guide).toContainText('9 / 9')
    await expect(page.locator('.sw-map-counts')).toHaveText('房间 3 · 物件 3')
    await button(page, '玩家').tap()
    await expect(peek).toHaveCount(0)
    await expect(page.locator('.sw-map-counts')).toHaveText('房间 2 · 物件 3')
  })
})

test.describe('portrait touch controls', () => {
  test.use({ hasTouch: true, isMobile: true })

  for (const viewport of [{ width: 375, height: 667 }, { width: 390, height: 844 }]) {
    test(`keeps the inn's south wall tappable at ${viewport.width} × ${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.goto('./')
      await button(page, '新建地图').tap()
      await button(page, '描示范底图').tap()
      const canvas = page.getByLabel('编辑战术地图')
      const guide = page.getByRole('region', { name: '河畔旅店制图练习' })
      const panel = button(page, '属性')
      const floorControls = page.getByRole('group', { name: '楼层', exact: true })
      await fitTouchPlan(page)
      const frame = (await canvas.boundingBox())!
      const margin = Math.min(28, frame.width * .12, frame.height * .12)
      const scale = Math.min((frame.width - 2 * margin) / 12, (frame.height - 2 * margin) / 8)
      const x = frame.x + frame.width / 2 - 2 * scale
      const y = frame.y + frame.height / 2 + 4 * scale

      for (const action of ['按图放置大厅', '按图放置账房', '按图放置库房', '将库房设为秘密', '开账房门', '开库房暗门', '使用门工具']) {
        await button(page, action).tap()
      }
      await expect(guide).toContainText('6 / 9')
      await panel.tap()
      expect(await canvas.boundingBox()).toEqual(frame)
      await button(page, '室内建筑').tap()
      expect(await canvas.boundingBox()).toEqual(frame)
      expect(y).toBeLessThan((await floorControls.boundingBox())!.y)
      expect(await canvas.evaluate((element, point) => document.elementFromPoint(point.x, point.y) === element, { x, y })).toBe(true)
      await page.touchscreen.tap(x, y)
      await expect(guide).toContainText('7 / 9')
    })
  }

  test('keeps the title readable and the header controls stationary as a narrow map saves', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto('./')
    await createBlankMap(page)
    const toolbar = page.getByLabel('编辑器工具栏', { exact: true })
    const title = toolbar.getByRole('textbox', { name: '工程名称' })
    const status = toolbar.getByRole('status')
    const send = toolbar.getByRole('button', { name: '导出' })
    const panel = toolbar.getByRole('button', { name: '属性' })
    await expect(status).toHaveAttribute('data-saved', 'true')

    for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport)
      await expect(title).toBeInViewport({ ratio: 1 })
      await expect(send).toBeInViewport({ ratio: 1 })
      await expect(panel).toBeInViewport({ ratio: 1 })
      const more = toolbar.getByRole('button', { name: '更多工具' })
      await expect(more).toBeInViewport({ ratio: 1 })
      await more.tap({ trial: true })
      await panel.tap({ trial: true })
      await expect(toolbar.getByRole('button', { name: '悬浮', exact: true })).toBeInViewport({ ratio: 1 })
      await expect(toolbar.getByRole('button', { name: '侧栏', exact: true })).toBeInViewport({ ratio: 1 })
      await expect(toolbar.getByRole('button', { name: '隐藏界面' })).toBeInViewport({ ratio: 1 })
      expect((await toolbar.boundingBox())!.height).toBeLessThan(90)
      const titleBox = (await title.boundingBox())!
      const sendBox = await send.boundingBox()
      const panelBox = await panel.boundingBox()
      expect(titleBox.width).toBeGreaterThanOrEqual(84)
      expect(await status.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)

      // Capture the real pending layout before the autosave timer can complete.
      await toolbar.evaluate(header => {
        const status = header.querySelector('[data-saved]')!
        const observer = new MutationObserver(() => {
          if (status.getAttribute('data-saved') !== 'false') return
          const controls = Array.from(['工程名称', '导出', '属性'], name => header.querySelector(`[aria-label="${name}"]`)!)
          const boxes = Array.from(controls, element => {
            const { x, y, width, height } = element.getBoundingClientRect()
            return { x, y, width, height }
          })
          header.setAttribute('data-test-saving-layout', JSON.stringify(boxes))
          observer.disconnect()
        })
        header.removeAttribute('data-test-saving-layout')
        observer.observe(status, { attributes: true, attributeFilter: ['data-saved'] })
      })
      await title.fill(`河畔旅店 ${viewport.width}`)
      await title.press('Enter')
      await expect(toolbar).toHaveAttribute('data-test-saving-layout', JSON.stringify([titleBox, sendBox, panelBox]))
      await expect(status).toHaveAttribute('data-saved', 'true')
      expect(await title.boundingBox()).toEqual(titleBox)
      expect(await send.boundingBox()).toEqual(sendBox)
      expect(await panel.boundingBox()).toEqual(panelBox)
    }
    await toolbar.getByRole('button', { name: '更多工具' }).tap()
    await page.getByRole('menuitem', { name: '切换到深色' }).tap()
    await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'dark')
    await toolbar.getByRole('button', { name: '隐藏界面' }).tap()
    await expect(toolbar).toBeHidden()
    await expect(page.getByRole('navigation', { name: '绘图工具' })).toBeHidden()
    await button(page, '显示界面').tap()
    await expect(toolbar).toBeVisible()
  })
})
