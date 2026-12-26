import { expect, type Locator, type Page } from '@playwright/test'
import {
  checkSingleRowNoOverflow, clipRect, computeUnobstructedCanvasMetrics, type RectBox,
} from '../src/v2/studio/workspace-geometry-metrics'

export const WORKSPACE_ACCEPTANCE_VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
  { width: 375, height: 667 },
  { width: 320, height: 568 },
  { width: 844, height: 390 },
] as const

const workspaceSelector = '.sw-workspace'
const topbarSelector = '.sw-ws-top'
const canvasSelector2D = 'canvas.sw-canvas2d'
const canvasSelector3D = '.sw-three-host canvas'
const activeCanvases = `.sw-viewport-pane:not([aria-hidden="true"]) :is(${canvasSelector2D}, ${canvasSelector3D})`
const overlaySelectors = [
  topbarSelector, '.sw-ws-footer', '.sw-ws-context', '.sw-ws-rail', '.sw-ws-popover',
  '.sw-map-tool-rail', '.sw-radial', '.sw-left-panel', '.sw-drawer',
  '.sw-context-menu', '.sw-cmenu', '.sw-eyedropper-cursor-pill', '.sw-restore-hud',
].join(', ')

async function occludingBoxes(surface: Locator): Promise<RectBox[]> {
  const style = await surface.evaluate(element => {
    const { display, pointerEvents } = getComputedStyle(element)
    return { display, pointerEvents }
  })
  if (style.display === 'none') return []
  if (style.display !== 'contents' && style.pointerEvents !== 'none') {
    const box = await surface.boundingBox()
    if (box) return [box]
  }
  // A floating bar can span the viewport while its individual groups leave the middle clickable.
  const children = await surface.locator(':scope > *').all()
  return (await Promise.all(children.map(occludingBoxes))).flat()
}

/** Use the visible 2D canvas by default in split view. Pass a selector to measure the 3D pane. */
export async function measureUnobstructedCanvas(page: Page, canvasSelector?: string) {
  const workspace = page.locator(workspaceSelector)
  const visibleCanvases = workspace.locator(canvasSelector ?? activeCanvases).filter({ visible: true })
  const canvas = canvasSelector ? visibleCanvases : visibleCanvases.first()
  await expect(canvas).toBeVisible()

  const [bounds, viewport, overlays] = await Promise.all([
    canvas.boundingBox(),
    page.evaluate(() => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight })),
    workspace.locator(overlaySelectors).filter({ visible: true }).all(),
  ])
  const visibleCanvas = bounds && clipRect(bounds, viewport)
  if (!visibleCanvas) throw new Error('The workspace canvas has no area inside the browser viewport')
  const occluders = (await Promise.all(overlays.map(occludingBoxes))).flat()
  return computeUnobstructedCanvasMetrics(visibleCanvas, occluders)
}

/** Call at each desktop viewport under test with the topbar popovers closed. */
export async function expectTopbarSingleRow(page: Page) {
  const topbar = page.locator(workspaceSelector).locator(topbarSelector)
  const controls = topbar.getByRole('button', { includeHidden: true })
    .or(topbar.getByRole('textbox', { includeHidden: true })).filter({ visible: true })
  await expect(topbar).toBeVisible()
  await expect.poll(async () => {
    const [container, viewport, boxes] = await Promise.all([
      topbar.boundingBox(),
      topbar.evaluate(bar => ({ width: window.innerWidth, scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth })),
      controls.all().then(items => Promise.all(items.map(item => item.boundingBox()))),
    ])
    const children = boxes.filter(box => box !== null)
    return {
      singleRow: !!container && children.length > 0 && children.length === boxes.length
        && checkSingleRowNoOverflow(container, children),
      insideViewport: !!container && container.x >= 0 && container.x + container.width <= viewport.width,
      horizontalOverflow: viewport.scrollWidth - viewport.clientWidth,
    }
  }, { message: 'Desktop workspace topbar fits on one row' })
    .toEqual({ singleRow: true, insideViewport: true, horizontalOverflow: 0 })
}

export async function expectSinglePrimaryViewportControls(page: Page) {
  const workspace = page.locator(workspaceSelector)
  await expect(workspace).toBeVisible()
  const roles = { includeHidden: true, exact: true } as const
  const roofGroup = workspace.getByRole('group', { name: '屋顶视图', ...roles })
  const roofButton = workspace.getByRole('button', {
    name: /^(屋顶视图|显示屋顶|剖切屋顶|带顶|剖切|分层)$/,
    includeHidden: true,
  }).and(workspace.locator(':not([role="group"][aria-label="屋顶视图"] *)'))
  const grid = /^(网格|战术格线|格线|显示格线|隐藏格线)$/
  const clearance = /^(?:显示|隐藏)?净宽(?:提示)?(?:\s+\d+)?$/
  const toggle = (name: RegExp) => workspace.getByRole('button', { name, includeHidden: true })
    .or(workspace.getByRole('checkbox', { name, includeHidden: true }))
    .or(workspace.getByRole('switch', { name, includeHidden: true }))

  for (const [label, controls] of [
    ['屋顶视图', roofGroup.or(roofButton)], ['格线', toggle(grid)], ['净宽提示', toggle(clearance)],
  ] as const) {
    await expect.poll(() => controls.filter({ visible: true }).count(), { message: `${label} has at most one primary control` })
      .toBeLessThanOrEqual(1)
  }
}

