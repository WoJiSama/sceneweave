import { BudgetUsageSchema, BUDGET_DIMENSIONS } from '../budget/task-budget.js'
import { z } from 'zod'
import { AUTHORING_LIMITS, AuthoringStartSchema, AuthoringSummarySchema, AuthoringSummaryV2Schema, AuthoringSummaryV3Schema, AuthoringSummaryV4Schema, isClassifiedVersion } from './authoring-protocol.js'
import { VisionInputSchema } from './vision.js'
import { canonicalJson } from '../validation/json.js'
import { sha256Text } from '../validation/hash.js'
import { WorkflowBindingSchema } from './workflows/catalog.js'
import { ForestLoopContextSchema } from './forest-loop.js'
import { CANYON_DETAIL_FINISH, INLAND_TERRAIN_VERSION } from '../terrain-generation/recipe-capabilities.js'

// Conversation and explicitly scoped scene/artwork drafts use separate execution budgets.
export const AI_LIMITS = Object.freeze({ promptBytes: 16_384, requestBytes: 32_768, outputBytes: 65_536,
  modelRequests: 4, toolCalls: 8, maxOutputTokensPerRequest: 1024, events: 2048,
  executionMs: 120_000, retentionDays: 7, taskBytes: 16 * 1024 * 1024, storageBytes: 256 * 1024 * 1024, tasks: 256 })
