import { openWorkspaceModule } from './workspace-navigation-helpers'
import { openDetailsBySummary } from './workspace-ux-helpers'
import { createKeyboardProject } from './keyboard-ux-helpers'
import { test, expect, type Page } from '@playwright/test'
import { serve } from '@hono/node-server'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { loadAiConfig } from '../services/ai/config'
import { createAiApp, connectionInfo } from '../services/ai/app'
import { TaskStore } from '../services/ai/store'
import { TaskEngine } from '../services/ai/engine'
import type { ProviderAdapter, ProviderCompletion } from '../services/ai/provider-types'
import { workflowBinding } from '../src/shared/ai/workflows/catalog'

// Real HTTP/CORS/SSE/SQLite and real browser UI, with a deterministic model substitute.
// The live paid-channel check is a separate explicit tool, never part of browser regression.
let backendUrl: string, token: string, directory: string, store: TaskStore, engine: TaskEngine
let server: ReturnType<typeof serve>, modelRequests = 0
const reasoningInputs: (string | null | undefined)[] = []
const complete = (text: string, withTool = false): ProviderCompletion => ({ text,
  toolCalls: withTool ? [{ id: 'connection-call', name: 'sceneweave_connection_info', arguments: '{"topic":"connection"}' }] : [],
  finishReason: withTool ? 'tool_calls' : 'stop', usage: { inputTokens: 11, outputTokens: 7 }, requestId: 'browser-check' })

test.beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'sceneweave-m21-browser-')); token = randomBytes(24).toString('hex')
  const config = loadAiConfig({ SCENEWEAVE_AI_DATA_DIR: directory,
    SCENEWEAVE_AI_ALLOWED_ORIGINS: new URL(process.env.SCENEWEAVE_TEST_BASE_URL ?? 'http://127.0.0.1:5173').origin,
    SCENEWEAVE_AI_ACCESS_TOKEN: token, SCENEWEAVE_AI_PROVIDER_BASE_URL: 'http://127.0.0.1:9999/v1',
    SCENEWEAVE_AI_PROVIDER_API_KEY: 'server-only-not-a-live-key', SCENEWEAVE_AI_PROVIDER_MODEL: 'deterministic-test-model' })
  const provider: ProviderAdapter = { async complete(input) {
    modelRequests++; reasoningInputs.push(input.reasoningEffort)
    const lastUser = input.messages.filter(message => message.role === 'user').at(-1)?.content ?? ''
    if (lastUser.includes('暂停测试')) {
      await input.onText('已收到暂停测试，正在等待。')
      await new Promise<void>(resolve => { if (input.signal.aborted) resolve(); else input.signal.addEventListener('abort', () => setTimeout(resolve, 50), { once: true }) })
      // A provider may complete late even after the engine aborts its generation.
      return complete('迟到结果不得复活任务。')
    }
    if (!input.messages.some(message => message.role === 'tool')) {
      await input.onText('正在检查连接。'); return complete('正在检查连接。', true)
    }
    await input.onText('连接检查完成。')
    await new Promise(resolve => setTimeout(resolve, 180))
    const text = '连接检查完成。当前只读，不修改场景。<img src=x onerror="window.aiUnsafe=true">'
    await input.onText(text.slice('连接检查完成。'.length))
    return complete(text)
  } }
  store = new TaskStore(directory); engine = new TaskEngine(store, provider, connectionInfo(config))
  server = serve({ fetch: createAiApp(config, { store, engine }).fetch, hostname: '127.0.0.1', port: 0 })
  await new Promise<void>(resolve => { if (server.listening) resolve(); else server.once('listening', resolve) })
  backendUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(async () => { engine?.close(); if (server && 'closeAllConnections' in server) server.closeAllConnections(); await new Promise<void>(resolve => server?.close(() => resolve())); store?.close(); if (directory) rmSync(directory, { recursive: true, force: true }) })

