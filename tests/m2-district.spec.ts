import { expect, test, type Locator, type Page } from '@playwright/test'
import type { DistrictV2, WorldDocumentV2 } from '../src/v2/core/world.js'
import { sampleHeightfieldMm } from '../src/v2/terrain/index.js'
import { chooseMapTool, expectThreeReady, openBlueprint, useSidebarLayout } from './home-actions'

useSidebarLayout()

type MapPoint = readonly [number, number]
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const context = (page: Page) => page.getByRole('complementary', { name: '画布快捷属性' })
const edit = (page: Page) => context(page).getByRole('group', { name: '编辑分区' })
const purposes = (scope: Locator) => scope.getByRole('group', { name: '分区用途' })
const waterReadout = (scope: Locator) => scope.getByLabel('地势判定', { exact: true })
const plan = (page: Page) => page.getByLabel('编辑战术地图', { exact: true })

function watchErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  return errors
}

async function openMap(page: Page) {
  await page.goto('./')
  await button(page, '新建地图').click()
  const setup = page.getByRole('dialog', { name: '新建地图' })
  await button(setup, '空白地图').click()
  await setup.getByLabel('场景').selectOption('outdoor')
  await setup.getByLabel('宽度（米）').fill('48')
  await setup.getByLabel('深度（米）').fill('36')
  await button(setup, '创建地图').click()
  await button(page, '适应画布').click()
}

async function screenPoint(page: Page, [x, y]: MapPoint) {
  const box = (await plan(page).boundingBox())!
  const scale = Math.min((box.width - 56) / 48, (box.height - 56) / 36)
  return { x: box.x + box.width / 2 + (x - 24) * scale, y: box.y + box.height / 2 + (y - 18) * scale }
}

async function clickMap(page: Page, point: MapPoint) {
  const position = await screenPoint(page, point)
  await expect.poll(() => plan(page).evaluate((canvas, p) => document.elementFromPoint(p.x, p.y) === canvas, position)).toBe(true)
  await page.mouse.click(position.x, position.y)
}

async function stroke(page: Page, start: MapPoint, end: MapPoint) {
  const a = await screenPoint(page, start), b = await screenPoint(page, end)
  await expect.poll(() => plan(page).evaluate((canvas, p) => document.elementFromPoint(p.x, p.y) === canvas, a)).toBe(true)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
}

async function startDistrict(page: Page, kind: string) {
  await button(page.getByRole('navigation', { name: '绘图工具' }), '分区填充').click()
  const draw = context(page).getByRole('group', { name: '画分区' })
  await button(purposes(draw), kind).click()
  return draw
}

async function currentWorld(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const world = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await button(dialog, '关闭').click()
  return world
}

function waterMember(world: WorldDocumentV2, district = world.districts![0]) {
  const ids = new Set(district.members.filter(member => member.kind === 'terrain').map(member => member.entityId))
  return world.terrainAreas.find(area => ids.has(area.id) && area.kind === 'water')
}

async function expectControlsFit(page: Page) {
  const card = context(page)
  await expect(purposes(edit(page)).getByRole('button')).toHaveCount(6)
  await expect.poll(() => card.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const controls = element.querySelectorAll('[data-ecology], [aria-label="地势判定"]')
    return controls.length === 7 && Array.from(controls).every(control => {
      const { left, right, top, bottom, width } = control.getBoundingClientRect()
      return width > 0 && left >= bounds.left && right <= bounds.right &&
        top >= bounds.top && bottom <= bounds.bottom && right <= window.innerWidth
    })
  })).toBe(true)
}

