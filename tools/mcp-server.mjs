import { randomUUID } from 'node:crypto'
import { link, lstat, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { build } from 'esbuild'

const [, , option, directory] = process.argv
if (option !== '--workspace' || !directory || !path.isAbsolute(directory)) throw new Error('Usage: node tools/mcp-server.mjs --workspace <absolute-directory>')
const root = await realpath(directory)
if (!(await stat(root)).isDirectory()) throw new Error('Workspace must be a directory')

// One in-memory bundle per server process. The entry points are fixed by the server.
const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('../', import.meta.url)), contents: `
  export { z } from 'zod'
  export { WorldStore } from './src/v2/core/commands.ts'
  export { assertSafeJsonKeys } from './src/v2/core/validate.ts'
  export { createBlankWorld } from './src/v2/core/starter-scenes.ts'
  export { filterWorldForAudience } from './src/v2/core/audience.ts'
  export { generateProceduralWorld, GENERATOR_PRESETS } from './src/v2/generators/index.ts'
  export { aiPlanInputSchema } from './src/v2/ai/protocol.ts'
  export { applyAiPlanToStore } from './src/v2/ai/executor.ts'
  export { summarizeWorldForAiPrompt } from './src/v2/ai/prompt.ts'
  export { importProjectArchiveV2, exportProjectArchiveV2 } from './src/v2/storage/project-archive.ts'
  export { buildEchoisBlueprint } from './src/v2/exporters/echois-exporter.ts'
  export { buildScene3DBundle } from './src/v2/exporters/scene3d-exporter.ts'
` }, bundle: true, write: false, format: 'esm', target: 'es2023', platform: 'browser' })
const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`)
const { z } = api

function contained(target) {
  const relative = path.relative(root, target)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Path escapes workspace')
  return target
}

async function workspaceFile(file, suffix, writing = false) {
  // Reject traversal even if normalization would bring it back under root. Disallow Windows
  // devices and alternate data streams on every platform so a project can be moved safely.
  const parts = file.split(/[\\/]/)
  if (path.win32.isAbsolute(file) || path.posix.isAbsolute(file) || parts.some(part => !part || part === '..' ||
    /[:\x00-\x1f<>"|?*]/.test(part) || (part !== '.' && /[. ]$/.test(part)) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error('Expected a relative path inside the workspace')
  }
  if (!file.endsWith(suffix)) throw new Error(`Expected a ${suffix} file`)
  const target = contained(path.resolve(root, ...parts))
  const parent = await realpath(path.dirname(target))
  const canonical = contained(path.join(parent, path.basename(target)))
  let entry
  try { entry = await lstat(canonical) } catch (error) {
    if (writing && error.code === 'ENOENT') return canonical
    throw error
  }
  const actual = contained(await realpath(canonical)) // A dangling link must also fail closed.
  if (!actual.endsWith(suffix)) throw new Error(`Expected a ${suffix} file at the resolved path`)
  if (!(entry.isSymbolicLink() ? await stat(actual) : entry).isFile()) throw new Error('Expected a regular workspace file')
  return actual
}

async function save(target, data, createOnly = false) {
  const temp = path.join(path.dirname(target), `.sceneweave-${randomUUID()}.tmp`)
  await writeFile(temp, data, { flag: 'wx' }).catch(async error => {
    if (error.code !== 'EEXIST') await unlink(temp).catch(() => {})
    throw error
  })
  try {
    if (createOnly) await link(temp, target)
    else await rename(temp, target)
  } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error }) }
}

const archive = '.sceneweave2.zip'
const filename = z.string().min(1)
const fileArg = filename.describe('Workspace-relative path ending in .sceneweave2.zip')
const floorId = z.string().min(1).optional()
const format = z.enum(['echois', 'scene3d'])
async function load(file) { return api.importProjectArchiveV2(await readFile(await workspaceFile(file, archive))) }
const tools = new Map(Object.entries({
  sceneweave_create_project: {
    description: 'Create a new blank Sceneweave project in the workspace.',
    args: z.strictObject({ file: fileArg, name: z.string().optional(), theme: z.enum(['indoor', 'outdoor', 'cyberpunk']).default('indoor'),
      widthMm: z.int().positive().optional(), heightMm: z.int().positive().optional() }),
    async run({ file, ...options }) {
      const target = await workspaceFile(file, archive, true)
      await save(target, api.exportProjectArchiveV2(api.createBlankWorld(options)), true)
      return { file }
    },
  },
  sceneweave_generate_scene: {
    description: 'Generate a new editable Sceneweave project and return scene counts. The output file must be new.',
    args: z.strictObject({
      outputFile: fileArg, archetype: z.enum(api.GENERATOR_PRESETS.map(preset => preset.archetype)),
      packId: z.string().min(1).optional(), size: z.enum(['small', 'medium', 'large']).optional(),
      seed: z.int().optional(), name: z.string().optional(), includeSecretRoom: z.boolean().optional(),
    }),
    async run({ outputFile, ...options }) {
      const target = await workspaceFile(outputFile, archive, true)
      const doc = api.generateProceduralWorld(options)
      await save(target, api.exportProjectArchiveV2(doc), true)
      return { outputFile, stats: {
        rooms: doc.rooms.length, walls: doc.walls.length, props: doc.props.length, lights: doc.lights.length,
        secretRooms: doc.rooms.filter(room => room.visibility === 'gm').length,
      } }
    },
  },
  sceneweave_inspect_project: {
    description: 'Inspect GM scene context for one floor and counts for the whole project.',
    args: z.strictObject({ file: fileArg, floorId }),
    async run({ file, floorId }) {
      const doc = await load(file)
      return { summary: JSON.parse(api.summarizeWorldForAiPrompt(doc, floorId)), counts: {
        rooms: doc.rooms.length, props: doc.props.length, assets: Object.keys(doc.assets).length,
      } }
    },
  },
  sceneweave_apply_ai_plan: {
    description: 'Apply one atomic AiPlanV2 to a project. wallId can use @wall:N from addWall operation N or @wall:N:K for wall K of addRoom N (1-based). Omit outputFile to save in place.',
    args: z.strictObject({ file: fileArg, outputFile: fileArg.optional(), floorId, plan: api.aiPlanInputSchema }),
    async run({ file, outputFile = file, floorId, plan }) {
      const target = await workspaceFile(outputFile, archive, true)
      const store = new api.WorldStore(await load(file))
      const report = api.applyAiPlanToStore(store, plan, floorId)
      if (report.ok) await save(target, api.exportProjectArchiveV2(store.getSnapshot()))
      return report
    },
  },
  sceneweave_export_formats: {
    description: 'Export an audience-filtered floor. Files default to <project>.<audience>.<format>.json. Set outputBase to change the prefix.',
    args: z.strictObject({ file: fileArg, audience: z.enum(['gm', 'player']).default('player'), floorId,
      formats: z.array(format).min(1).max(2).default(['scene3d', 'echois']), outputBase: filename.optional() }),
    async run({ file, floorId, audience, formats, outputBase }) {
      const view = api.filterWorldForAudience(await load(file), audience, floorId)
      const prefix = outputBase ?? `${file.slice(0, -archive.length)}.${audience}`
      const outputs = []
      for (const format of new Set(formats)) {
        const suffix = `.${format}.json`
        const name = `${prefix}${suffix}`
        const target = await workspaceFile(name, suffix, true)
        const result = format === 'echois' ? api.buildEchoisBlueprint(view) : { json: JSON.stringify(api.buildScene3DBundle(view)), warnings: [] }
        outputs.push({ name, target, ...result })
      }
      for (const output of outputs) await save(output.target, output.json)
      return { files: outputs.map(output => output.name), warnings: outputs.flatMap(output => output.warnings) }
    },
  },
}))

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
async function dispatch(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
    ('id' in message && typeof message.id !== 'string' && !Number.isSafeInteger(message.id))) return failure(null, -32600, 'Invalid Request')
  const { id, method, params } = message
  if (id === undefined) return // Initialized and other notifications receive no reply.
  let result
  switch (method) {
    case 'initialize': result = { protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'sceneweave', version: '1.0.0' } }; break
    case 'ping': result = {}; break
    case 'tools/list': result = { tools: [...tools].map(([name, tool]) => ({ name, description: tool.description, inputSchema: z.toJSONSchema(tool.args, { io: 'input' }) })) }; break
    case 'tools/call': {
      const tool = tools.get(params?.name)
      if (!tool) return failure(id, -32602, 'Unknown tool')
      try {
        api.assertSafeJsonKeys(params.arguments)
        const data = await tool.run(tool.args.parse(params.arguments))
        result = { content: [{ type: 'text', text: JSON.stringify(data) }], ...(data.ok === false && { isError: true }) }
      } catch (error) { result = { isError: true, content: [{ type: 'text', text: error.message }] } }
      break
    }
    default: return failure(id, -32601, 'Method not found')
  }
  return { jsonrpc: '2.0', id, result }
}

// Keep partial UTF-8 sequences as bytes. One connection may use either transport.
async function* frames(stream) {
  const chunks = stream[Symbol.asyncIterator]()
  let buffer = Buffer.alloc(0)
  const limit = 192 * 1024 * 1024 // Includes base64 expansion of a maximum-size project.
  async function take(length) {
    const pieces = []
    let total = 0
    while (length === undefined || total < length) {
      if (!buffer.length) {
        const next = await chunks.next()
        if (next.done) {
          if (pieces.length || length !== undefined) throw new Error('Truncated stdio frame')
          return null
        }
        buffer = next.value
      }
      const end = length === undefined ? buffer.indexOf(10) : -1
      const count = length !== undefined ? Math.min(length - total, buffer.length) : end < 0 ? buffer.length : end + 1
      total += count
      if (total > limit) throw new Error('Message exceeds limit')
      pieces.push(buffer.subarray(0, count))
      buffer = buffer.subarray(count)
      if (end >= 0) break
    }
    return Buffer.concat(pieces, total).toString('utf8')
  }
  for (;;) {
    const line = await take()
    if (line === null) return
    if (!line.trim()) continue
    const header = /^Content-Length:\s*(\d+)\s*$/i.exec(line)
    if (!header) { yield { framed: false, text: line }; continue }
    const length = Number(header[1])
    if (!Number.isSafeInteger(length) || length > limit) throw new Error('Invalid Content-Length')
    let field
    do {
      field = await take()
      if (field === null || (field.trim() && !/^Content-Type:/i.test(field))) throw new Error('Invalid stdio header')
    } while (field.trim())
    yield { framed: true, text: await take(length) }
  }
}

for await (const { framed, text } of frames(process.stdin)) {
  let reply
  try { reply = await dispatch(JSON.parse(text)) } catch (error) {
    reply = failure(null, error instanceof SyntaxError ? -32700 : -32603, error.message)
  }
  if (reply === undefined) continue
  const json = JSON.stringify(reply)
  const output = framed ? `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}` : `${json}\n`
  if (!process.stdout.write(output)) await once(process.stdout, 'drain')
}
