import { z } from 'zod'
import type { Id, WorldDocumentV2 } from '@sceneweave/core'
import { parseAiPlanFromText, type AiPlanV2 } from './protocol.js'
import { buildAiSystemPrompt, summarizeWorldForAiPrompt } from './prompt.js'

export type AiProviderKind = 'openai-compatible' | 'gemini'
export interface AiProviderConfig { provider: AiProviderKind; baseUrl: string; apiKey: string; model: string }
export interface AiReferenceImage { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; dataUrl: string }
export interface AiPromptRequest {
  instruction: string
  doc: WorldDocumentV2
  activeFloorId?: Id
  referenceImage?: AiReferenceImage
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export const AI_PROVIDER_PRESETS = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', provider: 'openai-compatible', apiKey: '' },
  { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', provider: 'gemini', apiKey: '' },
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', provider: 'openai-compatible', apiKey: '' },
  { label: '本地 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b', provider: 'openai-compatible', apiKey: 'ollama' },
] as const satisfies readonly (AiProviderConfig & { label: string })[]

const openAiResponse = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1) })
const geminiResponse = z.object({ candidates: z.array(z.object({ content: z.object({ parts: z.array(z.object({
  text: z.string().optional(), thought: z.boolean().optional(),
})) }) })).min(1) })

export async function requestAiMapPlan(config: AiProviderConfig, request: AiPromptRequest): Promise<{ plan: AiPlanV2; rawText: string }> {
  const url = URL.parse(config.baseUrl)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入有效的 http 或 https 服务地址，密钥请填在 API Key 栏。')
  }
  const base = url.href.replace(/\/+$/, '')
  const system = buildAiSystemPrompt()
  const text = JSON.stringify({ instruction: request.instruction, scene: JSON.parse(summarizeWorldForAiPrompt(request.doc, request.activeFloorId)) })
  const image = request.referenceImage
  const prefix = `data:${image?.mimeType};base64,`
  if (image && (!['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType) || !image.dataUrl.startsWith(prefix) || image.dataUrl.length === prefix.length)) {
    throw new Error('请重新选择 PNG、JPEG 或 WebP 参考图。')
  }
  const gemini = config.provider === 'gemini'
  const endpoint = gemini ? `${base}/models/${encodeURIComponent(config.model)}:generateContent` : `${base}/chat/completions`
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (gemini) headers['x-goog-api-key'] = config.apiKey
  else if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`
  const body = gemini ? {
    system_instruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: image ? [
      { text }, { inline_data: { mime_type: image.mimeType, data: image.dataUrl.slice(prefix.length) } },
    ] : [{ text }] }], generationConfig: { responseMimeType: 'application/json' },
  } : {
    model: config.model, messages: [{ role: 'system', content: system }, { role: 'user', content: image ? [
      { type: 'text', text }, { type: 'image_url', image_url: { url: image.dataUrl } },
    ] : text }],
  }
  let response: Response
  let responseText: string
  try {
    const send = request.fetchImpl ?? fetch
    response = await send(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: request.signal, redirect: 'error' })
    responseText = response.ok ? await response.text() : ''
  } catch (error) {
    if (request.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw new Error('请求已取消，可重新生成。')
    throw new Error('无法连接 AI 服务，请检查网络、服务地址和跨域（CORS）设置。')
  }
  if (!response.ok) throw new Error(`AI 服务返回 HTTP ${response.status}，请检查 API Key、模型名称、配额及该模型支持的输入类型。`)
  try {
    const payload: unknown = JSON.parse(responseText)
    const rawText = gemini ? geminiResponse.parse(payload).candidates[0].content.parts.filter(part => !part.thought).map(part => part.text ?? '').join('')
      : openAiResponse.parse(payload).choices[0].message.content
    return { plan: parseAiPlanFromText(rawText), rawText }
  } catch (error) {
    throw new Error(`AI 未返回有效的 JSON 地图计划，请缩小修改范围或重试。${error instanceof Error ? error.message : ''}`)
  }
}
