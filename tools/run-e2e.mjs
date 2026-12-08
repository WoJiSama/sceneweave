import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const [tier, ...args] = process.argv.slice(2)
if (!['smoke', 'fast', 'heavy', 'all'].includes(tier)) {
  console.error('Usage: node tools/run-e2e.mjs <smoke|fast|heavy|all> [Playwright test arguments]')
  process.exit(1)
}

const separator = args.indexOf('--')
const selectionArgs = separator === -1 ? args : args.slice(0, separator)
const grepFlags = ['-g', '--grep', '-G', '--grep-invert']
const explicitSpec = selectionArgs.some((arg, index) =>
  !arg.startsWith('-') && /\.spec\.ts(?::\d+){0,2}$/.test(arg) && !grepFlags.includes(selectionArgs[index - 1]),
)
const env = { ...process.env, SCENEWEAVE_E2E_TIER: tier === 'fast' && explicitSpec ? 'all' : tier }
const nodeOptions = env.NODE_OPTIONS ?? ''
if (!/(?:^|\s)"?--max[-_]old[-_]space[-_]size(?:[=\s"]|$)/.test(nodeOptions)) {
  env.NODE_OPTIONS = `${nodeOptions} --max-old-space-size=8192`.trim()
}

const cli = fileURLToPath(new URL('../node_modules/@playwright/test/cli.js', import.meta.url))
const child = spawn(process.execPath, [cli, 'test', ...args], { env, stdio: 'inherit' })
child.on('error', error => {
  console.error(error.message)
  process.exitCode = 1
})
child.on('exit', code => { process.exitCode = code ?? 1 })
