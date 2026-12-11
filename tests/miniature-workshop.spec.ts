import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import type { TokenDesign } from '../src/v2/core/index.js'

async function openWorkshop(page: Page) {
  await page.goto('./')
  await page.getByRole('button', { name: 'Token 棋子绘制' }).click()
  await expect(page.locator('.tk-view canvas')).toBeVisible()
}
const tree = (page: Page, name: string) => page.locator('.tk-tree').getByRole('button', { name, exact: true })
async function number(page: Page, name: string, value: string) {
  const input = page.getByRole('spinbutton', { name: name + '数值', exact: true })
  await input.fill(value)
  await input.press('Enter')
}
async function archive(page: Page) {
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: '备份工程' }).click()
  const download = await downloading, path = (await download.path())!
  const bytes = await readFile(path)
  const world = JSON.parse(strFromU8(unzipSync(bytes)['world.json']))
  return { bytes, design: world.extensions['token-workshop'] as TokenDesign }
}
async function tokenPng(page: Page) {
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 PNG' }).click()
  return readFile((await (await downloading).path())!)
}

test('previews oriented legs on the posed model and installs the pair in one history step', async ({ page }) => {
  await openWorkshop(page)
  await page.getByRole('button', { name: '摆姿', exact: true }).click()
  await page.getByLabel('当前姿势').selectOption('alert')
  const joint = (await page.getByRole('button', { name: '拖动前体节', exact: true }).boundingBox())!
  await page.getByRole('button', { name: '塑形', exact: true }).click()
  const canvas = page.getByLabel('棋子三维视口')
  const before = (await archive(page)).design
  const png = await tokenPng(page)
  const original = await canvas.screenshot()
  const kit = page.locator('.tk-kits').getByRole('button', { name: '左步足', exact: true })
  await kit.click()
  await page.mouse.move(joint.x + joint.width / 2, joint.y + joint.height / 2)
  await page.getByLabel('成对装步足').check()
  await page.getByRole('button', { name: '向正方向旋转预览' }).click()
  await expect(page.getByLabel('预览旋转角度')).toHaveText('15°')
  expect(await canvas.screenshot()).not.toEqual(original)
  expect((await archive(page)).design).toEqual(before)
  expect(await tokenPng(page)).toEqual(png)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('group', { name: '部件落位预览' })).toHaveCount(0)
  expect(await canvas.screenshot()).toEqual(original)
  await kit.click()
  await page.mouse.move(joint.x + joint.width / 2, joint.y + joint.height / 2)
  await page.getByLabel('成对装步足').check()
  await page.getByRole('button', { name: '向正方向旋转预览' }).click()
  await page.getByRole('button', { name: '确认落位' }).click()
  const installed = (await archive(page)).design
  const [left, right] = installed.parts.slice(before.parts.length)
  expect(installed.parts).toHaveLength(before.parts.length + 2)
  expect(left).toMatchObject({ name: '左步足', role: 'leg', rotation: [0, 15, 0] })
  expect(right).toMatchObject({ name: '右步足', parent: left.parent, at: [-left.at[0], left.at[1], left.at[2]], rotation: [0, -15, 0] })
  expect(left.at[0]).toBeGreaterThan(0)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  expect((await archive(page)).design).toEqual(before)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  expect((await archive(page)).design).toEqual(installed)
})

test('opens either cavern preset and sizes each of the burrower’s claws independently', async ({ page }) => {
  await openWorkshop(page)
  await page.getByLabel('新建棋子').selectOption('burrower')
  await expect(page.getByLabel('棋子名称')).toHaveValue('裂钳穴兽')
  const major = '左裂钳（大）', minor = '右裂钳（小）'
  const original = (await archive(page)).design
  await tree(page, major).click()
  await number(page, '宽度', '135')
  await tree(page, minor).click()
  await number(page, '高度', '84')
  const resized = (await archive(page)).design
  const scale = (design: TokenDesign, name: string) => design.parts.find(p => p.name === name)!.scale
  expect(scale(resized, major)).toEqual([1.35, ...scale(original, major).slice(1)])
  expect(scale(resized, minor)).toEqual([scale(original, minor)[0], .84, scale(original, minor)[2]])
  await page.getByLabel('新建棋子').selectOption('sandworm')
  await expect(page.getByLabel('棋子名称')).toHaveValue('盲脊沙虫')
  expect((await archive(page)).design.bodyPlan).toBe('segmented')
})