async function createBlank(page: Page, name: string) {
  await createKeyboardProject(page, name)
  await openWorkspaceModule(page, 'AI')
}
async function connect(page: Page) {
  const panel = page.getByRole('region', { name: 'AI 对话面板', exact: true })
  await openDetailsBySummary(panel, /^连接 AI 后端$/)
  await panel.getByLabel('AI 后端地址', { exact: true }).fill(backendUrl); await panel.getByLabel('AI 应用凭据', { exact: true }).fill(token)
  await panel.locator('.ai-connection form').getByRole('button', { name: '连接 AI 后端', exact: true }).click()
  await expect(panel.getByText('已连接 · deterministic-test-model', { exact: true })).toBeVisible()
  return panel
}
async function project(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/editor/main/Workbench.tsx'
    const { nativeWorkspace } = await import(path) as typeof import('../src/editor/main/Workbench')
    const state = nativeWorkspace.getState()
    return { document: structuredClone(state.project?.document), identity: structuredClone(state.project?.historyIdentity), canUndo: state.canUndo, checkpoint: nativeWorkspace.checkpoint() }
  })
}

test('M2-1 real HTTP text/tool continuation is plain text, preserves the project and recovers persisted tasks', async ({ page }) => {
  const errors: string[] = [], requests: unknown[] = []; page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (request.url() === backendUrl + '/v1/tasks' && request.method() === 'POST') requests.push(request.postDataJSON()) })
  await createBlank(page, 'M2-1 对话隔离')
  const before = await project(page), initial = modelRequests
  const offline = page.getByRole('region', { name: 'AI 对话面板', exact: true })
  const prompt = offline.getByLabel('AI 对话输入', { exact: true })
  await expect(prompt).toHaveAttribute('placeholder', /^一句话描述想要的地图/)
  const inspirations = offline.getByRole('group', { name: '快捷灵感', exact: true })
  await expect(inspirations.getByRole('button')).toHaveText([
    '雨夜林边小酒馆', '溪流木桥巡林营地', '带暗室的旧石墓库', '海岸礁湾补给哨站',
  ])
  await inspirations.getByRole('button', { name: '雨夜林边小酒馆', exact: true }).click()
  await expect(prompt).toHaveValue(/雨夜森林边缘的小酒馆/)
  await expect(offline.getByRole('button', { name: '发送给 AI', exact: true })).toHaveCount(0)
  await offline.getByRole('group', { name: '本机生成', exact: true })
    .getByRole('button', { name: '本机生成 · 室内酒馆', exact: true }).click()
  const generation = page.getByRole('dialog', { name: '室内布局', exact: true })
  await expect(generation).toBeVisible()
  await generation.getByRole('button', { name: '关闭生成设置', exact: true }).click()
  await openWorkspaceModule(page, 'AI')
  const panel = await connect(page)
  let releaseCreate!: () => void
  const createGate = new Promise<void>(resolve => { releaseCreate = resolve })
  await page.route(backendUrl + '/v1/tasks', async route => {
    if (route.request().method() === 'POST') await createGate
    await route.continue()
  })
  await panel.getByLabel('AI 对话输入', { exact: true }).fill('请检查连接，保持当前地图。')
  await panel.getByRole('button', { name: '发送给 AI', exact: true }).click()
  await expect(panel.getByRole('status', { name: 'AI 操作状态', exact: true })).toHaveText('正在提交新任务…')
  releaseCreate()
  const task = panel.getByRole('article', { name: 'AI 当前任务', exact: true })
  await expect(task.locator('.ai-task-heading > strong')).toHaveText('已完成')
  await expect(task.locator('.ai-task-heading > span')).toHaveText('任务状态已同步')
  await expect(panel.getByRole('status', { name: 'AI 操作状态', exact: true })).toHaveCount(0)
  await expect(panel.getByLabel('当前任务思考程度', { exact: true })).toContainText('模型默认（未指定等级）')
  await expect(panel.getByLabel('AI 回复文字', { exact: true })).toContainText('当前只读，不修改场景。<img')
  await expect(panel.getByLabel('AI 只读工具进度', { exact: true })).toContainText('sceneweave_connection_info：完成')
  expect(await panel.locator('.ai-response img').count()).toBe(0)
  expect(await page.evaluate(() => (window as unknown as { aiUnsafe?: boolean }).aiUnsafe)).toBeUndefined()
  expect(modelRequests - initial).toBe(2); expect(await project(page)).toEqual(before)
  expect(reasoningInputs.slice(initial)).toEqual([null, null])
  expect(requests).toHaveLength(1)
  expect(Object.keys(requests[0] as object).sort()).toEqual(['clientRequestId', 'context', 'prompt', 'schemaVersion', 'workflow'])
  expect(requests[0]).toMatchObject({ workflow: workflowBinding('sceneweave-forest-building') })
  const input = requests[0] as { context: { sceneId: string; revision: number; audience: string } }
  expect(input.context).toEqual({ sceneId: before.document!.sceneId, revision: before.document!.revision, audience: 'public' })
  expect(await page.evaluate(secret => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }).includes(secret), token)).toBe(false)
  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').getByRole('group', { name: '开始画地图', exact: true })
    .getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(panel.getByLabel('AI 回复文字', { exact: true })).toContainText('连接检查完成。')
  await openDetailsBySummary(panel, /^历史任务$/)
  await panel.getByRole('button', { name: '查询最近任务', exact: true }).click()
  const recent = panel.getByLabel('当前工程 AI 最近任务', { exact: true }); await expect(recent.locator('li')).toHaveCount(1)
  await recent.getByRole('button', { name: /^查看任务 / }).click()
  expect(modelRequests - initial).toBe(2); expect(await project(page)).toEqual(before)
  await panel.getByRole('button', { name: '删除服务器任务', exact: true }).click()
  await panel.getByRole('button', { name: '确认删除服务器任务', exact: true }).click()
  await expect(task).toHaveCount(0); expect(store.count()).toBe(0); expect(await project(page)).toEqual(before); expect(errors).toEqual([])
  await page.reload(); await openWorkspaceModule(page, 'AI')
  await openDetailsBySummary(panel, /^连接 AI 后端$/)
  await expect(panel.getByLabel('AI 应用凭据', { exact: true })).toHaveValue('')
})