export const utf8Size = (text: string) => { let bytes = 0; for (const char of text) { const point = char.codePointAt(0)!; bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4 }; return bytes }
const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/)
const prompt = z.string().trim().min(1).max(16_384).refine(value => utf8Size(value) <= AI_LIMITS.promptBytes, '请求文字超过16KiB。')
export const TaskContextSchema = z.object({ sceneId: id, revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), audience: z.literal('public') }).strict().nullable()
export const ReasoningEffortSchema = z.enum(['low', 'high', 'max'])
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>
export const CreateTaskSchema = z.object({ schemaVersion: z.literal(1), clientRequestId: z.string().uuid(), prompt, context: TaskContextSchema, reasoningEffort: ReasoningEffortSchema.optional(), authoring: AuthoringStartSchema.optional(), vision: VisionInputSchema.optional(), workflow: WorkflowBindingSchema.optional(), forestLoop: ForestLoopContextSchema.optional() }).strict().superRefine((value, ctx) => {
  if (value.forestLoop && (value.context !== null || value.authoring || value.vision || !value.forestLoop.nextActions.length)) ctx.addIssue({ code: 'custom', path: ['forestLoop'], message: '林中建筑决策仅接受独立新工程上下文，不能附带场景、创作或图片授权。' })
})
export type CreateTaskRequest = z.infer<typeof CreateTaskSchema>
export type TaskContext = z.infer<typeof TaskContextSchema>
export const TaskStatusSchema = z.enum(['running', 'paused', 'completed', 'cancelled', 'failed', 'expired', 'waiting_browser', 'ready', 'applying', 'applied'])
export type TaskStatus = z.infer<typeof TaskStatusSchema>
export const isTerminalTask = (status: TaskStatus) => ['completed', 'cancelled', 'failed', 'expired', 'applied'].includes(status)
export const AiErrorSchema = z.object({ code: z.string().min(1).max(64), message: z.string().max(512), retryable: z.boolean(), requestState: z.enum(['not_sent', 'unknown', 'finished']) }).strict()
export type AiError = z.infer<typeof AiErrorSchema>
export const TaskUsageSchema = z.object({ inputTokens: z.number().int().min(0).nullable(), outputTokens: z.number().int().min(0).nullable(), requests: z.number().int().min(0), unknown: z.boolean() }).strict()
export type TaskUsage = z.infer<typeof TaskUsageSchema>
export const ToolResultSchema = z.object({ callId: id, name: id, success: z.boolean(), output: z.string().max(8192) }).strict()
export type ToolResult = z.infer<typeof ToolResultSchema>
const executionCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const executionHash = z.string().regex(/^[a-f0-9]{64}$/)
export const TaskExecutionCheckpointV2BodySchema = z.object({ schemaVersion: z.literal(2),
  flowId: z.string().min(1).max(256), taskId: id, generation: executionCount.positive(),
  policyHash: executionHash, sourceHash: executionHash, ledgerHeadHash: executionHash, budgetStateHash: executionHash,
  activeRuntimeMs: executionCount, initializationMs: executionCount,
  modelRequests: executionCount, completedRequests: executionCount, toolAttempts: executionCount, outputBytes: executionCount,
  uncertain: z.boolean().optional(),
}).strict()
export const TaskExecutionCheckpointV3BodySchema = TaskExecutionCheckpointV2BodySchema.extend({ schemaVersion: z.literal(3), workUsage: BudgetUsageSchema }).strict()
export const TaskExecutionCheckpointV4BodySchema = TaskExecutionCheckpointV3BodySchema.extend({ schemaVersion: z.literal(4) }).strict()
export const TaskExecutionCheckpointBodySchema = z.union([TaskExecutionCheckpointV2BodySchema, TaskExecutionCheckpointV3BodySchema, TaskExecutionCheckpointV4BodySchema])
export const TaskExecutionCheckpointSchema = z.union([TaskExecutionCheckpointV2BodySchema.extend({ checkpointHash: executionHash }).strict(), TaskExecutionCheckpointV3BodySchema.extend({ checkpointHash: executionHash }).strict(), TaskExecutionCheckpointV4BodySchema.extend({ checkpointHash: executionHash }).strict()]).superRefine((value, ctx) => {
  const { checkpointHash, ...body } = value
  if ((value.schemaVersion === 3 || value.schemaVersion === 4) && BUDGET_DIMENSIONS.some(key => !['gridNodes','fieldEvaluations','intersectionPairs','dependencyRefs','candidateAttempts'].includes(key) && value.workUsage[key] !== 0)) ctx.addIssue({ code: 'custom', message: 'Execution work contains retained admission or unmeasured time dimensions.' })
  if (sha256Text(canonicalJson(body)) !== checkpointHash || value.completedRequests > value.modelRequests || value.activeRuntimeMs < value.initializationMs) ctx.addIssue({ code: 'custom', message: 'Execution checkpoint is inconsistent.' })
})
export type TaskExecutionCheckpoint = z.infer<typeof TaskExecutionCheckpointSchema>
export const AuthoringTaskCheckpointSchema = z.object({ authoring: z.union([AuthoringSummaryV2Schema, AuthoringSummaryV3Schema, AuthoringSummaryV4Schema]), usage: TaskUsageSchema,
  executionCheckpoint: TaskExecutionCheckpointSchema }).strict().superRefine((value, ctx) => {
    const execution = value.executionCheckpoint, authoring = value.authoring
    if (execution.schemaVersion !== authoring.schemaVersion || execution.policyHash !== authoring.policyHash || execution.sourceHash !== authoring.sourceHash
      || execution.ledgerHeadHash !== authoring.ledgerHeadHash || execution.budgetStateHash !== authoring.budgetStateHash
      || execution.modelRequests !== value.usage.requests) ctx.addIssue({ code: 'custom', message: 'Atomic authoring checkpoint is inconsistent.' })
  })