test('edits independent necks, stores a second pose and reopens the editable ogre from disk and archive', async ({ page }) => {
  const heavy: string[] = []
  page.on('request', req => {
    if (req.resourceType() === 'script' && /render-three-|\/assets\/pack-|\/v2\/(?:packs\/miniatures|render\/three)\/|\/three[._-]/.test(req.url())) heavy.push(req.url())
  })
  await page.goto('./')
  await expect(page.getByRole('button', { name: 'Token 棋子绘制' })).toBeVisible()
  expect(heavy).toEqual([])
  await page.getByRole('button', { name: 'Token 棋子绘制' }).click()
  await expect(page.locator('.tk-view canvas')).toBeVisible()
  await expect(page.getByLabel('棋子名称')).toHaveValue('岩甲兽')
  await page.getByLabel('新建棋子').selectOption('ogre')
  await expect(page.getByLabel('棋子名称')).toHaveValue('双头食人魔')
  const jaw = page.getByRole('button', { name: '拖动下颌宽度' })
  await jaw.focus()
  await jaw.press('Shift+ArrowRight')
  await expect(page.getByRole('spinbutton', { name: '下颌宽度数值' })).toHaveValue('157')
  await tree(page, '左颈').click()
  await number(page, '高度', '135')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: '高度数值' })).toHaveValue('100')
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: '高度数值' })).toHaveValue('135')
  await page.getByRole('button', { name: '摆姿', exact: true }).click()
  await tree(page, '左头').click()
  await number(page, '俯仰', '38')
  await tree(page, '右头').click()
  await number(page, '转向', '67')
  await page.getByLabel('新姿势名称').fill('闻汤回望')
  await page.getByRole('button', { name: '保存为新姿势' }).click()
  const { design, bytes } = await archive(page)
  expect(design.poses.map(p => p.name)).toEqual(['站立', '闻汤回望'])
  const id = (name: string) => design.parts.find(p => p.name === name)!.id
  expect(design.poses[1].turns[id('左头')][0]).toBe(38)
  expect(design.poses[1].turns[id('右头')][1]).toBe(67)
  await page.getByRole('button', { name: '返回首页' }).click()
  await page.reload()
  await page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '双头食人魔' }) }).getByRole('button', { name: '继续编辑' }).click()
  await tree(page, '左颈').click()
  await expect(page.getByRole('spinbutton', { name: '高度数值' })).toHaveValue('135')
  await page.getByRole('button', { name: '返回首页' }).click()
  await page.locator('.sw-home input[type=file]').setInputFiles({ name: '食人魔.sceneweave2.zip', mimeType: 'application/zip', buffer: bytes })
  await expect(page.locator('.tk-view canvas')).toBeVisible()
  expect((await archive(page)).design).toEqual(design)
})

test('fits a collected plate on the shaman, pins the feet and drags a wrist in the 3D viewport', async ({ page }) => {
  await openWorkshop(page)
  await page.getByLabel('新建棋子').selectOption('ogre')
  await expect(page.getByLabel('棋子名称')).toHaveValue('双头食人魔')
  await tree(page, '纹章骨肩甲').first().click()
  await page.getByLabel('部件名称').fill('收藏骨肩甲')
  await page.getByLabel('部件名称').press('Enter')
  await page.getByRole('button', { name: '收藏组合' }).click()
  await expect(page.locator('.tk-kits').getByRole('button', { name: '收藏骨肩甲' })).toBeVisible()
  await page.getByLabel('新建棋子').selectOption('shaman')
  await expect(page.getByLabel('棋子名称')).toHaveValue('独眼萨满')
  await tree(page, '右上臂').click()
  await page.getByRole('button', { name: '收藏', exact: true }).click()
  await page.locator('.tk-kits').getByRole('button', { name: '收藏骨肩甲' }).click()
  await page.getByRole('button', { name: '接到右上臂' }).click()
  await number(page, '宽度', '84')
  await page.getByRole('button', { name: '摆姿', exact: true }).click()
  await page.getByRole('button', { name: '固定双脚' }).click()
  const wrist = page.getByRole('button', { name: '拖动右手', exact: true })
  const box = (await wrist.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y); await page.mouse.down()
  await page.mouse.move(x - 35, y - 80, { steps: 6 }); await page.mouse.up()
  const { design } = await archive(page)
  const rightHand = design.parts.find(p => p.name === '右手')!
  const active = design.poses.find(p => p.id === design.activePose)!
  expect(active.targets[rightHand.id]).toBeDefined()
  expect(Object.keys(active.targets)).toHaveLength(3)
  expect(design.parts.find(p => p.name === '收藏骨肩甲')).toMatchObject({ scale: [0.84, 1, 1], parent: design.parts.find(p => p.name === '右上臂')!.id })
  expect(design.parts.find(p => p.name === '祭司法杖')?.parent).toBe(design.parts.find(p => p.name === '左手')!.id)
  await page.getByLabel('当前姿势').selectOption('standing')
  await expect(page.getByRole('button', { name: '固定当前位置' })).toBeVisible()
})