test('M2-1 at 390px the AI submit status fits the drawer and clears after the task completes', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  await createBlank(page, 'M2-1 窄屏对话反馈')
  const before = await project(page), panel = await connect(page)
  let releaseCreate!: () => void
  const createGate = new Promise<void>(resolve => { releaseCreate = resolve })
  await page.route(backendUrl + '/v1/tasks', async route => {
    if (route.request().method() === 'POST') await createGate
    await route.continue()
  })
  await panel.getByLabel('AI 对话输入', { exact: true }).fill('请检查连接，保持当前地图。')
  await panel.getByRole('button', { name: '发送给 AI', exact: true }).click()
  const status = panel.getByRole('status', { name: 'AI 操作状态', exact: true })
  await expect(status).toHaveText('正在提交新任务…')
  await status.scrollIntoViewIfNeeded()
  const bounds = await status.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844)
  await info.attach('m21-ai-390px-submitting.png', { body: await page.screenshot(), contentType: 'image/png' })
  releaseCreate()
  const task = panel.getByRole('article', { name: 'AI 当前任务', exact: true })
  await expect(task.locator('.ai-task-heading > strong')).toHaveText('已完成')
  await expect(status).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth)).toBe(true)
  expect(await project(page)).toEqual(before)
  expect(errors).toEqual([])
  await info.attach('m21-ai-390px-complete.png', { body: await page.screenshot(), contentType: 'image/png' })
})