test('switches all six ecologies in place and restores one change at a time', async ({ page }) => {
  const errors = watchErrors(page)
  await openMap(page)
  await startDistrict(page, '草地')
  await stroke(page, [9, 7], [39, 29])

  const meadow = await currentWorld(page)
  const area = meadow.terrainAreas.find(item => item.id === meadow.districts![0].areaId)!
  expect(meadow.districts![0].kind).toBe('meadow')
  const change = async (label: string, kind: DistrictV2['kind']) => {
    const choice = button(purposes(edit(page)), label)
    await choice.click()
    await expect(choice).toHaveAttribute('aria-pressed', 'true')
    const world = await currentWorld(page)
    expect(world.districts).toHaveLength(1)
    expect(world.districts![0]).toMatchObject({ areaId: area.id, kind })
    expect(world.terrainAreas.find(item => item.id === area.id)?.polygonMm).toEqual(area.polygonMm)
    return world
  }

  await change('森林', 'forest')
  await change('住宅区', 'village')
  const lake = await change('河流或水域', 'water')
  await expect(waterReadout(edit(page))).toHaveText('地势判定：平地成湖')
  await expectControlsFit(page)
  expect(waterMember(lake)?.fluid?.mode).toBe('still')
  await button(page, '适应画布').click()
  await clickMap(page, [45, 33])
  await expect(edit(page)).toHaveCount(0)
  await button(page, '适应画布').click()
  await clickMap(page, [24, 18])
  await expect(waterReadout(edit(page))).toHaveText('地势判定：平地成湖')

  const farmland = await change('农田', 'farmland')
  const plateau = await change('悬崖高台', 'plateau')
  expect(plateau.districts![0].plateauHeightMm).toBe(2200)
  await button(page, '撤销').click()
  expect(await currentWorld(page)).toEqual(farmland)
  await button(page, '重做').click()
  expect(await currentWorld(page)).toEqual(plateau)
  const height = edit(page).getByRole('spinbutton', { name: '高台高度（毫米）' })
  await height.fill('3600')
  await height.press('Enter')
  expect((await currentWorld(page)).districts![0].plateauHeightMm).toBe(3600)
  await button(page, '撤销').click()
  expect(await currentWorld(page)).toEqual(plateau)
  await button(page, '3D 沙盘').click()
  await expectThreeReady(page)
  expect(await currentWorld(page)).toEqual(plateau)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('automatic water follows a sculpted slope and supports explicit forms', async ({ page }) => {
  const errors = watchErrors(page)
  await openMap(page)
  await chooseMapTool(page, '雕塑')
  await button(page, '斜坡').click()
  await page.getByLabel('指定标高', { exact: true }).check()
  const target = page.getByRole('spinbutton', { name: '终点标高（米）', exact: true })
  await target.fill('4')
  await target.press('Enter')
  const radius = page.getByRole('spinbutton', { name: '半径（米）', exact: true })
  await radius.fill('12')
  await radius.press('Enter')
  await page.getByLabel('笔刷硬度').fill('100')
  await stroke(page, [6, 18], [42, 18])

  const before = await currentWorld(page)
  const field = before.floors[0].heightfield!
  expect(sampleHeightfieldMm(field, 32000, 18000) - sampleHeightfieldMm(field, 16000, 18000)).toBeGreaterThan(1000)
  const draw = await startDistrict(page, '河流或水域')
  await button(draw, '多边形').click()
  for (const point of [[14, 13], [34, 13], [34, 23], [14, 23]] as const) await clickMap(page, point)
  await expect(waterReadout(draw)).toHaveText('地势判定：顺坡成河')
  await button(context(page), '完成绘制').click()
  await expect(waterReadout(edit(page))).toHaveText('地势判定：顺坡成河')
  const river = await currentWorld(page)
  expect(river.floors[0].heightfield).toEqual(field)
  expect(waterMember(river)?.fluid?.mode).toBe('river')

  const form = edit(page).getByRole('group', { name: '分区水域形态' })
  await button(form, '湖泊').click()
  expect(waterMember(await currentWorld(page))?.fluid?.mode).toBe('still')
  await button(form, '河流').click()
  expect(waterMember(await currentWorld(page))?.fluid?.mode).toBe('river')
  await button(form, '自动').click()
  await expect(waterReadout(edit(page))).toHaveText('地势判定：顺坡成河')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a wheel gesture ends construction immediately and reduced motion or pause skips playback', async ({ page }) => {
  const errors = watchErrors(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMap(page)
  await startDistrict(page, '森林')
  await stroke(page, [6, 12], [42, 24])
  const choice = (label: string) => button(purposes(edit(page)), label)
  await expect(choice('森林')).toHaveAttribute('aria-pressed', 'true')
  await plan(page).evaluate(canvas => {
    const ctx = (canvas as HTMLCanvasElement).getContext('2d')!
    const original = ctx.fillText.bind(ctx)
    ctx.fillText = (text, ...args) => {
      if (text.startsWith('正在重塑')) canvas.setAttribute('data-captions', String(Number(canvas.getAttribute('data-captions')) + 1))
      original(text, ...args)
    }
  })
  const paints = () => plan(page).evaluate(canvas => Number(canvas.getAttribute('data-captions')))
  const settle = () => page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))))
  await choice('河流或水域').click()
  await expect(waterReadout(edit(page))).toHaveText('地势判定：沿长轴成溪')
  await expect.poll(paints, { intervals: [20] }).toBeGreaterThan(0)
  await plan(page).hover()
  await page.mouse.wheel(0, -60)
  await settle()
  const end = await paints()
  await settle()
  expect(await paints()).toBe(end)
  await button(page, '2D 环境动态').click()
  await choice('农田').click()
  await settle()
  expect(await paints()).toBe(end)
  await button(page, '2D 环境动态').click()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await choice('森林').click()
  await settle()
  expect(await paints()).toBe(end)
  expect((await currentWorld(page)).districts?.[0].kind).toBe('forest')
  expect(errors).toEqual([])
})

test('style sweeps stop at a pointer gesture and stay off for pause and reduced motion', async ({ page }) => {
  const errors = watchErrors(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMap(page)
  const style = async (name: string) => {
    await button(page, '场景氛围').click()
    const option = button(page.getByRole('group', { name: '快捷 2D 地图风格' }), name)
    await option.click()
    await expect(option).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
  }
  const settle = () => page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))))
  await style('钢笔羊皮纸')
  await button(page, '适应画布').click()
  await settle()
  await plan(page).evaluate(canvas => {
    const ctx = (canvas as HTMLCanvasElement).getContext('2d')!
    // Only the live brush composites a translucent, full-size copy of the old canvas.
    ctx.drawImage = new Proxy(ctx.drawImage, {
      apply(draw, target, args) {
        const [source] = args
        if (source instanceof HTMLCanvasElement && source.width === ctx.canvas.width &&
          source.height === ctx.canvas.height && ctx.globalAlpha > 0 && ctx.globalAlpha < 1 && args.length === 3) {
          canvas.setAttribute('data-washes', String(Number(canvas.getAttribute('data-washes')) + 1))
        }
        return Reflect.apply(draw, target, args)
      },
    })
  })
  const paints = () => plan(page).evaluate(canvas => Number(canvas.getAttribute('data-washes')))
  await style('童话卡通')
  await expect.poll(paints, { intervals: [20] }).toBeGreaterThan(0)
  await clickMap(page, [24, 18])
  await settle()
  const end = await paints()
  await settle()
  expect(await paints()).toBe(end)
  await button(page, '2D 环境动态').click()
  await style('中世纪绘本')
  await settle()
  expect(await paints()).toBe(end)
  await button(page, '2D 环境动态').click()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await style('钢笔羊皮纸')
  await settle()
  expect(await paints()).toBe(end)
  expect(errors).toEqual([])
})