test('extends the default monster, swaps its horn, poses the chain and reopens its editable archive', async ({ page }) => {
  await openWorkshop(page)
  await expect(page.getByLabel('棋子名称')).toHaveValue('岩甲兽')
  await tree(page,'中体节').click()
  await page.getByRole('button',{name:'增添体节'}).click()
  await expect(tree(page,'体节 4')).toHaveAttribute('aria-pressed','true')
  await page.getByRole('button',{name:'移除体节'}).click()
  await expect(tree(page,'体节 4')).toHaveCount(0)
  await page.getByRole('button',{name:'撤销',exact:true}).click()
  await tree(page,'体节 4').click()
  await page.getByRole('button',{name:'装上行旅驮具'}).click()
  await expect(tree(page,'行旅驮具')).toHaveCount(1)
  await tree(page,'岩锥角').click()
  await page.getByRole('button',{name:'角与触须',exact:true}).click()
  await page.locator('.tk-kits').getByRole('button',{name:'分叉棘'}).click()
  await page.getByRole('button',{name:'替换所选角刺'}).click()
  await expect(tree(page,'岩锥角')).toHaveCount(0)
  await expect(tree(page,'分叉棘')).toHaveCount(1)
  await page.getByRole('button',{name:'摆姿',exact:true}).click()
  const head = (await page.getByRole('button',{name:'拖动楔首',exact:true}).boundingBox())!
  const x = head.x + head.width/2, y = head.y + head.height/2
  await page.mouse.move(x,y); await page.mouse.down()
  await page.mouse.move(x+35,y-70,{steps:6}); await page.mouse.up()
  await page.getByLabel('新姿势名称').fill('循迹')
  await page.getByRole('button',{name:'保存为新姿势'}).click()
  const {design,bytes} = await archive(page)
  const added = design.parts.find(p => p.name === '体节 4')!
  expect(design.parts.find(p => p.kitFamily === 'saddle')?.parent).toBe(added.id)
  const pose = design.poses.find(p => p.id === design.activePose)!
  expect(pose.name).toBe('循迹')
  expect(pose.targets[design.parts.find(p => p.role === 'head')!.id]).toBeDefined()
  const pngDownload = page.waitForEvent('download')
  await page.getByRole('button',{name:'导出 PNG'}).click()
  const png = await pngDownload
  expect(png.suggestedFilename()).toBe('岩甲兽-循迹.png')
  const picture = await page.evaluate(async data => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + data
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img,0,0,64,64)
    const rgba = ctx.getImageData(0,0,64,64).data
    return { width:img.width, height:img.height, corner:rgba[3], opaque:rgba.filter((v,i) => i%4 === 3 && v === 255).length }
  },(await readFile((await png.path())!)).toString('base64'))
  expect(picture).toMatchObject({width:1024,height:1024,corner:0})
  expect(picture.opaque).toBeGreaterThan(400)
  await page.getByRole('button',{name:'返回首页'}).click()
  await page.locator('.sw-home input[type=file]').setInputFiles({name:'岩甲兽.sceneweave2.zip',mimeType:'application/zip',buffer:bytes})
  await expect(tree(page,'体节 4')).toBeVisible()
  expect((await archive(page)).design).toEqual(design)
})