test('M2-1 disconnect only rereads checkpoints, pause/resume is explicit and cancel rejects late model completion', async ({ page }) => {
  await createBlank(page, 'M2-1 中断代次'); const before = await project(page), panel = await connect(page), initial = modelRequests
  await openDetailsBySummary(panel, /^模型思考程度与工作流$/)
  await openDetailsBySummary(panel, /^思考程度如何生效$/)
  await expect(panel.getByText(/请选择模型支持的思考程度/)).toBeVisible()
  await panel.getByLabel('AI 思考程度', { exact: true }).selectOption('low')
  await panel.getByLabel('AI 对话输入', { exact: true }).fill('暂停测试')
  await panel.getByRole('button', { name: '发送给 AI', exact: true }).click()
  await expect(panel).toContainText('取消会停止后续服务器步骤并保留最后确认进度')
  await expect(panel.getByLabel('AI 回复文字', { exact: true })).toContainText('正在等待')
  await panel.getByRole('button', { name: '停止本地读取', exact: true }).click()
  await panel.getByRole('button', { name: '重新连接', exact: true }).click()
  await expect(panel.getByRole('button', { name: '暂停回复', exact: true })).toBeEnabled(); expect(modelRequests - initial).toBe(1)
  await panel.getByRole('button', { name: '暂停回复', exact: true }).click()
  const status = panel.locator('.ai-task-heading > strong'); await expect(status).toHaveText('已暂停')
  expect(await project(page)).toEqual(before)
  await panel.getByLabel('AI 思考程度', { exact: true }).selectOption('max')
  await expect(panel.getByLabel('当前任务思考程度', { exact: true })).toContainText('低 · low')
  await panel.getByLabel('AI 继续补充要求', { exact: true }).fill('请完成连接检查。')
  await panel.getByRole('checkbox', { name: /^我确认继续会发起新的模型请求/ }).check(); await panel.getByRole('button', { name: '确认继续任务', exact: true }).click()
  await expect(status).toHaveText('已完成'); expect(modelRequests - initial).toBe(3)
  expect(reasoningInputs.slice(initial)).toEqual(['low', 'low', 'low'])
  await expect(panel.getByLabel('当前任务思考程度', { exact: true })).toContainText('低 · low')
  await panel.getByLabel('AI 对话输入', { exact: true }).fill('暂停测试：取消时检查迟到回复')
  await panel.getByRole('button', { name: '发送给 AI', exact: true }).click()
  await expect(panel.getByLabel('AI 回复文字', { exact: true })).toContainText('正在等待')
  await panel.getByRole('button', { name: '取消任务', exact: true }).click(); await expect(status).toHaveText('已取消')
  await panel.getByRole('button', { name: '刷新任务', exact: true }).click(); await expect(status).toHaveText('已取消')
  await expect(panel.getByLabel('AI 回复文字', { exact: true })).not.toContainText('迟到结果')
  expect(await project(page)).toEqual(before)
})


test('M2-1 reasoning selection preserves an unconfirmed request on explicit retry', async ({ page }) => {
  await createBlank(page, '思考程度重试'); const before = await project(page), panel = await connect(page), initial = modelRequests
  const bodies: unknown[] = []
  let first = true
  await page.route(backendUrl + '/v1/tasks', async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return }
    bodies.push(route.request().postDataJSON())
    if (first) { first = false; await route.abort('failed'); return }
    await route.continue()
  })
  await openDetailsBySummary(panel, /^模型思考程度与工作流$/)
  await panel.getByLabel('AI 思考程度', { exact: true }).selectOption('low')
  await panel.getByLabel('AI 对话输入', { exact: true }).fill('检查本次设置')
  await panel.getByRole('button', { name: '发送给 AI', exact: true }).click()
  await expect(panel.getByRole('button', { name: '重试本次发送', exact: true })).toBeEnabled()
  await panel.getByLabel('AI 思考程度', { exact: true }).selectOption('high')
  await panel.getByRole('button', { name: '重试本次发送', exact: true }).click()
  await expect(panel.locator('.ai-task-heading > strong')).toHaveText('已完成')
  expect(bodies).toHaveLength(2); expect(bodies[0]).toEqual(bodies[1])
  expect(bodies[1]).toMatchObject({ reasoningEffort: 'low' })
  expect(reasoningInputs.slice(initial)).toEqual(['low', 'low'])
  await expect(panel.getByLabel('当前任务思考程度', { exact: true })).toContainText('低 · low')
  await expect(panel.getByLabel('AI 思考程度', { exact: true })).toHaveValue('high')
  await panel.locator('summary').filter({ hasText: /^模型思考程度与工作流$/ }).locator('..')
    .screenshot({ path: 'work/q4-reasoning-ui-20261028/reasoning-control.png' })
  expect(await project(page)).toEqual(before)
})