const envelope = { schemaVersion: z.literal(1), taskId: id, sequence: z.number().int().positive(), generation: z.number().int().positive() }
export const TaskEventSchema = z.discriminatedUnion('type', [
  z.object({ ...envelope, type: z.literal('text_delta'), data: z.object({ text: z.string().max(8192) }).strict() }).strict(),
  z.object({ ...envelope, type: z.literal('tool_started'), data: z.object({ callId: id, name: id }).strict() }).strict(),
  z.object({ ...envelope, type: z.literal('tool_result'), data: ToolResultSchema }).strict(),
  z.object({ ...envelope, type: z.literal('status'), data: z.object({ status: TaskStatusSchema, reason: z.string().max(512).nullable() }).strict() }).strict(),
  z.object({ ...envelope, type: z.literal('usage'), data: TaskUsageSchema }).strict(),
  z.object({ ...envelope, type: z.literal('error'), data: AiErrorSchema }).strict(),
  z.object({ ...envelope, type: z.literal('draft_updated'), data: AuthoringSummarySchema }).strict(),
  z.object({ ...envelope, type: z.literal('authoring_checkpoint'), data: AuthoringTaskCheckpointSchema }).strict(),
]).superRefine((value, ctx) => {
  if (value.type === 'authoring_checkpoint' && (value.data.executionCheckpoint.taskId !== value.taskId
    || value.data.executionCheckpoint.generation !== value.generation)) ctx.addIssue({ code: 'custom', message: 'Atomic checkpoint event identity is inconsistent.' })
})
export type TaskEvent = z.infer<typeof TaskEventSchema>
export const TaskSnapshotSchema = z.object({ schemaVersion: z.literal(1), id, clientRequestId: z.string().uuid(), context: TaskContextSchema, reasoningEffort: ReasoningEffortSchema.nullable().optional(), workflow: WorkflowBindingSchema.optional(),
  status: TaskStatusSchema, generation: z.number().int().positive(), lastSequence: z.number().int().min(0),
  text: z.string().refine(value => utf8Size(value) <= AI_LIMITS.outputBytes), tools: z.array(ToolResultSchema).max(AUTHORING_LIMITS.toolCalls),
  usage: TaskUsageSchema, error: AiErrorSchema.nullable(), createdAt: z.number().int().min(0), updatedAt: z.number().int().min(0), expiresAt: z.number().int().min(0), authoring: AuthoringSummarySchema.optional(), executionCheckpoint: TaskExecutionCheckpointSchema.optional() }).strict().superRefine((value, ctx) => {
    if (!value.authoring && value.tools.length > AI_LIMITS.toolCalls) ctx.addIssue({ code: 'custom', path: ['tools'], message: 'Conversation tool budget exceeded.' })
    const classified = value.authoring && 'schemaVersion' in value.authoring && isClassifiedVersion(value.authoring.schemaVersion) ? value.authoring : undefined
    const execution = value.executionCheckpoint
    if (classified ? !execution || execution.schemaVersion !== classified.schemaVersion || execution.taskId !== value.id || execution.generation !== value.generation
      || execution.policyHash !== classified.policyHash || execution.sourceHash !== classified.sourceHash
      || execution.ledgerHeadHash !== classified.ledgerHeadHash || execution.budgetStateHash !== classified.budgetStateHash
      || execution.modelRequests !== value.usage.requests : execution !== undefined) ctx.addIssue({ code: 'custom', path: ['executionCheckpoint'], message: 'Classified task execution binding is missing or inconsistent.' })
  })