test('assembles a second neck, mirrors a horn, paints and adjusts the base on a tablet-sized canvas', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1080 })
  await openWorkshop(page)
  await page.getByLabel('新建棋子').selectOption('blank')
  await expect(page.getByLabel('棋子名称')).toHaveValue('人形胚子')
  await tree(page, '胸椎').click()
  await page.locator('.tk-kits').getByRole('button', { name: '食人魔头颈' }).click()
  await page.getByRole('button', { name: '接到胸椎' }).click()
  await page.getByText('连接位置与朝向').click()
  await number(page, '左右', '-230')
  await page.getByRole('button', { name: '五官', exact: true }).click()
  await page.locator('.tk-kits').getByRole('button', { name: '弯角' }).click()
  await tree(page, '头部').last().click()
  await page.getByRole('button', { name: '接到头部' }).click()
  await page.getByRole('button', { name: '镜像复制' }).click()
  await page.getByRole('button', { name: '彩绘', exact: true }).click()
  await page.getByLabel('皮肤颜色').fill('#657c94')
  await page.getByRole('button', { name: '方形', exact: true }).click()
  const { design } = await archive(page)
  expect(design.parts.filter(p => p.role === 'neck')).toHaveLength(2)
  expect(design.parts.filter(p => p.name === '弯角')).toHaveLength(2)
  expect(design.palette.skin).toBe('#657c94')
  expect(design.base).toBe('square')
})

test.describe('tablet input', () => {
  test.use({ hasTouch: true, viewport: { width: 820, height: 1180 } })
  test('drops a second head on a shoulder and poses a hand with a pen', async ({ page, context, browserName }) => {
    test.skip(browserName !== 'chromium', 'Native pen injection uses the Chromium DevTools Protocol')
    await openWorkshop(page)
    await page.getByLabel('新建棋子').selectOption('blank')
    await expect(page.getByLabel('棋子名称')).toHaveValue('人形胚子')
    await page.getByRole('button', { name: '摆姿', exact: true }).tap()
    const head = (await page.getByRole('button', { name: '拖动头部' }).boundingBox())!
    const wrist = (await page.getByRole('button', { name: '拖动右手' }).boundingBox())!
    await page.getByRole('button', { name: '塑形', exact: true }).tap()
    const canvas = page.getByLabel('棋子三维视口'), rect = (await canvas.boundingBox())!
    const x = (wrist.x + 16) * 0.65 + (head.x + 16) * 0.35
    const y = (wrist.y + 16) * 0.42 + (head.y + 16) * 0.58
    const kit = page.locator('.tk-kits').getByRole('button', { name: '食人魔头颈' })
    await kit.tap()
    await page.touchscreen.tap(x, y)
    await expect(page.getByRole('button', { name: '接到胸椎' })).toBeVisible()
    await expect(tree(page, '脖颈')).toHaveCount(1)
    await page.getByRole('button', { name: '取消落位' }).tap()
    await kit.dragTo(canvas, { targetPosition: { x: x - rect.x, y: y - rect.y } })
    await expect(tree(page, '脖颈')).toHaveCount(2)
    await page.getByRole('button', { name: '摆姿', exact: true }).tap()
    const joint = (await page.getByRole('button', { name: '拖动右手' }).boundingBox())!
    const pen = await context.newCDPSession(page)
    const start = { x: joint.x + joint.width / 2, y: joint.y + joint.height / 2 }
    await pen.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, pointerType: 'pen', button: 'left', buttons: 1, clickCount: 1 })
    await pen.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + 10, y: start.y - 64, pointerType: 'pen', buttons: 1 })
    await pen.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: start.x + 10, y: start.y - 64, pointerType: 'pen', button: 'left', buttons: 0 })
    await pen.detach()
    const { design } = await archive(page)
    const hand = design.parts.find(p => p.name === '右手')!
    expect(design.poses.find(p => p.id === design.activePose)!.targets[hand.id]).toBeDefined()
    const necks = design.parts.filter(p => p.role === 'neck')
    expect(necks[1].parent).toBe('chest')
    expect(necks[1].at[0]).toBeLessThan(-60)
  })
})
