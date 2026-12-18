#!/usr/bin/env node
/**
 * Syncs versioned external CC0 asset packs declared in assets.lock.json
 * into the git-ignored public/assets/packs/<packId>/ directory.
 *
 * Usage:
 *   node tools/sync-assets.mjs [--ci | --require | --optional] [--local <packId>=<path.zip>] [--pack <packId>]
 *
 * - Packs with status "pending" (no release uploaded yet) are skipped cleanly.
 * - Packs with matching SHA-256 stamp are skipped (no network request).
 * - SHA-256 mismatch, path traversal, or oversized archives ALWAYS fail with exit code 1.
 * - Network download errors fail under --ci / --require, and warn (exit 0) in local default/--optional mode
 *   so offline development continues to work with procedural/MIT fallback geometry.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LOCK_PATH = join(ROOT, 'assets.lock.json')
const PACKS_ROOT = join(ROOT, 'public', 'assets', 'packs')
const STAMP_NAME = '.sync-stamp.json'

const PACK_ID_RE = /^[a-z0-9][a-z0-9-]*$/
const SHA256_RE = /^[0-9a-f]{64}$/i
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
const MAX_EXTRACTED_BYTES = 256 * 1024 * 1024
const MAX_ENTRY_BYTES = 16 * 1024 * 1024
const MAX_FILES = 2000

function parseArgs(argv) {
  let requireNetwork = false
  let filterPack = null
  const localOverrides = new Map()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--ci' || arg === '--require') requireNetwork = true
    else if (arg === '--optional') requireNetwork = false
    else if (arg === '--pack' && argv[i + 1]) filterPack = argv[++i]
    else if (arg === '--local' && argv[i + 1]) {
      const spec = argv[++i]
      const eq = spec.indexOf('=')
      if (eq <= 0) throw new Error(`Invalid --local spec (expected packId=path): ${spec}`)
      localOverrides.set(spec.slice(0, eq), resolve(spec.slice(eq + 1)))
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node tools/sync-assets.mjs [--ci|--require|--optional] [--pack <id>] [--local <id>=<zip>]')
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return { requireNetwork, filterPack, localOverrides }
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function safeEntryPath(entryName) {
  if (!entryName || entryName.includes('\0') || entryName.includes('\\')) {
    throw new Error(`Unsafe archive entry path: ${JSON.stringify(entryName)}`)
  }
  if (entryName.startsWith('/') || /^[a-zA-Z]:/.test(entryName) || isAbsolute(entryName)) {
    throw new Error(`Absolute archive entry path rejected: ${entryName}`)
  }
  const normalized = normalize(entryName).replaceAll('\\', '/')
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new Error(`Path traversal archive entry rejected: ${entryName}`)
  }
  return normalized
}

async function downloadBytes(url) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`)
  const lengthHeader = Number(response.headers.get('content-length') ?? 0)
  if (lengthHeader > MAX_ARCHIVE_BYTES) {
    throw new Error(`Archive exceeds max size (${lengthHeader} > ${MAX_ARCHIVE_BYTES} bytes)`)
  }
  const buffer = new Uint8Array(await response.arrayBuffer())
  if (buffer.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error(`Archive exceeds max size (${buffer.byteLength} > ${MAX_ARCHIVE_BYTES} bytes)`)
  }
  return buffer
}

function extractArchiveSafely(bytes, targetDir, stamp) {
  const entries = unzipSync(bytes)
  const names = Object.keys(entries)
  if (names.length > MAX_FILES) {
    throw new Error(`Archive contains too many entries (${names.length} > ${MAX_FILES})`)
  }
  let totalBytes = 0
  const files = []
  for (const rawName of names) {
    if (rawName.endsWith('/')) continue
    const rel = safeEntryPath(rawName)
    const data = entries[rawName]
    if (data.byteLength > MAX_ENTRY_BYTES) {
      throw new Error(`Entry exceeds max size (${rel}: ${data.byteLength} bytes)`)
    }
    totalBytes += data.byteLength
    if (totalBytes > MAX_EXTRACTED_BYTES) {
      throw new Error(`Extracted archive exceeds max size (${totalBytes} > ${MAX_EXTRACTED_BYTES} bytes)`)
    }
    files.push([rel, data])
  }
  if (!files.some(([rel]) => rel === 'manifest.json')) {
    throw new Error('Archive is missing required root manifest.json')
  }

  mkdirSync(PACKS_ROOT, { recursive: true })
  const stageDir = `${targetDir}.staging-${process.pid}`
  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })
  try {
    for (const [rel, data] of files) {
      const dest = resolve(stageDir, rel)
      if (!dest.startsWith(stageDir + (process.platform === 'win32' ? '\\' : '/'))) {
        throw new Error(`Resolved entry escapes staging directory: ${rel}`)
      }
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data)
    }
    writeFileSync(join(stageDir, STAMP_NAME), JSON.stringify(stamp, null, 2) + '\n', 'utf8')
    rmSync(targetDir, { recursive: true, force: true })
    renameSync(stageDir, targetDir)
  } catch (error) {
    rmSync(stageDir, { recursive: true, force: true })
    throw error
  }
  return { fileCount: files.length, totalBytes }
}

async function main() {
  const { requireNetwork, filterPack, localOverrides } = parseArgs(process.argv.slice(2))
  if (!existsSync(LOCK_PATH)) {
    console.log('[assets:sync] No assets.lock.json found; nothing to sync.')
    return
  }
  const lock = JSON.parse(readFileSync(LOCK_PATH, 'utf8'))
  if (lock?.format !== 'sceneweave-asset-lock' || lock?.schemaVersion !== 1 || !lock?.packs) {
    throw new Error('Invalid assets.lock.json schema')
  }

  for (const [packId, entry] of Object.entries(lock.packs)) {
    if (filterPack && filterPack !== packId) continue
    if (!PACK_ID_RE.test(packId)) throw new Error(`Invalid packId in assets.lock.json: ${packId}`)

    const localZip = localOverrides.get(packId)
    if (!localZip && entry.status === 'pending') {
      console.log(`[assets:sync] ${packId}: pending (no release locked yet), using procedural fallback.`)
      continue
    }

    const targetDir = join(PACKS_ROOT, packId)
    const stampPath = join(targetDir, STAMP_NAME)
    const manifestPath = join(targetDir, 'manifest.json')
    const expectedSha = String(entry.sha256 ?? '').toLowerCase()

    if (!localZip) {
      if (!SHA256_RE.test(expectedSha)) {
        throw new Error(`[assets:sync] ${packId}: locked entry requires a 64-char sha256 in assets.lock.json`)
      }
      if (existsSync(stampPath) && existsSync(manifestPath)) {
        try {
          const stamp = JSON.parse(readFileSync(stampPath, 'utf8'))
          if (stamp.sha256 === expectedSha && stamp.version === entry.version) {
            console.log(`[assets:sync] ${packId}: up-to-date (${entry.version}).`)
            continue
          }
        } catch {
          // Re-sync corrupted stamp.
        }
      }
    }

    let bytes
    if (localZip) {
      console.log(`[assets:sync] ${packId}: installing from local archive ${localZip}...`)
      bytes = new Uint8Array(readFileSync(localZip))
    } else {
      try {
        console.log(`[assets:sync] ${packId}: downloading ${entry.url}...`)
        bytes = await downloadBytes(entry.url)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (requireNetwork) throw new Error(`[assets:sync] ${packId}: download failed: ${message}`)
        console.warn(`[assets:sync] ${packId}: offline/unavailable (${message}); keeping procedural fallback.`)
        continue
      }
    }

    const actualSha = sha256Hex(bytes)
    if (!localZip && actualSha !== expectedSha) {
      throw new Error(`[assets:sync] ${packId}: SHA-256 mismatch! expected ${expectedSha}, got ${actualSha}`)
    }
    if (!localZip && entry.bytes > 0 && bytes.byteLength !== entry.bytes) {
      throw new Error(`[assets:sync] ${packId}: size mismatch! expected ${entry.bytes}, got ${bytes.byteLength}`)
    }

    const { fileCount, totalBytes } = extractArchiveSafely(bytes, targetDir, {
      packId,
      version: entry.version ?? 'local',
      sha256: actualSha,
      bytes: bytes.byteLength,
      source: localZip ? 'local' : entry.url,
    })
    const mb = (totalBytes / (1024 * 1024)).toFixed(2)
    console.log(`[assets:sync] ${packId}: synced ${fileCount} files (${mb} MB), sha256=${actualSha.slice(0, 12)}...`)
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