export type TaskSnapshot = z.infer<typeof TaskSnapshotSchema>
export const ControlTaskSchema = z.object({ schemaVersion: z.literal(1), expectedGeneration: z.number().int().positive(), action: z.enum(['pause', 'cancel', 'resume']), prompt: prompt.optional(), vision: VisionInputSchema.optional() }).strict()
export type ControlTaskRequest = z.infer<typeof ControlTaskSchema>
const inlandTerrainSelector = `terrain-scene-v${INLAND_TERRAIN_VERSION}` as const
const canyonDetailSelector = `${inlandTerrainSelector}-${CANYON_DETAIL_FINISH}` as const
export const BaseMapSelectorSchema = z.enum(['terrain-scene-v6', 'terrain-compose-v6', 'terrain-scene-v7', 'terrain-compose-v7', 'terrain-scene-v8', 'terrain-scene-v9', 'terrain-scene-v10', 'terrain-scene-v11', 'terrain-scene-v12', 'terrain-scene-v13', inlandTerrainSelector, canyonDetailSelector])
export type BaseMapSelector = z.infer<typeof BaseMapSelectorSchema>
export const ConnectionInfoSchema = z.object({ schemaVersion: z.literal(1), model: z.string().min(1).max(128), visionModel: z.string().min(1).max(128).optional(), reasoningEffort: ReasoningEffortSchema.nullable().optional(), authoringOutputTokens: z.number().int().min(1).max(AUTHORING_LIMITS.maxOutputTokensPerRequest).optional(), protocol: z.literal('chat-completions'),
  capabilities: z.object({ conversation: z.literal(true), connectionTool: z.literal(true), sceneDraft: z.boolean(), svg: z.literal(true), vision: z.enum(['unverified', 'disabled', 'enabled']), taskReasoningEffort: z.literal(true).optional(), workflowDiscovery: z.literal(1).optional(), forestLoop: z.literal(1).optional(),
    surfaceRecipeVersions: z.array(z.literal(1)).min(1).max(1).optional(),
    baseMapSelectors: z.array(BaseMapSelectorSchema).min(1).max(BaseMapSelectorSchema.options.length).refine(values => new Set(values).size === values.length).optional(),
    authoringVersions: z.array(z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])).min(1).max(4).refine(values => new Set(values).size === values.length).optional(),
    currentAuthoring: z.literal('sceneweave-current-authoring@1').optional(),
    completeProjectVersions: z.array(z.literal(1)).min(1).max(1).refine(values => new Set(values).size === values.length).optional(),
    visualReviewVersions: z.array(z.literal(1)).min(1).max(1).optional(),
    baseMapVersions: z.array(z.union([z.literal(1), z.literal(2), z.literal(3)])).min(1).max(3).refine(values => new Set(values).size === values.length).optional(),
    budgetProfileHashes: z.array(executionHash).max(8).refine(values => new Set(values).size === values.length).optional(),
    budgetPolicyHashes: z.array(executionHash).max(8).refine(values => new Set(values).size === values.length).optional(),
  }).strict(),
  retentionDays: z.literal(7), limits: z.object({ modelRequests: z.literal(4), toolCalls: z.literal(8), executionMs: z.literal(120000), promptBytes: z.literal(16384), outputBytes: z.literal(65536) }).strict() }).strict()
export type ConnectionInfo = z.infer<typeof ConnectionInfoSchema>

/** New surface semantics require an explicit capability even though the outer
 * deterministic base-map and authoring envelopes retain version 3. */
export function requiredSurfaceRecipeVersion(generation: unknown): 1 | undefined {
  if (!generation || typeof generation !== 'object' || !('kind' in generation) || !('input' in generation)) return undefined
  const input = generation.input
  if (!input || typeof input !== 'object') return undefined
  return generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 5
    || generation.kind === 'composition' && 'recipeVersion' in input && input.recipeVersion === 5 ? 1 : undefined
}
/** Base-map generators use separately negotiated capabilities. */
export function requiredBaseMapSelector(generation: unknown): BaseMapSelector | undefined {
  if (!generation || typeof generation !== 'object' || !('kind' in generation) || !('input' in generation)) return undefined
  const input = generation.input
  if (!input || typeof input !== 'object') return undefined
  if (generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === INLAND_TERRAIN_VERSION) {
    return 'finish' in input && input.finish === CANYON_DETAIL_FINISH ? canyonDetailSelector : inlandTerrainSelector
  }
  return generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 6 ? 'terrain-scene-v6'
    : generation.kind === 'composition' && 'recipeVersion' in input && input.recipeVersion === 6 ? 'terrain-compose-v6'
      : generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 7 ? 'terrain-scene-v7'
        : generation.kind === 'composition' && 'recipeVersion' in input && input.recipeVersion === 7 ? 'terrain-compose-v7'
          : generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 8 ? 'terrain-scene-v8'
            : generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 9 ? 'terrain-scene-v9'
              : generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 10 ? 'terrain-scene-v10'
                : generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 11 ? 'terrain-scene-v11'
                  : generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 12 ? 'terrain-scene-v12'
                    : generation.kind === 'terrain' && 'algorithmVersion' in input && input.algorithmVersion === 13 ? 'terrain-scene-v13' : undefined
}