function readLayoutState(workspace: Locator) {
  return workspace.evaluate(root => {
    const press = (selector: string) => Array.from(root.querySelectorAll(`${selector} button[aria-pressed="true"]`),
      button => button.getAttribute('aria-label') ?? button.textContent?.trim())
    const topbar = root.querySelector('.sw-ws-top')
    const drawer = root.querySelector<HTMLElement>('.sw-drawer[aria-label="对象属性"]')
    const context = root.querySelector<HTMLElement>('.sw-ws-context')
    const contextMode = context?.getAttribute('data-context-mode')
    const draft = root.querySelector('.sw-unsaved')
    const draftText = contextMode === 'activeDraft' ? context?.querySelector('[role="status"]') : null
    const quickLabel = contextMode === 'selectionQuick' ? context?.querySelector('.sw-ws-selection')?.textContent?.trim() : undefined
    const selectionPresent = drawer ? Array.from(drawer.querySelectorAll('header button'))
      .some(button => button.textContent?.trim().startsWith('聚焦'))
      : contextMode === 'selectionQuick' ? !!quickLabel : null
    const fluidSliders = Array.from(root.querySelectorAll<HTMLInputElement>('.sw-fluid-slider input[type="range"]'),
      input => [input.getAttribute('aria-label'), input.value])

    return {
      stable: {
        project: root.querySelector<HTMLInputElement>('input.sw-ws-name')?.value,
        view: root.getAttribute('data-view'),
        floor: press('.sw-ws-floor-list'),
        audience: press('[role="group"][aria-label="受众"]'),
        tool: root.querySelector('canvas.sw-canvas2d')?.getAttribute('data-tool'),
        category: press('.sw-map-tool-rail'),
        hasPointDraft: !!draft,
        history: Array.from(topbar?.querySelectorAll<HTMLButtonElement>('button[aria-label="撤销"], button[aria-label="重做"]') ?? [],
          button => [button.disabled, button.title]),
      },
      draftHint: draftText?.textContent?.trim(),
      selectionPresent,
      quickLabel,
      fluidSliders: drawer ? fluidSliders : undefined,
    }
  })
}

/** Each cycle is one switch to the other layout. An even count restores the starting layout.
 * Use assertAdditionalState for scenario-specific probes such as exact IDs, draft points, or camera coordinates.
 */
export async function expectLayoutTogglePreservesState(
  page: Page, cycles = 20, assertAdditionalState?: (page: Page) => Promise<void>,
) {
  if (!Number.isInteger(cycles) || cycles < 0) throw new Error('Layout cycles must be a non-negative integer')
  const workspace = page.locator(workspaceSelector)
  const layoutGroup = workspace.getByRole('group', { name: '工作区布局', exact: true })
  await expect(workspace).toHaveAttribute('data-layout', /^(canvas|professional)$/)
  const initialLayout = await workspace.getAttribute('data-layout')
  const layouts = [{ value: 'canvas', label: '悬浮' }, { value: 'professional', label: '侧栏' }] as const
  const switches = initialLayout === 'canvas' ? [layouts[1], layouts[0]] : layouts
  const initial = await readLayoutState(workspace)
  const observed = {
    draftHint: initial.draftHint,
    selectionPresent: initial.selectionPresent,
    quickLabel: initial.quickLabel,
    fluidSliders: initial.fluidSliders,
  }
  const mounted = await page.evaluateHandle(({ workspaceSelector, canvasSelector2D, canvasSelector3D }) => {
    const root = document.querySelector(workspaceSelector)
    return {
      root,
      plan: root?.querySelector(canvasSelector2D),
      three: root?.querySelector(canvasSelector3D),
      metrics: window.__sceneweave3dMetrics,
    }
  }, { workspaceSelector, canvasSelector2D, canvasSelector3D })

  try {
    for (let cycle = 0; cycle < cycles; cycle++) {
      const { value, label } = switches[cycle % switches.length]
      const toggle = layoutGroup.getByRole('button', { name: label, exact: true })
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      await expect(workspace).toHaveAttribute('data-layout', value)
      const step = `Layout switch ${cycle + 1}, ${label}`
      const state = await readLayoutState(workspace)
      expect(state.stable, step).toEqual(initial.stable)
      for (const key of ['draftHint', 'selectionPresent', 'quickLabel', 'fluidSliders'] as const) {
        const current = state[key]
        if (current == null) continue // The corresponding surface can be collapsed in one layout.
        expect(current, `${step}, ${key}`).toEqual(observed[key] ?? current)
      }
      observed.draftHint ??= state.draftHint
      observed.selectionPresent ??= state.selectionPresent
      observed.quickLabel ??= state.quickLabel
      observed.fluidSliders ??= state.fluidSliders
      expect(await mounted.evaluate(({ root, plan, three, metrics }) =>
        !!root?.isConnected && (!plan || plan.isConnected) && (!three || three.isConnected)
        && metrics === window.__sceneweave3dMetrics), `${step}, workspace and viewport instances`).toBe(true)
      await assertAdditionalState?.(page)
    }
  } finally {
    await mounted.dispose()
  }
}
