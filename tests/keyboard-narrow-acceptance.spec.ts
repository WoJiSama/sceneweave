import { expect, test, type Locator } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { createKeyboardProject, keyboardProjectBackup, keyboardResourceHashes, keyboardWorkspaceSaved, openKeyboardPanel, placeKeyboardLamp, selectKeyboardProp } from './keyboard-ux-helpers'
import { openBuildingTask } from './workspace-navigation-helpers'
import { expectDirectEdit, reloadSaved } from './workspace-ux-helpers'

const viewports = [{ width: 1512, height: 982 }, { width: 900, height: 800 }, { width: 390, height: 844 }]

for (const size of viewports) test(`production keyboard and narrow acceptance at ${size.width}x${size.height}`, async ({ page, browser }, info) => {
  test.setTimeout(240000)
  await page.setViewportSize(size)
  const errors: string[] = [], focusTrace: unknown[] = []
  page.on('pageerror', error => errors.push(error.message))
  const rememberFocus = async (step: string) => {
    focusTrace.push({ step, ...await page.evaluate(() => {
      const node = document.activeElement as HTMLElement | null
      return { tag: node?.tagName, role: node?.getAttribute('role'), name: node?.getAttribute('aria-label') ?? node?.textContent?.trim().slice(0, 100), panel: node?.closest('[data-testid]')?.getAttribute('data-testid'), outline: node ? getComputedStyle(node).outlineStyle : undefined }
    }) })
  }
  const key = async (pressed: string, step: string) => { await page.keyboard.press(pressed); await rememberFocus(step) }
  const tabTo = async (target: Locator, step: string) => {
    for (let index = 0; index < 100; index++) {
      if (await target.evaluate(node => node === document.activeElement)) { await rememberFocus(step); return }
      await key('Tab', `${step}:Tab${index + 1}`)
    }
    throw new Error(`Keyboard Tab did not reach ${step}`)
  }
  const closeDrawers = async () => {
    if (size.width >= 1080) return
    for (const [id, name] of [['resources', '内容面板'], ['inspector', '当前详情']] as const) {
      const panel = page.getByTestId(`workspace-${id}`)
      if (await panel.getAttribute('data-open') === 'true') {
        await panel.getByRole('button', { name: `关闭${name}`, exact: true }).click()
        await expect(panel).toHaveAttribute('data-open', 'false')
        // Module selection and explicit detail actions now have their own return targets.
        expect(await page.evaluate(() => document.activeElement !== document.body && !document.activeElement?.closest('[hidden],[inert]'))).toBe(true)
        expect(await panel.evaluate(node => node.contains(document.activeElement))).toBe(false)
        await rememberFocus(`close ${name}`)
      }
    }
  }
  const noPageOverflow = async () => {
    const dimensions = await page.evaluate(() => ({ viewport: innerWidth, root: document.documentElement.scrollWidth, body: document.body.scrollWidth }))
    expect(dimensions.viewport).toBe(size.width)
    expect(dimensions.root).toBeLessThanOrEqual(dimensions.viewport)
    expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport)
  }

  await createKeyboardProject(page, `键盘与窄屏验收 ${size.width}`)
  await closeDrawers()
  await expect(page.getByTestId('workspace-layout')).toHaveAttribute('data-narrow', String(size.width < 1080))
  await noPageOverflow()

  // A known header anchor starts a real Tab journey through export and help.
  await page.getByRole('button', { name: '回到首页', exact: true }).focus()
  const exportSummary = page.locator('.workspace-export-menu > summary')
  await tabTo(exportSummary, 'export reached by Tab')
  await key('Space', 'open export by Space')
  const exports = page.getByRole('group', { name: '导出选项', exact: true })
  await expect(exports).toBeVisible()
  for (const name of ['图片格式', '长边像素']) {
    await key('Tab', `reach ${name} by Tab`)
    await expect(exports.getByRole('combobox', { name, exact: true })).toBeFocused()
  }
  await key('Tab', 'export first download action reached')
  await expect(exports.getByRole('button', { name: '导出玩家地图', exact: true })).toBeFocused()
  await key('Escape', 'close export and restore summary focus')
  await expect(exportSummary).toBeFocused()
  await expect(page.locator('.workspace-export-menu')).not.toHaveAttribute('open')
  const help = page.locator('.workspace-help > summary')
  await tabTo(help, 'help reached by Tab')
  await key('Enter', 'open help by Enter')
  const helpContents = page.getByRole('region', { name: '制作流程与快捷键', exact: true })
  await expect(helpContents).toBeVisible()
  await key('Tab', 'enter help content')
  await expect(helpContents).toBeFocused()
  await key('PageDown', 'scroll help by keyboard')
  await page.screenshot({ path: info.outputPath(`help-${size.width}.png`) })
  await key('Escape', 'close help and restore summary focus')
  await expect(help).toBeFocused()
  await expect(page.locator('.workspace-help')).not.toHaveAttribute('open')

  for (const [id, name] of [['resources', '内容面板'], ['inspector', '当前详情']] as const) {
    const trigger = page.getByRole('button', { name, exact: true }), panel = page.getByTestId(`workspace-${id}`)
    await tabTo(trigger, `${name} trigger reached by Tab`)
    await key('Space', `${name} toggle by Space`)
    if (size.width < 1080) {
      await expect(panel).toHaveAttribute('data-open', 'true')
      await expect(panel.getByRole('button', { name: `关闭${name}`, exact: true })).toBeFocused()
      await key('Escape', `${name} drawer Escape`)
      await expect(panel).toHaveAttribute('data-open', 'false')
      await expect(trigger).toBeFocused()
    } else {
      await expect(panel).toHaveAttribute('data-open', 'false')
      await expect(trigger).toBeFocused()
      await key('Space', `${name} reopen by Space`)
      await expect(panel).toHaveAttribute('data-open', 'true')
    }
  }

  await placeKeyboardLamp(page)
  await closeDrawers()
  const original = await keyboardProjectBackup(page, info.outputPath('keyboard-before.sceneweave'))
  const [source] = Object.values(original.document.props)
  expect(Object.keys(original.document.props)).toHaveLength(1)
  await selectKeyboardProp(page, source.id)
  const navigation = await openKeyboardPanel(page, 'navigation')
  const search = navigation.getByLabel('搜索场景对象', { exact: true })
  await search.fill('文本输入保护')
  await search.press('ControlOrMeta+A')
  await search.press('ControlOrMeta+C')
  await search.fill('')
  await search.press('ControlOrMeta+V')
  await expect(search).toHaveValue('文本输入保护')
  await search.press('Enter')
  await expect(page.getByRole('region', { name: '候选审阅', exact: true })).toHaveCount(0)
  await selectKeyboardProp(page, source.id)
  await closeDrawers()
  const viewport = page.getByRole('group', { name: '地图视口', exact: true })
  const review = page.getByTestId('workspace-inspector').getByRole('region', { name: '候选审阅', exact: true })
  const revision = page.locator('.workspace-unified')
  await expect(revision).toHaveAttribute('data-revision', String(original.document.revision))
  await viewport.focus()
  await key('Shift+F10', 'open object menu from canvas')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem').first()).toBeFocused()
  await key('Escape', 'close object menu and restore canvas focus')
  await expect(menu).toHaveCount(0)
  await expect(viewport).toBeFocused()

  await key('ControlOrMeta+C', 'copy scene selection')
  await expect(page.locator('.asset-notice[data-floating="true"]')).toContainText('已复制，在画布按 Ctrl / ⌘ + V 粘贴。')
  await key('ControlOrMeta+V', 'paste a copy directly')
  await expectDirectEdit(page)
  await keyboardWorkspaceSaved(page)
  const adopted = await keyboardProjectBackup(page, info.outputPath('keyboard-paste-adopted.sceneweave'))
  expect(adopted.document.revision).toBe(original.document.revision + 1)
  const [copy] = Object.values(adopted.document.props).filter(prop => prop.id !== source.id)
  expect(Object.keys(adopted.document.props)).toHaveLength(2)
  expect(copy).toEqual({ ...source, id: copy.id, renderOrder: copy.renderOrder, positionMm: { x: 4300, y: 4300 } })
  await viewport.focus()
  await key('ControlOrMeta+Z', 'undo paste as one transaction')
  await keyboardWorkspaceSaved(page)
  const undone = await keyboardProjectBackup(page, info.outputPath('keyboard-paste-undone.sceneweave'))
  expect(undone.document).toEqual({ ...original.document, revision: original.document.revision + 2, updatedAt: undone.document.updatedAt })

  await selectKeyboardProp(page, source.id)
  await closeDrawers()
  await viewport.focus()
  await key('Delete', 'delete the single selected prop directly')
  await expectDirectEdit(page)
  await keyboardWorkspaceSaved(page)
  const removed = await keyboardProjectBackup(page, info.outputPath('keyboard-deleted.sceneweave'))
  expect(removed.document.revision).toBe(undone.document.revision + 1)
  expect(removed.document.props).toEqual({})
  await viewport.focus()
  await key('ControlOrMeta+Z', 'undo deletion as one transaction')
  await keyboardWorkspaceSaved(page)
  const restored = await keyboardProjectBackup(page, info.outputPath('keyboard-deletion-undone.sceneweave'))
  expect(restored.document).toEqual({ ...undone.document, revision: removed.document.revision + 1, updatedAt: restored.document.updatedAt })
  expect(restored.identity).toEqual(undone.identity)
  expect(restored.appearance).toEqual(undone.appearance)

  await viewport.focus()
  const oldZoom = Number(await viewport.getAttribute('data-zoom'))
  await key('+', 'zoom canvas in')
  await expect.poll(async () => Number(await viewport.getAttribute('data-zoom'))).toBeGreaterThan(oldZoom)
  await keyboardWorkspaceSaved(page)
  const oldPan = await viewport.getAttribute('data-pan-x')
  await key('ArrowRight', 'pan canvas with arrow key')
  await expect.poll(() => viewport.getAttribute('data-pan-x')).not.toBe(oldPan)
  await keyboardWorkspaceSaved(page)
  await key('-', 'zoom canvas out')
  await keyboardWorkspaceSaved(page)
  await key('0', 'fit canvas')
  await keyboardWorkspaceSaved(page)
  await expect(revision).toHaveAttribute('data-revision', String(restored.document.revision))

  await closeDrawers()
  await page.getByRole('button', { name: '工具：画房间', exact: true }).click()
  await closeDrawers()
  const canvas = page.locator('canvas[aria-label="材质场景主持人预览"]')
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Expected the real visible canvas for rectangle drawing')
  const bounds = restored.document.exportBoundsMm
  for (const point of [{ x: 7000, y: 4000 }, { x: 10000, y: 7000 }]) {
    await page.mouse.click(box.x + (point.x - bounds.x) / bounds.width * box.width, box.y + (point.y - bounds.y) / bounds.height * box.height)
  }
  const hint = page.getByRole('status', { name: '房间绘制提示', exact: true })
  await expect(hint.getByRole('button', { name: '完成房间', exact: true })).toBeEnabled()
  await viewport.focus()
  await key('Escape', 'cancel the two-corner room draft')
  await expect(hint).toHaveCount(0)
  await page.getByRole('button', { name: '取消建筑草稿', exact: true }).press('Enter')

  const mask = await openBuildingTask(page, '固定玩家遮罩')
  for (const name of ['遮罩宽度', '遮罩高度']) {
    const field = mask.getByLabel(name, { exact: true })
    await field.fill('4'); await field.press('Tab')
  }
  await mask.getByRole('button', { name: '预览并添加秘密遮罩', exact: true }).press('Enter')
  await expect(review).toContainText('新增固定玩家遮罩')
  await keyboardWorkspaceSaved(page)
  await expect(revision).toHaveAttribute('data-revision', String(restored.document.revision))
  const changes = review.locator('details.composition-preview-details')
  await changes.locator(':scope > summary').focus()
  await key('Enter', 'expand mask changes with keyboard')
  await expect(changes).toHaveAttribute('open', '')
  const fields = changes.locator('summary').filter({ hasText: '字段与 ID 详情' }).first()
  await fields.focus()
  await key('Space', 'expand actual mask field details')
  const scrollSize = await review.locator('.workspace-candidate-body').evaluate(node => ({ content: node.scrollHeight, visible: node.clientHeight }))
  expect(scrollSize.content).toBeGreaterThan(scrollSize.visible)
  await noPageOverflow()
  const confirm = review.getByLabel('确认遮罩对公开内容的影响', { exact: true })
  const apply = review.getByRole('button', { name: '应用修改', exact: true })
  await expect(apply).toBeDisabled()
  await expect(confirm).toBeEnabled()
  await confirm.focus()
  await key('Space', 'confirm the mask impact with keyboard')
  await expect(apply).toBeEnabled()
  await key('Tab', 'reach the mask adjustment action')
  await expect(review.getByRole('button', { name: '返回调整秘密设置', exact: true })).toBeFocused()
  const cancel = review.getByRole('button', { name: '取消结构预览', exact: true })
  await key('Tab', 'mask cancel reached from adjustment')
  await expect(cancel).toBeFocused()
  await key('Tab', 'mask apply reached after expanded details')
  await expect(apply).toBeFocused()
  await info.attach('mask-review-layout.json', { contentType: 'application/json', body: JSON.stringify(await apply.evaluate(node => {
    const bounds = (element: Element) => { const { x, y, width, height, bottom } = element.getBoundingClientRect(); return { x, y, width, height, bottom } }
    const panel = node.closest('.workspace-panel-body')!, review = node.closest('.workspace-candidate-review')!
    return { button: bounds(node), panel: bounds(panel), review: bounds(review), panelHeight: panel.clientHeight, viewport: { width: innerWidth, height: innerHeight } }
  }), null, 2) })
  await expect(apply).toBeInViewport({ ratio: 1 })
  await key('Shift+Tab', 'return to mask cancel')
  await expect(cancel).toBeFocused()
  await cancel.scrollIntoViewIfNeeded()
  await expect(cancel).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath(`mask-candidate-${size.width}.png`) })
  await key('Enter', 'cancel mask candidate with keyboard')
  await expect(review).toHaveCount(0)
  await keyboardWorkspaceSaved(page)
  await closeDrawers()
  await page.getByRole('button', { name: '选择地图对象', exact: true }).click()
  await viewport.focus()
  await key('ControlOrMeta+S', 'save current project to browser')
  await keyboardWorkspaceSaved(page)
  await expect(revision).toHaveAttribute('data-revision', String(restored.document.revision))
  await noPageOverflow()
  const final = await keyboardProjectBackup(page, info.outputPath('keyboard-final.sceneweave'))
  expect(final.hashes).toEqual(restored.hashes)
  expect(keyboardResourceHashes(final.hashes)).toEqual(keyboardResourceHashes(original.hashes))
  await page.screenshot({ path: info.outputPath(`workspace-${size.width}.png`) })
  await reloadSaved(page)
  await keyboardWorkspaceSaved(page)
  await closeDrawers()
  const reloaded = await keyboardProjectBackup(page, info.outputPath('keyboard-reloaded.sceneweave'))
  expect(reloaded.document).toEqual(final.document)
  expect(reloaded.identity).toEqual(final.identity)
  expect(reloaded.appearance).toEqual(final.appearance)
  expect(reloaded.hashes).toEqual(final.hashes)
  await noPageOverflow()
  expect(errors).toEqual([])
  const factsPath = info.outputPath('keyboard-narrow-facts.json')
  await writeFile(factsPath, JSON.stringify({ viewport: size, browserVersion: browser.version(), focusTrace, revisions: [original.document.revision, adopted.document.revision, undone.document.revision, removed.document.revision, restored.document.revision, final.document.revision], sourceId: source.id, copiedId: copy.id, errors }, null, 2))
  await info.attach('keyboard-narrow-facts.json', { path: factsPath, contentType: 'application/json' })
})
